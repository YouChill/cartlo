import { after } from 'next/server';
import Pusher from 'pusher';

let pusherInstance: Pusher | null = null;

export function getPusherServer(): Pusher | null {
  const appId = process.env.PUSHER_APP_ID;
  const key = process.env.NEXT_PUBLIC_PUSHER_KEY;
  const secret = process.env.PUSHER_SECRET;
  const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER;

  if (!appId || !key || !secret || !cluster) {
    return null;
  }

  if (!pusherInstance) {
    pusherInstance = new Pusher({
      appId,
      key,
      secret,
      cluster,
      useTLS: true,
    });
  }
  return pusherInstance;
}

/**
 * Notify all family members that the shopping list has changed.
 * Called from server actions after any mutation.
 * No-op if Pusher is not configured.
 *
 * Runs in `after()`: the caller never waits for Pusher, and the serverless
 * function stays alive until the event is actually sent.
 */
export function notifyListUpdate(familyId: string): void {
  if (!getPusherServer()) return;
  after(() => sendListUpdate(familyId));
}

/** Same as `notifyListUpdate`, for code already running in the background. */
export async function sendListUpdate(familyId: string): Promise<void> {
  const pusher = getPusherServer();
  if (!pusher) return;

  try {
    await pusher.trigger(`private-family-${familyId}`, 'list-updated', {
      timestamp: Date.now(),
    });
  } catch (err) {
    console.error('[pusher] list-updated failed:', err);
  }
}
