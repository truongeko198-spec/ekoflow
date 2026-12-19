import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R98: follow or stop following a thread.

const TEST_PORT = 4007;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r98-follow-'));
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

  // Thread notifications are grouped per thread: count unread ones and their reply total.
  const threadNote = async (client, rootId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.find((n) => n.meta?.thread_root_id === rootId && !n.is_read) || null;
  };
  const readAll = async (client) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    for (const n of list) if (!n.is_read) await client.patch(`/api/notifications/${n.id}/read`, { is_read: true });
  };

  try {
    const a = await login('giahuy@ekotech.io.vn');
    const b = await login('ducminh@ekotech.io.vn');
    const c = await login('linhchi@ekotech.io.vn');
    const grp = await a.post('/api/channels', { name: 'R98 Team', visibility: 'private', member_ids: ['u-ducminh', 'u-linhchi'] });
    const chId = grp.data.id;
    const root = await a.post(`/api/channels/${chId}/messages`, { content: 'r98 root' });
    const reply = (client, text) => client.post(`/api/channels/${chId}/messages`, { content: text, thread_root_id: root.data.id });
    assert.equal((await reply(b, 'r98 b1')).status, 201);
    await readAll(b);
    await readAll(c);

    await step('1. Someone who replied follows the thread by default', async () => {
      assert.equal((await b.get(`/api/messages/${root.data.id}/thread`)).data.following, true);
      assert.equal((await c.get(`/api/messages/${root.data.id}/thread`)).data.following, false);
      await reply(a, 'r98 a1');
      assert.ok(await threadNote(b, root.data.id), 'b is told');
      assert.equal(await threadNote(c, root.data.id), null, 'c never wrote there');
      await readAll(b);
    });

    await step('2. After unfollowing, new replies stay quiet', async () => {
      const r = await b.post(`/api/messages/${root.data.id}/thread-follow`, { follow: false });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await reply(a, 'r98 a2');
      assert.equal(await threadNote(b, root.data.id), null);
    });

    await step('3. Following a thread you never wrote in brings its replies', async () => {
      assert.equal((await c.post(`/api/messages/${root.data.id}/thread-follow`, { follow: true })).status, 200);
      await reply(a, 'r98 a3');
      assert.ok(await threadNote(c, root.data.id));
    });

    await step('4. Replying again follows it again', async () => {
      await reply(b, 'r98 b2');
      assert.equal((await b.get(`/api/messages/${root.data.id}/thread`)).data.following, true);
      await reply(a, 'r98 a4');
      assert.ok(await threadNote(b, root.data.id));
    });

    await step('5. Bad input and replies (not roots) are refused', async () => {
      assert.equal((await b.post(`/api/messages/${root.data.id}/thread-follow`, { follow: 'yes' })).status, 400);
      const r = await reply(a, 'r98 a5');
      assert.equal((await b.post(`/api/messages/${r.data.id}/thread-follow`, { follow: true })).status, 404);
    });

    console.log(`ALL ${passed} R98 THREAD FOLLOW TESTS PASSED!`);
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
