import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R47: private tasks, private task lists and guest scoping.
// - A private task is seen only by the people on it (creator, assignees, followers).
// - A task list marked restrict_tasks hides its tasks from people who are not on the list;
//   viewers on the list can read but not edit.
// - Guests see only tasks they are on or that sit in a list they belong to, and only
//   calendar events they created or were invited to.

const TEST_PORT = 3952;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r47-task-privacy-'));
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

    let privateTask;
    let orgTask;
    await step('A private task is hidden from coworkers and admins everywhere', async () => {
      const created = await ducminh.post('/api/tasks', {
        title: 'R47 ZEBRAPRIVATE plan',
        visibility: 'private',
        assignee_id: 'u-ducminh',
        due_date: '2027-01-15',
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      privateTask = created.data;
      assert.equal(privateTask.visibility, 'private');

      const mine = await ducminh.get('/api/tasks');
      assert.ok(ids(mine.data).includes(privateTask.id), 'creator sees own private task');

      for (const [who, client] of [['linhchi', linhchi], ['admin', admin]]) {
        const list = await client.get('/api/tasks');
        assert.equal(list.status, 200);
        assert.ok(!ids(list.data).includes(privateTask.id), `${who} must not see the private task in the list`);
        const details = await client.get(`/api/tasks/${privateTask.id}/details`);
        assert.equal(details.status, 404, `${who} details should be 404, got ${details.status}`);
        const search = await client.get('/api/search?q=ZEBRAPRIVATE');
        assert.equal(search.status, 200);
        assert.ok(!(search.data.results || []).some((r) => r.id === privateTask.id), `${who} search leak`);
        const boot = await client.get('/api/bootstrap');
        assert.equal(boot.status, 200);
        assert.ok(!ids(boot.data.tasks).includes(privateTask.id), `${who} bootstrap leak`);
        const patch = await client.patch(`/api/tasks/${privateTask.id}`, { title: 'hijack' });
        assert.ok([403, 404].includes(patch.status), `${who} edit should be refused, got ${patch.status}`);
        const comment = await client.post(`/api/tasks/${privateTask.id}/comments`, { content: 'xin chào' });
        assert.ok([403, 404].includes(comment.status), `${who} comment should be refused, got ${comment.status}`);
      }
    });

    await step('Org tasks stay open to coworkers, but only people on the task may change visibility', async () => {
      const created = await ducminh.post('/api/tasks', { title: 'R47 org task', assignee_id: 'u-ducminh' });
      assert.equal(created.status, 201);
      orgTask = created.data;
      assert.equal(orgTask.visibility, 'org');
      const edit = await linhchi.patch(`/api/tasks/${orgTask.id}`, { title: 'R47 org task (sửa)' });
      assert.equal(edit.status, 200, JSON.stringify(edit.data));
      const hide = await linhchi.patch(`/api/tasks/${orgTask.id}`, { visibility: 'private' });
      assert.equal(hide.status, 403);
      assert.equal(hide.data.code, 'TASK_VISIBILITY_FORBIDDEN');
      const bad = await ducminh.patch(`/api/tasks/${orgTask.id}`, { visibility: 'everyone' });
      assert.equal(bad.status, 400);
      const ok = await ducminh.patch(`/api/tasks/${orgTask.id}`, { visibility: 'private' });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(ok.data.visibility, 'private');
      const gone = await linhchi.get(`/api/tasks/${orgTask.id}/details`);
      assert.equal(gone.status, 404);
      const back = await ducminh.patch(`/api/tasks/${orgTask.id}`, { visibility: 'org' });
      assert.equal(back.status, 200);
      const visible = await linhchi.get(`/api/tasks/${orgTask.id}/details`);
      assert.equal(visible.status, 200);
    });

    let list;
    let listTask;
    await step('A private task list hides its tasks from non-members, viewers read only', async () => {
      const createdList = await thaovy.post('/api/task-lists', {
        name: 'R47 Dự án kín',
        restrict_tasks: true,
        members: [{ user_id: 'u-linhchi', role: 'viewer' }],
      });
      assert.equal(createdList.status, 201, JSON.stringify(createdList.data));
      list = createdList.data;
      assert.equal(list.restrict_tasks, true);

      const t = await thaovy.post('/api/tasks', { title: 'R47 LYNXLIST budget', assignee_id: 'u-thaovy' });
      assert.equal(t.status, 201);
      listTask = t.data;
      const add = await thaovy.post(`/api/task-lists/${list.id}/tasks`, { task_id: listTask.id });
      assert.ok([200, 201].includes(add.status), JSON.stringify(add.data));

      const outsider = await ducminh.get('/api/tasks');
      assert.ok(!ids(outsider.data).includes(listTask.id), 'non-member must not see restricted list task');
      assert.equal((await ducminh.get(`/api/tasks/${listTask.id}/details`)).status, 404);
      const search = await ducminh.get('/api/search?q=LYNXLIST');
      assert.ok(!(search.data.results || []).some((r) => r.id === listTask.id), 'search leak for restricted list');

      const viewer = await linhchi.get('/api/tasks');
      assert.ok(ids(viewer.data).includes(listTask.id), 'viewer member sees the task');
      const viewerEdit = await linhchi.patch(`/api/tasks/${listTask.id}`, { title: 'viewer edit' });
      assert.equal(viewerEdit.status, 403);
      assert.equal(viewerEdit.data.code, 'TASK_READ_ONLY');

      const adminView = await admin.get(`/api/tasks/${listTask.id}/details`);
      assert.equal(adminView.status, 200, 'admin counts as list owner');
    });

    await step('Only the list owner may switch the list between private and open', async () => {
      const viewerToggle = await linhchi.patch(`/api/task-lists/${list.id}`, { restrict_tasks: false });
      assert.equal(viewerToggle.status, 403);
      await thaovy.put(`/api/task-lists/${list.id}/members`, {
        members: [{ user_id: 'u-linhchi', role: 'editor' }],
      });
      const editorToggle = await linhchi.patch(`/api/task-lists/${list.id}`, { restrict_tasks: false });
      assert.equal(editorToggle.status, 403);
      assert.equal(editorToggle.data.code, 'TASK_LIST_PRIVACY_OWNER_ONLY');
      const editorEdit = await linhchi.patch(`/api/tasks/${listTask.id}`, { title: 'R47 LYNXLIST budget v2' });
      assert.equal(editorEdit.status, 200, 'editor member may edit');

      const open = await thaovy.patch(`/api/task-lists/${list.id}`, { restrict_tasks: false });
      assert.equal(open.status, 200, JSON.stringify(open.data));
      assert.equal(open.data.restrict_tasks, false);
      const nowVisible = await ducminh.get(`/api/tasks/${listTask.id}/details`);
      assert.equal(nowVisible.status, 200, 'open list task is visible to the org again');
    });

    await step('A guest sees only tasks they are on, not the whole company board', async () => {
      const mineT = await admin.post('/api/tasks', {
        title: 'R47 brief cho KOC',
        assignee_id: 'u-guest',
        due_date: '2027-01-20',
      });
      assert.equal(mineT.status, 201, JSON.stringify(mineT.data));
      const internal = await admin.post('/api/tasks', {
        title: 'R47 nội bộ OTTERINTERNAL',
        assignee_id: 'u-minhanh',
        due_date: '2027-01-21',
      });
      assert.equal(internal.status, 201);

      const g = await guest.get('/api/tasks');
      assert.equal(g.status, 200);
      const gIds = ids(g.data);
      assert.ok(gIds.includes(mineT.data.id), 'guest sees a task assigned to them');
      assert.ok(!gIds.includes(internal.data.id), 'guest must not see internal task');
      assert.ok(!gIds.includes(orgTask.id), 'guest must not see coworkers tasks');
      assert.equal((await guest.get(`/api/tasks/${internal.data.id}/details`)).status, 404);
      const search = await guest.get('/api/search?q=OTTERINTERNAL');
      assert.ok(!(search.data.results || []).some((r) => r.id === internal.data.id), 'guest search leak');
      const boot = await guest.get('/api/bootstrap');
      assert.ok(!ids(boot.data.tasks).includes(internal.data.id), 'guest bootstrap leak');

      const cal = await guest.get('/api/calendar?from=2027-01-01&to=2027-01-31');
      assert.equal(cal.status, 200);
      const deadlineIds = ids(cal.data.taskDeadlines);
      assert.ok(deadlineIds.includes(mineT.data.id), 'guest sees own deadline');
      assert.ok(!deadlineIds.includes(internal.data.id), 'guest must not see internal deadlines');
      assert.ok(!deadlineIds.includes(privateTask.id));
    });

    await step('A guest sees only calendar events they created or were invited to', async () => {
      const invited = await admin.post('/api/calendar', {
        title: 'R47 họp với KOC',
        event_date: '2027-01-12',
        start_time: '10:00',
        end_time: '11:00',
        attendees: ['u-guest', 'u-minhanh'],
      });
      assert.ok([200, 201].includes(invited.status), JSON.stringify(invited.data));
      const internal = await admin.post('/api/calendar', {
        title: 'R47 họp ban điều hành',
        event_date: '2027-01-13',
        start_time: '10:00',
        end_time: '11:00',
        attendees: ['u-minhanh', 'u-thaovy'],
      });
      assert.ok([200, 201].includes(internal.status));

      const cal = await guest.get('/api/calendar?from=2027-01-01&to=2027-01-31');
      const titles = (cal.data.events || []).map((e) => e.title);
      assert.ok(titles.includes('R47 họp với KOC'), `guest should see invited event, got ${JSON.stringify(titles)}`);
      assert.ok(!titles.includes('R47 họp ban điều hành'), 'guest must not see internal events');

      const staff = await thaovy.get('/api/calendar?from=2027-01-01&to=2027-01-31');
      const staffTitles = (staff.data.events || []).map((e) => e.title);
      assert.ok(staffTitles.includes('R47 họp ban điều hành'), 'staff calendar unchanged');
    });

    console.log(`\nALL ${passed} R47 TASK PRIVACY TESTS PASSED!`);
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
