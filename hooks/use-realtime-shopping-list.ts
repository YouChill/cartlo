'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { getPusherClient } from '@/lib/pusher/client';

/** Collapse bursts of events (several quick edits) into one refetch. */
const REFRESH_DEBOUNCE_MS = 250;

/**
 * Subscribe to Pusher private channel for the family's shopping list.
 * When a `list-updated` event is received, triggers router.refresh()
 * to re-fetch server components with fresh data.
 *
 * Gracefully degrades to no-op if Pusher env vars are not configured.
 */
export function useRealtimeShoppingList(familyId: string | null) {
  const router = useRouter();

  useEffect(() => {
    if (!familyId) return;

    const pusher = getPusherClient();

    if (!pusher) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleRefresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), REFRESH_DEBOUNCE_MS);
    };

    const channelName = `private-family-${familyId}`;
    const channel = pusher.subscribe(channelName);

    channel.bind('list-updated', scheduleRefresh);

    // Reconnect handling: refetch on reconnect to catch missed events
    pusher.connection.bind('connected', scheduleRefresh);

    return () => {
      clearTimeout(timer);
      pusher.connection.unbind('connected', scheduleRefresh);
      channel.unbind_all();
      pusher.unsubscribe(channelName);
    };
  }, [familyId, router]);
}
