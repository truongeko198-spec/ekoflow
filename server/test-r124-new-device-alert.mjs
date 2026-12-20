import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R124: a sign-in from a new kind of device is reported to the account owner.

const TEST_PORT = 4047;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r124-device-'));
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

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const CHROME_WIN_NEWER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function loginAs(email, ua) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return makeClient(data.token);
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

  const alerts = async (client) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => String(n.title).startsWith('Đăng nhập mới'));
  };

  try {
    await step('1. The first device and repeat sign-ins on it stay quiet, even after a browser update', async () => {
      const a = await loginAs('giahuy@ekotech.io.vn', CHROME_WIN);
      await loginAs('giahuy@ekotech.io.vn', CHROME_WIN);
      await loginAs('giahuy@ekotech.io.vn', CHROME_WIN_NEWER);
      assert.equal((await alerts(a)).length, 0);
    });

    await step('2. A sign-in on a new kind of device is reported with a readable name', async () => {
      const phone = await loginAs('giahuy@ekotech.io.vn', SAFARI_IPHONE);
      const list = await alerts(phone);
      assert.equal(list.length, 1, JSON.stringify(list.map((n) => n.title)));
      assert.equal(list[0].title, 'Đăng nhập mới trên Safari trên iOS');
      assert.ok(String(list[0].body).includes('Cài đặt > Thiết bị'));
      await loginAs('giahuy@ekotech.io.vn', SAFARI_IPHONE);
      assert.equal((await alerts(phone)).length, 1, 'the same phone is not reported again');
    });

    await step('3. Other people get nothing', async () => {
      const other = await loginAs('ducminh@ekotech.io.vn', CHROME_WIN);
      assert.equal((await alerts(other)).length, 0);
    });

    await step('4. Device lists show readable names', async () => {
      const me = await loginAs('giahuy@ekotech.io.vn', CHROME_WIN);
      const mine = await me.get('/api/auth/sessions');
      assert.equal(mine.status, 200);
      assert.ok(mine.data.some((x) => x.device_label === 'Safari trên iOS'), JSON.stringify(mine.data.map((x) => x.device_label)));
      const admin = await loginAs('minhanh@ekotech.io.vn', CHROME_WIN);
      const all = await admin.get('/api/admin/sessions');
      assert.ok(all.data.some((x) => x.device_label === 'Chrome trên Windows'));
    });

    console.log(`R124 new device alert: ${passed}/4 passed`);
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
