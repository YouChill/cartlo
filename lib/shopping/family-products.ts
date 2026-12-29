import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { products } from '@/lib/db/schema';

// Product names match case-insensitively everywhere. Compare with lower(),
// never ILIKE: names such as "Mleko 2%" contain LIKE wildcards.

/** The family's own row beats the global one, then the most used wins. */
export const familyProductFirst = [
  desc(sql`${products.familyId} IS NOT NULL`),
  desc(products.usageCount),
];

/** The catalog entry that applies to a family for this product name. */
export async function findKnownProduct(
  familyId: string,
  name: string,
): Promise<{ id: string; categoryId: string | null } | null> {
  const [product] = await db
    .select({ id: products.id, categoryId: products.categoryId })
    .from(products)
    .where(
      and(
        sql`lower(${products.name}) = lower(${name.trim()})`,
        or(isNull(products.familyId), eq(products.familyId, familyId)),
      ),
    )
    .orderBy(...familyProductFirst)
    .limit(1);
  return product ?? null;
}

const isFamilyProduct = (familyId: string, name: string) =>
  and(
    eq(products.familyId, familyId),
    sql`lower(${products.name}) = lower(${name})`,
  );

/**
 * Save a product seen for the first time, with a guessed category. If it was
 * created in the meantime, count the use and keep a category it already has.
 */
export async function saveLearnedProduct(params: {
  familyId: string;
  name: string;
  categoryId: string | null;
}): Promise<string | null> {
  const { familyId, name, categoryId } = params;

  const [inserted] = await db
    .insert(products)
    .values({ name, categoryId, familyId, usageCount: 1 })
    .onConflictDoNothing()
    .returning({ id: products.id });
  if (inserted) return inserted.id;

  const [updated] = await db
    .update(products)
    .set({
      categoryId: sql`COALESCE(${products.categoryId}, ${categoryId}::uuid)`,
      usageCount: sql`${products.usageCount} + 1`,
    })
    .where(isFamilyProduct(familyId, name))
    .returning({ id: products.id });
  return updated?.id ?? null;
}

/**
 * Set the category a family uses for a product, creating the family's own row
 * when there is none. Never touches the global product, which other families
 * share. Returns the row's id.
 */
export async function setFamilyProductCategory(params: {
  familyId: string;
  name: string;
  categoryId: string;
}): Promise<string | null> {
  const { familyId, name, categoryId } = params;

  const update = () =>
    db
      .update(products)
      .set({ categoryId })
      .where(isFamilyProduct(familyId, name))
      .returning({ id: products.id });

  const [updated] = await update();
  if (updated) return updated.id;

  const [inserted] = await db
    .insert(products)
    .values({ name, categoryId, familyId, usageCount: 1 })
    .onConflictDoNothing()
    .returning({ id: products.id });
  if (inserted) return inserted.id;

  // Someone else created the row in between.
  const [retried] = await update();
  return retried?.id ?? null;
}
