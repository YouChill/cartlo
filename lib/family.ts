import { asc, eq, isNull, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { db } from '@/lib/db';
import { atomically } from '@/lib/db/atomically';
import { families, profiles, users } from '@/lib/db/schema';

export type FamilyMember = {
  id: string;
  displayName: string;
  /** The API agent: not a person, can't be admin or be removed. */
  isAgent: boolean;
};

export const newInviteCode = () => nanoid(8);

// Who is in a family changes only while its row is locked. Joining waits for
// that too: the foreign key in profiles needs the row. So conditions checked
// after this statement hold until the transaction ends.
export const lockFamily = (familyId: string) =>
  sql`SELECT 1 FROM families WHERE id = ${familyId} FOR UPDATE`;

export const isMember = (familyId: string, userId: string) => sql`EXISTS (
  SELECT 1 FROM profiles WHERE id = ${userId} AND family_id = ${familyId}
)`;

const hasOtherPeople = (familyId: string, userId: string) => sql`EXISTS (
  SELECT 1 FROM profiles p JOIN users u ON u.id = p.id
  WHERE p.family_id = ${familyId} AND p.id <> ${userId} AND NOT u.login_disabled
)`;

/**
 * The family a user is in, or null. One query, so someone removed meanwhile
 * can't be shown the invite code that replaced theirs.
 */
export async function getFamilyOf(userId: string) {
  const [family] = await db
    .select({
      id: families.id,
      name: families.name,
      inviteCode: families.inviteCode,
      adminId: families.adminId,
    })
    .from(profiles)
    .innerJoin(families, eq(families.id, profiles.familyId))
    .where(eq(profiles.id, userId))
    .limit(1);
  return family ?? null;
}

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
      // Unknown for those who joined before it was recorded
      sql`coalesce(${profiles.joinedAt}, ${profiles.createdAt})`,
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

export type JoinResult = 'joined' | 'has_family' | 'no_such_family';

/**
 * Put a user in a family, unless they already have one. Creates the profile
 * if registration failed before saving it.
 */
export async function assignFamily(params: {
  userId: string;
  familyId: string;
  displayName: string;
}): Promise<JoinResult> {
  const { userId, familyId, displayName } = params;
  const joinedAt = new Date();
  try {
    const assigned = await db
      .insert(profiles)
      .values({ id: userId, familyId, displayName, joinedAt })
      .onConflictDoUpdate({
        target: profiles.id,
        set: { familyId, displayName, joinedAt },
        setWhere: isNull(profiles.familyId),
      })
      .returning({ id: profiles.id });
    return assigned.length > 0 ? 'joined' : 'has_family';
  } catch (err) {
    // The last person deleted the family a moment ago.
    if (isForeignKeyViolation(err)) return 'no_such_family';
    throw err;
  }
}

function isForeignKeyViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: unknown };
  return e.code === '23503' || isForeignKeyViolation(e.cause);
}

export type LeaveResult = 'left' | 'deleted' | 'needs_confirmation';

/**
 * Leave the family; items and templates stay. The last person takes the
 * family with them, so that needs `deleteFamily`, set only after they were
 * told what will be lost. While others remain it has no effect.
 */
export async function leaveFamily(params: {
  familyId: string;
  userId: string;
  deleteFamily: boolean;
}): Promise<LeaveResult> {
  const { familyId, userId, deleteFamily } = params;
  const others = hasOtherPeople(familyId, userId);
  // Fails after the user has left below, so that never deletes anything.
  const isLast = sql`${isMember(familyId, userId)} AND NOT ${others}`;

  const [, , , , deleted, stillMember] = await atomically([
    lockFamily(familyId),
    // Otherwise they would be admin again if they ever came back.
    sql`UPDATE families SET admin_id = NULL
        WHERE id = ${familyId} AND admin_id = ${userId} AND ${others}`,
    sql`UPDATE profiles SET family_id = NULL, joined_at = NULL
        WHERE id = ${userId} AND family_id = ${familyId} AND ${others}`,
    // The agent's account is only of use to this family.
    sql`DELETE FROM users
        WHERE ${deleteFamily} AND ${isLast} AND login_disabled
          AND id IN (SELECT id FROM profiles WHERE family_id = ${familyId})`,
    // Takes the list, templates, API keys and own categories along.
    sql`DELETE FROM families
        WHERE ${deleteFamily} AND ${isLast} AND id = ${familyId}
        RETURNING id`,
    sql`SELECT 1 WHERE ${isMember(familyId, userId)}`,
  ]);

  if (deleted.length > 0) return 'deleted';
  return stillMember.length > 0 ? 'needs_confirmation' : 'left';
}

export type AdminActionResult = 'ok' | 'not_admin' | 'not_member';

/** The checks shared by everything an admin does to another person. */
async function checkAdminAction(
  familyId: string,
  actorId: string,
  memberId: string,
): Promise<AdminActionResult> {
  const [family, members] = await Promise.all([
    getFamilyOf(actorId),
    getFamilyMembers(familyId),
  ]);
  if (
    family?.id !== familyId ||
    findAdminId(family.adminId, members) !== actorId
  ) {
    return 'not_admin';
  }
  const isOtherPerson = members.some(
    (m) => m.id === memberId && !m.isAgent && m.id !== actorId,
  );
  return isOtherPerson ? 'ok' : 'not_member';
}

/**
 * Remove someone from the family. The invite code changes with it, so they
 * can't come back with the old link or see the new one.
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

  const [, removed] = await atomically([
    lockFamily(familyId),
    sql`UPDATE profiles SET family_id = NULL, joined_at = NULL
        WHERE id = ${memberId} AND family_id = ${familyId}
        RETURNING id`,
    sql`UPDATE families
        SET invite_code = ${newInviteCode()},
            admin_id = NULLIF(admin_id, ${memberId}::uuid)
        WHERE id = ${familyId}`,
    sql`UPDATE api_keys SET revoked_at = now()
        WHERE ${revokeApiKey} AND family_id = ${familyId}
          AND revoked_at IS NULL`,
  ]);
  return removed.length > 0 ? 'ok' : 'not_member';
}

export async function transferAdmin(params: {
  familyId: string;
  actorId: string;
  memberId: string;
}): Promise<AdminActionResult> {
  const { familyId, actorId, memberId } = params;
  const check = await checkAdminAction(familyId, actorId, memberId);
  if (check !== 'ok') return check;

  const [, transferred] = await atomically([
    lockFamily(familyId),
    sql`UPDATE families SET admin_id = ${memberId}
        WHERE id = ${familyId} AND ${isMember(familyId, memberId)}
        RETURNING id`,
  ]);
  return transferred.length > 0 ? 'ok' : 'not_member';
}
