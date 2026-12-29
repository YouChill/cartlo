import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, isNotNull } from 'drizzle-orm';
import { products, shoppingItems } from '@/lib/db/schema';
import {
  clearData,
  createCategory,
  createFamily,
  createProduct,
  createSchema,
  createUser,
  db,
  listItems,
  pg,
} from './helpers/db';

const DIR = join(process.cwd(), 'drizzle');
const run = (file: string) => pg.exec(readFileSync(join(DIR, file), 'utf8'));

beforeAll(createSchema);
beforeEach(clearData);

describe('SQL files in drizzle/', () => {
  const migrations = readdirSync(DIR).filter((f) =>
    /^migration_.*\.sql$/.test(f),
  );

  // The README promises they can be run again safely.
  it.each(migrations)('%s runs twice on the current schema', async (file) => {
    await run(file);
    await run(file);
  });

  it('seed.sql can be run again without adding products', async () => {
    await run('seed.sql');
    const count = await db.$count(products);
    expect(count).toBeGreaterThan(100);
    await run('seed.sql');
    expect(await db.$count(products)).toBe(count);
  });
});

describe('migration_products_family_name_uq.sql', () => {
  it('merges names that differ only in case, keeping a category', async () => {
    const familyId = await createFamily();
    const otherId = await createFamily();
    const [a, b] = [await createCategory('A'), await createCategory('B')];
    await pg.exec('DROP INDEX products_family_name_uq');

    await createProduct({ name: 'Hummus', familyId, usageCount: 5 });
    await createProduct({
      name: 'hummus',
      familyId,
      categoryId: a,
      usageCount: 1,
    });
    await createProduct({
      name: 'Ser',
      familyId,
      categoryId: a,
      usageCount: 1,
    });
    await createProduct({
      name: 'SER',
      familyId,
      categoryId: b,
      usageCount: 9,
    });
    await createProduct({ name: 'ser', familyId: otherId, usageCount: 1 });

    await run('migration_products_family_name_uq.sql');

    const rows = await db
      .select()
      .from(products)
      .where(isNotNull(products.familyId))
      .orderBy(asc(products.usageCount));
    expect(rows).toMatchObject([
      { name: 'ser', familyId: otherId, usageCount: 1 },
      { name: 'hummus', categoryId: a, usageCount: 6 },
      { name: 'SER', categoryId: b, usageCount: 10 },
    ]);
  });
});

describe('migration_shopping_items_active_uq.sql', () => {
  it('merges active duplicates into the newest, sparing checked', async () => {
    const familyId = await createFamily();
    const addedBy = await createUser(familyId);
    await pg.exec('DROP INDEX shopping_items_active_name_uq');
    const item = (productName: string, day: number, isChecked = false) => ({
      familyId,
      addedBy,
      productName,
      isChecked,
      createdAt: new Date(Date.UTC(2026, 0, day)),
    });
    await db
      .insert(shoppingItems)
      .values([
        item('Mleko', 1),
        item('MLEKO', 3),
        item('mleko', 2),
        item('Mleko', 4, true),
        item('Mleko', 5, true),
      ]);

    await run('migration_shopping_items_active_uq.sql');

    const left = await listItems(familyId);
    expect(left.filter((i) => i.isChecked)).toHaveLength(2);
    expect(left.filter((i) => !i.isChecked)).toMatchObject([
      { productName: 'MLEKO' },
    ]);
  });
});
