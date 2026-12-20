import React, { useEffect, useState } from 'react';
import { Building2, CheckCircle2, Clock, KeyRound, LogOut, Send, XCircle } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { MyOrgInvites } from './MyOrgInvites';
import { api } from '../api';
import { LanguageSwitcher } from './LanguageSwitcher';
import { SegmentedTabs } from './ui';
import type { OrgJoinRequestItem, OrganizationSummary, User } from '../types';

interface UninvitedOnboardingViewProps {
  user: User | null;
  onCreateOrg: (name: string, plan?: string) => Promise<OrganizationSummary>;
  onJoinOrg: (code: string) => Promise<OrganizationSummary | { pending: true; orgName?: string }>;
  onAcceptInvite: (inviteId: string) => Promise<unknown>;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export const UninvitedOnboardingView: React.FC<UninvitedOnboardingViewProps> = ({
  user,
  onCreateOrg,
  onJoinOrg,
  onAcceptInvite,
  onRefresh,
  onLogout,
}) => {
  const { t } = useTranslation('auth');
  const urlInviteCode = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('invite')?.trim() || '' : '';

  const [tab, setTab] = useState<'create' | 'invite' | 'request'>(urlInviteCode ? 'invite' : 'create');
  const [companyName, setCompanyName] = useState('');
  const [inviteCode, setInviteCode] = useState(urlInviteCode);
  const [requestOrgCode, setRequestOrgCode] = useState('');
  const [requestMessage, setRequestMessage] = useState('');
  const [myRequests, setMyRequests] = useState<OrgJoinRequestItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadMyRequests = () => {
    api
      .getMyJoinRequests()
      .then((res) => setMyRequests(Array.isArray(res) ? res : []))
      .catch((err) => {
        console.warn('loadMyJoinRequests error:', err);
      });
  };

  useEffect(() => {
    loadMyRequests();
  }, []);

  async function handleCreateOrg(e: React.FormEvent) {
    e.preventDefault();
    if (!companyName.trim()) {
      setError(t('onboarding.missingCompanyName'));
      return;
    }
    setError(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      await onCreateOrg(companyName.trim(), 'free');
    } catch (err: any) {
      setError(err?.message || t('onboarding.actionFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleJoinByInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteCode.trim()) {
      setError(t('onboarding.missingInviteCode'));
      return;
    }
    setError(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const res = await onJoinOrg(inviteCode.trim());
      if (res && 'pending' in res) {
        setSuccessMsg(res.orgName ? t('orgInvites.pendingSent', { name: res.orgName }) : t('orgInvites.pendingSentNoName'));
        setInviteCode('');
        loadMyRequests();
      }
    } catch (err: any) {
      setError(err?.message || t('onboarding.actionFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitJoinRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!requestOrgCode.trim()) {
      setError(t('onboarding.missingInviteCode'));
      return;
    }
    setError(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const res = await api.submitJoinRequest(requestOrgCode.trim(), requestMessage.trim());
      if (res.request?.status === 'approved') {
        await onRefresh();
        return;
      }
      setSuccessMsg(t('onboarding.requestSentSuccess'));
      setRequestMessage('');
      loadMyRequests();
    } catch (err: any) {
      setError(err?.message || t('onboarding.actionFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid="uninvited-onboarding-view"
      className="relative h-full w-full overflow-y-auto flex flex-col p-4 sm:p-6"
      style={{ background: 'var(--bg-subtle)' }}
    >
      <div className="w-full flex items-center justify-between shrink-0 pb-3 sm:pb-0 sm:px-4">
        <LanguageSwitcher variant="compact" />
        <button
          type="button"
          onClick={() => void onLogout()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-elevated)' }}
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{t('onboarding.logout')}</span>
        </button>
      </div>

      <div className="my-auto mx-auto w-full max-w-[492px] space-y-5 py-4">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="flex items-center justify-center gap-2">
            <img
              src="/brand/ekotech-mark-blue.svg"
              alt="EkoFlow"
              className="w-7 h-7 shrink-0"
            />
            <span className="text-xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              EkoFlow
            </span>
          </div>
          <h1 className="text-lg font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {t('onboarding.title')}
          </h1>
          <p className="text-xs leading-relaxed max-w-[420px]" style={{ color: 'var(--text-muted)' }}>
            <Trans
              t={t}
              i18nKey="onboarding.subtitle"
              values={{ email: user?.email || '' }}
              components={{ b: <b /> }}
            />
          </p>
        </div>

        <div
          className="rounded-2xl border p-6 space-y-4"
          style={{
            background: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          {/* Invitations to this email (or the step to verify it) come first, whichever tab is open. */}
          <MyOrgInvites
            onAccept={onAcceptInvite}
            email={user?.email}
            emailVerified={user ? user.email_verified !== false : undefined}
            onVerified={onRefresh}
          />

          <SegmentedTabs
            fullWidth
            size="md"
            value={tab}
            onChange={(next) => {
              setTab(next);
              setError(null);
              setSuccessMsg(null);
            }}
            layoutId="onboarding-mode-tabs"
            items={[
              { id: 'create', label: t('onboarding.tabCreate'), icon: Building2, dataTestId: 'onboarding-tab-create' },
              { id: 'invite', label: t('onboarding.tabInvite'), icon: KeyRound, dataTestId: 'onboarding-tab-invite' },
              { id: 'request', label: t('onboarding.tabRequest'), icon: Send, dataTestId: 'onboarding-tab-request' },
            ]}
          />

          {error && (
            <div className="text-xs font-medium text-[#DC2626] bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
              {error}
            </div>
          )}

          {successMsg && (
            <div className="text-xs font-medium text-[#0E9F6E] bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2">
              {successMsg}
            </div>
          )}

          {tab === 'create' && (
            <form onSubmit={handleCreateOrg} className="space-y-3.5">
              <div
                className="text-[11.5px] rounded-xl border px-3 py-2.5 leading-relaxed"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                <Trans t={t} i18nKey="onboarding.createHint" components={{ b: <b /> }} />
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  {t('onboarding.companyNameLabel')}
                </label>
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  data-testid="onboarding-company-name"
                  placeholder={t('onboarding.companyNamePlaceholder')}
                  className="studio-input w-full rounded-xl px-3.5 py-2.5 text-[13.5px]"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                data-testid="onboarding-create-submit"
                className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Building2 className="w-4 h-4" />
                <span>{busy ? t('onboarding.creating') : t('onboarding.createSubmit')}</span>
              </button>
            </form>
          )}


          {tab === 'invite' && (
            <form onSubmit={handleJoinByInvite} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  {t('onboarding.inviteLabel')}
                </label>
                <input
                  type="text"
                  required
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  data-testid="onboarding-invite-code"
                  placeholder={t('onboarding.invitePlaceholder')}
                  className="studio-input w-full rounded-xl px-3.5 py-2.5 text-[13.5px] font-mono"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                data-testid="onboarding-invite-submit"
                className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <KeyRound className="w-4 h-4" />
                <span>{busy ? t('onboarding.joining') : t('onboarding.inviteSubmit')}</span>
              </button>
            </form>
          )}

          {tab === 'request' && (
            <div className="space-y-4">
              <form onSubmit={handleSubmitJoinRequest} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('onboarding.requestCodeLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    value={requestOrgCode}
                    onChange={(e) => setRequestOrgCode(e.target.value)}
                    data-testid="onboarding-request-org-code"
                    placeholder={t('onboarding.requestCodePlaceholder')}
                    className="studio-input w-full rounded-xl px-3.5 py-2 text-[13.5px] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('onboarding.requestMessageLabel')}
                  </label>
                  <textarea
                    rows={2}
                    value={requestMessage}
                    onChange={(e) => setRequestMessage(e.target.value)}
                    placeholder={t('onboarding.requestMessagePlaceholder')}
                    className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  data-testid="onboarding-request-submit"
                  className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <Send className="w-4 h-4" />
                  <span>{busy ? t('onboarding.requestSending') : t('onboarding.requestSubmit')}</span>
                </button>
              </form>

              {myRequests.length > 0 && (
                <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                    {t('onboarding.myRequestsTitle')}
                  </div>
                  <div className="space-y-1.5">
                    {myRequests.map((req) => (
                      <div
                        key={req.id}
                        className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {req.org_name || req.org_code || req.org_id}
                          </div>
                          {req.org_code && (
                            <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                              {req.org_code}
                            </div>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold shrink-0">
                          {req.status === 'pending' && (
                            <>
                              <Clock className="w-3.5 h-3.5 text-amber-500" />
                              <span className="text-amber-600">{t('onboarding.statusPending')}</span>
                            </>
                          )}
                          {req.status === 'approved' && (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                              <span className="text-emerald-600">{t('onboarding.statusApproved')}</span>
                            </>
                          )}
                          {req.status === 'rejected' && (
                            <>
                              <XCircle className="w-3.5 h-3.5 text-red-500" />
                              <span className="text-red-600">{t('onboarding.statusRejected')}</span>
                            </>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
