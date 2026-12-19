import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R84: reading a chat clears its chat and mention notifications, and nothing else.

const TEST_PORT = 3993;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r84-readclear-'));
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

const ids = (list) => (Array.isArray(list) ? list.map((t) => t.id) : []);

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

  const unreadFor = async (client, channelId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === channelId && !n.is_read);
  };

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const reader = await login('ducminh@ekotech.io.vn');
    const a = await sender.post('/api/channels', { name: 'R84 A', visibility: 'private', member_ids: ['u-ducminh'] });
    const b = await sender.post('/api/channels', { name: 'R84 B', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);

    await step('1. Reading one chat clears its notifications but not another chat\'s', async () => {
      await sender.post(`/api/channels/${a.data.id}/messages`, { content: 'r84 hello A' });
      await sender.post(`/api/channels/${a.data.id}/messages`, { content: '@Đức Minh r84 ping', mentions: ['u-ducminh'] });
      await sender.post(`/api/channels/${b.data.id}/messages`, { content: 'r84 hello B' });
      assert.ok((await unreadFor(reader, a.data.id)).length >= 2);
      assert.equal((await unreadFor(reader, b.data.id)).length, 1);
      assert.equal((await reader.post(`/api/channels/${a.data.id}/read`)).status, 200);
      assert.equal((await unreadFor(reader, a.data.id)).length, 0);
      assert.equal((await unreadFor(reader, b.data.id)).length, 1);
    });

    console.log(`ALL ${passed} R84 READ CLEARS NOTIFICATION TESTS PASSED!`);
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
