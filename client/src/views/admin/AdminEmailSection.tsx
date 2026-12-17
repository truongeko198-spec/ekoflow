import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Globe,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api, formatDateShort, formatTimeShort } from '../../api';
import type { AdminConsolePayload } from '../../types';

interface AdminEmailSectionProps {
  section: string;
  data: AdminConsolePayload;
  isAdmin: boolean;
  onReload: () => Promise<void>;
  onNotice: (msg: string) => void;
}

export const AdminEmailSection: React.FC<AdminEmailSectionProps> = ({
  section,
  data,
  isAdmin,
  onReload,
  onNotice,
}) => {
  const { t } = useTranslation('adminSectionsA');
  const [domainInput, setDomainInput] = useState('');
  const [busy, setBusy] = useState(false);

  // Gateway (SMTP / IMAP / Inbound Webhook) state
  const [accounts, setAccounts] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [gatewayLoading, setGatewayLoading] = useState(false);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [gwEmail, setGwEmail] = useState('');
  const [gwDisplay, setGwDisplay] = useState('EkoMail Gateway');
  const [gwSmtpHost, setGwSmtpHost] = useState('');
  const [gwSmtpPort, setGwSmtpPort] = useState('587');
  const [gwSmtpSecure, setGwSmtpSecure] = useState(false);
  const [gwSmtpUser, setGwSmtpUser] = useState('');
  const [gwSmtpPass, setGwSmtpPass] = useState('');
  const [gwImapHost, setGwImapHost] = useState('');
  const [gwImapPort, setGwImapPort] = useState('993');
  const [gwImapSecure, setGwImapSecure] = useState(true);
  const [gwImapUser, setGwImapUser] = useState('');
  const [gwImapPass, setGwImapPass] = useState('');

  // OAuth2 1-Click Connect Status (Credentials managed centrally by EkoTech Ops)
  const [oauthApps, setOauthApps] = useState<Record<string, any>>({});

  async function loadGatewayData() {
    setGatewayLoading(true);
    try {
      const [accRes, outRes, oauthRes] = await Promise.all([
        api.getAdminMailAccounts(),
        api.getMailOutbox(),
        api.getAdminMailOAuthApps().catch(() => ({ apps: {} })),
      ]);
      setAccounts(accRes?.accounts || []);
      setOutbox(outRes?.outbox || []);
      setOauthApps(oauthRes?.apps || {});
    } catch {} finally {
      setGatewayLoading(false);
    }
  }

  useEffect(() => {
    if (section === 'gateway') {
      loadGatewayData();
    }
  }, [section]);

  async function handleCreateGateway(e: React.FormEvent) {
    e.preventDefault();
    if (!gwEmail.trim() || !isAdmin) return;
    setBusy(true);
    try {
      const res = await api.createAdminMailAccount({
        email_address: gwEmail.trim(),
        display_name: gwDisplay.trim() || 'EkoMail Gateway',
        smtp_host: gwSmtpHost.trim(),
        smtp_port: Number(gwSmtpPort) || 587,
        smtp_secure: gwSmtpSecure,
        smtp_user: gwSmtpUser.trim(),
        smtp_pass: gwSmtpPass,
        imap_host: gwImapHost.trim(),
        imap_port: Number(gwImapPort) || 993,
        imap_secure: gwImapSecure,
        imap_user: gwImapUser.trim(),
        imap_pass: gwImapPass,
      });
      if (res?.inbound_webhook_secret) {
        setRevealedWebhookSecret(res.inbound_webhook_secret);
      }
      setGwEmail('');
      setGwSmtpHost('');
      setGwSmtpUser('');
      setGwSmtpPass('');
      setGwImapHost('');
      setGwImapUser('');
      setGwImapPass('');
      await loadGatewayData();
      onNotice(t('email.gateway.savedNotice'));
    } catch (err: any) {
      onNotice(err?.message || t('email.gateway.saveError'));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!domainInput.trim()) return;
    setBusy(true);
    try {
      await api.adminCreateMailDomain(domainInput.trim());
      setDomainInput('');
      await onReload();
      onNotice(t('email.domains.addSuccess'));
    } catch (err: any) {
      onNotice(err?.message || t('email.domains.addError'));
    } finally {
      setBusy(false);
    }
  }

  if (section === 'gateway') {
    return (
      <div className="space-y-4" data-testid="admin-mail-gateway-panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Server className="w-4 h-4 text-[#0052FF]" /> {t('email.gateway.title')}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('email.gateway.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={loadGatewayData}
            disabled={gatewayLoading}
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${gatewayLoading ? 'animate-spin' : ''}`} />
            {t('email.gateway.refreshBtn')}
          </button>
        </div>

        {revealedWebhookSecret && (
          <div className="p-3.5 rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-bold text-[#10B981]">{t('email.gateway.webhookSecretTitle')}</div>
              <div className="font-mono mt-0.5 break-all">{revealedWebhookSecret}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(revealedWebhookSecret).catch(() => { /* Trình duyệt từ chối clipboard */ });
                onNotice(t('email.gateway.webhookCopiedNotice'));
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#0B1F5C] text-white font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> {t('email.gateway.copyBtn')}
            </button>
          </div>
        )}

        {/* OAuth2 1-Click Connect Status (Configured centrally by EkoTech Ops) */}
        <div
          data-testid="admin-mail-oauth-section"
          className="rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0052FF]" /> {t('email.oauth.title')}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('email.oauth.subtitle')}
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-bold">
            <span className={`px-2.5 py-1 rounded-full ${oauthApps.google?.configured ? 'bg-[#10B981]/15 text-[#0E9F6E]' : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'}`}>
              Gmail: {oauthApps.google?.configured ? t('email.oauth.ready') : t('email.oauth.notConfigured')}
            </span>
            <span className={`px-2.5 py-1 rounded-full ${oauthApps.microsoft?.configured ? 'bg-[#10B981]/15 text-[#0E9F6E]' : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'}`}>
              Outlook: {oauthApps.microsoft?.configured ? t('email.oauth.ready') : t('email.oauth.notConfigured')}
            </span>
          </div>
        </div>

        {isAdmin && (
          <form
            onSubmit={handleCreateGateway}
            className="rounded-xl border p-4 space-y-3"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-xs font-bold">{t('email.gateway.formTitle')}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              <input
                value={gwEmail}
                onChange={(e) => setGwEmail(e.target.value)}
                data-testid="gw-email-input"
                placeholder={t('email.gateway.emailPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
                required
              />
              <input
                value={gwDisplay}
                onChange={(e) => setGwDisplay(e.target.value)}
                placeholder={t('email.gateway.displayNamePlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                value={gwSmtpHost}
                onChange={(e) => setGwSmtpHost(e.target.value)}
                data-testid="gw-smtp-host-input"
                placeholder={t('email.gateway.smtpHostPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <div className="flex gap-2">
                <input
                  value={gwSmtpPort}
                  onChange={(e) => setGwSmtpPort(e.target.value)}
                  placeholder={t('email.gateway.smtpPortPlaceholder')}
                  className="studio-input rounded-lg px-2.5 py-1.5 w-24"
                />
                <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                  <input type="checkbox" checked={gwSmtpSecure} onChange={(e) => setGwSmtpSecure(e.target.checked)} />
                  SSL/TLS
                </label>
              </div>
              <input
                value={gwSmtpUser}
                onChange={(e) => setGwSmtpUser(e.target.value)}
                placeholder={t('email.gateway.smtpUserPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                type="password"
                value={gwSmtpPass}
                onChange={(e) => setGwSmtpPass(e.target.value)}
                placeholder={t('email.gateway.smtpPassPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                value={gwImapHost}
                onChange={(e) => setGwImapHost(e.target.value)}
                placeholder={t('email.gateway.imapHostPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <div className="flex gap-2">
                <input
                  value={gwImapPort}
                  onChange={(e) => setGwImapPort(e.target.value)}
                  placeholder={t('email.gateway.imapPortPlaceholder')}
                  className="studio-input rounded-lg px-2.5 py-1.5 w-24"
                />
                <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                  <input type="checkbox" checked={gwImapSecure} onChange={(e) => setGwImapSecure(e.target.checked)} />
                  IMAP TLS
                </label>
              </div>
              <input
                value={gwImapUser}
                onChange={(e) => setGwImapUser(e.target.value)}
                placeholder={t('email.gateway.imapUserPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                type="password"
                value={gwImapPass}
                onChange={(e) => setGwImapPass(e.target.value)}
                placeholder={t('email.gateway.imapPassPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                data-testid="gw-save-btn"
                className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> {t('email.gateway.saveBtn')}
              </button>
            </div>
          </form>
        )}

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <table className="w-full text-left border-collapse text-xs min-w-[640px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3.5">{t('email.gateway.colAddress')}</th>
                <th className="py-2.5 px-3.5">{t('email.gateway.colSmtp')}</th>
                <th className="py-2.5 px-3.5">{t('email.gateway.colImap')}</th>
                <th className="py-2.5 px-3.5">{t('email.gateway.colStatus')}</th>
                <th className="py-2.5 px-3.5 text-right">{t('email.gateway.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {accounts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('email.gateway.emptyAccounts')}
                  </td>
                </tr>
              ) : (
                accounts.map((acc) => (
                  <tr key={acc.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2.5 px-3.5 font-semibold">
                      <div>{acc.email_address}</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{acc.display_name}</div>
                    </td>
                    <td className="py-2.5 px-3.5 font-num">{acc.smtp_host ? `${acc.smtp_host}:${acc.smtp_port}` : '—'}</td>
                    <td className="py-2.5 px-3.5 font-num">{acc.imap_host ? `${acc.imap_host}:${acc.imap_port}` : '—'}</td>
                    <td className="py-2.5 px-3.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          acc.status === 'verified'
                            ? 'bg-[#10B981]/12 text-[#10B981]'
                            : acc.status === 'error'
                            ? 'bg-red-500/12 text-[#DC2626]'
                            : 'bg-[#0052FF]/12 text-[#0052FF]'
                        }`}
                      >
                        {acc.status === 'verified' ? t('email.gateway.statusVerified') : acc.status === 'error' ? t('email.gateway.statusError') : t('email.gateway.statusConfigured')}
                      </span>
                      {acc.last_error && (
                        <div className="text-[10px] text-[#DC2626] truncate max-w-[180px]" title={acc.last_error}>
                          {acc.last_error}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3.5 text-right space-x-1.5 whitespace-nowrap">
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            data-testid={`gw-test-smtp-${acc.id}`}
                            onClick={async () => {
                              try {
                                const r = await api.testAdminMailSmtp(acc.id);
                                onNotice(r.ok ? t('email.gateway.testSmtpSuccess', { ms: r.latency_ms }) : t('email.gateway.testSmtpError', { error: r.error }));
                              } catch (err: any) {
                                onNotice(err?.message || t('email.gateway.testSmtpFailed'));
                              }
                              loadGatewayData();
                            }}
                            className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            {t('email.gateway.testSmtpBtn')}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const r = await api.syncAdminMailImap(acc.id);
                                onNotice(r.ok ? t('email.gateway.syncImapSuccess', { count: r.synced }) : t('email.gateway.syncImapError', { error: r.error }));
                              } catch (err: any) {
                                onNotice(err?.message || t('email.gateway.syncImapFailed'));
                              }
                              loadGatewayData();
                            }}
                            className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            {t('email.gateway.syncImapBtn')}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteAdminMailAccount(acc.id);
                              onNotice(t('email.gateway.deletedNotice'));
                              loadGatewayData();
                            }}
                            className="p-1.5 rounded text-[#DC2626] hover:bg-red-500/10 inline-flex items-center cursor-pointer"
                            title={t('email.gateway.deleteTitle')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="px-4 py-2.5 border-b text-xs font-bold flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
            <span className="flex items-center gap-1.5">
              <Send className="w-3.5 h-3.5 text-[#0052FF]" /> {t('email.outbox.title', { count: outbox.length })}
            </span>
          </div>
          <table className="w-full text-left border-collapse text-xs min-w-[600px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                <th className="py-2 px-3.5">{t('email.outbox.colRecipient')}</th>
                <th className="py-2 px-3.5">{t('email.outbox.colSubject')}</th>
                <th className="py-2 px-3.5">{t('email.outbox.colStatus')}</th>
                <th className="py-2 px-3.5">{t('email.outbox.colTime')}</th>
                <th className="py-2 px-3.5 text-right">{t('email.outbox.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {outbox.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-5 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('email.outbox.empty')}
                  </td>
                </tr>
              ) : (
                outbox.map((item) => (
                  <tr key={item.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3.5 font-num">{(item.to_emails || []).join(', ') || '—'}</td>
                    <td className="py-2 px-3.5 truncate max-w-[200px]">{item.subject}</td>
                    <td className="py-2 px-3.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-semibold ${
                          item.status === 'sent'
                            ? 'bg-[#10B981]/12 text-[#10B981]'
                            : item.status === 'failed'
                            ? 'bg-red-500/12 text-[#DC2626]'
                            : 'bg-amber-500/12 text-[#D97706]'
                        }`}
                      >
                        {item.status === 'sent' ? t('email.outbox.statusSent') : item.status === 'failed' ? t('email.outbox.statusFailed') : t('email.outbox.statusPending')}
                      </span>
                      {item.last_error && (
                        <div className="text-[10px] text-[#DC2626] truncate max-w-[180px]" title={item.last_error}>
                          {item.last_error}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3.5 font-num" style={{ color: 'var(--text-muted)' }}>
                      {formatDateShort(item.created_at)} {formatTimeShort(item.created_at)}
                    </td>
                    <td className="py-2 px-3.5 text-right">
                      {item.status === 'failed' && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.retryMailOutbox(item.id);
                              onNotice(t('email.outbox.retrySuccess'));
                            } catch (err: any) {
                              onNotice(err?.message || t('email.outbox.retryError'));
                            }
                            loadGatewayData();
                          }}
                          className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          {t('email.outbox.retryBtn')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'addresses') {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="text-base font-bold">{t('email.addresses.title')}</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {t('email.addresses.subtitle', { orgName: data.organization?.name || '' })}
          </p>
        </div>

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <table className="w-full text-left border-collapse text-xs min-w-[560px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3.5">{t('email.addresses.colStaff')}</th>
                <th className="py-2.5 px-3.5">{t('email.addresses.colEmail')}</th>
                <th className="py-2.5 px-3.5">{t('email.addresses.colDepartment')}</th>
                <th className="py-2.5 px-3.5">{t('email.addresses.colStatus')}</th>
              </tr>
            </thead>
            <tbody>
              {data.users.filter((u) => u.id !== 'u-ekobot').map((u) => (
                <tr key={u.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                  <td className="py-2.5 px-3.5 font-semibold">{u.name}</td>
                  <td className="py-2.5 px-3.5 font-num">{u.email}</td>
                  <td className="py-2.5 px-3.5" style={{ color: 'var(--text-secondary)' }}>{u.department}</td>
                  <td className="py-2.5 px-3.5">
                    <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${u.active ? 'bg-[#10B981]/12 text-[#10B981]' : 'bg-red-500/12 text-[#DC2626]'}`}>
                      {u.active ? t('email.addresses.statusActive') : t('email.addresses.statusSuspended')}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'security' || section === 'compliance') {
    const watermark = Boolean(data.organization?.policies?.watermark_enabled);
    return (
      <div className="space-y-4 max-w-2xl">
        <div>
          <h2 className="text-base font-bold">
            {section === 'security' ? t('email.security.titleSecurity') : t('email.security.titleCompliance')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {t('email.security.subtitle', { orgName: data.organization?.name || '' })}
          </p>
        </div>

        <div className="rounded-xl border divide-y" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#10B981]" /> {t('email.security.spfTitle')}
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('email.security.spfDesc')}
              </div>
            </div>
            <span className="px-2.5 py-1 rounded bg-[#10B981]/12 text-[#10B981] text-[11px] font-bold">{t('email.security.alwaysOn')}</span>
          </div>

          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold">{t('email.security.watermarkTitle')}</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('email.security.watermarkDesc')}
              </div>
            </div>
            <button
              type="button"
              disabled={!isAdmin}
              onClick={async () => {
                await api.adminUpdateOrganization({ policies: { watermark_enabled: !watermark } });
                await onReload();
                onNotice(!watermark ? t('email.security.watermarkEnabledNotice') : t('email.security.watermarkDisabledNotice'));
              }}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                watermark ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
              }`}
            >
              {watermark ? t('email.security.watermarkOn') : t('email.security.watermarkOff')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Default: Domains Management (Image 8)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#0052FF]" /> {t('email.domains.title')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {t('email.domains.subtitle', { orgName: data.organization?.name || '' })}
          </p>
        </div>

        {isAdmin && (
          <form onSubmit={handleAddDomain} className="flex items-center gap-2">
            <input
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              data-testid="add-domain-input"
              placeholder={t('email.domains.placeholder')}
              className="studio-input rounded-lg px-3 py-1.5 text-xs w-52"
            />
            <button
              type="submit"
              disabled={busy}
              data-testid="add-domain-submit"
              className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {t('email.domains.addBtn')}
            </button>
          </form>
        )}
      </div>

      <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
        <table className="w-full text-left border-collapse text-xs min-w-[640px]">
          <thead>
            <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
              <th className="py-2.5 px-3.5">{t('email.domains.colDomain')}</th>
              <th className="py-2.5 px-3.5">{t('email.domains.colType')}</th>
              <th className="py-2.5 px-3.5">{t('email.domains.colDns')}</th>
              <th className="py-2.5 px-3.5">{t('email.domains.colStatus')}</th>
              <th className="py-2.5 px-3.5 text-right">{t('email.domains.colActions')}</th>
            </tr>
          </thead>
          <tbody>
            {data.mailDomains.map((d) => (
              <tr key={d.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <td className="py-3 px-3.5 font-semibold flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                  <span className="font-num">{d.domain}</span>
                </td>
                <td className="py-3 px-3.5">
                  <span className="px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[11px] font-medium">
                    {d.is_primary ? t('email.domains.typePrimary') : t('email.domains.typeSecondary')}
                  </span>
                </td>
                <td className="py-3 px-3.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-num">
                    {[
                      ['MX', d.mx_verified],
                      ['SPF', d.spf_verified],
                      ['DKIM', d.dkim_verified],
                      ['DMARC', d.dmarc_verified],
                    ].map(([k, ok]) => (
                      <span
                        key={String(k)}
                        className={`px-1.5 py-0.5 rounded font-semibold ${
                          ok ? 'bg-[#10B981]/12 text-[#10B981]' : 'bg-amber-500/12 text-[#D97706]'
                        }`}
                      >
                        {k} {ok ? '✓' : '?'}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="py-3 px-3.5">
                  {d.status === 'verified' ? (
                    <span className="inline-flex items-center gap-1 text-[#10B981] font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" /> {t('email.domains.statusVerified')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[#D97706] font-semibold">
                      <AlertCircle className="w-3.5 h-3.5" /> {t('email.domains.statusPending')}
                    </span>
                  )}
                </td>
                <td className="py-3 px-3.5 text-right space-x-1.5">
                  {isAdmin && d.status !== 'verified' && (
                    <button
                      type="button"
                      data-testid={`verify-domain-${d.domain}`}
                      onClick={async () => {
                        await api.adminVerifyMailDomain(d.id);
                        await onReload();
                        onNotice(t('email.domains.verifySuccess', { domain: d.domain }));
                      }}
                      className="px-2.5 py-1 rounded-md bg-[#0052FF] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      {t('email.domains.verifyBtn')}
                    </button>
                  )}
                  {isAdmin && !d.is_primary && (
                    <button
                      type="button"
                      data-testid={`delete-domain-${d.domain}`}
                      onClick={async () => {
                        await api.adminDeleteMailDomain(d.id);
                        await onReload();
                        onNotice(t('email.domains.deleteSuccess', { domain: d.domain }));
                      }}
                      className="p-1.5 rounded-md text-[#DC2626] hover:bg-red-500/10 cursor-pointer inline-flex items-center"
                      title={t('email.domains.deleteTitle')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
