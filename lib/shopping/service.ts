import { after } from 'next/server';
import { eq, and, or, isNull, asc, desc, ne, sql, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { shoppingItems, categories, products, profiles } from '@/lib/db/schema';
import { notifyListUpdate, sendListUpdate } from '@/lib/pusher/server';
import {
  familyProductFirst,
  findKnownProduct,
  saveLearnedProduct,
} from '@/lib/shopping/family-products';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUnit } from '@/lib/shopping/validation';
import { removeDiacritics } from '@/lib/utils';
import {
  generateEmbedding,
  findSimilarProducts,
  saveProductEmbedding,
  isEmbeddingConfigured,
} from '@/lib/embeddings';

// ---------------------------------------------------------------------------
// Shared constants & types
// ---------------------------------------------------------------------------

export type ShoppingItemRow = typeof shoppingItems.$inferSelect;

export type CategoryInfo = { id: string; name: string; icon: string };

export type UpdateItemPatch = {
  productName?: string;
  quantity?: number;
  unit?: string;
  categoryId?: string | null;
  isChecked?: boolean;
};

export type BulkItemInput = {
  productName: string;
  categoryName?: string | null;
  quantity?: number;
  unit?: string;
};

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/** All categories visible to a family (global defaults + family-specific). */
export async function getFamilyCategories(
  familyId: string,
): Promise<(CategoryInfo & { sortOrder: number })[]> {
  const cats = await db
    .select({
      id: categories.id,
      name: categories.name,
      icon: categories.icon,
      sortOrder: categories.sortOrder,
    })
    .from(categories)
    .where(or(isNull(categories.familyId), eq(categories.familyId, familyId)))
    .orderBy(asc(categories.sortOrder));
  return cats;
}

/**
 * Case- and diacritic-insensitive category name lookup
 * (same matching rules as template import: "Nabiał" ≡ "nabial").
 */
export function buildCategoryNameIndex(
  cats: CategoryInfo[],
): Record<string, CategoryInfo> {
  const byName: Record<string, CategoryInfo> = {};
  cats.forEach((c) => {
    byName[c.name.toLowerCase()] = c;
    byName[removeDiacritics(c.name).toLowerCase()] = c;
  });
  return byName;
}

export function matchCategoryByName(
  index: Record<string, CategoryInfo>,
  name: string,
): CategoryInfo | null {
  return (
    index[name.toLowerCase()] ??
    index[removeDiacritics(name).toLowerCase()] ??
    null
  );
}

/**
 * Display names keyed by profile id: family members, and anyone who left but
 * still has something on the list.
 */
export async function getMemberNames(
  familyId: string,
): Promise<Record<string, string>> {
  const members = await db
    .select({ id: profiles.id, displayName: profiles.displayName })
    .from(profiles)
    .where(
      sql`${profiles.familyId} = ${familyId} OR ${profiles.id} IN (
        SELECT added_by FROM shopping_items WHERE family_id = ${familyId}
        UNION
        SELECT checked_by FROM shopping_items WHERE family_id = ${familyId}
      )`,
    );

  const names: Record<string, string> = {};
  members.forEach((m) => {
    names[m.id] = m.displayName;
  });
  return names;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getShoppingList(familyId: string): Promise<{
  items: ShoppingItemRow[];
  categories: (CategoryInfo & { sortOrder: number })[];
  memberNames: Record<string, string>;
}> {
  const [items, cats, memberNames] = await Promise.all([
    db
      .select()
      .from(shoppingItems)
      .where(eq(shoppingItems.familyId, familyId))
      .orderBy(asc(shoppingItems.productName)),
    getFamilyCategories(familyId),
    getMemberNames(familyId),
  ]);

  return { items, categories: cats, memberNames };
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** The unchecked item with this name, whatever its letter case. */
async function findActiveItem(
  familyId: string,
  name: string,
  exceptId?: string,
): Promise<{ id: string } | undefined> {
  const [item] = await db
    .select({ id: shoppingItems.id })
    .from(shoppingItems)
    .where(
      and(
        eq(shoppingItems.familyId, familyId),
        eq(shoppingItems.isChecked, false),
        sql`lower(${shoppingItems.productName}) = lower(${name})`,
        exceptId ? ne(shoppingItems.id, exceptId) : undefined,
      ),
    )
    .orderBy(desc(shoppingItems.createdAt))
    .limit(1);
  return item;
}

/** Tries before giving up on a product that several people keep changing. */
const MAX_ATTEMPTS = 5;

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: unknown };
  return e.code === '23505' || isUniqueViolation(e.cause);
}

