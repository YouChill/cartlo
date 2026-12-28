import { cache } from 'react';
import NextAuth, { CredentialsSignin } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { users, profiles } from '@/lib/db/schema';
import { isSchemaOutOfDateError } from '@/lib/password-reset';
import { clearRateLimit, clientIp, rateLimit } from '@/lib/rate-limit';

// Reserved domain for synthetic API "Agent" accounts. Real users must never be
// able to register under it, and agent accounts must never be loginable.
export const AGENT_EMAIL_DOMAIN = 'agent.cartlo.internal';

export function agentEmailFor(familyId: string): string {
  return `agent+${familyId}@${AGENT_EMAIL_DOMAIN}`;
}

export function isReservedEmailDomain(email: string): boolean {
  return email.toLowerCase().trimEnd().endsWith(`@${AGENT_EMAIL_DOMAIN}`);
}

/** Thrown instead of a plain rejection so the form can say what happened. */
export class LoginRateLimitError extends CredentialsSignin {
  code = 'rate_limited';
}

/**
 * Login limits live in `authorize`, not in the login action, because the
 * credentials endpoint under /api/auth can also be called directly.
 */
async function assertLoginAllowed(email: string, ip: string): Promise<void> {
  const perClient = await Promise.all([
    rateLimit('loginClient', `${ip}|${email}`),
    rateLimit('loginIp', ip),
  ]);
  if (perClient.some((r) => !r.ok)) throw new LoginRateLimitError();

  // Only after the per-client limits: attempts they reject must not count
  // here, or a single address could lock anyone out of their account.
  if (!(await rateLimit('loginAccount', email)).ok) {
    throw new LoginRateLimitError();
  }
}

/** Drop the failed attempts counted against an account from this client. */
export async function clearLoginLimits(
  email: string,
  ip: string,
): Promise<void> {
  await Promise.all([
    clearRateLimit('loginClient', `${ip}|${email}`),
    clearRateLimit('loginAccount', email),
  ]);
}

async function fetchSessionVersion(userId: string): Promise<number | null> {
  const [row] = await db
    .select({ sessionVersion: users.sessionVersion })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.sessionVersion ?? null;
}

/**
 * Current session version of a user: null when the account no longer exists,
 * undefined when it could not be read. One query per page render.
 */
const readSessionVersion = cache(
  async (userId: string): Promise<number | null | undefined> => {
    try {
      return await fetchSessionVersion(userId);
    } catch (err) {
      console.error('[auth] Session version lookup failed:', err);
      return undefined;
    }
  },
);

/**
 * Version to stamp on a new session. A failed read rejects the login, except
 * before the migration, when every account is at version 0.
 */
async function sessionVersionForLogin(userId: string): Promise<number | null> {
  try {
    return await fetchSessionVersion(userId);
  } catch (err) {
    if (isSchemaOutOfDateError(err)) return 0;
    throw err;
  }
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  session: { strategy: 'jwt' },
  pages: {
    signIn: '/login',
  },
  providers: [
    Credentials({
      credentials: {
        email: {},
        password: {},
      },
      async authorize(credentials, request) {
        const { email: rawEmail, password } = credentials;

        if (typeof rawEmail !== 'string' || typeof password !== 'string') {
          return null;
        }
        if (!rawEmail || !password) return null;

        const email = rawEmail.toLowerCase();
        const ip = clientIp(request.headers);
        await assertLoginAllowed(email, ip);

        const [account] = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);
        if (!account) return null;

        // Read before the hash: if the password changes while we compare it,
        // the session gets the old version and is rejected right away.
        const sessionVersion = await sessionVersionForLogin(account.id);

        const [user] = await db
          .select({
            id: users.id,
            email: users.email,
            passwordHash: users.passwordHash,
            loginDisabled: users.loginDisabled,
          })
          .from(users)
          .where(eq(users.id, account.id))
          .limit(1);

        if (!user) return null;

        // Synthetic/system accounts (e.g. API agents) can never log in,
        // regardless of the stored password hash.
        if (user.loginDisabled) return null;

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) return null;

        await clearLoginLimits(email, ip);

        return {
          id: user.id,
          email: user.email,
          sessionVersion,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.sessionVersion = (
          user as { sessionVersion?: number }
        ).sessionVersion;
        return token;
      }
      if (!token.id) return token;

      // Runs on every authenticated request. Returning null ends the session
      // and clears its cookie.
      const current = await readSessionVersion(token.id as string);
      // Database hiccup: keep the session, the page's own queries will fail.
      if (current === undefined) return token;
      // Sessions issued before versioning have none; that counts as 0.
      return (token.sessionVersion ?? 0) === current ? token : null;
    },
    async session({ session, token }) {
      if (token.id) {
        session.user.id = token.id as string;
      }
      return session;
    },
  },
});

/**
 * Get the current authenticated user's ID from the session.
 * Returns null if not authenticated.
 */
export async function getCurrentUserId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

/**
 * Get the current user's profile (with family_id).
 * Returns null if not authenticated or no profile exists.
 */
export async function getCurrentProfile() {
  const userId = await getCurrentUserId();
  if (!userId) return null;

  const [profile] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  return profile ?? null;
}
