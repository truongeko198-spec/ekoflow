import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R79: mark a chat unread again, from one message or the newest one.

const TEST_PORT = 3988;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r79-unread-'));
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

  const unreadOf = async (client, channelId) => {
    const r = await client.get('/api/channels');
    const list = Array.isArray(r.data) ? r.data : r.data.channels || [];
    const ch = list.find((c) => c.id === channelId);
    return ch ? ch.unread_count : null;
  };

  try {
    const reader = await login('minhanh@ekotech.io.vn');
    const writer = await login('giahuy@ekotech.io.vn');
    const grp = await writer.post('/api/channels', { name: 'R79 Unread', visibility: 'private', member_ids: ['u-minhanh'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const chId = grp.data.id;
    const sent = [];
    for (const text of ['one', 'two', 'three']) {
      const m = await writer.post(`/api/channels/${chId}/messages`, { content: `r79 ${text}` });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      sent.push(m.data.id || m.data.message?.id);
    }
    assert.equal((await reader.post(`/api/channels/${chId}/read`)).status, 200);
    assert.equal(await unreadOf(reader, chId), 0);

    await step('1. Mark unread from a message: that message and the ones after it count again', async () => {
      const r = await reader.post(`/api/channels/${chId}/mark-unread`, { message_id: sent[1] });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.unread_count, 2);
      assert.equal(await unreadOf(reader, chId), 2);
      assert.equal(await unreadOf(writer, chId), 0, "the sender's own count is untouched");
    });

    await step('2. Mark unread without a message picks the newest one from someone else', async () => {
      await reader.post(`/api/channels/${chId}/read`);
      const r = await reader.post(`/api/channels/${chId}/mark-unread`, {});
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.unread_count, 1);
    });

    await step('3. Reading again clears it; bad message ids and outsiders are refused', async () => {
      await reader.post(`/api/channels/${chId}/read`);
      assert.equal(await unreadOf(reader, chId), 0);
      assert.equal((await reader.post(`/api/channels/${chId}/mark-unread`, { message_id: 'msg-nope' })).status, 404);
      const outsider = await login('linhchi@ekotech.io.vn');
      const denied = await outsider.post(`/api/channels/${chId}/mark-unread`, {});
      assert.ok([403, 404].includes(denied.status), String(denied.status));
      const empty = await writer.post('/api/channels', { name: 'R79 Empty', visibility: 'private', member_ids: ['u-minhanh'] });
      assert.equal((await reader.post(`/api/channels/${empty.data.id}/mark-unread`, {})).status, 400);
    });

    console.log(`ALL ${passed} R79 MARK UNREAD TESTS PASSED!`);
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