export type AddItemResult =
  | { ok: true; item: ShoppingItemRow }
  | { ok: false; error: 'duplicate'; itemId: string };

/**
 * Add an unknown product to the family's catalog, inheriting the category of
 * its nearest semantic neighbour. Slow (OpenAI round trip) and best effort:
 * failures are logged, never thrown. Returns the detected category.
 */
async function learnProduct(
  name: string,
  familyId: string,
): Promise<string | null> {
  let categoryId: string | null = null;
  let embedding: number[] | null = null;

  if (isEmbeddingConfigured()) {
    // Over the limit, don't save the product either: once in the catalog it
    // counts as known and would never get a category guess again.
    if (!(await rateLimit('learnProduct', familyId)).ok) return null;
    try {
      embedding = await generateEmbedding(name);
      const [similar] = await findSimilarProducts(embedding, familyId, {
        threshold: 0.8,
        limit: 1,
        requireCategory: true,
      });
      categoryId = similar?.categoryId ?? null;
    } catch (err) {
      console.error('[learnProduct] Embedding lookup failed:', err);
    }
  }

  try {
    const productId = await saveLearnedProduct({ familyId, name, categoryId });
    if (embedding && productId) {
      await saveProductEmbedding(productId, embedding);
    }
  } catch (err) {
    console.error('[learnProduct] Saving product failed:', err);
  }

  return categoryId;
}

/**
 * Add a single item to the family's list. When `categoryId` is undefined the
 * category is auto-detected from the products table (exact match first, then
 * semantic search via embeddings), teaching the products table as a side
 * effect.
 *
 * With `deferLearning` an unknown product is inserted uncategorized right away
 * and the slow semantic part runs after the response; the category then
 * arrives through a realtime update.
 */
export async function addShoppingItem(params: {
  familyId: string;
  profileId: string;
  productName: string;
  quantity?: number;
  unit?: string;
  categoryId?: string | null;
  /** Client-generated id, so the UI can act on the item before we respond. */
  id?: string;
  deferLearning?: boolean;
}): Promise<AddItemResult> {
  const { familyId, profileId } = params;
  const trimmed = params.productName.trim();
  const autoDetect = params.categoryId === undefined;

  const [existing, knownProduct] = await Promise.all([
    findActiveItem(familyId, trimmed),
    autoDetect ? findKnownProduct(familyId, trimmed) : null,
  ]);

  if (existing) return { ok: false, error: 'duplicate', itemId: existing.id };

  const isUnknown = autoDetect && !knownProduct;

  let categoryId = params.categoryId ?? knownProduct?.categoryId ?? null;
  if (isUnknown && !params.deferLearning) {
    categoryId = await learnProduct(trimmed, familyId);
  }

  const insertItem = async () => {
    const [row] = await db
      .insert(shoppingItems)
      .values({
        id: params.id,
        familyId,
        productName: trimmed,
        categoryId,
        quantity: (params.quantity ?? 1).toString(),
        unit: params.unit ?? 'szt',
        addedBy: profileId,
      })
      .onConflictDoNothing()
      .returning();
    return row as ShoppingItemRow | undefined;
  };

  let [item] = await Promise.all([
    insertItem(),
    // Atomic increment — avoids the lost-update race of read-then-write.
    knownProduct
      ? db
          .update(products)
          .set({ usageCount: sql`${products.usageCount} + 1` })
          .where(eq(products.id, knownProduct.id))
      : null,
  ]);

  // Someone added the same product since the check above. If theirs is already
  // gone again, there is room for ours after all.
  for (let attempt = 2; !item; attempt++) {
    const winner = await findActiveItem(familyId, trimmed);
    if (winner) return { ok: false, error: 'duplicate', itemId: winner.id };
    if (attempt > MAX_ATTEMPTS) throw new Error('Item could not be added');
    item = await insertItem();
  }
  const added = item;

  notifyListUpdate(familyId);

  if (isUnknown && params.deferLearning) {
    after(async () => {
      const detected = await learnProduct(trimmed, familyId);
      if (!detected) return;
      await db
        .update(shoppingItems)
        .set({ categoryId: detected })
        .where(
          and(
            eq(shoppingItems.id, added.id),
            eq(shoppingItems.familyId, familyId),
            isNull(shoppingItems.categoryId),
          ),
        );
      await sendListUpdate(familyId);
    });
  }

  return { ok: true, item: added };
}

