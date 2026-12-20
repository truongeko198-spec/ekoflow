import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R113: a list editor who is not on a private task in that list cannot move it (which handed
// back the whole task) or take it out of the list. The task's own people still can.

const TEST_PORT = 4033;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r113-tlist-'));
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
    const editor = await login('ducminh@ekotech.io.vn');
    const list = await admin.post('/api/task-lists', { name: 'R113 Danh sách chung', members: [{ user_id: 'u-ducminh', role: 'editor' }] });
    assert.equal(list.status, 201, JSON.stringify(list.data));
    const listId = list.data.id;
    const secret = await admin.post('/api/tasks', { title: 'R113 Việc riêng: đàm phán lương', description: 'Mức đề xuất 50 triệu', visibility: 'private' });
    assert.ok([200, 201].includes(secret.status), JSON.stringify(secret.data));
    const taskId = secret.data.id;
    const added = await admin.post(`/api/task-lists/${listId}/tasks`, { task_id: taskId });
    assert.ok([200, 201].includes(added.status), JSON.stringify(added.data));
    const visible = await admin.post('/api/tasks', { title: 'R113 Việc chung', visibility: 'org' });
    assert.ok([200, 201].includes(visible.status), JSON.stringify(visible.data));
    assert.ok([200, 201].includes((await admin.post(`/api/task-lists/${listId}/tasks`, { task_id: visible.data.id })).status));

    await step('1. A list editor not on the private task cannot move it, and gets nothing of it back', async () => {
      const r = await editor.patch(`/api/task-lists/${listId}/tasks/${taskId}`, { position: 5 });
      assert.equal(r.status, 404, JSON.stringify(r.data).slice(0, 200));
      assert.ok(!JSON.stringify(r.data).includes('đàm phán'), 'private task must not be returned');
    });

    await step('2. Nor take it out of the list', async () => {
      const r = await editor.del(`/api/task-lists/${listId}/tasks/${taskId}`);
      assert.equal(r.status, 404, JSON.stringify(r.data).slice(0, 200));
      const lists = await admin.get('/api/task-lists');
      const mine = lists.data.find((l) => l.id === listId);
      assert.ok(JSON.stringify(mine).includes(taskId), 'task must still be in the list');
    });

    await step('3. The editor still moves tasks they can see; the task owner still moves and removes the private one', async () => {
      assert.equal((await editor.patch(`/api/task-lists/${listId}/tasks/${visible.data.id}`, { position: 7 })).status, 200);
      assert.equal((await admin.patch(`/api/task-lists/${listId}/tasks/${taskId}`, { position: 9 })).status, 200);
      assert.equal((await admin.del(`/api/task-lists/${listId}/tasks/${taskId}`)).status, 200);
    });
  } finally {
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R113 task list private tasks: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
