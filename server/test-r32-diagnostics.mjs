import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  checkBackup,
  checkClock,
  checkDisk,
  checkGoogle,
  checkMail,
  checkTurn,
} from './routes/systemDiagnostics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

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

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  const restore = () => {
    for (const k of Object.keys(prev)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function makeClient(baseUrl) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    async req(method, urlPath, body) {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: resp.status, data, text };
    },
  };
}

/** Mock that answers HEAD with a Date header shifted by skewMs, and records Resend mails. */
function startMock(skewMs = 0) {
  const sent = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/emails') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, subject: body.subject || '' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `re_${Date.now()}` }));
      });
      return;
    }
    res.writeHead(200, { Date: new Date(Date.now() + skewMs).toUTCString() });
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, sent, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

async function waitForHealth(proc, baseUrl) {
  for (let i = 0; i < 75; i++) {
    if (proc.exitCode !== null) throw new Error(`Server exited early with code ${proc.exitCode}`);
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
  console.log('\n=== R32 System diagnostics ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r32-diag-'));
  const okMock = await startMock(0);
  const skewMock = await startMock(120_000);
  let serverProc = null;

  try {
    await test('Unit: Google, mail and TURN rows report env status without leaking secrets', async () => {
      withEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined }, () => {
        assert.equal(checkGoogle().status, 'info');
      });
      withEnv({ GOOGLE_CLIENT_ID: '1234-abc.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: undefined }, () => {
        const r = checkGoogle();
        assert.equal(r.status, 'error');
        assert.equal(r.detail, 'missing_secret');
      });
      withEnv({ GOOGLE_CLIENT_ID: 'not-a-client-id', GOOGLE_CLIENT_SECRET: 'shh-secret' }, () => {
        assert.equal(checkGoogle().detail, 'id_format');
      });
      withEnv({ GOOGLE_CLIENT_ID: '1234-abc.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'shh-secret' }, () => {
        const r = checkGoogle();
        assert.equal(r.status, 'ok');
        assert.ok(!JSON.stringify(r).includes('shh-secret'));
      });

      withEnv({ RESEND_API_KEY: undefined, SMTP_HOST: undefined }, () => {
        assert.equal(checkMail().status, 'warn');
        assert.equal(checkMail().detail, 'not_configured');
      });
      withEnv({ RESEND_API_KEY: 're_secret_value', MAIL_FROM: 'EkoFlow <noreply@x.vn>' }, () => {
        const r = checkMail();
        assert.equal(r.status, 'ok');
        assert.equal(r.value, 'resend');
        assert.ok(!JSON.stringify(r).includes('re_secret_value'));
      });

      const db = new DatabaseSync(':memory:');
      db.exec('CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
      const turnEnv = { CF_TURN_KEY_ID: undefined, CF_TURN_API_TOKEN: undefined, EKOFLOW_ICE_SERVERS_JSON: undefined, EKOFLOW_TURN_URL: undefined };
      withEnv(turnEnv, () => {
        assert.equal(checkTurn(db, 'org-a').status, 'warn');
        db.prepare('INSERT INTO bot_settings (key, value, updated_at) VALUES (?,?,?)').run('org-a:rtc_turn_url', 'turn:t.example:3478', 'now');
        assert.equal(checkTurn(db, 'org-a').value, 'admin_saved');
        assert.equal(checkTurn(db, 'org-b').status, 'warn');
      });
      withEnv({ ...turnEnv, EKOFLOW_ICE_SERVERS_JSON: JSON.stringify([{ urls: 'stun:s.example:3478' }]) }, () => {
        assert.equal(checkTurn(db, 'org-b').detail, 'no_turn');
      });
      withEnv({ ...turnEnv, EKOFLOW_ICE_SERVERS_JSON: '{bad' }, () => {
        assert.equal(checkTurn(db, 'org-b').status, 'error');
      });
      withEnv({ ...turnEnv, CF_TURN_KEY_ID: 'k', CF_TURN_API_TOKEN: 'token-secret' }, () => {
        const r = checkTurn(db, 'org-b');
        assert.equal(r.value, 'cloudflare');
        assert.ok(!JSON.stringify(r).includes('token-secret'));
      });
      db.close();
    });

    await test('Unit: backup row flags missing, failed and stale backups; disk row reads free space', async () => {
      const db = new DatabaseSync(':memory:');
      db.exec(`CREATE TABLE backup_runs (id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL DEFAULT 'running',
        size_bytes INTEGER NOT NULL DEFAULT 0, file_count INTEGER NOT NULL DEFAULT 0, destination TEXT DEFAULT '', backup_type TEXT NOT NULL DEFAULT 'daily', message TEXT DEFAULT '')`);
      assert.equal(checkBackup(db).detail, 'never');
      const now = Date.now();
      const ins = db.prepare('INSERT INTO backup_runs (id, started_at, finished_at, status, size_bytes, file_count) VALUES (?,?,?,?,?,?)');
      ins.run('b-old', new Date(now - 72 * 3600_000).toISOString(), new Date(now - 72 * 3600_000).toISOString(), 'ok', 1000, 3);
      assert.equal(checkBackup(db, now).detail, 'stale');
      ins.run('b-fail', new Date(now - 3600_000).toISOString(), new Date(now - 3600_000).toISOString(), 'error', 0, 0);
      assert.equal(checkBackup(db, now).status, 'error');
      ins.run('b-new', new Date(now - 60_000).toISOString(), new Date(now - 60_000).toISOString(), 'ok', 2048, 5);
      const fresh = checkBackup(db, now);
      assert.equal(fresh.status, 'ok');
      assert.equal(fresh.value.size_bytes, 2048);
      db.close();

      const disk = checkDisk(tmpRoot);
      assert.ok(['ok', 'warn', 'error', 'info'].includes(disk.status));
      if (disk.value) assert.ok(disk.value.free_bytes > 0);
    });

    await test('Unit: clock row compares server time with an HTTP Date header', async () => {
      const ok = await withEnv({ EKOFLOW_TIME_CHECK_URL: okMock.url }, () => checkClock());
      assert.equal(ok.status, 'ok');
      assert.ok(Math.abs(ok.value.skew_sec) <= 2);
      const skewed = await withEnv({ EKOFLOW_TIME_CHECK_URL: skewMock.url }, () => checkClock());
      assert.equal(skewed.status, 'error');
      assert.ok(skewed.value.skew_sec <= -100, `expected about -120s, got ${skewed.value.skew_sec}`);
      const off = await withEnv({ EKOFLOW_TIME_CHECK_URL: 'off' }, () => checkClock());
      assert.equal(off.status, 'info');
    });

    const APP_PORT = 3977;
    const OPS_PORT = 3978;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    fs.mkdirSync(dataDir, { recursive: true });
    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r32-diag-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: path.join(dataDir, 'ekoflow-v2.db'),
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
        PUBLIC_BASE_URL: APP_BASE,
        RESEND_API_KEY: 're_diag_secret_key',
        RESEND_API_BASE_URL: okMock.url,
        MAIL_FROM: 'EkoFlow <noreply@ekotech.io.vn>',
        GOOGLE_CLIENT_ID: '987654-diag.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'google-diag-secret',
        EKOFLOW_ICE_SERVERS_JSON: JSON.stringify([{ urls: 'turn:turn.diag.test:3478', username: 'u', credential: 'turn-diag-secret' }]),
        EKOFLOW_TIME_CHECK_URL: okMock.url,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    await waitForHealth(serverProc, APP_BASE);

    const admin = makeClient(APP_BASE);
    const adminLogin = await admin.req('POST', '/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(adminLogin.status, 200, `admin login failed: ${serverErr}`);
    admin.setToken(adminLogin.data.token);
    const member = makeClient(APP_BASE);
    const memberLogin = await member.req('POST', '/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: '123456' });
    assert.equal(memberLogin.status, 200);
    member.setToken(memberLogin.data.token);

    await test('GET /api/admin/diagnostics returns every row for admins, hides secrets, and refuses members', async () => {
      const anon = await makeClient(APP_BASE).req('GET', '/api/admin/diagnostics');
      assert.equal(anon.status, 401);
      const mem = await member.req('GET', '/api/admin/diagnostics');
      assert.equal(mem.status, 403);

      const res = await admin.req('GET', '/api/admin/diagnostics');
      assert.equal(res.status, 200, res.text);
      const keys = res.data.rows.map((r) => r.key);
      for (const k of ['database', 'https', 'public_url', 'mail', 'google', 'turn', 'ai', 'backup', 'disk', 'smart', 'clock']) {
        assert.ok(keys.includes(k), `missing row ${k}`);
      }
      const byKey = Object.fromEntries(res.data.rows.map((r) => [r.key, r]));
      assert.equal(byKey.database.status, 'ok');
      assert.equal(byKey.public_url.status, 'ok', JSON.stringify(byKey.public_url));
      assert.equal(byKey.mail.status, 'ok');
      assert.equal(byKey.google.status, 'ok');
      assert.equal(byKey.turn.value, 'env_json');
      assert.equal(byKey.clock.status, 'ok');
      assert.equal(res.data.google_setup.javascript_origin, APP_BASE);
      assert.equal(res.data.google_setup.redirect_uri, `${APP_BASE}/api/auth/google/callback`);
      const total = Object.values(res.data.summary).reduce((a, b) => a + b, 0);
      assert.equal(total, res.data.rows.length);
      for (const secret of ['re_diag_secret_key', 'google-diag-secret', 'turn-diag-secret', 'r32-diag-ops-key']) {
        assert.ok(!res.text.includes(secret), `diagnostics leaked ${secret}`);
      }
    });

    await test('POST /api/admin/diagnostics/test-mail sends only to the admin themself, with a cooldown and audit', async () => {
      const mem = await member.req('POST', '/api/admin/diagnostics/test-mail', { to: 'someone@else.test' });
      assert.equal(mem.status, 403);
      const before = okMock.sent.length;
      const res = await admin.req('POST', '/api/admin/diagnostics/test-mail', { to: 'someone@else.test' });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.to, 'minhanh@ekotech.io.vn');
      assert.equal(okMock.sent.length, before + 1);
      assert.equal(okMock.sent.at(-1).to, 'minhanh@ekotech.io.vn');
      assert.ok(!okMock.sent.some((m) => m.to === 'someone@else.test'));
      const again = await admin.req('POST', '/api/admin/diagnostics/test-mail', {});
      assert.equal(again.status, 429);
      assert.equal(again.data.code, 'TEST_MAIL_COOLDOWN');
      const dbConn = new DatabaseSync(path.join(dataDir, 'ekoflow-v2.db'), { readOnly: true });
      const audit = dbConn.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'admin.diagnostics_test_mail'").get();
      dbConn.close();
      assert.equal(audit.c, 1);
    });
  } finally {
    await stopProc(serverProc);
    await okMock.close();
    await skewMock.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== R32 Diagnostics Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
