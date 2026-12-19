import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R87: chat notifications still honor each person's Do Not Disturb after loading settings in bulk.

const TEST_PORT = 3996;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r87-dnd-'));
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

  const notesFor = async (client, channelId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === channelId);
  };

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const quiet = await login('ducminh@ekotech.io.vn');
    const normal = await login('linhchi@ekotech.io.vn');
    const grp = await sender.post('/api/channels', { name: 'R87 Room', visibility: 'private', member_ids: ['u-ducminh', 'u-linhchi'] });
    const chId = grp.data.id;
    // start == end means Do Not Disturb all day
    assert.equal((await quiet.patch('/api/notifications/preferences', { dnd_enabled: true, dnd_start: '00:00', dnd_end: '00:00' })).status, 200);

    await step('1. Someone in Do Not Disturb gets nothing; the others are notified', async () => {
      await sender.post(`/api/channels/${chId}/messages`, { content: 'r87 normal' });
      assert.equal((await notesFor(quiet, chId)).length, 0);
      assert.equal((await notesFor(normal, chId)).length, 1);
    });

    await step('2. An urgent message still reaches them', async () => {
      const r = await sender.post(`/api/channels/${chId}/messages`, { content: 'r87 urgent', is_urgent: true });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal((await notesFor(quiet, chId)).length, 1);
    });

    console.log(`ALL ${passed} R87 NOTIFY DND TESTS PASSED!`);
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
