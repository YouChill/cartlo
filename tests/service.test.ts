import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { products, shoppingItems } from '@/lib/db/schema';
import { findSimilarProducts, isEmbeddingConfigured } from '@/lib/embeddings';
import { notifyListUpdate, sendListUpdate } from '@/lib/pusher/server';
import {
  saveLearnedProduct,
  setFamilyProductCategory,
} from '@/lib/shopping/family-products';
import {
  addShoppingItem,
  bulkAddShoppingItems,
  deleteShoppingItem,
  getShoppingList,
  updateShoppingItem,
  type UpdateItemPatch,
} from '@/lib/shopping/service';
import { flushAfter } from './helpers/after';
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

let familyId: string;
let otherFamilyId: string;
let profileId: string;
let dairy: string;
let bakery: string;

beforeAll(createSchema);

beforeEach(async () => {
  await clearData();
  familyId = await createFamily();
  otherFamilyId = await createFamily();
  profileId = await createUser(familyId);
  dairy = await createCategory('Nabiał');
  bakery = await createCategory('Pieczywo');
});

const add = async (productName: string) => {
  const result = await addShoppingItem({ familyId, profileId, productName });
  if (!result.ok) throw new Error(result.error);
  return result.item;
};

describe('addShoppingItem', () => {
  it('takes the category from the catalog, ignoring letter case', async () => {
    await createProduct({ name: 'Mleko', categoryId: dairy });
    expect((await add('mleko')).categoryId).toBe(dairy);
    expect(notifyListUpdate).toHaveBeenCalledWith(familyId);
  });

  it("prefers the family's own category over the global one", async () => {
    await createProduct({ name: 'Mleko', categoryId: dairy, usageCount: 99 });
    await createProduct({ name: 'Mleko', categoryId: bakery, familyId });
    expect((await add('Mleko')).categoryId).toBe(bakery);
  });

  it("does not use another family's products", async () => {
    await createProduct({
      name: 'Hummus',
      categoryId: dairy,
      familyId: otherFamilyId,
    });
    expect((await add('Hummus')).categoryId).toBeNull();
  });

  it('rejects a product that is already on the active list', async () => {
    const item = await add('Chleb');
    const again = await addShoppingItem({
      familyId,
      profileId,
      productName: ' CHLEB ',
    });
    expect(again).toEqual({ ok: false, error: 'duplicate', itemId: item.id });
  });

  it('ignores what other families have on their lists', async () => {
    const strangerId = await createUser(otherFamilyId);
    await addShoppingItem({
      familyId: otherFamilyId,
      profileId: strangerId,
      productName: 'Mleko',
    });
    expect((await add('Mleko')).familyId).toBe(familyId);
  });

  it('allows adding a product again once it is checked', async () => {
    const { id } = await add('Chleb');
    await updateShoppingItem({
      familyId,
      itemId: id,
      patch: { isChecked: true },
      actorProfileId: profileId,
    });
    expect((await add('Chleb')).id).not.toBe(id);
  });

  it('stores the given id, quantity and unit', async () => {
    const id = crypto.randomUUID();
    const result = await addShoppingItem({
      familyId,
      profileId,
      productName: 'Mąka',
      quantity: 1.5,
      unit: 'kg',
      id,
    });
    expect(result).toMatchObject({
      ok: true,
      item: { id, quantity: '1.50', unit: 'kg' },
    });
  });

  it('counts each use of a known product', async () => {
    const id = await createProduct({ name: 'Mleko', usageCount: 4 });
    await add('Mleko');
    const [product] = await db
      .select()
      .from(products)
      .where(eq(products.id, id));
    expect(product.usageCount).toBe(5);
  });

  it('keeps a category picked while the guess was being made', async () => {
    vi.mocked(isEmbeddingConfigured).mockReturnValueOnce(true);
    vi.mocked(findSimilarProducts).mockImplementationOnce(async () => {
      await db.update(shoppingItems).set({ categoryId: bakery });
      return [{ id: 'x', name: 'Ser', categoryId: dairy, similarity: 0.9 }];
    });
    await addShoppingItem({
      familyId,
      profileId,
      productName: 'Serek',
      deferLearning: true,
    });
    await flushAfter();
    expect((await listItems(familyId))[0].categoryId).toBe(bakery);
  });

  it('fills in the category of an unknown product after responding', async () => {
    vi.mocked(isEmbeddingConfigured).mockReturnValueOnce(true);
    vi.mocked(findSimilarProducts).mockResolvedValueOnce([
      { id: 'x', name: 'Ser', categoryId: dairy, similarity: 0.9 },
    ]);
    const result = await addShoppingItem({
      familyId,
      profileId,
      productName: 'Serek',
      deferLearning: true,
    });
    expect(result.ok && result.item.categoryId).toBeNull();

    await flushAfter();
    expect((await listItems(familyId))[0].categoryId).toBe(dairy);
    expect(sendListUpdate).toHaveBeenCalledWith(familyId);
  });
});

