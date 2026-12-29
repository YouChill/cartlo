'use server';

import { revalidatePath } from 'next/cache';
import { eq, and, asc, desc, or, isNull, inArray } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  profiles,
  templates,
  templateItems,
  shoppingItems,
  categories,
} from '@/lib/db/schema';
import { isCategoryVisibleToFamily } from '@/lib/db/scope';
import { notifyListUpdate } from '@/lib/pusher/server';
import { findKnownProduct } from '@/lib/shopping/family-products';
import {
  NAME_ERROR,
  QUANTITY_ERROR,
  UNIT_ERROR,
  isValidQuantity,
  isValidUnit,
  parseName,
} from '@/lib/shopping/validation';
import { removeDiacritics } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TemplateItemData = {
  id: string;
  product_name: string;
  category_id: string | null;
  category_name: string | null;
  category_icon: string | null;
  quantity: number;
  unit: string;
  sort_order: number;
};

export type TemplateData = {
  id: string;
  name: string;
  created_at: string;
  items: TemplateItemData[];
};

// ---------------------------------------------------------------------------
// Unit helpers – maps category icons to default units
// ---------------------------------------------------------------------------

const CATEGORY_UNIT_MAP: Record<string, string> = {
  // Weight-based categories
  Beef: 'g',
  Fish: 'g',
  // Piece-based (default)
  Apple: 'szt',
  Milk: 'szt',
  Croissant: 'szt',
  Snowflake: 'szt',
  CupSoda: 'szt',
  Cookie: 'szt',
  FlaskRound: 'szt',
  SprayCan: 'szt',
  ShowerHead: 'szt',
  Home: 'szt',
  Package: 'szt',
};

function getDefaultUnitForCategory(categoryIcon: string | null): string {
  if (!categoryIcon) return 'szt';
  return CATEGORY_UNIT_MAP[categoryIcon] ?? 'szt';
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getTemplates(): Promise<TemplateData[]> {
  const userId = await getCurrentUserId();
  if (!userId) return [];

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId) return [];

  const templatesList = await db
    .select({
      id: templates.id,
      name: templates.name,
      created_at: templates.createdAt,
    })
    .from(templates)
    .where(eq(templates.familyId, profile.familyId))
    .orderBy(asc(templates.createdAt));

  if (templatesList.length === 0) return [];

  const templateIds = templatesList.map((t) => t.id);

  const items = await db
    .select({
      id: templateItems.id,
      template_id: templateItems.templateId,
      product_name: templateItems.productName,
      category_id: templateItems.categoryId,
      quantity: templateItems.quantity,
      unit: templateItems.unit,
      sort_order: templateItems.sortOrder,
    })
    .from(templateItems)
    .where(inArray(templateItems.templateId, templateIds))
    .orderBy(asc(templateItems.sortOrder));

  const categoryIds = [
    ...new Set(items.map((i) => i.category_id).filter(Boolean)),
  ] as string[];

  const categoryMap: Record<string, { name: string; icon: string }> = {};
  if (categoryIds.length > 0) {
    const cats = await db
      .select({
        id: categories.id,
        name: categories.name,
        icon: categories.icon,
      })
      .from(categories)
      .where(inArray(categories.id, categoryIds));
    cats.forEach((c) => {
      categoryMap[c.id] = { name: c.name, icon: c.icon };
    });
  }

  return templatesList.map((t) => ({
    id: t.id,
    name: t.name,
    created_at: t.created_at.toISOString(),
    items: items
      .filter((i) => i.template_id === t.id)
      .map((i) => ({
        id: i.id,
        product_name: i.product_name,
        category_id: i.category_id,
        category_name: i.category_id
          ? (categoryMap[i.category_id]?.name ?? null)
          : null,
        category_icon: i.category_id
          ? (categoryMap[i.category_id]?.icon ?? null)
          : null,
        quantity: parseFloat(i.quantity),
        unit: i.unit,
        sort_order: i.sort_order,
      })),
  }));
}

// ---------------------------------------------------------------------------
// Template CRUD
// ---------------------------------------------------------------------------

export async function createTemplate(
  name: string,
): Promise<{ success: boolean; error?: string; id?: string }> {
  const trimmed = parseName(name);
  if (!trimmed) return { success: false, error: NAME_ERROR };

  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  const [template] = await db
    .insert(templates)
    .values({ familyId: profile.familyId, name: trimmed, createdBy: userId })
    .returning({ id: templates.id });

  revalidatePath('/templates');
  return { success: true, id: template.id };
}

