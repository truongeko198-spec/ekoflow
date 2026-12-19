import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// R86: mute a chat for a while; it comes back on by itself.

const TEST_PORT = 3995;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r86-mute-'));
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

  const chatNotes = async (client, channelId) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.target_id === channelId);
  };
  const myChannel = async (client, channelId) => {
    const r = await client.get('/api/channels');
    const list = Array.isArray(r.data) ? r.data : r.data.channels || [];
    return list.find((c) => c.id === channelId);
  };

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const me = await login('ducminh@ekotech.io.vn');
    const grp = await sender.post('/api/channels', { name: 'R86 Busy', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const chId = grp.data.id;

    await step('1. Muting for 60 minutes silences the chat and says until when', async () => {
      const r = await me.patch(`/api/channels/${chId}/members/u-ducminh`, { mute_minutes: 60 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const ch = await myChannel(me, chId);
      assert.equal(ch.notification_mode, 'mute');
      const until = Date.parse(ch.muted_until);
      assert.ok(until > Date.now() + 55 * 60_000 && until < Date.now() + 65 * 60_000, ch.muted_until);
      await sender.post(`/api/channels/${chId}/messages`, { content: 'r86 while muted' });
      assert.equal((await chatNotes(me, chId)).length, 0);
    });

    await step('2. When the time is up, the chat notifies again by itself', async () => {
      const db = new DatabaseSync(TMP_DB);
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare("UPDATE channel_members SET muted_until = ? WHERE channel_id = ? AND user_id = 'u-ducminh'").run(new Date(Date.now() - 1000).toISOString(), chId);
      db.close();
      const ch = await myChannel(me, chId);
      assert.equal(ch.notification_mode, 'all');
      assert.equal(ch.muted_until, null);
      await sender.post(`/api/channels/${chId}/messages`, { content: 'r86 after mute' });
      assert.equal((await chatNotes(me, chId)).length, 1);
    });

    await step('3. Mute until turned back on has no end time; bad durations are refused', async () => {
      assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { notification_mode: 'mute' })).status, 200);
      const ch = await myChannel(me, chId);
      assert.equal(ch.notification_mode, 'mute');
      assert.equal(ch.muted_until, null);
      assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { mute_minutes: 0 })).status, 400);
      assert.equal((await me.patch(`/api/channels/${chId}/members/u-ducminh`, { mute_minutes: 999999 })).status, 400);
    });

    console.log(`ALL ${passed} R86 TIMED MUTE TESTS PASSED!`);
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