describe('changing items', () => {
  it('records who checked an item and clears it again', async () => {
    const { id } = await add('Chleb');
    const change = (isChecked: boolean) =>
      updateShoppingItem({
        familyId,
        itemId: id,
        patch: { isChecked },
        actorProfileId: profileId,
      });
    expect(await change(true)).toMatchObject({
      ok: true,
      item: {
        isChecked: true,
        checkedBy: profileId,
        checkedAt: expect.any(Date),
      },
    });
    expect(await change(false)).toMatchObject({
      ok: true,
      item: { isChecked: false, checkedBy: null, checkedAt: null },
    });
  });

  it("cannot touch another family's items", async () => {
    const { id } = await add('Chleb');
    expect(
      await updateShoppingItem({
        familyId: otherFamilyId,
        itemId: id,
        patch: { quantity: 5 },
        actorProfileId: profileId,
      }),
    ).toEqual({ ok: false, error: 'not_found' });
    expect(
      await deleteShoppingItem({ familyId: otherFamilyId, itemId: id }),
    ).toBe(false);
    expect(await listItems(familyId)).toMatchObject([{ quantity: '1.00' }]);
  });
});

describe('one active item per product (#77)', () => {
  const update = (itemId: string, patch: UpdateItemPatch) =>
    updateShoppingItem({ familyId, itemId, patch, actorProfileId: profileId });

  const checkedThenAddedAgain = async () => {
    const old = await add('Mleko');
    await update(old.id, { isChecked: true });
    const again = await addShoppingItem({
      familyId,
      profileId,
      productName: 'mleko',
      quantity: 2,
    });
    if (!again.ok) throw new Error(again.error);
    return { old, current: again.item };
  };

  it('unchecking merges into the newer item, keeping its quantity', async () => {
    const { old, current } = await checkedThenAddedAgain();
    expect(await update(old.id, { isChecked: false })).toMatchObject({
      ok: true,
      item: { id: current.id, quantity: '2.00' },
    });
    expect(await listItems(familyId)).toMatchObject([
      { id: current.id, isChecked: false, quantity: '2.00' },
    ]);
  });

  it('applies other values sent along with the uncheck', async () => {
    const { old, current } = await checkedThenAddedAgain();
    await update(old.id, { isChecked: false, quantity: 7 });
    expect(await listItems(familyId)).toMatchObject([
      { id: current.id, quantity: '7.00' },
    ]);
  });

  it('never deletes an item that became active during the merge', async () => {
    const { old, current } = await checkedThenAddedAgain();
    // Right after the merge touches the newer item, someone else checks that
    // one and unchecks the old one.
    vi.mocked(notifyListUpdate).mockImplementationOnce(() => {
      const queue = (sqlText: string) => void pg.query(sqlText);
      queue(
        `UPDATE shopping_items SET is_checked = true WHERE id = '${current.id}'`,
      );
      queue(
        `UPDATE shopping_items SET is_checked = false WHERE id = '${old.id}'`,
      );
    });
    expect(await update(old.id, { isChecked: false })).toMatchObject({
      ok: true,
      item: { id: old.id },
    });
    const active = (await listItems(familyId)).filter((i) => !i.isChecked);
    expect(active).toMatchObject([{ id: old.id }]);
  });

  it('checking the same product twice keeps both', async () => {
    const { current } = await checkedThenAddedAgain();
    await update(current.id, { isChecked: true });
    expect(await listItems(familyId)).toHaveLength(2);
  });

  it('refuses renaming to a product on the list', async () => {
    const milk = await add('Mleko');
    const bread = await add('Chleb');
    expect(await update(bread.id, { productName: 'MLEKO' })).toEqual({
      ok: false,
      error: 'duplicate',
      itemId: milk.id,
    });
    expect(await update(milk.id, { productName: 'mleko' })).toMatchObject({
      ok: true,
      item: { productName: 'mleko' },
    });
  });

  it("is not confused by another family's list", async () => {
    const { id } = await add('Mleko');
    await update(id, { isChecked: true });
    const strangerId = await createUser(otherFamilyId);
    await addShoppingItem({
      familyId: otherFamilyId,
      profileId: strangerId,
      productName: 'Mleko',
    });
    expect(await update(id, { isChecked: false })).toMatchObject({
      ok: true,
      item: { id },
    });
  });

  it('is enforced by the database', async () => {
    const results = await Promise.all(
      ['Ser', 'SER', 'ser'].map((productName) =>
        addShoppingItem({ familyId, profileId, productName }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    await expect(
      db.insert(shoppingItems).values({
        familyId,
        productName: 'Ser',
        addedBy: profileId,
      }),
    ).rejects.toThrow();
  });
});

describe('getShoppingList', () => {
  it("shows global and own categories, not other families'", async () => {
    await createCategory('Własna', familyId);
    await createCategory('Obca', otherFamilyId);
    const { categories } = await getShoppingList(familyId);
    expect(categories.map((c) => c.name)).toEqual([
      'Nabiał',
      'Pieczywo',
      'Własna',
    ]);
  });
});

describe('bulkAddShoppingItems', () => {
  it('skips duplicates on the list and within the batch', async () => {
    await add('Chleb');
    const { added, skipped } = await bulkAddShoppingItems({
      familyId,
      profileId,
      items: ['chleb', 'Masło', 'masło'].map((productName) => ({
        productName,
      })),
    });
    expect(added.map((i) => i.productName)).toEqual(['Masło']);
    expect(skipped).toEqual(['chleb', 'masło']);
  });

  it('matches category names without Polish characters', async () => {
    const { added } = await bulkAddShoppingItems({
      familyId,
      profileId,
      items: [{ productName: 'Kefir', categoryName: 'nabial' }],
    });
    expect(added[0].categoryId).toBe(dairy);
  });

  it("prefers the family's own category over the global one", async () => {
    await createProduct({ name: 'Mleko', categoryId: dairy, usageCount: 99 });
    await createProduct({ name: 'Mleko', categoryId: bakery, familyId });
    const { added } = await bulkAddShoppingItems({
      familyId,
      profileId,
      items: [{ productName: 'Mleko' }],
    });
    expect(added[0].categoryId).toBe(bakery);
  });
});

describe('family products', () => {
  const familyRows = () =>
    db.select().from(products).where(eq(products.familyId, familyId));

  it('sets a category on the existing row whatever its letter case', async () => {
    await createProduct({
      name: 'Hummus',
      categoryId: dairy,
      familyId,
      usageCount: 10,
    });
    await setFamilyProductCategory({
      familyId,
      name: 'hummus',
      categoryId: bakery,
    });
    expect(await familyRows()).toMatchObject([
      { name: 'Hummus', categoryId: bakery },
    ]);
  });

  it('never changes the global product', async () => {
    const id = await createProduct({ name: 'Mleko', categoryId: dairy });
    await setFamilyProductCategory({
      familyId,
      name: 'Mleko',
      categoryId: bakery,
    });
    const [global] = await db
      .select()
      .from(products)
      .where(eq(products.id, id));
    expect(global.categoryId).toBe(dairy);
    expect(await familyRows()).toHaveLength(1);
  });

  it('keeps a category picked by hand over a later guess', async () => {
    await setFamilyProductCategory({
      familyId,
      name: 'Tofu',
      categoryId: bakery,
    });
    await saveLearnedProduct({ familyId, name: 'TOFU', categoryId: dairy });
    expect(await familyRows()).toMatchObject([
      { name: 'Tofu', categoryId: bakery, usageCount: 2 },
    ]);
  });
});
