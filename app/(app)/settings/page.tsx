import { redirect } from 'next/navigation';
import { eq, and, or, asc, isNull } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  profiles,
  users,
  families,
  categories,
  apiKeys,
} from '@/lib/db/schema';
import { SettingsClient } from './settings-client';
import { ProductCategories } from '@/components/settings/product-categories';

export const metadata = {
  title: 'Ustawienia — Cartlo',
};

type Props = {
  searchParams: Promise<{ password?: string }>;
};

export default async function SettingsPage({ searchParams }: Props) {
  const { password } = await searchParams;
  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) redirect('/login');

  const [profile] = await db
    .select({
      displayName: profiles.displayName,
      familyId: profiles.familyId,
    })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId) redirect('/onboarding');

  const [family] = await db
    .select({ inviteCode: families.inviteCode })
    .from(families)
    .where(eq(families.id, profile.familyId))
    .limit(1);

  const [activeApiKey] = await db
    .select({
      keyPrefix: apiKeys.keyPrefix,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .where(
      and(eq(apiKeys.familyId, profile.familyId), isNull(apiKeys.revokedAt)),
    )
    .limit(1);

  const allCategories = await db
    .select({
      id: categories.id,
      name: categories.name,
      icon: categories.icon,
    })
    .from(categories)
    .where(
      or(
        eq(categories.isDefault, true),
        eq(categories.familyId, profile.familyId),
      ),
    )
    .orderBy(asc(categories.sortOrder));

  return (
    <>
      <SettingsClient
        passwordChanged={password === 'changed'}
        displayName={profile.displayName}
        email={user.email}
        inviteCode={family?.inviteCode ?? ''}
        apiKeyInfo={
          activeApiKey
            ? {
                keyPrefix: activeApiKey.keyPrefix,
                createdAt: activeApiKey.createdAt.toISOString(),
                lastUsedAt: activeApiKey.lastUsedAt?.toISOString() ?? null,
              }
            : null
        }
      />
      <div className="mx-auto max-w-lg px-4 pb-6 -mt-2">
        <ProductCategories categories={allCategories} />
      </div>
    </>
  );
}
