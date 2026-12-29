'use server';

import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import { families } from '@/lib/db/schema';
import { assignFamily, newInviteCode } from '@/lib/family';
import { getUserProfile } from '@/lib/profile';

export type OnboardingFormState = {
  error: string | null;
  inviteCode: string | null;
  familyName: string | null;
  /** The user has a list already; offer the way there. */
  hasFamily?: boolean;
};

const ALREADY_IN_FAMILY: OnboardingFormState = {
  error: 'Już należysz do rodziny.',
  inviteCode: null,
  familyName: null,
  hasFamily: true,
};

export async function createFamily(
  _prevState: OnboardingFormState,
  formData: FormData,
): Promise<OnboardingFormState> {
  const familyName = (formData.get('familyName') as string)?.trim();
  const displayName = (formData.get('displayName') as string)?.trim();

  if (!familyName) {
    return {
      error: 'Podaj nazwę rodziny.',
      inviteCode: null,
      familyName: null,
    };
  }

  if (!displayName) {
    return { error: 'Podaj swoje imię.', inviteCode: null, familyName: null };
  }

  const userId = await getCurrentUserId();
  if (!userId) {
    redirect('/login');
  }

  // Moving to a new family would silently cut the user off from their list.
  // The page redirects such users; this covers an old tab or a second click.
  const profile = await getUserProfile(userId);
  if (profile?.familyId) return ALREADY_IN_FAMILY;

  const inviteCode = newInviteCode();

  // Create family
  const [family] = await db
    .insert(families)
    .values({ name: familyName, inviteCode })
    .returning({ id: families.id });

  if (!family) {
    return {
      error: 'Nie udało się utworzyć rodziny. Spróbuj ponownie.',
      inviteCode: null,
      familyName: null,
    };
  }

  // Only while there is still no family: two submits may run at once.
  const assigned = await assignFamily({
    userId,
    familyId: family.id,
    displayName,
  });

  if (assigned !== 'joined') {
    await db.delete(families).where(eq(families.id, family.id));
    return ALREADY_IN_FAMILY;
  }

  await db
    .update(families)
    .set({ adminId: userId })
    .where(eq(families.id, family.id));

  return {
    error: null,
    inviteCode,
    familyName,
  };
}
