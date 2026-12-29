import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { vector } from '@electric-sql/pglite-pgvector';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/lib/db/schema';
import {
  MIGRATIONS_FOLDER,
  adoptExistingDatabase,
  assertNothingSkipped,
} from '../scripts/migrations.mjs';

let pg: PGlite;

beforeEach(() => {
  pg = new PGlite({ extensions: { vector, pg_trgm } });
});
afterEach(() => pg.close());

const query = async (text: string, params?: unknown[]) =>
  (await pg.query<Record<string, unknown>>(text, params)).rows;

/** What scripts/migrate.mjs does, on this test's database. */
async function runMigrations() {
  const adopted = await adoptExistingDatabase(query);
  await assertNothingSkipped(query);
  await migrate(drizzle(pg), { migrationsFolder: MIGRATIONS_FOLDER });
  return adopted;
}

const readJson = (path: string) =>
  JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', path), 'utf8'));

/** Columns, constraints and indexes, to compare two databases. */
const catalog = () =>
  query(`
    SELECT table_name || '.' || column_name || ' ' || udt_name || ' '
      || is_nullable || ' ' || coalesce(column_default, '') AS item
    FROM information_schema.columns WHERE table_schema = 'public'
    UNION ALL
    SELECT conrelid::regclass || ' ' || conname || ' '
      || pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
    UNION ALL
    SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
    ORDER BY 1
  `);

/** A database as production was before migrations were recorded. */
async function createLegacyDatabase() {
  const [baseline] = readJson('_journal.json').entries;
  await pg.exec(
    readFileSync(join(MIGRATIONS_FOLDER, `${baseline.tag}.sql`), 'utf8'),
  );
  await pg.exec(`
    DROP INDEX products_global_name_uq;
    -- Missing after db:push, which did not know them
    DROP INDEX idx_products_embedding;
    DROP INDEX idx_template_items_template_id;
    DROP INDEX idx_templates_family_id;
    ALTER TABLE api_keys RENAME CONSTRAINT
      api_keys_agent_profile_id_profiles_id_fk TO api_keys_agent_profile_id_fkey;
    ALTER TABLE api_keys RENAME CONSTRAINT
      api_keys_family_id_families_id_fk TO api_keys_family_id_fkey;
    ALTER TABLE api_keys RENAME CONSTRAINT
      api_keys_key_hash_unique TO api_keys_key_hash_key;
    ALTER TABLE password_reset_tokens RENAME CONSTRAINT
      password_reset_tokens_token_hash_unique
      TO password_reset_tokens_token_hash_key;
    ALTER TABLE password_reset_tokens RENAME CONSTRAINT
      password_reset_tokens_user_id_users_id_fk
      TO password_reset_tokens_user_id_fkey;
    ALTER TABLE template_items RENAME CONSTRAINT
      template_items_category_id_categories_id_fk
      TO template_items_category_id_fkey;
    ALTER TABLE template_items RENAME CONSTRAINT
      template_items_template_id_templates_id_fk
      TO template_items_template_id_fkey;
    ALTER TABLE templates RENAME CONSTRAINT
      templates_created_by_profiles_id_fk TO templates_created_by_fkey;
    ALTER TABLE templates RENAME CONSTRAINT
      templates_family_id_families_id_fk TO templates_family_id_fkey;
  `);
}

it('no migration is missing for lib/db/schema.ts', async () => {
  const { entries } = readJson('_journal.json');
  const prefix = entries.at(-1).tag.split('_')[0];
  const pending = await generateMigration(
    readJson(`${prefix}_snapshot.json`),
    generateDrizzleJson(schema),
  );
  expect(pending, 'run: npm run db:generate').toEqual([]);
});

it('migrations are in order', () => {
  const times = readJson('_journal.json').entries.map(
    (entry: { when: number }) => entry.when,
  );
  expect(times).toEqual([...new Set(times)].sort());
});

