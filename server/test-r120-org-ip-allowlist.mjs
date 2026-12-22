import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R120: a company limits EkoFlow to its registered networks.

const TEST_PORT = 4042;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r120-ip-'));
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

async function socketCloseCode(token, viaHello) {
  const { WebSocket } = await import('ws');
  const url = `ws://127.0.0.1:${TEST_PORT}/ws`;
  return new Promise((resolve) => {
    const ws = new WebSocket(url, viaHello ? undefined : { headers: { Authorization: `Bearer ${token}` } });
    const timer = setTimeout(() => {
      ws.terminate();
      resolve('open');
    }, 2500);
    ws.on('open', () => {
      if (viaHello) ws.send(JSON.stringify({ type: 'hello', token }));
    });
    ws.on('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    ws.on('error', () => {});
  });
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
    const companyAdmin = await login('giahuy@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('1. Bad entries are refused, and an admin cannot lock out their own address', async () => {
      const bad = await companyAdmin.patch('/api/admin/organization', { policies: { login_ip_allowlist: ['10.0.0.0/8', 'không-phải-ip', '1.2.3.4/40'] } });
      assert.equal(bad.status, 400);
      assert.equal(bad.data.code, 'IP_RULE_INVALID');
      assert.deepEqual(bad.data.invalid, ['không-phải-ip', '1.2.3.4/40']);
      const lock = await companyAdmin.patch('/api/admin/organization', { policies: { login_ip_allowlist: ['10.0.0.0/8'] } });
      assert.equal(lock.status, 400);
      assert.equal(lock.data.code, 'IP_LOCKOUT');
      assert.equal((await member.patch('/api/admin/organization', { policies: { login_ip_allowlist: [] } })).status, 403);
    });

    await step('2. People on a listed network keep working', async () => {
      const ok = await companyAdmin.patch('/api/admin/organization', { policies: { login_ip_allowlist: '127.0.0.1\n10.0.0.0/8\n::1' } });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal((await member.get('/api/bootstrap')).status, 200);
      assert.equal(await socketCloseCode(member.token, false), 'open');
    });

    await step('3. Off the list, requests and live connections are refused', async () => {
      const r = await platformAdmin.patch('/api/admin/organization', { policies: { login_ip_allowlist: ['10.0.0.0/8'] } });
      assert.equal(r.status, 200, 'the platform operator is not locked out');
      const blocked = await member.get('/api/bootstrap');
      assert.equal(blocked.status, 403);
      assert.equal(blocked.data.code, 'IP_NOT_ALLOWED');
      assert.equal((await member.post('/api/channels/ch-general/messages', { content: 'R120' })).status, 403);
      assert.equal((await member.get('/api/orgs')).status, 200, 'listing companies stays open so the person can switch');
      assert.equal(await socketCloseCode(member.token, false), 4403);
      assert.equal(await socketCloseCode(member.token, true), 4403);
      assert.equal((await platformAdmin.get('/api/bootstrap')).status, 200);
    });

    await step('4. Clearing the list opens access again', async () => {
      assert.equal((await platformAdmin.patch('/api/admin/organization', { policies: { login_ip_allowlist: [] } })).status, 200);
      assert.equal((await member.get('/api/bootstrap')).status, 200);
    });

    await step('5. An admin can see the address they are using, to add it to the list', async () => {
      const r = await companyAdmin.get('/api/admin/my-ip');
      assert.equal(r.status, 200);
      assert.ok(['127.0.0.1', '::1'].includes(r.data.ip), r.data.ip);
      assert.equal((await member.get('/api/admin/my-ip')).status, 403);
    });

    console.log(`R120 org IP allowlist: ${passed}/5 passed`);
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
