// Applies the migrations in drizzle/migrations that the database lacks.
//
//   npm run db:migrate              the database in .env.local
//   node scripts/migrate.mjs --deploy   Vercel build: production only
//
// All pending migrations run in one transaction. If one fails, nothing is
// changed and the exit code stops the deployment.
import { Client, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { migrate } from 'drizzle-orm/neon-serverless/migrator';
import ws from 'ws';
import { MIGRATIONS_FOLDER, adoptExistingDatabase } from './migrations.mjs';

/** Any fixed number; keeps two builds from migrating at the same time. */
const LOCK_ID = 727846;

async function main() {
  if (
    process.argv.includes('--deploy') &&
    process.env.VERCEL_ENV !== 'production'
  ) {
    console.log('[migrate] Not a production build, skipping.');
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');

  // The lock belongs to a session, which Neon's connection pooler doesn't keep.
  const url = new URL(process.env.DATABASE_URL);
  url.hostname = url.hostname.replace('-pooler.', '.');

  neonConfig.webSocketConstructor = ws;
  const client = new Client(url.toString());
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    const query = async (text, params) =>
      (await client.query(text, params)).rows;

    if (await adoptExistingDatabase(query)) {
      console.log('[migrate] Existing database: baseline recorded, not run.');
    }
    const count = async () => {
      const [row] = await query(
        `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok`,
      );
      if (!row.ok) return 0;
      const [{ n }] = await query(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      );
      return n;
    };
    const before = await count();
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    console.log(`[migrate] Applied ${(await count()) - before} migration(s).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('[migrate] Failed:', err);
  process.exitCode = 1;
});
