import { cache } from 'react';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { profiles } from '@/lib/db/schema';

/** Shared by the layout and the page — one query per request. */
export const getUserProfile = cache(async (userId: string) => {
  const [profile] = await db
    .select({ displayName: profiles.displayName, familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);
  return profile ?? null;
});
