import { createHash } from 'crypto';
import { eq, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { rateLimits } from '@/lib/db/schema';

const MINUTE = 60;
const HOUR = 60 * MINUTE;

type Rule = { limit: number; windowSeconds: number };

/** Every limit in the app, in one place. Fixed windows. */
const RULES = {
  // Tight limit for one client guessing one account…
  loginClient: { limit: 10, windowSeconds: 15 * MINUTE },
  // …one client trying many accounts…
  loginIp: { limit: 50, windowSeconds: 15 * MINUTE },
  // …and many clients guessing one account. High on purpose: a low value would
  // let anyone lock somebody else out by failing on their behalf.
  loginAccount: { limit: 100, windowSeconds: HOUR },
  register: { limit: 10, windowSeconds: HOUR },
  forgotPasswordIp: { limit: 20, windowSeconds: HOUR },
  forgotPasswordAccount: { limit: 5, windowSeconds: HOUR },
  changePassword: { limit: 10, windowSeconds: 15 * MINUTE },
  inviteEmail: { limit: 20, windowSeconds: 24 * HOUR },
  apiKey: { limit: 120, windowSeconds: MINUTE },
  // These two guard OpenAI spend.
  semanticSearch: { limit: 30, windowSeconds: MINUTE },
  learnProduct: { limit: 200, windowSeconds: HOUR },
} satisfies Record<string, Rule>;

export type RateLimitRule = keyof typeof RULES;

export type RateLimitResult = { ok: boolean; retryAfterSeconds: number };

/** Hashed, so the table holds no emails or IP addresses. */
function storageKey(rule: RateLimitRule, id: string): string {
  return `${rule}:${createHash('sha256').update(id).digest('hex')}`;
}

/**
 * Count one attempt and say whether it is still within the limit. Counting and
 * checking are a single atomic statement, so parallel requests can't slip by.
 *
 * Fails open: if the table is missing or the query fails, the attempt is
 * allowed and the error logged — a broken limiter must not lock everyone out.
 */
export async function rateLimit(
  rule: RateLimitRule,
  id: string,
): Promise<RateLimitResult> {
  const { limit, windowSeconds } = RULES[rule];
  const freshExpiry = sql`now() + make_interval(secs => ${windowSeconds})`;
  const isExpired = sql`${rateLimits.expiresAt} <= now()`;

  try {
    const [row] = await db
      .insert(rateLimits)
      .values({
        key: storageKey(rule, id),
        count: 1,
        expiresAt: freshExpiry,
      })
      .onConflictDoUpdate({
        target: rateLimits.key,
        set: {
          count: sql`CASE WHEN ${isExpired} THEN 1 ELSE ${rateLimits.count} + 1 END`,
          expiresAt: sql`CASE WHEN ${isExpired} THEN ${freshExpiry} ELSE ${rateLimits.expiresAt} END`,
        },
      })
      .returning({
        count: rateLimits.count,
        retryAfter: sql<string>`ceil(extract(epoch from ${rateLimits.expiresAt} - now()))`,
      });

    return {
      ok: row.count <= limit,
      retryAfterSeconds: Math.max(1, Number(row.retryAfter)),
    };
  } catch (err) {
    console.error(`[rate-limit] ${rule} check failed:`, err);
    return { ok: true, retryAfterSeconds: 0 };
  }
}

/** Forget past attempts, e.g. after a successful login. Never throws. */
export async function clearRateLimit(
  rule: RateLimitRule,
  id: string,
): Promise<void> {
  try {
    await db.delete(rateLimits).where(eq(rateLimits.key, storageKey(rule, id)));
  } catch (err) {
    console.error(`[rate-limit] ${rule} reset failed:`, err);
  }
}

/** Delete windows that have ended. Returns the number of removed rows. */
export async function purgeExpiredRateLimits(): Promise<number> {
  const deleted = await db
    .delete(rateLimits)
    .where(lt(rateLimits.expiresAt, sql`now()`))
    .returning({ key: rateLimits.key });
  return deleted.length;
}

/**
 * Client address. Vercel sets these headers itself and drops client-supplied
 * values; behind another proxy, make sure it does the same.
 */
export function clientIp(headers: Headers): string {
  return (
    headers.get('x-real-ip') ??
    headers.get('x-forwarded-for')?.split(',')[0].trim() ??
    'unknown'
  );
}

export const RATE_LIMIT_MESSAGE =
  'Zbyt wiele prób. Odczekaj chwilę i spróbuj ponownie.';
