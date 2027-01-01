'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Check,
  CheckSquare,
  Download,
  Info,
  Loader2,
  Square,
  Tag,
} from 'lucide-react';
import { CategoryIcon } from '@/components/category-icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MAX_IMPORT_ITEMS, type ImportUnit } from '@/lib/shopping/import-url';
import { importShoppingItems, type ImportItemPayload } from './actions';

export type PreviewImportItem = {
  key: string;
  productName: string;
  quantity: number;
  unit: ImportUnit;
  rawCategory?: string;
  resolvedCategory: {
    id: string;
    name: string;
    icon: string;
  } | null;
  alreadyOnList: boolean;
};

type ImportClientProps = {
  items: PreviewImportItem[];
  truncated: boolean;
  truncatedCount: number;
  skippedInvalidCount: number;
  skippedDuplicateCount: number;
};

function formatQuantity(qty: number): string {
  return qty % 1 === 0 ? qty.toFixed(0) : qty.toString().replace('.', ',');
}

function pluralizePolish(
  count: number,
  one: string,
  few: string,
  many: string,
): string {
  const abs = Math.abs(count);
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (abs === 1) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function isNextRedirectError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'digest' in err &&
    typeof (err as { digest?: unknown }).digest === 'string' &&
    (err as { digest: string }).digest.startsWith('NEXT_REDIRECT')
  );
}

