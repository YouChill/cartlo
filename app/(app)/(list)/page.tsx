import { redirect } from 'next/navigation';
import { getCurrentUserId } from '@/lib/auth';
import { getUserProfile } from '@/lib/profile';
import { getShoppingList } from '@/lib/shopping/service';
import { ShoppingList } from '@/components/shopping/shopping-list';

type Props = {
  searchParams?: Promise<{ imported?: string; skipped?: string }>;
};

function parseCount(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  return parseInt(value, 10);
}

export default async function ListPage({ searchParams }: Props = {}) {
  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  const profile = await getUserProfile(userId);
  if (!profile?.familyId) redirect('/onboarding');

  const [resolvedParams, { items, categories, memberNames }] =
    await Promise.all([searchParams, getShoppingList(profile.familyId)]);
  const { imported, skipped } = resolvedParams ?? {};

  const importedCount = parseCount(imported);
  const skippedCount = parseCount(skipped) ?? 0;
  const importSummary =
    importedCount !== null && (importedCount > 0 || skippedCount > 0)
      ? { added: importedCount, skipped: skippedCount }
      : null;

  // Serialize for client components (snake_case props, dates as strings)
  const serializedItems = items.map((item) => ({
    id: item.id,
    product_name: item.productName,
    category_id: item.categoryId,
    quantity: item.quantity,
    unit: item.unit,
    is_checked: item.isChecked,
    added_by: item.addedBy,
    checked_by: item.checkedBy,
    checked_at: item.checkedAt?.toISOString() ?? null,
    created_at: item.createdAt.toISOString(),
  }));

  const serializedCategories = categories.map((c) => ({
    id: c.id,
    name: c.name,
    icon: c.icon,
    sort_order: c.sortOrder,
  }));

  return (
    <ShoppingList
      items={serializedItems}
      categories={serializedCategories}
      memberNames={memberNames}
      familyId={profile.familyId}
      currentUserId={userId}
      importSummary={importSummary}
    />
  );
}
