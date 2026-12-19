import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R101: a new poll notifies the chat.

const TEST_PORT = 4010;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r101-poll-'));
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

  const notesFor = async (client, chId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === chId);
  };

  try {
    const a = await login('giahuy@ekotech.io.vn');
    const b = await login('ducminh@ekotech.io.vn');
    const c = await login('linhchi@ekotech.io.vn');
    const grp = await a.post('/api/channels', { name: 'R101 Team', visibility: 'private', member_ids: ['u-ducminh', 'u-linhchi'] });
    const chId = grp.data.id;
    assert.equal((await c.patch(`/api/channels/${chId}/members/u-linhchi`, { notification_mode: 'mute' })).status, 200);

    await step('1. Members hear about a new poll', async () => {
      const p = await a.post('/api/polls', { question: 'r101 ăn trưa ở đâu?', options: ['A', 'B'], channel_id: chId });
      assert.equal(p.status, 201, JSON.stringify(p.data));
      const notes = await notesFor(b, chId);
      assert.equal(notes.length, 1);
      assert.ok(String(notes[0].body).includes('r101 ăn trưa'), JSON.stringify(notes[0]));
    });

    await step('2. Muted members and the creator do not', async () => {
      assert.equal((await notesFor(c, chId)).length, 0);
      assert.equal((await notesFor(a, chId)).length, 0);
    });

    console.log(`ALL ${passed} R101 POLL NOTIFY TESTS PASSED!`);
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
