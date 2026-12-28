import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getCurrentUserId } from '@/lib/auth';
import { getUserProfile } from '@/lib/profile';
import { AppFrame } from '@/components/layout/app-frame';
import { UserBadge } from '@/components/layout/user-badge';
import { ProductCatalogProvider } from '@/components/shopping/product-catalog-provider';

/**
 * Awaits only the session check (one short query, shared with the page). The
 * rest must not wait for the database: it is streamed before the queries
 * finish, so the app frame shows up immediately. Pages do their own
 * onboarding redirect.
 */
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  return (
    <AppFrame
      user={
        <Suspense fallback={<UserBadge />}>
          <CurrentUser userId={userId} />
        </Suspense>
      }
    >
      <ProductCatalogProvider key={userId}>{children}</ProductCatalogProvider>
    </AppFrame>
  );
}

async function CurrentUser({ userId }: { userId: string }) {
  const profile = await getUserProfile(userId);
  return <UserBadge displayName={profile?.displayName} />;
}
