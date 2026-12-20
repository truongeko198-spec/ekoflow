import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Check, Loader2, MailCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';

interface MyOrgInvitesProps {
  onAccept: (inviteId: string) => Promise<unknown>;
  onAccepted?: () => void;
  /** The account's email and whether it is proven. Invitations to an unproven email stay hidden. */
  email?: string;
  emailVerified?: boolean;
  /** Called once the email is verified (the server may already have joined the inviting company). */
  onVerified?: () => void | Promise<void>;
}

type Invite = Awaited<ReturnType<typeof api.getMyOrgInvites>>[number];

// Invitations a company admin made out to this account's email, ready to accept.
export const MyOrgInvites: React.FC<MyOrgInvitesProps> = ({ onAccept, onAccepted, email, emailVerified, onVerified }) => {
  const { t } = useTranslation('auth');
  const [invites, setInvites] = useState<Invite[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifiedHere, setVerifiedHere] = useState(false);

  const load = useCallback(() => {
    api
      .getMyOrgInvites()
      .then((rows) => setInvites(Array.isArray(rows) ? rows : []))
      .catch(() => setInvites([]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (emailVerified === false && !verifiedHere) {
    return (
      <EmailVerifyBox
        email={email || ''}
        onVerified={async () => {
          setVerifiedHere(true);
          load();
          await onVerified?.();
        }}
      />
    );
  }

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

// Send a code to the account's email and type it back, proving the address is theirs.
const EmailVerifyBox: React.FC<{ email: string; onVerified: () => Promise<void> }> = ({ email, onVerified }) => {
  const { t } = useTranslation('auth');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'send' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = window.setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function send() {
    setBusy('send');
    setError(null);
    try {
      const res = await api.requestEmailVerification();
      if (res.already_verified) {
        await onVerified();
        return;
      }
      setSent(true);
      setCooldown(60);
    } catch (err: any) {
      setError(err?.message || t('orgInvites.verifyFailed'));
    } finally {
      setBusy(null);
    }
  }

  // Not a <form>: this box can sit inside another form (the join-a-company one).
  async function confirm() {
    if (!/^\d{6}$/.test(code) || busy) return;
    setBusy('confirm');
    setError(null);
    try {
      await api.confirmEmailVerification(code);
      await onVerified();
    } catch (err: any) {
      setError(err?.message || t('orgInvites.verifyFailed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-2.5" data-testid="email-verify-box">
      <div className="flex items-start gap-2.5">
        <MailCheck className="w-4 h-4 mt-0.5 shrink-0 text-[#0052FF]" strokeWidth={1.75} />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold">{t('orgInvites.verifyTitle')}</div>
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">{t('orgInvites.verifyBody', { email })}</p>
        </div>
      </div>
      {sent ? (
        <div className="space-y-2">
          <p className="text-[11px] text-[var(--text-secondary)]" aria-live="polite">
            {t('orgInvites.verifySent', { email })}
          </p>
          <label className="block text-[11px] font-semibold text-[var(--text-secondary)]" htmlFor="email-verify-code">
            {t('orgInvites.verifyCodeLabel')}
          </label>
          <div className="flex gap-2">
            <input
              id="email-verify-code"
              data-testid="email-verify-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  confirm();
                }
              }}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-sm tracking-[0.3em] bg-[var(--bg-subtle)] border border-[var(--border-hairline)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0052FF]"
            />
            <button
              type="button"
              onClick={confirm}
              disabled={busy !== null || code.length !== 6}
              className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {busy === 'confirm' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              {t('orgInvites.verifySubmit')}
            </button>
          </div>
          <button
            type="button"
            onClick={send}
            disabled={busy !== null || cooldown > 0}
            className="text-[11px] font-semibold text-[#0052FF] hover:underline disabled:opacity-50 disabled:no-underline cursor-pointer"
          >
            {cooldown > 0 ? `${t('orgInvites.verifyResend')} (${cooldown}s)` : t('orgInvites.verifyResend')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={send}
          disabled={busy !== null}
          data-testid="email-verify-send"
          className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          {busy === 'send' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {t('orgInvites.verifySend')}
        </button>
      )}
      {error && (
        <div className="text-[11px] text-red-500" role="alert">
          {error}
        </div>
      )}
    </div>
  );
};
