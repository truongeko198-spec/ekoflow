import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const desktopHelpers = require(path.join(ROOT_DIR, 'desktop', 'desktopHelpers.cjs'));
import { getClientIp } from './utils/clientIp.mjs';
import { generateTotpCode } from './utils/totp.mjs';

const GB = 1024 * 1024 * 1024;
const FIVE_GB = 5 * GB;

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

function makeClient(baseUrl) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    getToken() {
      return token;
    },
    async req(method, urlPath, body, extraHeaders = {}) {
      const headers = { 'Content-Type': 'application/json', ...extraHeaders };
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
      return { status: resp.status, data, headers: resp.headers };
    },
    async uploadRaw(filename, contentBuffer) {
      const fd = new FormData();
      fd.append('files', new Blob([contentBuffer], { type: 'application/octet-stream' }), filename);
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

function signMockJwt({ header, payload, privateKey }) {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function startMockProviders() {
  const sentEmails = [];
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubJwk = publicKey.export({ format: 'jwk' });
  pubJwk.kid = 'mock-google-k1';
  pubJwk.alg = 'RS256';
  pubJwk.use = 'sig';

  const mockTokenConfigs = new Map();

  const resendServer = http.createServer((req, res) => {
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
          html: body.html || '',
          code: m ? m[1] : null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `mock-msg-${sentEmails.length}` }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const googleServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [pubJwk] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/token') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        const code = form.get('code') || '';
        const codeVerifier = form.get('code_verifier') || '';
        if (!codeVerifier) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'missing_code_verifier' }));
          return;
        }
        const cfg = mockTokenConfigs.get(code);
        if (!cfg) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const idToken = signMockJwt({
          header: { alg: 'RS256', typ: 'JWT', kid: 'mock-google-k1' },
          payload: {
            iss: cfg.iss || 'https://accounts.google.com',
            aud: cfg.aud || 'mock-google-client-id',
            sub: cfg.sub || 'sub-123',
            email: cfg.email,
            email_verified: cfg.email_verified !== undefined ? cfg.email_verified : true,
            name: cfg.name || 'Google User',
            iat: nowSec,
            exp: nowSec + 300,
          },
          privateKey,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-access', id_token: idToken }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    resendServer.listen(0, '127.0.0.1', () => {
      const resendPort = resendServer.address().port;
      googleServer.listen(0, '127.0.0.1', () => {
        const googlePort = googleServer.address().port;
        resolve({
          resendBaseUrl: `http://127.0.0.1:${resendPort}`,
          googleTokenUrl: `http://127.0.0.1:${googlePort}/token`,
          googleJwksUrl: `http://127.0.0.1:${googlePort}/jwks`,
          sentEmails,
          setMockCode(code, cfg) {
            mockTokenConfigs.set(code, cfg);
          },
          async close() {
            await new Promise((r) => resendServer.close(r));
            await new Promise((r) => googleServer.close(r));
          },
        });
      });
    });
  });
}

