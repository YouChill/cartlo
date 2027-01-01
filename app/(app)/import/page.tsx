import { redirect } from 'next/navigation';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import {
  buildLoginRedirectPath,
  buildOnboardingRedirectPath,
} from '@/lib/auth-redirect';
import { db } from '@/lib/db';
import { products, shoppingItems } from '@/lib/db/schema';
import { getUserProfile } from '@/lib/profile';
import { familyProductFirst } from '@/lib/shopping/family-products';
import { parseImportEntries } from '@/lib/shopping/import-url';
import {
  buildCategoryNameIndex,
  getFamilyCategories,
  matchCategoryByName,
} from '@/lib/shopping/service';
import { ImportClient, type PreviewImportItem } from './import-client';

export const metadata = {
  title: 'Import listy zakupów — Cartlo',
};

type Props = {
  searchParams: Promise<{ i?: string | string[] }>;
};

export default async function ImportPage({ searchParams }: Props) {
  const { i } = await searchParams;

  const queryParams = new URLSearchParams();
  if (Array.isArray(i)) {
    i.forEach((value) => queryParams.append('i', value));
  } else if (typeof i === 'string') {
    queryParams.append('i', i);
  }
  const query = queryParams.toString();
  const currentImportPath = query ? `/import?${query}` : '/import';

  const userId = await getCurrentUserId();
  if (!userId) {
    redirect(buildLoginRedirectPath('/import', query ? `?${query}` : ''));
  }

  const profile = await getUserProfile(userId);
  if (!profile?.familyId) {
    redirect(buildOnboardingRedirectPath(currentImportPath));
  }

  const parsed = parseImportEntries(i);

  if (parsed.items.length === 0) {
    return (
      <ImportClient
        key={query}
        items={[]}
        truncated={parsed.truncated}
        truncatedCount={parsed.truncatedCount}
        skippedInvalidCount={parsed.skippedInvalidCount}
        skippedDuplicateCount={parsed.skippedDuplicateCount}
      />
    );
  }

  const lowerNames = parsed.items.map((item) => item.productName.toLowerCase());

  const [cats, activeItems, knownProducts] = await Promise.all([
    getFamilyCategories(profile.familyId),
    db
      .select({ productName: shoppingItems.productName })
      .from(shoppingItems)
      .where(
        and(
          eq(shoppingItems.familyId, profile.familyId),
          eq(shoppingItems.isChecked, false),
        ),
      ),
    db
      .select({ name: products.name, categoryId: products.categoryId })
      .from(products)
      .where(
        and(
          inArray(sql`lower(${products.name})`, lowerNames),
          or(
            isNull(products.familyId),
            eq(products.familyId, profile.familyId),
          ),
        ),
      )
      .orderBy(...familyProductFirst),
  ]);

  const categoryIndex = buildCategoryNameIndex(cats);
  const categoryById = new Map(cats.map((c) => [c.id, c]));
  const activeNameSet = new Set(
    activeItems.map((item) => item.productName.toLowerCase()),
  );

  const productCategoryByName: Record<string, string | null> = {};
  knownProducts.forEach((p) => {
    productCategoryByName[p.name.toLowerCase()] ??= p.categoryId;
  });

  const previewItems: PreviewImportItem[] = parsed.items.map((item, idx) => {
    const key = item.productName.toLowerCase();
    const matchedByUrl = item.category
      ? matchCategoryByName(categoryIndex, item.category)
      : null;
    const fallbackCategoryId = productCategoryByName[key] ?? null;
    const resolved =
      matchedByUrl ??
      (fallbackCategoryId
        ? (categoryById.get(fallbackCategoryId) ?? null)
        : null);

    return {
      key: `${idx}-${key}`,
      productName: item.productName,
      quantity: item.quantity,
      unit: item.unit,
      rawCategory: item.category,
      resolvedCategory: resolved
        ? { id: resolved.id, name: resolved.name, icon: resolved.icon }
        : null,
      alreadyOnList: activeNameSet.has(key),
    };
  });

  return (
    <ImportClient
      key={query}
      items={previewItems}
      truncated={parsed.truncated}
      truncatedCount={parsed.truncatedCount}
      skippedInvalidCount={parsed.skippedInvalidCount}
      skippedDuplicateCount={parsed.skippedDuplicateCount}
    />
  );
}
