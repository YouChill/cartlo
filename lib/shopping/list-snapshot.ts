import type { ShoppingListData } from '@/components/shopping/shopping-list';

/**
 * Last known shopping list, kept on the device so the app can show it before
 * the server answers (or when it can't). It is private data: it must be
 * cleared on sign-out, and `userId` guards against another account's list.
 */
const KEY = 'cartlo-list-snapshot';
/** Bump when the shape of ShoppingListData changes. */
const VERSION = 1;

export type ListSnapshot = {
  version: number;
  savedAt: number;
  userId: string;
  data: ShoppingListData;
};

const listeners = new Set<() => void>();

export function saveListSnapshot(data: ShoppingListData): void {
  const snapshot: ListSnapshot = {
    version: VERSION,
    savedAt: Date.now(),
    userId: data.currentUserId,
    data,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(snapshot));
  } catch {
    // Storage full or blocked — the app just starts without a snapshot.
  }
}

export function clearListSnapshot(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage blocked — nothing was saved either.
  }
  listeners.forEach((notify) => notify());
}

/** Raw string, so it can serve as a stable external-store snapshot. */
export function readRawSnapshot(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function subscribeToSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function parseSnapshot(raw: string | null): ListSnapshot | null {
  if (!raw) return null;
  try {
    const snapshot = JSON.parse(raw) as ListSnapshot;
    return snapshot.version === VERSION ? snapshot : null;
  } catch {
    return null;
  }
}
