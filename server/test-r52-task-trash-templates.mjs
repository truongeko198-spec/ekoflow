import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// R52: task trash (with child tasks), parent progress roll-up, task and list templates.

const TEST_PORT = 3957;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r52-task-trash-'));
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


    const newTask = async (client, body) => {
      const r = await client.post('/api/tasks', body);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data;
    };
    const details = (client, id) => client.get(`/api/tasks/${id}/details`);

    await step('Deleting a task moves it and its child tasks to the trash, and restore brings everything back', async () => {
      const list = await thaovy.post('/api/task-lists', { name: 'R52 list', sections: ['Việc cần làm', 'Đang làm'] });
      assert.equal(list.status, 201, JSON.stringify(list.data));
      const parent = await newTask(thaovy, { title: 'R52 parent', list_id: list.data.id });
      const child = await newTask(thaovy, { title: 'R52 child', parent_task_id: parent.id });
      const other = await newTask(thaovy, { title: 'R52 blocker' });
      const dep = await thaovy.post(`/api/tasks/${parent.id}/dependencies`, { depends_on_task_id: other.id });
      assert.ok([200, 201].includes(dep.status), JSON.stringify(dep.data));
      const c = await thaovy.post(`/api/tasks/${parent.id}/comments`, { content: 'R52 ghi chú' });
      assert.ok([200, 201].includes(c.status), JSON.stringify(c.data));

      const del = await thaovy.del(`/api/tasks/${parent.id}`);
      assert.equal(del.status, 200, JSON.stringify(del.data));
      assert.deepEqual(del.data.removed_ids.sort(), [parent.id, child.id].sort());
      const live = await thaovy.get('/api/tasks');
      assert.ok(!ids(live.data).includes(parent.id) && !ids(live.data).includes(child.id), 'gone from the task list');
      assert.equal((await details(thaovy, child.id)).status, 404);

      const trash = await thaovy.get('/api/tasks/trash');
      assert.equal(trash.status, 200);
      const entry = trash.data.items.find((i) => i.task_id === parent.id);
      assert.ok(entry, 'entry in my trash');
      assert.equal(entry.child_count, 1);
      assert.equal(trash.data.retention_days, 30);
      const othersTrash = await linhchi.get('/api/tasks/trash');
      assert.ok(!othersTrash.data.items.some((i) => i.id === entry.id), 'a coworker does not see my trash');
      assert.equal((await linhchi.post(`/api/tasks/trash/${entry.id}/restore`)).status, 404);
      const adminTrash = await admin.get('/api/tasks/trash');
      assert.ok(adminTrash.data.items.some((i) => i.id === entry.id), 'admin sees the whole trash');

      const restore = await thaovy.post(`/api/tasks/trash/${entry.id}/restore`);
      assert.equal(restore.status, 200, JSON.stringify(restore.data));
      const back = await details(thaovy, parent.id);
      assert.equal(back.status, 200);
      assert.ok(back.data.comments.some((x) => x.content === 'R52 ghi chú'), 'comment restored');
      assert.equal(back.data.task.lists[0]?.list_id, list.data.id, 'list membership restored');
      const kid = await details(thaovy, child.id);
      assert.equal(kid.data.task.parent_task_id, parent.id, 'child still under its parent');
      assert.equal(back.data.task.subtask_progress.children_total, 1);
      const deps = await thaovy.get(`/api/tasks/${parent.id}/dependencies`);
      if (deps.status === 200) {
        const flat = JSON.stringify(deps.data);
        assert.ok(flat.includes(other.id), 'dependency restored');
      }
      const after = await thaovy.get('/api/tasks/trash');
      assert.ok(!after.data.items.some((i) => i.id === entry.id), 'entry left the trash');
    });

    await step('A child task the deleter cannot edit is kept as a top-level task', async () => {
      const parent = await newTask(thaovy, { title: 'R52 shared parent' });
      const privateChild = await newTask(linhchi, {
        title: 'R52 private child',
        parent_task_id: parent.id,
        visibility: 'private',
        assignee_id: 'u-linhchi',
      });
      const del = await thaovy.del(`/api/tasks/${parent.id}`);
      assert.equal(del.status, 200, JSON.stringify(del.data));
      assert.deepEqual(del.data.removed_ids, [parent.id]);
      assert.deepEqual(del.data.detached_ids, [privateChild.id]);
      const kid = await details(linhchi, privateChild.id);
      assert.equal(kid.status, 200);
      assert.equal(kid.data.task.parent_task_id, null);
    });

    await step('Deleting forever, bulk delete and the 30-day limit', async () => {
      const a = await newTask(thaovy, { title: 'R52 bulk A' });
      const b = await newTask(thaovy, { title: 'R52 bulk B' });
      const bulk = await thaovy.post('/api/tasks/bulk', { ids: [a.id, b.id], action: 'delete' });
      assert.equal(bulk.status, 200, JSON.stringify(bulk.data));
      assert.equal(bulk.data.affected, 2);
      assert.equal(bulk.data.trash_ids.length, 2);
      let trash = await thaovy.get('/api/tasks/trash');
      const ea = trash.data.items.find((i) => i.task_id === a.id);
      const eb = trash.data.items.find((i) => i.task_id === b.id);
      assert.ok(ea && eb);
      assert.ok([403, 404].includes((await linhchi.del(`/api/tasks/trash/${ea.id}`)).status), 'a coworker cannot purge my trash');
      const purge = await thaovy.del(`/api/tasks/trash/${ea.id}`);
      assert.equal(purge.status, 200);
      assert.equal((await thaovy.post(`/api/tasks/trash/${ea.id}/restore`)).status, 404, 'purged for good');

      const sql = new DatabaseSync(TMP_DB);
      sql.prepare('UPDATE task_trash SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 86400000).toISOString(), eb.id);
      sql.close();
      trash = await thaovy.get('/api/tasks/trash');
      assert.ok(!trash.data.items.some((i) => i.id === eb.id), 'entries older than 30 days are purged');
    });

    let rollParent;
    await step('A parent task shows progress from its child tasks and checklist', async () => {
      rollParent = await newTask(ducminh, {
        title: 'R52 rollup parent',
        subtasks: [
          { text: 'Checklist 1', done: true },
          { text: 'Checklist 2', done: false },
        ],
      });
      const c1 = await newTask(ducminh, { title: 'R52 rollup child 1', parent_task_id: rollParent.id });
      await newTask(ducminh, { title: 'R52 rollup child 2', parent_task_id: rollParent.id });
      let p = (await details(ducminh, rollParent.id)).data.task.subtask_progress;
      assert.equal(p.children_total, 2);
      assert.equal(p.checklist_total, 2);
      assert.equal(p.done, 1);
      assert.equal(p.total, 4);
      assert.equal(p.percent, 25);

      const done = await ducminh.patch(`/api/tasks/${c1.id}`, { status: 'done' });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      p = (await details(ducminh, rollParent.id)).data.task.subtask_progress;
      assert.equal(p.children_done, 1);
      assert.equal(p.percent, 50);

      // A promoted checklist item is counted once, as the new child task.
      const subId = (await details(ducminh, rollParent.id)).data.task.subtasks.find((s) => s.text === 'Checklist 2').id;
      const promote = await ducminh.post(`/api/tasks/${rollParent.id}/subtasks/${subId}/promote`);
      assert.equal(promote.status, 201, JSON.stringify(promote.data));
      p = (await details(ducminh, rollParent.id)).data.task.subtask_progress;
      assert.equal(p.total, 4, JSON.stringify(p));
      assert.equal(p.children_total, 3);
      assert.equal(p.checklist_total, 1);

      const plain = await newTask(ducminh, { title: 'R52 no children' });
      assert.equal(plain.subtask_progress.percent, null);
    });

    await step('Save a task as a template and create a copy from it', async () => {
      const tpl = await ducminh.post('/api/task-templates', { source_task_id: rollParent.id, name: 'R52 mẫu ra mắt' });
      assert.equal(tpl.status, 201, JSON.stringify(tpl.data));
      assert.equal(tpl.data.kind, 'task');
      assert.equal(tpl.data.visibility, 'org');
      assert.equal(tpl.data.task_count, 4, 'parent + 3 child tasks');
      assert.equal(tpl.data.preview.checklist_count, 1, 'the promoted checklist item is not copied twice');

      const seen = await linhchi.get('/api/task-templates?kind=task');
      assert.ok(seen.data.some((t) => t.id === tpl.data.id), 'coworkers see org templates');
      assert.equal((await linhchi.del(`/api/task-templates/${tpl.data.id}`)).status, 403, 'only the author or an admin deletes');

      const list = await linhchi.post('/api/task-lists', { name: 'R52 linhchi list' });
      const applied = await linhchi.post(`/api/task-templates/${tpl.data.id}/apply`, {
        list_id: list.data.id,
        due_date: '2027-02-01',
        title: 'R52 ra mắt tháng 2',
      });
      assert.equal(applied.status, 201, JSON.stringify(applied.data));
      const root = applied.data.task;
      assert.equal(root.title, 'R52 ra mắt tháng 2');
      assert.equal(root.status, 'todo');
      assert.equal(root.due_date, '2027-02-01');
      assert.equal(root.assignee_id, 'u-linhchi');
      assert.ok(root.subtasks.every((s) => s.done === false), 'checklist starts unticked');
      assert.equal(root.lists[0]?.list_id, list.data.id);
      assert.equal(applied.data.tasks.length, 4);
      assert.ok(applied.data.tasks.slice(1).every((t) => t.parent_task_id === root.id && t.status === 'todo'));
      const p = (await details(linhchi, root.id)).data.task.subtask_progress;
      assert.equal(p.children_total, 3);
      assert.equal(p.done, 0);

      const rename = await ducminh.patch(`/api/task-templates/${tpl.data.id}`, { name: 'R52 mẫu ra mắt v2' });
      assert.equal(rename.status, 200);
      assert.equal(rename.data.name, 'R52 mẫu ra mắt v2');
    });

    await step('A template copied from a private task stays private to its author', async () => {
      const secret = await newTask(ducminh, { title: 'R52 secret', visibility: 'private', assignee_id: 'u-ducminh' });
      const tpl = await ducminh.post('/api/task-templates', { source_task_id: secret.id, name: 'R52 mẫu riêng', visibility: 'org' });
      assert.equal(tpl.status, 201);
      assert.equal(tpl.data.visibility, 'private');
      const seen = await linhchi.get('/api/task-templates');
      assert.ok(!seen.data.some((t) => t.id === tpl.data.id));
      assert.equal((await linhchi.post(`/api/task-templates/${tpl.data.id}/apply`, {})).status, 404);
      assert.equal((await linhchi.post('/api/task-templates', { source_task_id: secret.id, name: 'steal' })).status, 404);
    });

    await step('Save a list as a template and create a new list from it', async () => {
      const list = await ducminh.post('/api/task-lists', { name: 'R52 quy trình KOC', sections: ['Chuẩn bị', 'Quay', 'Đăng'] });
      const st = await ducminh.post('/api/task-statuses', { list_id: list.data.id, name: 'Chờ KOC duyệt', category: 'review', color: '#F59E0B' });
      assert.equal(st.status, 201, JSON.stringify(st.data));
      const secs = list.data.sections;
      const t1 = await newTask(ducminh, { title: 'R52 brief KOC', list_id: list.data.id, section_id: secs[0].id });
      await newTask(ducminh, { title: 'R52 kịch bản', parent_task_id: t1.id, list_id: list.data.id, section_id: secs[0].id });
      await newTask(ducminh, { title: 'R52 đăng bài', list_id: list.data.id, section_id: secs[2].id });

      const tpl = await ducminh.post('/api/task-templates', { source_list_id: list.data.id, name: 'R52 mẫu chiến dịch KOC' });
      assert.equal(tpl.status, 201, JSON.stringify(tpl.data));
      assert.equal(tpl.data.kind, 'list');
      assert.deepEqual(tpl.data.section_names, ['Chuẩn bị', 'Quay', 'Đăng']);
      assert.equal(tpl.data.task_count, 3);

      const applied = await thaovy.post(`/api/task-templates/${tpl.data.id}/apply`, { name: 'R52 chiến dịch Tết' });
      assert.equal(applied.status, 201, JSON.stringify(applied.data));
      const nl = applied.data.list;
      assert.equal(nl.name, 'R52 chiến dịch Tết');
      assert.equal(nl.owner_id, 'u-thaovy');
      assert.deepEqual(nl.sections.map((s) => s.name), ['Chuẩn bị', 'Quay', 'Đăng']);
      assert.equal(applied.data.tasks.length, 3);
      const byTitle = Object.fromEntries(applied.data.tasks.map((t) => [t.title, t]));
      assert.equal(byTitle['R52 kịch bản'].parent_task_id, byTitle['R52 brief KOC'].id);
      const sectionOf = (t) => nl.items.find((i) => i.task_id === t.id)?.section_id;
      assert.equal(sectionOf(byTitle['R52 brief KOC']), nl.sections[0].id);
      assert.equal(sectionOf(byTitle['R52 đăng bài']), nl.sections[2].id);
      assert.equal(sectionOf(byTitle['R52 kịch bản']), undefined, 'a child comes with its parent, not as a list row');
      const statuses = await thaovy.get(`/api/task-statuses?list_id=${nl.id}`);
      if (statuses.status === 200) {
        assert.ok(JSON.stringify(statuses.data).includes('Chờ KOC duyệt'), 'list status copied');
      }
      const del = await ducminh.del(`/api/task-templates/${tpl.data.id}`);
      assert.equal(del.status, 200);
      assert.equal((await thaovy.post(`/api/task-templates/${tpl.data.id}/apply`, {})).status, 404);
    });

    console.log(`\nALL ${passed} R52 TASK TRASH / ROLLUP / TEMPLATE TESTS PASSED!`);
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
