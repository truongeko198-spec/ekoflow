import React, { useEffect, useRef, useState } from 'react';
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
      onNotice('Mật khẩu Vault cục bộ cần tối thiểu 6 ký tự');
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
      onNotice(`Đã mã hóa E2EE trên máy & phân mảnh RS(2,2) tệp "${file.name}"`);
      await onRefresh();
    } catch (err: any) {
      onNotice(err?.message || 'Không thể mã hóa và tải tệp E2EE');
    } finally {
      setE2eeBusy(false);
    }
  }

  async function handleE2eeDecryptDownload(manifestId: string, fallbackName: string) {
    let pass = e2eePassphrase.trim();
    if (pass.length < 6 && typeof window !== 'undefined') {
      pass = (window.prompt('Nhập mật khẩu Vault cục bộ để giải mã tệp:') || '').trim();
    }
    if (pass.length < 6) {
      onNotice('Cần mật khẩu Vault cục bộ (tối thiểu 6 ký tự) để giải mã');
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
      onNotice(`Đã giải mã cục bộ & kiểm tra toàn vẹn SHA-256 cho "${a.download}"`);
    } catch (err: any) {
      onNotice(err?.message || 'Sai mật khẩu Vault hoặc thiếu phân mảnh để giải mã');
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
        onNotice(`Đã đồng bộ ${res.synced} mảnh mã hóa về bộ nhớ thiết bị này (${stats.shardCount} mảnh cục bộ).`);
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
      onNotice(`Đã tải lên & bảo vệ an toàn tệp "${file.name}"`);
    } catch (err: any) {
      onNotice(err?.message || 'Không thể tải tệp lên');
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
      onNotice('Đã thêm thiết bị đồng bộ mới');
    } catch (err: any) {
      onNotice(err?.message || 'Không thể thêm thiết bị đồng bộ');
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
              {adminMode ? 'Dung lượng lưu trữ & Thiết bị đồng bộ' : 'Thiết bị đồng bộ & Kho tệp bảo mật'}
            </span>
          </h2>
          <p className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {adminMode
              ? 'Mỗi công ty được bảo vệ bằng khóa mã hóa độc lập. Tài liệu được tự động sao lưu dự phòng trên nhiều thiết bị.'
              : 'Quản lý máy tính và điện thoại đang đồng bộ tệp bảo mật trong không gian làm việc.'}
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
                ? `Lưu trữ thật trên thiết bị (${localStats.storageMode === 'electron-disk' ? 'Ổ đĩa Laptop' : 'IndexedDB Mobile/Web'})`
                : 'Đồng bộ mảnh mã hóa về máy này'
            }
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0052FF] ${syncingDevice ? 'animate-spin' : ''}`} />
            <span>
              Đồng bộ về máy ({localStats?.shardCount ?? 0} mảnh · {formatBytes(localStats?.usedBytes ?? 0)})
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
            <span>{uploading ? 'Đang tải lên...' : 'Tải tệp bảo mật'}</span>
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      {adminMode ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="studio-card rounded-xl p-4 space-y-2" data-testid="tenant-storage-quota-card">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                <HardDrive className="w-4 h-4 text-[#0052FF]" /> Gói dung lượng công ty
              </span>
              <span className="px-2 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold text-[10px]">
                {storageUsagePct}% đã dùng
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
              Không gian lưu trữ độc lập cho tổ chức · Mã hóa AES-256
            </div>
          </div>

          <div className="studio-card rounded-xl p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#0052FF] flex items-center gap-1.5">
                <Laptop className="w-4 h-4" /> Thiết bị đồng bộ tổ chức
              </span>
              <span className="px-2 py-0.5 rounded-[4px] bg-emerald-500/15 text-[#0F9D76] font-semibold text-[10px]">
                {summary?.desktopNodesOnline || 0} máy tính · {summary?.mobileNodesOnline || 0} điện thoại
              </span>
            </div>
            <div className="text-lg font-extrabold font-num" style={{ color: 'var(--text-primary)' }}>
              {formatBytes(devicePoolBytes)}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Tổng dung lượng đóng góp từ ứng dụng nhân sự
            </div>
          </div>

          <div className="studio-card rounded-xl p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#0F9D76] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" /> Bảo vệ dữ liệu tổ chức
              </span>
              <span className="px-2 py-0.5 rounded-[4px] bg-[#0052FF]/12 text-[#0052FF] font-semibold text-[10px]">
                {healthyFiles}/{totalProtectedFiles} tệp
              </span>
            </div>
            <div className="text-lg font-extrabold font-num" style={{ color: 'var(--text-primary)' }}>
              {protectionHealthPct}% An toàn
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Tự động sao lưu dự phòng &amp; bảo vệ khi gỡ ứng dụng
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
                Máy tính đang đồng bộ
              </div>
              <div className="text-base font-extrabold font-num">{summary?.desktopNodesOnline || 0} thiết bị</div>
            </div>
          </div>
          <div className="studio-card rounded-xl p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/12 text-[#0F9D76] flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Điện thoại đang liên kết
              </div>
              <div className="text-base font-extrabold font-num">{summary?.mobileNodesOnline || 0} thiết bị</div>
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
            <span style={{ color: 'var(--text-primary)' }}>Kho mã hóa Zero-Knowledge trên thiết bị</span>
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Mật khẩu chỉ nằm trên thiết bị của bạn — tệp được mã hóa AES-256-GCM và băm nhỏ 4 mảnh RS(2,2) trước khi rời trình duyệt.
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
            placeholder="Mật khẩu Vault cục bộ (>= 6 ký tự)"
            data-testid="mesh-e2ee-passphrase-input"
            className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs w-56"
          />
          <button
            type="button"
            disabled={e2eeBusy}
            data-testid="mesh-e2ee-upload-btn"
            onClick={() => {
              if (e2eePassphrase.trim().length < 6) {
                onNotice('Nhập mật khẩu Vault cục bộ (ít nhất 6 ký tự) trước khi chọn tệp');
                return;
              }
              e2eeFileInputRef.current?.click();
            }}
            className="px-3 py-1.5 rounded-[6px] bg-[#0052FF] hover:bg-[#0041CC] text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {e2eeBusy ? 'Đang mã hóa...' : 'Tải tệp E2EE (Mã hóa trên máy)'}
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
                ? `Thiết bị nhân sự đang liên kết (${endUserNodes.length})`
                : `Thiết bị đã liên kết (${endUserNodes.length})`}
            </span>
          </div>
          <button
            type="button"
            data-testid="mesh-add-node-btn"
            onClick={() => setAddNodeOpen((v) => !v)}
            className="px-2.5 py-1 rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Thêm thiết bị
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
              placeholder="Tên thiết bị (VD: MacBook Văn phòng)"
              className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs sm:col-span-2"
            />
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as any)}
              className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs"
            >
              <option value="desktop">Máy tính (Desktop)</option>
              <option value="mobile">Điện thoại (Mobile)</option>
            </select>
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                value={allocatedGb}
                onChange={(e) => setAllocatedGb(Number(e.target.value))}
                className="studio-input rounded-[6px] px-2 py-1.5 text-xs w-20"
                title="Dung lượng đóng góp (GB)"
              />
              <button type="submit" className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs flex-1 cursor-pointer">
                Lưu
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
                      {node.platform === 'mobile' ? 'Ứng dụng di động' : 'Ứng dụng máy tính'}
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
                    {node.decommissioned_at ? 'Đã thu hồi' : isOnline ? 'Đang hoạt động' : 'Ngoại tuyến'}
                  </span>
                </div>

                <div
                  className="flex items-center justify-between text-[11px] font-num pt-1 border-t"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>
                    Đã dùng: <b>{formatBytes(node.used_bytes)}</b> / {formatBytes(node.allocated_bytes)}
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
                              onNotice(`Đã thu hồi thiết bị "${cleanName}" và đảm bảo an toàn dữ liệu cho công ty.`);
                            } finally {
                              setDecommissioningId(null);
                            }
                          }}
                          className="text-[#C97A16] hover:underline font-sans font-semibold text-[10.5px] cursor-pointer"
                          title="Thu hồi quyền thiết bị và tự động đồng bộ lại dữ liệu sang thiết bị khác"
                        >
                          {decommissioningId === node.id ? 'Đang xử lý...' : 'Thu hồi thiết bị'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteMeshNode(node.id);
                          await onRefresh();
                        }}
                        className="text-[var(--text-muted)] hover:text-[#DC2626] cursor-pointer"
                        title="Xóa thiết bị"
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
            <span>Kho tệp bảo mật công ty ({manifests.length})</span>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Mã hóa riêng theo tổ chức
          </span>
        </div>

        {manifests.length === 0 ? (
          <div className="p-8 text-center" style={{ color: 'var(--text-muted)' }}>
            <HardDrive className="w-8 h-8 mx-auto mb-2 opacity-30" />
            <div>
              Chưa có tệp nào. Bấm <b>"Tải tệp bảo mật"</b> để bắt đầu.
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
                  <th className="py-2 px-4 font-bold">Tên tệp</th>
                  <th className="py-2 px-3 font-bold">Dung lượng</th>
                  <th className="py-2 px-3 font-bold">Trạng thái bảo vệ</th>
                  <th className="py-2 px-3 font-bold">Cập nhật</th>
                  <th className="py-2 px-4 text-right font-bold">Thao tác</th>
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
                          {protectedOk ? 'Đã bảo vệ an toàn' : 'Đang đồng bộ'}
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
                            <KeyRound className="w-3.5 h-3.5" /> Giải mã cục bộ
                          </button>
                        ) : (
                          <a
                            href={api.meshReconstructUrl(m.id)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold hover:opacity-90"
                          >
                            <Download className="w-3.5 h-3.5" /> Tải về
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