function spawnServer({ port, dbPath, envOverrides = {} }) {
  return spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(port),
      EKOFLOW_OPS_PORT: String(port + 1),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DB_PATH: dbPath,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_NODE_ID: `r33-test-${port}`,
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(child, baseUrl, timeoutMs = 30000) {
  let logs = '';
  child.stdout.on('data', (c) => { logs += c.toString(); });
  child.stderr.on('data', (c) => { logs += c.toString(); });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}. logs:\n${logs}`);
    }
    try {
      const r = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not respond cleanly within ${timeoutMs}ms. logs:\n${logs}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

function removeDbFiles(dbPath) {
  for (const suffix of ['', '-shm', '-wal']) {
    try {
      if (fs.existsSync(dbPath + suffix)) fs.unlinkSync(dbPath + suffix);
    } catch {}
  }
}

async function main() {
  console.log('=== R33 Lượt A Verification Suite ===');

  const mocks = await startMockProviders();
  const tmpDataUnconf = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r33-unconf-'));
  const tmpDataMain = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r33-main-'));
  const dbUnconf = path.join(tmpDataUnconf, 'ekoflow.db');
  const dbMain = path.join(tmpDataMain, 'ekoflow.db');
  const PORT_UNCONF = 3992;
  const PORT_MAIN = 3994;
  const BASE_UNCONF = `http://127.0.0.1:${PORT_UNCONF}`;
  const BASE_MAIN = `http://127.0.0.1:${PORT_MAIN}`;

  let serverUnconf = null;
  let serverMain = null;

  try {
    // 1. Unconfigured providers check & CF-Connecting-IP ignored when flag OFF
    serverUnconf = spawnServer({
      port: PORT_UNCONF,
      dbPath: dbUnconf,
      envOverrides: {
        EKOFLOW_DATA_ROOT: tmpDataUnconf,
        EKOFLOW_BEHIND_CLOUDFLARE: '0',
        RESEND_API_KEY: '',
        SMTP_HOST: '',
        GOOGLE_CLIENT_ID: '',
        GOOGLE_CLIENT_SECRET: '',
      },
    });
    await waitForHealth(serverUnconf, BASE_UNCONF);

    await test('P1.1: Unconfigured OTP & Google return explicit 503 and CF-Connecting-IP ignored without flag', async () => {
      const c = makeClient(BASE_UNCONF);
      const prov = await c.req('GET', '/api/auth/providers');
      assert.equal(prov.status, 200);
      assert.equal(prov.data.otp_configured, false);
      assert.equal(prov.data.google_configured, false);

      const otpReq = await c.req('POST', '/api/auth/otp/request', { email: 'pilot1@company.vn' });
      assert.equal(otpReq.status, 503);
      assert.equal(otpReq.data.code, 'MAIL_NOT_CONFIGURED');

      const gStart = await fetch(`${BASE_UNCONF}/api/auth/google/start`, { redirect: 'manual' });
      assert.equal(gStart.status, 503);

      // Login with spoofed CF-Connecting-IP when EKOFLOW_BEHIND_CLOUDFLARE=0
      const loginSpoof = await c.req('POST', '/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' }, {
        'CF-Connecting-IP': '203.0.113.99',
      });
      assert.equal(loginSpoof.status, 200);
      c.setToken(loginSpoof.data.token);
      const sessRes = await c.req('GET', '/api/auth/sessions');
      assert.equal(sessRes.status, 200);
      assert.ok(Array.isArray(sessRes.data) && sessRes.data.length >= 1);
      assert.notEqual(sessRes.data[0].ip_address, '203.0.113.99');
    });

    await stopServer(serverUnconf);
    serverUnconf = null;
    removeDbFiles(dbUnconf);

    // 2. Configured server tests
    serverMain = spawnServer({
      port: PORT_MAIN,
      dbPath: dbMain,
      envOverrides: {
        EKOFLOW_DATA_ROOT: tmpDataMain,
        EKOFLOW_BEHIND_CLOUDFLARE: '1',
        RESEND_API_KEY: 're_mock_test_key',
        RESEND_API_BASE_URL: mocks.resendBaseUrl,
        MAIL_FROM: 'EkoFlow <noreply@ekotech.io.vn>',
        GOOGLE_CLIENT_ID: 'mock-google-client-id',
        GOOGLE_CLIENT_SECRET: 'mock-google-client-secret',
        GOOGLE_AUTH_URL: 'https://accounts.google.com/o/oauth2/v2/auth',
        GOOGLE_TOKEN_URL: mocks.googleTokenUrl,
        GOOGLE_JWKS_URL: mocks.googleJwksUrl,
        EKOFLOW_OTP_EMAIL_LIMIT: '2',
        PUBLIC_BASE_URL: 'https://app.ekotech.io.vn',
      },
    });
    await waitForHealth(serverMain, BASE_MAIN);

    const dbConn = new DatabaseSync(dbMain);
    const client = makeClient(BASE_MAIN);

    await test('P1.2: OTP email request sends trilingual EkoFlow email, hashes code, returns identical neutral msg', async () => {
      const prov = await client.req('GET', '/api/auth/providers');
      assert.equal(prov.data.otp_configured, true);
      assert.equal(prov.data.google_configured, true);
      assert.equal(prov.data.default_server_url, 'https://app.ekotech.io.vn');

      const rNew = await client.req('POST', '/api/auth/otp/request', { email: 'otp-vi@pilot.vn', locale: 'vi' });
      const rExist = await client.req('POST', '/api/auth/otp/request', { email: 'trantruong@ekotech.io.vn', locale: 'en' });
      assert.equal(rNew.status, 200);
      assert.equal(rExist.status, 200);
      assert.equal(rNew.data.message, rExist.data.message);
      assert.equal(rNew.data.cooldown_sec, 60);

      const mailVi = mocks.sentEmails.find((m) => m.to === 'otp-vi@pilot.vn');
      const mailEn = mocks.sentEmails.find((m) => m.to === 'trantruong@ekotech.io.vn');
      assert.ok(mailVi && /^\d{6}$/.test(mailVi.code));
      assert.match(mailVi.text, /EkoFlow/);
      assert.match(mailEn.text, /EkoFlow/);

      const otpDb = dbConn.prepare('SELECT code_hash FROM email_otps WHERE email = ? ORDER BY created_at DESC LIMIT 1').get('otp-vi@pilot.vn');
      assert.ok(otpDb && otpDb.code_hash !== mailVi.code);
    });

    await test('P1.3: OTP 60s cooldown, hourly rate limit, 5 wrong tries invalidate code, and expiry rejection', async () => {
      // Immediate retry hits cooldown
      const cd = await client.req('POST', '/api/auth/otp/request', { email: 'otp-vi@pilot.vn' });
      assert.equal(cd.status, 429);
      assert.equal(cd.data.code, 'OTP_COOLDOWN');

      // 5 wrong attempts invalidate code
      const mailVi = mocks.sentEmails.find((m) => m.to === 'otp-vi@pilot.vn');
      for (let i = 1; i <= 5; i += 1) {
        const bad = await client.req('POST', '/api/auth/otp/verify', { email: 'otp-vi@pilot.vn', code: '000000' });
        assert.equal(bad.status, 400);
        if (i === 5) assert.equal(bad.data.code, 'OTP_MAX_ATTEMPTS');
      }
      const afterMax = await client.req('POST', '/api/auth/otp/verify', { email: 'otp-vi@pilot.vn', code: mailVi.code });
      assert.equal(afterMax.status, 400);

      // Backdate created_at by 120s -> request #2 succeeds; backdate again -> request #3 hits hourly limit (limit=2)
      dbConn.prepare('UPDATE email_otps SET created_at = ? WHERE email = ?').run(new Date(Date.now() - 120_000).toISOString(), 'otp-vi@pilot.vn');
      const r2 = await client.req('POST', '/api/auth/otp/request', { email: 'otp-vi@pilot.vn', locale: 'zh' });
      assert.equal(r2.status, 200);
      const mailZh = mocks.sentEmails[mocks.sentEmails.length - 1];
      assert.match(mailZh.text, /EkoFlow/);

      dbConn.prepare('UPDATE email_otps SET created_at = ? WHERE email = ?').run(new Date(Date.now() - 120_000).toISOString(), 'otp-vi@pilot.vn');
      const r3 = await client.req('POST', '/api/auth/otp/request', { email: 'otp-vi@pilot.vn' });
      assert.equal(r3.status, 429);
      assert.equal(r3.data.code, 'OTP_RATE_LIMITED');

      // Expired OTP rejected
      dbConn.prepare('UPDATE email_otps SET expires_at = ? WHERE email = ?').run(new Date(Date.now() - 60_000).toISOString(), 'otp-vi@pilot.vn');
      const expRes = await client.req('POST', '/api/auth/otp/verify', { email: 'otp-vi@pilot.vn', code: mailZh.code });
      assert.equal(expRes.status, 400);
      assert.equal(expRes.data.code, 'OTP_EXPIRED');
    });

    await test('P1.4 & P3.1: Valid OTP creates uninvited user with ZERO org-ekotech access, single-use OTP', async () => {
      await client.req('POST', '/api/auth/otp/request', { email: 'fresh-otp@external.io', locale: 'vi' });
      const sent = mocks.sentEmails[mocks.sentEmails.length - 1];
      const vOk = await client.req('POST', '/api/auth/otp/verify', {
        email: 'fresh-otp@external.io',
        code: sent.code,
        name: 'OTP Pilot',
      });
      assert.equal(vOk.status, 200);
      assert.ok(vOk.data.token);
      assert.equal(vOk.data.user.active_org_id, null);
      assert.equal(vOk.data.user.has_password, false);
      assert.equal(vOk.data.needs_onboarding, true);

      // Single use check
      const reuse = await client.req('POST', '/api/auth/otp/verify', { email: 'fresh-otp@external.io', code: sent.code });
      assert.equal(reuse.status, 400);

      // Zero org-ekotech leak on bootstrap & orgs
      const cUser = makeClient(BASE_MAIN);
      cUser.setToken(vOk.data.token);
      const boot = await cUser.req('GET', '/api/bootstrap');
      assert.equal(boot.status, 200);
      assert.equal(boot.data.organization, null);
      assert.deepEqual(boot.data.organizations, []);
      assert.deepEqual(boot.data.channels, []);
      assert.ok(Array.isArray(boot.data.users) && boot.data.users.length <= 1);
      assert.ok(boot.data.users.every((u) => u.id === vOk.data.user.id));
      assert.deepEqual(boot.data.files, []);
      assert.equal(boot.data.needs_onboarding, true);

      // Optional password set later without old password
      const setPw = await cUser.req('POST', '/api/auth/change-password', { new_password: 'PilotPassword123!' });
      assert.equal(setPw.status, 200);
      assert.equal(setPw.data.ok, true);
      const meAfter = await cUser.req('GET', '/api/auth/me');
      assert.equal(meAfter.data.user.has_password, true);
    });

    await test('R32.3: Forgot password via email OTP forces a new password and revokes other sessions', async () => {
      const email = 'reset-pw@pilot.vn';
      const reg = await client.req('POST', '/api/auth/register', { name: 'Reset PW', email, password: 'OldPass!2026' });
      assert.equal(reg.status, 201);
      const otherDevice = makeClient(BASE_MAIN);
      otherDevice.setToken(reg.data.token);

      await client.req('POST', '/api/auth/otp/request', { email, locale: 'vi' });
      const sent = mocks.sentEmails[mocks.sentEmails.length - 1];
      assert.equal(sent.to, email);
      const v = await client.req('POST', '/api/auth/otp/verify', { email, code: sent.code, purpose: 'reset_password' });
      assert.equal(v.status, 200);
      assert.equal(v.data.password_reset_via_otp, true);
      assert.equal(v.data.user.must_change_password, true);

      const resetClient = makeClient(BASE_MAIN);
      resetClient.setToken(v.data.token);
      const chg = await resetClient.req('POST', '/api/auth/change-password', { current_password: '', new_password: 'NewPass!2026' });
      assert.equal(chg.status, 200);
      assert.ok(chg.data.revoked_sessions >= 1);
      assert.equal((await otherDevice.req('GET', '/api/auth/me')).status, 401);
      assert.equal((await resetClient.req('GET', '/api/auth/me')).status, 200);

      // The reset session is single-use: a second change still needs the current password.
      const again = await resetClient.req('POST', '/api/auth/change-password', { current_password: '', new_password: 'Other!2026x' });
      assert.equal(again.status, 400);

      const loginNew = await client.req('POST', '/api/auth/login', { email, password: 'NewPass!2026' });
      assert.equal(loginNew.status, 200);
      const loginOld = await client.req('POST', '/api/auth/login', { email, password: 'OldPass!2026' });
      assert.equal(loginOld.status, 401);

      // A plain OTP login (no reset purpose) cannot skip the current password.
      dbConn.prepare('UPDATE email_otps SET created_at = ? WHERE email = ?').run(new Date(Date.now() - 120_000).toISOString(), email);
      await client.req('POST', '/api/auth/otp/request', { email, locale: 'vi' });
      const sent2 = mocks.sentEmails[mocks.sentEmails.length - 1];
      const plain = await client.req('POST', '/api/auth/otp/verify', { email, code: sent2.code });
      assert.equal(plain.status, 200);
      assert.equal(plain.data.password_reset_via_otp, false);
      const plainClient = makeClient(BASE_MAIN);
      plainClient.setToken(plain.data.token);
      const noSkip = await plainClient.req('POST', '/api/auth/change-password', { current_password: '', new_password: 'Skip!2026xx' });
      assert.equal(noSkip.status, 400);

      // Keep the shared 10-minute per-IP OTP budget free for the tests that follow.
      dbConn.prepare('UPDATE email_otps SET created_at = ? WHERE email = ?').run(new Date(Date.now() - 11 * 60_000).toISOString(), email);
    });

    await test('R33 2FA: email OTP login requires the TOTP code when 2FA is on', async () => {
      const email = 'otp-2fa@pilot.vn';
      const reg = await client.req('POST', '/api/auth/register', { name: 'OTP 2FA', email, password: 'TwoFactor!2026' });
      assert.equal(reg.status, 201);
      const owner = makeClient(BASE_MAIN);
      owner.setToken(reg.data.token);
      const setup = await owner.req('POST', '/api/auth/2fa/setup');
      assert.equal(setup.status, 200);
      const secret = setup.data.secret;
      const enable = await owner.req('POST', '/api/auth/2fa/verify', { code: generateTotpCode(secret) });
      assert.equal(enable.status, 200);

      await client.req('POST', '/api/auth/otp/request', { email, locale: 'vi' });
      const sent = mocks.sentEmails[mocks.sentEmails.length - 1];
      assert.equal(sent.to, email);

      // Missing TOTP: asks for it and keeps the email code usable.
      const noTotp = await client.req('POST', '/api/auth/otp/verify', { email, code: sent.code });
      assert.equal(noTotp.status, 400);
      assert.equal(noTotp.data.requires_2fa, true);
      assert.equal(noTotp.data.code, 'TOTP_REQUIRED');
      assert.ok(!noTotp.data.token);

      // Wrong TOTP counts as a failed try.
      const wrong = await client.req('POST', '/api/auth/otp/verify', { email, code: sent.code, totp_code: '000000' });
      assert.equal(wrong.status, 400);
      assert.equal(wrong.data.code, 'TOTP_INVALID');
      const row = dbConn.prepare('SELECT attempts, used_at FROM email_otps WHERE email = ? ORDER BY created_at DESC LIMIT 1').get(email);
      assert.equal(Number(row.attempts), 1);
      assert.equal(row.used_at, null);

      // Same for the forgot-password path.
      const resetNoTotp = await client.req('POST', '/api/auth/otp/verify', { email, code: sent.code, purpose: 'reset_password' });
      assert.equal(resetNoTotp.status, 400);
      assert.equal(resetNoTotp.data.requires_2fa, true);

      const ok = await client.req('POST', '/api/auth/otp/verify', { email, code: sent.code, totp_code: generateTotpCode(secret) });
      assert.equal(ok.status, 200);
      assert.ok(ok.data.token);

      dbConn.prepare('UPDATE email_otps SET created_at = ? WHERE email = ?').run(new Date(Date.now() - 11 * 60_000).toISOString(), email);
    });

    await test('P2: Google OAuth PKCE + Login CSRF cookie + app_verifier + JWKS RS256 + merge', async () => {
      function extractOAuthCookie(resp) {
        const list = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [resp.headers.get('set-cookie')].filter(Boolean);
        for (const c of list) {
          const m = String(c).match(/(ekoflow_oauth_state=[^;]+)/);
          if (m) return m[1];
        }
        return '';
      }

      // Legacy insecure POST /api/auth/google disabled
      const leg = await client.req('POST', '/api/auth/google', { email: 'hack@ekotech.io.vn' });
      assert.equal(leg.status, 400);
      assert.equal(leg.data.code, 'GOOGLE_USE_OAUTH_CODE_FLOW');

      // Start web flow -> verify state & HttpOnly CSRF cookie
      const startWeb = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/chat`, { redirect: 'manual' });
      assert.equal(startWeb.status, 302);
      const authLoc = new URL(startWeb.headers.get('location'));
      const webState = authLoc.searchParams.get('state');
      const webCookie = extractOAuthCookie(startWeb);
      assert.ok(webCookie.startsWith('ekoflow_oauth_state='));
      assert.equal(authLoc.searchParams.get('code_challenge_method'), 'S256');
      const stateRow = dbConn.prepare('SELECT * FROM oauth_states WHERE state = ?').get(webState);
      assert.ok(stateRow);
      assert.equal(
        crypto.createHash('sha256').update(stateRow.code_verifier).digest('base64url'),
        authLoc.searchParams.get('code_challenge'),
      );

      // Login CSRF protection: callback without cookie -> 400 OAUTH_INVALID_STATE
      mocks.setMockCode('code-csrf-miss', { email: 'g1@pilot.vn' });
      const cbNoCookie = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(webState)}&code=code-csrf-miss`, { redirect: 'manual' });
      assert.equal(cbNoCookie.status, 400);
      assert.equal((await cbNoCookie.json()).code, 'OAUTH_INVALID_STATE');

      // Login CSRF protection: callback with mismatched cookie -> 400 OAUTH_INVALID_STATE
      const startCsrfMismatch = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/chat`, { redirect: 'manual' });
      const mismatchState = new URL(startCsrfMismatch.headers.get('location')).searchParams.get('state');
      const cbWrongCookie = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(mismatchState)}&code=code-csrf-miss`, {
        redirect: 'manual',
        headers: { Cookie: 'ekoflow_oauth_state=wrong-victim-state' },
      });
      assert.equal(cbWrongCookie.status, 400);
      assert.equal((await cbWrongCookie.json()).code, 'OAUTH_INVALID_STATE');

      // Bad aud rejected (with valid cookie)
      const startBadAud = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/chat`, { redirect: 'manual' });
      const badAudState = new URL(startBadAud.headers.get('location')).searchParams.get('state');
      const badAudCookie = extractOAuthCookie(startBadAud);
      mocks.setMockCode('code-bad-aud', { email: 'g1@pilot.vn', aud: 'wrong-aud' });
      const cbBadAud = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(badAudState)}&code=code-bad-aud`, {
        redirect: 'manual',
        headers: { Cookie: badAudCookie },
      });
      assert.equal(cbBadAud.status, 401);

      // Reused state rejected
      const cbReuseState = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(badAudState)}&code=code-bad-aud`, {
        redirect: 'manual',
        headers: { Cookie: badAudCookie },
      });
      assert.equal(cbReuseState.status, 400);

      // Unverified email rejected
      const startUnv = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web`, { redirect: 'manual' });
      const s2 = new URL(startUnv.headers.get('location')).searchParams.get('state');
      const c2 = extractOAuthCookie(startUnv);
      mocks.setMockCode('code-unverified', { email: 'unverified@gmail.com', email_verified: false });
      const cbUnv = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(s2)}&code=code-unverified`, {
        redirect: 'manual',
        headers: { Cookie: c2 },
      });
      assert.equal(cbUnv.status, 401);

      // Valid web callback -> merges with existing verified OTP email fresh-otp@external.io!
      const startOkWeb = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/tasks`, { redirect: 'manual' });
      const s3 = new URL(startOkWeb.headers.get('location')).searchParams.get('state');
      const c3 = extractOAuthCookie(startOkWeb);
      mocks.setMockCode('code-web-ok', { email: 'fresh-otp@external.io', name: 'Merged Google Name' });
      const cbWeb = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(s3)}&code=code-web-ok`, {
        redirect: 'manual',
        headers: { Cookie: c3 },
      });
      assert.equal(cbWeb.status, 302);
      const locWeb = cbWeb.headers.get('location');
      assert.ok(locWeb.startsWith('/tasks#auth_code='));
      const webAuthCode = locWeb.split('#auth_code=')[1];
      const exWeb = await client.req('POST', '/api/auth/exchange-code', { code: webAuthCode });
      assert.equal(exWeb.status, 200);
      assert.equal(exWeb.data.user.email, 'fresh-otp@external.io');
      // Same user merged, not duplicated
      const dupCount = dbConn.prepare('SELECT COUNT(*) as c FROM users WHERE email = ?').get('fresh-otp@external.io')?.c;
      assert.equal(dupCount, 1);
      // Single-use exchange code
      const exWebAgain = await client.req('POST', '/api/auth/exchange-code', { code: webAuthCode });
      assert.equal(exWebAgain.status, 401);

      // Desktop deep link without app_challenge rejected -> 400
      const deskNoChallenge = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=desktop`, { redirect: 'manual' });
      assert.equal(deskNoChallenge.status, 400);
      assert.equal((await deskNoChallenge.json()).code, 'OAUTH_MISSING_APP_CHALLENGE');

      // Valid desktop flow with app_challenge -> ekoflow://auth?code=... verified by app_verifier
      const appVerifier = crypto.randomBytes(32).toString('base64url');
      const appChallenge = crypto.createHash('sha256').update(appVerifier).digest('base64url');
      const startDesk = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=desktop&app_challenge=${encodeURIComponent(appChallenge)}`, { redirect: 'manual' });
      assert.equal(startDesk.status, 302);
      const s4 = new URL(startDesk.headers.get('location')).searchParams.get('state');
      mocks.setMockCode('code-desktop-ok', { email: 'desktop-google@pilot.vn', name: 'Desktop Google' });
      const cbDesk = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(s4)}&code=code-desktop-ok`, { redirect: 'manual' });
      assert.equal(cbDesk.status, 302);
      const deepUri = cbDesk.headers.get('location');
      assert.ok(deepUri.startsWith('ekoflow://auth?code='));
      const parsedDl = desktopHelpers.parseDeepLink(deepUri);
      assert.equal(parsedDl.target_type, 'auth_code');

      // Missing or wrong app_verifier -> 401 INVALID_APP_VERIFIER (and does NOT burn code)
      const exMissingVer = await client.req('POST', '/api/auth/exchange-code', { code: parsedDl.auth_code });
      assert.equal(exMissingVer.status, 401);
      assert.equal(exMissingVer.data.code, 'INVALID_APP_VERIFIER');

      const exWrongVer = await client.req('POST', '/api/auth/exchange-code', { code: parsedDl.auth_code, app_verifier: 'wrong-verifier' });
      assert.equal(exWrongVer.status, 401);
      assert.equal(exWrongVer.data.code, 'INVALID_APP_VERIFIER');

      const exDesk = await client.req('POST', '/api/auth/exchange-code', { code: parsedDl.auth_code, app_verifier: appVerifier });
      assert.equal(exDesk.status, 200);
      assert.equal(exDesk.data.user.active_org_id, null);
      assert.equal(exDesk.data.needs_onboarding, true);
    });

    await test('R33 2FA: Google login requires the TOTP code before an exchange code becomes a session', async () => {
      function extractOAuthCookie(resp) {
        const list = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [resp.headers.get('set-cookie')].filter(Boolean);
        for (const c of list) {
          const m = String(c).match(/(ekoflow_oauth_state=[^;]+)/);
          if (m) return m[1];
        }
        return '';
      }
      // Bật 2FA cho tài khoản fresh-otp@external.io (đã đăng nhập Google ở bài trước).
      const twoFaUser = dbConn.prepare('SELECT id FROM users WHERE email = ?').get('fresh-otp@external.io');
      assert.ok(twoFaUser?.id);
      const loginStart = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/tasks`, { redirect: 'manual' });
      const sA = new URL(loginStart.headers.get('location')).searchParams.get('state');
      const cA = extractOAuthCookie(loginStart);
      mocks.setMockCode('code-2fa-pre', { email: 'fresh-otp@external.io', name: 'Merged Google Name' });
      const cbA = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(sA)}&code=code-2fa-pre`, {
        redirect: 'manual',
        headers: { Cookie: cA },
      });
      const exA = await client.req('POST', '/api/auth/exchange-code', { code: cbA.headers.get('location').split('#auth_code=')[1] });
      assert.equal(exA.status, 200);
      const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${exA.data.token}` };
      const setup = await fetch(`${BASE_MAIN}/api/auth/2fa/setup`, { method: 'POST', headers: authHeaders, body: '{}' });
      assert.equal(setup.status, 200);
      const { secret } = await setup.json();
      const enable = await fetch(`${BASE_MAIN}/api/auth/2fa/verify`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ code: generateTotpCode(secret) }),
      });
      assert.equal(enable.status, 200);

      // Đăng nhập Google lại: callback không được đặt cookie phiên.
      const start2 = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/tasks`, { redirect: 'manual' });
      const sB = new URL(start2.headers.get('location')).searchParams.get('state');
      const cB = extractOAuthCookie(start2);
      mocks.setMockCode('code-2fa-web', { email: 'fresh-otp@external.io', name: 'Merged Google Name' });
      const cbB = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(sB)}&code=code-2fa-web`, {
        redirect: 'manual',
        headers: { Cookie: cB },
      });
      assert.equal(cbB.status, 302);
      const setCookies = cbB.headers.getSetCookie ? cbB.headers.getSetCookie() : [cbB.headers.get('set-cookie')].filter(Boolean);
      const sessionSet = setCookies.filter((c) => !/=;|Max-Age=0|expires=Thu, 01 Jan 1970/i.test(c) && !/oauth/i.test(c.split('=')[0]));
      assert.equal(sessionSet.length, 0, `callback must not set a session cookie for a 2FA user: ${setCookies.join(' | ')}`);
      const code2fa = cbB.headers.get('location').split('#auth_code=')[1];

      // Thiếu mã TOTP -> 400 TOTP_REQUIRED, mã một lần vẫn còn.
      const exNoTotp = await client.req('POST', '/api/auth/exchange-code', { code: code2fa });
      assert.equal(exNoTotp.status, 400);
      assert.equal(exNoTotp.data.code, 'TOTP_REQUIRED');
      assert.equal(exNoTotp.data.requires_2fa, true);
      assert.ok(!exNoTotp.data.token);

      // Sai mã -> 400 TOTP_INVALID, vẫn chưa có phiên.
      const exBad = await client.req('POST', '/api/auth/exchange-code', { code: code2fa, totp_code: '000000' === generateTotpCode(secret) ? '111111' : '000000' });
      assert.equal(exBad.status, 400);
      assert.equal(exBad.data.code, 'TOTP_INVALID');
      assert.ok(!exBad.data.token);

      // Đúng mã -> có phiên, và mã một lần chỉ dùng được một lần.
      const exGood = await client.req('POST', '/api/auth/exchange-code', { code: code2fa, totp_code: generateTotpCode(secret) });
      assert.equal(exGood.status, 200);
      assert.ok(exGood.data.token);
      assert.equal(exGood.data.user.email, 'fresh-otp@external.io');
      const exReuse = await client.req('POST', '/api/auth/exchange-code', { code: code2fa, totp_code: generateTotpCode(secret) });
      assert.equal(exReuse.status, 401);

      // Đoán sai 5 lần -> mã một lần bị hủy.
      const start3 = await fetch(`${BASE_MAIN}/api/auth/google/start?platform=web&return=/tasks`, { redirect: 'manual' });
      const sC = new URL(start3.headers.get('location')).searchParams.get('state');
      const cC = extractOAuthCookie(start3);
      mocks.setMockCode('code-2fa-burn', { email: 'fresh-otp@external.io', name: 'Merged Google Name' });
      const cbC = await fetch(`${BASE_MAIN}/api/auth/google/callback?state=${encodeURIComponent(sC)}&code=code-2fa-burn`, {
        redirect: 'manual',
        headers: { Cookie: cC },
      });
      const codeBurn = cbC.headers.get('location').split('#auth_code=')[1];
      const wrong = generateTotpCode(secret) === '123456' ? '654321' : '123456';
      let last;
      for (let i = 0; i < 5; i += 1) {
        last = await client.req('POST', '/api/auth/exchange-code', { code: codeBurn, totp_code: wrong });
      }
      assert.equal(last.status, 401);
      const afterBurn = await client.req('POST', '/api/auth/exchange-code', { code: codeBurn, totp_code: generateTotpCode(secret) });
      assert.equal(afterBurn.status, 401);
      const failAudit = dbConn.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'auth.oauth_2fa_failed'").get();
      assert.ok(failAudit.c >= 4);

      // Tắt 2FA lại để các bài sau không bị ảnh hưởng.
      dbConn.prepare('UPDATE users SET totp_enabled = 0 WHERE email = ?').run('fresh-otp@external.io');
    });

    await test('P3.2 & P4: Self-register no org-ekotech + 4 entry paths + Free 5 GB quota & 413 enforcement', async () => {
      // Uninvited register with no company_name
      const regNoOrg = await client.req('POST', '/api/auth/register', {
        name: 'No Org Reg',
        email: 'reg-noorg@pilot.vn',
        password: 'Password123',
      });
      assert.equal(regNoOrg.status, 201);
      assert.equal(regNoOrg.data.needs_onboarding, true);
      assert.equal(regNoOrg.data.user.active_org_id, null);

      // Path (a): Founder creates Free 5 GB company
      const founderClient = makeClient(BASE_MAIN);
      founderClient.setToken(regNoOrg.data.token);
      const createdOrg = await founderClient.req('POST', '/api/orgs', { name: 'Pilot Free Co', plan: 'Startup Free' });
      assert.equal(createdOrg.status, 201);
      const orgId = createdOrg.data.organization.id;
      const orgCode = createdOrg.data.organization.org_code;
      assert.equal(createdOrg.data.organization.storage_quota_bytes, FIVE_GB);

      const adminBoot = await founderClient.req('GET', '/api/bootstrap');
      assert.equal(adminBoot.data.cloudStats.quota_bytes, FIVE_GB);

      // Path (b): Expiring role-scoped invite
      const invRes = await founderClient.req('POST', '/api/admin/invites', { role_key: 'manager', max_uses: 2, expires_hours: 24 });
      assert.equal(invRes.status, 201);
      const invCode = invRes.data.code;

      await founderClient.req('POST', '/api/auth/otp/request', { email: 'invitee@pilot.vn' });
      const invOtp = mocks.sentEmails[mocks.sentEmails.length - 1];
      const invVerify = await founderClient.req('POST', '/api/auth/otp/verify', {
        email: 'invitee@pilot.vn',
        code: invOtp.code,
        invite_code: invCode,
      });
      assert.equal(invVerify.status, 200);
      assert.equal(invVerify.data.user.active_org_id, orgId);
      assert.equal(invVerify.data.user.role_key, 'manager');
      assert.equal(invVerify.data.needs_onboarding, false);

      // Expired invite rejected
      const expInv = await founderClient.req('POST', '/api/admin/invites', { role_key: 'member', expires_hours: 1 });
      dbConn.prepare('UPDATE org_invites SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 60_000).toISOString(), expInv.data.id);
      await client.req('POST', '/api/auth/otp/request', { email: 'joiner-req@pilot.vn' });
      const joinerLogin = await client.req('POST', '/api/auth/otp/verify', {
        email: 'joiner-req@pilot.vn',
        code: mocks.sentEmails[mocks.sentEmails.length - 1].code,
      });
      const joinerClient = makeClient(BASE_MAIN);
      joinerClient.setToken(joinerLogin.data.token);
      const failExpJoin = await joinerClient.req('POST', '/api/orgs/join', { org_code: expInv.data.code });
      assert.equal(failExpJoin.status, 400);

      // Join Request -> Admin Approval
      const subReq = await joinerClient.req('POST', '/api/orgs/join-requests', { org_code: orgCode, message: 'Xin gia nhap' });
      assert.equal(subReq.status, 201);
      assert.equal(subReq.data.request.status, 'pending');
      const reqId = subReq.data.request.id;

      const decRes = await founderClient.req('POST', `/api/admin/join-requests/${reqId}/decide`, { decision: 'approved', role_key: 'member' });
      assert.equal(decRes.status, 200);
      assert.equal(decRes.data.request.status, 'approved');
      const joinerBootAfter = await joinerClient.req('GET', '/api/bootstrap');
      assert.equal(joinerBootAfter.data.organization.id, orgId);

      // Path (c): Admin pre-added email
      const preAdd = await founderClient.req('POST', '/api/admin/users', {
        name: 'Pre Added',
        email: 'preadded@pilot.vn',
        role_key: 'member',
      });
      assert.equal(preAdd.status, 201);
      await founderClient.req('POST', '/api/auth/otp/request', { email: 'preadded@pilot.vn' });
      const preLogin = await founderClient.req('POST', '/api/auth/otp/verify', {
        email: 'preadded@pilot.vn',
        code: mocks.sentEmails[mocks.sentEmails.length - 1].code,
      });
      assert.equal(preLogin.data.user.active_org_id, orgId);
      assert.equal(preLogin.data.needs_onboarding, false);

      // Path (d): Allowed domain auto-join
      const updDom = await founderClient.req('PATCH', '/api/admin/organization', {
        allowed_domains: ['acme-pilot.vn'],
        domain_join_mode: 'auto',
      });
      assert.equal(updDom.status, 200);
      await founderClient.req('POST', '/api/auth/otp/request', { email: 'auto-member@acme-pilot.vn' });
      const domLogin = await founderClient.req('POST', '/api/auth/otp/verify', {
        email: 'auto-member@acme-pilot.vn',
        code: mocks.sentEmails[mocks.sentEmails.length - 1].code,
      });
      assert.equal(domLogin.data.user.active_org_id, orgId);
      assert.equal(domLogin.data.needs_onboarding, false);

      // P4: 5 GB Quota enforcement on cloud init & /api/upload
      const initTooBig = await founderClient.req('POST', '/api/cloud/uploads/init', {
        name: 'huge.bin',
        size_bytes: FIVE_GB + 1024,
        chunk_hashes: ['abc'],
      });
      assert.equal(initTooBig.status, 413);
      assert.equal(initTooBig.data.code, 'STORAGE_QUOTA_EXCEEDED');

      // Simulate used storage near 5 GB, then /api/upload & create-text return 413
      const nowIso = new Date().toISOString();
      dbConn.prepare(
        `INSERT INTO cloud_files (id, org_id, folder_id, name, mime_type, size_bytes, current_version_id, current_version_num, full_hash, owner_id, starred, trashed, visibility, created_at, updated_at)
         VALUES (?, ?, 'fld-root', ?, 'application/octet-stream', ?, 'ver-fill', 1, 'hash-fill', ?, 0, 0, 'team', ?, ?)`,
      ).run('cf-quota-fill', orgId, 'fill.bin', FIVE_GB - 512, regNoOrg.data.user.id, nowIso, nowIso);
      dbConn.prepare(
        `INSERT INTO cloud_file_versions (id, file_id, version_num, size_bytes, chunk_size, chunk_hashes_json, full_hash, editor_id, change_note, created_at)
         VALUES ('ver-fill', 'cf-quota-fill', 1, ?, 1048576, '[]', 'hash-fill', ?, 'quota fill', ?)`,
      ).run(FIVE_GB - 512, regNoOrg.data.user.id, nowIso);

      const uploadOver = await founderClient.uploadRaw('over.txt', Buffer.alloc(1024, 65));
      assert.equal(uploadOver.status, 413);
      assert.equal(uploadOver.data.code, 'STORAGE_QUOTA_EXCEEDED');

      const txtOver = await founderClient.req('POST', '/api/cloud/files/create-text', {
        name: 'note-over.md',
        content: 'X'.repeat(1024),
        mime_type: 'text/markdown',
      });
      assert.equal(txtOver.status, 413);
      assert.equal(txtOver.data.code, 'STORAGE_QUOTA_EXCEEDED');
    });

    await test('P5: Desktop helpers default remote server mode, --local-server, deep link, origin allowlist', async () => {
      const defCfg = desktopHelpers.resolveDesktopLaunchConfig({ argv: [], env: {} });
      assert.equal(defCfg.mode, 'remote');
      assert.equal(defCfg.serverUrl, 'https://app.ekotech.io.vn');

      const flagCfg = desktopHelpers.resolveDesktopLaunchConfig({ argv: ['--local-server'], env: {} });
      assert.equal(flagCfg.mode, 'local');

      const envCfg = desktopHelpers.resolveDesktopLaunchConfig({ argv: [], env: { EKOFLOW_LOCAL_SERVER: '1' } });
      assert.equal(envCfg.mode, 'local');

      const dl = desktopHelpers.parseDeepLink('ekoflow://auth?code=one-time-xyz');
      assert.equal(dl.target_type, 'auth_code');
      assert.equal(dl.auth_code, 'one-time-xyz');

      assert.equal(desktopHelpers.isAllowedAppOrigin('https://app.ekotech.io.vn/chat', 'https://app.ekotech.io.vn'), true);
      assert.equal(desktopHelpers.isAllowedAppOrigin('https://evil.example.com/chat', 'https://app.ekotech.io.vn'), false);
    });

    await test('P6: Random persisted OTP secret file & Cloudflare CF-Connecting-IP per-client isolation', async () => {
      // Check otp-hmac.key auto-generated in tmpDataMain (64+ hex chars, no hardcoded default)
      const otpKeyFile = path.join(tmpDataMain, 'otp-hmac.key');
      assert.ok(fs.existsSync(otpKeyFile), 'Expected auto-generated otp-hmac.key');
      const hex = fs.readFileSync(otpKeyFile, 'utf8').trim();
      assert.match(hex, /^[a-f0-9]{64}$/i);

      // Exhaust default 10/10min OTP limit for 198.51.100.1 via CF-Connecting-IP, then verify 198.51.100.2 still succeeds
      for (let i = 0; i < 10; i += 1) {
        const res = await client.req('POST', '/api/auth/otp/request', { email: `cf-ip1-${i}@pilot.vn` }, {
          'CF-Connecting-IP': '198.51.100.1',
        });
        assert.equal(res.status, 200);
      }
      const blockedIp1 = await client.req('POST', '/api/auth/otp/request', { email: 'cf-ip1-over@pilot.vn' }, {
        'CF-Connecting-IP': '198.51.100.1',
      });
      assert.equal(blockedIp1.status, 429);
      assert.equal(blockedIp1.data.code, 'OTP_RATE_LIMITED');

      const allowedIp2 = await client.req('POST', '/api/auth/otp/request', { email: 'cf-ip2-ok@pilot.vn' }, {
        'CF-Connecting-IP': '198.51.100.2',
      });
      assert.equal(allowedIp2.status, 200);

      // Login via Cloudflare tunnel records CF-Connecting-IP on session
      const cfLoginClient = makeClient(BASE_MAIN);
      const cfLogin = await cfLoginClient.req('POST', '/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' }, {
        'CF-Connecting-IP': '203.0.113.77',
      });
      assert.equal(cfLogin.status, 200);
      cfLoginClient.setToken(cfLogin.data.token);
      const cfSess = await cfLoginClient.req('GET', '/api/auth/sessions');
      assert.equal(cfSess.status, 200);
      assert.equal(cfSess.data[0].ip_address, '203.0.113.77');

      // Direct unit test on getClientIp: ignores CF-Connecting-IP when non-loopback or when flag off
      const prevCf = process.env.EKOFLOW_BEHIND_CLOUDFLARE;
      try {
        process.env.EKOFLOW_BEHIND_CLOUDFLARE = '1';
        assert.equal(
          getClientIp({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { 'cf-connecting-ip': '203.0.113.5' }, ip: '127.0.0.1' }),
          '203.0.113.5',
        );
        assert.equal(
          getClientIp({ socket: { remoteAddress: '10.1.2.3' }, headers: { 'cf-connecting-ip': '203.0.113.5' }, ip: '10.1.2.3' }),
          '10.1.2.3',
        );
        process.env.EKOFLOW_BEHIND_CLOUDFLARE = '0';
        assert.equal(
          getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'cf-connecting-ip': '203.0.113.5' }, ip: '127.0.0.1' }),
          '127.0.0.1',
        );
      } finally {
        if (prevCf === undefined) delete process.env.EKOFLOW_BEHIND_CLOUDFLARE;
        else process.env.EKOFLOW_BEHIND_CLOUDFLARE = prevCf;
      }
    });

    dbConn.close();
  } finally {
    await stopServer(serverUnconf);
    await stopServer(serverMain);
    await mocks.close();
    removeDbFiles(dbUnconf);
    removeDbFiles(dbMain);
    try { fs.rmSync(tmpDataUnconf, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tmpDataMain, { recursive: true, force: true }); } catch {}
  }

  console.log(`\n=== R33 Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
