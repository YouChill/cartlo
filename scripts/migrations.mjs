import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';

export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../drizzle/migrations', import.meta.url),
);

/**
 * Prepare a database that existed before migrations were recorded: it already
 * has everything in the baseline, so note that down instead of running it.
 * Does nothing for a new database or one with a recorded history.
 *
 * `query` takes SQL and parameters and resolves to an array of rows.
 */
export async function adoptExistingDatabase(query) {
  const [state] = await query(`
    SELECT
      to_regclass('public.users') IS NOT NULL AS has_app,
      to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS has_history,
      -- the last things added by hand-run SQL files
      to_regclass('public.rate_limits') IS NOT NULL
        AND to_regclass('public.products_family_name_uq') IS NOT NULL
        AND to_regclass('public.shopping_items_active_name_uq') IS NOT NULL
        AS is_current
  `);
  if (!state.has_app) return false;
  if (state.has_history) {
    // Drizzle creates the table before running anything, so it can be empty
    // after a failed first attempt.
    const [row] = await query(
      'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
    );
    if (row.n > 0) return false;
  }
  if (!state.is_current) {
    throw new Error(
      'This database predates recorded migrations and is not up to date. ' +
        'First run the missing drizzle/migration_*.sql files from commit ' +
        '7c7fdd0, then try again.',
    );
  }

  const [baseline] = readMigrationFiles({
    migrationsFolder: MIGRATIONS_FOLDER,
  });
  // Same definition as in Drizzle's migrator.
  await query('CREATE SCHEMA IF NOT EXISTS drizzle');
  await query(`
    CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);
  await query(
    'INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)',
    [baseline.hash, baseline.folderMillis],
  );
  return true;
}

/**
 * Drizzle runs only migrations newer than the last recorded one. A file that
 * was merged late but generated earlier would be skipped without a word, so
 * refuse instead. Also catches files edited after they were applied.
 */
export async function assertNothingSkipped(
  query,
  migrationsFolder = MIGRATIONS_FOLDER,
) {
  const [state] = await query(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok`,
  );
  if (!state.ok) return;

  const applied = await query(
    'SELECT hash, created_at FROM drizzle.__drizzle_migrations',
  );
  const hashes = new Set(applied.map((row) => row.hash));
  const last = Math.max(0, ...applied.map((row) => Number(row.created_at)));
  const skipped = readMigrationFiles({ migrationsFolder }).filter(
    (m) => m.folderMillis <= last && !hashes.has(m.hash),
  );
  if (skipped.length > 0) {
    const dates = skipped.map((m) => new Date(m.folderMillis).toISOString());
    throw new Error(
      `Migrations generated at ${dates.join(', ')} are older than the last ` +
        'applied one but not recorded: either edited since, or merged out of ' +
        'order. Restore the file, or delete and generate it again.',
    );
  }
}
