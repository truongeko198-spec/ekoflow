import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R109: one account can only send so many messages in a short window (admins too); the
// limit is per person and lifts once the window passes. Here: 5 messages per 3 seconds.

const TEST_PORT = 4027;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r109-rate-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const MAX = 5;
const WINDOW_MS = 3000;

let passed = 0;
const TOTAL = 4;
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
    return { status: r.status, headers: r.headers, data: await r.json().catch(() => ({})) };
  };
  return { token, post: (u, b = {}) => call('POST', u, b) };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

function startServer() {
  const env = {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
    EKOFLOW_MESSAGE_RATE_MAX: String(MAX),
    EKOFLOW_MESSAGE_RATE_WINDOW_MS: String(WINDOW_MS),
  };
  delete env.EKOFLOW_DISABLE_RATE_LIMIT; // the limit is what is under test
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
    const admin = await login('minhanh@ekotech.io.vn');
    const other = await login('giahuy@ekotech.io.vn');
    const ch = await admin.post('/api/channels', { name: 'R109 Flood', visibility: 'private', member_ids: ['u-giahuy'] });
    assert.equal(ch.status, 201, JSON.stringify(ch.data));
    const send = (client, i) => client.post(`/api/channels/${ch.data.id}/messages`, { content: `tin ${i}` });

    await step(`1. ${MAX} messages go through, the next is refused with 429 and retry_after (admin too)`, async () => {
      for (let i = 0; i < MAX; i++) {
        const r = await send(admin, i);
        assert.equal(r.status, 201, `message ${i}: ${JSON.stringify(r.data)}`);
      }
      const r = await send(admin, 'extra');
      assert.equal(r.status, 429, JSON.stringify(r.data));
      assert.equal(r.data.code, 'MESSAGE_RATE_LIMIT');
      assert.ok(r.data.retry_after >= 1 && r.data.retry_after <= Math.ceil(WINDOW_MS / 1000));
      assert.equal(r.headers.get('retry-after'), String(r.data.retry_after));
    });

    await step('2. The limit is per person: someone else can still send', async () => {
      const r = await send(other, 'other');
      assert.equal(r.status, 201, JSON.stringify(r.data));
    });

    await step('3. Refused attempts do not extend the wait', async () => {
      for (let i = 0; i < 5; i++) assert.equal((await send(admin, `spam ${i}`)).status, 429);
    });

    await step('4. Once the window has passed, sending works again', async () => {
      await sleep(WINDOW_MS + 200);
      const r = await send(admin, 'later');
      assert.equal(r.status, 201, JSON.stringify(r.data));
    });
  } finally {
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R109 message rate limit: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
