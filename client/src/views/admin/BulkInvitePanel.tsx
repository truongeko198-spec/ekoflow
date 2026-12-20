import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Users } from 'lucide-react';
import { api } from '../../api';
import { parseBulkInviteText, type InviteRole } from '../../utils/bulkInvite';

interface BulkInvitePanelProps {
  defaultRole: InviteRole;
  expiresHours: number;
  onDone: (message: string) => void | Promise<void>;
}

export const BulkInvitePanel: React.FC<BulkInvitePanelProps> = ({ defaultRole, expiresHours, onDone }) => {
  const { t } = useTranslation('adminOrg');
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entries = parseBulkInviteText(text, defaultRole);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.adminBulkInvite(entries, expiresHours);
      setText('');
      setOpen(false);
      await onDone(t('bulkInvite.result', { created: res.created.length, skipped: res.skipped.length }));
    } catch (err: any) {
      setError(err?.message || t('invites.actionError'));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="admin-bulk-invite-open"
        className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
      >
        <Users className="w-3.5 h-3.5" /> {t('bulkInvite.open')}
      </button>
    );
  }

  return (
    <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
      <label className="block">
        <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
          {t('bulkInvite.label')}
        </span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          data-testid="admin-bulk-invite-text"
          placeholder={'an@congty.vn\nbinh@congty.vn, manager\n0912345678, guest'}
          className="studio-input w-full rounded-lg px-2.5 py-2 text-xs font-mono"
        />
      </label>
      {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {t('bulkInvite.count', { count: entries.length })}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">
            {t('handover.cancel')}
          </button>
          <button
            type="button"
            disabled={busy || entries.length === 0 || entries.length > 200}
            onClick={submit}
            data-testid="admin-bulk-invite-submit"
            className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t('bulkInvite.submit')}
          </button>
        </div>
      </div>
    </div>
  );
};
