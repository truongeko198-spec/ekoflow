import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R122: the start-up payload only carries the recent items the app shows.

const TEST_PORT = 4044;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r122-boot-'));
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

  try {
    const admin = await login('minhanh@ekotech.io.vn');
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(TMP_DB);
    const day = 24 * 3600 * 1000;
    const iso = (ms) => new Date(ms).toISOString();
    const insCheckin = raw.prepare(
      "INSERT INTO checkins (id, user_id, mode, mood, checked_in_at, checked_out_at, streak_days, org_id) VALUES (?, 'u-giahuy', 'onsite', '', ?, ?, 0, 'org-ekotech')",
    );
    raw.exec('BEGIN');
    for (let i = 0; i < 3000; i++) insCheckin.run(`ck-r122-old-${i}`, iso(Date.now() - (10 + i) * day), iso(Date.now() - (10 + i) * day + 3600_000));
    insCheckin.run('ck-r122-open', iso(Date.now() - 5 * day), null);
    insCheckin.run('ck-r122-recent', iso(Date.now() - day), iso(Date.now() - day + 3600_000));
    const insKudo = raw.prepare(
      "INSERT INTO kudos (id, from_user_id, to_user_id, message, created_at, org_id) VALUES (?, 'u-giahuy', 'u-ducminh', 'R122', ?, 'org-ekotech')",
    );
    for (let i = 0; i < 80; i++) insKudo.run(`kd-r122-${i}`, iso(Date.now() - i * 60_000));
    raw.exec('COMMIT');
    raw.close();

    await step('1. Old finished shifts stay out; open and recent ones are included', async () => {
      const r = await admin.get('/api/bootstrap');
      assert.equal(r.status, 200);
      const ids = r.data.checkins.map((c) => c.id);
      assert.ok(ids.includes('ck-r122-open'), 'a shift still open is shown');
      assert.ok(ids.includes('ck-r122-recent'), 'a shift from yesterday is shown');
      assert.ok(!ids.some((id) => id.startsWith('ck-r122-old-')), 'finished shifts from weeks ago are not sent');
    });

    await step('2. Long lists are capped to the latest items', async () => {
      const r = await admin.get('/api/bootstrap');
      assert.ok(r.data.kudos.length <= 50, `kudos ${r.data.kudos.length}`);
      assert.equal(r.data.kudos[0].id, 'kd-r122-0', 'newest first');
      assert.ok(r.data.files.length <= 300);
    });

    await step('3. The month timesheet still reads history from its own endpoint', async () => {
      const month = new Date(Date.now() - 12 * day).toISOString().slice(0, 7);
      const owner = await login('giahuy@ekotech.io.vn');
      const r = await owner.get(`/api/attendance/timesheet?month=${month}`);
      assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 200));
    });

    console.log(`R122 bootstrap limits: ${passed}/3 passed`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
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