export function ImportClient({
  items,
  truncated,
  truncatedCount,
  skippedInvalidCount,
  skippedDuplicateCount,
}: ImportClientProps) {
  const importableItems = items.filter((item) => !item.alreadyOnList);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () => new Set(importableItems.map((item) => item.key)),
  );
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  if (items.length === 0) {
    return (
      <div className="px-4 py-12">
        <div className="flex flex-col items-center rounded-2xl border border-border bg-surface px-6 py-10 text-center shadow-sm">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-mint-50">
            <Download className="h-7 w-7 text-mint-400" />
          </div>
          <h2 className="text-lg font-bold text-text-primary">
            Brak produktów do zaimportowania
          </h2>
          <p className="mt-1.5 max-w-xs text-sm text-text-secondary">
            Link nie zawiera żadnych poprawnych pozycji do dodania na listę
            zakupów.
          </p>
          <Button
            asChild
            className="mt-6 h-11 rounded-xl bg-mint-400 px-6 text-[15px] font-semibold text-white shadow-sm hover:bg-mint-500 active:bg-mint-600"
          >
            <Link href="/">Wróć do listy zakupów</Link>
          </Button>
        </div>
      </div>
    );
  }

  const totalCount = items.length;
  const importableCount = importableItems.length;
  const selectedCount = selectedKeys.size;
  const allImportableSelected =
    importableCount > 0 && selectedCount === importableCount;
  const alreadyOnListCount = totalCount - importableCount;

  const toggleItem = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleAll = () => {
    if (allImportableSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(importableItems.map((item) => item.key)));
    }
  };

  const handleImport = () => {
    const chosen = importableItems.filter((item) => selectedKeys.has(item.key));
    if (chosen.length === 0) return;

    setError(null);
    const payload: ImportItemPayload[] = chosen.map((item) => ({
      product_name: item.productName,
      quantity: item.quantity,
      unit: item.unit,
      category: item.resolvedCategory?.name ?? item.rawCategory ?? null,
    }));

    startTransition(async () => {
      try {
        const result = await importShoppingItems(payload);
        if (result && !result.success) {
          setError(result.error);
        }
      } catch (err) {
        if (isNextRedirectError(err)) throw err;
        setError('Brak połączenia. Spróbuj ponownie.');
      }
    });
  };

  const notices: string[] = [];
  if (truncated) {
    notices.push(
      `Link zawierał więcej niż ${MAX_IMPORT_ITEMS} produktów — pominięto ${truncatedCount} ${pluralizePolish(
        truncatedCount,
        'nadmiarową pozycję',
        'nadmiarowe pozycje',
        'nadmiarowych pozycji',
      )}.`,
    );
  }
  if (skippedDuplicateCount > 0) {
    notices.push(
      `Pominięto ${skippedDuplicateCount} ${pluralizePolish(
        skippedDuplicateCount,
        'powtarzającą się pozycję',
        'powtarzające się pozycje',
        'powtarzających się pozycji',
      )} z linku.`,
    );
  }
  if (skippedInvalidCount > 0) {
    notices.push(
      `Pominięto ${skippedInvalidCount} ${pluralizePolish(
        skippedInvalidCount,
        'nieprawidłową lub pustą pozycję',
        'nieprawidłowe lub puste pozycje',
        'nieprawidłowych lub pustych pozycji',
      )}.`,
    );
  }

  return (
    <div className="space-y-4 px-4 py-4">
      {/* Header card */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-text-primary">
            Import listy zakupów
          </h2>
          <p className="text-sm text-text-secondary">
            Zaznaczono{' '}
            <span className="font-semibold text-text-primary">
              {selectedCount} z {totalCount}
            </span>
            {alreadyOnListCount > 0 && (
              <span className="text-text-tertiary">
                {' '}
                · {alreadyOnListCount} już na liście
              </span>
            )}
          </p>
        </div>

        {importableCount > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleAll}
            disabled={isPending}
            className="h-9 rounded-xl border-border bg-surface text-xs font-semibold text-text-secondary hover:bg-surface-raised hover:text-text-primary"
          >
            {allImportableSelected ? (
              <>
                <Square className="h-4 w-4" />
                Odznacz wszystkie
              </>
            ) : (
              <>
                <CheckSquare className="h-4 w-4" />
                Zaznacz wszystkie
              </>
            )}
          </Button>
        )}
      </div>

      {/* Info when every item from the link is already on the active list */}
      {importableCount === 0 && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl bg-info-bg px-3.5 py-2.5 text-xs font-medium text-info-text"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Wszystkie produkty z tego linku znajdują się już na Twojej aktywnej
            liście zakupów.
          </span>
        </div>
      )}

      {/* Parsing notices (limit, duplicates, invalid entries) */}
      {notices.length > 0 && (
        <div
          role="status"
          className="space-y-1 rounded-xl border border-warning-border bg-warning-bg px-3.5 py-2.5 text-xs text-warning-text"
        >
          {notices.map((msg) => (
            <p key={msg} className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{msg}</span>
            </p>
          ))}
        </div>
      )}

      {/* Error banner */}
      {error && (
        <div
          role="alert"
          className="rounded-xl bg-error-bg px-3.5 py-2.5 text-sm text-error-text"
        >
          {error}
        </div>
      )}

      {/* Preview list */}
      <div className="overflow-hidden rounded-2xl border border-border-light bg-surface shadow-sm">
        {items.map((item) => {
          const isDisabled = item.alreadyOnList || isPending;
          const isSelected = !item.alreadyOnList && selectedKeys.has(item.key);

          return (
            <div
              key={item.key}
              role="checkbox"
              aria-checked={isSelected}
              aria-disabled={isDisabled}
              tabIndex={item.alreadyOnList ? -1 : 0}
              onClick={() => !isDisabled && toggleItem(item.key)}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !isDisabled) {
                  e.preventDefault();
                  toggleItem(item.key);
                }
              }}
              className={`flex min-h-[56px] items-center gap-3 border-b border-border-light px-4 py-3 transition-colors last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-400 ${
                isDisabled
                  ? 'cursor-default opacity-60'
                  : 'cursor-pointer hover:bg-surface-raised/60'
              } ${!isSelected && !isDisabled ? 'opacity-70' : ''}`}
            >
              {/* Checkbox */}
              <span
                aria-hidden="true"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                  isSelected
                    ? 'border-mint-400 bg-mint-400 text-white'
                    : 'border-border bg-surface'
                }`}
              >
                {isSelected && <Check className="h-3.5 w-3.5 stroke-[3]" />}
              </span>

              {/* Main info */}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-base font-medium text-text-primary">
                    {item.productName}
                  </span>
                  {item.alreadyOnList && (
                    <Badge
                      variant="secondary"
                      className="bg-info-bg text-[11px] font-semibold text-info-text"
                    >
                      Już na liście
                    </Badge>
                  )}
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {item.resolvedCategory ? (
                    <Badge
                      variant="secondary"
                      className="bg-mint-50 text-[11px] font-semibold text-mint-600"
                    >
                      <CategoryIcon
                        name={item.resolvedCategory.icon}
                        className="h-3 w-3"
                      />
                      {item.resolvedCategory.name}
                    </Badge>
                  ) : (
                    <Badge
                      variant="secondary"
                      className="bg-surface-raised text-[11px] font-medium text-text-secondary"
                    >
                      <Tag className="h-3 w-3" />
                      Bez kategorii
                    </Badge>
                  )}
                </div>
              </div>

              {/* Quantity & unit */}
              <span className="shrink-0 rounded-lg bg-surface-raised px-2.5 py-1 text-sm font-semibold text-text-secondary">
                {formatQuantity(item.quantity)} {item.unit}
              </span>
            </div>
          );
        })}
      </div>

      {/* Action buttons */}
      <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
        {isPending ? (
          <Button
            type="button"
            variant="outline"
            disabled
            className="h-11 rounded-xl border-border bg-surface px-5 text-[15px] font-semibold text-text-secondary"
          >
            Anuluj
          </Button>
        ) : (
          <Button
            asChild
            variant="outline"
            className="h-11 rounded-xl border-border bg-surface px-5 text-[15px] font-semibold text-text-secondary hover:bg-surface-raised hover:text-text-primary"
          >
            <Link href="/">Anuluj</Link>
          </Button>
        )}

        <Button
          type="button"
          onClick={handleImport}
          disabled={selectedCount === 0 || isPending}
          className="h-11 rounded-xl bg-mint-400 px-6 text-[15px] font-semibold text-white shadow-sm hover:bg-mint-500 active:bg-mint-600 disabled:opacity-50"
        >
          {isPending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Dodawanie...
            </>
          ) : (
            `Dodaj do listy (${selectedCount})`
          )}
        </Button>
      </div>
    </div>
  );
}
