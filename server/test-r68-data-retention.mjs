import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// R68: the server removes expired sign-ins, old read notifications and old delivery logs by itself.

const TEST_PORT = 3984;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r68-retention-'));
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

const daysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString();
const daysAhead = (n) => new Date(Date.now() + n * 86400_000).toISOString();

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_RETENTION_FIRST_DELAY_MS: '9000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  const db = new DatabaseSync(TMP_DB);
  const count = (sql, ...args) => Number(db.prepare(sql).get(...args).c);
  const addNotif = (id, isRead, created) =>
    db.prepare('INSERT INTO notifications (id,user_id,type,title,is_read,created_at) VALUES (?,?,?,?,?,?)').run(id, 'u-thaovy', 'system', id, isRead, created);
  try {
    const user = await login('thaovy@ekotech.io.vn');

    await step('1. The server clears expired sign-ins on its own schedule, and live sign-ins keep working', async () => {
      db.prepare('INSERT INTO sessions (token,user_id,expires_at,created_at) VALUES (?,?,?,?)').run('r68-expired', 'u-thaovy', daysAgo(3), daysAgo(40));
      db.prepare('INSERT INTO sessions (token,user_id,expires_at,created_at) VALUES (?,?,?,?)').run('r68-live', 'u-thaovy', daysAhead(10), daysAgo(1));
      addNotif('r68-old-read-auto', 1, daysAgo(120));
      let gone = false;
      for (let i = 0; i < 60 && !gone; i++) {
        gone = count("SELECT COUNT(*) AS c FROM sessions WHERE token = 'r68-expired'") === 0;
        if (!gone) await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(gone, 'expired session removed by the scheduled run');
      assert.equal(count("SELECT COUNT(*) AS c FROM sessions WHERE token = 'r68-live'"), 1);
      assert.equal(count("SELECT COUNT(*) AS c FROM notifications WHERE id = 'r68-old-read-auto'"), 0);
      const me = await user.get('/api/auth/me');
      assert.equal(me.status, 200, 'the signed-in user is still signed in');
    });

    await step('2. Each kind of data is kept for its own period; unread and recent items stay', async () => {
      const { runDataRetention } = await import(new URL('./utils/dataRetention.mjs', `file://${path.join('d:\\ekoflow', 'server')}/`).href);
      addNotif('r68-read-100d', 1, daysAgo(100));
      addNotif('r68-read-10d', 1, daysAgo(10));
      addNotif('r68-unread-100d', 0, daysAgo(100));
      addNotif('r68-unread-400d', 0, daysAgo(400));
      const insDel = db.prepare('INSERT INTO webhook_deliveries (id,webhook_id,event_type,delivered_at) VALUES (?,?,?,?)');
      insDel.run('r68-del-40d', 'wh-x', 'test', daysAgo(40));
      insDel.run('r68-del-5d', 'wh-x', 'test', daysAgo(5));
      const insOtp = db.prepare('INSERT INTO email_otps (id,email,code_hash,expires_at,created_at) VALUES (?,?,?,?,?)');
      insOtp.run('r68-otp-old', 'a@b.vn', 'x', daysAgo(2), daysAgo(2));
      insOtp.run('r68-otp-new', 'a@b.vn', 'x', daysAhead(0.01), daysAgo(0));
      const before = count('SELECT COUNT(*) AS c FROM messages');
      const result = runDataRetention(db);
      assert.ok(result.total >= 4, JSON.stringify(result));
      const has = (table, id) => count(`SELECT COUNT(*) AS c FROM ${table} WHERE id = ?`, id) === 1;
      assert.equal(has('notifications', 'r68-read-100d'), false);
      assert.equal(has('notifications', 'r68-read-10d'), true);
      assert.equal(has('notifications', 'r68-unread-100d'), true, 'unread items stay longer');
      assert.equal(has('notifications', 'r68-unread-400d'), false);
      assert.equal(has('webhook_deliveries', 'r68-del-40d'), false);
      assert.equal(has('webhook_deliveries', 'r68-del-5d'), true);
      assert.equal(has('email_otps', 'r68-otp-old'), false);
      assert.equal(has('email_otps', 'r68-otp-new'), true);
      assert.equal(count('SELECT COUNT(*) AS c FROM messages'), before, 'messages are never touched');
      // A second run has nothing left to do.
      assert.equal(runDataRetention(db).total, 0);
    });

    console.log(`ALL ${passed} R68 DATA RETENTION TESTS PASSED!`);
  } finally {
    db.close();
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
    if (process.exitCode) console.error(serverErr.slice(-2000));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
