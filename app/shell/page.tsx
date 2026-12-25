import { AppFrame } from '@/components/layout/app-frame';
import { UserBadge } from '@/components/layout/user-badge';
import { CachedShoppingList } from '@/components/shopping/cached-shopping-list';
import { ShellHandoff } from './shell-handoff';

/**
 * Static start screen. The service worker answers navigations to "/" with
 * this page from its cache, so the app opens without waiting for the network.
 * It must stay prerendered and free of user data: the same HTML is cached for
 * every account. The list itself comes from the device (see list-snapshot).
 */
export const dynamic = 'force-static';

export default function ShellPage() {
  return (
    <AppFrame user={<UserBadge />} pathname="/">
      <CachedShoppingList />
      <ShellHandoff />
    </AppFrame>
  );
}
