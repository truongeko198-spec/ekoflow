import { execFile } from 'node:child_process';
import express from 'express';
import { requirePermission, writeAudit } from '../auth.mjs';
import { getDiskStatus, getLatestBackupRun } from '../utils/pilotBackup.mjs';
import { getPilotMailDriverStatus, sendPilotMail } from '../utils/pilotMailer.mjs';

/**
 * R32 mục 2 + mục 1 bản gọn: trang Tự kiểm tra hệ thống cho admin.
 * Mỗi dòng: { key, status: 'ok'|'warn'|'error'|'info', value, detail } — không bao giờ chứa secret.
 * Client tự dịch nhãn và câu hướng dẫn theo key/status.
 */

const BACKUP_STALE_HOURS = 36;
const CLOCK_WARN_SEC = 5;
const CLOCK_ERROR_SEC = 30; // TOTP chỉ cho lệch ±30 giây

function envSet(name) {
  return Boolean(String(process.env[name] || '').trim());
}

function row(key, status, value = null, detail = null) {
  return { key, status, value, detail };
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 4000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
}

export function checkHttps(req) {
  const pubBase = String(process.env.PUBLIC_BASE_URL || '').trim().toLowerCase();
  const xfp = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const secure = pubBase.startsWith('https://') || Boolean(req?.secure) || xfp === 'https';
  const host = String(req?.get?.('host') || '').toLowerCase();
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  if (secure) return row('https', 'ok', 'https');
  // Chạy thử trên chính máy chủ thì http://localhost vẫn dùng được.
  return row('https', isLocal ? 'info' : 'warn', 'http');
}

export async function checkPublicUrl() {
  const base = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base) return row('public_url', 'warn', null, 'not_set');
  if (!/^https?:\/\//i.test(base)) return row('public_url', 'error', base, 'bad_format');
  try {
    const resp = await fetchWithTimeout(`${base}/api/health`, { headers: { Accept: 'application/json' } });
    if (!resp.ok) return row('public_url', 'error', base, `http_${resp.status}`);
    const data = await resp.json().catch(() => null);
    if (!data || typeof data !== 'object' || !('service' in data)) return row('public_url', 'error', base, 'not_ekoflow');
    return row('public_url', 'ok', base);
  } catch (err) {
    return row('public_url', 'error', base, err?.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
}

export function checkMail() {
  const st = getPilotMailDriverStatus();
  if (!st.configured) return row('mail', 'warn', null, 'not_configured');
  const fromSet = envSet('MAIL_FROM');
  return row('mail', fromSet ? 'ok' : 'warn', st.driver, fromSet ? null : 'no_from');
}

export function checkGoogle() {
  const id = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const secret = envSet('GOOGLE_CLIENT_SECRET');
  if (!id && !secret) return row('google', 'info', null, 'not_configured');
  if (!id || !secret) return row('google', 'error', null, !id ? 'missing_id' : 'missing_secret');
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id)) return row('google', 'warn', null, 'id_format');
  return row('google', 'ok', 'env');
}

export function googleSetupValues(req) {
  const pubBase = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  const explicit = String(process.env.GOOGLE_REDIRECT_URI || '').trim();
  const proto = req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : req.protocol || 'http';
  const origin = pubBase || `${proto}://${req.get('host') || 'localhost:3840'}`;
  return {
    javascript_origin: origin,
    redirect_uri: explicit || `${origin}/api/auth/google/callback`,
  };
}

