import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

// R57: hot chat paths stay correct and fast on a large channel (indexes, capped unread counting, capped unpaged history).

const TEST_PORT = 3962;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r57-perf-'));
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

import { DatabaseSync } from 'node:sqlite';

function serverEnv() {
  return { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
}
function startServer() {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: 'd:\\ekoflow', env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}

async function run() {
  // First boot creates and seeds the database, then we bulk-load a big channel directly.
  let proc = startServer();
  await waitForHealth();
  proc.kill();
  await new Promise((r) => setTimeout(r, 800));

  const N = 3000;
  const db = new DatabaseSync(TMP_DB);
  const t0 = Date.now() - 86400000 * 10;
  db.exec('BEGIN');
  db.prepare(
    "INSERT INTO channels (id,name,slug,type,folder,visibility,description,icon,created_at,org_id) VALUES ('ch-r57','R57 Big','r57-big','channel','projects','public','','hash',?, 'org-ekotech')",
  ).run(new Date(t0).toISOString());
  for (const u of ['u-minhanh', 'u-giahuy', 'u-ducminh']) {
    db.prepare("INSERT INTO channel_members (channel_id,user_id,member_role,joined_at) VALUES ('ch-r57',?, 'member', ?)").run(u, new Date(t0).toISOString());
  }
  const ins = db.prepare('INSERT INTO messages (id,channel_id,sender_id,content,created_at,thread_root_id,mentions_json) VALUES (?,?,?,?,?,?,?)');
  let mentionTotal = 0;
  let rootCount = 0;
  for (let i = 0; i < N; i++) {
    const ts = new Date(t0 + i * 60000).toISOString();
    const isReply = i % 10 === 9;
    const mention = !isReply && i % 100 === 0;
    if (mention) mentionTotal += 1;
    if (!isReply) rootCount += 1;
    ins.run(`m-r57-${i}`, 'ch-r57', 'u-giahuy', `${mention ? '@Minh Anh ' : ''}r57 line ${i}`, ts, isReply ? 'm-r57-0' : null, '[]');
  }
  db.exec('COMMIT');
  db.close();

  proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  try {
    const admin = await login('minhanh@ekotech.io.vn');

    await step('1. Indexes for thread replies and unread counts exist', async () => {
      const probe = new DatabaseSync(TMP_DB, { readOnly: true });
      const names = probe.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='messages'").all().map((r) => r.name);
      probe.close();
      for (const n of ['idx_messages_thread_root', 'idx_messages_channel_thread', 'idx_messages_channel_rowid']) {
        assert.ok(names.includes(n), `missing ${n}: ${names.join(',')}`);
      }
    });

    await step('2. Channel list: exact unread and mention counts below the cap', async () => {
      const r = await admin.get('/api/channels');
      assert.equal(r.status, 200);
      const ch = r.data.find((c) => c.id === 'ch-r57');
      assert.ok(ch, 'big channel listed');
      assert.equal(ch.unread_count, 1000, 'unread is capped at 1000 (badge shows 999+)');
      assert.ok(ch.mention_count >= 1 && ch.mention_count <= mentionTotal, `mention_count ${ch.mention_count}`);
      assert.equal(ch.thread_unread_count, N / 10);
      // Read up to the newest message, then send 3 new ones with one mention: exact counts.
      assert.equal((await admin.post('/api/channels/ch-r57/read', {})).status, 200);
      const other = await login('giahuy@ekotech.io.vn');
      await other.post('/api/channels/ch-r57/messages', { content: 'after read 1' });
      await other.post('/api/channels/ch-r57/messages', { content: '@Minh Anh after read 2' });
      await other.post('/api/channels/ch-r57/messages', { content: 'after read 3' });
      const again = (await admin.get('/api/channels')).data.find((c) => c.id === 'ch-r57');
      assert.equal(again.unread_count, 3);
      assert.equal(again.mention_count, 1);
    });

    await step('3. Paged history is fast and correct; thread reply counts are right', async () => {
      const t = performance.now();
      const r = await admin.get('/api/channels/ch-r57/messages?limit=60');
      const ms = performance.now() - t;
      assert.equal(r.status, 200);
      assert.equal(r.data.length, 60);
      assert.ok(ms < 1500, `page took ${ms.toFixed(0)} ms`);
      const res = await fetch(`${BASE}/api/channels/ch-r57/messages?limit=60`, { headers: { Authorization: `Bearer ${admin.token}` } });
      assert.equal(res.headers.get('x-has-more'), 'true');
      const thread = await admin.get('/api/messages/m-r57-0/thread');
      assert.equal(thread.status, 200);
      assert.equal(thread.data.replies.length, N / 10);
      assert.equal(thread.data.root.thread_reply_count, N / 10);
    });

    await step('4. Unpaged history is capped at the newest 1000 and says there is more', async () => {
      const res = await fetch(`${BASE}/api/channels/ch-r57/messages`, { headers: { Authorization: `Bearer ${admin.token}` } });
      const list = await res.json();
      assert.equal(res.status, 200);
      assert.equal(list.length, 1000);
      assert.equal(res.headers.get('x-has-more'), 'true');
      assert.equal(Number(res.headers.get('x-total-count')), rootCount + 3);
      // oldest first, ending with the newest message
      assert.ok(list[0].created_at < list[list.length - 1].created_at);
      assert.equal(list[list.length - 1].content, 'after read 3');
      const cursor = res.headers.get('x-next-cursor');
      const older = await admin.get(`/api/channels/ch-r57/messages?limit=60&before=${encodeURIComponent(cursor)}`);
      assert.equal(older.status, 200);
      assert.ok(older.data.every((m) => m.created_at < cursor));
    });

    console.log(`ALL ${passed} R57 CHAT HOT PATH TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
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
