import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R111: scheduled messages. Only the sender may change one (it goes out under their name;
// an admin can still cancel it), an edit obeys the message length limit, and one account can
// only keep 100 waiting at a time.

const TEST_PORT = 4029;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r111-sched-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const MAX_PENDING = 100;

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
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const ch = await admin.post('/api/channels', { name: 'R111 Scheduled', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(ch.status, 201, JSON.stringify(ch.data));
    const chId = ch.data.id;
    const sendAt = () => new Date(Date.now() + 3600 * 1000).toISOString();
    const schedule = (client, content) => client.post(`/api/channels/${chId}/scheduled`, { content, send_at: sendAt() });

    let memberSched;
    await step('1. An admin cannot rewrite someone else\'s scheduled message, but can cancel it', async () => {
      const r = await schedule(member, 'tin của Đức Minh');
      assert.equal(r.status, 201, JSON.stringify(r.data));
      memberSched = r.data.id;
      const hijack = await admin.patch(`/api/scheduled/${memberSched}`, { content: 'admin viết thay' });
      assert.equal(hijack.status, 403, JSON.stringify(hijack.data));
      const own = await member.patch(`/api/scheduled/${memberSched}`, { content: 'Đức Minh sửa' });
      assert.equal(own.status, 200, JSON.stringify(own.data));
      assert.equal(own.data.content, 'Đức Minh sửa');
      const cancel = await admin.del(`/api/scheduled/${memberSched}`);
      assert.equal(cancel.status, 200, JSON.stringify(cancel.data));
    });

    await step('2. Editing a scheduled message obeys the message length limit', async () => {
      const r = await schedule(member, 'ngắn');
      assert.equal(r.status, 201);
      const long = await member.patch(`/api/scheduled/${r.data.id}`, { content: 'x'.repeat(10_001) });
      assert.equal(long.status, 413, JSON.stringify(long.data).slice(0, 200));
      assert.equal(long.data.code, 'MESSAGE_TOO_LONG');
      assert.equal((await member.del(`/api/scheduled/${r.data.id}`)).status, 200);
    });

    await step(`3. At most ${MAX_PENDING} scheduled messages wait per person; cancelling one frees a place`, async () => {
      const ids = [];
      for (let i = 0; i < MAX_PENDING; i++) {
        const r = await schedule(member, `hẹn ${i}`);
        assert.equal(r.status, 201, `schedule ${i}: ${JSON.stringify(r.data)}`);
        ids.push(r.data.id);
      }
      const over = await schedule(member, 'quá giới hạn');
      assert.equal(over.status, 400, JSON.stringify(over.data));
      assert.equal(over.data.code, 'SCHEDULED_LIMIT');
      const otherPerson = await schedule(admin, 'người khác vẫn hẹn được');
      assert.equal(otherPerson.status, 201, JSON.stringify(otherPerson.data));
      assert.equal((await member.del(`/api/scheduled/${ids[0]}`)).status, 200);
      assert.equal((await schedule(member, 'lại được')).status, 201);
    });
  } finally {
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R111 scheduled message guards: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
