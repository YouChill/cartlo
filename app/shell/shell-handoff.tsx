'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, WifiOff } from 'lucide-react';
import {
  clearListSnapshot,
  parseSnapshot,
  readRawSnapshot,
} from '@/lib/shopping/list-snapshot';

const RETRY_MS = 5000;

/**
 * Swaps the static shell for the live page as soon as the server is reachable.
 *
 * Connectivity is checked first because a failed router navigation falls back
 * to a full page load, which the service worker would answer with this shell
 * again.
 */
export function ShellHandoff() {
  const router = useRouter();
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    let done = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      if (done || running) return;
      running = true;
      clearTimeout(timer);
      try {
        const res = await fetch('/api/auth/session', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const session = (await res.json()) as { user?: { id?: string } } | null;
        const userId = session?.user?.id;
        if (done) return;
        done = true;

        if (!userId) {
          clearListSnapshot();
          window.location.replace('/login');
          return;
        }
        const snapshot = parseSnapshot(readRawSnapshot());
        if (snapshot && snapshot.userId !== userId) clearListSnapshot();
        setIsOffline(false);
        router.replace('/');
      } catch {
        if (done) return;
        setIsOffline(true);
        timer = setTimeout(connect, RETRY_MS);
      } finally {
        running = false;
      }
    };

    connect();
    window.addEventListener('online', connect);
    return () => {
      done = true;
      clearTimeout(timer);
      window.removeEventListener('online', connect);
    };
  }, [router]);

  const Icon = isOffline ? WifiOff : RefreshCw;
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-40 mx-auto flex w-fit items-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-xs font-semibold text-text-secondary shadow-lg lg:bottom-6"
    >
      <Icon size={14} className={isOffline ? '' : 'animate-spin'} />
      {isOffline ? 'Brak połączenia — ostatnia zapisana lista' : 'Odświeżam…'}
    </div>
  );
}
