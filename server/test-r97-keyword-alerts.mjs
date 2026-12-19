import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R97: chosen keywords notify like a mention.

const TEST_PORT = 4006;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r97-keywords-'));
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

  const mentionsFor = async (client, chId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === chId && n.type === 'mention');
  };

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const me = await login('ducminh@ekotech.io.vn');
    const grp = await sender.post('/api/channels', { name: 'R97 Team', visibility: 'private', member_ids: ['u-ducminh'] });
    const chId = grp.data.id;
    assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { notification_mode: 'mentions' })).status, 200);

    await step('1. Keywords are cleaned up and capped at 10', async () => {
      const many = ['Hussio', 'báo giá', 'x', 'hussio', ...Array.from({ length: 12 }, (_, i) => `từ${i}`)];
      const r = await me.patch('/api/notifications/preferences', { keywords: many });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.keywords.length, 10);
      assert.deepEqual(r.data.keywords.slice(0, 2), ['hussio', 'báo giá']);
      assert.ok(!r.data.keywords.includes('x'));
    });

    await step('2. A message with a keyword notifies like a mention, even in mentions-only mode', async () => {
      assert.equal((await sender.post(`/api/channels/${chId}/messages`, { content: 'Có đơn HUSSIO mới nè' })).status, 201);
      const notes = await mentionsFor(me, chId);
      assert.equal(notes.length, 1);
      assert.ok(notes[0].title.includes('"hussio"'), notes[0].title);
    });

    await step('3. Only whole words match, and multi-word keywords work', async () => {
      assert.equal((await sender.post(`/api/channels/${chId}/messages`, { content: 'xem hussiovn.com' })).status, 201);
      assert.equal((await mentionsFor(me, chId)).length, 1, 'part of a longer word does not count');
      assert.equal((await sender.post(`/api/channels/${chId}/messages`, { content: 'Báo giá tuần này đây' })).status, 201);
      assert.equal((await mentionsFor(me, chId)).length, 2);
    });

    await step('4. Your own messages never alert you', async () => {
      assert.equal((await me.post(`/api/channels/${chId}/messages`, { content: 'hussio ok' })).status, 201);
      assert.equal((await mentionsFor(me, chId)).length, 2);
    });

    console.log(`ALL ${passed} R97 KEYWORD ALERT TESTS PASSED!`);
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
