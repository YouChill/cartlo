import { and, asc, eq, isNull, ne, notExists, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { db } from '@/lib/db';
import { apiKeys, families, profiles, users } from '@/lib/db/schema';

export type FamilyMember = {
  id: string;
  displayName: string;
  /** The API agent: not a person, can't be admin or be removed. */
  isAgent: boolean;
};

export const newInviteCode = () => nanoid(8);

/** Everyone in the family, longest-standing first. */
export async function getFamilyMembers(
  familyId: string,
): Promise<FamilyMember[]> {
  return db
    .select({
      id: profiles.id,
      displayName: profiles.displayName,
      isAgent: users.loginDisabled,
    })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.id))
    .where(eq(profiles.familyId, familyId))
    .orderBy(
      sql`${profiles.joinedAt} ASC NULLS LAST`,
      asc(profiles.createdAt),
      asc(profiles.id),
    );
}

/**
 * Who the admin is. The role passes on by itself: when the recorded admin is
 * gone, it belongs to whoever has been in the family the longest.
 */
export function findAdminId(
  recordedAdminId: string | null,
  members: FamilyMember[],
): string | null {
  const people = members.filter((m) => !m.isAgent);
  const recorded = people.find((m) => m.id === recordedAdminId);
  return (recorded ?? people.at(0))?.id ?? null;
}

/**
 * Put a user in a family, unless they already have one. Returns whether it
 * happened. Creates the profile if registration failed before saving it.
 */
export async function assignFamily(params: {
  userId: string;
  familyId: string;
  displayName: string;
}): Promise<boolean> {
  const { userId, familyId, displayName } = params;
  const joinedAt = new Date();
  const assigned = await db
    .insert(profiles)
    .values({ id: userId, familyId, displayName, joinedAt })
    .onConflictDoUpdate({
      target: profiles.id,
      set: { familyId, displayName, joinedAt },
      setWhere: isNull(profiles.familyId),
    })
    .returning({ id: profiles.id });
  return assigned.length > 0;
}

/** Take someone out of the family; their items and templates stay. */
async function detach(familyId: string, userId: string): Promise<boolean> {
  // Otherwise they would be admin again if they ever came back.
  await db
    .update(families)
    .set({ adminId: null })
    .where(and(eq(families.id, familyId), eq(families.adminId, userId)));

  const detached = await db
    .update(profiles)
    .set({ familyId: null, joinedAt: null })
    .where(and(eq(profiles.id, userId), eq(profiles.familyId, familyId)))
    .returning({ id: profiles.id });
  return detached.length > 0;
}

/**
 * Delete the family with its list, templates and own categories, unless
 * someone other than `exceptUserId` is still in it.
 */
async function deleteFamilyIfEmpty(
  familyId: string,
  exceptUserId?: string,
): Promise<boolean> {
  // The agent's account is only of use to this family.
  const agents = (await getFamilyMembers(familyId)).filter((m) => m.isAgent);

  const deleted = await db
    .delete(families)
    .where(
      and(
        eq(families.id, familyId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(profiles)
            .innerJoin(users, eq(users.id, profiles.id))
            .where(
              and(
                eq(profiles.familyId, familyId),
                eq(users.loginDisabled, false),
                exceptUserId ? ne(profiles.id, exceptUserId) : undefined,
              ),
            ),
        ),
      ),
    )
    .returning({ id: families.id });
  if (deleted.length === 0) return false;

  for (const agent of agents) {
    await db.delete(users).where(eq(users.id, agent.id));
  }
  return true;
}

export type LeaveResult = 'left' | 'deleted' | 'needs_confirmation';

/**
 * Leave the family. The last person takes the family with them, so that needs
 * `deleteFamily`, set only after they were told what will be lost.
 */
export async function leaveFamily(params: {
  familyId: string;
  userId: string;
  deleteFamily: boolean;
}): Promise<LeaveResult> {
  const { familyId, userId, deleteFamily } = params;
  const members = await getFamilyMembers(familyId);
  const isLast = !members.some((m) => !m.isAgent && m.id !== userId);

  if (isLast) {
    if (!deleteFamily) return 'needs_confirmation';
    if (await deleteFamilyIfEmpty(familyId, userId)) return 'deleted';
    // Someone joined just now: leave the family to them.
  }

  await detach(familyId, userId);
  // The last two may leave at the same moment, each seeing the other. Nobody
  // could get back in, so don't keep the data.
  await deleteFamilyIfEmpty(familyId);
  return 'left';
}

export type AdminActionResult = 'ok' | 'not_admin' | 'not_member';

/** The checks shared by everything an admin does to another person. */
async function checkAdminAction(
  familyId: string,
  actorId: string,
  memberId: string,
): Promise<AdminActionResult> {
  const [[family], members] = await Promise.all([
    db
      .select({ adminId: families.adminId })
      .from(families)
      .where(eq(families.id, familyId))
      .limit(1),
    getFamilyMembers(familyId),
  ]);
  if (!family || findAdminId(family.adminId, members) !== actorId) {
    return 'not_admin';
  }
  const isOtherPerson = members.some(
    (m) => m.id === memberId && !m.isAgent && m.id !== actorId,
  );
  return isOtherPerson ? 'ok' : 'not_member';
}

/**
 * Remove someone from the family. The invite code changes first, so they
 * can't come back with the old link.
 */
export async function removeMember(params: {
  familyId: string;
  actorId: string;
  memberId: string;
  revokeApiKey: boolean;
}): Promise<AdminActionResult> {
  const { familyId, actorId, memberId, revokeApiKey } = params;
  const check = await checkAdminAction(familyId, actorId, memberId);
  if (check !== 'ok') return check;

  await db
    .update(families)
    .set({ inviteCode: newInviteCode() })
    .where(eq(families.id, familyId));
  if (revokeApiKey) {
    await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.familyId, familyId), isNull(apiKeys.revokedAt)));
  }
  return (await detach(familyId, memberId)) ? 'ok' : 'not_member';
}

export async function transferAdmin(params: {
  familyId: string;
  actorId: string;
  memberId: string;
}): Promise<AdminActionResult> {
  const { familyId, actorId, memberId } = params;
  const check = await checkAdminAction(familyId, actorId, memberId);
  if (check !== 'ok') return check;

  await db
    .update(families)
    .set({ adminId: memberId })
    .where(eq(families.id, familyId));
  return 'ok';
}
