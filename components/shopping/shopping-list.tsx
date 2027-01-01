'use client';

import { useEffect, useOptimistic, useState, useTransition } from 'react';
import { CheckCircle2, ShoppingCart, X } from 'lucide-react';
import { CategoryHeader } from './category-header';
import { CategoryFilters } from './category-filters';
import { AddProductInput, type NewProduct } from './add-product-input';
import { CheckedSection } from './checked-section';
import { ShoppingItem } from './shopping-item';
import { useProductCatalog } from './product-catalog-provider';
import {
  addProduct,
  clearCheckedItems,
  toggleShoppingItem,
  updateQuantity,
} from '@/app/(app)/actions';
import { settle } from '@/lib/settle';
import { saveListSnapshot } from '@/lib/shopping/list-snapshot';
import { useRealtimeShoppingList } from '@/hooks/use-realtime-shopping-list';

type ShoppingItemData = {
  id: string;
  product_name: string;
  category_id: string | null;
  quantity: string | null;
  unit: string | null;
  is_checked: boolean;
  added_by: string;
  checked_by: string | null;
  checked_at: string | null;
  created_at: string;
};

type Category = {
  id: string;
  name: string;
  icon: string;
  sort_order: number;
};

/** Everything needed to draw the list; also what is kept on the device. */
export type ShoppingListData = {
  items: ShoppingItemData[];
  categories: Category[];
  memberNames: Record<string, string>;
  familyId: string;
  currentUserId: string;
};

type GroupedItems = {
  category: Category | null;
  items: ShoppingItemData[];
};

type ListChange =
  | { type: 'add'; item: ShoppingItemData }
  | { type: 'toggle'; id: string; isChecked: boolean; userId: string }
  | { type: 'clear-checked' };

type ActionResult = { success: boolean; error?: string };

/** What the list will look like once the server confirms `change`. */
function applyChange(
  items: ShoppingItemData[],
  change: ListChange,
): ShoppingItemData[] {
  switch (change.type) {
    case 'add': {
      // Already confirmed by a refresh while the change was still pending
      if (items.some((i) => i.id === change.item.id)) return items;
      // Same (code point) order as the server's ORDER BY product_name
      const at = items.findIndex(
        (i) => i.product_name > change.item.product_name,
      );
      return at === -1
        ? [...items, change.item]
        : [...items.slice(0, at), change.item, ...items.slice(at)];
    }
    case 'toggle': {
      const target = items.find((i) => i.id === change.id);
      const key = target?.product_name.toLowerCase();
      // Added again in the meantime: the server merges the two (service.ts).
      const isMerged =
        !change.isChecked &&
        items.some(
          (i) =>
            i.id !== change.id &&
            !i.is_checked &&
            i.product_name.toLowerCase() === key,
        );
      if (isMerged) return items.filter((i) => i.id !== change.id);
      return items.map((i) =>
        i.id === change.id
          ? {
              ...i,
              is_checked: change.isChecked,
              checked_by: change.isChecked ? change.userId : null,
            }
          : i,
      );
    }
    case 'clear-checked':
      return items.filter((i) => !i.is_checked);
  }
}

