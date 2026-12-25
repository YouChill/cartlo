import { AppHeader } from './app-header';
import { BottomNav } from './bottom-nav';
import { SidebarNav } from './sidebar-nav';

/**
 * Navigation and header around every signed-in page. `pathname` overrides the
 * router's path for the prerendered shell, which is served under another URL.
 */
export function AppFrame({
  user,
  pathname,
  children,
}: {
  user: React.ReactNode;
  pathname?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh w-full overflow-x-hidden bg-[var(--background)]">
      {/* Desktop sidebar */}
      <SidebarNav pathname={pathname} />

      {/* Main content area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader user={user} pathname={pathname} />

        <main className="flex-1 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] lg:pb-0">
          <div className="mx-auto max-w-lg lg:max-w-2xl">{children}</div>
        </main>
      </div>

      {/* Mobile bottom nav */}
      <BottomNav pathname={pathname} />
    </div>
  );
}
