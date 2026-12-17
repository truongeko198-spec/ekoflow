import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link2, Users, X } from 'lucide-react';
import { api } from '../../api';
import type { InvitePreview } from '../../types';

export const PENDING_INVITE_KEY = 'ekoflow-pending-invite';

/** Reads an invite code from /join/<code> or ?invite=<code>, keeps it until after sign-in. */
export function captureInviteFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const m = window.location.pathname.match(/^\/join\/([A-Za-z0-9_-]{6,64})\/?$/);
  const q = new URLSearchParams(window.location.search).get('invite');
  const code = m?.[1] || (q && /^[A-Za-z0-9_-]{6,64}$/.test(q) ? q : null);
  if (code) {
    try {
      sessionStorage.setItem(PENDING_INVITE_KEY, code);
    } catch {}
    window.history.replaceState({}, '', '/');
    return code;
  }
  try {
    return sessionStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

export function clearPendingInvite() {
  try {
    sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {}
}

const STATE_TEXT_KEYS: Record<string, string> = {
  revoked: 'joinInvite.states.revoked',
  expired: 'joinInvite.states.expired',
  used_up: 'joinInvite.states.used_up',
};

interface Props {
  code: string;
  onClose: () => void;
  onOpenChannel: (channelId: string) => void;
  onSwitchOrg: (orgId: string) => Promise<void>;
}

export const JoinInviteDialog: React.FC<Props> = ({ code, onClose, onOpenChannel, onSwitchOrg }) => {
  const { t } = useTranslation('chat');
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .previewInvite(code)
      .then((p) => alive && setPreview(p))
      .catch((err) => alive && setError(err instanceof Error ? err.message : t('joinInvite.openError')));
    return () => {
      alive = false;
    };
  }, [code, t]);

  async function openIn(channelId: string, orgId: string, needsSwitch: boolean) {
    if (needsSwitch) await onSwitchOrg(orgId);
    onOpenChannel(channelId);
    onClose();
  }

  async function join() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.joinInvite(code, note.trim());
      if (r.status === 'pending') {
        setDone(t('joinInvite.sentPending'));
      } else {
        await openIn(r.channel_id, preview.org.id, Boolean(r.needs_org_switch));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('joinInvite.joinError'));
    } finally {
      setBusy(false);
    }
  }

  const blocked = preview && preview.state !== 'valid' && !preview.already_member;

  return (
    <div className="fixed inset-0 z-[90] bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" data-testid="join-invite-dialog">
      <div className="studio-card rounded-2xl w-full max-w-sm p-5 space-y-3" style={{ background: 'var(--bg-elevated, var(--bg-surface))' }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-sm">
            <Link2 className="w-4 h-4 text-[#0052FF]" /> {t('joinInvite.title')}
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer" aria-label={t('joinInvite.closeAria')}>
            <X className="w-4 h-4" />
          </button>
        </div>

        {!preview && !error && <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('joinInvite.loading')}</div>}

        {preview && (
          <div className="space-y-1">
            <div className="text-base font-bold">{preview.channel.name}</div>
            {preview.org.name && (
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {preview.org.name}
              </div>
            )}
            <div className="text-xs flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
              <Users className="w-3.5 h-3.5" /> {t('joinInvite.memberCount', { count: preview.channel.member_count })}
            </div>
            {preview.channel.description && (
              <div className="text-xs pt-1" style={{ color: 'var(--text-secondary)' }}>
                {preview.channel.description}
              </div>
            )}
          </div>
        )}

        {blocked && <div className="text-xs text-[#DC2626]">{STATE_TEXT_KEYS[preview!.state] ? t(STATE_TEXT_KEYS[preview!.state]) : ''}</div>}
        {error && <div className="text-xs text-[#DC2626]">{error}</div>}
        {done && <div className="text-xs text-emerald-600">{done}</div>}

        {preview && !done && (
          <>
            {preview.already_member ? (
              <button
                type="button"
                onClick={() => openIn(preview.channel.id, preview.org.id, preview.needs_org_switch)}
                className="studio-btn-primary w-full rounded-lg py-2 text-xs font-semibold cursor-pointer"
              >
                {t('joinInvite.alreadyMember')}
              </button>
            ) : preview.pending_request ? (
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t('joinInvite.pendingNotice')}
              </div>
            ) : !blocked ? (
              <>
                {preview.requires_approval && (
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={300}
                    rows={2}
                    placeholder={t('joinInvite.notePlaceholder')}
                    className="studio-input w-full rounded px-2.5 py-1.5 text-xs"
                  />
                )}
                {preview.needs_org_switch && (
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('joinInvite.orgSwitchHint')}
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={join}
                  data-testid="join-invite-submit"
                  className="studio-btn-primary w-full rounded-lg py-2 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {preview.requires_approval ? t('joinInvite.requestJoinBtn') : t('joinInvite.joinBtn')}
                </button>
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
};
