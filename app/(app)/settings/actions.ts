'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { after } from 'next/server';
import { randomBytes } from 'crypto';
import { eq, and, or, isNull, ilike, desc, inArray, sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import {
  signIn,
  signOut as authSignOut,
  getCurrentUserId,
  agentEmailFor,
  clearLoginLimits,
} from '@/lib/auth';
import { db } from '@/lib/db';
import {
  profiles,
  users,
  products,
  categories,
  shoppingItems,
  apiKeys,
} from '@/lib/db/schema';
import { isCategoryVisibleToFamily } from '@/lib/db/scope';
import { generateApiKeyString, hashApiKey } from '@/lib/api/auth';
import {
  escapeHtml,
  getAppBaseUrl,
  isEmailConfigured,
  sendEmail,
} from '@/lib/email';
import { sendPasswordChangedEmail } from '@/lib/email/password-changed';
import {
  SCHEMA_OUT_OF_DATE_MESSAGE,
  isSchemaOutOfDateError,
  setPassword,
} from '@/lib/password-reset';
import { atomically } from '@/lib/db/atomically';
import { getFamilyOf, isMember, lockFamily } from '@/lib/family';
import { notifyListUpdate } from '@/lib/pusher/server';
import { setFamilyProductCategory } from '@/lib/shopping/family-products';
import { RATE_LIMIT_MESSAGE, clientIp, rateLimit } from '@/lib/rate-limit';

// ---------------------------------------------------------------------------
// Sign out
// ---------------------------------------------------------------------------
export async function signOut() {
  await authSignOut({ redirectTo: '/login' });
}

// ---------------------------------------------------------------------------
// Update display name
// ---------------------------------------------------------------------------
export type UpdateProfileState = {
  error: string | null;
  success: boolean;
};

export async function updateDisplayName(
  _prevState: UpdateProfileState,
  formData: FormData,
): Promise<UpdateProfileState> {
  const displayName = (formData.get('displayName') as string)?.trim();

  if (!displayName) {
    return { error: 'Podaj swoje imię.', success: false };
  }
  if (displayName.length < 2) {
    return { error: 'Imię musi mieć minimum 2 znaki.', success: false };
  }
  if (displayName.length > 30) {
    return { error: 'Imię może mieć maksymalnie 30 znaków.', success: false };
  }

  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  await db.update(profiles).set({ displayName }).where(eq(profiles.id, userId));

  revalidatePath('/', 'layout');
  return { error: null, success: true };
}

// ---------------------------------------------------------------------------
// Change password
// ---------------------------------------------------------------------------
export type ChangePasswordState = {
  error: string | null;
};

export async function changePassword(
  _prevState: ChangePasswordState,
  formData: FormData,
): Promise<ChangePasswordState> {
  const currentPassword = (formData.get('currentPassword') as string) ?? '';
  const newPassword = (formData.get('newPassword') as string) ?? '';
  const confirmPassword = (formData.get('confirmPassword') as string) ?? '';

  if (!currentPassword || !newPassword || !confirmPassword) {
    return { error: 'Wypełnij wszystkie pola.' };
  }
  if (newPassword.length < 6) {
    return {
      error: 'Nowe hasło musi mieć minimum 6 znaków.',
    };
  }
  if (newPassword !== confirmPassword) {
    return { error: 'Hasła nie są identyczne.' };
  }

  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  if (!(await rateLimit('changePassword', userId)).ok) {
    return { error: RATE_LIMIT_MESSAGE };
  }

  const [user] = await db
    .select({ email: users.email, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) redirect('/login');

  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) {
    return { error: 'Obecne hasło jest nieprawidłowe.' };
  }

  const newHash = await bcrypt.hash(newPassword, 12);
  try {
    await setPassword(userId, newHash);
  } catch (err) {
    console.error('Password change error:', err);
    return {
      error: isSchemaOutOfDateError(err)
        ? SCHEMA_OUT_OF_DATE_MESSAGE
        : 'Wystąpił błąd. Spróbuj ponownie za chwilę.',
    };
  }

  // The change ended every session, this one included — start a new one here.
  await clearLoginLimits(user.email, clientIp(await headers()));
  let signedIn = false;
  try {
    await signIn('credentials', {
      email: user.email,
      password: newPassword,
      redirect: false,
    });
    signedIn = true;
  } catch (err) {
    console.error('Sign-in after password change failed:', err);
  }
  // Security notification — best effort, never delays the response.
  after(() => sendPasswordChangedEmail(user.email));

  // Redirect either way: re-rendering in place would still see the old, now
  // invalid session cookie.
  redirect(signedIn ? '/settings?password=changed' : '/login?reset=1');
}

// ---------------------------------------------------------------------------
// Send invite email
// ---------------------------------------------------------------------------
export type InviteEmailState = {
  error: string | null;
  success: boolean;
};

export async function sendInviteEmail(
  _prevState: InviteEmailState,
  formData: FormData,
): Promise<InviteEmailState> {
  const email = (formData.get('email') as string)?.trim().toLowerCase();

  if (!email) {
    return { error: 'Podaj adres email.', success: false };
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return { error: 'Podaj prawidłowy adres email.', success: false };
  }

  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  const [profile] = await db
    .select({ familyId: profiles.familyId, displayName: profiles.displayName })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId) {
    return { error: 'Nie należysz do żadnej rodziny.', success: false };
  }

  const family = await getFamilyOf(userId);
  if (!family) {
    return { error: 'Nie należysz do żadnej rodziny.', success: false };
  }

  if (!isEmailConfigured()) {
    return {
      error:
        'Wysyłanie emaili nie jest skonfigurowane. Użyj linku zaproszenia.',
      success: false,
    };
  }

  if (!(await rateLimit('inviteEmail', userId)).ok) {
    return { error: RATE_LIMIT_MESSAGE, success: false };
  }

  const baseUrl = getAppBaseUrl();
  const inviteLink = `${baseUrl}/join/${family.inviteCode}`;

  try {
    // Escape all user-controlled values before interpolating into HTML —
    // displayName and family name are user-set and would otherwise allow
    // HTML/markup injection into the outbound email.
    const safeDisplayName = escapeHtml(profile.displayName);
    const safeFamilyName = escapeHtml(family.name);

    await sendEmail({
      to: email,
      subject: `${profile.displayName} zaprasza Cię do rodziny "${family.name}" w Cartlo`,
      text:
        `${profile.displayName} zaprasza Cię do wspólnej listy zakupów w Cartlo.\n\n` +
        `Dołącz do rodziny "${family.name}":\n${inviteLink}\n`,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 16px;">
          <h2 style="color: #1a1a1a; margin-bottom: 8px;">Dołącz do rodziny "${safeFamilyName}"</h2>
          <p style="color: #6b6b6b; font-size: 15px; line-height: 1.6;">
            ${safeDisplayName} zaprasza Cię do wspólnej listy zakupów w <strong>Cartlo</strong>.
          </p>
          <a href="${inviteLink}"
             style="display: inline-block; margin-top: 16px; padding: 12px 24px;
                    background: #4ade80; color: #fff; font-weight: 600;
                    text-decoration: none; border-radius: 12px; font-size: 15px;">
            Dołącz do rodziny
          </a>
          <p style="margin-top: 24px; color: #9b9b9b; font-size: 13px;">
            Lub skopiuj link: <br/>
            <a href="${inviteLink}" style="color: #4ade80;">${escapeHtml(inviteLink)}</a>
          </p>
        </div>
      `,
    });

    return { error: null, success: true };
  } catch (err) {
    console.error('Email send error:', err);
    return {
      error: 'Wystąpił błąd podczas wysyłania. Spróbuj ponownie.',
      success: false,
    };
  }
}

// ---------------------------------------------------------------------------
// API key for the agent REST API (/api/v1)
// ---------------------------------------------------------------------------

/**
 * Find or create the family's system "Agent" profile that API writes are
 * attributed to. Profiles require a users row (PK/FK), so the agent gets a
 * synthetic user with an unusable password hash (bcrypt.compare always fails
 * against a non-bcrypt string) and an internal, per-family email.
 */
async function ensureAgentProfile(familyId: string): Promise<string> {
  const agentEmail = agentEmailFor(familyId);

  let [agentUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, agentEmail))
    .limit(1);

  if (!agentUser) {
    [agentUser] = await db
      .insert(users)
      .values({
        email: agentEmail,
        passwordHash: randomBytes(32).toString('hex'),
        loginDisabled: true,
      })
      .returning({ id: users.id });
  } else {
    // Defensively ensure the account can never be logged into, even if it
    // predates the loginDisabled flag or was created by another path.
    await db
      .update(users)
      .set({ loginDisabled: true })
      .where(eq(users.id, agentUser.id));
  }

  const [agentProfile] = await db
    .select({ id: profiles.id, familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, agentUser.id))
    .limit(1);

  if (!agentProfile) {
    await db.insert(profiles).values({
      id: agentUser.id,
      familyId,
      displayName: 'Agent',
    });
  } else if (agentProfile.familyId !== familyId) {
    await db
      .update(profiles)
      .set({ familyId })
      .where(eq(profiles.id, agentUser.id));
  }

  return agentUser.id;
}

export async function generateApiKey(): Promise<{
  success: boolean;
  error?: string;
  apiKey?: string;
}> {
  try {
    const userId = await getCurrentUserId();
    if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

    const [profile] = await db
      .select({ familyId: profiles.familyId })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!profile?.familyId) {
      return { success: false, error: 'Nie należysz do rodziny' };
    }

    const agentProfileId = await ensureAgentProfile(profile.familyId);

    // One active key per family — generating a new one revokes the old.
    // Only for someone still in the family: a person being removed right now
    // must not walk away with a working key.
    const apiKey = generateApiKeyString();
    const { familyId } = profile;
    const stillMember = isMember(familyId, userId);
    const [, , created] = await atomically([
      lockFamily(familyId),
      sql`UPDATE api_keys SET revoked_at = now()
          WHERE family_id = ${familyId} AND revoked_at IS NULL
            AND ${stillMember}`,
      sql`INSERT INTO api_keys (family_id, agent_profile_id, key_hash, key_prefix)
          SELECT ${familyId}::uuid, ${agentProfileId}::uuid,
            ${hashApiKey(apiKey)}, ${apiKey.slice(0, 16)}
          WHERE ${stillMember}
          RETURNING id`,
    ]);
    if (created.length === 0) {
      return { success: false, error: 'Nie należysz do rodziny' };
    }

    revalidatePath('/settings');
    return { success: true, apiKey };
  } catch (error) {
    console.error('generateApiKey error:', error);
    return {
      success: false,
      error: 'Wystąpił błąd podczas generowania klucza',
    };
  }
}

export async function revokeApiKey(): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const userId = await getCurrentUserId();
    if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

    const [profile] = await db
      .select({ familyId: profiles.familyId })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!profile?.familyId) {
      return { success: false, error: 'Nie należysz do rodziny' };
    }

    await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiKeys.familyId, profile.familyId), isNull(apiKeys.revokedAt)),
      );

    revalidatePath('/settings');
    return { success: true };
  } catch (error) {
    console.error('revokeApiKey error:', error);
    return {
      success: false,
      error: 'Wystąpił błąd podczas unieważniania klucza',
    };
  }
}

// ---------------------------------------------------------------------------
// Search products for category management
// ---------------------------------------------------------------------------
export type ProductWithCategory = {
  id: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryIcon: string | null;
};

export async function searchProductsForSettings(
  query: string,
): Promise<ProductWithCategory[]> {
  try {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const userId = await getCurrentUserId();
    if (!userId) return [];

    const [profile] = await db
      .select({ familyId: profiles.familyId })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!profile?.familyId) return [];

    const rows = await db
      .select({
        id: products.id,
        name: products.name,
        categoryId: products.categoryId,
        familyId: products.familyId,
      })
      .from(products)
      .where(
        and(
          ilike(products.name, `%${trimmed}%`),
          or(
            isNull(products.familyId),
            eq(products.familyId, profile.familyId),
          ),
        ),
      )
      .orderBy(desc(products.usageCount))
      .limit(40);

    // Re-categorizing a global product creates a family-scoped override with
    // the same name, so the raw query returns both rows. Keep one per name —
    // the family row, which is the one that actually applies here.
    const byName = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const key = row.name.toLowerCase();
      const kept = byName.get(key);
      if (!kept || (kept.familyId === null && row.familyId !== null)) {
        byName.set(key, row);
      }
    }
    const matchedProducts = [...byName.values()].slice(0, 20);

    if (matchedProducts.length === 0) return [];

    // Fetch category info separately (same pattern as main actions.ts)
    const categoryIds = [
      ...new Set(matchedProducts.map((p) => p.categoryId).filter(Boolean)),
    ] as string[];

    const categoryMap: Record<string, { name: string; icon: string }> = {};
    if (categoryIds.length > 0) {
      const cats = await db
        .select({
          id: categories.id,
          name: categories.name,
          icon: categories.icon,
        })
        .from(categories)
        .where(inArray(categories.id, categoryIds));

      for (const c of cats) {
        categoryMap[c.id] = { name: c.name, icon: c.icon };
      }
    }

    return matchedProducts.map((p) => ({
      id: p.id,
      name: p.name,
      categoryId: p.categoryId,
      categoryName: p.categoryId
        ? (categoryMap[p.categoryId]?.name ?? null)
        : null,
      categoryIcon: p.categoryId
        ? (categoryMap[p.categoryId]?.icon ?? null)
        : null,
    }));
  } catch (error) {
    console.error('searchProductsForSettings error:', error);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Update product category (from settings)
// ---------------------------------------------------------------------------
export async function updateProductCategory(
  productId: string,
  categoryId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const userId = await getCurrentUserId();
    if (!userId) return { success: false, error: 'Nie jesteś zalogowany' };

    const [profile] = await db
      .select({ familyId: profiles.familyId })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!profile?.familyId)
      return { success: false, error: 'Nie należysz do rodziny' };

    // The target category must be global or owned by this family.
    if (!(await isCategoryVisibleToFamily(categoryId, profile.familyId))) {
      return { success: false, error: 'Nieprawidłowa kategoria' };
    }

    // Get product to verify access and get name
    const [product] = await db
      .select({
        id: products.id,
        name: products.name,
      })
      .from(products)
      .where(
        and(
          eq(products.id, productId),
          or(
            isNull(products.familyId),
            eq(products.familyId, profile.familyId),
          ),
        ),
      )
      .limit(1);

    if (!product) return { success: false, error: 'Nie znaleziono produktu' };

    await setFamilyProductCategory({
      familyId: profile.familyId,
      name: product.name,
      categoryId,
    });

    // Also update any active shopping items with this product name
    await db
      .update(shoppingItems)
      .set({ categoryId })
      .where(
        and(
          eq(shoppingItems.familyId, profile.familyId),
          sql`lower(${shoppingItems.productName}) = lower(${product.name})`,
        ),
      );
    notifyListUpdate(profile.familyId);

    revalidatePath('/');
    revalidatePath('/settings');
    return { success: true };
  } catch (error) {
    console.error('updateProductCategory error:', error);
    return { success: false, error: 'Wystąpił błąd podczas zmiany kategorii' };
  }
}
