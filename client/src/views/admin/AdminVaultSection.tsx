import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Eye,
  FileCheck2,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { api, apiUrl, formatBytes, formatDateShort, formatTimeShort } from '../../api';
import { SectionCard, StatusBadge } from '../../components/ui';

interface AdminVaultSectionProps {
  isAdmin: boolean;
  onNotice: (msg: string) => void;
}

export const AdminVaultSection: React.FC<AdminVaultSectionProps> = ({ isAdmin, onNotice }) => {
  const [status, setStatus] = useState<any | null>(null);
  const [backups, setBackups] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [auditResult, setAuditResult] = useState<any | null>(null);
  const [lastVerifyMsg, setLastVerifyMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const [inspectResult, setInspectResult] = useState<any | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [st, bk] = await Promise.all([api.getAdminVaultStatus(), api.adminVaultListBackups()]);
      setStatus(st);
      setAuditResult(st?.audit_chain || null);
      setBackups(bk?.backups || []);
    } catch (err: any) {
      onNotice(err?.message || 'Không thể tải trạng thái Kho mã hóa');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleEncryptExisting() {
    if (!isAdmin || busyAction) return;
    setBusyAction('encrypt-existing');
    try {
      const res = await api.adminVaultEncryptExisting();
      onNotice(
        `Đã mã hóa xong: ${res?.chunks?.encryptedNow ?? 0} tệp lưu trữ, ${res?.recordings_encrypted_now ?? 0} bản ghi, ${res?.secrets_encrypted_now ?? 0} khóa bí mật`,
      );
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || 'Lỗi mã hóa tệp hiện có');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotateKey() {
    if (!isAdmin || busyAction) return;
    setBusyAction('rotate-key');
    try {
      const res = await api.adminVaultRotateKey();
      onNotice(`Đã xoay khóa tổ chức lên phiên bản v${res?.key_version} (tái mã hóa ${res?.reencrypted_secrets ?? 0} khóa bí mật)`);
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || 'Không thể xoay khóa mã hóa');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyAudit() {
    if (busyAction) return;
    setBusyAction('verify-audit');
    try {
      const res = await api.adminVaultVerifyAudit();
      setAuditResult(res);
      if (res?.valid) {
        onNotice(`Chuỗi Audit Log toàn vẹn (${res.checked} bản ghi đã kiểm định)`);
      } else {
        onNotice(`Cảnh báo: Phát hiện sai lệch chuỗi tại ${res?.broken_id || 'Audit Log'}`);
      }
    } catch (err: any) {
      onNotice(err?.message || 'Lỗi kiểm định chuỗi Audit Log');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateBackup() {
    if (!isAdmin || busyAction) return;
    setBusyAction('create-backup');
    try {
      const res = await api.adminVaultCreateBackup();
      onNotice(`Đã tạo bản sao lưu mã hóa ${res?.backup?.file_name || ''}`);
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || 'Không thể tạo bản sao lưu');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadBackup(id: string, fileName: string) {
    if (!isAdmin || busyAction) return;
    setBusyAction(`download-${id}`);
    try {
      const { url } = await api.adminVaultBackupDownloadTicket(id);
      const a = document.createElement('a');
      a.href = apiUrl(url);
      a.download = fileName || 'backup';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err: any) {
      setLastVerifyMsg({ id, ok: false, text: err?.message || 'Không tải được bản sao lưu' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyBackup(id: string) {
    if (!isAdmin || busyAction) return;
    setBusyAction(`verify-${id}`);
    try {
      const res = await api.adminVaultVerifyBackup(id);
      const ok = Boolean(res?.ok);
      setLastVerifyMsg({
        id,
        ok,
        text: ok
          ? `Toàn vẹn (${res.integrity}, SHA-256 khớp)`
          : `Lỗi kiểm định (${res?.integrity || 'corrupted'})`,
      });
      onNotice(ok ? 'Bản sao lưu vượt qua kiểm định toàn vẹn dữ liệu & chữ ký số' : 'Cảnh báo: Bản sao lưu có dấu hiệu hỏng!');
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || 'Không thể kiểm tra bản sao lưu');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleInspectBackup(id: string) {
    if (!isAdmin || busyAction) return;
    setBusyAction(`inspect-${id}`);
    try {
      const res = await api.adminVaultInspectBackup(id);
      setInspectResult(res);
      onNotice(`Đã giải mã kiểm tra nhanh ${res?.file_name || id}: ${res?.integrity || 'ok'}`);
    } catch (err: any) {
      onNotice(err?.message || 'Không thể xem nội dung bản sao lưu');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteBackup(id: string, fileName: string) {
    if (!isAdmin || busyAction) return;
    setBusyAction(`delete-${id}`);
    try {
      await api.adminVaultDeleteBackup(id);
      if (inspectResult?.id === id) setInspectResult(null);
      onNotice(`Đã xóa bản sao lưu ${fileName}`);
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || 'Không thể xóa bản sao lưu');
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePruneBackups(keep = 5) {
    if (!isAdmin || busyAction) return;
    setBusyAction('prune-backups');
    try {
      const res = await api.adminVaultPruneBackups(keep);
      if (res?.deleted_count > 0) {
        onNotice(`Đã dọn dẹp ${res.deleted_count} bản sao lưu cũ (giữ ${res.keep} bản mới nhất)`);
      } else {
        onNotice(`Hiện chỉ có ${res?.remaining_count ?? backups.length} bản sao lưu — không có bản cũ cần dọn`);
      }
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || 'Không thể dọn dẹp bản sao lưu cũ');
    } finally {
      setBusyAction(null);
    }
  }

  if (loading && !status) {
    return (
      <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        Đang kiểm tra trạng thái Kho mã hóa EkoVault KMS...
      </div>
    );
  }

  const chunkTotal = status?.chunks?.total ?? 0;
  const chunkEnc = status?.chunks?.encrypted ?? 0;
  const recTotal = status?.recordings?.total ?? 0;
  const recEnc = status?.recordings?.encrypted ?? 0;
  const sessTotal = status?.sessions?.total ?? 0;
  const sessHashed = status?.sessions?.hashed ?? 0;
  const secTotal = status?.secrets?.total ?? 0;
  const secEnc = status?.secrets?.encrypted ?? 0;
  const auditValid = auditResult?.valid !== false;

  return (
    <div data-testid="vault-status-panel" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Kho mã hóa &amp; Sao lưu (EkoVault KMS)</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Mã hóa dữ liệu chuẩn AES-256-GCM độc lập theo từng công ty · Quản lý vòng đời khóa &amp; sao lưu an toàn.
          </p>
        </div>

        <button
          type="button"
          onClick={loadAll}
          disabled={Boolean(busyAction)}
          className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busyAction ? 'animate-spin' : ''}`} />
          Làm mới
        </button>
      </div>

      {/* 4 Telemetry Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Khóa tổ chức (DEK)
            </span>
            <KeyRound className="w-4 h-4 text-[#0052FF]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums" data-testid="vault-key-version">
              v{status?.active_key_version ?? 1}
            </span>
            <StatusBadge tone="accent" label="Đang hoạt động" />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Bí mật mã hóa: {secEnc}/{secTotal} trường
          </div>
        </div>

        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Tệp dữ liệu đã mã hóa
            </span>
            <HardDrive className="w-4 h-4 text-[#0052FF]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums">
              {chunkEnc}/{chunkTotal}
            </span>
            <StatusBadge
              tone={status?.chunks?.plaintext > 0 ? 'warning' : 'success'}
              label={status?.chunks?.plaintext > 0 ? `${status.chunks.plaintext} chưa mã hóa` : '100% An toàn'}
            />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Bản ghi cuộc gọi đã mã hóa: {recEnc}/{recTotal}
          </div>
        </div>

        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Phiên đăng nhập băm
            </span>
            <Lock className="w-4 h-4 text-[#10B981]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums">
              {sessHashed}/{sessTotal}
            </span>
            <StatusBadge tone={sessTotal === sessHashed ? 'success' : 'warning'} label="SHA-256" />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Token thô không lưu trong CSDL
          </div>
        </div>

        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Chuỗi Audit Log
            </span>
            {auditValid ? (
              <ShieldCheck className="w-4 h-4 text-[#10B981]" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#DC2626]" />
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums" data-testid="vault-audit-checked">
              {auditResult?.checked ?? 0}/{auditResult?.total ?? 0}
            </span>
            <StatusBadge
              tone={auditValid ? 'success' : 'danger'}
              label={auditValid ? 'Toàn vẹn' : 'Phát hiện chỉnh sửa'}
            />
          </div>
          <div className="mt-1 text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            {auditValid ? 'Chuỗi prev_hash hợp lệ' : `Lỗi tại: ${auditResult?.broken_id}`}
          </div>
        </div>
      </div>

      {/* KMS Action Console */}
      <SectionCard
        title="Thao tác bảo mật & Quản lý khóa"
        subtitle="Thực hiện mã hóa dữ liệu cũ, xoay khóa định kỳ và kiểm định tính chống chối bỏ của nhật ký"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-testid="vault-encrypt-existing-btn"
            onClick={handleEncryptExisting}
            disabled={!isAdmin || Boolean(busyAction)}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 text-white cursor-pointer disabled:opacity-50"
            style={{ background: '#0B1F5C' }}
          >
            <Lock className="w-3.5 h-3.5" />
            {busyAction === 'encrypt-existing' ? 'Đang mã hóa...' : 'Mã hóa toàn bộ tệp cũ'}
          </button>

          <button
            type="button"
            data-testid="vault-rotate-key-btn"
            onClick={handleRotateKey}
            disabled={!isAdmin || Boolean(busyAction)}
            className="studio-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {busyAction === 'rotate-key' ? 'Đang xoay khóa...' : 'Xoay khóa DEK'}
          </button>

          <button
            type="button"
            data-testid="vault-verify-audit-btn"
            onClick={handleVerifyAudit}
            disabled={Boolean(busyAction)}
            className="px-3.5 py-2 rounded-lg border text-xs font-semibold flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#0052FF]" />
            {busyAction === 'verify-audit' ? 'Đang kiểm định...' : 'Kiểm định chuỗi Audit Log'}
          </button>
        </div>

        <div
          className="mt-3 p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2"
          style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Video className="w-4 h-4 text-[#0052FF]" />
            <span>
              Bản ghi cuộc họp được mã hóa dòng trực tiếp chuẩn AES-256, đảm bảo an toàn tuyệt đối khi xem lại.
            </span>
          </div>
          {auditResult && (
            <span className={`font-semibold ${auditValid ? 'text-[#10B981]' : 'text-[#DC2626]'}`}>
              {auditValid
                ? `Audit Chain OK (${auditResult.checked} bản ghi)`
                : `Lỗi Audit Chain (${auditResult.broken_id}): ${auditResult.reason}`}
            </span>
          )}
        </div>
      </SectionCard>

      {/* Encrypted Cold Backups (.ekobak) */}
      <SectionCard
        title="Sao lưu CSDL mã hóa (.ekobak)"
        subtitle="Ảnh chụp sao lưu dữ liệu công ty được mã hóa AES-256-GCM và xác thực toàn vẹn tự động"
        headerRight={
          <div className="flex items-center gap-2 flex-wrap">
            {backups.length > 1 && (
              <button
                type="button"
                data-testid="vault-prune-backups-btn"
                onClick={() => handlePruneBackups(5)}
                disabled={!isAdmin || Boolean(busyAction)}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                {busyAction === 'prune-backups' ? 'Đang dọn...' : 'Giữ 5 bản mới nhất'}
              </button>
            )}
            <button
              type="button"
              data-testid="vault-create-backup-btn"
              onClick={handleCreateBackup}
              disabled={!isAdmin || Boolean(busyAction)}
              className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Archive className="w-3.5 h-3.5" />
              {busyAction === 'create-backup' ? 'Đang sao lưu...' : 'Tạo bản sao lưu mã hóa'}
            </button>
          </div>
        }
      >
        {lastVerifyMsg && (
          <div
            className={`mb-3 px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 ${
              lastVerifyMsg.ok ? 'bg-[#10B981]/12 text-[#10B981]' : 'bg-[#DC2626]/12 text-[#DC2626]'
            }`}
          >
            {lastVerifyMsg.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            <span>
              [{lastVerifyMsg.id}] {lastVerifyMsg.text}
            </span>
          </div>
        )}

        {backups.length === 0 ? (
          <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            Chưa có bản sao lưu mã hóa nào. Nhấn <b>Tạo bản sao lưu mã hóa</b> để tạo ảnh chụp toàn hệ thống.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <th className="py-2 pr-3 font-semibold">Tên tệp</th>
                  <th className="py-2 px-3 font-semibold">Dung lượng</th>
                  <th className="py-2 px-3 font-semibold">Khóa / SHA-256</th>
                  <th className="py-2 px-3 font-semibold">Trạng thái</th>
                  <th className="py-2 px-3 font-semibold">Thời gian</th>
                  <th className="py-2 pl-3 font-semibold text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.id} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2.5 pr-3 font-medium">
                      <div className="truncate max-w-[260px]" title={b.file_name}>
                        {b.file_name}
                      </div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {b.id}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 tabular-nums whitespace-nowrap">{formatBytes(b.size_bytes)}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="font-mono text-[11px]">
                        v{b.key_version} · {String(b.sha256 || '').slice(0, 12)}…
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <StatusBadge
                        tone={b.status === 'verified' ? 'success' : b.status === 'corrupted' || b.status === 'missing' ? 'danger' : 'warning'}
                        label={b.status === 'verified' ? 'Đã kiểm định' : b.status === 'missing' ? 'Thiếu tệp' : 'Lỗi toàn vẹn'}
                      />
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                      {formatDateShort(b.created_at)} {formatTimeShort(b.created_at)}
                    </td>
                    <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`vault-inspect-backup-${b.id}`}
                          onClick={() => handleInspectBackup(b.id)}
                          disabled={!isAdmin || Boolean(busyAction)}
                          className="px-2.5 py-1 rounded-md border text-[11px] font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <Eye className="w-3 h-3 text-[#0052FF]" />
                          {busyAction === `inspect-${b.id}` ? 'Đang mở...' : 'Xem nội dung'}
                        </button>
                        <button
                          type="button"
                          data-testid={`vault-verify-backup-${b.id}`}
                          onClick={() => handleVerifyBackup(b.id)}
                          disabled={!isAdmin || Boolean(busyAction)}
                          className="px-2.5 py-1 rounded-md border text-[11px] font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <FileCheck2 className="w-3 h-3 text-[#0052FF]" />
                          {busyAction === `verify-${b.id}` ? 'Đang kiểm...' : 'Kiểm tra toàn vẹn'}
                        </button>
                        <button
                          type="button"
                          data-testid={`vault-download-backup-${b.id}`}
                          onClick={() => handleDownloadBackup(b.id, b.file_name)}
                          disabled={!isAdmin || Boolean(busyAction)}
                          className="px-2.5 py-1 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <Download className="w-3 h-3" />
                          Tải về
                        </button>
                        <button
                          type="button"
                          data-testid={`vault-delete-backup-${b.id}`}
                          onClick={() => handleDeleteBackup(b.id, b.file_name)}
                          disabled={!isAdmin || Boolean(busyAction)}
                          className="px-2 py-1 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 text-red-600 hover:bg-red-500/10 cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--border-subtle)' }}
                          title="Xóa bản sao lưu"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {inspectResult && (
          <div
            data-testid="vault-inspect-result"
            className="mt-3 p-3 rounded-lg border text-xs"
            style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="font-semibold">
                Nội dung giải mã: <span className="font-mono">{inspectResult.file_name}</span> · Toàn vẹn:{' '}
                <span className={inspectResult.integrity === 'ok' ? 'text-emerald-600 font-bold' : 'text-red-600 font-bold'}>
                  {inspectResult.integrity}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectResult(null)}
                className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                title="Đóng xem nhanh"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
              {Object.entries(inspectResult.counts || {}).map(([tbl, count]) => (
                <div
                  key={tbl}
                  className="px-2.5 py-1.5 rounded-md border flex items-center justify-between gap-2"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-[11px] font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                    {tbl}
                  </span>
                  <span className="text-[11px] font-bold tabular-nums">{String(count)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
};
