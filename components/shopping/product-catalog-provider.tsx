'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CatalogProduct } from '@/lib/shopping/product-search';

/** Refetch when the app comes back to the foreground after this long. */
const STALE_AFTER_MS = 5 * 60 * 1000;

type CatalogContextValue = {
  products: CatalogProduct[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  refresh: () => void;
  /** Reflect a product the server is about to learn, without a refetch. */
  learn: (product: Omit<CatalogProduct, 'usage_count'>) => void;
};

const CatalogContext = createContext<CatalogContextValue | null>(null);

/**
 * Holds the family's product catalog in memory for the autocomplete. Lives in
 * the authenticated layout, so it is dropped on logout and never leaks between
 * accounts.
 */
export function ProductCatalogProvider({
  paused = false,
  children,
}: {
  /** Never fetch — for previews that will be replaced by the live app. */
  paused?: boolean;
  children: React.ReactNode;
}) {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [status, setStatus] = useState<CatalogContextValue['status']>('idle');
  const inFlightRef = useRef(false);
  const fetchedAtRef = useRef(0);

  const refresh = useCallback(async () => {
    if (paused || inFlightRef.current) return;
    inFlightRef.current = true;
    // A reload keeps the old catalog usable; only the first load is "loading".
    setStatus((prev) => (prev === 'ready' ? prev : 'loading'));

    try {
      const res = await fetch('/api/products/catalog');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { products: CatalogProduct[] };
      setProducts(data.products);
      setStatus('ready');
      fetchedAtRef.current = Date.now();
    } catch {
      setStatus((prev) => (prev === 'ready' ? prev : 'error'));
    } finally {
      inFlightRef.current = false;
    }
  }, [paused]);

  const learn = useCallback<CatalogContextValue['learn']>((product) => {
    const key = product.name.toLowerCase();
    setProducts((prev) => {
      const existing = prev.find((p) => p.name.toLowerCase() === key);
      if (!existing) return [...prev, { ...product, usage_count: 1 }];
      return prev.map((p) =>
        p === existing
          ? { ...product, id: p.id, name: p.name, usage_count: p.usage_count }
          : p,
      );
    });
  }, []);

  useEffect(() => {
    const handleVisible = () => {
      if (
        document.visibilityState === 'visible' &&
        fetchedAtRef.current > 0 &&
        Date.now() - fetchedAtRef.current > STALE_AFTER_MS
      ) {
        refresh();
      }
    };
    document.addEventListener('visibilitychange', handleVisible);
    return () =>
      document.removeEventListener('visibilitychange', handleVisible);
  }, [refresh]);

  const value = useMemo(
    () => ({ products, status, refresh, learn }),
    [products, status, refresh, learn],
  );

  return (
    <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
  );
}

export function useProductCatalog(): CatalogContextValue {
  const context = useContext(CatalogContext);
  if (!context) {
    throw new Error(
      'useProductCatalog must be used within ProductCatalogProvider',
    );
  }
  return context;
}
