import { redirect } from 'next/navigation';
import { and, eq, isNull } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import { apiKeys } from '@/lib/db/schema';
import { findAdminId, getFamilyMembers, getFamilyOf } from '@/lib/family';
import { FamilyClient } from './family-client';

export const metadata = {
  title: 'Rodzina — Cartlo',
};

export default async function FamilyPage() {
  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  const family = await getFamilyOf(userId);
  if (!family) redirect('/onboarding');

  const [members, activeKeys] = await Promise.all([
    getFamilyMembers(family.id),
    db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.familyId, family.id), isNull(apiKeys.revokedAt)))
      .limit(1),
  ]);

  return (
    <FamilyClient
      name={family.name}
      inviteCode={family.inviteCode}
      members={members}
      adminId={findAdminId(family.adminId, members)}
      currentUserId={userId}
      hasApiKey={activeKeys.length > 0}
    />
  );
}
