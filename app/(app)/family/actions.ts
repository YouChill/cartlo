'use server';

import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import { families } from '@/lib/db/schema';
import {
  leaveFamily as leave,
  newInviteCode,
  removeMember as remove,
  transferAdmin as transfer,
  type AdminActionResult,
} from '@/lib/family';
import { getUserProfile } from '@/lib/profile';
import { notifyListUpdate } from '@/lib/pusher/server';

type Result = { success: boolean; error?: string };

const NO_FAMILY = { success: false, error: 'Nie należysz do żadnej rodziny.' };

async function currentMember() {
  const userId = await getCurrentUserId();
  if (!userId) return null;
  const profile = await getUserProfile(userId);
  return profile?.familyId ? { userId, familyId: profile.familyId } : null;
}

export async function regenerateInviteCode(): Promise<Result> {
  const me = await currentMember();
  if (!me) return NO_FAMILY;

  await db
    .update(families)
    .set({ inviteCode: newInviteCode() })
    .where(eq(families.id, me.familyId));

  revalidatePath('/family');
  return { success: true };
}

/**
 * Leave the family. `needsConfirmation` means the user turned out to be the
 * last person in it: nothing happened, and doing it will delete everything.
 */
export async function leaveFamily(
  deleteFamily: boolean,
): Promise<Result & { needsConfirmation?: boolean }> {
  const me = await currentMember();
  // Already out, e.g. a second try after the first answer got lost.
  if (!me) return { success: true };

  const result = await leave({ ...me, deleteFamily: deleteFamily === true });
  if (result === 'needs_confirmation') {
    revalidatePath('/family');
    return { success: false, needsConfirmation: true };
  }
  // Other devices, the user's own included, still show the list.
  notifyListUpdate(me.familyId);
  return { success: true };
}

const adminResult = (result: AdminActionResult): Result => {
  // Also after a refusal: it means the page showed something outdated.
  revalidatePath('/family');
  switch (result) {
    case 'ok':
      return { success: true };
    case 'not_admin':
      return { success: false, error: 'Tylko admin może to zrobić.' };
    case 'not_member':
      return { success: false, error: 'Tej osoby nie ma już w rodzinie.' };
  }
};

export async function removeMember(
  memberId: string,
  revokeApiKey: boolean,
): Promise<Result> {
  const me = await currentMember();
  if (!me) return NO_FAMILY;

  const result = await remove({
    familyId: me.familyId,
    actorId: me.userId,
    memberId,
    // Anything but a clear "no" revokes the key.
    revokeApiKey: revokeApiKey !== false,
  });
  // Also makes the removed person's open list notice it is gone.
  if (result === 'ok') notifyListUpdate(me.familyId);
  return adminResult(result);
}

export async function transferAdmin(memberId: string): Promise<Result> {
  const me = await currentMember();
  if (!me) return NO_FAMILY;

  return adminResult(
    await transfer({ familyId: me.familyId, actorId: me.userId, memberId }),
  );
}