export type UpdateItemResult =
  | { ok: true; item: ShoppingItemRow }
  | { ok: false; error: 'not_found' }
  | { ok: false; error: 'duplicate'; itemId: string };

type UpdateItemParams = {
  familyId: string;
  itemId: string;
  patch: UpdateItemPatch;
  /** Profile credited as checkedBy when the patch checks the item. */
  actorProfileId: string;
};

/**
 * Update an item, always scoped to the family (id alone is never trusted).
 *
 * A product is on the active list only once. Unchecking an item whose product
 * was added again in the meantime therefore merges the two: the old item goes
 * away and the active one, with its own quantity, is returned. Renaming an
 * active item to a name already on the list is refused.
 */
export async function updateShoppingItem(
  params: UpdateItemParams,
): Promise<UpdateItemResult> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const result = await tryUpdateItem(params);
      if (result) return result;
    } catch (err) {
      // The same product appeared between the check and the write.
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error('Item kept changing, giving up');
}

/** Returns null when the list changed underneath and the caller should retry. */
async function tryUpdateItem(
  params: UpdateItemParams,
): Promise<UpdateItemResult | null> {
  const { familyId, itemId, patch, actorProfileId } = params;
  const own = and(
    eq(shoppingItems.id, itemId),
    eq(shoppingItems.familyId, familyId),
  );

  if (patch.isChecked === false || patch.productName !== undefined) {
    const [current] = await db.select().from(shoppingItems).where(own).limit(1);
    if (!current) return { ok: false, error: 'not_found' };

    const name = patch.productName?.trim() ?? current.productName;
    const unchecks = current.isChecked && patch.isChecked === false;
    const renamesActive =
      !(patch.isChecked ?? current.isChecked) && name !== current.productName;
    const active =
      unchecks || renamesActive
        ? await findActiveItem(familyId, name, itemId)
        : undefined;

    if (active && !unchecks) {
      return { ok: false, error: 'duplicate', itemId: active.id };
    }
    if (active) {
      // Values sent along with the uncheck still apply, now to the active item.
      const { quantity, unit, categoryId } = patch;
      const merged = await tryUpdateItem({
        ...params,
        itemId: active.id,
        patch: { quantity, unit, categoryId, isChecked: false },
      });
      // Gone in the meantime, so there is nothing to merge with any more.
      if (!merged?.ok) return null;

      // Only while it is still checked: someone may have unchecked it since,
      // making it the active item, and deleting that would lose the product.
      const deleted = await db
        .delete(shoppingItems)
        .where(and(own, eq(shoppingItems.isChecked, true)))
        .returning({ id: shoppingItems.id });
      if (deleted.length === 0) return null;

      notifyListUpdate(familyId);
      return merged;
    }
  }

  const updateSet: Partial<typeof shoppingItems.$inferInsert> = {};

  if (patch.productName !== undefined) {
    updateSet.productName = patch.productName.trim();
  }
  if (patch.quantity !== undefined) {
    updateSet.quantity = patch.quantity.toString();
  }
  if (patch.unit !== undefined) {
    updateSet.unit = patch.unit;
  }
  if (patch.categoryId !== undefined) {
    updateSet.categoryId = patch.categoryId;
  }
  if (patch.isChecked !== undefined) {
    updateSet.isChecked = patch.isChecked;
    updateSet.checkedBy = patch.isChecked ? actorProfileId : null;
    updateSet.checkedAt = patch.isChecked ? new Date() : null;
  }

  if (Object.keys(updateSet).length === 0) {
    return { ok: false, error: 'not_found' };
  }

  const [item] = await db
    .update(shoppingItems)
    .set(updateSet)
    .where(own)
    .returning();
  if (!item) return { ok: false, error: 'not_found' };

  notifyListUpdate(familyId);
  return { ok: true, item };
}

