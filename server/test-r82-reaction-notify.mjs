import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R82: reactions notify the author once and only accept a real emoji.

const TEST_PORT = 3991;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r82-reactions-'));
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

  const reactionNotes = async (client) => {
    const r = await client.get('/api/notifications');
    const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
    return list.filter((n) => String(n.title || '').includes('đã thả'));
  };

  try {
    const author = await login('giahuy@ekotech.io.vn');
    const fan = await login('ducminh@ekotech.io.vn');
    const grp = await author.post('/api/channels', { name: 'R82 React', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const msg = await author.post(`/api/channels/${grp.data.id}/messages`, { content: 'r82 shipped the release' });
    const msgId = msg.data.id || msg.data.message?.id;

    await step('1. A reaction from someone else notifies the author once', async () => {
      assert.equal((await fan.post(`/api/messages/${msgId}/reactions`, { emoji: '🎉' })).status, 200);
      assert.equal((await fan.post(`/api/messages/${msgId}/reactions`, { emoji: '🎉' })).status, 200); // remove
      assert.equal((await fan.post(`/api/messages/${msgId}/reactions`, { emoji: '🎉' })).status, 200); // add again
      const notes = await reactionNotes(author);
      assert.equal(notes.length, 1, JSON.stringify(notes.map((n) => n.title)));
      assert.ok(notes[0].title.includes('🎉'));
      assert.equal((await reactionNotes(fan)).length, 0);
    });

    await step('2. Your own reactions and muted chats stay quiet', async () => {
      await author.post(`/api/messages/${msgId}/reactions`, { emoji: '👍' });
      assert.equal((await reactionNotes(author)).length, 1);
      const mute = await author.patch(`/api/channels/${grp.data.id}/members/u-giahuy`, { notification_mode: 'mute' });
      assert.ok(mute.status === 200, JSON.stringify(mute.data));
      await fan.post(`/api/messages/${msgId}/reactions`, { emoji: '❤️' });
      assert.equal((await reactionNotes(author)).length, 1);
    });

    await step('3. Only short emoji are accepted', async () => {
      assert.equal((await fan.post(`/api/messages/${msgId}/reactions`, { emoji: 'x'.repeat(200) })).status, 400);
      assert.equal((await fan.post(`/api/messages/${msgId}/reactions`, { emoji: '<img src=x>' })).status, 400);
      assert.equal((await fan.post(`/api/messages/${msgId}/reactions`, { emoji: '' })).status, 400);
    });

    console.log(`ALL ${passed} R82 REACTION TESTS PASSED!`);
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
