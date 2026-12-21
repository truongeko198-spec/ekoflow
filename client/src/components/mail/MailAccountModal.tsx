import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  Mail,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { MailAccountItem, MailOAuthProviderStatus, MailProviderPreset } from '../../types';

interface MailAccountModalProps {
  open: boolean;
  onClose: () => void;
  providers: MailProviderPreset[];
  oauthStatus?: Record<string, MailOAuthProviderStatus>;
  editingAccount: MailAccountItem | null;
  defaultDisplayName?: string;
  onSaved: (account: MailAccountItem, mode: 'create' | 'update', message: string) => void;
  onDeleted: (accountId: string) => void;
}

const ACCOUNT_COLORS = ['#0052FF', '#0B1F5C', '#0E9F6E', '#D97706', '#DC2626', '#7C3AED'];

export const MailAccountModal: React.FC<MailAccountModalProps> = ({
  open,
  onClose,
  providers,
  oauthStatus,
  editingAccount,
  defaultDisplayName = '',
  onSaved,
  onDeleted,
}) => {
  const { t } = useTranslation('mail');
  const [provider, setProvider] = useState<string>('outlook');
  const [emailAddress, setEmailAddress] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [color, setColor] = useState('#0052FF');
  const [isDefault, setIsDefault] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [smtpHost, setSmtpHost] = useState('smtp.office365.com');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState('');

  const [imapHost, setImapHost] = useState('outlook.office365.com');
  const [imapPort, setImapPort] = useState('993');
  const [imapSecure, setImapSecure] = useState(true);
  const [allowSelfSigned, setAllowSelfSigned] = useState(false);
  const [imapUser, setImapUser] = useState('');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [oauthBusyProvider, setOauthBusyProvider] = useState<string | null>(null);
  const [oauthSetupGuide, setOauthSetupGuide] = useState<string | null>(null);
  const [localOAuthStatus, setLocalOAuthStatus] = useState<Record<string, MailOAuthProviderStatus>>({});
  const [errorMsg, setErrorMsg] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const effectiveOAuthStatus = useMemo(
    () => (oauthStatus && Object.keys(oauthStatus).length > 0 ? oauthStatus : localOAuthStatus),
    [oauthStatus, localOAuthStatus],
  );

  const applyPreset = (presetId: string) => {
    setProvider(presetId);
    const p = providers.find((item) => item.id === presetId);
    if (p) {
      setSmtpHost(p.smtp_host);
      setSmtpPort(String(p.smtp_port || 587));
      setSmtpSecure(Boolean(p.smtp_secure));
      setImapHost(p.imap_host);
      setImapPort(String(p.imap_port || 993));
      setImapSecure(Boolean(p.imap_secure));
    }
    if (presetId === 'custom') setAdvancedOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setTestResult(null);
    setAppPassword('');
    setOauthSetupGuide(null);
    setOauthBusyProvider(null);
    api
      .getMailOAuthStatus()
      .then((res) => {
        if (res?.providers) setLocalOAuthStatus(res.providers);
      })
      .catch((err: unknown) => {
        setErrorMsg(err instanceof Error ? err.message : t('accountModal.statusError'));
      });
    if (editingAccount) {
      setProvider(editingAccount.provider || 'custom');
      setEmailAddress(editingAccount.email_address || '');
      setDisplayName(editingAccount.display_name || '');
      setColor(editingAccount.color || '#0052FF');
      setIsDefault(Boolean(editingAccount.is_default));
      setSmtpHost(editingAccount.smtp_host || '');
      setSmtpPort(String(editingAccount.smtp_port || 587));
      setSmtpSecure(Boolean(editingAccount.smtp_secure));
      setSmtpUser(editingAccount.smtp_user || editingAccount.email_address || '');
      setImapHost(editingAccount.imap_host || '');
      setImapPort(String(editingAccount.imap_port || 993));
      setImapSecure(Boolean(editingAccount.imap_secure));
      setAllowSelfSigned(Boolean((editingAccount as any).tls_allow_self_signed));
      setImapUser(editingAccount.imap_user || editingAccount.email_address || '');
      setAdvancedOpen(true);
    } else {
      const def = providers.find((p) => p.id === 'outlook') || providers[0];
      setProvider(def?.id || 'outlook');
      setEmailAddress('');
      setDisplayName(defaultDisplayName);
      setColor('#0052FF');
      setIsDefault(false);
      setSmtpHost(def?.smtp_host || 'smtp.office365.com');
      setSmtpPort(String(def?.smtp_port || 587));
      setSmtpSecure(Boolean(def?.smtp_secure));
      setSmtpUser('');
      setImapHost(def?.imap_host || 'outlook.office365.com');
      setImapPort(String(def?.imap_port || 993));
      setImapSecure(def ? Boolean(def.imap_secure) : true);
      setAllowSelfSigned(false);
      setImapUser('');
      setAdvancedOpen(false);
    }
  }, [open, editingAccount?.id]);

  if (!open) return null;

  const handleStartOAuth = async (targetProvider: 'google' | 'microsoft') => {
    setErrorMsg('');
    const info = effectiveOAuthStatus?.[targetProvider];
    if (!info?.configured) {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const uri = info?.redirect_uri || `${origin}/api/mail/oauth/callback`;
      setOauthSetupGuide(`Callback: ${uri}`);
      applyPreset(targetProvider === 'google' ? 'gmail' : 'outlook');
      return;
    }

    setOauthBusyProvider(targetProvider);
    setOauthSetupGuide(null);
    try {
      const started = await api.startMailOAuth({
        provider: targetProvider,
        color,
        is_default: isDefault,
      });
      const popup = window.open(
        started.auth_url,
        `ekoflow_oauth_${targetProvider}`,
        'width=540,height=680,menubar=no,toolbar=no,location=yes',
      );
      if (!popup) {
        setOauthBusyProvider(null);
        setErrorMsg(t('accountModal.popupBlocked'));
        return;
      }

      const cleanup = () => {
        window.removeEventListener('message', onMsg);
        window.clearInterval(pollTimer);
        setOauthBusyProvider(null);
      };

      const onMsg = (ev: MessageEvent) => {
        if (ev.origin !== window.location.origin) return;
        const d = ev.data;
        if (!d || d.type !== 'ekoflow:mail-oauth-complete') return;
        cleanup();
        if (d.ok && d.account) {
          onSaved(
            d.account,
            editingAccount ? 'update' : 'create',
            t('accountModal.connected', { email: d.account.email_address }),
          );
          onClose();
        } else {
          setErrorMsg(d.error || t('accountModal.connectFailed'));
        }
      };

      window.addEventListener('message', onMsg);
      const pollTimer = window.setInterval(() => {
        if (popup.closed) {
          cleanup();
        }
      }, 600);
    } catch (err: any) {
      setOauthBusyProvider(null);
      setErrorMsg(err?.message || t('accountModal.connectStartError'));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = emailAddress.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg(t('accountModal.invalidEmail'));
      return;
    }
    setSaving(true);
    setErrorMsg('');
    try {
      const payload: any = {
        provider,
        email_address: cleanEmail,
        display_name: displayName.trim() || defaultDisplayName || cleanEmail.split('@')[0],
        color,
        is_default: isDefault,
        smtp_host: smtpHost.trim(),
        smtp_port: Number(smtpPort) || 587,
        smtp_secure: smtpSecure,
        smtp_user: smtpUser.trim() || cleanEmail,
        imap_host: imapHost.trim(),
        imap_port: Number(imapPort) || 993,
        imap_secure: imapSecure,
        tls_allow_self_signed: allowSelfSigned,
        imap_user: imapUser.trim() || cleanEmail,
      };
      if (appPassword) payload.app_password = appPassword;

      if (editingAccount) {
        const res = await api.patchMailAccount(editingAccount.id, payload);
        onSaved(res.account, 'update', t('accountModal.updated', { email: res.account.email_address }));
        onClose();
      } else {
        const res = await api.createMailAccount(payload);
        onSaved(res.account, 'create', t('accountModal.added', { email: res.account.email_address }));
        onClose();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || t('accountModal.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!editingAccount) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testMailAccount(editingAccount.id);
      const parts: string[] = [];
      if (res.smtp && !res.smtp.skipped) {
        parts.push(res.smtp.ok ? `SMTP OK (${res.smtp.latency_ms}ms)` : t('accountModal.smtpError', { error: res.smtp.error }));
      }
      if (res.imap && !res.imap.skipped) {
        parts.push(res.imap.ok ? t('accountModal.imapOk', { count: res.imap.messages }) : t('accountModal.imapError', { error: res.imap.error }));
      }
      setTestResult({
        ok: Boolean(res.ok),
        text: parts.join(' · ') || t('accountModal.testDone'),
      });
    } catch (err: any) {
      setTestResult({
        ok: false,
        text: err?.message || t('accountModal.testFailed'),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingAccount) return;
    setSaving(true);
    try {
      await api.deleteMailAccount(editingAccount.id);
      onDeleted(editingAccount.id);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || t('accountModal.deleteError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="mail-account-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#0B1F5C]/45"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-[10px] border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{
          background: 'var(--bg-surface-1)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-[6px] bg-[#0B1F5C] text-white flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-bold truncate">
                {editingAccount ? editingAccount.email_address : t('accountModal.title')}
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* OAuth2 1-Click Connect Block */}
          <div
            className="p-3 rounded-[8px] border space-y-2"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-primary)' }}>
                {t('accountModal.quickSignIn')}
              </div>
              {editingAccount?.auth_type === 'oauth2' && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-[#0E9F6E] text-[10px] font-bold">
                  {t('accountModal.signedInWith', { provider: editingAccount.oauth_provider || editingAccount.provider })}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="mail-oauth-google-btn"
                disabled={Boolean(oauthBusyProvider)}
                onClick={() => handleStartOAuth('google')}
                className="px-3 py-2 rounded-[6px] border flex items-center justify-between gap-2 text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition"
                style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-subtle)' }}
              >
                <span className="truncate">
                  {oauthBusyProvider === 'google' ? t('accountModal.googleBusy') : t('accountModal.google')}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                    effectiveOAuthStatus.google?.configured
                      ? 'bg-emerald-500/15 text-[#0E9F6E]'
                      : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'
                  }`}
                >
                  {effectiveOAuthStatus.google?.configured ? t('accountModal.ready') : t('accountModal.notEnabled')}
                </span>
              </button>

              <button
                type="button"
                data-testid="mail-oauth-microsoft-btn"
                disabled={Boolean(oauthBusyProvider)}
                onClick={() => handleStartOAuth('microsoft')}
                className="px-3 py-2 rounded-[6px] border flex items-center justify-between gap-2 text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition"
                style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-subtle)' }}
              >
                <span className="truncate">
                  {oauthBusyProvider === 'microsoft' ? t('accountModal.microsoftBusy') : t('accountModal.microsoft')}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                    effectiveOAuthStatus.microsoft?.configured
                      ? 'bg-emerald-500/15 text-[#0E9F6E]'
                      : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'
                  }`}
                >
                  {effectiveOAuthStatus.microsoft?.configured ? t('accountModal.ready') : t('accountModal.notEnabled')}
                </span>
              </button>
            </div>
            {editingAccount?.auth_type === 'oauth2' && (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  data-testid="mail-oauth-reconnect-btn"
                  onClick={() =>
                    handleStartOAuth(
                      (editingAccount.oauth_provider === 'google' || editingAccount.provider === 'gmail'
                        ? 'google'
                        : 'microsoft') as 'google' | 'microsoft',
                    )
                  }
                  className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
                >
                  {t('accountModal.reconnect')}
                </button>
              </div>
            )}
            {oauthSetupGuide && (
              <div className="p-2 rounded-[6px] bg-amber-500/10 text-[#D97706] text-[11px] leading-relaxed">
                {oauthSetupGuide}
              </div>
            )}
          </div>

          {/* Provider Presets */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
              {t('accountModal.provider')}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {providers.map((p) => {
                const selected = provider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`mail-provider-${p.id}`}
                    onClick={() => applyPreset(p.id)}
                    className={`px-2.5 py-2 rounded-[6px] border text-left transition cursor-pointer ${
                      selected
                        ? 'border-[#0052FF] bg-[var(--accent-soft)] text-[#0052FF] font-bold'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    style={selected ? undefined : { borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  >
                    <div className="text-[11.5px] font-semibold truncate">{p.short_name}</div>
                    <div className="text-[10px] truncate opacity-75">{p.name}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Primary Credentials */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('accountModal.email')}
                </label>
                <input
                  type="email"
                  required
                  data-testid="mail-acc-email-input"
                  value={emailAddress}
                  onChange={(e) => {
                    const v = e.target.value;
                    setEmailAddress(v);
                    if (!smtpUser || smtpUser === emailAddress) setSmtpUser(v);
                    if (!imapUser || imapUser === emailAddress) setImapUser(v);
                  }}
                  placeholder={t('accountModal.emailPlaceholder')}
                  className="studio-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('accountModal.displayName')}
                </label>
                <input
                  type="text"
                  data-testid="mail-acc-name-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Minh Anh · Kinh doanh"
                  className="studio-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                <Lock className="w-3 h-3" /> {t('accountModal.appPassword')}
              </label>
              <input
                type="password"
                data-testid="mail-acc-pass-input"
                value={appPassword}
                onChange={(e) => setAppPassword(e.target.value)}
                placeholder={
                  editingAccount?.has_smtp_pass || editingAccount?.has_imap_pass
                    ? t('accountModal.passwordKeep')
                    : t('accountModal.passwordPlaceholder')
                }
                className="studio-input w-full px-2.5 py-1.5 text-xs"
              />
            </div>

            {/* Account Color Tag + Default Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('accountModal.color')}
                </span>
                <div className="flex items-center gap-1.5">
                  {ACCOUNT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className={`w-4 h-4 rounded-full cursor-pointer transition ${
                        color === c ? 'ring-2 ring-offset-2 ring-[#0052FF]' : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ background: c }}
                      title={c}
                    />
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-1.5 text-[11.5px] font-medium cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                <span>{t('accountModal.makeDefault')}</span>
              </label>
            </div>
          </div>

          {/* Collapsible Advanced SMTP / IMAP Section */}
          <div className="border rounded-[8px] overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              data-testid="mail-acc-advanced-toggle"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-[11.5px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ background: 'var(--bg-surface-2)' }}
            >
              <span className="flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-[#0052FF]" />
                <span>{t('accountModal.advanced')}</span>
              </span>
              {advancedOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>

            {advancedOpen && (
              <div className="p-3 space-y-3 border-t text-[11.5px]" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="block text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('accountModal.smtpHost')}
                    </label>
                    <input
                      type="text"
                      data-testid="mail-acc-smtp-host"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.gmail.com"
                      className="studio-input w-full px-2 py-1 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('accountModal.smtpPort')}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        data-testid="mail-acc-smtp-port"
                        value={smtpPort}
                        onChange={(e) => setSmtpPort(e.target.value)}
                        className="studio-input w-full px-2 py-1 text-xs"
                      />
                      <label className="flex items-center gap-1 shrink-0 cursor-pointer">
                        <input type="checkbox" checked={smtpSecure} onChange={(e) => setSmtpSecure(e.target.checked)} />
                        <span className="text-[10.5px]">SSL</span>
                      </label>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="block text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('accountModal.imapHost')}
                    </label>
                    <input
                      type="text"
                      data-testid="mail-acc-imap-host"
                      value={imapHost}
                      onChange={(e) => setImapHost(e.target.value)}
                      placeholder="imap.gmail.com"
                      className="studio-input w-full px-2 py-1 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('accountModal.imapPort')}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        data-testid="mail-acc-imap-port"
                        value={imapPort}
                        onChange={(e) => setImapPort(e.target.value)}
                        className="studio-input w-full px-2 py-1 text-xs"
                      />
                      <label className="flex items-center gap-1 shrink-0 cursor-pointer">
                        <input type="checkbox" checked={imapSecure} onChange={(e) => setImapSecure(e.target.checked)} />
                        <span className="text-[10.5px]">SSL</span>
                      </label>
                    </div>
                  </div>
                </div>

                <label className="flex items-start gap-2 text-[11px] cursor-pointer" data-testid="mail-allow-self-signed">
                  <input type="checkbox" className="mt-0.5" checked={allowSelfSigned} onChange={(e) => setAllowSelfSigned(e.target.checked)} />
                  <span>
                    <span className="font-semibold">{t('accounts.allowSelfSigned')}</span>
                    <span className="block" style={{ color: 'var(--text-muted)' }}>
                      {t('accounts.allowSelfSignedHint')}
                    </span>
                  </span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('accountModal.smtpUser')}
                    </label>
                    <input
                      type="text"
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      className="studio-input w-full px-2 py-1 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('accountModal.imapUser')}
                    </label>
                    <input
                      type="text"
                      value={imapUser}
                      onChange={(e) => setImapUser(e.target.value)}
                      className="studio-input w-full px-2 py-1 text-xs"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="px-3 py-2 rounded-[6px] bg-red-500/10 text-[#DC2626] flex items-center gap-2 text-[11.5px]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {testResult && (
            <div
              className={`px-3 py-2 rounded-[6px] flex items-center gap-2 text-[11.5px] ${
                testResult.ok ? 'bg-emerald-500/10 text-[#0E9F6E]' : 'bg-amber-500/10 text-[#D97706]'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{testResult.text}</span>
            </div>
          )}

          <div
            className="pt-2 border-t flex items-center justify-between gap-2"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center gap-2">
              {editingAccount && (
                <>
                  <button
                    type="button"
                    data-testid="mail-acc-test-btn"
                    disabled={testing}
                    onClick={handleTest}
                    className="studio-btn-secondary px-2.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                    <span>{t('accountModal.test')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="mail-acc-delete-btn"
                    disabled={saving}
                    onClick={handleDelete}
                    className="px-2.5 py-1.5 rounded-[6px] border border-red-500/30 text-[#DC2626] hover:bg-red-500/10 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('accountModal.disconnect')}</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="studio-btn-secondary px-3 py-1.5 text-xs cursor-pointer">
                {t('accountModal.cancel')}
              </button>
              <button
                type="submit"
                data-testid="mail-acc-save-btn"
                disabled={saving}
                className="studio-btn-primary px-3.5 py-1.5 text-xs cursor-pointer"
              >
                {saving ? t('accountModal.saving') : editingAccount ? t('accountModal.saveChanges') : t('accountModal.saveConnect')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
