import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R114: a self check-in can only pick a way of working (onsite, wfh, remote). Sending
// mode 'leave' used to write a paid leave day into the timesheet with no approval.

const TEST_PORT = 4035;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r114-checkin-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
const TOTAL = 3;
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
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

function startServer() {
  const env = { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
  const proc = spawn(process.execPath, ['server/index.mjs'], { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => (proc.errText += d.toString()));
  return proc;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const proc = startServer();
  try {
    await waitForHealth();
    const member = await login('ducminh@ekotech.io.vn');
    const month = new Date().toISOString().slice(0, 7);
    const myLeaveDays = async () => {
      const r = await member.get(`/api/attendance/timesheet?month=${month}`);
      assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 200));
      const row = (r.data.rows || []).find((x) => (x.user?.id || x.user_id) === 'u-ducminh');
      assert.ok(row, 'member should have a timesheet row');
      return row.summary.leaveDays;
    };

    let before;
    await step('1. Checking in with mode "leave" or "leave_half" is refused', async () => {
      before = await myLeaveDays();
      for (const mode of ['leave', 'leave_half', 'anything']) {
        const r = await member.post('/api/checkins/toggle', { mode });
        assert.equal(r.status, 400, `${mode}: ${JSON.stringify(r.data).slice(0, 200)}`);
        assert.equal(r.data.code, 'CHECKIN_MODE_INVALID');
      }
    });

    await step('2. No leave day appears in the timesheet', async () => {
      assert.equal(await myLeaveDays(), before);
    });

    await step('3. Normal ways of working still check in and out', async () => {
      const inRes = await member.post('/api/checkins/toggle', { mode: 'wfh' });
      assert.ok([200, 201].includes(inRes.status), JSON.stringify(inRes.data).slice(0, 200));
      assert.equal(inRes.data.action, 'checked_in');
      const outRes = await member.post('/api/checkins/toggle', { mode: 'wfh' });
      assert.ok([200, 201].includes(outRes.status), JSON.stringify(outRes.data).slice(0, 200));
      assert.equal(outRes.data.action, 'checked_out');
    });
  } finally {
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R114 check-in mode: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