export function ShoppingList({
  items: serverItems,
  categories,
  memberNames,
  familyId,
  currentUserId,
  preview = false,
  importSummary = null,
}: ShoppingListData & {
  /** Drawn from the device's copy: no realtime, nothing written back. */
  preview?: boolean;
  importSummary?: { added: number; skipped: number } | null;
}) {
  useRealtimeShoppingList(preview ? null : familyId);

  useEffect(() => {
    if (preview) return;
    saveListSnapshot({
      items: serverItems,
      categories,
      memberNames,
      familyId,
      currentUserId,
    });
  }, [preview, serverItems, categories, memberNames, familyId, currentUserId]);

  const { learn } = useProductCatalog();

  // Changes show up immediately and are rolled back by React if the server
  // rejects them (the optimistic layer disappears when the transition ends).
  const [items, applyOptimistic] = useOptimistic(serverItems, applyChange);
  const [, startTransition] = useTransition();
  const [listError, setListError] = useState<string | null>(null);
  const [visibleImportSummary, setVisibleImportSummary] = useState<{
    added: number;
    skipped: number;
  } | null>(importSummary);
  const [lastImportSummary, setLastImportSummary] = useState(importSummary);

  if (importSummary !== lastImportSummary) {
    setLastImportSummary(importSummary);
    if (importSummary) {
      setVisibleImportSummary(importSummary);
    }
  }

  useEffect(() => {
    if (!importSummary || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (url.searchParams.has('imported') || url.searchParams.has('skipped')) {
      url.searchParams.delete('imported');
      url.searchParams.delete('skipped');
      window.history.replaceState(
        window.history.state,
        '',
        url.pathname + url.search + url.hash,
      );
    }
  }, [importSummary]);

  const [activeFilter, setActiveFilter] = useState<string | null | 'all'>(
    'all',
  );

  // Separate active and checked items
  const activeItems = items.filter((item) => !item.is_checked);
  const checkedItems = items.filter((item) => item.is_checked);

  const handleAdd = (product: NewProduct): Promise<ActionResult> => {
    const key = product.name.toLowerCase();
    if (activeItems.some((i) => i.product_name.toLowerCase() === key)) {
      return Promise.resolve({
        success: false,
        error: 'Ten produkt już jest na liście',
      });
    }

    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      startTransition(async () => {
        applyOptimistic({
          type: 'add',
          item: {
            id,
            product_name: product.name,
            category_id: product.category?.id ?? null,
            quantity: product.quantity.toString(),
            unit: product.unit,
            is_checked: false,
            added_by: currentUserId,
            checked_by: null,
            checked_at: null,
            created_at: new Date().toISOString(),
          },
        });
        const result = await settle(
          addProduct(product.name, product.quantity, product.unit, id),
        );
        if (result.success) {
          learn({
            id,
            name: product.name,
            category_id: product.category?.id ?? null,
            category_name: product.category?.name ?? null,
            category_icon: product.category?.icon ?? null,
          });
        }
        resolve(result);
      });
    });
  };

  const runOptimistic = (
    change: ListChange,
    action: () => Promise<ActionResult>,
  ) => {
    setListError(null);
    startTransition(async () => {
      applyOptimistic(change);
      const result = await settle(action());
      if (!result.success) setListError(result.error ?? 'Wystąpił błąd');
    });
  };

  const handleToggle = (id: string, isChecked: boolean) =>
    runOptimistic(
      { type: 'toggle', id, isChecked, userId: currentUserId },
      () => toggleShoppingItem(id, isChecked),
    );

  const handleQuantityChange = async (id: string, quantity: number) => {
    const result = await settle(updateQuantity(id, quantity));
    // Set on success too: after quick clicks an earlier failure may be over.
    setListError(result.success ? null : (result.error ?? 'Wystąpił błąd'));
  };

  const handleClearChecked = () =>
    runOptimistic({ type: 'clear-checked' }, clearCheckedItems);

  const errorBanner = listError && (
    <p role="alert" className="px-5 pb-2 text-xs text-error-text">
      {listError}
    </p>
  );

  const formatProductsCount = (count: number) => {
    const abs = Math.abs(count);
    const mod10 = abs % 10;
    const mod100 = abs % 100;
    if (abs === 1) return `${count} produkt`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
      return `${count} produkty`;
    }
    return `${count} produktów`;
  };

  const importBanner = visibleImportSummary && (
    <div
      role="status"
      className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-mint-200 bg-mint-50 py-1.5 pr-1.5 pl-3.5 text-xs font-medium text-mint-600"
    >
      <span className="flex items-center gap-2">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-mint-500" />
        <span>
          {visibleImportSummary.added > 0
            ? visibleImportSummary.skipped > 0
              ? `Dodano ${formatProductsCount(visibleImportSummary.added)}, pominięto ${visibleImportSummary.skipped} (już na liście)`
              : `Dodano ${formatProductsCount(visibleImportSummary.added)} z importu`
            : `Wszystkie wybrane pozycje były już na liście (pominięto ${visibleImportSummary.skipped})`}
        </span>
      </span>
      <button
        type="button"
        onClick={() => setVisibleImportSummary(null)}
        aria-label="Zamknij komunikat"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-mint-600/80 hover:bg-mint-100 hover:text-mint-600"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );

  const checkedSection = (
    <CheckedSection
      items={checkedItems}
      memberNames={memberNames}
      onUncheck={(id) => handleToggle(id, false)}
      onClear={handleClearChecked}
    />
  );

  if (activeItems.length === 0) {
    return (
      <div className="pb-4">
        <div className="sticky top-0 z-20 bg-background/85 backdrop-blur-[12px]">
          <AddProductInput onAdd={handleAdd} />
          {importBanner}
          {errorBanner}
        </div>
        <EmptyState />
        {checkedSection}
      </div>
    );
  }

  // Group all active items by category (for filter chip counts)
  const allGrouped = groupByCategory(activeItems, categories);

  // Build category chips data from groups that have items
  const categoryChips = allGrouped
    .filter((g) => g.category !== null)
    .map((g) => ({
      id: g.category!.id,
      name: g.category!.name,
      count: g.items.length,
    }));

  const uncategorizedCount =
    allGrouped.find((g) => g.category === null)?.items.length ?? 0;

  // Apply filter
  const filteredGroups =
    activeFilter === 'all'
      ? allGrouped
      : allGrouped.filter((g) => {
          if (activeFilter === null) return g.category === null;
          return g.category?.id === activeFilter;
        });

  return (
    <div className="pb-4">
      <div className="sticky top-0 z-20 bg-background/85 backdrop-blur-[12px]">
        <AddProductInput onAdd={handleAdd} />
        {importBanner}
        {errorBanner}
        <CategoryFilters
          categories={categoryChips}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          uncategorizedCount={uncategorizedCount}
        />
      </div>

      {filteredGroups.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-text-tertiary">
          Brak pozycji w tej kategorii
        </div>
      ) : (
        filteredGroups.map((group) => {
          const isUncategorized = group.category === null;
          const categoryName = isUncategorized
            ? 'Do sklasyfikowania'
            : group.category!.name;
          const categoryIcon = isUncategorized
            ? 'CircleHelp'
            : group.category!.icon;

          return (
            <div key={isUncategorized ? 'uncategorized' : group.category!.id}>
              <CategoryHeader
                name={categoryName}
                icon={categoryIcon}
                count={group.items.length}
                isUncategorized={isUncategorized}
              />
              <div className="mx-4 rounded-2xl border border-border bg-surface shadow-sm">
                {group.items.map((item) => (
                  <ShoppingItem
                    key={item.id}
                    id={item.id}
                    productName={item.product_name}
                    quantity={parseFloat(item.quantity ?? '1')}
                    unit={item.unit ?? 'szt'}
                    isChecked={item.is_checked}
                    addedBy={item.added_by}
                    checkedBy={item.checked_by}
                    checkedAt={item.checked_at}
                    createdAt={item.created_at}
                    memberNames={memberNames}
                    isUncategorized={isUncategorized}
                    onToggle={(checked) => handleToggle(item.id, checked)}
                    onQuantityChange={(quantity) =>
                      handleQuantityChange(item.id, quantity)
                    }
                    categories={
                      isUncategorized
                        ? categories.map((c) => ({
                            id: c.id,
                            name: c.name,
                            icon: c.icon,
                          }))
                        : undefined
                    }
                  />
                ))}
              </div>
            </div>
          );
        })
      )}

      {checkedSection}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-surface-raised">
        <ShoppingCart size={32} className="text-text-tertiary" />
      </div>
      <h2 className="text-lg font-bold text-text-primary">Lista jest pusta</h2>
      <p className="mt-1 text-sm text-text-secondary">
        Dodaj pierwszy produkt!
      </p>
    </div>
  );
}

function groupByCategory(
  items: ShoppingItemData[],
  categories: Category[],
): GroupedItems[] {
  const categoryMap = new Map<string, Category>();
  categories.forEach((cat) => categoryMap.set(cat.id, cat));

  const groups = new Map<string | null, ShoppingItemData[]>();

  items.forEach((item) => {
    const key = item.category_id;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(item);
  });

  const result: GroupedItems[] = [];

  // Uncategorized first
  const uncategorized = groups.get(null);
  if (uncategorized) {
    result.push({ category: null, items: uncategorized });
  }

  // Sorted categories
  const sortedCategoryIds = Array.from(groups.keys())
    .filter((k) => k !== null)
    .sort((a, b) => {
      const catA = categoryMap.get(a!);
      const catB = categoryMap.get(b!);
      return (catA?.sort_order ?? 99) - (catB?.sort_order ?? 99);
    });

  sortedCategoryIds.forEach((catId) => {
    const cat = categoryMap.get(catId!);
    if (cat) {
      result.push({ category: cat, items: groups.get(catId)! });
    }
  });

  return result;
}
