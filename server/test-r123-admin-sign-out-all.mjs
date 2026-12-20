import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R123: a company admin signs everyone out at once; a person signs out their other devices.

const TEST_PORT = 4046;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r123-signout-'));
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

  try {
    const platformAdmin = await login('minhanh@ekotech.io.vn');
    assert.equal((await platformAdmin.patch('/api/admin/users/u-giahuy/role', { role_key: 'admin' })).status, 200);
    const admin = await login('giahuy@ekotech.io.vn');
    const adminOtherDevice = await login('giahuy@ekotech.io.vn');
    const phone = await login('ducminh@ekotech.io.vn');
    const laptop = await login('ducminh@ekotech.io.vn');
    const other = await login('linhchi@ekotech.io.vn');

    await step('1. Only a company admin can sign everyone out', async () => {
      assert.equal((await phone.post('/api/admin/sessions/revoke-all', {})).status, 403);
      assert.equal((await phone.get('/api/bootstrap')).status, 200);
    });

    await step('2. Every other sign-in in the company ends; the admin stays signed in here', async () => {
      const r = await admin.post('/api/admin/sessions/revoke-all', {});
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.ok(r.data.deleted >= 4, `deleted ${r.data.deleted}`);
      for (const c of [phone, laptop, other, adminOtherDevice]) {
        assert.equal((await c.get('/api/bootstrap')).status, 401);
      }
      assert.equal((await admin.get('/api/bootstrap')).status, 200);
    });

    await step('3. EkoTech operators are not signed out by a company admin, and it is logged', async () => {
      assert.equal((await platformAdmin.get('/api/bootstrap')).status, 200);
      const logs = await admin.get('/api/admin/audit-logs?limit=20');
      const list = Array.isArray(logs.data) ? logs.data : logs.data.logs || logs.data.items || [];
      assert.ok(list.some((l) => l.action === 'admin.session_revoke_all'), JSON.stringify(list.map((l) => l.action)));
    });

    await step('4. A person can sign out their own other devices and keep this one', async () => {
      const here = await login('thaovy@ekotech.io.vn');
      const there = await login('thaovy@ekotech.io.vn');
      const elsewhere = await login('thaovy@ekotech.io.vn');
      const r = await here.del('/api/auth/sessions');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.deleted, 2);
      assert.equal((await there.get('/api/bootstrap')).status, 401);
      assert.equal((await elsewhere.get('/api/bootstrap')).status, 401);
      assert.equal((await here.get('/api/bootstrap')).status, 200);
      assert.equal((await admin.get('/api/bootstrap')).status, 200, 'other people are not affected');
    });

    console.log(`R123 admin sign out all: ${passed}/4 passed`);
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
