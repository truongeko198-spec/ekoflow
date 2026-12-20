import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R121: company rules for two-factor sign-in and how long a sign-in lasts.

const TEST_PORT = 4043;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r121-security-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

async function waitForHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

function makeClient(token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

async function run() {
  const { generateTotpCode } = await import(new URL('./utils/totp.mjs', import.meta.url));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();
  const { DatabaseSync } = await import('node:sqlite');
  const policies = () => {
    const raw = new DatabaseSync(TMP_DB);
    const row = raw.prepare("SELECT policies_json FROM organizations WHERE id = 'org-ekotech'").get();
    raw.close();
    return JSON.parse(row.policies_json || '{}');
  };
  const enable2fa = async (client) => {
    const setup = await client.post('/api/auth/2fa/setup', {});
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    const verify = await client.post('/api/auth/2fa/verify', { code: generateTotpCode(setup.data.secret) });
    assert.equal(verify.status, 200, JSON.stringify(verify.data));
    return setup.data.secret;
  };

  try {
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('1. Sign-ins older than the company limit stop working', async () => {
      assert.equal((await admin.patch('/api/admin/organization', { policies: { session_ttl_days: 500 } })).status, 200);
      assert.equal(policies().session_ttl_days, 90);
      assert.equal((await admin.patch('/api/admin/organization', { policies: { session_ttl_days: 1 } })).status, 200);
      assert.equal(policies().session_ttl_days, 1);
      const raw = new DatabaseSync(TMP_DB);
      raw.prepare("UPDATE sessions SET created_at = ? WHERE user_id = 'u-ducminh'").run(new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString());
      raw.close();
      assert.equal((await member.get('/api/bootstrap')).status, 401);
      const fresh = await login('ducminh@ekotech.io.vn');
      assert.equal((await fresh.get('/api/bootstrap')).status, 200);
      assert.equal((await admin.patch('/api/admin/organization', { policies: { session_ttl_days: 14 } })).status, 200);
    });

    await step('2. An admin must turn on 2FA themselves before requiring it', async () => {
      const r = await admin.patch('/api/admin/organization', { policies: { require_2fa: 'all' } });
      assert.equal(r.status, 400);
      assert.equal(r.data.code, 'TWO_FACTOR_SELF_REQUIRED');
      await enable2fa(admin);
      const ok = await admin.patch('/api/admin/organization', { policies: { require_2fa: 'all' } });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(policies().require_2fa, 'all');
    });

    await step('3. Without 2FA a member can only set it up; after that everything works', async () => {
      const m = await login('ducminh@ekotech.io.vn');
      const boot = await m.get('/api/bootstrap');
      assert.equal(boot.status, 200);
      assert.equal(boot.data.security.two_factor_pending, true);
      assert.equal(boot.data.channels, undefined, 'no workspace data before 2FA');
      const ch = await m.get('/api/channels');
      assert.equal(ch.status, 403);
      assert.equal(ch.data.code, 'TWO_FACTOR_REQUIRED');
      await enable2fa(m);
      const after = await m.get('/api/bootstrap');
      assert.ok(Array.isArray(after.data.channels));
      assert.equal(after.data.security.two_factor_pending, false);
      assert.equal((await m.get('/api/channels')).status, 200);
    });

    await step('4. 2FA cannot be turned off while the company requires it', async () => {
      const m = await login('linhchi@ekotech.io.vn');
      const secret = await enable2fa(m);
      const off = await m.post('/api/auth/2fa/disable', { code: generateTotpCode(secret) });
      assert.equal(off.status, 403);
      assert.equal(off.data.code, 'TWO_FACTOR_REQUIRED_BY_ORG');
    });

    await step('5. "Admins only" leaves other members alone', async () => {
      assert.equal((await admin.patch('/api/admin/organization', { policies: { require_2fa: 'admins' } })).status, 200);
      const g = await login('thaovy@ekotech.io.vn');
      assert.equal((await g.get('/api/channels')).status, 200);
      assert.equal((await admin.get('/api/channels')).status, 200);
      assert.equal((await admin.patch('/api/admin/organization', { policies: { require_2fa: 'off' } })).status, 200);
    });

    console.log(`R121 org 2FA and session policy: ${passed}/5 passed`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
