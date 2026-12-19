import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R81: chat reminders actually go off, once, and stay private to their owner.

const TEST_PORT = 3990;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r81-reminders-'));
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
      EKOFLOW_REMINDER_TICK_MS: '700',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  const reminderNotes = async (client) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => n.type === 'reminder');
  };

  try {
    const me = await login('giahuy@ekotech.io.vn');
    const other = await login('thaovy@ekotech.io.vn');
    const grp = await me.post('/api/channels', { name: 'R81 Remind', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const msg = await me.post(`/api/channels/${grp.data.id}/messages`, { content: 'r81 check the contract' });
    assert.equal(msg.status, 201);
    const msgId = msg.data.id || msg.data.message?.id;

    await step('1. A reminder about a message goes off once when its time comes', async () => {
      const past = new Date(Date.now() - 1000).toISOString();
      const r = await me.post('/api/reminders', { message_id: msgId, text: 'r81 contract', remind_at: past });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.channel_id, grp.data.id);
      let notes = [];
      for (let i = 0; i < 20 && notes.length === 0; i++) {
        await new Promise((res) => setTimeout(res, 300));
        notes = await reminderNotes(me);
      }
      assert.equal(notes.length, 1, 'one reminder notification');
      assert.ok(String(notes[0].title).includes('r81 contract'));
      await new Promise((res) => setTimeout(res, 1600));
      assert.equal((await reminderNotes(me)).length, 1, 'not sent twice');
    });

    await step('2. A future reminder waits; done reminders never fire', async () => {
      const later = new Date(Date.now() + 3600_000).toISOString();
      assert.equal((await me.post('/api/reminders', { text: 'r81 later', remind_at: later })).status, 201);
      const soon = await me.post('/api/reminders', { text: 'r81 cancelled', remind_at: new Date(Date.now() + 1500).toISOString() });
      assert.equal((await me.patch(`/api/reminders/${soon.data.id}/done`, { done: true })).status, 200);
      await new Promise((res) => setTimeout(res, 2500));
      const titles = (await reminderNotes(me)).map((n) => n.title).join('|');
      assert.equal(titles.includes('r81 later'), false);
      assert.equal(titles.includes('r81 cancelled'), false);
    });

    await step('3. Nobody can set a reminder on a chat they are not in, or with a bad time', async () => {
      const denied = await other.post('/api/reminders', { message_id: msgId, text: 'peek' });
      assert.ok([403, 404].includes(denied.status), String(denied.status));
      assert.equal((await me.post('/api/reminders', { text: 'x', remind_at: 'not a date' })).status, 400);
      assert.equal((await reminderNotes(other)).length, 0);
    });

    console.log(`ALL ${passed} R81 CHAT REMINDER TESTS PASSED!`);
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
