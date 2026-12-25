import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Cloud,
  CreditCard,
  Flame,
  HardDrive,
  Laptop,
  Megaphone,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Video,
  Wrench,
} from 'lucide-react';
import { api, formatBytes, formatDateShort, formatTimeShort, formatVnd } from '../../api';
import type { ChatAdItem, MeshTopology, OrgDiagnosticsPayload, PlatformOverviewPayload, SupportTicketItem } from '../../types';

interface AdminPlatformOpsSectionProps {
  onNotice: (msg: string) => void;
}

export const AdminPlatformOpsSection: React.FC<AdminPlatformOpsSectionProps> = ({ onNotice }) => {
  const { t } = useTranslation('adminPlatformOps');
  const [overview, setOverview] = useState<PlatformOverviewPayload | null>(null);
  const [selectedOrgId, setSelectedOrgId] = useState<string>('org-ekotech');
  const [orgMesh, setOrgMesh] = useState<(MeshTopology & { organization?: { id: string; name: string; org_code: string; plan: string } }) | null>(null);
  const [diagnostics, setDiagnostics] = useState<OrgDiagnosticsPayload | null>(null);
  const [diagnosticsLocked, setDiagnosticsLocked] = useState(false);
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [otpEmail, setOtpEmail] = useState('');
  const [otpNote, setOtpNote] = useState('');
  const [otpResult, setOtpResult] = useState<{ user_email: string; expires_in_sec: number } | null>(null);
  const [statusDraft, setStatusDraft] = useState<'active' | 'suspended'>('active');
  const [maxUsersDraft, setMaxUsersDraft] = useState(50);
  const [noticeDraft, setNoticeDraft] = useState('');
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  // R2 Config Drawer for selected Org
  const [r2Open, setR2Open] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [bucket, setBucket] = useState('ekoflow-edge-buffer');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [quotaGb, setQuotaGb] = useState(50);
  const [thresholdPct, setThresholdPct] = useState(80);
  const [ttlHours, setTtlHours] = useState(24);
  const [webMode, setWebMode] = useState<'read_only_redirect' | 'allow_web_cache'>('read_only_redirect');

  // R16: Billing Settings, Invoices & Sponsored Chat Ads
  const [billingOps, setBillingOps] = useState<any>(null);
  const [bankBinDraft, setBankBinDraft] = useState('970422');
  const [bankNameDraft, setBankNameDraft] = useState('MB Bank');
  const [accountNoDraft, setAccountNoDraft] = useState('0988868686');
  const [accountHolderDraft, setAccountHolderDraft] = useState('CONG TY TNHH EKOTECH AGENCY');
  const [usdVndDraft, setUsdVndDraft] = useState(25500);
  const [adTitle, setAdTitle] = useState('');
  const [adSubtitle, setAdSubtitle] = useState('');
  const [adBadge, setAdBadge] = useState(() => t('ads.defaultBadge'));
  const [adCtaLabel, setAdCtaLabel] = useState(() => t('ads.defaultCta'));

  // R17: Global Default WebRTC TURN / SFU Settings (Managed exclusively by EkoTech Ops)
  const [rtcTurnUrl, setRtcTurnUrl] = useState('');
  const [rtcTurnUser, setRtcTurnUser] = useState('');
  const [rtcTurnPass, setRtcTurnPass] = useState('');
  const [rtcHasTurnPass, setRtcHasTurnPass] = useState(false);
  const [rtcLivekitUrl, setRtcLivekitUrl] = useState('');
  const [rtcLivekitKey, setRtcLivekitKey] = useState('');
  const [rtcLivekitSecret, setRtcLivekitSecret] = useState('');
  const [rtcHasLivekitSecret, setRtcHasLivekitSecret] = useState(false);

  // R18: Global 1-Click Mail OAuth2 Credentials (Google & Microsoft)
  const [opsOAuthApps, setOpsOAuthApps] = useState<Record<string, any>>({});
  const [gOAuthClientId, setGOAuthClientId] = useState('');
  const [gOAuthSecret, setGOAuthSecret] = useState('');
  const [mOAuthClientId, setMOAuthClientId] = useState('');
  const [mOAuthSecret, setMOAuthSecret] = useState('');
  const [mOAuthTenant, setMOAuthTenant] = useState('common');

  // R19: Plug-and-Play Infrastructure Readiness Monitor
  const [infraReadiness, setInfraReadiness] = useState<any | null>(null);

  async function loadOverview(keepOrgId?: string) {
    setLoading(true);
    try {
      const [ov, tRes, bOps, rtcGlobal, oauthRes, infraRes] = await Promise.all([
        api.platformOverview(),
        api.platformSupportTickets().catch(() => ({ tickets: [] })),
        api.platformBillingOverview().catch(() => null),
        api.platformGetRtcConfig().catch(() => null),
        api.platformGetMailOAuthApps().catch(() => ({ apps: {} })),
        api.platformGetInfraReadiness().catch(() => null),
      ]);
      setOverview(ov);
      if (infraRes) setInfraReadiness(infraRes);
      setTickets(Array.isArray(tRes?.tickets) ? tRes.tickets : []);
      if (oauthRes?.apps) {
        const oauthMap: Record<string, any> = oauthRes.apps;
        setOpsOAuthApps(oauthMap);
        if (oauthMap.google?.client_id) setGOAuthClientId(oauthMap.google.client_id);
        if (oauthMap.microsoft?.client_id) setMOAuthClientId(oauthMap.microsoft.client_id);
        if (oauthMap.microsoft?.tenant_id) setMOAuthTenant(oauthMap.microsoft.tenant_id);
      }
      if (rtcGlobal) {
        setRtcTurnUrl(rtcGlobal.turn_url || '');
        setRtcTurnUser(rtcGlobal.turn_user || '');
        setRtcHasTurnPass(Boolean(rtcGlobal.has_turn_pass));
        setRtcLivekitUrl(rtcGlobal.livekit_url || '');
        setRtcLivekitKey(rtcGlobal.livekit_api_key || '');
        setRtcHasLivekitSecret(Boolean(rtcGlobal.has_livekit_api_secret));
        setRtcLivekitSecret('');
        setRtcTurnPass('');
      }
      if (bOps) {
        setBillingOps(bOps);
        if (bOps.settings) {
          setBankBinDraft(bOps.settings.bank_bin || '970422');
          setBankNameDraft(bOps.settings.bank_name || 'MB Bank');
          setAccountNoDraft(bOps.settings.account_no || '0988868686');
          setAccountHolderDraft(bOps.settings.account_name || 'CONG TY TNHH EKOTECH AGENCY');
          setUsdVndDraft(Number(bOps.settings.usd_vnd_rate || 25500));
        }
      }
      const targetOrg =
        keepOrgId && ov.organizations.some((o) => o.id === keepOrgId)
          ? keepOrgId
          : ov.organizations[0]?.id || 'org-ekotech';
      setSelectedOrgId(targetOrg);
      await loadOrgMesh(targetOrg, ov.organizations);
    } catch (err: any) {
      onNotice(err?.message || t('errors.loadPlatform'));
    } finally {
      setLoading(false);
    }
  }

  async function loadOrgMesh(orgId: string, knownOrgs?: PlatformOverviewPayload['organizations']) {
    try {
      const [topo, diagRes] = await Promise.all([
        api.platformOrgMesh(orgId),
        api.platformOrgDiagnostics(orgId).then(
          (d) => ({ diag: d as OrgDiagnosticsPayload | null, locked: false }),
          (err: any) => ({
            diag: null as OrgDiagnosticsPayload | null,
            locked: Boolean(
              err?.status === 403 ||
                String(err?.code || '') === 'SUPPORT_ACCESS_REQUIRED' ||
                /SUPPORT_ACCESS_REQUIRED/.test(String(err?.message || '')),
            ),
          }),
        ),
      ]);
      const diag = diagRes.diag;
      setOrgMesh(topo);
      setDiagnostics(diag);
      setDiagnosticsLocked(diagRes.locked);
      const summaryRow = (knownOrgs || overview?.organizations || []).find((o) => o.id === orgId);
      if (diag) {
        setStatusDraft(diag.status || 'active');
        setMaxUsersDraft(diag.max_users || 50);
        setNoticeDraft(diag.support_notice || '');
      } else if (summaryRow) {
        setStatusDraft(summaryRow.status || 'active');
        setMaxUsersDraft(summaryRow.max_users || 50);
      }
      setOtpResult(null);
      if (topo.r2Config) {
        setAccountId(topo.r2Config.account_id || '');
        setBucket(topo.r2Config.bucket || 'ekoflow-edge-buffer');
        setAccessKeyId(topo.r2Config.access_key_id || '');
        setQuotaGb(Math.round((topo.r2Config.quota_bytes || 10 * 1024 * 1024 * 1024) / (1024 * 1024 * 1024)));
        setThresholdPct(topo.r2Config.evict_threshold_pct || 80);
        setTtlHours(topo.r2Config.buffer_ttl_hours || 24);
        setWebMode(topo.r2Config.web_storage_mode || 'read_only_redirect');
      }
    } catch (err: any) {
      onNotice(err?.message || t('errors.loadOrgMesh'));
    }
  }

  useEffect(() => {
    loadOverview();
  }, []);

  async function selectOrg(orgId: string) {
    setSelectedOrgId(orgId);
    setR2Open(false);
    await loadOrgMesh(orgId);
  }

  async function handleSaveR2(e: React.FormEvent) {
    e.preventDefault();
    setBusy('r2-save');
    try {
      await api.platformSaveR2Config(selectedOrgId, {
        account_id: accountId.trim(),
        bucket: bucket.trim(),
        access_key_id: accessKeyId.trim(),
        secret_access_key: secretKey.trim() || undefined,
        buffer_ttl_hours: Number(ttlHours) || 24,
        quota_gb: Number(quotaGb) || 50,
        evict_threshold_pct: Number(thresholdPct) || 80,
        adaptive_redundancy: true,
        web_storage_mode: webMode,
        enabled: true,
      });
      setSecretKey('');
      setR2Open(false);
      await loadOverview(selectedOrgId);
      onNotice(t('r2.savedNotice', { name: orgMesh?.organization?.name || selectedOrgId }));
    } catch (err: any) {
      onNotice(err?.message || t('r2.saveError'));
    } finally {
      setBusy(null);
    }
  }

  if (loading && !overview) {
    return (
      <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        {t('loading')}
      </div>
    );
  }

  const orgs = overview?.organizations || [];
  const totals = overview?.totals;
  const stats = overview?.cloudStats;
  const serverStatus = overview?.server_status;
  const selectedOrg = orgs.find((o) => o.id === selectedOrgId) || null;
  const nodes = orgMesh?.nodes || [];
  const manifests = orgMesh?.manifests || [];
  const repairLogs = orgMesh?.repairLogs || [];
  const summary = orgMesh?.summary;

  return (
    <div className="space-y-5 max-w-6xl text-xs" data-testid="platform-ops-console">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-lg font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {t('header.title')}
            </h1>
            <span className="px-2 py-0.5 rounded-[4px] bg-[#0052FF]/12 text-[#0052FF] text-[10.5px] font-bold">
              {t('header.badge')}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="platform-backup-btn"
            disabled={Boolean(busy)}
            onClick={async () => {
              setBusy('backup');
              try {
                const res = await api.platformBackupNow();
                onNotice(t('header.backupSuccess', { fileName: res.file_name, size: formatBytes(res.size_bytes) }));
              } catch (err: any) {
                onNotice(err?.message || t('header.backupError'));
              } finally {
                setBusy(null);
              }
            }}
            className="studio-btn-primary px-3 py-1.5 rounded-[6px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <HardDrive className="w-3.5 h-3.5" /> {t('header.backupNow')}
          </button>
          <button
            type="button"
            onClick={() => loadOverview(selectedOrgId)}
            disabled={Boolean(busy)}
            className="px-3 py-1.5 rounded-[6px] border font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> {t('header.refreshAll')}
          </button>
        </div>
      </div>

      {/* 4 Global Platform KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="studio-card rounded-xl p-4 space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
            <Building2 className="w-3.5 h-3.5 text-[#0052FF]" /> {t('kpis.orgsTitle')}
          </div>
          <div className="text-xl font-extrabold font-num">{totals?.total_orgs ?? orgs.length}</div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('kpis.activeAccounts', { count: totals?.total_users ?? 0 })}
          </div>
        </div>

        <div className="studio-card rounded-xl p-4 space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
            <Cloud className="w-3.5 h-3.5 text-[#C97A16]" /> {t('kpis.r2Title')}
          </div>
          <div className="text-xl font-extrabold font-num">{formatBytes(totals?.total_r2_buffered_bytes || 0)}</div>
        </div>

        <div className="studio-card rounded-xl p-4 space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
            <Laptop className="w-3.5 h-3.5 text-[#0F9D76]" /> {t('kpis.meshTitle')}
          </div>
          <div className="text-xl font-extrabold font-num">{formatBytes(totals?.total_device_pool_bytes || 0)}</div>
        </div>

        <div className="studio-card rounded-xl p-4 space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
            <Activity className="w-3.5 h-3.5 text-[#0F9D76]" /> {t('kpis.r2CostTitle')}
          </div>
          <div className="text-xl font-extrabold font-num text-[#0F9D76]">
            ~${totals?.total_estimated_monthly_r2_cost_usd ?? 0}
          </div>
        </div>
      </div>

      {/* Pilot Host Server Health Strip (uptime, RAM, disk, last backup) */}
      {serverStatus && (
        <div
          className="studio-card rounded-xl p-3.5 grid grid-cols-2 lg:grid-cols-5 gap-3 text-[11px]"
          data-testid="platform-server-status"
        >
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-[#0052FF] shrink-0" />
            <div>
              <div style={{ color: 'var(--text-muted)' }}>{t('serverStatus.uptimeLabel')}</div>
              <div className="font-bold text-xs font-num">
                {serverStatus.uptime_sec >= 3600
                  ? t('serverStatus.uptimeHours', { hours: (serverStatus.uptime_sec / 3600).toFixed(1) })
                  : t('serverStatus.uptimeMinutes', { minutes: Math.max(1, Math.round(serverStatus.uptime_sec / 60)) })}
              </div>
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)' }}>{t('serverStatus.ramLabel')}</div>
            <div className="font-bold text-xs font-num">{serverStatus.memory_mb} MB</div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)' }}>{t('serverStatus.diskLabel')}</div>
            <div className={`font-bold text-xs font-num ${(serverStatus.disk?.free_pct ?? 100) < 15 ? 'text-[#DC2626]' : ''}`}>
              {serverStatus.disk
                ? `${formatBytes(serverStatus.disk.free_bytes)} (${serverStatus.disk.free_pct}%)`
                : t('serverStatus.unknown')}
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)' }}>{t('serverStatus.lastBackupLabel')}</div>
            <div className="font-bold text-xs font-num truncate">
              {serverStatus.last_backup
                ? `${serverStatus.last_backup.status === 'ok' ? 'OK' : serverStatus.last_backup.status} · ${formatBytes(serverStatus.last_backup.size_bytes || 0)}`
                : t('serverStatus.noBackup')}
            </div>
          </div>
          <div data-testid="platform-offsite-backup">
            <div style={{ color: 'var(--text-muted)' }}>{t('serverStatus.offsiteLabel')}</div>
            <div
              className={`font-bold text-xs truncate ${
                serverStatus.offsite_backup?.last_run?.status === 'failed' || (serverStatus.offsite_backup?.configured && !serverStatus.offsite_backup?.encryption_key_set)
                  ? 'text-[#DC2626]'
                  : ''
              }`}
              title={serverStatus.offsite_backup?.destination || ''}
            >
              {!serverStatus.offsite_backup?.configured
                ? t('serverStatus.offsiteOff')
                : !serverStatus.offsite_backup.encryption_key_set
                ? t('serverStatus.offsiteNoKey')
                : serverStatus.offsite_backup.last_run
                ? `${serverStatus.offsite_backup.last_run.status === 'ok' ? 'OK' : t('serverStatus.offsiteFailed')} · ${new Date(serverStatus.offsite_backup.last_run.started_at).toLocaleString()}`
                : t('serverStatus.offsiteNever')}
            </div>
          </div>
        </div>
      )}

      {/* Hosted Organizations / Brands Selector Table */}
      <div className="studio-card rounded-xl overflow-hidden" data-testid="platform-orgs-table">
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="font-bold text-[13px]">{t('orgsTable.title', { count: orgs.length })}</div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <tr>
                <th className="py-2 px-4 font-bold">{t('orgsTable.colName')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colCode')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colPlan')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colMembers')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colStorage')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colR2Quota')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colMeshDevices')}</th>
                <th className="py-2 px-3 font-bold">{t('orgsTable.colMode')}</th>
                <th className="py-2 px-4 font-bold">{t('orgsTable.colDurability')}</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {orgs.map((o) => {
                const selected = o.id === selectedOrgId;
                return (
                  <tr
                    key={o.id}
                    data-testid={`platform-org-row-${o.id}`}
                    onClick={() => selectOrg(o.id)}
                    className={`cursor-pointer transition ${selected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'}`}
                  >
                    <td className="py-2.5 px-4 font-bold">
                      <span>{o.name}</span>
                      {o.is_distributor && (
                        <span className="ml-2 px-1.5 py-0.5 rounded-[4px] bg-[#0052FF] text-white text-[9.5px] font-bold">
                          {t('orgsTable.distributorBadge')}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">{o.org_code}</td>
                    <td className="py-2.5 px-3 uppercase font-mono text-[10.5px]">{o.plan}</td>
                    <td className="py-2.5 px-3 font-num">{o.members_count}</td>
                    <td className="py-2.5 px-3 font-num">
                      {formatBytes(o.storage_used_bytes || 0)} / {formatBytes(o.storage_quota_bytes || 0)}
                    </td>
                    <td className="py-2.5 px-3 font-num">
                      {formatBytes(o.r2_buffered_bytes)} / {formatBytes(o.r2_quota_bytes)} ({o.r2_usage_pct}%)
                    </td>
                    <td className="py-2.5 px-3 font-num">
                      {t('orgsTable.nodesOnline', { desktop: o.desktop_nodes_online, mobile: o.mobile_nodes_online })}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-[10.5px]">
                      {o.adaptive_scheme === 'rs42' ? 'RS(4,2) 150%' : 'RS(2,2) 200%'}
                    </td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`inline-block whitespace-nowrap px-2 py-0.5 rounded-[4px] text-[10.5px] font-semibold ${
                          o.critical_manifests > 0
                            ? 'bg-red-500/15 text-[#DC2626]'
                            : o.degraded_manifests > 0
                            ? 'bg-amber-500/15 text-[#C97A16]'
                            : 'bg-emerald-500/15 text-[#0F9D76]'
                        }`}
                      >
                        {t('orgsTable.healthyManifests', { healthy: o.healthy_manifests, total: o.manifests_count })}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Org Infra Controls */}
      {orgMesh && (
        <div className="studio-card rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0052FF]" />
                <span>{t('mesh.title', { name: orgMesh.organization?.name || selectedOrgId })}</span>
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('mesh.bucketLabel')} <b>{orgMesh.r2Config?.bucket}</b> · {t('mesh.lruThreshold', { pct: orgMesh.r2Config?.evict_threshold_pct })} ·{' '}
                {t('mesh.ttlHours', { hours: orgMesh.r2Config?.buffer_ttl_hours })} · {t('mesh.modeLabel')}{' '}
                <b>{summary?.adaptiveScheme === 'rs42' ? 'RS(4,2) · k=4/n=6' : 'RS(2,2) · k=2/n=4'}</b>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="platform-heal-btn"
                disabled={Boolean(busy)}
                onClick={async () => {
                  setBusy('heal');
                  try {
                    const res = await api.platformHealMesh(selectedOrgId);
                    await loadOverview(selectedOrgId);
                    onNotice(t('mesh.healSuccess', { checked: res.manifests_checked, regenerated: res.shards_regenerated }));
                  } finally {
                    setBusy(null);
                  }
                }}
                className="px-3 py-1.5 rounded-[6px] border font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Wrench className={`w-3.5 h-3.5 text-[#0F9D76] ${busy === 'heal' ? 'animate-spin' : ''}`} />
                {t('mesh.healBtn')}
              </button>

              <button
                type="button"
                data-testid="platform-audit-btn"
                disabled={Boolean(busy)}
                onClick={async () => {
                  setBusy('audit');
                  try {
                    const res = await api.platformAuditProof(selectedOrgId);
                    await loadOverview(selectedOrgId);
                    onNotice(t('mesh.auditSuccess', { verified: res.verified_shards, corrupted: res.corrupted_shards, regenerated: res.shards_regenerated }));
                  } finally {
                    setBusy(null);
                  }
                }}
                className="px-3 py-1.5 rounded-[6px] border font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Activity className="w-3.5 h-3.5 text-[#0052FF]" />
                {t('mesh.auditBtn')}
              </button>

              <button
                type="button"
                data-testid="platform-evict-btn"
                disabled={Boolean(busy)}
                onClick={async () => {
                  setBusy('evict');
                  try {
                    const res = await api.platformEvictR2(selectedOrgId, false);
                    await loadOverview(selectedOrgId);
                    onNotice(t('mesh.evictSuccess', { count: res.evicted_manifests, size: formatBytes(res.freed_bytes) }));
                  } finally {
                    setBusy(null);
                  }
                }}
                className="px-3 py-1.5 rounded-[6px] border font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy === 'evict' ? 'animate-spin' : ''}`} />
                {t('mesh.evictBtn')}
              </button>

              <button
                type="button"
                data-testid="platform-r2-config-btn"
                onClick={() => setR2Open((v) => !v)}
                className="studio-btn-primary px-3 py-1.5 rounded-[6px] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Cloud className="w-3.5 h-3.5" />
                {t('mesh.configR2Btn')}
              </button>
            </div>
          </div>

          {/* Cloudflare R2 Config Drawer */}
          {r2Open && (
            <form onSubmit={handleSaveR2} className="rounded-xl p-4 space-y-3 border bg-amber-500/5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-bold text-sm">{t('r2.drawerTitle', { name: orgMesh.organization?.name || '' })}</div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                <input value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder={t('r2.accountIdPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <input value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder={t('r2.bucketPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <input type="number" min={1} max={5000} value={quotaGb} onChange={(e) => setQuotaGb(Number(e.target.value))} placeholder={t('r2.quotaGbPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <input type="number" min={20} max={98} value={thresholdPct} onChange={(e) => setThresholdPct(Number(e.target.value))} placeholder={t('r2.thresholdPctPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <input value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} placeholder={t('r2.accessKeyPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <input type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} placeholder={orgMesh.r2Config?.has_secret ? t('r2.secretSavedPlaceholder') : t('r2.secretPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <input type="number" min={1} max={720} value={ttlHours} onChange={(e) => setTtlHours(Number(e.target.value))} placeholder={t('r2.ttlHoursPlaceholder')} className="studio-input rounded-[6px] px-3 py-1.5 text-xs" />
                <select value={webMode} onChange={(e) => setWebMode(e.target.value as any)} className="studio-input rounded-[6px] px-3 py-1.5 text-xs">
                  <option value="read_only_redirect">{t('r2.webModeRedirect')}</option>
                  <option value="allow_web_cache">{t('r2.webModeAllowCache')}</option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setR2Open(false)} className="px-3 py-1.5 rounded-[6px] border text-xs cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>{t('r2.closeBtn')}</button>
                <button type="submit" disabled={busy === 'r2-save'} className="studio-btn-primary px-4 py-1.5 rounded-[6px] text-xs cursor-pointer">{t('r2.saveBtn')}</button>
              </div>
            </form>
          )}

          {/* Raw Infrastructure Nodes + Shards Matrix */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {nodes.map((n) => (
              <div key={n.id} className="rounded-lg border p-3 space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold truncate flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-[#0052FF]" /> {n.device_name}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold ${n.status === 'online' ? 'bg-emerald-500/15 text-[#0F9D76]' : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)]'}`}>
                    {n.platform} · {n.status}
                  </span>
                </div>
                <div className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                  {formatBytes(n.used_bytes)} / {formatBytes(n.allocated_bytes)} · {n.endpoint_hint || '-'}
                </div>
              </div>
            ))}
          </div>

          {/* Shards Manifests */}
          {manifests.length > 0 && (
            <div className="overflow-x-auto border rounded-lg" style={{ borderColor: 'var(--border-subtle)' }}>
              <table className="w-full text-left text-xs">
                <thead className="border-b" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                  <tr>
                    <th className="py-2 px-3 font-bold">{t('manifests.colFile')}</th>
                    <th className="py-2 px-3 font-bold">{t('manifests.colEncoding')}</th>
                    <th className="py-2 px-3 font-bold">{t('manifests.colDurability')}</th>
                    <th className="py-2 px-3 font-bold">{t('manifests.colR2Tier')}</th>
                    <th className="py-2 px-3 text-right font-bold">{t('manifests.colOps')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {manifests.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2 px-3 font-semibold">{m.file_name} ({formatBytes(m.original_size)})</td>
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] font-mono text-[10px] font-bold">
                            {m.redundancy_mode === 'rs42' ? 'RS(4,2)' : 'RS(2,2)'}
                          </span>
                          {(m.shards || []).map((s) => (
                            <span key={s.role} className="px-1.5 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] font-mono text-[10px] font-bold">
                              {s.role}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
                          {m.health_status === 'critical' ? <AlertTriangle className="w-3 h-3 text-[#DC2626]" /> : <CheckCircle2 className="w-3 h-3 text-[#0F9D76]" />}
                          {t('manifests.shardStatus', { live: m.live_shards ?? m.n_total, total: m.n_total, users: m.distinct_users ?? 1 })}
                        </span>
                      </td>
                      <td className="py-2 px-3">
                        <span className="px-2 py-0.5 rounded-[4px] bg-emerald-500/12 text-[#0F9D76] text-[10.5px] font-semibold">
                          {m.r2_buffer_status === 'buffered' ? t('manifests.tierHot') : t('manifests.tierCold')}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        {m.r2_buffer_status !== 'buffered' && (
                          <button
                            type="button"
                            onClick={async () => {
                              setBusy(`hyd-${m.id}`);
                              try {
                                await api.platformHydrateManifest(selectedOrgId, m.id);
                                await loadOverview(selectedOrgId);
                                onNotice(t('manifests.hydrateSuccess', { fileName: m.file_name }));
                              } finally {
                                setBusy(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] bg-amber-500/12 text-[#C97A16] font-semibold cursor-pointer"
                          >
                            <Flame className="w-3 h-3" /> {t('manifests.hydrateBtn')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {repairLogs.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-bold text-[12px]">{t('repairLogs.title')}</div>
              {repairLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <span>
                    <b>{log.action === 'proof_of_storage' ? t('repairLogs.actionAudit') : t('repairLogs.actionHeal')}</b> ·{' '}
                    {t('repairLogs.summary', { checked: log.manifests_checked, healed: log.manifests_healed, shards: log.shards_regenerated })}
                  </span>
                  <span className="font-num">{formatDateShort(log.created_at)} {formatTimeShort(log.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Selected Org 1-Laptop Diagnostics & Consented Support Console */}
      {(diagnostics || diagnosticsLocked || selectedOrg) && (
        <div className="studio-card rounded-xl p-4 space-y-4" data-testid="platform-ops-diagnostics">
          {diagnostics ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-extrabold flex items-center gap-2">
                    <Activity className="w-4 h-4 text-[#0052FF]" />
                    <span>{t('diagnostics.title', { name: diagnostics.name })}</span>
                    <span
                      className={`px-2 py-0.5 rounded-[4px] text-[10px] font-bold ${
                        diagnostics.support_access_active
                          ? 'bg-emerald-500/15 text-[#0F9D76]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                      }`}
                    >
                      {diagnostics.support_access_active ? t('diagnostics.supportAccessActive') : t('diagnostics.zeroKnowledge')}
                    </span>
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="platform-rebuild-fts-btn"
                    disabled={Boolean(busy)}
                    onClick={async () => {
                      setBusy('fts');
                      try {
                        await api.platformRebuildFts(selectedOrgId);
                        await loadOrgMesh(selectedOrgId);
                        onNotice(t('diagnostics.ftsSuccess'));
                      } finally {
                        setBusy(null);
                      }
                    }}
                    className="px-3 py-1.5 rounded-[6px] border font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {diagnostics.fts_drift ? t('diagnostics.rebuildFtsDrift') : t('diagnostics.rebuildFts')}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-[11px]">
                <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>{t('diagnostics.metricUsers')}</div>
                  <div className="font-bold text-sm font-num">
                    {diagnostics.active_users}/{diagnostics.max_users}
                  </div>
                </div>
                <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>{t('diagnostics.metricNodes')}</div>
                  <div className="font-bold text-sm font-num">
                    {diagnostics.desktop_nodes_online} · {diagnostics.mobile_nodes_online}
                  </div>
                </div>
                <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>{t('diagnostics.metricMail')}</div>
                  <div className="font-bold text-sm font-num">
                    {t('diagnostics.mailBoxes', { count: diagnostics.mail_accounts_total })} ·{' '}
                    <span className={diagnostics.mail_error_count > 0 ? 'text-[#DC2626]' : 'text-[#0F9D76]'}>
                      {t('diagnostics.mailErrors', { count: diagnostics.mail_error_count })}
                    </span>
                  </div>
                </div>
                <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>{t('diagnostics.metricWebhookFts')}</div>
                  <div className="font-bold text-sm font-num">
                    {t('diagnostics.webhookErrors', { count: diagnostics.failed_webhooks_count })} · {diagnostics.fts_drift ? t('diagnostics.ftsDrift') : t('diagnostics.ftsSynced')}
                  </div>
                </div>
                <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>{t('diagnostics.metricOpenTickets')}</div>
                  <div className="font-bold text-sm font-num">{diagnostics.open_tickets_count}</div>
                </div>
              </div>
            </>
          ) : (
            <div
              data-testid="platform-diagnostics-locked"
              className="rounded-lg border border-amber-500/35 bg-amber-500/8 p-3 text-xs space-y-1"
            >
              <div className="font-bold text-[#B45309]">{t('diagnostics.lockedTitle', { name: selectedOrg?.name || selectedOrgId })}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('diagnostics.lockedDesc')}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
            {/* Lifecycle & Quota Control */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy('lifecycle');
                try {
                  const updated = await api.platformUpdateOrgLifecycle(selectedOrgId, {
                    status: statusDraft,
                    max_users: Number(maxUsersDraft) || 50,
                    support_notice: noticeDraft.trim(),
                  });
                  setDiagnostics(updated);
                  await loadOverview(selectedOrgId);
                  onNotice(t('lifecycle.saveSuccess', { name: updated?.name || selectedOrg?.name || selectedOrgId }));
                } finally {
                  setBusy(null);
                }
              }}
              className="rounded-lg border p-3 space-y-2"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-bold">{t('lifecycle.title')}</div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value as 'active' | 'suspended')}
                  className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs"
                >
                  <option value="active">{t('lifecycle.statusActive')}</option>
                  <option value="suspended">{t('lifecycle.statusSuspended')}</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={maxUsersDraft}
                  onChange={(e) => setMaxUsersDraft(Number(e.target.value))}
                  placeholder={t('lifecycle.maxUsersPlaceholder')}
                  className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs font-num"
                />
              </div>
              <div className="flex gap-2">
                <input
                  value={noticeDraft}
                  onChange={(e) => setNoticeDraft(e.target.value)}
                  placeholder={t('lifecycle.noticePlaceholder')}
                  className="studio-input flex-1 rounded-[6px] px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={Boolean(busy)}
                  data-testid="platform-lifecycle-save-btn"
                  className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs cursor-pointer disabled:opacity-60"
                >
                  {t('lifecycle.saveBtn')}
                </button>
              </div>
            </form>

            {/* Send Verified Admin OTP Sign-In Link (No direct password reset) */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy('send-otp');
                try {
                  const res = await api.platformSendAdminOtp(selectedOrgId, {
                    email: otpEmail.trim() || undefined,
                    note: otpNote.trim() || undefined,
                  });
                  setOtpResult({ user_email: res.user_email, expires_in_sec: res.expires_in_sec });
                  setOtpNote('');
                  onNotice(t('sendOtp.success', { email: res.user_email }));
                } catch (err: any) {
                  onNotice(err?.message || t('sendOtp.error'));
                } finally {
                  setBusy(null);
                }
              }}
              className="rounded-lg border p-3 space-y-2"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-bold">{t('sendOtp.title')}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="email"
                  value={otpEmail}
                  onChange={(e) => setOtpEmail(e.target.value)}
                  placeholder={t('sendOtp.emailPlaceholder')}
                  className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs"
                />
                <div className="flex gap-2">
                  <input
                    value={otpNote}
                    onChange={(e) => setOtpNote(e.target.value)}
                    placeholder={t('sendOtp.notePlaceholder')}
                    className="studio-input flex-1 rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={Boolean(busy)}
                    data-testid="platform-send-admin-otp-btn"
                    className="studio-btn-primary px-3 py-1.5 rounded-[6px] font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {t('sendOtp.submitBtn')}
                  </button>
                </div>
              </div>
              {otpResult && (
                <div
                  data-testid="platform-send-otp-result"
                  className="rounded-md bg-emerald-500/12 text-[#0F9D76] px-2.5 py-1.5 text-[11px]"
                >
                  {t('sendOtp.sentNotice', { email: otpResult.user_email })}
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* Startup Support Tickets Queue */}
      <div className="studio-card rounded-xl p-4 space-y-3" data-testid="platform-ops-tickets">
        <div className="flex items-center justify-between">
          <div className="font-bold text-[13px]">{t('tickets.title', { count: tickets.length })}</div>
        </div>
        {tickets.length === 0 ? (
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('tickets.empty')}
          </div>
        ) : (
          <div className="space-y-2">
            {tickets.slice(0, 12).map((ticket) => (
              <div
                key={ticket.id}
                className="rounded-lg border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold">{ticket.org_name || ticket.org_id}</span>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] font-mono text-[10px]">{ticket.category}</span>
                    {ticket.grant_support_access && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-[#0F9D76] text-[10px] font-semibold">
                        {t('tickets.accessGranted')}
                      </span>
                    )}
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        ticket.status === 'resolved' ? 'bg-emerald-500/15 text-[#0F9D76]' : 'bg-amber-500/15 text-[#C97A16]'
                      }`}
                    >
                      {ticket.status}
                    </span>
                  </div>
                  <div className="font-semibold text-xs">{ticket.title}</div>
                  {ticket.description && <div style={{ color: 'var(--text-muted)' }}>{ticket.description}</div>}
                </div>
                {ticket.status !== 'resolved' && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      value={resolveNotes[ticket.id] || ''}
                      onChange={(e) => setResolveNotes((prev) => ({ ...prev, [ticket.id]: e.target.value }))}
                      placeholder={t('tickets.resolvePlaceholder')}
                      className="studio-input rounded-[6px] px-2 py-1 text-[11px] w-40"
                    />
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={async () => {
                        setBusy(`tkt-${ticket.id}`);
                        try {
                          await api.platformUpdateSupportTicket(ticket.id, {
                            status: 'resolved',
                            resolution_note: resolveNotes[ticket.id] || t('tickets.defaultResolutionNote'),
                          });
                          await loadOverview(selectedOrgId);
                          onNotice(t('tickets.resolvedNotice', { title: ticket.title }));
                        } finally {
                          setBusy(null);
                        }
                      }}
                      className="studio-btn-primary px-2.5 py-1 rounded-[6px] text-[11px] cursor-pointer"
                    >
                      {t('tickets.resolveBtn')}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* R16: Platform Billing (VietQR Bank + Invoices) & Subtle Chat Sponsored Ads */}
      {billingOps && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4" data-testid="platform-ops-billing-ads">
          {/* Bank & Invoices */}
          <div className="lg:col-span-7 studio-card rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-[13px] flex items-center gap-1.5">
                <CreditCard className="w-4 h-4 text-[#0052FF]" />
                <span>{t('billing.title')}</span>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-num">
                <span className="px-2 py-0.5 rounded bg-[#F0F5FF] text-[#0B1F5C] font-bold">
                  {t('billing.mrrLabel', { amount: Number(billingOps.stats?.estimated_mrr_usd || 0).toFixed(2) })}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/12 text-[#0F9D76] font-bold">
                  {t('billing.paidOrgs', { count: billingOps.stats?.paid_orgs || 0 })}
                </span>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy('save-bank');
                try {
                  await api.platformUpdateBillingSettings({
                    bank_bin: bankBinDraft,
                    bank_name: bankNameDraft,
                    account_no: accountNoDraft,
                    account_name: accountHolderDraft,
                    usd_vnd_rate: usdVndDraft,
                  });
                  await loadOverview(selectedOrgId);
                  onNotice(t('billing.saveSuccess'));
                } finally {
                  setBusy(null);
                }
              }}
              className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]"
            >
              <input value={bankBinDraft} onChange={(e) => setBankBinDraft(e.target.value)} placeholder={t('billing.binPlaceholder')} className="studio-input px-2 py-1.5 rounded-[6px] font-mono" />
              <input value={bankNameDraft} onChange={(e) => setBankNameDraft(e.target.value)} placeholder={t('billing.bankNamePlaceholder')} className="studio-input px-2 py-1.5 rounded-[6px]" />
              <input value={accountNoDraft} onChange={(e) => setAccountNoDraft(e.target.value)} placeholder={t('billing.accountNoPlaceholder')} className="studio-input px-2 py-1.5 rounded-[6px] font-mono" />
              <input value={accountHolderDraft} onChange={(e) => setAccountHolderDraft(e.target.value)} placeholder={t('billing.accountHolderPlaceholder')} className="studio-input px-2 py-1.5 rounded-[6px]" />
              <button type="submit" disabled={Boolean(busy)} className="studio-btn-primary px-2.5 py-1.5 rounded-[6px] font-semibold cursor-pointer">
                {t('billing.saveBtn')}
              </button>
            </form>

            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {(billingOps.invoices || []).slice(0, 8).map((inv: any) => (
                <div
                  key={inv.id}
                  className="rounded-lg border px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <span className="font-mono font-bold">{inv.invoice_code}</span> ·{' '}
                    <span className="font-semibold">{inv.org_name || inv.org_id}</span> ·{' '}
                    <span className="font-num">{t('billing.invoiceSeats', { seats: inv.seats, usd: Number(inv.total_usd).toFixed(2), vnd: formatVnd(inv.total_vnd) })}</span>
                  </div>
                  {inv.status === 'paid' ? (
                    <span className="px-2 py-0.5 rounded bg-emerald-500/12 text-[#0F9D76] font-bold shrink-0">{t('billing.paidBadge')}</span>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={async () => {
                        setBusy(`approve-${inv.id}`);
                        try {
                          await api.platformApproveInvoice(inv.id);
                          await loadOverview(selectedOrgId);
                          onNotice(t('billing.approveSuccess', { code: inv.invoice_code }));
                        } finally {
                          setBusy(null);
                        }
                      }}
                      className="px-2.5 py-1 rounded bg-[#0052FF] text-white font-semibold shrink-0 cursor-pointer"
                    >
                      {t('billing.approveBtn')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Chat Sponsored Ads */}
          <div className="lg:col-span-5 studio-card rounded-xl p-4 space-y-3">
            <div className="font-bold text-[13px] flex items-center gap-1.5">
              <Megaphone className="w-4 h-4 text-[#0052FF]" />
              <span>{t('ads.title', { count: (billingOps.ads || []).length })}</span>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!adTitle.trim()) return;
                setBusy('add-ad');
                try {
                  await api.platformSaveAd({
                    badge: adBadge.trim() || t('ads.defaultBadge'),
                    title: adTitle.trim(),
                    subtitle: adSubtitle.trim() || t('ads.defaultSubtitle'),
                    cta_label: adCtaLabel.trim() || t('ads.defaultCtaMore'),
                    cta_action: 'billing',
                    accent_tone: 'navy',
                  });
                  setAdTitle('');
                  setAdSubtitle('');
                  await loadOverview(selectedOrgId);
                  onNotice(t('ads.addSuccess'));
                } finally {
                  setBusy(null);
                }
              }}
              className="space-y-2 text-[11px]"
            >
              <div className="flex gap-1.5">
                <input value={adBadge} onChange={(e) => setAdBadge(e.target.value)} placeholder={t('ads.badgePlaceholder')} className="studio-input px-2 py-1 rounded-[6px] w-24" />
                <input required value={adTitle} onChange={(e) => setAdTitle(e.target.value)} placeholder={t('ads.titlePlaceholder')} className="studio-input px-2 py-1 rounded-[6px] flex-1" />
              </div>
              <div className="flex gap-1.5">
                <input value={adSubtitle} onChange={(e) => setAdSubtitle(e.target.value)} placeholder={t('ads.subtitlePlaceholder')} className="studio-input px-2 py-1 rounded-[6px] flex-1" />
                <input value={adCtaLabel} onChange={(e) => setAdCtaLabel(e.target.value)} placeholder={t('ads.ctaPlaceholder')} className="studio-input px-2 py-1 rounded-[6px] w-20" />
                <button type="submit" disabled={Boolean(busy)} className="studio-btn-primary px-2.5 py-1 rounded-[6px] font-semibold flex items-center gap-1 cursor-pointer">
                  <Plus className="w-3 h-3" /> {t('ads.addBtn')}
                </button>
              </div>
            </form>
            <div className="space-y-1.5 max-h-36 overflow-y-auto">
              {(billingOps.ads || []).map((ad: ChatAdItem) => (
                <div
                  key={ad.id}
                  className="rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0 truncate">
                    <span className="font-bold text-[#0052FF]">[{ad.badge}]</span> {ad.title}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await api.platformSaveAd({ active: !ad.active }, ad.id);
                        await loadOverview(selectedOrgId);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                        ad.active ? 'bg-emerald-500/12 text-[#0F9D76]' : 'bg-[var(--bg-subtle)]'
                      }`}
                    >
                      {ad.active ? t('ads.activeOn') : t('ads.activeOff')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.platformDeleteAd(ad.id);
                        await loadOverview(selectedOrgId);
                      }}
                      className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Global System WebRTC TURN / SFU Configuration (Cascades to all Startups automatically) */}
      <form
        data-testid="platform-ops-rtc-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy('save-rtc');
          try {
            const res = await api.platformUpdateRtcConfig({
              turn_url: rtcTurnUrl.trim(),
              turn_user: rtcTurnUser.trim(),
              turn_pass: rtcTurnPass.trim() || undefined,
              livekit_url: rtcLivekitUrl.trim(),
              livekit_api_key: rtcLivekitKey.trim(),
              livekit_api_secret: rtcLivekitSecret.trim() || undefined,
            });
            setRtcTurnUrl(res.turn_url || '');
            setRtcTurnUser(res.turn_user || '');
            setRtcHasTurnPass(Boolean(res.has_turn_pass));
            setRtcLivekitUrl(res.livekit_url || '');
            setRtcLivekitKey(res.livekit_api_key || '');
            setRtcHasLivekitSecret(Boolean(res.has_livekit_api_secret));
            setRtcLivekitSecret('');
            setRtcTurnPass('');
            onNotice(t('rtc.saveSuccess'));
          } catch (err: any) {
            onNotice(err?.message || t('rtc.saveError'));
          } finally {
            setBusy(null);
          }
        }}
        className="studio-card rounded-xl p-4 space-y-3 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-bold text-[13px] flex items-center gap-1.5">
            <Video className="w-4 h-4 text-[#0052FF]" />
            <span>{t('rtc.title')}</span>
          </div>
          {rtcHasTurnPass && (
            <span className="px-2 py-0.5 rounded bg-emerald-500/12 text-[#0F9D76] text-[10.5px] font-bold">
              {t('rtc.turnActiveBadge')}
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input
            value={rtcTurnUrl}
            onChange={(e) => setRtcTurnUrl(e.target.value)}
            placeholder="turns:turn.ekotech.io.vn:5349?transport=tcp"
            className="studio-input px-2.5 py-1.5 rounded-[6px] font-mono text-[11px] sm:col-span-2"
          />
          <input
            value={rtcTurnUser}
            onChange={(e) => setRtcTurnUser(e.target.value)}
            placeholder={t('rtc.turnUserPlaceholder')}
            className="studio-input px-2.5 py-1.5 rounded-[6px]"
          />
          <input
            type="password"
            value={rtcTurnPass}
            onChange={(e) => setRtcTurnPass(e.target.value)}
            placeholder={rtcHasTurnPass ? t('rtc.turnPassKeepPlaceholder') : t('rtc.turnPassPlaceholder')}
            className="studio-input px-2.5 py-1.5 rounded-[6px]"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            value={rtcLivekitKey}
            onChange={(e) => setRtcLivekitKey(e.target.value)}
            placeholder={t('rtc.livekitKeyPlaceholder')}
            autoComplete="off"
            className="studio-input px-2.5 py-1.5 rounded-[6px] font-mono text-[11px]"
          />
          <input
            type="password"
            value={rtcLivekitSecret}
            onChange={(e) => setRtcLivekitSecret(e.target.value)}
            placeholder={rtcHasLivekitSecret ? t('rtc.livekitSecretKeepPlaceholder') : t('rtc.livekitSecretPlaceholder')}
            autoComplete="new-password"
            className="studio-input px-2.5 py-1.5 rounded-[6px] font-mono text-[11px]"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <input
            value={rtcLivekitUrl}
            onChange={(e) => setRtcLivekitUrl(e.target.value)}
            placeholder={t('rtc.livekitUrlPlaceholder')}
            className="studio-input px-2.5 py-1.5 rounded-[6px] font-mono text-[11px] flex-1 min-w-[240px]"
          />
          <button
            type="submit"
            disabled={Boolean(busy)}
            className="studio-btn-primary px-3.5 py-1.5 rounded-[6px] font-semibold cursor-pointer"
          >
            {t('rtc.saveBtn')}
          </button>
        </div>
      </form>

      {/* Global 1-Click Email OAuth2 App Credentials (Google & Microsoft managed by EkoTech Ops) */}
      <div data-testid="platform-ops-oauth-card" className="studio-card rounded-xl p-4 space-y-3 text-xs">
        <div>
          <div className="font-bold text-[13px] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#0052FF]" />
            <span>{t('oauth.title')}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy('oauth-google');
              try {
                const res = await api.platformSaveMailOAuthApp('google', {
                  client_id: gOAuthClientId.trim(),
                  client_secret: gOAuthSecret.trim() || undefined,
                  enabled: true,
                });
                setOpsOAuthApps(res.apps || {});
                setGOAuthSecret('');
                onNotice(t('oauth.googleSaveSuccess'));
              } catch (err: any) {
                onNotice(err?.message || t('oauth.googleSaveError'));
              } finally {
                setBusy(null);
              }
            }}
            className="p-3 rounded-lg border space-y-2"
            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
          >
            <div className="flex items-center justify-between font-bold">
              <span>{t('oauth.googleTitle')}</span>
              <span className={`px-2 py-0.5 rounded text-[10px] ${opsOAuthApps.google?.configured ? 'bg-emerald-500/15 text-[#0F9D76]' : 'bg-black/5 text-[var(--text-muted)]'}`}>
                {opsOAuthApps.google?.configured ? t('oauth.statusConfigured') : t('oauth.statusUnconfigured')}
              </span>
            </div>
            <input
              required
              data-testid="ops-oauth-google-client-id"
              value={gOAuthClientId}
              onChange={(e) => setGOAuthClientId(e.target.value)}
              placeholder={t('oauth.googleClientIdPlaceholder')}
              className="studio-input w-full px-2.5 py-1.5 rounded-[6px]"
            />
            <input
              type="password"
              value={gOAuthSecret}
              onChange={(e) => setGOAuthSecret(e.target.value)}
              placeholder={opsOAuthApps.google?.configured ? t('oauth.keepIfEmptyPlaceholder') : t('oauth.googleSecretPlaceholder')}
              className="studio-input w-full px-2.5 py-1.5 rounded-[6px]"
            />
            <button type="submit" disabled={Boolean(busy)} className="studio-btn-primary px-3 py-1.5 rounded-[6px] font-semibold cursor-pointer">
              {t('oauth.saveGoogleBtn')}
            </button>
          </form>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy('oauth-ms');
              try {
                const res = await api.platformSaveMailOAuthApp('microsoft', {
                  client_id: mOAuthClientId.trim(),
                  client_secret: mOAuthSecret.trim() || undefined,
                  tenant_id: mOAuthTenant.trim() || 'common',
                  enabled: true,
                });
                setOpsOAuthApps(res.apps || {});
                setMOAuthSecret('');
                onNotice(t('oauth.msSaveSuccess'));
              } catch (err: any) {
                onNotice(err?.message || t('oauth.msSaveError'));
              } finally {
                setBusy(null);
              }
            }}
            className="p-3 rounded-lg border space-y-2"
            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
          >
            <div className="flex items-center justify-between font-bold">
              <span>{t('oauth.msTitle')}</span>
              <span className={`px-2 py-0.5 rounded text-[10px] ${opsOAuthApps.microsoft?.configured ? 'bg-emerald-500/15 text-[#0F9D76]' : 'bg-black/5 text-[var(--text-muted)]'}`}>
                {opsOAuthApps.microsoft?.configured ? t('oauth.statusConfigured') : t('oauth.statusUnconfigured')}
              </span>
            </div>
            <input
              required
              data-testid="ops-oauth-ms-client-id"
              value={mOAuthClientId}
              onChange={(e) => setMOAuthClientId(e.target.value)}
              placeholder={t('oauth.msClientIdPlaceholder')}
              className="studio-input w-full px-2.5 py-1.5 rounded-[6px]"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="password"
                value={mOAuthSecret}
                onChange={(e) => setMOAuthSecret(e.target.value)}
                placeholder={opsOAuthApps.microsoft?.configured ? t('oauth.keepPlaceholder') : t('oauth.msSecretPlaceholder')}
                className="studio-input w-full px-2.5 py-1.5 rounded-[6px]"
              />
              <input
                value={mOAuthTenant}
                onChange={(e) => setMOAuthTenant(e.target.value)}
                placeholder={t('oauth.msTenantPlaceholder')}
                className="studio-input w-full px-2.5 py-1.5 rounded-[6px]"
              />
            </div>
            <button type="submit" disabled={Boolean(busy)} className="studio-btn-primary px-3 py-1.5 rounded-[6px] font-semibold cursor-pointer">
              {t('oauth.saveMsBtn')}
            </button>
          </form>
        </div>
      </div>

      {/* Plug-and-Play Infrastructure Readiness & Daily Rolling Backup Control */}
      {infraReadiness && (
        <div data-testid="platform-ops-infra-card" className="studio-card rounded-xl p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-[13px] flex items-center gap-1.5">
                <Server className="w-4 h-4 text-[#0F9D76]" />
                <span>{t('infra.title')}</span>
              </div>
            </div>
            <button
              type="button"
              data-testid="ops-backup-now-btn"
              disabled={busy === 'backup-now'}
              onClick={async () => {
                setBusy('backup-now');
                try {
                  const res = await api.platformRunBackupNow();
                  if (res?.readiness) setInfraReadiness(res.readiness);
                  onNotice(t('infra.backupSuccess', { size: formatBytes(res?.backup?.bytes || 0) }));
                } catch (err: any) {
                  onNotice(err?.message || t('infra.backupError'));
                } finally {
                  setBusy(null);
                }
              }}
              className="studio-btn-primary px-3 py-1.5 rounded-[6px] font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'backup-now' ? 'animate-spin' : ''}`} />
              <span>{t('infra.backupBtn')}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-6 gap-2">
            {[
              { label: t('infra.checkSqliteWal'), ok: Boolean(infraReadiness.checks?.sqlite_wal?.ready) },
              { label: t('infra.checkFts5'), ok: Boolean(infraReadiness.checks?.fts5_vietnamese_search?.ready) },
              { label: t('infra.checkWebPush'), ok: Boolean(infraReadiness.checks?.web_push_vapid?.ready) },
              { label: t('infra.checkAutoBackup', { count: infraReadiness.checks?.auto_backup_7d?.count || 0 }), ok: Boolean(infraReadiness.checks?.auto_backup_7d?.ready) },
              { label: t('infra.checkReminder'), ok: Boolean(infraReadiness.checks?.reminder_scheduler?.ready) },
              { label: t('infra.checkWebrtc'), ok: Boolean(infraReadiness.checks?.webrtc_calls?.ready) },
            ].map((item) => (
              <div
                key={item.label}
                className="px-2.5 py-2 rounded-lg border flex items-center justify-between gap-1.5"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <span className="font-semibold truncate">{item.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                    item.ok ? 'bg-emerald-500/15 text-[#0F9D76]' : 'bg-amber-500/15 text-[#D97706]'
                  }`}
                >
                  {item.ok ? t('infra.ready') : t('infra.pending')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CAS Stats & Garbage Collector (EkoTech Distributor Ops Only) */}
      {stats && (
        <div className="studio-card rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-bold text-[13px] flex items-center gap-1.5">
                <HardDrive className="w-4 h-4 text-[#0052FF]" />
                <span>{t('cas.title')}</span>
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('cas.logicalLabel')} <b>{formatBytes(stats.logical_bytes)}</b> · {t('cas.physicalLabel')} <b>{formatBytes(stats.physical_bytes)}</b> · {t('cas.savedLabel')}{' '}
                <b>{formatBytes(stats.saved_bytes)} ({stats.dedup_ratio_pct}%)</b> · {t('cas.chunksLabel')} <b>{stats.chunk_count}</b>
              </div>
            </div>
            <button
              type="button"
              data-testid="platform-gc-btn"
              disabled={busy === 'gc'}
              onClick={async () => {
                setBusy('gc');
                try {
                  const res = await api.platformCloudGc();
                  await loadOverview(selectedOrgId);
                  onNotice(t('cas.gcSuccess', { count: res.removedChunks, size: formatBytes(res.freedBytes) }));
                } finally {
                  setBusy(null);
                }
              }}
              className="studio-btn-primary rounded-[6px] px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> {t('cas.gcBtn')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
