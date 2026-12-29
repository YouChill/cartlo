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
import {
  MIGRATIONS_FOLDER,
  adoptExistingDatabase,
  assertNothingSkipped,
} from './migrations.mjs';

/** Any fixed number; keeps two builds from migrating at the same time. */
const LOCK_ID = 727846;

/** Give up rather than hang the build, e.g. on a server that never answers. */
const TIMEOUT_MS = 5 * 60 * 1000;

/** The address of the database itself, without Neon's connection pooler. */
function directUrl(databaseUrl) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    // The original error quotes the whole address, password included.
    throw new Error('DATABASE_URL is not a valid address');
  }
  // The lock below belongs to a session, which the pooler doesn't keep.
  url.hostname = url.hostname.replace('-pooler.', '.');
  return url.toString();
}

async function main() {
  if (process.argv.includes('--deploy')) {
    const environment = process.env.VERCEL_ENV;
    if (!environment) {
      throw new Error(
        'VERCEL_ENV is not set, so this may be production. Turn on ' +
          '"Automatically expose System Environment Variables" in Vercel.',
      );
    }
    if (environment !== 'production') {
      console.log(`[migrate] ${environment} build, skipping.`);
      return;
    }
  }

  neonConfig.webSocketConstructor = ws;
  const client = new Client(directUrl(process.env.DATABASE_URL));
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    // While waiting for a table, a migration already blocks others.
    await client.query(`SET lock_timeout = '10s'`);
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
    await assertNothingSkipped(query);
    const before = await count();
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    console.log(`[migrate] Applied ${(await count()) - before} migration(s).`);
  } finally {
    await client.end();
  }
}

setTimeout(() => {
  console.error('[migrate] Failed: timed out');
  process.exit(1);
}, TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[migrate] Failed:', err);
  process.exitCode = 1;
});
