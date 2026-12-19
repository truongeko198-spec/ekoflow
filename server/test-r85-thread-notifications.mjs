import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R85: thread replies notify the people in the thread, not the whole channel.

const TEST_PORT = 3994;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r85-thread-'));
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
    const starter = await login('giahuy@ekotech.io.vn');
    const replier = await login('ducminh@ekotech.io.vn');
    const bystander = await login('linhchi@ekotech.io.vn');
    const grp = await starter.post('/api/channels', { name: 'R85 Room', visibility: 'private', member_ids: ['u-ducminh', 'u-linhchi'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const chId = grp.data.id;
    const root = await starter.post(`/api/channels/${chId}/messages`, { content: 'r85 kickoff' });
    const rootId = root.data.id || root.data.message?.id;
    const beforeBystander = (await notesFor(bystander, chId)).length;

    await step('1. A reply notifies whoever started the thread, not the rest of the channel', async () => {
      const r = await replier.post(`/api/channels/${chId}/messages`, { content: 'r85 reply one', thread_root_id: rootId });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const starterNotes = (await notesFor(starter, chId)).filter((n) => String(n.title).includes('chủ đề'));
      assert.equal(starterNotes.length, 1, JSON.stringify((await notesFor(starter, chId)).map((n) => n.title)));
      assert.equal((await notesFor(bystander, chId)).length, beforeBystander);
    });

    await step('2. More replies fold into the same notification; people who replied hear back too', async () => {
      await replier.post(`/api/channels/${chId}/messages`, { content: 'r85 reply two', thread_root_id: rootId });
      const starterNotes = (await notesFor(starter, chId)).filter((n) => String(n.title).includes('chủ đề'));
      assert.equal(starterNotes.length, 1);
      assert.ok(starterNotes[0].title.startsWith('2 trả lời'), starterNotes[0].title);
      await starter.post(`/api/channels/${chId}/messages`, { content: 'r85 thanks', thread_root_id: rootId });
      const replierNotes = (await notesFor(replier, chId)).filter((n) => String(n.title).includes('chủ đề'));
      assert.equal(replierNotes.length, 1);
    });

    await step('3. Someone outside the thread still hears it when @mentioned', async () => {
      await replier.post(`/api/channels/${chId}/messages`, { content: '@Linh Chi r85 xem nhé', thread_root_id: rootId, mentions: ['u-linhchi'] });
      const mentions = (await notesFor(bystander, chId)).filter((n) => n.type === 'mention');
      assert.equal(mentions.length, 1);
    });

    console.log(`ALL ${passed} R85 THREAD NOTIFICATION TESTS PASSED!`);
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
