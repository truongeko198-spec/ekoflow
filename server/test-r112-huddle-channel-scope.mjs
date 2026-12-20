import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R112: a call started from a calendar event may only be tied to a channel the caller can
// read. Before, the channel was never checked on that path, so anyone could make a call on
// their own event "in" a private group and end it to post text there under their name.

const TEST_PORT = 4030;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r112-huddle-'));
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
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const secret = await admin.post('/api/channels', { name: 'R112 Ban giám đốc', visibility: 'private', member_ids: ['u-giahuy'] });
    assert.equal(secret.status, 201, JSON.stringify(secret.data));
    const mine = await admin.post('/api/channels', { name: 'R112 Nhóm có Đức Minh', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(mine.status, 201, JSON.stringify(mine.data));
    const ev = await member.post('/api/calendar', { title: 'Họp riêng của Đức Minh', event_date: '2027-01-15', start_time: '09:00', end_time: '10:00' });
    assert.equal(ev.status, 201, JSON.stringify(ev.data));
    const messagesIn = async (chId) => {
      const r = await admin.get(`/api/channels/${chId}/messages?limit=100`);
      return Array.isArray(r.data) ? r.data : r.data.messages || [];
    };

    await step('1. A calendar call cannot be tied to a private group the caller is not in', async () => {
      const before = (await messagesIn(secret.data.id)).length;
      const r = await member.post('/api/huddles/start', { calendar_event_id: ev.data.id, channel_id: secret.data.id, title: 'Lách kênh' });
      if (r.status === 201) {
        await member.post(`/api/huddles/${r.data.id}/end`, { post_summary: true, duration_text: 'nội dung chèn vào' });
      }
      assert.equal(r.status, 403, JSON.stringify(r.data).slice(0, 200));
      assert.equal((await messagesIn(secret.data.id)).length, before, 'nothing may be posted into the private group');
    });

    await step('2. A calendar call with no channel chosen still starts', async () => {
      const r = await member.post('/api/huddles/start', { calendar_event_id: ev.data.id, title: 'Họp theo lịch' });
      assert.equal(r.status, 201, JSON.stringify(r.data).slice(0, 200));
      assert.equal((await member.post(`/api/huddles/${r.data.id}/end`, {})).status, 200);
    });

    await step('3. A calendar call in a group the caller is in posts its summary there', async () => {
      const r = await member.post('/api/huddles/start', { calendar_event_id: ev.data.id, channel_id: mine.data.id, title: 'Họp nhóm' });
      assert.equal(r.status, 201, JSON.stringify(r.data).slice(0, 200));
      assert.equal(r.data.channel_id, mine.data.id);
      const end = await member.post(`/api/huddles/${r.data.id}/end`, { post_summary: true, duration_text: '00:05' });
      assert.equal(end.status, 200, JSON.stringify(end.data).slice(0, 200));
      const rows = await messagesIn(mine.data.id);
      assert.ok(rows.some((m) => String(m.content || '').includes('Họp nhóm')), 'summary should be posted in the group');
    });
  } finally {
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R112 huddle channel scope: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
