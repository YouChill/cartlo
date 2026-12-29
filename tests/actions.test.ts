import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addProduct,
  classifyProduct,
  clearCheckedItems,
  toggleShoppingItem,
  updateQuantity,
} from '@/app/(app)/actions';
import { updateProductCategory } from '@/app/(app)/settings/actions';
import {
  addTemplateItem,
  applyTemplate,
  createTemplate,
  getTemplates,
  importTemplate,
  updateTemplateItem,
} from '@/app/(app)/templates/actions';
import { shoppingItems } from '@/lib/db/schema';
import { notifyListUpdate } from '@/lib/pusher/server';
import {
  clearData,
  createCategory,
  createFamily,
  createProduct,
  createSchema,
  createUser,
  db,
  listItems,
} from './helpers/db';
import { signInAs } from './helpers/session';

let familyId: string;
let userId: string;
let strangerId: string;
let strangerFamilyId: string;
let dairy: string;
let bakery: string;

beforeAll(createSchema);

beforeEach(async () => {
  await clearData();
  familyId = await createFamily();
  userId = await createUser(familyId);
  strangerFamilyId = await createFamily();
  strangerId = await createUser(strangerFamilyId);
  dairy = await createCategory('Nabiał');
  bakery = await createCategory('Pieczywo');
  signInAs(userId);
});

const putOnList = async (productName: string, categoryId?: string) => {
  const [item] = await db
    .insert(shoppingItems)
    .values({ familyId, productName, categoryId, addedBy: userId })
    .returning();
  return item.id;
};

describe('shopping list actions', () => {
  it('require a signed-in user with a family', async () => {
    signInAs(null);
    expect((await addProduct('Mleko')).success).toBe(false);
    signInAs(await createUser(null));
    expect((await addProduct('Mleko')).success).toBe(false);
  });

  it("report items that are gone or belong to someone else's list", async () => {
    const id = await putOnList('Mleko');
    signInAs(strangerId);
    expect((await toggleShoppingItem(id, true)).success).toBe(false);
    expect((await updateQuantity(id, 3)).success).toBe(false);
    expect((await classifyProduct(id, '', dairy)).success).toBe(false);
    expect(await listItems(familyId)).toMatchObject([
      { isChecked: false, quantity: '1.00', categoryId: null },
    ]);
  });

  it('add a product with its quantity, unit and client id', async () => {
    const id = crypto.randomUUID();
    await addProduct('Mąka', 1.5, 'kg', id);
    expect(await listItems(familyId)).toMatchObject([
      { id, quantity: '1.50', unit: 'kg', addedBy: userId },
    ]);
  });

  it('reject invalid input (#78)', async () => {
    const long = 'x'.repeat(101);
    const invalid: [unknown, unknown, unknown][] = [
      ['', 1, 'szt'],
      [long, 1, 'szt'],
      [{}, 1, 'szt'],
      ['Mleko', -5, 'szt'],
      ['Mleko', 0.001, 'szt'],
      ['Mleko', 1e12, 'szt'],
      ['Mleko', NaN, 'szt'],
      ['Mleko', '2', 'szt'],
      ['Mleko', 1, 'worek'],
    ];
    for (const args of invalid) {
      const result = await addProduct(...(args as [string, number, string]));
      expect(result.success, JSON.stringify(args)).toBe(false);
    }
    expect(await listItems(familyId)).toEqual([]);

    const id = await putOnList('Mleko');
    expect((await updateQuantity(id, 0)).success).toBe(false);
    expect((await updateQuantity(id, 10_000)).success).toBe(false);
    expect((await updateQuantity(id, 9999.99)).success).toBe(true);
  });

  it('clear only the checked items of the own family', async () => {
    const id = await putOnList('Mleko');
    await putOnList('Chleb');
    await toggleShoppingItem(id, true);

    signInAs(strangerId);
    await clearCheckedItems();
    expect(await listItems(familyId)).toHaveLength(2);

    signInAs(userId);
    await clearCheckedItems();
    expect(await listItems(familyId)).toMatchObject([{ productName: 'Chleb' }]);
  });

  it('remember a category for the next time (#74)', async () => {
    await createProduct({
      name: 'Hummus',
      categoryId: dairy,
      familyId,
      usageCount: 10,
    });
    const id = await putOnList('hummus');
    expect(await classifyProduct(id, '', bakery)).toEqual({ success: true });

    await toggleShoppingItem(id, true);
    await clearCheckedItems();
    await addProduct('hummus');
    expect((await listItems(familyId))[0].categoryId).toBe(bakery);
  });

  it("reject another family's private category", async () => {
    const id = await putOnList('Mleko');
    const foreign = await createCategory('Obca', strangerFamilyId);
    expect((await classifyProduct(id, '', foreign)).success).toBe(false);
  });
});

