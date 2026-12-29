import { vi } from 'vitest';

// Everything outside the app's own code is replaced here; the database is a
// real Postgres running in memory (tests/helpers/db.ts).

vi.mock('@/lib/db', () => import('./helpers/db'));

vi.mock('@/lib/auth', () => import('./helpers/session'));

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (await import('./helpers/after')).after,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: () => {} }),
}));

vi.mock('@/lib/pusher/server', () => ({
  notifyListUpdate: vi.fn(),
  sendListUpdate: vi.fn(async () => {}),
}));

vi.mock('@/lib/embeddings', () => ({
  isEmbeddingConfigured: vi.fn(() => false),
  generateEmbedding: vi.fn(async () => Array(1536).fill(0.1)),
  findSimilarProducts: vi.fn(async () => []),
  saveProductEmbedding: vi.fn(async () => {}),
  upsertProductEmbedding: vi.fn(async () => []),
}));
