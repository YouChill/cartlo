import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { generateApiKey } from '@/app/(app)/settings/actions';
import JoinPage from '@/app/(auth)/join/[code]/page';
import { joinFamily } from '@/app/(auth)/join/[code]/actions';
import {
  leaveFamily,
  removeMember,
  transferAdmin,
} from '@/app/(app)/family/actions';
import { addProduct } from '@/app/(app)/actions';
import { createFamily as createFamilyAction } from '@/app/(auth)/onboarding/actions';
import OnboardingPage from '@/app/(auth)/onboarding/page';
import {
  apiKeys,
  categories,
  families,
  products,
  profiles,
  shoppingItems,
  templates,
  users,
} from '@/lib/db/schema';
import {
  findAdminId,
  getFamilyMembers,
  leaveFamily as leave,
} from '@/lib/family';
import { notifyListUpdate } from '@/lib/pusher/server';
import { getShoppingList } from '@/lib/shopping/service';
import { ClearListSnapshot } from '@/components/clear-list-snapshot';
import {
  clearData,
  createCategory,
  createFamily,
  createProduct,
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

describe('managing members', () => {
  let familyId: string;
  let admin: string;
  let second: string;
  let third: string;

  const joinedOn = (userId: string, day: number) =>
    db
      .update(profiles)
      .set({ joinedAt: new Date(Date.UTC(2026, 0, day)) })
      .where(eq(profiles.id, userId));
  const family = async () =>
    (await db.select().from(families).where(eq(families.id, familyId)))[0];
  const currentAdmin = async () =>
    findAdminId((await family()).adminId, await getFamilyMembers(familyId));
  const addAgent = async () => {
    const agentId = await createUser(familyId, { email: 'agent@test' });
    await db
      .update(users)
      .set({ loginDisabled: true })
      .where(eq(users.id, agentId));
    await joinedOn(agentId, 1);
    await db.insert(apiKeys).values({
      familyId,
      agentProfileId: agentId,
      keyHash: 'hash',
      keyPrefix: 'cartlo_sk_',
    });
    return agentId;
  };
  const activeKeys = async () =>
    (await db.select().from(apiKeys)).filter((k) => !k.revokedAt).length;

  beforeEach(async () => {
    familyId = await createFamily();
    // Accounts are older in the opposite order to joining.
    third = await createUser(familyId);
    second = await createUser(familyId);
    admin = await createUser(familyId);
    await joinedOn(admin, 2);
    await joinedOn(second, 3);
    await joinedOn(third, 4);
  });

  it('the creator becomes admin', async () => {
    const userId = await createUser(null);
    signInAs(userId);
    await create('Nowa');
    const [created] = await db
      .select()
      .from(families)
      .where(eq(families.name, 'Nowa'));
    expect(created.adminId).toBe(userId);
  });

  it('without a recorded admin it is the longest-standing person', async () => {
    await addAgent(); // joined first, but is not a person
    expect(await currentAdmin()).toBe(admin);
  });

  it('only the admin can remove people or pass on the role', async () => {
    signInAs(second);
    expect((await removeMember(third, false)).success).toBe(false);
    expect((await transferAdmin(second)).success).toBe(false);
    expect(await familyOf(third)).toBe(familyId);
    expect(await currentAdmin()).toBe(admin);
  });

  it('a removed person loses access and the old invite', async () => {
    signInAs(third);
    await addProduct('Mleko');
    const { inviteCode } = await family();

    signInAs(admin);
    expect(await removeMember(third, true)).toEqual({ success: true });
    expect(await familyOf(third)).toBeNull();
    expect(notifyListUpdate).toHaveBeenCalledWith(familyId);
    // What they added stays
    expect(await db.$count(shoppingItems)).toBe(1);

    signInAs(third);
    expect((await addProduct('Chleb')).success).toBe(false);
    expect((await join(inviteCode)).success).toBe(false);
  });

  it('removing someone revokes the API key only if asked to', async () => {
    await addAgent();
    signInAs(admin);
    await removeMember(third, false);
    expect(await activeKeys()).toBe(1);
    await removeMember(second, true);
    expect(await activeKeys()).toBe(0);
  });

  it('nobody can remove themselves, the agent or a stranger', async () => {
    const agentId = await addAgent();
    const strangerId = await createUser(await createFamily());
    const { inviteCode } = await family();
    signInAs(admin);
    for (const id of [admin, agentId, strangerId, 'x']) {
      expect((await removeMember(id, true)).success, id).toBe(false);
      expect((await transferAdmin(id)).success, id).toBe(false);
    }
    expect(await familyOf(strangerId)).not.toBeNull();
    expect((await family()).inviteCode).toBe(inviteCode);
    expect(await activeKeys()).toBe(1);
  });

  it('the role can be passed on', async () => {
    signInAs(admin);
    expect(await transferAdmin(third)).toEqual({ success: true });
    expect(await currentAdmin()).toBe(third);
    expect((await removeMember(second, false)).success).toBe(false);
  });

  it('the role moves to the longest-standing when the admin leaves', async () => {
    signInAs(admin);
    await transferAdmin(third);
    signInAs(third);
    expect(await leaveFamily(false)).toEqual({ success: true });
    expect(await currentAdmin()).toBe(admin);

    // Coming back does not bring the role back
    expect((await join((await family()).inviteCode)).success).toBe(true);
    expect(await currentAdmin()).toBe(admin);
  });

  it('deleteFamily is ignored while others remain', async () => {
    signInAs(second);
    expect(await leaveFamily(true)).toEqual({ success: true });
    expect(await family()).toBeTruthy();
    expect(await familyOf(admin)).toBe(familyId);
  });

  it('the last person deletes the family, only after confirming', async () => {
    const otherFamily = await createFamily('Inna');
    await createProduct({ name: 'Mleko' });
    await createProduct({ name: 'Hummus', familyId });
    await createCategory('Własna', familyId);
    await addAgent();
    signInAs(admin);
    await addProduct('Chleb');
    await db
      .insert(templates)
      .values({ familyId, name: 'Tydzień', createdBy: admin });
    await removeMember(second, false);
    await removeMember(third, false);

    expect(await leaveFamily(false)).toEqual({
      success: false,
      needsConfirmation: true,
    });
    expect(await familyOf(admin)).toBe(familyId);

    expect(await leaveFamily(true)).toEqual({ success: true });
    expect(await familyOf(admin)).toBeNull();
    expect(await db.select().from(families)).toMatchObject([
      { id: otherFamily },
    ]);
    for (const table of [shoppingItems, templates, categories, apiKeys]) {
      expect(await db.$count(table)).toBe(0);
    }
    expect(await db.select().from(products)).toMatchObject([
      { name: 'Mleko', familyId: null },
    ]);
    // The people stay, the agent's account does not
    expect(await db.$count(users)).toBe(3);

    expect((await create('Od nowa')).error).toBeNull();
  });

  it('of the last two leaving at once, one has to confirm', async () => {
    signInAs(admin);
    await removeMember(third, false);
    const results = await Promise.all(
      [admin, second].map((userId) =>
        leave({ familyId, userId, deleteFamily: false }),
      ),
    );
    expect(results.sort()).toEqual(['left', 'needs_confirmation']);
    expect(await getFamilyMembers(familyId)).toHaveLength(1);
  });

  it('a founder without a recorded date is not outranked', async () => {
    // As created by the previous version of the app during a deployment
    await db
      .update(profiles)
      .set({ joinedAt: null, createdAt: new Date(Date.UTC(2026, 0, 1)) })
      .where(eq(profiles.id, third));
    expect(await currentAdmin()).toBe(third);
  });

  it('revokes the key when the choice is missing', async () => {
    await addAgent();
    signInAs(admin);
    await removeMember(third, undefined as unknown as boolean);
    expect(await activeKeys()).toBe(0);
  });

  it('leaving twice is fine, and other devices are told', async () => {
    signInAs(admin);
    expect(await leaveFamily(false)).toEqual({ success: true });
    expect(await leaveFamily(false)).toEqual({ success: true });
    expect(notifyListUpdate).toHaveBeenCalledTimes(1);

    signInAs(second);
    await leaveFamily(false);
    signInAs(third);
    vi.mocked(notifyListUpdate).mockClear();
    await leaveFamily(true);
    expect(notifyListUpdate).toHaveBeenCalledWith(familyId);
  });

  it('the list still names someone who left', async () => {
    signInAs(third);
    await addProduct('Mleko');
    await leaveFamily(false);
    expect((await getShoppingList(familyId)).memberNames[third]).toBe('Ala');
  });

  it('only members get a new API key', async () => {
    signInAs(second);
    expect((await generateApiKey()).success).toBe(true);
    expect((await generateApiKey()).success).toBe(true);
    expect(await activeKeys()).toBe(1);
    signInAs(await createUser(null));
    expect((await generateApiKey()).success).toBe(false);
  });
});

describe('the invite page', () => {
  const text = async (code: string) =>
    renderToStaticMarkup(
      await JoinPage({ params: Promise.resolve({ code }) }),
    ).replace(/<[^>]+>/g, '');

  it('never tells people to leave the family it invites to', async () => {
    const ownId = await createFamily('Moja');
    await createFamily('Inna');
    const [own, other] = await db.select().from(families);
    signInAs(await createUser(ownId));
    expect(await text(own.inviteCode)).toContain('Jesteś w rodzinie „Moja”');
    expect(await text(own.inviteCode)).not.toContain('odejdź');
    expect(await text(other.inviteCode)).toContain('najpierw odejdź');
    signInAs(await createUser(null));
    expect(await text(other.inviteCode)).toContain('Inna');
  });
});

it('pages for people without a family drop the saved list', async () => {
  await createFamily();
  const [{ inviteCode }] = await db.select().from(families);
  signInAs(await createUser(null));
  const types = (node: unknown): unknown[] => {
    if (Array.isArray(node)) return node.flatMap(types);
    if (!node || typeof node !== 'object' || !('props' in node)) return [];
    const element = node as { type: unknown; props: { children?: unknown } };
    return [element.type, ...types(element.props.children)];
  };
  const params = Promise.resolve({ code: inviteCode });
  expect(types(await OnboardingPage())).toContain(ClearListSnapshot);
  expect(types(await JoinPage({ params }))).toContain(ClearListSnapshot);
});
