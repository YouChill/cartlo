import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { families } from '@/lib/db/schema';
import { ClearListSnapshot } from '@/components/clear-list-snapshot';
import { getCurrentUserId } from '@/lib/auth';
import { getUserProfile } from '@/lib/profile';
import { JoinForm } from './join-form';

export const metadata = {
  title: 'Dołącz do rodziny — Cartlo',
};

type Props = {
  params: Promise<{ code: string }>;
};

export default async function JoinPage({ params }: Props) {
  const { code } = await params;

  // Validate invite code server-side
  const [family] = await db
    .select({ id: families.id, name: families.name })
    .from(families)
    .where(eq(families.inviteCode, code))
    .limit(1);

  const userId = await getCurrentUserId();
  const profile = userId ? await getUserProfile(userId) : null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--background)] px-4">
      {/* Someone removed from a family must not keep its list */}
      {userId && !profile?.familyId && <ClearListSnapshot />}
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-text-primary">Cartlo</h1>
        </div>

        {family && profile?.familyId ? (
          <div className="rounded-2xl border border-border bg-surface p-6 text-center shadow-md">
            <h2 className="text-lg font-bold text-text-primary">
              {profile.familyId === family.id
                ? `Jesteś w rodzinie „${family.name}”`
                : 'Już należysz do rodziny'}
            </h2>
            {profile.familyId === family.id ? (
              <p className="mt-2 text-sm text-text-secondary">
                To link dla osób, które chcesz do niej zaprosić.{' '}
                <Link href="/" className="font-semibold underline">
                  Przejdź do listy
                </Link>
              </p>
            ) : (
              <p className="mt-2 text-sm text-text-secondary">
                Aby dołączyć do „{family.name}”, najpierw odejdź z obecnej
                rodziny na stronie{' '}
                <Link href="/family" className="font-semibold underline">
                  Rodzina
                </Link>
                .
              </p>
            )}
          </div>
        ) : family ? (
          <JoinForm code={code} familyName={family.name} />
        ) : (
          <div className="rounded-2xl border border-border bg-surface p-6 shadow-md">
            <div className="text-center">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-error-bg">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-error-text"
                >
                  <circle cx="12" cy="12" r="10" />
                  <line x1="15" y1="9" x2="9" y2="15" />
                  <line x1="9" y1="9" x2="15" y2="15" />
                </svg>
              </div>
              <h2 className="text-lg font-bold text-text-primary">
                Nieprawidłowy link
              </h2>
              <p className="mt-2 text-sm text-text-secondary">
                Ten kod zaproszeniowy jest nieprawidłowy lub wygasł.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
