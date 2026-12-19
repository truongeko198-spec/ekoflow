import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R94: archived chats hide away and come back on a new message unless muted.

const TEST_PORT = 4003;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r94-archive-'));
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

  const chatOf = async (client, id) => {
    const r = await client.get('/api/channels');
    const list = Array.isArray(r.data) ? r.data : r.data.channels || r.data.items || [];
    return list.find((c) => c.id === id);
  };

  try {
    const owner = await login('giahuy@ekotech.io.vn');
    const me = await login('ducminh@ekotech.io.vn');
    const grp = await owner.post('/api/channels', { name: 'R94 Team', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const chId = grp.data.id;

    await step('1. Archiving a chat only affects the person who archived it', async () => {
      const r = await me.patch(`/api/channels/${chId}/members/u-ducminh`, { archived: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal((await chatOf(me, chId)).archived, true);
      assert.equal((await chatOf(owner, chId)).archived, false);
    });

    await step('2. A new message brings it back', async () => {
      assert.equal((await owner.post(`/api/channels/${chId}/messages`, { content: 'r94 hi' })).status, 201);
      assert.equal((await chatOf(me, chId)).archived, false);
    });

    await step('3. A muted archived chat stays archived', async () => {
      assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { notification_mode: 'mute', archived: true })).status, 200);
      assert.equal((await owner.post(`/api/channels/${chId}/messages`, { content: 'r94 again' })).status, 201);
      const c = await chatOf(me, chId);
      assert.equal(c.archived, true);
      assert.equal(c.notification_mode, 'mute', 'archiving keeps the mute');
    });

    await step('4. Unarchiving puts it back and changing other settings keeps the archive', async () => {
      assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { pinned_chat: true })).status, 200);
      assert.equal((await chatOf(me, chId)).archived, true, 'pinning does not unarchive');
      assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { archived: false })).status, 200);
      assert.equal((await chatOf(me, chId)).archived, false);
    });

    await step('5. Nobody can archive a chat for someone else', async () => {
      const r = await owner.patch(`/api/channels/${chId}/members/u-ducminh`, { archived: true });
      assert.equal((await chatOf(me, chId)).archived, false, JSON.stringify(r.data));
    });

    console.log(`ALL ${passed} R94 ARCHIVE CHAT TESTS PASSED!`);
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
