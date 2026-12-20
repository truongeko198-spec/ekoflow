import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R110: a recalled (or deleted-with-replies) message is unpinned, so it stops holding one of
// the chat's 50 pin slots that nobody can see or free any more.

const TEST_PORT = 4028;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r110-pin-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const PIN_LIMIT = 50;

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
    const ch = await admin.post('/api/channels', { name: 'R110 Pins', visibility: 'private', member_ids: ['u-giahuy'] });
    assert.equal(ch.status, 201, JSON.stringify(ch.data));
    const chId = ch.data.id;
    const send = async (content, extra = {}) => {
      const r = await admin.post(`/api/channels/${chId}/messages`, { content, ...extra });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.id;
    };
    const pin = (id) => admin.patch(`/api/messages/${id}`, { is_pinned: true });

    await step('1. Recalling a pinned message unpins it', async () => {
      const id = await send('ghim rồi thu hồi');
      assert.equal((await pin(id)).status, 200);
      const r = await admin.post(`/api/messages/${id}/recall`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(Boolean(r.data.is_pinned), false, 'recalled message must not stay pinned');
    });

    await step('2. Deleting a pinned message that has replies leaves an unpinned placeholder', async () => {
      const root = await send('gốc có trả lời');
      await send('trả lời', { thread_root_id: root });
      assert.equal((await pin(root)).status, 200);
      const del = await admin.del(`/api/messages/${root}`);
      assert.equal(del.status, 200, JSON.stringify(del.data));
      assert.equal(del.data.kept_for_thread, true, 'root with replies should be kept as a placeholder');
      const list = await admin.get(`/api/channels/${chId}/messages?limit=100`);
      const rows = Array.isArray(list.data) ? list.data : list.data.messages || [];
      const tomb = rows.find((m) => m.id === root);
      assert.ok(tomb, 'placeholder should still be listed');
      assert.equal(Boolean(tomb.is_pinned), false);
    });

    await step(`3. With ${PIN_LIMIT} pins, recalling one frees its slot; the next extra pin is refused`, async () => {
      const ids = [];
      for (let i = 0; i < PIN_LIMIT + 2; i++) ids.push(await send(`tin ${i}`));
      for (let i = 0; i < PIN_LIMIT; i++) assert.equal((await pin(ids[i])).status, 200, `pin ${i}`);
      const full = await pin(ids[PIN_LIMIT]);
      assert.equal(full.status, 400);
      assert.equal(full.data.code, 'PIN_LIMIT');
      assert.equal((await admin.post(`/api/messages/${ids[0]}/recall`)).status, 200);
      const freed = await pin(ids[PIN_LIMIT]);
      assert.equal(freed.status, 200, `slot of the recalled message should be free: ${JSON.stringify(freed.data)}`);
      const over = await pin(ids[PIN_LIMIT + 1]);
      assert.equal(over.status, 400);
      assert.equal(over.data.code, 'PIN_LIMIT');
    });
  } finally {
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R110 recall unpins: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