export function checkTurn(db, orgId) {
  // Nguồn TURN theo thứ tự ưu tiên khi cấp /api/rtc/config.
  if (envSet('CF_TURN_KEY_ID') && envSet('CF_TURN_API_TOKEN')) return row('turn', 'ok', 'cloudflare');
  const iceJson = String(process.env.EKOFLOW_ICE_SERVERS_JSON || '').trim();
  if (iceJson) {
    try {
      const list = JSON.parse(iceJson);
      const urls = (Array.isArray(list) ? list : []).flatMap((s) => (Array.isArray(s?.urls) ? s.urls : [s?.urls])).map(String);
      if (urls.some((u) => /^turns?:/i.test(u))) return row('turn', 'ok', 'env_json');
      return row('turn', 'warn', 'stun_only', 'no_turn');
    } catch {
      return row('turn', 'error', 'env_json', 'bad_json');
    }
  }
  const readSetting = (key) => {
    try {
      return db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(key)?.value || '';
    } catch {
      return '';
    }
  };
  const orgTurn = readSetting(`${orgId}:rtc_turn_url`) || (orgId === 'org-ekotech' ? readSetting('rtc_turn_url') : '');
  if (orgTurn) return row('turn', 'ok', 'admin_saved');
  if (readSetting('platform-global:rtc_turn_url')) return row('turn', 'ok', 'platform_saved');
  if (envSet('EKOFLOW_TURN_URL')) return row('turn', 'ok', 'env');
  return row('turn', 'warn', 'stun_only', 'no_turn');
}

export function checkBackup(db, now = Date.now()) {
  const last = getLatestBackupRun(db);
  if (!last) return row('backup', 'warn', null, 'never');
  const at = Date.parse(last.finished_at || last.started_at || '');
  const ageHours = Number.isFinite(at) ? Math.round(((now - at) / 3600000) * 10) / 10 : null;
  const value = { at: last.finished_at || last.started_at, size_bytes: Number(last.size_bytes || 0), file_count: Number(last.file_count || 0), age_hours: ageHours };
  if (String(last.status || 'ok') !== 'ok') return row('backup', 'error', value, 'failed');
  if (ageHours === null || ageHours > BACKUP_STALE_HOURS) return row('backup', 'warn', value, 'stale');
  return row('backup', 'ok', value);
}

export function checkDisk(dataDir) {
  const d = getDiskStatus(dataDir);
  if (!d) return row('disk', 'info', null, 'unknown');
  const status = d.free_pct < 10 ? 'error' : d.free_pct < 20 ? 'warn' : 'ok';
  return row('disk', status, d);
}

export function checkSmart() {
  const device = String(process.env.EKOFLOW_SMART_DEVICE || '').trim();
  if (!device) return Promise.resolve(row('smart', 'info', null, 'not_set'));
  if (!/^[A-Za-z0-9/_:.\\-]+$/.test(device)) return Promise.resolve(row('smart', 'error', null, 'bad_device'));
  return new Promise((resolve) => {
    execFile('smartctl', ['-H', device], { timeout: 5000 }, (err, stdout) => {
      const out = String(stdout || '');
      if (/PASSED|SMART Health Status:\s*OK/i.test(out)) return resolve(row('smart', 'ok', device));
      if (/FAILED/i.test(out)) return resolve(row('smart', 'error', device, 'failing'));
      if (err && err.code === 'ENOENT') return resolve(row('smart', 'info', device, 'no_smartctl'));
      return resolve(row('smart', 'warn', device, 'unreadable'));
    });
  });
}

export async function checkClock() {
  const target = String(process.env.EKOFLOW_TIME_CHECK_URL || 'https://www.cloudflare.com').trim();
  if (!target || target === 'off') return row('clock', 'info', null, 'disabled');
  try {
    const t0 = Date.now();
    const resp = await fetchWithTimeout(target, { method: 'HEAD' });
    const t1 = Date.now();
    const dateHeader = resp.headers.get('date');
    const remote = Date.parse(dateHeader || '');
    if (!Number.isFinite(remote)) return row('clock', 'info', null, 'no_date');
    // HTTP Date chỉ chính xác tới giây; lấy mốc giữa lúc gửi và nhận.
    const skewSec = Math.round(((t0 + t1) / 2 - remote) / 1000);
    const abs = Math.abs(skewSec);
    const status = abs >= CLOCK_ERROR_SEC ? 'error' : abs >= CLOCK_WARN_SEC ? 'warn' : 'ok';
    return row('clock', status, { skew_sec: skewSec });
  } catch {
    return row('clock', 'info', null, 'unreachable');
  }
}

