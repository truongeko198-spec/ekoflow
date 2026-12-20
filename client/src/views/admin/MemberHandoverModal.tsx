import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, Loader2, X } from 'lucide-react';
import { api } from '../../api';
import type { User } from '../../types';

type HandoverCounts = Awaited<ReturnType<typeof api.adminGetHandover>>['counts'];

export type HandoverFollowUp = 'remove' | 'lock';

interface MemberHandoverModalProps {
  member: User;
  users: User[];
  followUp?: HandoverFollowUp;
  onClose: () => void;
  onDone: (message: string) => void;
  onFollowUp?: (kind: HandoverFollowUp) => Promise<void>;
}

const COUNT_KEYS: (keyof HandoverCounts)[] = [
  'tasks',
  'approval_steps',
  'docs',
  'sheets',
  'bases',
  'files',
  'folders',
  'channels',
  'task_lists',
  'deals',
  'okrs',
  'scheduled_messages',
];

export const MemberHandoverModal: React.FC<MemberHandoverModalProps> = ({ member, users, followUp, onClose, onDone, onFollowUp }) => {
  const { t } = useTranslation('adminOrg');
  const [counts, setCounts] = useState<HandoverCounts | null>(null);
  const [successorId, setSuccessorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo(
    () => users.filter((u) => u.id !== member.id && u.id !== 'u-ekobot' && u.active && u.role_key !== 'guest'),
    [users, member.id],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .adminGetHandover(member.id)
      .then((res) => {
        if (!cancelled) setCounts(res.counts);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || t('handover.loadError'));
      });
    return () => {
      cancelled = true;
    };
  }, [member.id, t]);

  const items = counts ? COUNT_KEYS.filter((key) => Number(counts[key]) > 0) : [];

  async function submit() {
    if (!successorId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.adminRunHandover(member.id, successorId);
      const successor = candidates.find((u) => u.id === successorId);
      if (followUp && onFollowUp) await onFollowUp(followUp);
      onDone(t('handover.done', { name: member.name, successor: successor?.name || '', count: res.counts.total }));
    } catch (err: any) {
      setError(err?.message || t('handover.runError'));
    } finally {
      setBusy(false);
    }
  }

  async function skip() {
    if (!followUp || !onFollowUp) return;
    setBusy(true);
    setError(null);
    try {
      await onFollowUp(followUp);
      onClose();
    } catch (err: any) {
      setError(err?.message || t('handover.runError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="member-handover-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border p-5 space-y-4 shadow-xl"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-sm font-bold">{t('handover.title', { name: member.name })}</div>
            <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {followUp ? t(followUp === 'remove' ? 'handover.beforeRemove' : 'handover.beforeLock') : t('handover.subtitle')}
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer" aria-label={t('handover.cancel')}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl border p-3 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
          {!counts && !error && (
            <div className="flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> {t('handover.loading')}
            </div>
          )}
          {counts && items.length === 0 && <div style={{ color: 'var(--text-muted)' }}>{t('handover.nothing')}</div>}
          {counts && items.length > 0 && (
            <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5" data-testid="member-handover-counts">
              {items.map((key) => (
                <li key={key} className="flex justify-between gap-2">
                  <span style={{ color: 'var(--text-secondary)' }}>{t(`handover.items.${key}`)}</span>
                  <span className="font-num font-semibold">{counts[key]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <label className="block">
          <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
            {t('handover.successorLabel')}
          </span>
          <select
            value={successorId}
            onChange={(e) => setSuccessorId(e.target.value)}
            data-testid="member-handover-successor"
            className="studio-input w-full rounded-xl px-3 py-2 text-xs"
          >
            <option value="">{t('handover.successorPlaceholder')}</option>
            {candidates.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.department ? ` · ${u.department}` : ''}
              </option>
            ))}
          </select>
        </label>

        {error && <div className="text-[11.5px] text-[#DC2626]">{error}</div>}

        <div className="flex justify-end gap-2">
          {followUp && (
            <button
              type="button"
              disabled={busy}
              onClick={skip}
              data-testid="member-handover-skip"
              className="mr-auto px-3 py-1.5 rounded-lg text-xs font-semibold text-[#DC2626] cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              {t(followUp === 'remove' ? 'handover.skipRemove' : 'handover.skipLock')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {t('handover.cancel')}
          </button>
          <button
            type="button"
            disabled={!successorId || busy || !counts || items.length === 0}
            onClick={submit}
            data-testid="member-handover-submit"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-[#0052FF] disabled:opacity-50 cursor-pointer"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
            {followUp ? t(followUp === 'remove' ? 'handover.submitRemove' : 'handover.submitLock') : t('handover.submit')}
          </button>
        </div>
      </div>
    </div>
  );
};
