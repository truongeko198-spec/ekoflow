import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { v4 as uuid } from 'uuid';
import {
  getUserOrgId,
  hasPermission,
  parseCookies,
  requireAuth,
  requirePermission,
  validateSessionToken,
  verifyAuditChain,
  writeAudit,
} from '../auth.mjs';
import { encryptLegacyChunks, getChunkPath } from '../cloud.mjs';
import {
  decryptFileToPath,
  decryptSecret,
  encryptFileInPlace,
  encryptSecret,
  ensureOrgDek,
  getMasterKeyInfo,
  isEncryptedBlockFile,
  isEncryptedChunkBuffer,
  rotateOrgDek,
} from '../cryptoVault.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = process.env.EKOFLOW_DATA_ROOT
  ? path.resolve(process.env.EKOFLOW_DATA_ROOT)
  : path.join(__dirname, '..');
export const BACKUPS_DIR = path.join(DATA_ROOT, 'backups');

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function isEncryptedChunkOnDisk(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  if (stat.size < 33) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.allocUnsafe(33);
    const got = fs.readSync(fd, head, 0, 33, 0);
    return isEncryptedChunkBuffer(head.subarray(0, got));
  } finally {
    fs.closeSync(fd);
  }
}

function canReadVault(db, user) {
  return hasPermission(db, user, '*') || hasPermission(db, user, 'audit:read');
}

// A vault backup is a copy of the WHOLE database (every organization on this
// server). On a server with more than one organization only a platform admin may
// create, list, inspect, verify, download or delete them; an organization admin
// would otherwise hold a copy of other organizations' data.
function canManageWholeDbBackups(db, user) {
  if (!user) return false;
  if (user.is_platform_admin) return true;
  try {
    const n = Number(db.prepare('SELECT COUNT(*) AS c FROM organizations').get()?.c || 0);
    return n <= 1;
  } catch {
    return false;
  }
}

function denyWholeDbBackup(res) {
  return res.status(403).json({
    error: 'Bản sao lưu chứa dữ liệu của mọi tổ chức trên máy chủ này, nên chỉ quản trị viên nền tảng mới thao tác được.',
    code: 'VAULT_BACKUP_PLATFORM_ONLY',
  });
}