export function checkAi(db, orgId) {
  const read = (key) => {
    try {
      return db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(key)?.value || '';
    } catch {
      return '';
    }
  };
  const has = Boolean(read(`${orgId}:gemini_api_key`) || (orgId === 'org-ekotech' && read('gemini_api_key')));
  return has ? row('ai', 'ok', 'org_key') : row('ai', 'warn', null, 'no_key');
}

export function checkDatabase(db) {
  try {
    db.prepare('SELECT 1').get();
    return row('database', 'ok');
  } catch {
    return row('database', 'error', null, 'query_failed');
  }
}

export async function collectDiagnostics({ db, dataDir, req, version }) {
  const orgId = req.user?.active_org_id || 'org-ekotech';
  const [publicUrl, smart, clock] = await Promise.all([checkPublicUrl(), checkSmart(), checkClock()]);
  const rows = [
    checkDatabase(db),
    checkHttps(req),
    publicUrl,
    checkMail(),
    checkGoogle(),
    checkTurn(db, orgId),
    checkAi(db, orgId),
    checkBackup(db),
    checkDisk(dataDir),
    smart,
    clock,
  ];
  const summary = { ok: 0, warn: 0, error: 0, info: 0 };
  for (const r of rows) summary[r.status] = (summary[r.status] || 0) + 1;
  return {
    generated_at: new Date().toISOString(),
    version,
    uptime_sec: Math.round(process.uptime()),
    node: process.version,
    summary,
    rows,
    google_setup: googleSetupValues(req),
  };
}

export function createSystemDiagnosticsRouter({ db, dataDir, version = '3.1.0' }) {
  const router = express.Router();
  const adminOnly = requirePermission(db, '*');

  router.get('/admin/diagnostics', adminOnly, async (req, res, next) => {
    try {
      res.json(await collectDiagnostics({ db, dataDir, req, version }));
    } catch (err) {
      next(err);
    }
  });

  // Gửi thư thử tới chính email của admin đang đăng nhập (không nhận địa chỉ khác để tránh bị lạm dụng).
  const lastTestMail = new Map();
  router.post('/admin/diagnostics/test-mail', adminOnly, async (req, res) => {
    const to = String(req.user?.email || '').trim();
    if (!to) return res.status(400).json({ error: 'Tài khoản không có email', code: 'NO_EMAIL' });
    if (!getPilotMailDriverStatus().configured) {
      return res.status(503).json({ error: 'Chưa cấu hình gửi mail', code: 'MAIL_NOT_CONFIGURED' });
    }
    const prev = lastTestMail.get(req.user.id) || 0;
    if (Date.now() - prev < 60_000) {
      return res.status(429).json({ error: 'Vui lòng đợi 1 phút trước khi gửi lại', code: 'TEST_MAIL_COOLDOWN' });
    }
    lastTestMail.set(req.user.id, Date.now());
    try {
      const result = await sendPilotMail({
        to,
        subject: '[EkoFlow] Thư thử từ trang chẩn đoán',
        text: 'Đây là thư thử từ trang Chẩn đoán hệ thống của EkoFlow. Nếu bạn nhận được thư này, mail hệ thống đang hoạt động.\n\nThis is a test email from the EkoFlow System diagnostics page.\n\n— EkoFlow',
      });
      try {
        writeAudit(db, {
          actor_id: req.user.id,
          org_id: req.user.active_org_id || 'org-ekotech',
          action: 'admin.diagnostics_test_mail',
          target_type: 'user',
          target_id: req.user.id,
          detail: { driver: result.driver },
        });
      } catch {}
      return res.json({ ok: true, driver: result.driver, to });
    } catch (err) {
      return res.status(502).json({ error: err?.message || 'Gửi thư thất bại', code: err?.code || 'MAIL_SEND_FAILED' });
    }
  });

  return router;
}
