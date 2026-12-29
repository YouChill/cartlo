// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FamilyClient } from '@/app/(app)/family/family-client';
import { leaveFamily, removeMember } from '@/app/(app)/family/actions';

vi.mock('@/app/(app)/family/actions', () => ({
  leaveFamily: vi.fn(),
  regenerateInviteCode: vi.fn(),
  removeMember: vi.fn(),
  transferAdmin: vi.fn(),
}));

afterEach(cleanup);

const ala = { id: 'ala', displayName: 'Ala', isAgent: false };
const ola = { id: 'ola', displayName: 'Ola', isAgent: false };
const agent = { id: 'agent', displayName: 'Agent', isAgent: true };

const renderFamily = (
  props: Partial<React.ComponentProps<typeof FamilyClient>> = {},
) =>
  render(
    <FamilyClient
      name="Kowalscy"
      inviteCode="kod"
      members={[ala, ola, agent]}
      adminId="ala"
      currentUserId="ala"
      hasApiKey
      {...props}
    />,
  );

it('offers managing only to the admin, and never for the agent', () => {
  const { unmount } = renderFamily();
  expect(screen.getAllByLabelText(/^Usuń z rodziny/)).toHaveLength(1);
  expect(screen.getAllByLabelText(/^Przekaż rolę/)).toHaveLength(1);
  unmount();
  renderFamily({ currentUserId: 'ola' });
  expect(screen.queryByLabelText(/^Usuń z rodziny/)).toBeNull();
  expect(screen.queryByLabelText(/^Przekaż rolę/)).toBeNull();
});

it('revokes the API key unless told otherwise', async () => {
  vi.mocked(removeMember).mockRejectedValue(new TypeError('Failed to fetch'));
  renderFamily();
  const confirm = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Usuń z rodziny' }));

  fireEvent.click(screen.getByLabelText('Usuń z rodziny: Ola'));
  confirm();
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Brak połączenia',
  );
  expect(removeMember).toHaveBeenLastCalledWith('ola', true);

  fireEvent.click(screen.getByRole('checkbox'));
  confirm();
  expect(removeMember).toHaveBeenLastCalledWith('ola', false);
});

it('makes the last person confirm that everything will be deleted', () => {
  vi.mocked(leaveFamily).mockReturnValue(new Promise(() => {}));
  renderFamily({ members: [ala, agent] });
  fireEvent.click(screen.getByText('Odejdź z rodziny'));

  const button = screen.getByText<HTMLButtonElement>('Usuń wszystko i odejdź');
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button);
  expect(leaveFamily).toHaveBeenCalledWith(true);
});

it('never deletes the family when others remain', () => {
  vi.mocked(leaveFamily).mockReturnValue(new Promise(() => {}));
  renderFamily();
  fireEvent.click(screen.getByText('Odejdź z rodziny'));
  fireEvent.click(screen.getByRole('button', { name: 'Odejdź' }));
  expect(leaveFamily).toHaveBeenCalledWith(false);
});
