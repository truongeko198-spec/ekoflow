import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R95: chats can auto-delete old messages (pinned ones stay).

const TEST_PORT = 4004;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r95-autodel-'));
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

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_REMINDER_TICK_MS: '300',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  const listIds = async (client, chId) => {
    const r = await client.get(`/api/channels/${chId}/messages`);
    const list = Array.isArray(r.data) ? r.data : r.data.messages || r.data.items || [];
    return list;
  };

  try {
    const a = await login('giahuy@ekotech.io.vn');
    const b = await login('ducminh@ekotech.io.vn');
    const dm = await a.post('/api/channels/dm', { target_user_id: 'u-ducminh' });
    const dmId = dm.data.id;

    await step('1. Either person in a DM can turn it on, and both see a notice', async () => {
      const bad = await b.patch(`/api/channels/${dmId}/auto-delete`, { seconds: 123 });
      assert.equal(bad.status, 400);
      const r = await b.patch(`/api/channels/${dmId}/auto-delete`, { seconds: 86400 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.auto_delete_seconds, 86400);
      const msgs = await listIds(a, dmId);
      assert.ok(msgs.some((m) => m.msg_type === 'system' && /tự xóa/.test(m.content)), 'system notice posted');
    });

    await step('2. In a group only its managers can change it', async () => {
      const grp = await a.post('/api/channels', { name: 'R95 Team', visibility: 'private', member_ids: ['u-ducminh'] });
      const denied = await b.patch(`/api/channels/${grp.data.id}/auto-delete`, { seconds: 604800 });
      assert.equal(denied.status, 403);
      assert.equal((await a.patch(`/api/channels/${grp.data.id}/auto-delete`, { seconds: 604800 })).status, 200);
    });

    await step('3. Messages older than the limit go away, pinned and recent ones stay', async () => {
      const old1 = await a.post(`/api/channels/${dmId}/messages`, { content: 'r95 old' });
      const oldPinned = await a.post(`/api/channels/${dmId}/messages`, { content: 'r95 old pinned' });
      const fresh = await a.post(`/api/channels/${dmId}/messages`, { content: 'r95 fresh' });
      assert.equal((await a.patch(`/api/messages/${oldPinned.data.id}`, { is_pinned: true })).status, 200);
      const twoDaysAgo = new Date(Date.now() - 2 * 86400_000).toISOString();
      const raw = new DatabaseSync(TMP_DB);
      raw.prepare('UPDATE messages SET created_at = ? WHERE id IN (?, ?)').run(twoDaysAgo, old1.data.id, oldPinned.data.id);
      raw.close();
      await sleep(1200);
      const ids = (await listIds(a, dmId)).map((m) => m.id);
      assert.ok(!ids.includes(old1.data.id), 'old message removed');
      assert.ok(ids.includes(oldPinned.data.id), 'pinned message kept');
      assert.ok(ids.includes(fresh.data.id), 'recent message kept');
    });

    await step('4. Turning it off stops the deleting', async () => {
      assert.equal((await a.patch(`/api/channels/${dmId}/auto-delete`, { seconds: 0 })).status, 200);
      const m = await a.post(`/api/channels/${dmId}/messages`, { content: 'r95 keep' });
      const raw = new DatabaseSync(TMP_DB);
      raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 40 * 86400_000).toISOString(), m.data.id);
      raw.close();
      await sleep(900);
      assert.ok((await listIds(a, dmId)).some((x) => x.id === m.data.id));
    });

    console.log(`ALL ${passed} R95 AUTO-DELETE TESTS PASSED!`);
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
