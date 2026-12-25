import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { getClientIp } from './utils/clientIp.mjs';
import { getLatestBackupRun, runPilotBackup, verifyAndRestoreBackup } from './utils/pilotBackup.mjs';
import { checkHealthAndAlert } from '../cloud/health-worker/src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const FIVE_GB = 5 * 1024 * 1024 * 1024;

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}:`, err?.stack || err);
  }
}

function makeClient(baseUrl, defaultHeaders = {}) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    getToken() {
      return token;
    },
    async req(method, urlPath, body, extraHeaders = {}) {
      const headers = { 'Content-Type': 'application/json', ...defaultHeaders, ...extraHeaders };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: resp.status, data };
    },
    async uploadRaw(filename, buf) {
      const fd = new FormData();
      fd.append('files', new Blob([buf], { type: 'text/plain' }), filename);
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers,
        body: fd,
      });
      const data = await resp.json().catch(() => ({}));
      return { status: resp.status, data };
    },
  };
}

function startMockResendServer() {
  const sentEmails = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/emails') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const m = String(body.text || '').match(/\b(\d{6})\b/);
        sentEmails.push({
          to: Array.isArray(body.to) ? body.to[0] : body.to,
          subject: body.subject || '',
          text: body.text || '',
          otpCode: m ? m[1] : null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `re_${Date.now()}` }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        sentEmails,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function waitForHealth(proc, baseUrl) {
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) {
      throw new Error(`Server exited early with code ${proc.exitCode}`);
    }
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once('exit', () => resolve());
    try {
      proc.kill('SIGTERM');
    } catch {
      resolve();
    }
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
      resolve();
    }, 2000);
  });
}

async function run() {
  console.log('\n=== R33 Pilot Ops Tests (Lượt B: B1–B5) ===');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r33-ops-'));
  const mockResend = await startMockResendServer();
  let serverProc = null;

  try {
    await test('B2: runPilotBackup + restore --dry-run (PRAGMA integrity_check) + --confirm restore', async () => {
      const bkpWork = path.join(tmpRoot, 'b2-backup');
      const dbPath = path.join(bkpWork, 'data', 'ekoflow-v2.db');
      const uploadsDir = path.join(bkpWork, 'data', 'uploads');
      const destRoot = path.join(bkpWork, 'dest');
      const restoreDb = path.join(bkpWork, 'restored', 'ekoflow-v2.db');
      const restoreUploads = path.join(bkpWork, 'restored', 'uploads');

      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      fs.mkdirSync(uploadsDir, { recursive: true });
      fs.writeFileSync(path.join(uploadsDir, 'pilot-doc.txt'), 'EkoFlow pilot upload check #1', 'utf8');

      const seedDb = new DatabaseSync(dbPath);
      seedDb.exec(`
        CREATE TABLE IF NOT EXISTS sample_items (id TEXT PRIMARY KEY, label TEXT);
        CREATE TABLE IF NOT EXISTS backup_runs (
          id TEXT PRIMARY KEY,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          status TEXT NOT NULL DEFAULT 'running',
          size_bytes INTEGER NOT NULL DEFAULT 0,
          file_count INTEGER NOT NULL DEFAULT 0,
          destination TEXT DEFAULT '',
          backup_type TEXT NOT NULL DEFAULT 'daily',
          message TEXT DEFAULT ''
        );
        INSERT INTO sample_items (id, label) VALUES ('item-1', 'Alpha'), ('item-2', 'Beta');
      `);

      const backupRes = runPilotBackup({
        dbPath,
        uploadsDir,
        destRoot,
        backupType: 'daily',
        dbInstance: seedDb,
      });

      assert.equal(backupRes.ok, true);
      assert.equal(fs.existsSync(backupRes.dbPath), true);
      assert.equal(fs.existsSync(path.join(backupRes.snapDir, 'manifest.json')), true);
      assert.equal(fs.existsSync(path.join(backupRes.uploadsDir, 'pilot-doc.txt')), true);

      const latest = getLatestBackupRun(seedDb);
      assert.ok(latest);
      assert.equal(latest.id, backupRes.id);
      assert.equal(latest.status, 'ok');
      seedDb.close();

      // Verify dry-run API + CLI
      const dryRes = verifyAndRestoreBackup({ backupDir: backupRes.snapDir, dryRun: true });
      assert.equal(dryRes.ok, true);
      assert.equal(dryRes.integrity_check, 'ok');
      assert.ok(dryRes.tables_count >= 2);
      assert.ok(dryRes.total_rows >= 2);
      assert.equal(dryRes.upload_files, 1);
      assert.equal(dryRes.dry_run, true);
      assert.equal(dryRes.applied, false);

      const cliOut = execFileSync(
        process.execPath,
        [path.join(__dirname, 'utils', 'pilotBackup.mjs'), 'restore', '--source', backupRes.snapDir, '--dry-run'],
        { encoding: 'utf8' },
      );
      const cliJson = JSON.parse(cliOut);
      assert.equal(cliJson.integrity_check, 'ok');
      assert.equal(cliJson.applied, false);

      // Apply restore to fresh directory
      const applyRes = verifyAndRestoreBackup({
        backupDir: backupRes.snapDir,
        dbTarget: restoreDb,
        uploadsTarget: restoreUploads,
        dryRun: false,
        confirm: true,
      });
      assert.equal(applyRes.applied, true);
      assert.equal(fs.existsSync(restoreDb), true);
      assert.equal(fs.readFileSync(path.join(restoreUploads, 'pilot-doc.txt'), 'utf8'), 'EkoFlow pilot upload check #1');

      const checkRestored = new DatabaseSync(restoreDb, { readOnly: true });
      const rows = checkRestored.prepare('SELECT COUNT(*) as c FROM sample_items').get();
      assert.equal(rows.c, 2);
      checkRestored.close();
    });

    await test('B1: getClientIp trusts CF-Connecting-IP ONLY from loopback when EKOFLOW_BEHIND_CLOUDFLARE=1', async () => {
      const prevFlag = process.env.EKOFLOW_BEHIND_CLOUDFLARE;
      try {
        process.env.EKOFLOW_BEHIND_CLOUDFLARE = '0';
        assert.equal(
          getClientIp({ headers: { 'cf-connecting-ip': '203.0.113.55' }, socket: { remoteAddress: '127.0.0.1' }, ip: '127.0.0.1' }),
          '127.0.0.1',
        );

        process.env.EKOFLOW_BEHIND_CLOUDFLARE = '1';
        assert.equal(
          getClientIp({ headers: { 'cf-connecting-ip': '203.0.113.55' }, socket: { remoteAddress: '198.51.100.7' }, ip: '198.51.100.7' }),
          '198.51.100.7',
        );
        assert.equal(
          getClientIp({ headers: { 'cf-connecting-ip': '203.0.113.55' }, socket: { remoteAddress: '::ffff:127.0.0.1' }, ip: '::ffff:127.0.0.1' }),
          '203.0.113.55',
        );
      } finally {
        if (prevFlag === undefined) delete process.env.EKOFLOW_BEHIND_CLOUDFLARE;
        else process.env.EKOFLOW_BEHIND_CLOUDFLARE = prevFlag;
      }
    });

    // Spawn dual-app EkoFlow server in isolated temp dir
    const APP_PORT = 3983;
    const OPS_PORT = 3984;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
    const serverDataDir = path.join(tmpRoot, 'srv-data');
    const serverDbPath = path.join(serverDataDir, 'ekoflow-v2.db');
    fs.mkdirSync(serverDataDir, { recursive: true });

    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r33-ops-secret-key',
        EKOFLOW_DATA_ROOT: serverDataDir,
        EKOFLOW_DB_PATH: serverDbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
        EKOFLOW_BEHIND_CLOUDFLARE: '1',
        RESEND_API_KEY: 're_mock_ops_key',
        RESEND_API_BASE_URL: mockResend.baseUrl,
        MAIL_FROM: 'EkoFlow <noreply@ekotech.io.vn>',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });

    await waitForHealth(serverProc, APP_BASE);
    await waitForHealth(serverProc, OPS_BASE);

    const appGuest = makeClient(APP_BASE);
    const opsAuth = await makeClient(OPS_BASE).req('POST', '/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsAuth.status, 200, `Ops login failed: ${serverErr}`);
    const opsClient = makeClient(OPS_BASE, { 'x-platform-ops-key': 'r33-ops-secret-key' });
    opsClient.setToken(opsAuth.data.token);

    // 1) Unverified admin company + 2) Verified admin company
    const unvReg = await appGuest.req('POST', '/api/auth/register', {
      name: 'Unverified Founder',
      email: 'unverified-admin@pilot-ops.test',
      password: 'Password!123',
      company_name: 'Unverified Pilot Co',
    });
    assert.equal(unvReg.status, 201);
    const unverifiedOrgId = unvReg.data.user.active_org_id;

    const reqOtp = await appGuest.req('POST', '/api/auth/otp/request', {
      email: 'verified-admin@pilot-ops.test',
      locale: 'vi',
    });
    assert.equal(reqOtp.status, 200);
    const signupMail = mockResend.sentEmails.find((m) => m.to === 'verified-admin@pilot-ops.test');
    assert.ok(signupMail?.otpCode, 'Expected signup OTP delivered to mock Resend');

    const verOtp = await appGuest.req('POST', '/api/auth/otp/verify', {
      email: 'verified-admin@pilot-ops.test',
      code: signupMail.otpCode,
      name: 'Verified Founder',
    });
    assert.equal(verOtp.status, 200);

    const adminClient = makeClient(APP_BASE);
    adminClient.setToken(verOtp.data.token);

    const createdOrg = await adminClient.req('POST', '/api/orgs', {
      name: 'Verified Pilot Co',
      plan: 'Startup Free',
    });
    assert.equal(createdOrg.status, 201);
    const verifiedOrgId = createdOrg.data.organization.id;

    // Upload a small file so storage_used_bytes > 0
    const upRes = await adminClient.uploadRaw('quota-probe.txt', Buffer.from('Hello EkoFlow Pilot Storage Metrics!', 'utf8'));
    assert.equal(upRes.status, 201);

    await test('B4.1: Export and direct password reset Ops endpoints return 404; overview returns server_status + org storage', async () => {
      const expRes = await opsClient.req('GET', `/api/platform/orgs/${verifiedOrgId}/export`);
      assert.equal(expRes.status, 404);

      const resetRes = await opsClient.req('POST', `/api/platform/orgs/${verifiedOrgId}/reset-admin-password`, {});
      assert.equal(resetRes.status, 404);

      // Run a hot backup so backup_runs has a record (if not already populated)
      const bkpRes = await opsClient.req('POST', '/api/platform/backup/now', {});
      assert.equal(bkpRes.status, 200);

      const ov = await opsClient.req('GET', '/api/platform/overview');
      assert.equal(ov.status, 200);
      assert.ok(ov.data.server_status, 'overview must include server_status');
      assert.equal(typeof ov.data.server_status.uptime_sec, 'number');
      assert.ok(ov.data.server_status.memory_mb > 0);
      assert.ok(ov.data.server_status.disk && ov.data.server_status.disk.total_bytes > 0);

      const vOrg = ov.data.organizations.find((o) => o.id === verifiedOrgId);
      assert.ok(vOrg, 'Verified org must appear in overview.organizations');
      assert.equal(vOrg.name, 'Verified Pilot Co');
      assert.ok(vOrg.storage_used_bytes > 0, 'Org storage_used_bytes must reflect uploaded file');
      assert.equal(vOrg.storage_quota_bytes, FIVE_GB);
    });

    await test('B4.2: Support consent gating (default 2 hours) controls GET /diagnostics & can be revoked', async () => {
      // Blocked before consent
      const denied = await opsClient.req('GET', `/api/platform/orgs/${verifiedOrgId}/diagnostics`);
      assert.equal(denied.status, 403);
      assert.equal(denied.data.code, 'SUPPORT_ACCESS_REQUIRED');

      // Admin grants temporary support access (default 120 minutes)
      const grantRes = await adminClient.req('POST', '/api/support/access', { grant: true });
      assert.equal(grantRes.status, 200);
      assert.ok(grantRes.data.support_access_until);
      const diffMinutes = (new Date(grantRes.data.support_access_until).getTime() - Date.now()) / 60_000;
      assert.ok(diffMinutes >= 115 && diffMinutes <= 125, `Expected ~120m default, got ${diffMinutes.toFixed(1)}m`);

      // Diagnostics now returns 200
      const allowed = await opsClient.req('GET', `/api/platform/orgs/${verifiedOrgId}/diagnostics`);
      assert.equal(allowed.status, 200);
      assert.equal(allowed.data.support_access_active, true);

      // Admin revokes support access
      const revokeRes = await adminClient.req('POST', '/api/support/access', { grant: false });
      assert.equal(revokeRes.status, 200);
      assert.equal(revokeRes.data.support_access_until, null);

      const deniedAgain = await opsClient.req('GET', `/api/platform/orgs/${verifiedOrgId}/diagnostics`);
      assert.equal(deniedAgain.status, 403);
    });

    await test('B4.3: POST /send-admin-otp blocks unverified email, delivers 6-digit OTP to verified admin & writes org-visible audit', async () => {
      const failUnv = await opsClient.req('POST', `/api/platform/orgs/${unverifiedOrgId}/send-admin-otp`, {});
      assert.equal(failUnv.status, 400);
      assert.equal(failUnv.data.code, 'ADMIN_EMAIL_NOT_VERIFIED');

      const beforeCount = mockResend.sentEmails.length;
      const sendOk = await opsClient.req('POST', `/api/platform/orgs/${verifiedOrgId}/send-admin-otp`, {
        note: 'Ho tro admin dang nhap',
      });
      assert.equal(sendOk.status, 200);
      assert.equal(sendOk.data.ok, true);
      assert.equal(sendOk.data.user_email, 'verified-admin@pilot-ops.test');
      assert.equal(sendOk.data.code, undefined, 'OTP code must NEVER be returned in HTTP response');

      assert.equal(mockResend.sentEmails.length, beforeCount + 1);
      const delivered = mockResend.sentEmails[mockResend.sentEmails.length - 1];
      assert.equal(delivered.to, 'verified-admin@pilot-ops.test');
      assert.ok(/^\d{6}$/.test(delivered.otpCode || ''), 'Expected 6-digit OTP in email');

      // Admin uses the delivered OTP to log in
      const loginViaOtp = await appGuest.req('POST', '/api/auth/otp/verify', {
        email: 'verified-admin@pilot-ops.test',
        code: delivered.otpCode,
      });
      assert.equal(loginViaOtp.status, 200);
      assert.ok(loginViaOtp.data.token);

      // Org admin sees audit log entry for platform.send_admin_otp
      const audits = await adminClient.req('GET', '/api/admin/audit-logs');
      assert.equal(audits.status, 200);
      const logs = Array.isArray(audits.data) ? audits.data : audits.data?.logs || [];
      assert.ok(
        logs.some((l) => l.action === 'platform.send_admin_otp'),
        'Org Admin must see platform.send_admin_otp in org audit logs',
      );
    });

    await test('B3/B4.4: /api/health returns disk & backup metrics cleanly and health worker succeeds', async () => {
      const anonMain = await makeClient(APP_BASE).req('GET', '/api/health');
      assert.equal(anonMain.status, 200);
      assert.deepEqual(anonMain.data, { ok: true, service: 'ekoflow-v2' });
      const anonOps = await makeClient(OPS_BASE).req('GET', '/api/health');
      assert.equal(anonOps.status, 200);
      assert.deepEqual(anonOps.data, { ok: true, service: 'ekotech-platform-ops' });

      const platformMain = makeClient(APP_BASE);
      platformMain.setToken(opsAuth.data.token);
      const hMain = await platformMain.req('GET', '/api/health');
      assert.equal(hMain.status, 200);
      assert.equal(hMain.data.ok, true);
      assert.equal(hMain.data.db, 'ok');
      assert.equal(typeof hMain.data.uptime_sec, 'number');
      assert.ok(hMain.data.memory_mb > 0);
      assert.ok(hMain.data.disk && typeof hMain.data.disk.free_pct === 'number');
      assert.ok('backup' in hMain.data);

      const hOps = await opsClient.req('GET', '/api/health');
      assert.equal(hOps.status, 200);
      assert.equal(hOps.data.ok, true);
      assert.ok(hOps.data.disk && typeof hOps.data.disk.free_pct === 'number');
      assert.ok('backup' in hOps.data);

      const kvMap = new Map();
      const kvStore = {
        async get(k) {
          return kvMap.has(k) ? JSON.parse(kvMap.get(k)) : null;
        },
        async put(k, v) {
          kvMap.set(k, v);
        },
      };
      const workerRes = await checkHealthAndAlert({
        fetchFn: fetch,
        stateStore: kvStore,
        env: { HEALTH_URL: `${APP_BASE}/api/health` },
      });
      assert.equal(workerRes.ok, true);
      const unexpectedAlerts = workerRes.alertsSent.filter((a) => a.type !== 'disk_low');
      assert.equal(unexpectedAlerts.length, 0, `Unexpected worker alerts: ${JSON.stringify(unexpectedAlerts)}`);
      if (hMain.data.disk.free_pct >= 15) {
        assert.equal(workerRes.alertsSent.length, 0);
      } else {
        assert.equal(workerRes.alertsSent[0]?.type, 'disk_low');
      }
    });
  } finally {
    await stopProc(serverProc);
    await mockResend.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\nR33 Pilot Ops Summary: passed=${passed}, failed=${failed}`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
