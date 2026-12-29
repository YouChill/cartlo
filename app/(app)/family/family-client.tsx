'use client';

import { useState, useSyncExternalStore, useTransition } from 'react';
import { Crown, LogOut, UserMinus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { FamilyMember } from '@/lib/family';
import { settle } from '@/lib/settle';
import { clearListSnapshot } from '@/lib/shopping/list-snapshot';
import {
  leaveFamily,
  regenerateInviteCode,
  removeMember,
  transferAdmin,
} from './actions';

type OpenDialog =
  | { type: 'leave'; asLast: boolean }
  | { type: 'remove' | 'transfer'; member: FamilyMember };

export function FamilyClient({
  name,
  inviteCode,
  members,
  adminId,
  currentUserId,
  hasApiKey,
}: {
  name: string;
  inviteCode: string;
  members: FamilyMember[];
  adminId: string | null;
  currentUserId: string;
  hasApiKey: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  // Kept while closing, so the dialog doesn't go blank as it fades out
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const openDialog = (next: OpenDialog) => {
    setDialog(next);
    setIsOpen(true);
  };
  const close = () => setIsOpen(false);
  const isAdmin = adminId === currentUserId;
  const isLast = !members.some((m) => !m.isAgent && m.id !== currentUserId);

  return (
    <div className="mx-auto max-w-lg px-4 py-6">
      <h1 className="mb-6 text-2xl font-bold text-text-primary">{name}</h1>

      <section className="mb-8">
        <h2 className="mb-3 text-lg font-bold text-text-primary">Członkowie</h2>
        <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
          {members.map((member) => (
            <div
              key={member.id}
              className="flex items-center gap-3 border-b border-border-light px-4 py-3 last:border-b-0"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-mint-100 text-sm font-bold text-mint-600">
                {member.displayName.charAt(0).toUpperCase()}
              </div>

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-text-primary">
                  {member.displayName}
                  {member.id === currentUserId && (
                    <span className="ml-1.5 text-xs font-normal text-text-tertiary">
                      (Ty)
                    </span>
                  )}
                </p>
                <p className="text-xs text-text-tertiary">
                  {member.isAgent
                    ? 'Dostęp przez API'
                    : member.id === adminId
                      ? 'Admin'
                      : 'Członek'}
                </p>
              </div>

              {isAdmin && !member.isAgent && member.id !== currentUserId && (
                <>
                  <button
                    type="button"
                    onClick={() => openDialog({ type: 'transfer', member })}
                    className="shrink-0 p-2 text-text-tertiary transition-colors hover:text-mint-600"
                    aria-label={`Przekaż rolę admina: ${member.displayName}`}
                  >
                    <Crown size={18} />
                  </button>
                  <button
                    type="button"
                    onClick={() => openDialog({ type: 'remove', member })}
                    className="shrink-0 p-2 text-text-tertiary transition-colors hover:text-error-text"
                    aria-label={`Usuń z rodziny: ${member.displayName}`}
                  >
                    <UserMinus size={18} />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      </section>

      <InviteSection inviteCode={inviteCode} />

      <section className="mt-8">
        <Button
          onClick={() => openDialog({ type: 'leave', asLast: isLast })}
          variant="outline"
          className="h-11 w-full rounded-xl border-border text-[15px] font-semibold text-error-text hover:bg-error-bg"
        >
          <LogOut size={18} />
          Odejdź z rodziny
        </Button>
      </section>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent>
          {dialog?.type === 'leave' ? (
            // The key starts the form over if this turns into deleting it all
            <LeaveForm
              key={String(isLast)}
              familyName={name}
              isLast={isLast}
              becameLast={isLast && !dialog.asLast}
              passesAdmin={isAdmin}
              onClose={close}
            />
          ) : dialog?.type === 'remove' ? (
            <RemoveForm
              member={dialog.member}
              hasApiKey={hasApiKey}
              onClose={close}
            />
          ) : dialog?.type === 'transfer' ? (
            <TransferForm member={dialog.member} onClose={close} />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function LeaveForm({
  familyName,
  isLast,
  becameLast,
  passesAdmin,
  onClose,
}: {
  familyName: string;
  isLast: boolean;
  /** The others left while this was open, so it now means something else. */
  becameLast: boolean;
  passesAdmin: boolean;
  onClose: () => void;
}) {
  const [isAware, setIsAware] = useState(false);

  const handleLeave = async () => {
    const result = await settle(leaveFamily(isLast));
    if (result.success) {
      clearListSnapshot();
      // A full load, so nothing of the old family stays in memory
      window.location.assign('/onboarding');
      return null;
    }
    // The page reloads its data and this form turns into the one that deletes.
    if ('needsConfirmation' in result && result.needsConfirmation) return null;
    return result.error ?? 'Wystąpił błąd';
  };

  return (
    <ConfirmForm
      title={isLast ? 'Usuń rodzinę i odejdź' : 'Odejdź z rodziny'}
      description={
        isLast
          ? `Jesteś ostatnią osobą w rodzinie „${familyName}”. Razem z Tobą zniknie cała rodzina: lista zakupów, szablony i zapamiętane produkty. Tego nie można cofnąć.`
          : `Stracisz dostęp do listy i szablonów rodziny „${familyName}”. Dodane przez Ciebie produkty zostaną. Wrócić można tylko z zaproszeniem.${
              passesAdmin
                ? ' Adminem zostanie osoba, która jest w rodzinie najdłużej.'
                : ''
            }`
      }
      action={isLast ? 'Usuń wszystko i odejdź' : 'Odejdź'}
      disabled={isLast && !isAware}
      onConfirm={handleLeave}
      onClose={onClose}
    >
      {becameLast && (
        <p role="status" className="text-sm font-semibold text-warning-text">
          Pozostałe osoby właśnie odeszły, więc odejście usunie teraz całą
          rodzinę.
        </p>
      )}
      {isLast && (
        <Checkbox checked={isAware} onChange={setIsAware}>
          Rozumiem, że dane rodziny zostaną bezpowrotnie usunięte
        </Checkbox>
      )}
    </ConfirmForm>
  );
}

function RemoveForm({
  member,
  hasApiKey,
  onClose,
}: {
  member: FamilyMember;
  hasApiKey: boolean;
  onClose: () => void;
}) {
  const [revokeKey, setRevokeKey] = useState(true);

  return (
    <ConfirmForm
      title={`Usuń z rodziny: ${member.displayName}`}
      description="Ta osoba straci dostęp do listy i szablonów. Dodane przez nią produkty zostaną. Obecny link zaproszenia przestanie działać."
      action="Usuń z rodziny"
      onConfirm={async () => {
        const result = await settle(removeMember(member.id, revokeKey));
        if (!result.success) return result.error ?? 'Wystąpił błąd';
        onClose();
        return null;
      }}
      onClose={onClose}
    >
      {hasApiKey && (
        <Checkbox checked={revokeKey} onChange={setRevokeKey}>
          Unieważnij też klucz API. Jeśli ta osoba go zna, bez tego nadal będzie
          widzieć i zmieniać listę. Agent będzie potrzebował nowego klucza.
        </Checkbox>
      )}
    </ConfirmForm>
  );
}

function TransferForm({
  member,
  onClose,
}: {
  member: FamilyMember;
  onClose: () => void;
}) {
  return (
    <ConfirmForm
      title="Przekaż rolę admina"
      description={`Adminem zostanie ${member.displayName}. Stracisz możliwość usuwania osób, a rolę odzyskasz tylko, jeśli ta osoba Ci ją odda.`}
      action="Przekaż rolę"
      onConfirm={async () => {
        const result = await settle(transferAdmin(member.id));
        if (!result.success) return result.error ?? 'Wystąpił błąd';
        onClose();
        return null;
      }}
      onClose={onClose}
    />
  );
}

/** `onConfirm` resolves to an error message, or null when it worked. */
function ConfirmForm({
  title,
  description,
  action,
  disabled = false,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  description: string;
  action: string;
  disabled?: boolean;
  onConfirm: () => Promise<string | null>;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
      {error && (
        <p role="alert" className="text-sm text-error-text">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={isPending}>
          Anuluj
        </Button>
        <Button
          variant="destructive"
          disabled={disabled || isPending}
          onClick={() =>
            startTransition(async () => {
              setError(await onConfirm());
            })
          }
        >
          {isPending ? 'Chwileczkę...' : action}
        </Button>
      </DialogFooter>
    </>
  );
}

function Checkbox({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex items-start gap-3 text-sm text-text-primary">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 accent-mint-500"
      />
      <span>{children}</span>
    </label>
  );
}

function InviteSection({ inviteCode }: { inviteCode: string }) {
  const [copied, setCopied] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // The server doesn't know the address; it is filled in right after loading.
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => '',
  );
  const inviteLink = `${origin}/join/${inviteCode}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the link is on screen to copy by hand.
    }
  };

  const handleRegenerate = () => {
    startTransition(async () => {
      const result = await settle(regenerateInviteCode());
      setError(result.success ? null : (result.error ?? 'Wystąpił błąd'));
      if (result.success) setShowConfirm(false);
    });
  };

  return (
    <section>
      <h2 className="mb-3 text-lg font-bold text-text-primary">
        Zaproś do rodziny
      </h2>
      <div className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <span className="flex-1 truncate text-sm text-text-primary">
            {inviteLink}
          </span>
          <Button
            onClick={handleCopy}
            variant="outline"
            size="sm"
            className="shrink-0 rounded-lg text-xs"
          >
            {copied ? 'Skopiowano!' : 'Kopiuj link'}
          </Button>
        </div>

        {error && (
          <p role="alert" className="mb-2 text-xs text-error-text">
            {error}
          </p>
        )}

        {showConfirm ? (
          <div className="rounded-lg border border-warning-border bg-warning-bg p-3">
            <p className="mb-2 text-sm text-warning-text">
              Stary link przestanie działać. Kontynuować?
            </p>
            <div className="flex gap-2">
              <Button
                onClick={handleRegenerate}
                disabled={isPending}
                size="sm"
                className="rounded-lg bg-warning-text text-xs text-white hover:bg-warning-text/90"
              >
                {isPending ? 'Generowanie...' : 'Tak, generuj'}
              </Button>
              <Button
                onClick={() => setShowConfirm(false)}
                variant="ghost"
                size="sm"
                className="rounded-lg text-xs"
              >
                Anuluj
              </Button>
            </div>
          </div>
        ) : (
          <Button
            onClick={() => setShowConfirm(true)}
            variant="ghost"
            size="sm"
            className="text-xs text-text-secondary"
          >
            Generuj nowy link
          </Button>
        )}
      </div>
    </section>
  );
}
