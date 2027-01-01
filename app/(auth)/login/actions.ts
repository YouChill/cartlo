'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { LoginRateLimitError, isReservedEmailDomain, signIn } from '@/lib/auth';
import {
  buildOnboardingRedirectPath,
  sanitizeCallbackUrl,
} from '@/lib/auth-redirect';
import { db } from '@/lib/db';
import { users, profiles } from '@/lib/db/schema';
import { RATE_LIMIT_MESSAGE, clientIp, rateLimit } from '@/lib/rate-limit';

export type AuthFormState = {
  error: string | null;
};

export async function login(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const joinCode = (formData.get('joinCode') as string) || null;
  const callbackUrl = sanitizeCallbackUrl(
    formData.get('callbackUrl') as string | null,
  );

  if (!email || !password) {
    return { error: 'Wypełnij wszystkie pola.' };
  }

  try {
    await signIn('credentials', {
      email: email.toLowerCase(),
      password,
      redirect: false,
    });
  } catch (err) {
    if (err instanceof LoginRateLimitError) {
      return { error: RATE_LIMIT_MESSAGE };
    }
    return { error: 'Nieprawidłowy email lub hasło.' };
  }

  // If there's a join code, redirect to the join page
  if (joinCode) {
    redirect(`/join/${joinCode}`);
  }

  // Check if user has a family
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email.toLowerCase()))
    .limit(1);

  if (user) {
    const [profile] = await db
      .select({ familyId: profiles.familyId })
      .from(profiles)
      .where(eq(profiles.id, user.id))
      .limit(1);

    if (profile?.familyId) {
      redirect(callbackUrl ?? '/');
    } else {
      redirect(buildOnboardingRedirectPath(callbackUrl));
    }
  }

  redirect(callbackUrl ?? '/');
}

export async function register(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const confirmPassword = formData.get('confirmPassword') as string;
  const joinCode = (formData.get('joinCode') as string) || null;
  const callbackUrl = sanitizeCallbackUrl(
    formData.get('callbackUrl') as string | null,
  );

  if (!email || !password || !confirmPassword) {
    return { error: 'Wypełnij wszystkie pola.' };
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return { error: 'Podaj poprawny adres email.' };
  }

  // Never allow registering under the reserved synthetic-agent domain — it is
  // used for system API accounts and must not be claimable by real users.
  if (isReservedEmailDomain(email)) {
    return { error: 'Podaj poprawny adres email.' };
  }

  if (password.length < 6) {
    return { error: 'Hasło musi mieć minimum 6 znaków.' };
  }

  if (password !== confirmPassword) {
    return { error: 'Hasła nie są identyczne.' };
  }

  if (!(await rateLimit('register', clientIp(await headers()))).ok) {
    return { error: RATE_LIMIT_MESSAGE };
  }

  const normalizedEmail = email.toLowerCase();

  // Check if email already exists
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existing) {
    return { error: 'Ten email jest już zarejestrowany.' };
  }

  // Create user
  const passwordHash = await bcrypt.hash(password, 12);

  const [newUser] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      passwordHash,
    })
    .returning({ id: users.id });

  // Create profile
  const displayName = normalizedEmail.split('@')[0];
  await db.insert(profiles).values({
    id: newUser.id,
    displayName,
  });

  // Sign in immediately
  try {
    await signIn('credentials', {
      email: normalizedEmail,
      password,
      redirect: false,
    });
  } catch {
    // Sign in might throw on redirect, that's ok
  }

  // If there's a join code, redirect to the join page
  if (joinCode) {
    redirect(`/join/${joinCode}`);
  }

  redirect(buildOnboardingRedirectPath(callbackUrl));
}