describe('updateProductCategory', () => {
  it('treats % in a name literally and notifies the family (#75)', async () => {
    const productId = await createProduct({
      name: 'Mleko 2%',
      categoryId: dairy,
    });
    await putOnList('mleko 2%', dairy);
    await putOnList('Mleko 2,5L czekoladowe', dairy);

    expect(await updateProductCategory(productId, bakery)).toEqual({
      success: true,
    });
    const categories = Object.fromEntries(
      (await listItems(familyId)).map((i) => [i.productName, i.categoryId]),
    );
    expect(categories).toEqual({
      'mleko 2%': bakery,
      'Mleko 2,5L czekoladowe': dairy,
    });
    expect(notifyListUpdate).toHaveBeenCalledWith(familyId);
  });
});

describe('templates', () => {
  it("use the family's own category (#76)", async () => {
    await createProduct({ name: 'Mleko', categoryId: dairy, usageCount: 99 });
    await createProduct({ name: 'Mleko', categoryId: bakery, familyId });
    const { id } = await createTemplate('Tydzień');
    await addTemplateItem(id!, 'mleko');
    expect((await getTemplates())[0].items[0].category_id).toBe(bakery);
  });

  it('skip products that are already on the list', async () => {
    const { id } = await createTemplate('Tydzień');
    await addTemplateItem(id!, 'Mleko');
    await addTemplateItem(id!, 'Chleb');
    await putOnList('MLEKO');
    expect(await applyTemplate(id!)).toMatchObject({ added: 1, skipped: 1 });
  });

  it('carry quantity and unit over to the list', async () => {
    const { id } = await createTemplate('Tydzień');
    const item = await addTemplateItem(id!, 'Mąka');
    await updateTemplateItem(item.id!, { quantity: 2.5, unit: 'kg' });
    await applyTemplate(id!);
    expect(await listItems(familyId)).toMatchObject([
      { productName: 'Mąka', quantity: '2.50', unit: 'kg' },
    ]);
  });

  it('add a repeated product only once (#77)', async () => {
    const { id } = await createTemplate('Tydzień');
    await addTemplateItem(id!, 'Mleko');
    await addTemplateItem(id!, 'mleko');
    expect(await applyTemplate(id!)).toMatchObject({ added: 1, skipped: 1 });
    expect(await listItems(familyId)).toHaveLength(1);
  });

  it('reject invalid input (#78)', async () => {
    expect((await createTemplate('x'.repeat(101))).success).toBe(false);
    const { id } = await createTemplate('Tydzień');
    expect((await addTemplateItem(id!, ' ')).success).toBe(false);
    const item = await addTemplateItem(id!, 'Mleko');
    for (const change of [
      { quantity: -1 },
      { unit: 'worek' },
      { productName: 'x'.repeat(101) },
    ]) {
      const result = await updateTemplateItem(item.id!, change);
      expect(result.success, JSON.stringify(change)).toBe(false);
    }
  });

  it('are imported completely or not at all', async () => {
    const good = { product_name: 'Mleko', category: 'nabial', unit: 'l' };
    const bad = { product_name: 'Ser', quantity: -1 };
    const result = await importTemplate({ name: 'Zły', items: [good, bad] });
    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('Pozycja 2'),
    });
    expect(await getTemplates()).toEqual([]);

    const text = { product_name: 'Ser', quantity: '2.5' as unknown as number };
    await importTemplate({ name: 'Dobry', items: [good, text] });
    expect(await getTemplates()).toMatchObject([
      {
        items: [
          { category_id: dairy, quantity: 1, unit: 'l' },
          { product_name: 'Ser', quantity: 2.5 },
        ],
      },
    ]);
  });

  it('are out of reach for other families', async () => {
    const { id } = await createTemplate('Tydzień');
    await addTemplateItem(id!, 'Mleko');
    signInAs(strangerId);
    expect(await getTemplates()).toEqual([]);
    expect((await addTemplateItem(id!, 'Chleb')).success).toBe(false);
    expect((await applyTemplate(id!)).success).toBe(false);
  });
});
