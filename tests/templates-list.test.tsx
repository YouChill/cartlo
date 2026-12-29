// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as actions from '@/app/(app)/templates/actions';
import { ProductCatalogProvider } from '@/components/shopping/product-catalog-provider';
import { TemplatesList } from '@/components/templates/templates-list';

vi.mock('@/app/(app)/templates/actions', () => ({
  createTemplate: vi.fn(),
  deleteTemplate: vi.fn(),
  renameTemplate: vi.fn(),
  addTemplateItem: vi.fn(),
  removeTemplateItem: vi.fn(),
  updateTemplateItem: vi.fn(),
  applyTemplate: vi.fn(),
  duplicateTemplate: vi.fn(),
  sortTemplateItemsByCategory: vi.fn(),
  reorderTemplateItems: vi.fn(),
  importTemplate: vi.fn(),
}));

// jsdom has no layout to drag in, so tests end a drag by hand.
const drag = vi.hoisted(() => ({
  end: (() => {}) as (event: unknown) => void,
}));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const original = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...original,
    DndContext: (props: React.ComponentProps<typeof original.DndContext>) => {
      drag.end = props.onDragEnd as typeof drag.end;
      return props.children;
    },
  };
});
const move = (from: string, to: string) =>
  act(() => drag.end({ active: { id: from }, over: { id: to } }));

const item = (id: string, name: string) => ({
  id,
  product_name: name,
  category_id: null,
  category_name: null,
  category_icon: null,
  quantity: 3,
  unit: 'szt',
  sort_order: 0,
});

beforeEach(() => {
  // No connection, whatever is called
  Object.values(actions).forEach((action) =>
    vi
      .mocked(action as () => Promise<never>)
      .mockImplementation(() =>
        Promise.reject(new TypeError('Failed to fetch')),
      ),
  );
  render(
    <ProductCatalogProvider paused>
      <TemplatesList
        initialTemplates={[
          {
            id: 't',
            name: 'Tydzień',
            created_at: new Date().toISOString(),
            items: [item('a', 'Mleko'), item('b', 'Chleb')],
          },
        ]}
        categories={[]}
      />
    </ProductCatalogProvider>,
  );
});

afterEach(cleanup);

const click = (label: string) =>
  fireEvent.click(screen.getAllByLabelText(label)[0]);

const steps: Record<string, () => void> = {
  'using it': () => fireEvent.click(screen.getByText('Użyj szablonu')),
  'duplicating it': () => click('Duplikuj szablon'),
  'sorting it': () => click('Sortuj wg kategorii'),
  'deleting it': () => {
    click('Usuń szablon');
    fireEvent.click(screen.getByText('Usuń'));
  },
  'renaming it': () => {
    click('Zmień nazwę szablonu');
    fireEvent.change(screen.getByDisplayValue('Tydzień'), {
      target: { value: 'Inny' },
    });
    click('Zapisz nazwę');
  },
  'removing a product': () => click('Usuń produkt z szablonu'),
  'changing a quantity': () => click('Zwiększ ilość'),
  'changing a unit': () => fireEvent.click(screen.getAllByText('kg')[0]),
};

it.each(Object.keys(steps))(
  'survives %s without a connection',
  async (step) => {
    steps[step]();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Brak połączenia',
    );
    await waitFor(() => expect(screen.getAllByText('3')).toHaveLength(2));
    expect(screen.getByText('Tydzień')).toBeTruthy();
    expect(screen.getByText('Mleko')).toBeTruthy();
    expect(screen.getAllByText('szt')[0].className).toContain('bg-mint-500');
  },
);

const order = () =>
  screen.getAllByText(/^(Mleko|Chleb)$/).map((el) => el.textContent);

it('puts products back when a new order is not saved', async () => {
  move('a', 'b');
  expect(order()).toEqual(['Chleb', 'Mleko']);
  await screen.findByRole('alert');
  await waitFor(() => expect(order()).toEqual(['Mleko', 'Chleb']));
});

it('undoing the order keeps changes saved in the meantime', async () => {
  let fail = () => {};
  vi.mocked(actions.reorderTemplateItems).mockReturnValue(
    new Promise((_, reject) => {
      fail = () => reject(new TypeError('Failed to fetch'));
    }),
  );
  vi.mocked(actions.updateTemplateItem).mockResolvedValue({ success: true });
  vi.mocked(actions.removeTemplateItem).mockResolvedValue({ success: true });

  move('a', 'b');
  move('b', 'a'); // ignored while the first one is being saved
  expect(actions.reorderTemplateItems).toHaveBeenCalledTimes(1);
  click('Zwiększ ilość'); // Chleb: 4
  fireEvent.click(screen.getAllByLabelText('Usuń produkt z szablonu')[1]);
  await waitFor(() => expect(order()).toEqual(['Chleb']));

  await act(async () => fail());
  await screen.findByRole('alert');
  expect(order()).toEqual(['Chleb']);
  expect(screen.getByText('4')).toBeTruthy();
});
