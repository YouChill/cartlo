import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { joinFamily } from '@/app/(auth)/join/[code]/actions';
import { createFamily as createFamilyAction } from '@/app/(auth)/onboarding/actions';
import OnboardingPage from '@/app/(auth)/onboarding/page';
import { families, profiles } from '@/lib/db/schema';
import {
  clearData,
  createFamily,
  createSchema,
  createUser,
  db,
} from './helpers/db';
import { signInAs } from './helpers/session';

beforeAll(createSchema);
beforeEach(clearData);

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  Object.entries(fields).forEach(([key, value]) => data.set(key, value));
  return data;
};
const create = (familyName: string) =>
  createFamilyAction(
    { error: null, inviteCode: null, familyName: null },
    form({ familyName, displayName: 'Ala' }),
  );
const join = (code: string) =>
  joinFamily(
    { error: null, success: false, familyName: null },
    form({ code, displayName: 'Ala' }),
  );
const familyOf = async (userId: string) => {
  const [profile] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.id, userId));
  return profile.familyId;
};

describe('creating a family', () => {
  it('allows a name another family already has (#79)', async () => {
    const otherId = await createFamily('Kowalscy');
    const userId = await createUser(null);
    signInAs(userId);

    const result = await create('Kowalscy');
    expect(result).toMatchObject({ error: null, familyName: 'Kowalscy' });
    expect(result.inviteCode).toBeTruthy();
    expect(await familyOf(userId)).not.toBe(otherId);
    expect(await familyOf(userId)).not.toBeNull();
  });

  it('is refused to someone who has a family (#80)', async () => {
    const familyId = await createFamily('Kowalscy');
    const userId = await createUser(familyId);
    signInAs(userId);

    expect((await create('Nowa')).error).toBe('Już należysz do rodziny.');
    expect(await familyOf(userId)).toBe(familyId);
    expect(await db.$count(families)).toBe(1);
  });

  it('creates one family when submitted twice at once', async () => {
    const userId = await createUser(null);
    signInAs(userId);

    const results = await Promise.all([create('Nowa'), create('Nowa')]);
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    const all = await db.select().from(families);
    expect(all).toHaveLength(1);
    expect(await familyOf(userId)).toBe(all[0].id);
  });
});

describe('joining a family', () => {
  it('works once and never replaces the current family', async () => {
    const firstId = await createFamily('A');
    await createFamily('B');
    const [first, second] = await db.select().from(families);
    const userId = await createUser(null);
    signInAs(userId);

    expect((await join(first.inviteCode)).success).toBe(true);
    expect((await join(second.inviteCode)).success).toBe(false);
    expect(await familyOf(userId)).toBe(firstId);
  });
});

describe('two requests at once', () => {
  it('join only one of two families', async () => {
    await createFamily('A');
    await createFamily('B');
    const [a, b] = await db.select().from(families);
    signInAs(await createUser(null));
    const results = await Promise.all([join(a.inviteCode), join(b.inviteCode)]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
  });
});

describe('an account whose registration stopped halfway', () => {
  it.each(['create', 'join'])('can still %s a family', async (how) => {
    await createFamily('Kowalscy');
    const [{ inviteCode }] = await db.select().from(families);
    const userId = await createUser(null);
    await db.delete(profiles).where(eq(profiles.id, userId));
    signInAs(userId);

    const result = await (how === 'create' ? create('Nowa') : join(inviteCode));
    expect(result.error).toBeNull();
    expect(await familyOf(userId)).not.toBeNull();
  });
});

describe('the onboarding page', () => {
  it('is only for signed-in users without a family (#80)', async () => {
    signInAs(null);
    await expect(OnboardingPage()).rejects.toThrow(/^REDIRECT \/login$/);
    signInAs(await createUser(await createFamily()));
    await expect(OnboardingPage()).rejects.toThrow(/^REDIRECT \/$/);
    signInAs(await createUser(null));
    await expect(OnboardingPage()).resolves.toBeTruthy();
  });
});
