import { removeDiacritics } from '@/lib/utils';
import type { CatalogProduct } from './product-search';

const MAX_SUGGESTIONS = 8;

function fold(value: string): string {
  return removeDiacritics(value).toLowerCase();
}

/** 0 is best; null means no match. */
function rank(name: string, query: string, foldedQuery: string): number | null {
  if (name.toLowerCase() === query) return 0;
  const folded = fold(name);
  if (folded === foldedQuery) return 1;
  if (folded.startsWith(foldedQuery)) return 2;
  return folded.includes(foldedQuery) ? 3 : null;
}

/**
 * Case- and diacritic-insensitive substring search ("maslo" finds "Masło").
 * Exact matches first, then prefixes, then the most used products.
 */
export function searchCatalog(
  products: CatalogProduct[],
  rawQuery: string,
): CatalogProduct[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const foldedQuery = fold(query);

  return products
    .flatMap((product) => {
      const score = rank(product.name, query, foldedQuery);
      return score === null ? [] : [{ product, score }];
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        b.product.usage_count - a.product.usage_count ||
        a.product.name.localeCompare(b.product.name, 'pl'),
    )
    .slice(0, MAX_SUGGESTIONS)
    .map(({ product }) => product);
}
