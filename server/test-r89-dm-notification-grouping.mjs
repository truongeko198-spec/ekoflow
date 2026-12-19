import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R89: DM notifications fold into one per conversation (urgent ones stay separate).

const TEST_PORT = 3998;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r89-dm-'));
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

  const notesFor = async (client, channelId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === channelId && n.type === 'chat');
  };

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const reader = await login('ducminh@ekotech.io.vn');
    const dm = await sender.post('/api/channels/dm', { target_user_id: 'u-ducminh' });
    assert.ok([200, 201].includes(dm.status), JSON.stringify(dm.data));
    const chId = dm.data.id;

    await step('1. Three DMs in a row make one notification that counts them', async () => {
      for (const t of ['a', 'b', 'c']) {
        assert.equal((await sender.post(`/api/channels/${chId}/messages`, { content: `r89 ${t}` })).status, 201);
      }
      const chat = await notesFor(reader, chId);
      assert.equal(chat.length, 1, JSON.stringify(chat.map((n) => n.title)));
      assert.ok(chat[0].title.startsWith('3 tin nhắn mới từ'), chat[0].title);
      assert.ok(String(chat[0].body).includes('r89 c'), 'shows the newest message');
    });

    await step('2. An urgent DM gets its own notification', async () => {
      const m = await sender.post(`/api/channels/${chId}/messages`, { content: 'r89 gấp', is_urgent: true });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      const chat = await notesFor(reader, chId);
      assert.equal(chat.length, 2, JSON.stringify(chat.map((n) => n.title)));
    });

    await step('3. Once read, the next DM starts a fresh notification', async () => {
      const grouped = (await notesFor(reader, chId)).find((n) => n.title.startsWith('3 tin nhắn'));
      assert.equal((await reader.patch(`/api/notifications/${grouped.id}/read`, { is_read: true })).status, 200);
      await sender.post(`/api/channels/${chId}/messages`, { content: 'r89 d' });
      const fresh = (await notesFor(reader, chId)).find((n) => !n.is_read && !n.urgent && n.id !== grouped.id);
      assert.ok(fresh, 'a new notification exists');
      assert.ok(fresh.title.startsWith('Tin nhắn mới từ'), fresh.title);
    });

    console.log(`ALL ${passed} R89 DM NOTIFICATION GROUPING TESTS PASSED!`);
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
