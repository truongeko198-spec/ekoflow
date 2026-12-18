import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Check, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';

interface MyOrgInvitesProps {
  onAccept: (inviteId: string) => Promise<unknown>;
  onAccepted?: () => void;
}

type Invite = Awaited<ReturnType<typeof api.getMyOrgInvites>>[number];

// Invitations a company admin made out to this account's email, ready to accept.
export const MyOrgInvites: React.FC<MyOrgInvitesProps> = ({ onAccept, onAccepted }) => {
  const { t } = useTranslation('auth');
  const [invites, setInvites] = useState<Invite[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .getMyOrgInvites()
      .then((rows) => setInvites(Array.isArray(rows) ? rows : []))
      .catch(() => setInvites([]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (invites.length === 0) return null;

  async function accept(id: string) {
    setBusyId(id);
    setError(null);
    try {
      await onAccept(id);
      setInvites((list) => list.filter((i) => i.id !== id));
      onAccepted?.();
    } catch (err: any) {
      setError(err?.message || t('orgInvites.acceptFailed'));
      load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-2" data-testid="my-org-invites">
      <div className="text-xs font-semibold text-[var(--text-secondary)]">{t('orgInvites.title')}</div>
      {invites.map((inv) => (
        <div key={inv.id} className="flex items-center gap-2.5">
          <Building2 className="w-4 h-4 shrink-0 text-[var(--text-muted)]" strokeWidth={1.75} />
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold truncate">{inv.org_name}</div>
            <div className="text-[11px] text-[var(--text-muted)] truncate">
              {inv.invited_by_name ? t('orgInvites.invitedBy', { name: inv.invited_by_name }) : t('orgInvites.invited')}
            </div>
          </div>
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => accept(inv.id)}
            className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {busyId === inv.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            {t('orgInvites.accept')}
          </button>
        </div>
      ))}
      {error && <div className="text-[11px] text-red-500">{error}</div>}
    </div>
  );
};
