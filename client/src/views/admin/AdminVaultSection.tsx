import React, { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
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
  const { t } = useTranslation('adminSectionsA');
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
      onNotice(err?.message || t('vault.errors.loadFailed'));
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
        t('vault.notices.encryptExistingSuccess', {
          chunks: res?.chunks?.encryptedNow ?? 0,
          recordings: res?.recordings_encrypted_now ?? 0,
          secrets: res?.secrets_encrypted_now ?? 0,
        }),
      );
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.encryptExistingFailed'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotateKey() {
    if (!isAdmin || busyAction) return;
    setBusyAction('rotate-key');
    try {
      const res = await api.adminVaultRotateKey();
      onNotice(
        t('vault.notices.rotateKeySuccess', {
          version: res?.key_version,
          secrets: res?.reencrypted_secrets ?? 0,
        }),
      );
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.rotateKeyFailed'));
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
        onNotice(t('vault.notices.auditValid', { count: res.checked }));
      } else {
        onNotice(t('vault.notices.auditBroken', { target: res?.broken_id || 'Audit Log' }));
      }
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.verifyAuditFailed'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateBackup() {
    if (!isAdmin || busyAction) return;
    setBusyAction('create-backup');
    try {
      const res = await api.adminVaultCreateBackup();
      onNotice(t('vault.notices.backupCreated', { fileName: res?.backup?.file_name || '' }));
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.createBackupFailed'));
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
      setLastVerifyMsg({ id, ok: false, text: err?.message || t('vault.errors.downloadBackupFailed') });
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
          ? t('vault.backupVerify.ok', { integrity: res.integrity })
          : t('vault.backupVerify.failed', { integrity: res?.integrity || 'corrupted' }),
      });
      onNotice(ok ? t('vault.notices.backupVerifyOk') : t('vault.notices.backupVerifyFailed'));
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.verifyBackupFailed'));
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
      onNotice(
        t('vault.notices.inspectSuccess', {
          fileName: res?.file_name || id,
          integrity: res?.integrity || 'ok',
        }),
      );
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.inspectBackupFailed'));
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
      onNotice(t('vault.notices.backupDeleted', { fileName }));
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.deleteBackupFailed'));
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
        onNotice(t('vault.notices.pruneDeleted', { count: res.deleted_count, keep: res.keep }));
      } else {
        onNotice(t('vault.notices.pruneNone', { count: res?.remaining_count ?? backups.length }));
      }
      await loadAll();
    } catch (err: any) {
      onNotice(err?.message || t('vault.errors.pruneBackupsFailed'));
    } finally {
      setBusyAction(null);
    }
  }

  if (loading && !status) {
    return (
      <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        {t('vault.loading')}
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
          <h1 className="text-lg font-bold tracking-tight">{t('vault.header.title')}</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {t('vault.header.subtitle')}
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
          {t('vault.header.refreshBtn')}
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
              {t('vault.cards.dekTitle')}
            </span>
            <KeyRound className="w-4 h-4 text-[#0052FF]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums" data-testid="vault-key-version">
              v{status?.active_key_version ?? 1}
            </span>
            <StatusBadge tone="accent" label={t('vault.cards.dekActive')} />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('vault.cards.dekSecrets', { encrypted: secEnc, total: secTotal })}
          </div>
        </div>

        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('vault.cards.chunksTitle')}
            </span>
            <HardDrive className="w-4 h-4 text-[#0052FF]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums">
              {chunkEnc}/{chunkTotal}
            </span>
            <StatusBadge
              tone={status?.chunks?.plaintext > 0 ? 'warning' : 'success'}
              label={status?.chunks?.plaintext > 0 ? t('vault.cards.chunksPlaintext', { count: status.chunks.plaintext }) : t('vault.cards.chunksAllSafe')}
            />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('vault.cards.recordingsEncrypted', { encrypted: recEnc, total: recTotal })}
          </div>
        </div>

        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('vault.cards.sessionsTitle')}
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
            {t('vault.cards.sessionsDesc')}
          </div>
        </div>

        <div
          className="studio-card p-3.5 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('vault.cards.auditTitle')}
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
              label={auditValid ? t('vault.cards.auditValid') : t('vault.cards.auditTampered')}
            />
          </div>
          <div className="mt-1 text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            {auditValid ? t('vault.cards.auditPrevHashOk') : t('vault.cards.auditBrokenAt', { id: auditResult?.broken_id })}
          </div>
        </div>
      </div>

      {/* KMS Action Console */}
      <SectionCard
        title={t('vault.actions.title')}
        subtitle={t('vault.actions.subtitle')}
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
            {busyAction === 'encrypt-existing' ? t('vault.actions.encrypting') : t('vault.actions.encryptExistingBtn')}
          </button>

          <button
            type="button"
            data-testid="vault-rotate-key-btn"
            onClick={handleRotateKey}
            disabled={!isAdmin || Boolean(busyAction)}
            className="studio-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {busyAction === 'rotate-key' ? t('vault.actions.rotatingKey') : t('vault.actions.rotateKeyBtn')}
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
            {busyAction === 'verify-audit' ? t('vault.actions.verifyingAudit') : t('vault.actions.verifyAuditBtn')}
          </button>
        </div>

        <div
          className="mt-3 p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2"
          style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Video className="w-4 h-4 text-[#0052FF]" />
            <span>
              {t('vault.actions.streamEncryptionNote')}
            </span>
          </div>
          {auditResult && (
            <span className={`font-semibold ${auditValid ? 'text-[#10B981]' : 'text-[#DC2626]'}`}>
              {auditValid
                ? t('vault.actions.auditChainOk', { count: auditResult.checked })
                : t('vault.actions.auditChainError', { id: auditResult.broken_id, reason: auditResult.reason })}
            </span>
          )}
        </div>
      </SectionCard>

      {/* Encrypted Cold Backups (.ekobak) */}
      <SectionCard
        title={t('vault.backups.title')}
        subtitle={t('vault.backups.subtitle')}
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
                {busyAction === 'prune-backups' ? t('vault.backups.pruningBtn') : t('vault.backups.pruneBtn')}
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
              {busyAction === 'create-backup' ? t('vault.backups.creatingBtn') : t('vault.backups.createBtn')}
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
            <Trans t={t} i18nKey="vault.backups.empty" components={{ b: <b /> }} />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <th className="py-2 pr-3 font-semibold">{t('vault.backups.colFileName')}</th>
                  <th className="py-2 px-3 font-semibold">{t('vault.backups.colSize')}</th>
                  <th className="py-2 px-3 font-semibold">{t('vault.backups.colKeySha')}</th>
                  <th className="py-2 px-3 font-semibold">{t('vault.backups.colStatus')}</th>
                  <th className="py-2 px-3 font-semibold">{t('vault.backups.colTime')}</th>
                  <th className="py-2 pl-3 font-semibold text-right">{t('vault.backups.colActions')}</th>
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
                        label={b.status === 'verified' ? t('vault.backups.statusVerified') : b.status === 'missing' ? t('vault.backups.statusMissing') : t('vault.backups.statusCorrupted')}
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
                          {busyAction === `inspect-${b.id}` ? t('vault.backups.inspectingBtn') : t('vault.backups.inspectBtn')}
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
                          {busyAction === `verify-${b.id}` ? t('vault.backups.verifyingBtn') : t('vault.backups.verifyBtn')}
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
                          {t('vault.backups.downloadBtn')}
                        </button>
                        <button
                          type="button"
                          data-testid={`vault-delete-backup-${b.id}`}
                          onClick={() => handleDeleteBackup(b.id, b.file_name)}
                          disabled={!isAdmin || Boolean(busyAction)}
                          className="px-2 py-1 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 text-red-600 hover:bg-red-500/10 cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--border-subtle)' }}
                          title={t('vault.backups.deleteTitle')}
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
                {t('vault.inspect.titlePrefix')} <span className="font-mono">{inspectResult.file_name}</span> · {t('vault.inspect.integrityLabel')}{' '}
                <span className={inspectResult.integrity === 'ok' ? 'text-emerald-600 font-bold' : 'text-red-600 font-bold'}>
                  {inspectResult.integrity}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectResult(null)}
                className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                title={t('vault.inspect.closeTitle')}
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
