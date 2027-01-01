'use client';

import { usePathname } from 'next/navigation';

const PAGE_TITLES: Record<string, string> = {
  '/': 'Lista zakupow',
  '/import': 'Import listy',
  '/templates': 'Szablony',
  '/family': 'Rodzina',
  '/settings': 'Ustawienia',
};

export function AppHeader({
  user,
  pathname: override,
}: {
  user: React.ReactNode;
  pathname?: string;
}) {
  const routerPathname = usePathname();
  const pathname = override ?? routerPathname;
  const title = PAGE_TITLES[pathname] ?? 'Cartlo';

  return (
    <header className="flex h-14 items-center justify-between border-b border-border-light px-4 lg:px-6">
      <h1 className="text-lg font-bold text-text-primary lg:text-2xl">
        {title}
      </h1>
      {user}
    </header>
  );
}
