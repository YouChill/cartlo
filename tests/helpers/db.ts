import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { vector } from '@electric-sql/pglite-pgvector';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '@/lib/db/schema';

export const pg = new PGlite({ extensions: { vector, pg_trgm } });
const pgliteDb = drizzle(pg, { schema });

/** Like the Neon driver, whose `batch` runs everything in one transaction. */
const batch = (queries: { getSQL: () => SQL }[]) =>
  pg.transaction(async (tx) => {
    const txDb = drizzle(tx as unknown as PGlite, { schema });
    const results = [];
    for (const query of queries) {
      results.push(await txDb.execute(query.getSQL()));
    }
    return results;
  });

export const db = Object.assign(pgliteDb, { batch });

/** Create the tables with the real migrations. Call once per test file. */
export async function createSchema(): Promise<void> {
  await migrate(db, { migrationsFolder: 'drizzle/migrations' });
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
