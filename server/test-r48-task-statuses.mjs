import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R48: custom task statuses. Managers set org-wide statuses, list owners set list
// statuses; each maps to todo / in_progress / review / done, and a task's own status
// always follows the category of the custom status it uses.

const TEST_PORT = 3953;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r48-task-statuses-'));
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

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const ducminh = await login('ducminh@ekotech.io.vn');
    const linhchi = await login('linhchi@ekotech.io.vn');
    const thaovy = await login('thaovy@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');

    let clientReview;
    await step('Only managers and admins add org-wide statuses, with checks on name and category', async () => {
      const denied = await ducminh.post('/api/task-statuses', { name: 'Của tôi', category: 'todo' });
      assert.equal(denied.status, 403);
      assert.equal(denied.data.code, 'TASK_STATUS_FORBIDDEN');
      const created = await admin.post('/api/task-statuses', { name: 'Chờ khách duyệt', category: 'review', color: '#9333EA' });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      clientReview = created.data;
      assert.equal(clientReview.category, 'review');
      assert.equal(clientReview.list_id, null);
      assert.equal((await admin.post('/api/task-statuses', { name: 'chờ khách duyệt', category: 'review' })).status, 409);
      assert.equal((await admin.post('/api/task-statuses', { name: 'Lạ', category: 'blocked' })).status, 400);
      assert.equal((await admin.post('/api/task-statuses', { name: '  ', category: 'todo' })).status, 400);
      const list = await ducminh.get('/api/task-statuses');
      assert.ok(list.data.some((s) => s.id === clientReview.id), 'members can read org statuses');
    });

    let task;
    await step('Picking a custom status sets the task category; a new category drops the label', async () => {
      const t = await ducminh.post('/api/tasks', { title: 'R48 video brief', assignee_id: 'u-ducminh' });
      assert.equal(t.status, 201);
      task = t.data;
      const picked = await ducminh.patch(`/api/tasks/${task.id}`, { custom_status_id: clientReview.id });
      assert.equal(picked.status, 200, JSON.stringify(picked.data));
      assert.equal(picked.data.status, 'review');
      assert.equal(picked.data.custom_status?.name, 'Chờ khách duyệt');
      const details = await linhchi.get(`/api/tasks/${task.id}/details`);
      const row = details.data.task || details.data;
      assert.equal(row.custom_status_id, clientReview.id);
      const done = await ducminh.patch(`/api/tasks/${task.id}`, { status: 'done' });
      assert.equal(done.status, 200);
      assert.equal(done.data.custom_status_id, null);
      assert.ok(done.data.completed_at, 'done keeps completed_at');
      const created = await ducminh.post('/api/tasks', { title: 'R48 new with status', custom_status_id: clientReview.id });
      assert.equal(created.status, 201);
      assert.equal(created.data.status, 'review');
      assert.equal(created.data.custom_status_id, clientReview.id);
      const bad = await ducminh.patch(`/api/tasks/${task.id}`, { custom_status_id: 'tst-nope' });
      assert.equal(bad.status, 400);
      assert.equal(bad.data.code, 'TASK_STATUS_INVALID');
    });

    let list;
    let filming;
    await step('List owners add list statuses, usable only by tasks in that list', async () => {
      const l = await thaovy.post('/api/task-lists', { name: 'R48 Quay KOC', members: [{ user_id: 'u-linhchi', role: 'editor' }] });
      assert.equal(l.status, 201);
      list = l.data;
      const editorTry = await linhchi.post('/api/task-statuses', { list_id: list.id, name: 'Khác', category: 'todo' });
      assert.equal(editorTry.status, 403, 'only the list owner adds list statuses');
      const f = await thaovy.post('/api/task-statuses', { list_id: list.id, name: 'Đang quay', category: 'in_progress', color: '#DC2626' });
      assert.equal(f.status, 201, JSON.stringify(f.data));
      filming = f.data;
      assert.equal(filming.list_id, list.id);

      const notInList = await ducminh.patch(`/api/tasks/${task.id}`, { custom_status_id: filming.id });
      assert.equal(notInList.status, 400);
      const add = await thaovy.post(`/api/task-lists/${list.id}/tasks`, { task_id: task.id });
      assert.ok([200, 201].includes(add.status), JSON.stringify(add.data));
      const ok = await ducminh.patch(`/api/tasks/${task.id}`, { custom_status_id: filming.id });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(ok.data.status, 'in_progress');
      assert.equal(ok.data.completed_at, null);
      assert.equal(ok.data.custom_status?.name, 'Đang quay');

      const gStatuses = await guest.get('/api/task-statuses');
      assert.equal(gStatuses.status, 200);
      assert.ok(!gStatuses.data.some((s) => s.id === filming.id), 'guest does not see statuses of lists they are not on');
      assert.ok(gStatuses.data.some((s) => s.id === clientReview.id));
    });

    await step('Moving a status to another category moves its tasks; removing from list drops the label', async () => {
      const moved = await thaovy.patch(`/api/task-statuses/${filming.id}`, { category: 'review', name: 'Đã quay, chờ dựng' });
      assert.equal(moved.status, 200, JSON.stringify(moved.data));
      const after = await ducminh.get(`/api/tasks/${task.id}/details`);
      const row = after.data.task || after.data;
      assert.equal(row.status, 'review');
      assert.equal(row.custom_status?.name, 'Đã quay, chờ dựng');
      assert.equal((await linhchi.patch(`/api/task-statuses/${filming.id}`, { name: 'x' })).status, 403);

      const removed = await thaovy.del(`/api/task-lists/${list.id}/tasks/${task.id}`);
      assert.ok([200, 204].includes(removed.status), JSON.stringify(removed.data));
      const gone = await ducminh.get(`/api/tasks/${task.id}/details`);
      const row2 = gone.data.task || gone.data;
      assert.equal(row2.custom_status_id, null);
      assert.equal(row2.status, 'review', 'category stays');
    });

    await step('Deleting a status keeps each task in its category', async () => {
      const picked = await ducminh.patch(`/api/tasks/${task.id}`, { custom_status_id: clientReview.id });
      assert.equal(picked.status, 200);
      assert.equal((await ducminh.del(`/api/task-statuses/${clientReview.id}`)).status, 403);
      const del = await admin.del(`/api/task-statuses/${clientReview.id}`);
      assert.equal(del.status, 200);
      assert.ok(del.data.tasks_reset >= 1);
      const after = await ducminh.get(`/api/tasks/${task.id}/details`);
      const row = after.data.task || after.data;
      assert.equal(row.status, 'review');
      assert.equal(row.custom_status_id, null);
      const statuses = await admin.get('/api/task-statuses');
      assert.ok(!statuses.data.some((s) => s.id === clientReview.id));
    });

    console.log(`\nALL ${passed} R48 CUSTOM TASK STATUS TESTS PASSED!`);
  } catch (err) {
    if (serverErr.trim()) console.error('Server stderr:\n', serverErr.slice(-4000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
