import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  Download,
  HardDrive,
  Laptop,
  Lock,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Trash2,
  UploadCloud,
  KeyRound,
} from 'lucide-react';
import { api, formatBytes, formatDateShort } from '../../api';
import { encryptAndShardFileClientSide, fileToBase64, reconstructAndDecryptClientSide } from '../../utils/meshCrypto';
import { ensureAndSyncDeviceShards, getLocalDeviceShardStats, type LocalShardStats } from '../../utils/deviceShardAgent';
import type { MeshTopology } from '../../types';

interface MeshR2PanelProps {
  topology: MeshTopology | null;
  canAdmin: boolean;
  adminMode?: boolean;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
}

const DEFAULT_ORG_QUOTA_BYTES = 50 * 1024 * 1024 * 1024;

export const MeshR2Panel: React.FC<MeshR2PanelProps> = ({
  topology,
  canAdmin,
  adminMode = false,
  onRefresh,
  onNotice,
}) => {
  const { t } = useTranslation('drive');
  const [uploading, setUploading] = useState(false);
  const [decommissioningId, setDecommissioningId] = useState<string | null>(null);
  const [localStats, setLocalStats] = useState<LocalShardStats | null>(null);
  const [syncingDevice, setSyncingDevice] = useState(false);

  // Add Linked Device Form
  const [addNodeOpen, setAddNodeOpen] = useState(false);
  const [deviceName, setDeviceName] = useState('');
  const [platform, setPlatform] = useState<'desktop' | 'mobile'>('desktop');
  const [allocatedGb, setAllocatedGb] = useState(32);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const e2eeFileInputRef = useRef<HTMLInputElement>(null);
  const [e2eePassphrase, setE2eePassphrase] = useState('');
  const [e2eeBusy, setE2eeBusy] = useState(false);

  async function handleE2eeUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (e2eePassphrase.trim().length < 6) {
      onNotice(t('mesh.e2ee.passphraseMinLength'));
      return;
    }
    setE2eeBusy(true);
    try {
      const packed = await encryptAndShardFileClientSide(file, e2eePassphrase);
      await api.meshE2eeUpload({
        file_name: packed.file_name,
        mime_type: packed.mime_type,
        original_size: packed.original_size,
        original_sha256: packed.original_sha256,
        client_wrap_meta: packed.client_wrap_meta,
        shards: packed.shards,
      });
      onNotice(t('mesh.e2ee.uploadSuccess', { name: file.name }));
      await onRefresh();
    } catch (err: any) {
      onNotice(err?.message || t('mesh.e2ee.uploadError'));
    } finally {
      setE2eeBusy(false);
    }
  }

  async function handleE2eeDecryptDownload(manifestId: string, fallbackName: string) {
    let pass = e2eePassphrase.trim();
    if (pass.length < 6 && typeof window !== 'undefined') {
      pass = (window.prompt(t('mesh.e2ee.decryptPrompt')) || '').trim();
    }
    if (pass.length < 6) {
      onNotice(t('mesh.e2ee.decryptPassphraseRequired'));
      return;
    }
    setE2eeBusy(true);
    try {
      const payload = await api.getMeshE2eeShards(manifestId);
      const plainBytes = await reconstructAndDecryptClientSide(
        payload.shards,
        payload.client_wrap_meta,
        pass,
        payload.original_sha256,
      );
      const blob = new Blob([plainBytes as BlobPart], { type: payload.mime_type || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = payload.file_name || fallbackName || 'decrypted-file';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotice(t('mesh.e2ee.decryptSuccess', { name: a.download }));
    } catch (err: any) {
      onNotice(err?.message || t('mesh.e2ee.decryptError'));
    } finally {
      setE2eeBusy(false);
    }
  }

  useEffect(() => {
    getLocalDeviceShardStats().then(setLocalStats).catch(() => { /* Trình duyệt chặn IndexedDB shard store */ });
  }, [topology?.manifests?.length]);

  async function handleSyncCurrentDevice() {
    setSyncingDevice(true);
    try {
      const me = await api.me().catch(() => null);
      const u = me?.user;
      const orgId = u?.active_org_id || topology?.r2Config?.org_id || 'org-ekotech';
      if (u?.id) {
        const res = await ensureAndSyncDeviceShards({ orgId, userId: u.id, userName: u.name });
        const stats = await getLocalDeviceShardStats(orgId, u.id);
        setLocalStats(stats);
        await onRefresh();
        onNotice(t('mesh.deviceSynced', { count: res.synced, total: stats.shardCount }));
      }
    } finally {
      setSyncingDevice(false);
    }
  }

  async function handleEncryptUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const content_base64 = await fileToBase64(file);
      await api.meshEncryptUpload({
        file_name: file.name,
        mime_type: file.type || 'application/octet-stream',
        content_base64,
      });
      await onRefresh();
      onNotice(t('mesh.uploadSuccess', { name: file.name }));
    } catch (err: any) {
      onNotice(err?.message || t('mesh.uploadError'));
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  async function handleRegisterNode(e: React.FormEvent) {
    e.preventDefault();
    if (!deviceName.trim()) return;
    try {
      await api.registerMeshNode({
        device_name: deviceName.trim(),
        platform,
        allocated_gb: Number(allocatedGb) || 32,
      });
      setDeviceName('');
      setAddNodeOpen(false);
      await onRefresh();
      onNotice(t('mesh.nodeAdded'));
    } catch (err: any) {
      onNotice(err?.message || t('mesh.nodeAddError'));
    }
  }

  const endUserNodes = (topology?.nodes || []).filter((n) => n.platform !== 'cloudflare_r2');
  const manifests = topology?.manifests || [];
  const summary = topology?.summary;

  const storageQuotaBytes = summary?.storageQuotaBytes || summary?.r2QuotaBytes || DEFAULT_ORG_QUOTA_BYTES;
  const storageUsedBytes =
    summary?.storageUsedBytes ?? manifests.reduce((s, m) => s + Number(m.original_size || 0), 0);
  const storageUsagePct =
    summary?.storageUsagePct ??
    (storageQuotaBytes > 0 ? Math.min(100, Math.round((storageUsedBytes / storageQuotaBytes) * 1000) / 10) : 0);

  const devicePoolBytes =
    summary?.devicePoolBytes ??
    endUserNodes.filter((n) => !n.decommissioned_at).reduce((s, n) => s + Number(n.allocated_bytes || 0), 0);

  const totalProtectedFiles = summary?.totalProtectedFiles ?? manifests.length;
  const healthyFiles =
    summary?.healthyFiles ??
    manifests.filter((m) => (m.protection_status ? m.protection_status === 'protected' : m.health_status !== 'critical'))
      .length;
  const protectionHealthPct =
    summary?.protectionHealthPct ??
    (totalProtectedFiles === 0 ? 100 : Math.round((healthyFiles / totalProtectedFiles) * 100));

  return (
    <div className={adminMode ? 'space-y-4 text-xs' : 'flex-1 overflow-y-auto p-4 sm:p-5 space-y-5 text-xs'}>
      <input
        ref={fileInputRef}
        type="file"
        data-testid="mesh-upload-input"
        onChange={handleEncryptUpload}
        className="hidden"
      />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <ShieldCheck className="w-4 h-4 text-[#0052FF]" />
            <span>
              {adminMode ? t('mesh.header.adminTitle') : t('mesh.header.userTitle')}
            </span>
          </h2>
          <p className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {adminMode
              ? t('mesh.header.adminSubtitle')
              : t('mesh.header.userSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="mesh-sync-device-btn"
            disabled={syncingDevice}
            onClick={handleSyncCurrentDevice}
            className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-60"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={
              localStats
                ? t('mesh.syncBtnTitleActive', {
                    mode: localStats.storageMode === 'electron-disk' ? t('mesh.storageMode.electron') : t('mesh.storageMode.web'),
                  })
                : t('mesh.syncBtnTitleDefault')
            }
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0052FF] ${syncingDevice ? 'animate-spin' : ''}`} />
            <span>
              {t('mesh.syncBtnLabel', { count: localStats?.shardCount ?? 0, size: formatBytes(localStats?.usedBytes ?? 0) })}
            </span>
          </button>
          <button
            type="button"
            data-testid="mesh-upload-btn"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="studio-btn-primary rounded-[6px] px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <UploadCloud className="w-3.5 h-3.5" />
            <span>{uploading ? t('mesh.uploading') : t('mesh.uploadBtn')}</span>
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      {adminMode ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="studio-card rounded-xl p-4 space-y-2" data-testid="tenant-storage-quota-card">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                <HardDrive className="w-4 h-4 text-[#0052FF]" /> {t('mesh.cards.orgQuota')}
              </span>
              <span className="px-2 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold text-[10px]">
                {t('mesh.cards.percentUsed', { pct: storageUsagePct })}
              </span>
            </div>
            <div className="text-lg font-extrabold font-num" style={{ color: 'var(--text-primary)' }}>
              {formatBytes(storageUsedBytes)}{' '}
              <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                / {formatBytes(storageQuotaBytes)}
              </span>
            </div>
            <div className="h-2 rounded-full overflow-hidden bg-[var(--bg-surface-2)]">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.max(2, storageUsagePct)}%`,
                  background: storageUsagePct >= 85 ? '#DC2626' : '#0052FF',
                }}
              />
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('mesh.cards.orgQuotaHint')}
            </div>
          </div>

          <div className="studio-card rounded-xl p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#0052FF] flex items-center gap-1.5">
                <Laptop className="w-4 h-4" /> {t('mesh.cards.orgDevices')}
              </span>
              <span className="px-2 py-0.5 rounded-[4px] bg-emerald-500/15 text-[#0F9D76] font-semibold text-[10px]">
                {t('mesh.cards.desktopCount', { count: summary?.desktopNodesOnline || 0 })} · {t('mesh.cards.mobileCount', { count: summary?.mobileNodesOnline || 0 })}
              </span>
            </div>
            <div className="text-lg font-extrabold font-num" style={{ color: 'var(--text-primary)' }}>
              {formatBytes(devicePoolBytes)}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('mesh.cards.orgDevicesHint')}
            </div>
          </div>

          <div className="studio-card rounded-xl p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#0F9D76] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" /> {t('mesh.cards.dataProtection')}
              </span>
              <span className="px-2 py-0.5 rounded-[4px] bg-[#0052FF]/12 text-[#0052FF] font-semibold text-[10px]">
                {t('mesh.cards.filesCount', { healthy: healthyFiles, total: totalProtectedFiles })}
              </span>
            </div>
            <div className="text-lg font-extrabold font-num" style={{ color: 'var(--text-primary)' }}>
              {t('mesh.cards.protectionSafe', { pct: protectionHealthPct })}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('mesh.cards.dataProtectionHint')}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="studio-card rounded-xl p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--accent-soft)] text-[#0052FF] flex items-center justify-center shrink-0">
              <Laptop className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('mesh.cards.syncingDesktops')}
              </div>
              <div className="text-base font-extrabold font-num">{t('mesh.cards.deviceCount', { count: summary?.desktopNodesOnline || 0 })}</div>
            </div>
          </div>
          <div className="studio-card rounded-xl p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/12 text-[#0F9D76] flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('mesh.cards.linkedPhones')}
              </div>
              <div className="text-base font-extrabold font-num">{t('mesh.cards.deviceCount', { count: summary?.mobileNodesOnline || 0 })}</div>
            </div>
          </div>
        </div>
      )}

      {/* Zero-Knowledge Client-Side E2EE Vault */}
      <div
        className="studio-card rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}
        data-testid="mesh-e2ee-vault-bar"
      >
        <div className="space-y-0.5 min-w-0">
          <div className="font-bold text-[13px] flex items-center gap-1.5" style={{ color: '#0B1F5C' }}>
            <Lock className="w-4 h-4 text-[#0052FF] shrink-0" />
            <span style={{ color: 'var(--text-primary)' }}>{t('mesh.e2ee.title')}</span>
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('mesh.e2ee.subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            type="file"
            ref={e2eeFileInputRef}
            onChange={handleE2eeUpload}
            className="hidden"
            data-testid="mesh-e2ee-file-input"
          />
          <input
            type="password"
            value={e2eePassphrase}
            onChange={(e) => setE2eePassphrase(e.target.value)}
            placeholder={t('mesh.e2ee.passphrasePlaceholder')}
            data-testid="mesh-e2ee-passphrase-input"
            className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs w-56"
          />
          <button
            type="button"
            disabled={e2eeBusy}
            data-testid="mesh-e2ee-upload-btn"
            onClick={() => {
              if (e2eePassphrase.trim().length < 6) {
                onNotice(t('mesh.e2ee.passphraseRequiredBeforePick'));
                return;
              }
              e2eeFileInputRef.current?.click();
            }}
            className="px-3 py-1.5 rounded-[6px] bg-[#0052FF] hover:bg-[#0041CC] text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {e2eeBusy ? t('mesh.e2ee.encrypting') : t('mesh.e2ee.uploadBtn')}
          </button>
        </div>
      </div>

      {/* Devices List */}
      <div className="studio-card rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="font-bold text-[13px] flex items-center gap-2">
            <Server className="w-4 h-4 text-[#0052FF]" />
            <span>
              {adminMode
                ? t('mesh.devices.adminTitle', { total: endUserNodes.length })
                : t('mesh.devices.userTitle', { total: endUserNodes.length })}
            </span>
          </div>
          <button
            type="button"
            data-testid="mesh-add-node-btn"
            onClick={() => setAddNodeOpen((v) => !v)}
            className="px-2.5 py-1 rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {t('mesh.devices.addBtn')}
          </button>
        </div>

        {addNodeOpen && (
          <form
            onSubmit={handleRegisterNode}
            className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-3 rounded-xl border"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
          >
            <input
              required
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder={t('mesh.devices.namePlaceholder')}
              className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs sm:col-span-2"
            />
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as any)}
              className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs"
            >
              <option value="desktop">{t('mesh.devices.platformDesktop')}</option>
              <option value="mobile">{t('mesh.devices.platformMobile')}</option>
            </select>
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                value={allocatedGb}
                onChange={(e) => setAllocatedGb(Number(e.target.value))}
                className="studio-input rounded-[6px] px-2 py-1.5 text-xs w-20"
                title={t('mesh.devices.allocatedGbTitle')}
              />
              <button type="submit" className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs flex-1 cursor-pointer">
                {t('mesh.devices.saveBtn')}
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {endUserNodes.map((node) => {
            const isOnline = node.status === 'online' && !node.decommissioned_at;
            const cleanName = node.device_name.trim();
            return (
              <div
                key={node.id}
                className="rounded-xl border p-3 flex flex-col justify-between gap-2"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                      {cleanName}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {node.platform === 'mobile' ? t('mesh.devices.mobileApp') : t('mesh.devices.desktopApp')}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-[4px] text-[10px] font-semibold shrink-0 ${
                      node.decommissioned_at
                        ? 'bg-red-500/12 text-[#DC2626]'
                        : isOnline
                        ? 'bg-emerald-500/15 text-[#0F9D76]'
                        : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)]'
                    }`}
                  >
                    {node.decommissioned_at ? t('mesh.devices.statusDecommissioned') : isOnline ? t('mesh.devices.statusOnline') : t('mesh.devices.statusOffline')}
                  </span>
                </div>

                <div
                  className="flex items-center justify-between text-[11px] font-num pt-1 border-t"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>
                    {t('mesh.devices.usedLabel')} <b>{formatBytes(node.used_bytes)}</b> / {formatBytes(node.allocated_bytes)}
                  </span>
                  {(adminMode || canAdmin) && (
                    <div className="flex items-center gap-1.5">
                      {adminMode && !node.decommissioned_at && (
                        <button
                          type="button"
                          data-testid={`mesh-decommission-${node.id}`}
                          disabled={decommissioningId === node.id}
                          onClick={async () => {
                            setDecommissioningId(node.id);
                            try {
                              await api.decommissionMeshNode(node.id);
                              await onRefresh();
                              onNotice(t('mesh.devices.decommissionSuccess', { name: cleanName }));
                            } finally {
                              setDecommissioningId(null);
                            }
                          }}
                          className="text-[#C97A16] hover:underline font-sans font-semibold text-[10.5px] cursor-pointer"
                          title={t('mesh.devices.decommissionTitle')}
                        >
                          {decommissioningId === node.id ? t('mesh.devices.decommissioning') : t('mesh.devices.decommissionBtn')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteMeshNode(node.id);
                          await onRefresh();
                        }}
                        className="text-[var(--text-muted)] hover:text-[#DC2626] cursor-pointer"
                        title={t('mesh.devices.deleteTitle')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Synced Files */}
      <div className="studio-card rounded-xl overflow-hidden">
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="font-bold text-[13px] flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#0F9D76]" />
            <span>{t('mesh.files.title', { total: manifests.length })}</span>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('mesh.files.orgEncryptedHint')}
          </span>
        </div>

        {manifests.length === 0 ? (
          <div className="p-8 text-center" style={{ color: 'var(--text-muted)' }}>
            <HardDrive className="w-8 h-8 mx-auto mb-2 opacity-30" />
            <div>
              {t('mesh.files.emptyPrefix')} <b>"{t('mesh.uploadBtn')}"</b> {t('mesh.files.emptySuffix')}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead
                className="border-b"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
              >
                <tr>
                  <th className="py-2 px-4 font-bold">{t('mesh.files.colName')}</th>
                  <th className="py-2 px-3 font-bold">{t('mesh.files.colSize')}</th>
                  <th className="py-2 px-3 font-bold">{t('mesh.files.colProtection')}</th>
                  <th className="py-2 px-3 font-bold">{t('mesh.files.colUpdated')}</th>
                  <th className="py-2 px-4 text-right font-bold">{t('mesh.files.colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {manifests.map((m) => {
                  const protectedOk = m.protection_status
                    ? m.protection_status === 'protected'
                    : m.health_status !== 'critical';
                  return (
                    <tr key={m.id} className="hover:bg-[var(--bg-hover)]">
                      <td className="py-2.5 px-4 font-semibold">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{m.file_name}</span>
                          {m.e2ee_mode === 'client_zk' && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[4px] bg-[#0B1F5C] text-white text-[9.5px] font-bold">
                              <Lock className="w-2.5 h-2.5" /> ZK-E2EE
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-num">{formatBytes(m.original_size)}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10.5px] font-semibold ${
                            protectedOk ? 'bg-emerald-500/15 text-[#0F9D76]' : 'bg-amber-500/15 text-[#C97A16]'
                          }`}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          {protectedOk ? t('mesh.files.statusProtected') : t('mesh.files.statusSyncing')}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {formatDateShort(m.created_at)}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {m.e2ee_mode === 'client_zk' ? (
                          <button
                            type="button"
                            disabled={e2eeBusy}
                            data-testid="mesh-e2ee-decrypt-btn"
                            onClick={() => handleE2eeDecryptDownload(m.id, m.file_name)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-[#0052FF]/12 text-[#0052FF] font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                          >
                            <KeyRound className="w-3.5 h-3.5" /> {t('mesh.files.decryptLocal')}
                          </button>
                        ) : (
                          <a
                            href={api.meshReconstructUrl(m.id)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold hover:opacity-90"
                          >
                            <Download className="w-3.5 h-3.5" /> {t('mesh.files.download')}
                          </a>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
