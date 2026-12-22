import WebSocket from 'ws';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R93: @here pings only people online; big groups limit @all and @here to admins.

const TEST_PORT = 4002;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r93-mentions-'));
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
      EKOFLOW_BROAD_MENTION_LIMIT: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  const mentionsFor = async (client, chId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === chId && n.type === 'mention');
  };

  try {
    const owner = await login('giahuy@ekotech.io.vn');
    const online = await login('ducminh@ekotech.io.vn');
    const offline = await login('linhchi@ekotech.io.vn');
    const grp = await owner.post('/api/channels', { name: 'R93 Team', visibility: 'private', member_ids: ['u-ducminh', 'u-linhchi'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const chId = grp.data.id;
    for (const [c, id] of [[online, 'u-ducminh'], [offline, 'u-linhchi']]) {
      const r = await c.patch(`/api/channels/${chId}/members/${id}`, { notification_mode: 'mentions' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    const sock = await openSocket(online.token);
    await sleep(200);

    await step('1. @here reaches only the members who are online', async () => {
      const m = await owner.post(`/api/channels/${chId}/messages`, { content: '@here họp 5 phút', mentions: ['here'] });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      assert.equal(m.data.mention_all_blocked, undefined);
      assert.equal((await mentionsFor(online, chId)).length, 1);
      assert.equal((await mentionsFor(offline, chId)).length, 0);
    });

    await step('2. In a big group a regular member cannot ping everyone', async () => {
      const m = await online.post(`/api/channels/${chId}/messages`, { content: '@all ơi xem giúp', mentions: ['all'] });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      assert.equal(m.data.mention_all_blocked, true);
      assert.ok(!(m.data.mentions || []).includes('all'));
      assert.equal((await mentionsFor(offline, chId)).length, 0);
    });

    await step('3. The group owner still can', async () => {
      const m = await owner.post(`/api/channels/${chId}/messages`, { content: '@all ơi xem giúp', mentions: ['all'] });
      assert.equal(m.status, 201);
      assert.equal(m.data.mention_all_blocked, undefined);
      assert.equal((await mentionsFor(offline, chId)).length, 1);
    });

    await step('4. Editing a message to name someone new tells them once', async () => {
      const before = (await mentionsFor(offline, chId)).length;
      const onlineBefore = (await mentionsFor(online, chId)).length;
      const m = await owner.post(`/api/channels/${chId}/messages`, { content: 'r93 chào' });
      assert.equal(m.status, 201);
      const e1 = await owner.patch(`/api/messages/${m.data.id}`, { content: 'r93 chào @Linh Chi', mentions: ['u-linhchi'] });
      assert.equal(e1.status, 200, JSON.stringify(e1.data));
      assert.equal((await mentionsFor(offline, chId)).length, before + 1);
      const e2 = await owner.patch(`/api/messages/${m.data.id}`, { content: 'r93 chào @Linh Chi nhé', mentions: ['u-linhchi'] });
      assert.equal(e2.status, 200);
      assert.equal((await mentionsFor(offline, chId)).length, before + 1, 'no second ping for the same person');
      const e3 = await owner.patch(`/api/messages/${m.data.id}`, { content: 'r93 chào @all', mentions: ['all'] });
      assert.equal(e3.status, 200);
      assert.equal((await mentionsFor(online, chId)).length, onlineBefore, 'adding @all by an edit stays quiet');
    });

    sock.ws.close();
    console.log(`ALL ${passed} R93 MENTION TESTS PASSED!`);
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
