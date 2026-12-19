import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R88: message length limit, no blank edits, deleting a thread starter keeps its replies.

const TEST_PORT = 3997;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r88-msglimits-'));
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

  try {
    const me = await login('giahuy@ekotech.io.vn');
    const peer = await login('ducminh@ekotech.io.vn');
    const grp = await me.post('/api/channels', { name: 'R88 Room', visibility: 'private', member_ids: ['u-ducminh'] });
    const chId = grp.data.id;

    await step('1. Messages over 10,000 characters are refused, also when edited or scheduled', async () => {
      const long = 'a'.repeat(10_001);
      const r = await me.post(`/api/channels/${chId}/messages`, { content: long });
      assert.equal(r.status, 413);
      assert.equal(r.data.code, 'MESSAGE_TOO_LONG');
      assert.equal((await me.post(`/api/channels/${chId}/messages`, { content: 'a'.repeat(10_000) })).status, 201);
      const m = await me.post(`/api/channels/${chId}/messages`, { content: 'r88 short' });
      assert.equal((await me.patch(`/api/messages/${m.data.id}`, { content: long })).status, 413);
      const sendAt = new Date(Date.now() + 3600_000).toISOString();
      assert.equal((await me.post(`/api/channels/${chId}/scheduled`, { content: long, send_at: sendAt })).status, 413);
    });

    await step('2. A text message cannot be edited down to nothing', async () => {
      const m = await me.post(`/api/channels/${chId}/messages`, { content: 'r88 keep me' });
      assert.equal((await me.patch(`/api/messages/${m.data.id}`, { content: '   ' })).status, 400);
    });

    await step('3. Deleting a message that started a thread keeps the replies under a placeholder', async () => {
      const root = await me.post(`/api/channels/${chId}/messages`, { content: 'r88 root' });
      const reply = await peer.post(`/api/channels/${chId}/messages`, { content: 'r88 reply', thread_root_id: root.data.id });
      assert.equal(reply.status, 201);
      const del = await me.del(`/api/messages/${root.data.id}`);
      assert.equal(del.status, 200);
      assert.equal(del.data.kept_for_thread, true);
      const thread = await peer.get(`/api/messages/${root.data.id}/thread`);
      assert.equal(thread.status, 200, JSON.stringify(thread.data));
      assert.ok(JSON.stringify(thread.data).includes('r88 reply'));
      assert.equal(JSON.stringify(thread.data).includes('r88 root'), false);
    });

    await step('4. Deleting a plain message removes it and its saved copies', async () => {
      const m = await me.post(`/api/channels/${chId}/messages`, { content: 'r88 bye' });
      assert.equal((await peer.post(`/api/saved-messages/${m.data.id}/toggle`)).status, 200);
      assert.equal((await me.del(`/api/messages/${m.data.id}`)).status, 200);
      const saved = await peer.get('/api/saved-messages');
      assert.equal(JSON.stringify(saved.data).includes('r88 bye'), false);
    });

    console.log(`ALL ${passed} R88 MESSAGE LIMIT TESTS PASSED!`);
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
