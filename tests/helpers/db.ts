import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { vector } from '@electric-sql/pglite-pgvector';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '@/lib/db/schema';

export const pg = new PGlite({ extensions: { vector, pg_trgm } });
export const db = drizzle(pg, { schema });

/** Create the tables from lib/db/schema.ts. Call once per test file. */
export async function createSchema(): Promise<void> {
  await pg.exec('CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;');
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(schema),
  );
  for (const statement of statements) await pg.exec(statement);
}

export async function clearData(): Promise<void> {
  await db.execute(
    sql`TRUNCATE users, families, categories, products, rate_limits CASCADE`,
  );
}

let counter = 0;

export async function createFamily(name = 'Rodzina'): Promise<string> {
  const [row] = await db
    .insert(schema.families)
    .values({ name, inviteCode: `code-${++counter}` })
    .returning({ id: schema.families.id });
  return row.id;
}

export async function createUser(
  familyId: string | null,
  user: { email?: string; passwordHash?: string } = {},
): Promise<string> {
  const [row] = await db
    .insert(schema.users)
    .values({
      email: user.email ?? `user-${++counter}@example.com`,
      passwordHash: user.passwordHash ?? 'x',
    })
    .returning({ id: schema.users.id });
  await db
    .insert(schema.profiles)
    .values({ id: row.id, familyId, displayName: 'Ala' });
  return row.id;
}

export async function createCategory(
  name: string,
  familyId: string | null = null,
): Promise<string> {
  const [row] = await db
    .insert(schema.categories)
    .values({ name, icon: 'Package', sortOrder: ++counter, familyId })
    .returning({ id: schema.categories.id });
  return row.id;
}

export async function createProduct(
  values: typeof schema.products.$inferInsert,
): Promise<string> {
  const [row] = await db
    .insert(schema.products)
    .values(values)
    .returning({ id: schema.products.id });
  return row.id;
}

export async function listItems(familyId: string) {
  const items = await db.select().from(schema.shoppingItems);
  return items.filter((item) => item.familyId === familyId);
}