/** Delete an item scoped to the family. Returns false when not found. */
export async function deleteShoppingItem(params: {
  familyId: string;
  itemId: string;
}): Promise<boolean> {
  const { familyId, itemId } = params;

  const deleted = await db
    .delete(shoppingItems)
    .where(
      and(eq(shoppingItems.id, itemId), eq(shoppingItems.familyId, familyId)),
    )
    .returning({ id: shoppingItems.id });

  if (deleted.length === 0) return false;

  notifyListUpdate(familyId);
  return true;
}

/**
 * Add a whole list of items in one shot (agent bulk import). Duplicates —
 * against the active list and within the batch — are skipped, not errors.
 * Categories are matched by name (diacritic-insensitive) with a products-table
 * fallback. Embeddings are intentionally skipped: generating N embeddings in
 * one serverless request is too slow.
 */
export async function bulkAddShoppingItems(params: {
  familyId: string;
  profileId: string;
  items: BulkItemInput[];
}): Promise<{ added: ShoppingItemRow[]; skipped: string[] }> {
  const { familyId, profileId } = params;

  const cats = await getFamilyCategories(familyId);
  const categoryIndex = buildCategoryNameIndex(cats);

  const activeItems = await db
    .select({ productName: shoppingItems.productName })
    .from(shoppingItems)
    .where(
      and(
        eq(shoppingItems.familyId, familyId),
        eq(shoppingItems.isChecked, false),
      ),
    );

  const seenNames = new Set(
    activeItems.map((i) => i.productName.toLowerCase()),
  );

  // Resolve product-table categories for all names in a single query
  const inputNames = params.items
    .map((i) => i.productName.trim())
    .filter(Boolean);

  const productCategoryByName: Record<string, string | null> = {};
  if (inputNames.length > 0) {
    const knownProducts = await db
      .select({ name: products.name, categoryId: products.categoryId })
      .from(products)
      .where(
        and(
          inArray(
            sql`lower(${products.name})`,
            inputNames.map((n) => n.toLowerCase()),
          ),
          or(isNull(products.familyId), eq(products.familyId, familyId)),
        ),
      )
      .orderBy(...familyProductFirst);
    knownProducts.forEach((p) => {
      // The first match wins; any match beats "no category"
      productCategoryByName[p.name.toLowerCase()] ??= p.categoryId;
    });
  }

  const skipped: string[] = [];
  const toInsert: (typeof shoppingItems.$inferInsert)[] = [];

  for (const input of params.items) {
    const name = input.productName.trim();
    if (!name) continue;

    if (seenNames.has(name.toLowerCase())) {
      skipped.push(name);
      continue;
    }
    seenNames.add(name.toLowerCase());

    const matchedCategory = input.categoryName
      ? matchCategoryByName(categoryIndex, input.categoryName)
      : null;
    const categoryId =
      matchedCategory?.id ?? productCategoryByName[name.toLowerCase()] ?? null;

    const quantity = input.quantity && input.quantity > 0 ? input.quantity : 1;
    const unit = isValidUnit(input.unit) ? input.unit : 'szt';

    toInsert.push({
      familyId,
      productName: name,
      categoryId,
      quantity: quantity.toString(),
      unit,
      addedBy: profileId,
    });
  }

  if (toInsert.length === 0) return { added: [], skipped };

  const added = await db
    .insert(shoppingItems)
    .values(toInsert)
    .onConflictDoNothing()
    .returning();
  // Added by someone else since the check above.
  if (added.length < toInsert.length) {
    const addedNames = new Set(added.map((i) => i.productName));
    toInsert.forEach((i) => {
      if (!addedNames.has(i.productName)) skipped.push(i.productName);
    });
  }

  notifyListUpdate(familyId);
  return { added, skipped };
}
