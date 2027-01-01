import { redirect } from 'next/navigation';
import { getCurrentUserId } from '@/lib/auth';
import { sanitizeCallbackUrl } from '@/lib/auth-redirect';
import { getUserProfile } from '@/lib/profile';
import { ClearListSnapshot } from '@/components/clear-list-snapshot';
import { OnboardingForm } from './onboarding-form';

export const metadata = {
  title: 'Witaj w Cartlo',
};

type Props = {
  searchParams?: Promise<{ callbackUrl?: string; next?: string }>;
};

export default async function OnboardingPage({ searchParams }: Props = {}) {
  const userId = await getCurrentUserId();
  if (!userId) redirect('/login');

  const { callbackUrl, next } = (await searchParams) ?? {};
  const safeCallbackUrl =
    sanitizeCallbackUrl(callbackUrl) ?? sanitizeCallbackUrl(next) ?? undefined;

  const profile = await getUserProfile(userId);
  if (profile?.familyId) redirect(safeCallbackUrl ?? '/');

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--background)] px-4">
      {/* Someone who left or was removed must not keep the old list */}
      <ClearListSnapshot />
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-text-primary">
            Witaj w Cartlo!
          </h1>
          <p className="mt-2 text-sm text-text-secondary">Jak chcesz zacząć?</p>
        </div>
        <OnboardingForm callbackUrl={safeCallbackUrl} />
      </div>
    </div>
  );
}
