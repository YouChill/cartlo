'use client';

import { useMemo, useSyncExternalStore } from 'react';
import {
  parseSnapshot,
  readRawSnapshot,
  subscribeToSnapshot,
} from '@/lib/shopping/list-snapshot';
import { ProductCatalogProvider } from './product-catalog-provider';
import { ShoppingList } from './shopping-list';

/**
 * Stand-in for the shopping list until the live one arrives: the last list
 * seen on this device, or a skeleton. Read-only, because nothing here is
 * confirmed by the server yet.
 */
export function CachedShoppingList() {
  const raw = useSyncExternalStore(
    subscribeToSnapshot,
    readRawSnapshot,
    () => null,
  );
  const snapshot = useMemo(() => parseSnapshot(raw), [raw]);

  if (!snapshot) return <ListSkeleton />;

  return (
    <div inert aria-busy="true">
      <ProductCatalogProvider paused>
        <ShoppingList {...snapshot.data} preview />
      </ProductCatalogProvider>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="animate-pulse px-4 pt-3" aria-busy="true">
      <div className="h-[98px] rounded-2xl border border-border bg-surface" />
      <div className="mt-8 rounded-2xl border border-border bg-surface">
        {[56, 40, 64, 48, 52].map((width) => (
          <div
            key={width}
            className="flex h-[52px] items-center gap-3 border-b border-border-light px-4 last:border-b-0"
          >
            <div className="h-6 w-6 rounded-full bg-surface-raised" />
            <div
              className="h-4 rounded bg-surface-raised"
              style={{ width: `${width}%` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
