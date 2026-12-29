import { isNull } from 'drizzle-orm';
import { db } from '@/lib/db';
import { profiles } from '@/lib/db/schema';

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
  const assigned = await db
    .insert(profiles)
    .values({ id: userId, familyId, displayName })
    .onConflictDoUpdate({
      target: profiles.id,
      set: { familyId, displayName },
      setWhere: isNull(profiles.familyId),
    })
    .returning({ id: profiles.id });
  return assigned.length > 0;
}