export function createVaultRouter({ db }) {
  const router = express.Router();

  router.get('/admin/vault/status', requireAuth, (req, res) => {
    if (!canReadVault(db, req.user)) {
      return res.status(403).json({ error: 'Không đủ quyền truy cập Kho mã hóa' });
    }

    const orgId = getUserOrgId(req);
    const masterInfo = getMasterKeyInfo();
    const dek = ensureOrgDek(db, orgId);

    const chunkRows = db.prepare('SELECT hash FROM cloud_chunks').all();
    let chunksEncrypted = 0;
    let chunksPlain = 0;
    let chunksMissing = 0;
    for (const r of chunkRows) {
      const state = isEncryptedChunkOnDisk(getChunkPath(r.hash));
      if (state === null) chunksMissing++;
      else if (state) chunksEncrypted++;
      else chunksPlain++;
    }

    const recRows = db
      .prepare("SELECT id, storage_path FROM huddle_recordings WHERE COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    let recordingsEncrypted = 0;
    let recordingsPlain = 0;
    let recordingsMissing = 0;
    for (const r of recRows) {
      if (!r.storage_path || !fs.existsSync(r.storage_path)) {
        recordingsMissing++;
      } else if (isEncryptedBlockFile(r.storage_path)) {
        recordingsEncrypted++;
      } else {
        recordingsPlain++;
      }
    }

    const sessStats = db
      .prepare("SELECT COUNT(*) as total, SUM(CASE WHEN token LIKE 'sha256:%' THEN 1 ELSE 0 END) as hashed FROM sessions")
      .get();

    const botKeyRow = db.prepare("SELECT value FROM bot_settings WHERE key = 'gemini_api_key'").get();
    const whRows = db
      .prepare("SELECT secret FROM enterprise_webhooks WHERE COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    let secretsTotal = 0;
    let secretsEncrypted = 0;
    if (botKeyRow?.value) {
      secretsTotal++;
      if (String(botKeyRow.value).startsWith('ekov1:')) secretsEncrypted++;
    }
    for (const w of whRows) {
      if (w.secret) {
        secretsTotal++;
        if (String(w.secret).startsWith('ekov1:')) secretsEncrypted++;
      }
    }

    const backupStats = db
      .prepare(
        "SELECT COUNT(*) as total, SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) as verified FROM vault_backups WHERE COALESCE(org_id, 'org-ekotech') = ?",
      )
      .get(orgId);

    const auditChain = verifyAuditChain(db, orgId);

    res.json({
      algorithm: 'AES-256-GCM',
      kdf: 'HKDF-SHA256',
      master_key_source: masterInfo.source,
      org_id: orgId,
      active_key_version: dek.keyVersion,
      chunks: {
        total: chunkRows.length,
        encrypted: chunksEncrypted,
        plaintext: chunksPlain,
        missing: chunksMissing,
      },
      recordings: {
        total: recRows.length,
        encrypted: recordingsEncrypted,
        plaintext: recordingsPlain,
        missing: recordingsMissing,
      },
      sessions: {
        total: Number(sessStats?.total || 0),
        hashed: Number(sessStats?.hashed || 0),
      },
      secrets: {
        total: secretsTotal,
        encrypted: secretsEncrypted,
      },
      backups: {
        total: Number(backupStats?.total || 0),
        verified: Number(backupStats?.verified || 0),
      },
      audit_chain: auditChain,
    });
  });

  router.post('/admin/vault/encrypt-existing', requireAuth, requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const chunkStats = encryptLegacyChunks(db);

    const recRows = db
      .prepare("SELECT id, storage_path FROM huddle_recordings WHERE COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    let recordingsEncryptedNow = 0;
    for (const r of recRows) {
      if (r.storage_path && fs.existsSync(r.storage_path) && !isEncryptedBlockFile(r.storage_path)) {
        const result = encryptFileInPlace(r.storage_path, 'vault:media');
        if (result.encrypted) recordingsEncryptedNow++;
      }
    }

    let secretsEncryptedNow = 0;
    const now = new Date().toISOString();
    const botKeyRow = db.prepare("SELECT value FROM bot_settings WHERE key = 'gemini_api_key'").get();
    if (botKeyRow?.value && !String(botKeyRow.value).startsWith('ekov1:')) {
      const enc = encryptSecret(botKeyRow.value, { db, orgId, context: 'vault:secrets' });
      db.prepare("UPDATE bot_settings SET value = ?, updated_at = ? WHERE key = 'gemini_api_key'").run(enc, now);
      secretsEncryptedNow++;
    }

    const whRows = db
      .prepare("SELECT id, org_id, secret FROM enterprise_webhooks WHERE COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    const updWh = db.prepare('UPDATE enterprise_webhooks SET secret = ?, updated_at = ? WHERE id = ?');
    for (const w of whRows) {
      if (w.secret && !String(w.secret).startsWith('ekov1:')) {
        const enc = encryptSecret(w.secret, { db, orgId: w.org_id || orgId, context: 'vault:secrets' });
        updWh.run(enc, now, w.id);
        secretsEncryptedNow++;
      }
    }

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'vault.encrypt_existing',
      target_type: 'vault',
      target_id: orgId,
      detail: {
        chunks: chunkStats,
        recordings_encrypted_now: recordingsEncryptedNow,
        secrets_encrypted_now: secretsEncryptedNow,
      },
    });

    res.json({
      ok: true,
      chunks: chunkStats,
      recordings_encrypted_now: recordingsEncryptedNow,
      secrets_encrypted_now: secretsEncryptedNow,
    });
  });

  router.post('/admin/vault/rotate-key', requireAuth, requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);

    const botKeyRow = db.prepare("SELECT value FROM bot_settings WHERE key = 'gemini_api_key'").get();
    const plainBotKey = botKeyRow?.value
      ? decryptSecret(botKeyRow.value, { db, orgId, context: 'vault:secrets' })
      : '';

    const whRows = db
      .prepare("SELECT id, org_id, secret FROM enterprise_webhooks WHERE COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    const plainWebhooks = whRows
      .filter((w) => w.secret)
      .map((w) => ({
        id: w.id,
        orgId: w.org_id || orgId,
        plain: decryptSecret(w.secret, { db, orgId: w.org_id || orgId, context: 'vault:secrets' }),
      }));

    const { keyVersion, rotatedAt } = rotateOrgDek(db, orgId);

    let reencryptedSecrets = 0;
    const now = new Date().toISOString();
    if (plainBotKey) {
      const reEnc = encryptSecret(plainBotKey, { db, orgId, context: 'vault:secrets' });
      db.prepare("UPDATE bot_settings SET value = ?, updated_at = ? WHERE key = 'gemini_api_key'").run(reEnc, now);
      reencryptedSecrets++;
    }

    const updWh = db.prepare('UPDATE enterprise_webhooks SET secret = ?, updated_at = ? WHERE id = ?');
    for (const w of plainWebhooks) {
      if (w.plain) {
        const reEnc = encryptSecret(w.plain, { db, orgId: w.orgId, context: 'vault:secrets' });
        updWh.run(reEnc, now, w.id);
        reencryptedSecrets++;
      }
    }

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'vault.rotate_key',
      target_type: 'vault',
      target_id: orgId,
      detail: { key_version: keyVersion, rotated_at: rotatedAt, reencrypted_secrets: reencryptedSecrets },
    });

    res.json({
      ok: true,
      key_version: keyVersion,
      rotated_at: rotatedAt,
      reencrypted_secrets: reencryptedSecrets,
    });
  });

  router.get('/admin/vault/audit-verify', requireAuth, (req, res) => {
    if (!canReadVault(db, req.user)) {
      return res.status(403).json({ error: 'Không đủ quyền kiểm định nhật ký' });
    }
    const orgId = getUserOrgId(req);
    res.json(verifyAuditChain(db, orgId));
  });

  router.post('/admin/vault/backup', requireAuth, requirePermission(db, '*'), (req, res) => {
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const dek = ensureOrgDek(db, orgId);
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });

    const id = `vbak-${uuid().slice(0, 8)}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `ekoflow-backup-${stamp}-${id}.ekobak`;
    const bakPath = path.join(BACKUPS_DIR, fileName);
    const tmpSnap = path.join(BACKUPS_DIR, `snap-${id}-${process.pid}.sqlite`);

    try {
      const escaped = tmpSnap.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
      fs.copyFileSync(tmpSnap, bakPath);
      encryptFileInPlace(bakPath, 'vault:backup');

      const stat = fs.statSync(bakPath);
      const hash = sha256File(bakPath);
      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO vault_backups
         (id, org_id, file_name, storage_path, size_bytes, sha256, key_version, status, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ).run(id, orgId, fileName, bakPath, stat.size, hash, dek.keyVersion, 'verified', req.user.id, now);

      const backup = db.prepare('SELECT * FROM vault_backups WHERE id = ?').get(id);
      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'vault.backup_created',
        target_type: 'vault_backup',
        target_id: id,
        detail: { file_name: fileName, size_bytes: stat.size },
      });

      res.status(201).json({ backup });
    } catch (err) {
      if (fs.existsSync(bakPath)) {
        try { fs.unlinkSync(bakPath); } catch {}
      }
      res.status(500).json({ error: err?.message || 'Không thể tạo bản sao lưu mã hóa' });
    } finally {
      if (fs.existsSync(tmpSnap)) {
        try { fs.unlinkSync(tmpSnap); } catch {}
      }
    }
  });

  router.get('/admin/vault/backups', requireAuth, (req, res) => {
    if (!canReadVault(db, req.user)) {
      return res.status(403).json({ error: 'Không đủ quyền xem danh sách sao lưu' });
    }
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const backups = db
      .prepare("SELECT * FROM vault_backups WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC")
      .all(orgId);
    res.json({ backups });
  });

  router.post('/admin/vault/backups/:id/verify', requireAuth, requirePermission(db, '*'), (req, res) => {
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const rec = db
      .prepare("SELECT * FROM vault_backups WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!rec) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy bản sao lưu' });
    }

    if (!rec.storage_path || !fs.existsSync(rec.storage_path)) {
      db.prepare("UPDATE vault_backups SET status = 'missing' WHERE id = ?").run(rec.id);
      return res.status(404).json({ ok: false, integrity: 'missing', sha256_match: false, status: 'missing' });
    }

    const actualSha256 = sha256File(rec.storage_path);
    const sha256Match = actualSha256 === rec.sha256;
    const tmpCheck = path.join(os.tmpdir(), `ekoflow-verify-${rec.id}-${process.pid}-${Date.now()}.sqlite`);

    try {
      decryptFileToPath(rec.storage_path, tmpCheck, 'vault:backup');
      let tmpDb = null;
      let integrity = 'error';
      try {
        tmpDb = new DatabaseSync(tmpCheck, { readOnly: true });
        const row = tmpDb.prepare('PRAGMA integrity_check').get();
        integrity = row?.integrity_check || 'unknown';
      } finally {
        if (tmpDb) {
          try { tmpDb.close(); } catch {}
        }
      }

      const ok = Boolean(sha256Match && integrity === 'ok');
      const nextStatus = ok ? 'verified' : 'corrupted';
      db.prepare('UPDATE vault_backups SET status = ? WHERE id = ?').run(nextStatus, rec.id);
      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'vault.backup_verified',
        target_type: 'vault_backup',
        target_id: rec.id,
        detail: { ok, integrity, sha256_match: sha256Match },
      });

      res.json({ ok, integrity, sha256_match: sha256Match, status: nextStatus });
    } catch (err) {
      db.prepare("UPDATE vault_backups SET status = 'corrupted' WHERE id = ?").run(rec.id);
      res.status(500).json({
        ok: false,
        integrity: 'decrypt_failed',
        sha256_match: sha256Match,
        status: 'corrupted',
        error: err?.message || 'Lỗi giải mã bản sao lưu',
      });
    } finally {
      if (fs.existsSync(tmpCheck)) {
        try { fs.unlinkSync(tmpCheck); } catch {}
      }
    }
  });

  // A plain link can't carry the Authorization header, and a session token in the URL ends up
  // in browser history and server logs. So the app asks for a one-time ticket first: it works
  // once, for one backup, for one minute.
  const downloadTickets = new Map();
  const TICKET_TTL_MS = 60_000;
  function pruneTickets() {
    const now = Date.now();
    for (const [k, v] of downloadTickets) if (v.expires < now) downloadTickets.delete(k);
  }

  router.post('/admin/vault/backups/:id/download-ticket', requireAuth, requirePermission(db, '*'), (req, res) => {
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const rec = db
      .prepare("SELECT id FROM vault_backups WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!rec) return res.status(404).json({ error: 'Tệp sao lưu không tồn tại' });
    pruneTickets();
    const ticket = crypto.randomBytes(24).toString('base64url');
    downloadTickets.set(ticket, { userId: req.user.id, backupId: rec.id, expires: Date.now() + TICKET_TTL_MS });
    res.json({ ticket, expires_in: TICKET_TTL_MS / 1000, url: `/api/admin/vault/backups/${encodeURIComponent(rec.id)}/download?ticket=${ticket}` });
  });

  router.get('/admin/vault/backups/:id/download', (req, res) => {
    const cookies = parseCookies(req.headers.cookie || '');
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = bearer || cookies.ekoflow_session || '';

    let authedUser = null;
    const ticketValue = String(req.query.ticket || '').trim();
    if (!rawToken && ticketValue) {
      const t = downloadTickets.get(ticketValue);
      downloadTickets.delete(ticketValue);
      if (t && t.expires >= Date.now() && t.backupId === req.params.id) {
        authedUser = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(t.userId) || null;
      }
    } else {
      const validated = rawToken ? validateSessionToken(db, rawToken) : null;
      authedUser = validated?.user || null;
    }
    if (!authedUser) {
      return res.status(401).json({ error: 'Chưa xác thực phiên tải sao lưu' });
    }
    if (!hasPermission(db, authedUser, '*')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên mới có thể tải bản sao lưu' });
    }
    if (!canManageWholeDbBackups(db, authedUser)) return denyWholeDbBackup(res);

    const orgId = authedUser.active_org_id || 'org-ekotech';
    const rec = db
      .prepare("SELECT * FROM vault_backups WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!rec || !rec.storage_path || !fs.existsSync(rec.storage_path)) {
      return res.status(404).json({ error: 'Tệp sao lưu không tồn tại' });
    }

    writeAudit(db, {
      actor_id: authedUser.id,
      org_id: orgId,
      action: 'vault.backup_downloaded',
      target_type: 'vault_backup',
      target_id: rec.id,
      detail: { file_name: rec.file_name },
    });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${rec.file_name}"`);
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(rec.storage_path).pipe(res);
  });

  router.post('/admin/vault/backups/:id/inspect', requireAuth, requirePermission(db, '*'), (req, res) => {
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const rec = db
      .prepare("SELECT * FROM vault_backups WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!rec) return res.status(404).json({ error: 'Không tìm thấy bản sao lưu' });
    if (!rec.storage_path || !fs.existsSync(rec.storage_path)) {
      return res.status(404).json({ error: 'Tệp sao lưu không tồn tại trên ổ đĩa' });
    }

    const tmpInspect = path.join(os.tmpdir(), `ekoflow-inspect-${rec.id}-${process.pid}-${Date.now()}.sqlite`);
    try {
      decryptFileToPath(rec.storage_path, tmpInspect, 'vault:backup');
      let tmpDb = null;
      const counts = {};
      let integrity = 'unknown';
      try {
        tmpDb = new DatabaseSync(tmpInspect, { readOnly: true });
        integrity = tmpDb.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown';
        const targetTables = [
          'users',
          'channels',
          'messages',
          'tasks',
          'docs',
          'emails',
          'spreadsheets',
          'base_tables',
          'base_records',
          'approvals',
          'cloud_files',
          'audit_logs',
        ];
        for (const tbl of targetTables) {
          try {
            const exists = tmpDb
              .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
              .get(tbl);
            counts[tbl] = exists ? Number(tmpDb.prepare(`SELECT COUNT(*) as c FROM ${tbl}`).get()?.c || 0) : 0;
          } catch {
            counts[tbl] = 0;
          }
        }
      } finally {
        if (tmpDb) {
          try { tmpDb.close(); } catch {}
        }
      }

      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'vault.backup_inspected',
        target_type: 'vault_backup',
        target_id: rec.id,
        detail: { integrity, tables: Object.keys(counts).length },
      });

      res.json({
        id: rec.id,
        file_name: rec.file_name,
        integrity,
        size_bytes: rec.size_bytes,
        key_version: rec.key_version,
        created_at: rec.created_at,
        counts,
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Không thể giải mã để xem nội dung sao lưu' });
    } finally {
      if (fs.existsSync(tmpInspect)) {
        try { fs.unlinkSync(tmpInspect); } catch {}
      }
    }
  });

  router.delete('/admin/vault/backups/:id', requireAuth, requirePermission(db, '*'), (req, res) => {
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const rec = db
      .prepare("SELECT * FROM vault_backups WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!rec) return res.status(404).json({ error: 'Không tìm thấy bản sao lưu' });

    if (rec.storage_path && fs.existsSync(rec.storage_path)) {
      try { fs.unlinkSync(rec.storage_path); } catch {}
    }
    db.prepare('DELETE FROM vault_backups WHERE id = ?').run(rec.id);

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'vault.backup_deleted',
      target_type: 'vault_backup',
      target_id: rec.id,
      detail: { file_name: rec.file_name },
    });

    res.json({ ok: true, id: rec.id });
  });

  router.post('/admin/vault/backups/prune', requireAuth, requirePermission(db, '*'), (req, res) => {
    if (!canManageWholeDbBackups(db, req.user)) return denyWholeDbBackup(res);
    const orgId = getUserOrgId(req);
    const keep = Math.min(50, Math.max(1, Number(req.body?.keep) || 5));
    const rows = db
      .prepare("SELECT * FROM vault_backups WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC")
      .all(orgId);
    const toDelete = rows.slice(keep);
    for (const rec of toDelete) {
      if (rec.storage_path && fs.existsSync(rec.storage_path)) {
        try { fs.unlinkSync(rec.storage_path); } catch {}
      }
      db.prepare('DELETE FROM vault_backups WHERE id = ?').run(rec.id);
    }
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'vault.backups_pruned',
      target_type: 'vault_backup',
      target_id: orgId,
      detail: { keep, deleted_count: toDelete.length, remaining_count: rows.length - toDelete.length },
    });
    res.json({
      ok: true,
      keep,
      deleted_count: toDelete.length,
      remaining_count: rows.length - toDelete.length,
    });
  });

  return router;
}
