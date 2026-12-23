'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useProductCatalog } from '@/components/shopping/product-catalog-provider';
import type { ProductSuggestion } from '@/lib/shopping/product-search';
import { searchCatalog } from '@/lib/shopping/search-catalog';

export type { ProductSuggestion };

/** Pause in typing before asking the (slow) embeddings top-up. */
const SEMANTIC_DELAY_MS = 400;
/** Only top up with semantic hits when the local search came back thin. */
const SEMANTIC_TRIGGER_COUNT = 3;
const MIN_SEMANTIC_LENGTH = 3;

/**
 * Autocomplete state for the "add product" inputs.
 *
 * Suggestions are computed synchronously from the in-memory catalog, so they
 * keep up with typing regardless of the network. Only a thin result set
 * triggers a request, which appends semantically similar products.
 */
export function useProductSuggestions() {
  const { products, status, refresh } = useProductCatalog();
  const [query, setQuery] = useState('');
  const [semantic, setSemantic] = useState<{
    query: string;
    items: ProductSuggestion[];
  }>({ query: '', items: [] });

  // Pick up changes made elsewhere (settings, other family members).
  useEffect(() => {
    refresh();
  }, [refresh]);

  const matches = useMemo(
    () => searchCatalog(products, query),
    [products, query],
  );

  const needsSemantic =
    status === 'ready' &&
    query.length >= MIN_SEMANTIC_LENGTH &&
    matches.length < SEMANTIC_TRIGGER_COUNT;

  useEffect(() => {
    if (!needsSemantic) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ q: query });
      if (matches.length > 0) {
        params.set('exclude', matches.map((s) => s.name).join('\n'));
      }
      try {
        const res = await fetch(`/api/products/search?${params}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { suggestions: ProductSuggestion[] };
        setSemantic({ query, items: data.suggestions });
      } catch {
        // Aborted (superseded query) or offline — keep the local matches.
      }
    }, SEMANTIC_DELAY_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [needsSemantic, query, matches]);

  const suggestions = useMemo<ProductSuggestion[]>(() => {
    if (!needsSemantic || semantic.query !== query) return matches;
    const shown = new Set(matches.map((s) => s.name.toLowerCase()));
    return [
      ...matches,
      ...semantic.items.filter((s) => !shown.has(s.name.toLowerCase())),
    ];
  }, [matches, needsSemantic, semantic, query]);

  const search = useCallback(
    (rawQuery: string) => {
      setQuery(rawQuery.trim().toLowerCase());
      if (status === 'error') refresh();
    },
    [status, refresh],
  );

  const reset = useCallback(() => setQuery(''), []);

  return {
    suggestions,
    isLoading: query !== '' && (status === 'idle' || status === 'loading'),
    search,
    reset,
  };
}
