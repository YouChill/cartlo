// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { toggleShoppingItem, updateQuantity } from '@/app/(app)/actions';
import { ProductCatalogProvider } from '@/components/shopping/product-catalog-provider';
import { ShoppingList } from '@/components/shopping/shopping-list';

vi.mock('@/app/(app)/actions', () => ({
  addProduct: vi.fn(),
  classifyProduct: vi.fn(),
  clearCheckedItems: vi.fn(),
  toggleShoppingItem: vi.fn(),
  updateQuantity: vi.fn(),
}));

afterEach(cleanup);

type Items = React.ComponentProps<typeof ShoppingList>['items'];

function renderList(extra: Items = []) {
  render(
    <ProductCatalogProvider paused>
      <ShoppingList
        items={[
          {
            id: 'item',
            product_name: 'Mleko',
            category_id: 'c',
            quantity: '1.00',
            unit: 'szt',
            is_checked: false,
            added_by: 'u',
            checked_by: null,
            checked_at: null,
            created_at: new Date().toISOString(),
          },
          ...extra,
        ]}
        categories={[{ id: 'c', name: 'Nabiał', icon: 'Milk', sort_order: 1 }]}
        memberNames={{ u: 'Ala' }}
        familyId="f"
        currentUserId="u"
      />
    </ProductCatalogProvider>,
  );
}

// The first "+" belongs to the form for adding products.
const plus = () => screen.getAllByLabelText('Zwiększ ilość')[1];
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

it('survives a quantity change without a connection (#73)', async () => {
  vi.mocked(updateQuantity).mockImplementation(offline);
  renderList();
  fireEvent.click(plus());

  expect((await screen.findByRole('alert')).textContent).toContain(
    'Brak połączenia',
  );
  expect(screen.getByText('Mleko')).toBeTruthy();
  expect(await screen.findByText('1 szt')).toBeTruthy();
});

it('shows why the server refused a quantity change', async () => {
  vi.mocked(updateQuantity).mockResolvedValue({
    success: false,
    error: 'Tej pozycji nie ma już na liście',
  });
  renderList();
  fireEvent.click(plus());
  expect((await screen.findByRole('alert')).textContent).toContain(
    'nie ma już na liście',
  );
});

it('rolls back checking an item without a connection', async () => {
  vi.mocked(toggleShoppingItem).mockImplementation(offline);
  renderList();
  fireEvent.click(screen.getByText('Mleko'));
  await screen.findByRole('alert');
  // The optimistic state goes away when the transition ends, just after.
  await waitFor(() =>
    expect(screen.getByRole('checkbox').getAttribute('aria-checked')).toBe(
      'false',
    ),
  );
});

it('merges an unchecked item into the active one right away (#77)', async () => {
  vi.mocked(toggleShoppingItem).mockReturnValue(new Promise(() => {}));
  renderList([
    {
      id: 'old',
      product_name: 'mleko',
      category_id: 'c',
      quantity: '1.00',
      unit: 'szt',
      is_checked: true,
      added_by: 'u',
      checked_by: 'u',
      checked_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    },
  ]);
  fireEvent.click(screen.getByText('mleko'));
  await waitFor(() => expect(screen.queryByText('mleko')).toBeNull());
  expect(screen.getByText('Mleko')).toBeTruthy();
});
