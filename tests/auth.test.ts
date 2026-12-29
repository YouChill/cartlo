import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { rateLimits, users } from '@/lib/db/schema';
import { setPassword } from '@/lib/password-reset';
import { clientIp, purgeExpiredRateLimits, rateLimit } from '@/lib/rate-limit';
import { clearData, createSchema, createUser, db } from './helpers/db';

vi.unmock('@/lib/auth');

type Token = { id?: string; sessionVersion?: number };
type SessionUser = { id: string; email: string; sessionVersion: number };
type Config = {
  providers: {
    authorize: (
      credentials: Record<string, unknown>,
      request: Request,
    ) => Promise<SessionUser | null>;
  }[];
  callbacks: {
    jwt: (params: {
      token: Token;
      user?: SessionUser;
    }) => Promise<Token | null>;
  };
};

const captured = vi.hoisted(() => ({ config: null as unknown }));

// Auth.js itself is not under test: keep the configuration it is given.
vi.mock('next-auth', () => ({
  default: (config: unknown) => {
    captured.config = config;
    return {};
  },
  CredentialsSignin: class extends Error {},
}));
vi.mock('next-auth/providers/credentials', () => ({
  default: (provider: unknown) => provider,
}));

const EMAIL = 'ala@example.com';
let config: Config;
let userId: string;

const login = (password: string, ip = '1.1.1.1', email = EMAIL) =>
  config.providers[0].authorize(
    { email, password },
    new Request('http://localhost', { headers: { 'x-real-ip': ip } }),
  );

beforeAll(async () => {
  await createSchema();
  await import('@/lib/auth');
  config = captured.config as Config;
});

beforeEach(async () => {
  await clearData();
  userId = await createUser(null, {
    email: EMAIL,
    passwordHash: await bcrypt.hash('dobre-haslo', 4),
  });
});

describe('login', () => {
  it('accepts only the right password', async () => {
    expect(await login('zle-haslo')).toBeNull();
    expect(await login('dobre-haslo', '1.1.1.1', 'ALA@example.com')).toEqual({
      id: userId,
      email: EMAIL,
      sessionVersion: 0,
    });
  });

  it('never lets a disabled account in', async () => {
    await db.update(users).set({ loginDisabled: true });
    expect(await login('dobre-haslo')).toBeNull();
  });

  it('blocks a client after 10 failures, but not other clients', async () => {
    for (let i = 0; i < 10; i++) {
      expect(await login('zle-haslo')).toBeNull();
    }
    await expect(login('dobre-haslo')).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(await login('dobre-haslo', '2.2.2.2')).not.toBeNull();
  });

  it('forgets earlier failures after a successful login', async () => {
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 9; i++) await login('zle-haslo');
      expect(await login('dobre-haslo')).not.toBeNull();
    }
  });

  it('blocks one address trying many accounts', async () => {
    for (let i = 0; i < 50; i++) {
      expect(await login('x', '1.1.1.1', `konto${i}@example.com`)).toBeNull();
    }
    await expect(login('dobre-haslo')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('does not let one address lock someone out of their account', async () => {
    for (let i = 0; i < 120; i++) await login('zle-haslo').catch(() => {});
    expect(await login('dobre-haslo', '2.2.2.2')).not.toBeNull();
  });
});

describe('sessions', () => {
  const issue = async (): Promise<Token> => {
    const user = await login('dobre-haslo');
    return (await config.callbacks.jwt({ token: {}, user: user! }))!;
  };
  const check = (token: Token) => config.callbacks.jwt({ token });

  it('end when the password changes', async () => {
    const token = await issue();
    expect(await check(token)).toEqual(token);
    await setPassword(userId, 'nowy-hash');
    expect(await check(token)).toBeNull();
  });

  it('end when the account is deleted', async () => {
    const token = await issue();
    await db.delete(users).where(eq(users.id, userId));
    expect(await check(token)).toBeNull();
  });

  it('issued before versioning count as version 0', async () => {
    expect(await check({ id: userId })).toEqual({ id: userId });
    await setPassword(userId, 'nowy-hash');
    expect(await check({ id: userId })).toBeNull();
  });
});

describe('rateLimit', () => {
  it('counts per subject and starts over when the window ends', async () => {
    for (let i = 0; i < 10; i++) {
      expect((await rateLimit('changePassword', 'a')).ok).toBe(true);
    }
    const blocked = await rateLimit('changePassword', 'a');
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(800);
    expect((await rateLimit('changePassword', 'b')).ok).toBe(true);

    await db
      .update(rateLimits)
      .set({ expiresAt: sql`now() - interval '1 second'` });
    expect((await rateLimit('changePassword', 'a')).ok).toBe(true);
    expect(await purgeExpiredRateLimits()).toBe(1);
  });

  it('stores no plain identifiers', async () => {
    await rateLimit('loginAccount', EMAIL);
    const [row] = await db.select().from(rateLimits);
    expect(row.key).toMatch(/^loginAccount:[0-9a-f]{64}$/);
  });

  it('takes the address set by the platform', () => {
    expect(clientIp(new Headers({ 'x-real-ip': '9.9.9.9' }))).toBe('9.9.9.9');
    expect(
      clientIp(new Headers({ 'x-forwarded-for': '8.8.8.8, 7.7.7.7' })),
    ).toBe('8.8.8.8');
  });
});
