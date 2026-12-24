import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Copy, KeyRound, Loader2, Trash2 } from 'lucide-react';
import { api } from '../../api';
import type { OrgScimSettings, OrgSsoSettings } from '../../types';

interface SsoSettingsPanelProps {
  isAdmin: boolean;
  onNotice: (msg: string) => void;
}

export const SsoSettingsPanel: React.FC<SsoSettingsPanelProps> = ({ isAdmin, onNotice }) => {
  const { t } = useTranslation('adminOrg');
  const [data, setData] = useState<OrgSsoSettings | null>(null);
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [defaultRole, setDefaultRole] = useState<'member' | 'guest'>('member');
  const [enabled, setEnabled] = useState(false);
  const [enforce, setEnforce] = useState(false);
  const [newDomain, setNewDomain] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scim, setScim] = useState<OrgScimSettings | null>(null);
  const [scimToken, setScimToken] = useState('');

  function apply(next: OrgSsoSettings) {
    setData(next);
    setIssuer(next.config?.issuer || '');
    setClientId(next.config?.client_id || '');
    setDefaultRole(next.config?.default_role || 'member');
    setEnabled(Boolean(next.config?.enabled));
    setEnforce(Boolean(next.config?.enforce));
    setClientSecret('');
  }

  useEffect(() => {
    if (!isAdmin) return;
    api
      .adminGetSso()
      .then(apply)
      .catch((err: any) => setError(err?.message || t('sso.loadError')));
    api
      .adminGetScim()
      .then(setScim)
      .catch(() => setScim(null));
  }, [isAdmin]);

  async function createScimToken() {
    if (scim?.enabled && !window.confirm(t('scim.rotateConfirm'))) return;
    setBusy('scim');
    setError(null);
    try {
      const res = await api.adminCreateScimToken();
      setScimToken(res.token);
      setScim(res);
    } catch (err: any) {
      setError(err?.message || t('sso.saveError'));
    } finally {
      setBusy(null);
    }
  }

  async function revokeScimToken() {
    if (!window.confirm(t('scim.revokeConfirm'))) return;
    setBusy('scim');
    setError(null);
    try {
      setScim(await api.adminRevokeScimToken());
      setScimToken('');
      onNotice(t('scim.revoked'));
    } catch (err: any) {
      setError(err?.message || t('sso.saveError'));
    } finally {
      setBusy(null);
    }
  }

  async function run(key: string, fn: () => Promise<OrgSsoSettings>, notice: string) {
    setBusy(key);
    setError(null);
    try {
      apply(await fn());
      onNotice(notice);
    } catch (err: any) {
      setError(err?.message || t('sso.saveError'));
    } finally {
      setBusy(null);
    }
  }

  function copy(text: string) {
    void navigator.clipboard?.writeText(text).then(() => onNotice(t('sso.copied')));
  }

  if (!isAdmin) return null;

  const verifiedCount = data?.domains.filter((d) => d.verified).length || 0;

  return (
    <div className="p-4 space-y-3" data-testid="admin-sso-panel">
      <div className="flex items-start gap-2">
        <KeyRound className="w-4 h-4 mt-0.5 text-[#0052FF] shrink-0" />
        <div>
          <div className="text-xs font-bold">{t('sso.title')}</div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {data?.config?.enabled ? (data.config.enforce ? t('sso.statusEnforced') : t('sso.statusOn')) : t('sso.statusOff')}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-[11px] font-semibold">{t('sso.domainsTitle')}</div>
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {t('sso.domainsHint')}
        </div>
        {data?.domains.map((d) => (
          <div key={d.domain} className="rounded-lg border p-2.5 space-y-1.5 text-[11px]" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold font-mono">{d.domain}</span>
              <div className="flex items-center gap-2">
                {d.verified ? (
                  <span className="inline-flex items-center gap-1 text-[#0F9D76] font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" /> {t('sso.verified')}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => run(`verify:${d.domain}`, () => api.adminVerifySsoDomain(d.domain), t('sso.domainVerified', { domain: d.domain }))}
                    className="font-semibold text-[#0052FF] hover:underline cursor-pointer disabled:opacity-50"
                    data-testid="admin-sso-verify"
                  >
                    {busy === `verify:${d.domain}` ? t('sso.checking') : t('sso.verify')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => run(`rm:${d.domain}`, () => api.adminRemoveSsoDomain(d.domain), t('sso.domainRemoved', { domain: d.domain }))}
                  title={t('sso.removeDomain')}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {!d.verified && (
              <div className="space-y-1" style={{ color: 'var(--text-muted)' }}>
                <div>{t('sso.txtInstruction', { domain: d.txt_name })}</div>
                <div className="flex items-center gap-1.5">
                  <code className="flex-1 rounded px-2 py-1 font-mono break-all" style={{ background: 'var(--bg-subtle)' }}>
                    {d.txt_value}
                  </code>
                  <button type="button" onClick={() => copy(d.txt_value)} title={t('sso.copy')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const domain = newDomain.trim();
            if (!domain) return;
            void run('add', () => api.adminAddSsoDomain(domain), t('sso.domainAdded', { domain })).then(() => setNewDomain(''));
          }}
        >
          <input
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value)}
            placeholder="congty.vn"
            className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs font-mono"
            data-testid="admin-sso-domain-input"
          />
          <button
            type="submit"
            disabled={Boolean(busy) || !newDomain.trim()}
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {t('sso.addDomain')}
          </button>
        </form>
      </div>

      <div className="space-y-2">
        <div className="text-[11px] font-semibold">{t('sso.providerTitle')}</div>
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {t('sso.redirectHint')}
        </div>
        {data?.redirect_uri && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <code className="flex-1 rounded px-2 py-1 font-mono break-all" style={{ background: 'var(--bg-subtle)' }}>
              {data.redirect_uri}
            </code>
            <button type="button" onClick={() => copy(data.redirect_uri)} title={t('sso.copy')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
              <Copy className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <label className="block text-[11px]">
          <span className="font-semibold">{t('sso.issuer')}</span>
          <input
            value={issuer}
            onChange={(e) => setIssuer(e.target.value)}
            placeholder="https://login.microsoftonline.com/<tenant>/v2.0"
            className="studio-input mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs font-mono"
            data-testid="admin-sso-issuer"
          />
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="block text-[11px]">
            <span className="font-semibold">{t('sso.clientId')}</span>
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              className="studio-input mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs font-mono"
              data-testid="admin-sso-client-id"
            />
          </label>
          <label className="block text-[11px]">
            <span className="font-semibold">{t('sso.clientSecret')}</span>
            <input
              type="password"
              autoComplete="new-password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={data?.config?.has_secret ? t('sso.secretSaved') : ''}
              className="studio-input mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs font-mono"
              data-testid="admin-sso-client-secret"
            />
          </label>
        </div>
        <label className="flex items-center justify-between gap-2 text-[11px]">
          <span className="font-semibold">{t('sso.defaultRole')}</span>
          <select
            value={defaultRole}
            onChange={(e) => setDefaultRole(e.target.value as 'member' | 'guest')}
            className="studio-input rounded-lg px-2.5 py-1 text-xs font-semibold"
          >
            <option value="member">{t('sso.roleMember')}</option>
            <option value="guest">{t('sso.roleGuest')}</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-[11px] cursor-pointer">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={!verifiedCount} data-testid="admin-sso-enabled" />
          <span>{verifiedCount ? t('sso.enable') : t('sso.enableNeedsDomain')}</span>
        </label>
        <label className="flex items-start gap-2 text-[11px] cursor-pointer">
          <input type="checkbox" checked={enforce} onChange={(e) => setEnforce(e.target.checked)} disabled={!enabled} className="mt-0.5" />
          <span>{t('sso.enforce')}</span>
        </label>
      </div>

      {scim && (
        <div className="space-y-2 rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }} data-testid="admin-scim-section">
          <div className="text-[11px] font-semibold">{t('scim.title')}</div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {scim.enabled
              ? scim.last_used_at
                ? t('scim.lastUsed', { time: new Date(scim.last_used_at).toLocaleString() })
                : t('scim.neverUsed')
              : t('scim.off')}
          </div>
          <div className="flex items-center gap-1.5 text-[11px]">
            <code className="flex-1 rounded px-2 py-1 font-mono break-all" style={{ background: 'var(--bg-subtle)' }}>
              {scim.base_url}
            </code>
            <button type="button" onClick={() => copy(scim.base_url)} title={t('sso.copy')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
              <Copy className="w-3.5 h-3.5" />
            </button>
          </div>
          {scimToken && (
            <div className="space-y-1 text-[11px]">
              <div className="font-semibold text-[#B45309]">{t('scim.tokenOnce')}</div>
              <div className="flex items-center gap-1.5">
                <code className="flex-1 rounded px-2 py-1 font-mono break-all" style={{ background: 'var(--bg-subtle)' }} data-testid="admin-scim-token">
                  {scimToken}
                </code>
                <button type="button" onClick={() => copy(scimToken)} title={t('sso.copy')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2">
            {scim.enabled && (
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void revokeScimToken()}
                className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('scim.revoke')}
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void createScimToken()}
              data-testid="admin-scim-create"
              className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {scim.enabled ? t('scim.rotate') : t('scim.create')}
            </button>
          </div>
        </div>
      )}

      {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}

      <div className="flex justify-end gap-2">
        {data?.config && (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => {
              if (window.confirm(t('sso.removeConfirm'))) void run('delete', () => api.adminDeleteSso(), t('sso.removed'));
            }}
            className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {t('sso.remove')}
          </button>
        )}
        <button
          type="button"
          disabled={Boolean(busy) || !issuer.trim() || !clientId.trim()}
          onClick={() =>
            run(
              'save',
              () =>
                api.adminSaveSso({
                  issuer: issuer.trim(),
                  client_id: clientId.trim(),
                  ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
                  default_role: defaultRole,
                  enabled,
                  enforce: enabled && enforce,
                }),
              t('sso.saved'),
            )
          }
          data-testid="admin-sso-save"
          className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
        >
          {busy === 'save' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {t('sso.save')}
        </button>
      </div>
    </div>
  );
};
