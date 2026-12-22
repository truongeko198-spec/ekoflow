import WebSocket from 'ws';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R90: live presence (online now, last seen, and hiding it).

const TEST_PORT = 3999;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r90-presence-'));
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function openSocket(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    ws.on('message', (raw) => {
      try {
        events.push(JSON.parse(raw.toString()));
      } catch {
        /* ignore */
      }
    });
    ws.on('open', () => resolve({ ws, events }));
    ws.on('error', reject);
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
      EKOFLOW_PRESENCE_GRACE_MS: '300',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  const presenceOf = async (client, id) => {
    const r = await client.get(`/api/presence?ids=${id}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.items.find((x) => x.user_id === id);
  };

  try {
    const viewer = await login('giahuy@ekotech.io.vn');
    const person = await login('ducminh@ekotech.io.vn');
    const watch = await openSocket(viewer.token);

    await step('1. Opening the app shows the person as online to coworkers', async () => {
      assert.equal((await presenceOf(viewer, 'u-ducminh')).online, false);
      const s = await openSocket(person.token);
      await sleep(200);
      assert.equal((await presenceOf(viewer, 'u-ducminh')).online, true);
      assert.ok(watch.events.some((e) => e.type === 'presence:update' && e.payload.user_id === 'u-ducminh' && e.payload.online === true));
      person.sock = s;
    });

    await step('2. Closing it shows a last-seen time after a short grace period', async () => {
      person.sock.ws.close();
      await sleep(100);
      assert.equal((await presenceOf(viewer, 'u-ducminh')).online, true, 'still online inside the grace period');
      await sleep(600);
      const p = await presenceOf(viewer, 'u-ducminh');
      assert.equal(p.online, false);
      assert.ok(p.last_seen_at && Date.now() - Date.parse(p.last_seen_at) < 10_000, JSON.stringify(p));
      assert.ok(watch.events.some((e) => e.type === 'presence:update' && e.payload.user_id === 'u-ducminh' && e.payload.online === false));
    });

    await step('3. A quick reconnect never flashes offline', async () => {
      const a = await openSocket(person.token);
      await sleep(150);
      const before = watch.events.length;
      a.ws.close();
      await sleep(50);
      const b = await openSocket(person.token);
      await sleep(600);
      const offline = watch.events.slice(before).filter((e) => e.type === 'presence:update' && e.payload.user_id === 'u-ducminh' && e.payload.online === false);
      assert.equal(offline.length, 0);
      assert.equal((await presenceOf(viewer, 'u-ducminh')).online, true);
      person.sock = b;
    });

    await step('4. Hiding activity makes the person read as unknown to others', async () => {
      const r = await person.patch('/api/users/me/privacy', { show_last_seen: false });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const p = await presenceOf(viewer, 'u-ducminh');
      assert.equal(p.hidden, true);
      assert.equal(p.online, false);
      assert.equal(p.last_seen_at, null);
      const users = await viewer.get('/api/users');
      const list = Array.isArray(users.data) ? users.data : users.data.users || users.data.items || [];
      const row = list.find((u) => u.id === 'u-ducminh');
      if (row) assert.equal(row.last_seen_at ?? null, null, 'user lists do not leak it either');
      assert.equal((await presenceOf(person, 'u-ducminh')).online, true, 'the person still sees themselves');
      assert.equal((await person.patch('/api/users/me/privacy', { show_last_seen: 'no' })).status, 400);
    });

    await step('5. Unknown or unrelated ids are not answered', async () => {
      const r = await viewer.get('/api/presence?ids=u-nobody');
      assert.deepEqual(r.data.items, []);
    });

    person.sock.ws.close();
    watch.ws.close();
    console.log(`ALL ${passed} R90 PRESENCE TESTS PASSED!`);
  } catch (err) {
    console.error(serverErr.slice(-1500));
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
