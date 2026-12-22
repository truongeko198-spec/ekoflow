import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { DatabaseSync } from 'node:sqlite';

// R59: saved messages can't be used to read channels you can't open; anonymous polls never reveal voters.

const TEST_PORT = 3964;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r59-'));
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

function serverEnv() {
  return { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
}
function startServer() {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: 'd:\\ekoflow', env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function wsCollect(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    ws.on('message', (raw) => {
      try { events.push(JSON.parse(raw.toString())); } catch {}
    });
    ws.on('open', () => resolve({ ws, events }));
    ws.on('error', reject);
  });
}

async function run() {
  let proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  const sockets = [];
  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const friend = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');
    let groupId;
    let secretId;

    await step('1. Saving a message from a channel you cannot open is refused', async () => {
      const g = await owner.post('/api/channels', { name: 'R59 Secret', visibility: 'private', member_ids: ['u-linhchi'] });
      assert.equal(g.status, 201, JSON.stringify(g.data));
      groupId = g.data.id;
      const m = await owner.post(`/api/channels/${groupId}/messages`, { content: 'R59 top secret plan' });
      assert.ok(m.status === 200 || m.status === 201, JSON.stringify(m.data));
      secretId = m.data.id || m.data.message?.id;
      assert.ok(secretId);
      const t = await outsider.post(`/api/saved-messages/${secretId}/toggle`);
      assert.equal(t.status, 404);
      const list = await outsider.get('/api/saved-messages');
      assert.equal(list.status, 200);
      assert.equal(JSON.stringify(list.data).includes('R59 top secret'), false);
    });

    await step('2. A saved message disappears from the list once you lose access to its channel', async () => {
      const t = await friend.post(`/api/saved-messages/${secretId}/toggle`);
      assert.equal(t.status, 200);
      assert.equal(t.data.saved, true);
      let list = await friend.get('/api/saved-messages');
      assert.ok(list.data.some((r) => r.id === secretId));
      const kick = await owner.del(`/api/channels/${groupId}/members/u-linhchi`);
      assert.ok(kick.status === 200 || kick.status === 204, JSON.stringify(kick.data));
      list = await friend.get('/api/saved-messages');
      assert.equal(JSON.stringify(list.data).includes('R59 top secret'), false);
      // Un-saving still works after losing access.
      const un = await friend.post(`/api/saved-messages/${secretId}/toggle`);
      assert.equal(un.status, 200);
      assert.equal(un.data.saved, false);
    });

    let pollId;
    let pollMsgId;
    let watcher;
    await step('3. Anonymous poll: votes, broadcasts and message history carry counts, never voter ids', async () => {
      watcher = await wsCollect(outsider.token);
      sockets.push(watcher.ws);
      const p = await owner.post('/api/polls', { question: 'R59 anon?', options: ['Yes', 'No'], anonymous: true, channel_id: 'ch-general' });
      assert.equal(p.status, 201, JSON.stringify(p.data));
      pollId = p.data.poll.id;
      pollMsgId = p.data.message.id;
      const v1 = await friend.post(`/api/polls/${pollId}/vote`, { option_id: 'opt-1' });
      assert.equal(v1.status, 200, JSON.stringify(v1.data));
      const v2 = await outsider.post(`/api/polls/${pollId}/vote`, { option_id: 'opt-2' });
      assert.equal(v2.status, 200);
      await sleep(400);
      const leaks = (obj) => /u-linhchi|u-ducminh/.test(JSON.stringify(obj));
      // vote response: counts plus the caller's own mark only
      assert.equal(leaks(v1.data), false, JSON.stringify(v1.data));
      assert.deepEqual(v1.data.options.map((o) => o.count), [1, 0]);
      assert.equal(v1.data.options[0].voted, true);
      assert.equal(v1.data.message.card_payload.options[0].voted, true);
      assert.equal(v2.data.options[1].voted, true);
      assert.equal(v2.data.options[0].voted, false);
      const pollEvents = watcher.events.filter((e) => JSON.stringify(e).includes(pollId));
      assert.ok(pollEvents.length >= 2, 'poll broadcasts seen');
      assert.equal(pollEvents.some(leaks), false, 'broadcasts leak voter ids');
      const hist = await owner.get('/api/channels/ch-general/messages?limit=60');
      const card = hist.data.find((m) => m.id === pollMsgId);
      assert.ok(card);
      assert.equal(leaks(card), false, JSON.stringify(card));
      assert.deepEqual(card.card_payload.options.map((o) => o.count), [1, 1]);
      assert.deepEqual(card.card_payload.options.map((o) => o.voted), [false, false]);
      // un-vote toggles off
      const v3 = await friend.post(`/api/polls/${pollId}/vote`, { option_id: 'opt-1' });
      assert.deepEqual(v3.data.options.map((o) => o.count), [0, 1]);
      assert.equal(v3.data.options[0].voted, false);
    });

    await step('4. Named poll still shows who voted', async () => {
      const p = await owner.post('/api/polls', { question: 'R59 named?', options: ['A', 'B'], channel_id: 'ch-general' });
      assert.equal(p.status, 201);
      const v = await friend.post(`/api/polls/${p.data.poll.id}/vote`, { option_id: 'opt-1' });
      assert.deepEqual(v.data.options[0].votes, ['u-linhchi']);
    });

    proc.kill();
    await sleep(800);

    await step('5. Older anonymous poll cards that stored voter ids are cleaned on startup', async () => {
      const db = new DatabaseSync(TMP_DB);
      const payload = { pollId, question: 'R59 anon?', anonymous: true, options: [{ id: 'opt-1', text: 'Yes', votes: ['u-linhchi'] }, { id: 'opt-2', text: 'No', votes: ['u-ducminh'] }] };
      db.prepare('UPDATE messages SET card_payload_json = ? WHERE id = ?').run(JSON.stringify(payload), pollMsgId);
      db.close();
      proc = startServer();
      proc.stderr.on('data', (d) => { serverErr += d.toString(); });
      await waitForHealth();
      const db2 = new DatabaseSync(TMP_DB);
      const row = db2.prepare('SELECT card_payload_json FROM messages WHERE id = ?').get(pollMsgId);
      db2.close();
      assert.equal(/u-linhchi|u-ducminh/.test(row.card_payload_json), false, row.card_payload_json);
      assert.deepEqual(JSON.parse(row.card_payload_json).options.map((o) => o.count), [1, 1]);
    });

    console.log(`ALL ${passed} R59 SAVED/POLL PRIVACY TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    for (const s of sockets) try { s.close(); } catch {}
    proc.kill();
    await sleep(400);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