describe('a new database', () => {
  it('matches lib/db/schema.ts exactly', async () => {
    await runMigrations();
    const migrated = await catalog();
    await pg.close();

    pg = new PGlite({ extensions: { vector, pg_trgm } });
    await pg.exec('CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;');
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson(schema),
    );
    for (const statement of statements) await pg.exec(statement);
    expect(migrated).toEqual(await catalog());
  });

  it('can be set up, seeded and migrated again', async () => {
    expect(await runMigrations()).toBe(false);
    const seed = readFileSync(join(process.cwd(), 'drizzle/seed.sql'), 'utf8');
    await pg.exec(seed);
    const count = () => query('SELECT count(*)::int AS n FROM products');
    const [{ n }] = await count();
    expect(n).toBeGreaterThan(100);

    expect(await runMigrations()).toBe(false);
    await pg.exec(seed);
    expect(await count()).toEqual([{ n }]);
  });
});

describe('a database from before recorded migrations', () => {
  it('ends up identical to a new one', async () => {
    await runMigrations();
    const expected = await catalog();
    await pg.close();

    pg = new PGlite({ extensions: { vector, pg_trgm } });
    await createLegacyDatabase();
    expect(await catalog()).not.toEqual(expected);
    expect(await runMigrations()).toBe(true);
    expect(await catalog()).toEqual(expected);
    expect(
      await query(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      ),
    ).toEqual([{ n: readJson('_journal.json').entries.length }]);

    expect(await runMigrations()).toBe(false);
  });

  it('keeps its data, merging only repeated global products', async () => {
    await createLegacyDatabase();
    await pg.exec(`
      INSERT INTO families (id, name, invite_code)
        VALUES ('f0000000-0000-0000-0000-000000000000', 'Rodzina', 'kod');
      INSERT INTO categories (id, name, icon, sort_order) VALUES
        ('c0000000-0000-0000-0000-000000000001', 'A', 'x', 1),
        ('c0000000-0000-0000-0000-000000000002', 'B', 'x', 2);
      INSERT INTO products (name, category_id, family_id, usage_count) VALUES
        ('Cukier', 'c0000000-0000-0000-0000-000000000001', NULL, 3),
        ('cukier', 'c0000000-0000-0000-0000-000000000002', NULL, 1),
        ('Kawa', NULL, NULL, 9),
        ('Kawa', 'c0000000-0000-0000-0000-000000000002', NULL, 0),
        ('Cukier', 'c0000000-0000-0000-0000-000000000002',
          'f0000000-0000-0000-0000-000000000000', 5);
    `);
    // Only the copy that goes away has an embedding.
    await query(`UPDATE products SET embedding = $1 WHERE name = 'cukier'`, [
      JSON.stringify(Array(1536).fill(0.5)),
    ]);
    await runMigrations();
    expect(
      await query(`SELECT name FROM products WHERE embedding IS NOT NULL`),
    ).toEqual([{ name: 'Cukier' }]);
    expect(
      await query(`
        SELECT p.name, c.name AS category, p.family_id IS NULL AS global,
          usage_count
        FROM products p LEFT JOIN categories c ON c.id = category_id
        ORDER BY p.name, global
      `),
    ).toEqual([
      { name: 'Cukier', category: 'B', global: false, usage_count: 5 },
      { name: 'Cukier', category: 'A', global: true, usage_count: 4 },
      { name: 'Kawa', category: 'B', global: true, usage_count: 9 },
    ]);
  });

  it('is refused when it is not up to date', async () => {
    await createLegacyDatabase();
    await pg.exec('DROP INDEX shopping_items_active_name_uq');
    await expect(runMigrations()).rejects.toThrow('not up to date');
    expect(
      await query(`SELECT to_regclass('drizzle.__drizzle_migrations') AS t`),
    ).toEqual([{ t: null }]);
  });
});

it('a migration that Drizzle would skip stops the run', async () => {
  await runMigrations();
  // As if a newer migration had been applied before this one was merged
  await pg.exec(`
    DELETE FROM drizzle.__drizzle_migrations
      WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
    INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
      VALUES ('newer', 99999999999999);
  `);
  await expect(runMigrations()).rejects.toThrow('merged out of order');
});