export async function deleteTemplate(
  templateId: string,
): Promise<{ success: boolean; error?: string }> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  const result = await db
    .delete(templates)
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .returning({ id: templates.id });

  if (result.length === 0)
    return { success: false, error: 'Szablon nie istnieje' };

  revalidatePath('/templates');
  return { success: true };
}

export async function renameTemplate(
  templateId: string,
  name: string,
): Promise<{ success: boolean; error?: string }> {
  const trimmed = parseName(name);
  if (!trimmed) return { success: false, error: NAME_ERROR };

  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  const result = await db
    .update(templates)
    .set({ name: trimmed })
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .returning({ id: templates.id });

  if (result.length === 0)
    return { success: false, error: 'Szablon nie istnieje' };

  revalidatePath('/templates');
  return { success: true };
}

export async function duplicateTemplate(
  templateId: string,
): Promise<{ success: boolean; error?: string; template?: TemplateData }> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Fetch source template (verify it belongs to user's family)
  const [source] = await db
    .select({ id: templates.id, name: templates.name })
    .from(templates)
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!source) return { success: false, error: 'Szablon nie istnieje' };

  // Create copy
  const [newTemplate] = await db
    .insert(templates)
    .values({
      familyId: profile.familyId,
      name: `${source.name} (kopia)`,
      createdBy: userId,
    })
    .returning({ id: templates.id, createdAt: templates.createdAt });

  // Copy items
  const sourceItems = await db
    .select({
      productName: templateItems.productName,
      categoryId: templateItems.categoryId,
      quantity: templateItems.quantity,
      unit: templateItems.unit,
      sortOrder: templateItems.sortOrder,
    })
    .from(templateItems)
    .where(eq(templateItems.templateId, templateId))
    .orderBy(asc(templateItems.sortOrder));

  if (sourceItems.length > 0) {
    await db.insert(templateItems).values(
      sourceItems.map((item) => ({
        templateId: newTemplate.id,
        productName: item.productName,
        categoryId: item.categoryId,
        quantity: item.quantity,
        unit: item.unit,
        sortOrder: item.sortOrder,
      })),
    );
  }

  // Fetch the new template's items with categories for the response
  const newItems = await db
    .select({
      id: templateItems.id,
      product_name: templateItems.productName,
      category_id: templateItems.categoryId,
      quantity: templateItems.quantity,
      unit: templateItems.unit,
      sort_order: templateItems.sortOrder,
    })
    .from(templateItems)
    .where(eq(templateItems.templateId, newTemplate.id))
    .orderBy(asc(templateItems.sortOrder));

  const categoryIds = [
    ...new Set(newItems.map((i) => i.category_id).filter(Boolean)),
  ] as string[];

  const categoryMap: Record<string, { name: string; icon: string }> = {};
  if (categoryIds.length > 0) {
    const cats = await db
      .select({
        id: categories.id,
        name: categories.name,
        icon: categories.icon,
      })
      .from(categories)
      .where(inArray(categories.id, categoryIds));
    cats.forEach((c) => {
      categoryMap[c.id] = { name: c.name, icon: c.icon };
    });
  }

  revalidatePath('/templates');
  return {
    success: true,
    template: {
      id: newTemplate.id,
      name: `${source.name} (kopia)`,
      created_at: newTemplate.createdAt.toISOString(),
      items: newItems.map((i) => ({
        id: i.id,
        product_name: i.product_name,
        category_id: i.category_id,
        category_name: i.category_id
          ? (categoryMap[i.category_id]?.name ?? null)
          : null,
        category_icon: i.category_id
          ? (categoryMap[i.category_id]?.icon ?? null)
          : null,
        quantity: parseFloat(i.quantity),
        unit: i.unit,
        sort_order: i.sort_order,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Template Item CRUD
// ---------------------------------------------------------------------------

export async function addTemplateItem(
  templateId: string,
  productName: string,
  categoryId?: string | null,
): Promise<{
  success: boolean;
  error?: string;
  id?: string;
  unit?: string;
}> {
  const trimmed = parseName(productName);
  if (!trimmed) return { success: false, error: NAME_ERROR };

  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Verify the target template belongs to the caller's family — without this a
  // user could add items to any family's template (IDOR).
  const [template] = await db
    .select({ id: templates.id })
    .from(templates)
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!template) return { success: false, error: 'Szablon nie istnieje' };

  let resolvedCategoryId = categoryId ?? null;
  let categoryIcon: string | null = null;

  if (categoryId === undefined) {
    const knownProduct = await findKnownProduct(profile.familyId, trimmed);
    resolvedCategoryId = knownProduct?.categoryId ?? null;
  } else if (
    resolvedCategoryId &&
    !(await isCategoryVisibleToFamily(resolvedCategoryId, profile.familyId))
  ) {
    // A client-supplied category must be global or owned by this family.
    resolvedCategoryId = null;
  }

  // Resolve category icon for default unit detection
  if (resolvedCategoryId) {
    const [cat] = await db
      .select({ icon: categories.icon })
      .from(categories)
      .where(eq(categories.id, resolvedCategoryId))
      .limit(1);
    categoryIcon = cat?.icon ?? null;
  }

  const defaultUnit = getDefaultUnitForCategory(categoryIcon);

  const existingItems = await db
    .select({ sortOrder: templateItems.sortOrder })
    .from(templateItems)
    .where(eq(templateItems.templateId, templateId))
    .orderBy(desc(templateItems.sortOrder))
    .limit(1);

  const nextSortOrder = (existingItems[0]?.sortOrder ?? -1) + 1;

  const [inserted] = await db
    .insert(templateItems)
    .values({
      templateId,
      productName: trimmed,
      categoryId: resolvedCategoryId,
      quantity: '1',
      unit: defaultUnit,
      sortOrder: nextSortOrder,
    })
    .returning({ id: templateItems.id });

  revalidatePath('/templates');
  return { success: true, id: inserted.id, unit: defaultUnit };
}

export async function removeTemplateItem(
  itemId: string,
): Promise<{ success: boolean; error?: string }> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Verify item belongs to a template owned by user's family
  const [item] = await db
    .select({ id: templateItems.id })
    .from(templateItems)
    .innerJoin(templates, eq(templateItems.templateId, templates.id))
    .where(
      and(
        eq(templateItems.id, itemId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!item) return { success: false, error: 'Element nie istnieje' };

  await db.delete(templateItems).where(eq(templateItems.id, itemId));

  revalidatePath('/templates');
  return { success: true };
}

export async function updateTemplateItem(
  itemId: string,
  data: {
    productName?: string;
    categoryId?: string | null;
    quantity?: number;
    unit?: string;
  },
): Promise<{ success: boolean; error?: string }> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Verify item belongs to a template owned by user's family
  const [item] = await db
    .select({ id: templateItems.id })
    .from(templateItems)
    .innerJoin(templates, eq(templateItems.templateId, templates.id))
    .where(
      and(
        eq(templateItems.id, itemId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!item) return { success: false, error: 'Element nie istnieje' };

  const updateSet: Record<string, unknown> = {};

  if (data.productName !== undefined) {
    const trimmed = parseName(data.productName);
    if (!trimmed) return { success: false, error: NAME_ERROR };
    updateSet.productName = trimmed;

    // Auto-resolve category if not explicitly provided
    if (data.categoryId === undefined) {
      const knownProduct = await findKnownProduct(profile.familyId, trimmed);
      updateSet.categoryId = knownProduct?.categoryId ?? null;
    }
  }

  if (data.categoryId !== undefined) {
    // A client-supplied category must be global or owned by this family.
    if (
      data.categoryId &&
      !(await isCategoryVisibleToFamily(data.categoryId, profile.familyId))
    ) {
      updateSet.categoryId = null;
    } else {
      updateSet.categoryId = data.categoryId;
    }
  }

  if (data.quantity !== undefined) {
    if (!isValidQuantity(data.quantity))
      return { success: false, error: QUANTITY_ERROR };
    updateSet.quantity = data.quantity.toString();
  }

  if (data.unit !== undefined) {
    if (!isValidUnit(data.unit)) return { success: false, error: UNIT_ERROR };
    updateSet.unit = data.unit;
  }

  if (Object.keys(updateSet).length === 0) {
    return { success: true };
  }

  await db
    .update(templateItems)
    .set(updateSet)
    .where(eq(templateItems.id, itemId));

  revalidatePath('/templates');
  return { success: true };
}

// ---------------------------------------------------------------------------
// Reorder items
// ---------------------------------------------------------------------------

export async function reorderTemplateItems(
  templateId: string,
  itemIds: string[],
): Promise<{ success: boolean; error?: string }> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Verify template belongs to user's family
  const [template] = await db
    .select({ id: templates.id })
    .from(templates)
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!template) return { success: false, error: 'Szablon nie istnieje' };

  // Update sort_order for each item based on its position in the array
  const updates = itemIds.map((id, index) =>
    db
      .update(templateItems)
      .set({ sortOrder: index })
      .where(
        and(eq(templateItems.id, id), eq(templateItems.templateId, templateId)),
      ),
  );

  await Promise.all(updates);

  revalidatePath('/templates');
  return { success: true };
}

export async function sortTemplateItemsByCategory(
  templateId: string,
): Promise<{ success: boolean; error?: string; sortedIds?: string[] }> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Verify template belongs to user's family
  const [tmpl] = await db
    .select({ id: templates.id })
    .from(templates)
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!tmpl) return { success: false, error: 'Szablon nie istnieje' };

  // Fetch items with category info
  const items = await db
    .select({
      id: templateItems.id,
      productName: templateItems.productName,
      categoryId: templateItems.categoryId,
    })
    .from(templateItems)
    .where(eq(templateItems.templateId, templateId));

  if (items.length === 0) return { success: true, sortedIds: [] };

  // Fetch categories for sort order
  const categoryIds = [
    ...new Set(items.map((i) => i.categoryId).filter(Boolean)),
  ] as string[];

  const categoryMap: Record<string, { sortOrder: number; name: string }> = {};
  if (categoryIds.length > 0) {
    const cats = await db
      .select({
        id: categories.id,
        name: categories.name,
        sortOrder: categories.sortOrder,
      })
      .from(categories)
      .where(inArray(categories.id, categoryIds));
    cats.forEach((c) => {
      categoryMap[c.id] = { sortOrder: c.sortOrder, name: c.name };
    });
  }

  // Sort: by category sort_order, then alphabetically by product name
  // Items without category go to the end
  const sorted = [...items].sort((a, b) => {
    const catA = a.categoryId ? categoryMap[a.categoryId] : null;
    const catB = b.categoryId ? categoryMap[b.categoryId] : null;

    const orderA = catA?.sortOrder ?? 9999;
    const orderB = catB?.sortOrder ?? 9999;

    if (orderA !== orderB) return orderA - orderB;

    // Same category — sort alphabetically
    return a.productName.localeCompare(b.productName, 'pl');
  });

  const sortedIds = sorted.map((i) => i.id);

  // Update sort_order
  const updates = sortedIds.map((id, index) =>
    db
      .update(templateItems)
      .set({ sortOrder: index })
      .where(eq(templateItems.id, id)),
  );

  await Promise.all(updates);

  revalidatePath('/templates');
  return { success: true, sortedIds };
}

// ---------------------------------------------------------------------------
// Import template from JSON
// ---------------------------------------------------------------------------

export type ImportTemplateItem = {
  product_name: string;
  category?: string | null;
  quantity?: number;
  unit?: string;
};

export type ImportTemplatePayload = {
  name: string;
  items: ImportTemplateItem[];
};

const MAX_IMPORT_ITEMS = 500;

/** Files are often written by hand: accept "2" as 2, and no amount as 1. */
function parseImportQuantity(value: unknown): unknown {
  if (value == null || value === '') return 1;
  return typeof value === 'string' ? Number(value) : value;
}

export async function importTemplate(
  payload: ImportTemplatePayload,
): Promise<{ success: boolean; error?: string; template?: TemplateData }> {
  const name = parseName(payload.name);
  if (!name) return { success: false, error: NAME_ERROR };

  if (!Array.isArray(payload.items) || payload.items.length === 0)
    return {
      success: false,
      error: 'Szablon musi zawierać przynajmniej jeden produkt',
    };

  if (payload.items.length > MAX_IMPORT_ITEMS)
    return {
      success: false,
      error: `Szablon może mieć najwyżej ${MAX_IMPORT_ITEMS} produktów`,
    };

  // Checked before anything is written, so a bad file leaves nothing behind.
  const badIndex = payload.items.findIndex(
    (item) =>
      !parseName(item?.product_name) ||
      !isValidQuantity(parseImportQuantity(item.quantity)),
  );
  if (badIndex !== -1)
    return {
      success: false,
      error: `Pozycja ${badIndex + 1}: nieprawidłowa nazwa lub ilość`,
    };

  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Fetch all categories for name matching
  const allCategories = await db
    .select({ id: categories.id, name: categories.name, icon: categories.icon })
    .from(categories)
    .where(
      or(
        isNull(categories.familyId),
        eq(categories.familyId, profile.familyId),
      ),
    );

  const categoryByName: Record<
    string,
    { id: string; name: string; icon: string }
  > = {};
  allCategories.forEach((c) => {
    // Index by both the original name and the diacritic-stripped version
    // so imports work regardless of whether names use Polish characters or not.
    categoryByName[c.name.toLowerCase()] = {
      id: c.id,
      name: c.name,
      icon: c.icon,
    };
    categoryByName[removeDiacritics(c.name).toLowerCase()] = {
      id: c.id,
      name: c.name,
      icon: c.icon,
    };
  });

  // Create template
  const [template] = await db
    .insert(templates)
    .values({ familyId: profile.familyId, name, createdBy: userId })
    .returning({ id: templates.id, createdAt: templates.createdAt });

  // Insert items
  const itemsToInsert = payload.items.map((item, index) => {
    const productName = item.product_name.trim();

    // Try exact match first, then diacritic-stripped match
    const matchedCategory =
      typeof item.category === 'string'
        ? (categoryByName[item.category.toLowerCase()] ??
          categoryByName[removeDiacritics(item.category).toLowerCase()] ??
          null)
        : null;

    const unit = isValidUnit(item.unit) ? item.unit : 'szt';
    const quantity = parseImportQuantity(item.quantity);

    return {
      templateId: template.id,
      productName,
      categoryId: matchedCategory?.id ?? null,
      quantity: String(quantity),
      unit,
      sortOrder: index,
    };
  });

  await db.insert(templateItems).values(itemsToInsert);

  // Fetch inserted items for response
  const newItems = await db
    .select({
      id: templateItems.id,
      product_name: templateItems.productName,
      category_id: templateItems.categoryId,
      quantity: templateItems.quantity,
      unit: templateItems.unit,
      sort_order: templateItems.sortOrder,
    })
    .from(templateItems)
    .where(eq(templateItems.templateId, template.id))
    .orderBy(asc(templateItems.sortOrder));

  const categoryMap: Record<string, { name: string; icon: string }> = {};
  allCategories.forEach((c) => {
    categoryMap[c.id] = { name: c.name, icon: c.icon };
  });

  revalidatePath('/templates');
  return {
    success: true,
    template: {
      id: template.id,
      name,
      created_at: template.createdAt.toISOString(),
      items: newItems.map((i) => ({
        id: i.id,
        product_name: i.product_name,
        category_id: i.category_id,
        category_name: i.category_id
          ? (categoryMap[i.category_id]?.name ?? null)
          : null,
        category_icon: i.category_id
          ? (categoryMap[i.category_id]?.icon ?? null)
          : null,
        quantity: parseFloat(i.quantity),
        unit: i.unit,
        sort_order: i.sort_order,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Use template (add to shopping list)
// ---------------------------------------------------------------------------

export async function applyTemplate(templateId: string): Promise<{
  success: boolean;
  error?: string;
  added?: number;
  skipped?: number;
}> {
  const userId = await getCurrentUserId();
  if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId)
    return { success: false, error: 'Nie należysz do rodziny' };

  // Verify template belongs to user's family
  const [tmplCheck] = await db
    .select({ id: templates.id })
    .from(templates)
    .where(
      and(
        eq(templates.id, templateId),
        eq(templates.familyId, profile.familyId),
      ),
    )
    .limit(1);

  if (!tmplCheck) return { success: false, error: 'Szablon nie istnieje' };

  const items = await db
    .select({
      productName: templateItems.productName,
      categoryId: templateItems.categoryId,
      quantity: templateItems.quantity,
      unit: templateItems.unit,
    })
    .from(templateItems)
    .where(eq(templateItems.templateId, templateId))
    .orderBy(asc(templateItems.sortOrder));

  if (items.length === 0)
    return { success: false, error: 'Szablon jest pusty' };

  const activeItems = await db
    .select({ productName: shoppingItems.productName })
    .from(shoppingItems)
    .where(
      and(
        eq(shoppingItems.familyId, profile.familyId),
        eq(shoppingItems.isChecked, false),
      ),
    );

  const activeNames = new Set(
    activeItems.map((i) => i.productName.toLowerCase()),
  );

  // Skips what is on the list as well as repeats within the template.
  const toInsert = items.filter((item) => {
    const key = item.productName.toLowerCase();
    if (activeNames.has(key)) return false;
    activeNames.add(key);
    return true;
  });

  if (toInsert.length === 0) {
    return {
      success: false,
      error: 'Wszystkie produkty z szablonu są już na liście',
    };
  }

  // Persist quantity and unit to their own columns — never fold them into the
  // product name (that breaks dedup, category-by-name updates, and the UI).
  const added = await db
    .insert(shoppingItems)
    .values(
      toInsert.map((item) => ({
        familyId: profile.familyId!,
        productName: item.productName,
        categoryId: item.categoryId,
        quantity: item.quantity,
        unit: item.unit,
        addedBy: userId,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: shoppingItems.id });

  revalidatePath('/');
  revalidatePath('/templates');
  notifyListUpdate(profile.familyId);

  return {
    success: true,
    added: added.length,
    skipped: items.length - added.length,
  };
}
