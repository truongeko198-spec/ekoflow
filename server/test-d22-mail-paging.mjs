import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// D22: keyset pagination and SQL counts for the mail list.

const TEST_PORT = 4577;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-d22-mailpage-'));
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
  for (let i = 0; i < 120; i++) {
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
  return { get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b) };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

function seed() {
  const db = new DatabaseSync(TMP_DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const ins = db.prepare(
    `INSERT INTO emails (id, org_id, account_id, thread_id, folder, from_email, from_name, subject, labels_json, is_read, is_pinned, owner_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'x@d22.test', 'X', ?, ?, ?, ?, ?, ?)`,
  );
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const at = (i) => new Date(base + i * 60000).toISOString();
  for (let i = 0; i < 130; i++) {
    const labels = i % 10 === 0 ? '["D22 Alpha"]' : '[]';
    // Every 7 rows share a timestamp to exercise the id tie-breaker.
    ins.run(`d22-in-${String(i).padStart(3, '0')}`, 'org-ekotech', null, `t-${i}`, 'inbox', `In ${i}`, labels, i % 3 === 0 ? 0 : 1, 0, 'u-giahuy', at(Math.floor(i / 7)));
  }
  ins.run('d22-pin', 'org-ekotech', null, 't-pin', 'inbox', 'Pinned', '[]', 1, 1, 'u-giahuy', at(0));
  for (let i = 0; i < 12; i++) {
    ins.run(`d22-sent-${i}`, 'org-ekotech', null, `ts-${i}`, 'sent', `Sent ${i}`, '["d22 alpha"]', 1, 0, 'u-giahuy', at(i));
  }
  ins.run('d22-acc', 'org-ekotech', 'acc-d22', 't-acc', 'inbox', 'Acc', '[]', 0, 0, 'u-giahuy', at(300));
  ins.run('d22-trash-lbl', 'org-ekotech', null, 't-tr', 'trash', 'Trash', '["D22 Alpha"]', 0, 0, 'u-giahuy', at(301));
  ins.run('d22-other-org', 'org-other', null, 't-oo', 'inbox', 'Other org', '["D22 Alpha"]', 0, 0, 'u-giahuy', at(400));
  ins.run('d22-other-user', 'org-ekotech', null, 't-ou', 'inbox', 'Other user', '["D22 Alpha"]', 0, 0, 'u-ducminh', at(401));
  db.close();
}

async function collect(client, query, limit) {
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const url = `/api/mail?${query}&limit=${limit}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`;
    const r = await client.get(url);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.emails.length <= limit);
    if (cursor) assert.equal(r.data.counts, undefined);
    seen.push(...r.data.emails.map((e) => e.id));
    cursor = r.data.next_cursor;
    pages += 1;
    assert.ok(pages < 100);
  } while (cursor);
  return seen;
}

async function run() {
  fs.mkdirSync(path.dirname(TMP_DB), { recursive: true });
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 1),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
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
    seed();
    const huy = await login('giahuy@ekotech.io.vn');
    const legacy = await huy.get('/api/mail?folder=inbox');
    assert.equal(legacy.status, 200);
    const legacyInbox = legacy.data.emails.map((e) => e.id);

    await step('1. Default page size is 50 and the limit is capped at 200', async () => {
      const def = await huy.get('/api/mail?folder=inbox&limit=');
      assert.equal(def.status, 200);
      assert.equal(def.data.emails.length, 50);
      assert.ok(def.data.next_cursor);
      const big = await huy.get('/api/mail?folder=inbox&limit=5000');
      assert.equal(big.data.emails.length, Math.min(200, legacyInbox.length));
      const bad = await huy.get('/api/mail?folder=inbox&limit=10&before=not-a-cursor');
      assert.equal(bad.status, 400);
    });

    await step('2. Cursor pages cover the folder in order with no duplicates or gaps', async () => {
      const ids = await collect(huy, 'folder=inbox', 17);
      assert.equal(new Set(ids).size, ids.length);
      assert.deepEqual([...ids].sort(), [...legacyInbox].sort());
      assert.equal(ids[0], 'd22-pin');
      const seeded = ids.filter((id) => id.startsWith('d22-in-'));
      assert.deepEqual(seeded, [...seeded].sort().reverse());
    });

    await step('3. Folder, label and account filters match the legacy path', async () => {
      for (const q of ['folder=sent', `folder=${encodeURIComponent('label:d22 ALPHA')}`, 'folder=inbox&account_id=acc-d22', 'folder=inbox&account_id=internal', 'folder=inbox&filter=unread', 'folder=trash']) {
        const old = await huy.get(`/api/mail?${q}`);
        const ids = await collect(huy, q, 9);
        assert.equal(new Set(ids).size, ids.length, q);
        assert.deepEqual([...ids].sort(), old.data.emails.map((e) => e.id).sort(), q);
      }
      const lbl = await collect(huy, `folder=${encodeURIComponent('label:D22 Alpha')}`, 50);
      assert.equal(lbl.length, 13 + 12);
      assert.ok(!lbl.includes('d22-trash-lbl'));
    });

    await step('4. Counts come back on the first page and equal the legacy counts', async () => {
      const first = await huy.get('/api/mail?folder=inbox&limit=5');
      const c = first.data.counts;
      assert.deepEqual(c, legacy.data.counts);
      assert.equal(c.labels['D22 Alpha'], 13);
      assert.equal(c.labels['d22 alpha'], 12);
      assert.ok(c.unread >= 45);
      assert.equal(c.by_account['acc-d22'], 1);
      const scoped = await huy.get('/api/mail?folder=inbox&account_id=acc-d22&limit=5');
      assert.equal(scoped.data.counts.inbox, 1);
      assert.equal(scoped.data.counts.unread, 1);
    });

    await step('5. Another org or another user never appears', async () => {
      const all = await collect(huy, 'folder=', 200);
      assert.ok(!all.includes('d22-other-org'));
      assert.ok(!all.includes('d22-other-user'));
      const minh = await login('ducminh@ekotech.io.vn');
      const mine = await collect(minh, 'folder=inbox', 50);
      assert.ok(mine.includes('d22-other-user'));
      assert.ok(!mine.some((id) => id.startsWith('d22-in-')));
    });

    await step('6. Search with operators keeps the legacy response', async () => {
      const r = await huy.get(`/api/mail?folder=inbox&limit=5&q=${encodeURIComponent('subject:Pinned')}`);
      assert.equal(r.status, 200);
      assert.ok(r.data.counts);
      assert.equal(r.data.next_cursor, undefined);
    });

    console.log(`\nD22 mail paging: ${passed}/6 passed`);
  } catch (err) {
    console.error(err);
    if (serverErr) console.error(serverErr.slice(-2000));
    process.exitCode = 1;
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run();
