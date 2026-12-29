import { redirect } from 'next/navigation';
import { and, eq, isNull } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import { apiKeys, families } from '@/lib/db/schema';
import { findAdminId, getFamilyMembers } from '@/lib/family';
import { getUserProfile } from '@/lib/profile';
import { FamilyClient } from './family-client';

export const metadata = {
  title: 'Rodzina — Cartlo',
};

export default async function FamilyPage() {
  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  const profile = await getUserProfile(userId);
  if (!profile?.familyId) redirect('/onboarding');
  const { familyId } = profile;

  const [[family], members, activeKeys] = await Promise.all([
    db
      .select({
        name: families.name,
        inviteCode: families.inviteCode,
        adminId: families.adminId,
      })
      .from(families)
      .where(eq(families.id, familyId))
      .limit(1),
    getFamilyMembers(familyId),
    db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.familyId, familyId), isNull(apiKeys.revokedAt)))
      .limit(1),
  ]);
  if (!family) redirect('/onboarding');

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
