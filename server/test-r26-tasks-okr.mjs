import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3927;
const OPS_PORT = 3928;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r26-tasks-'));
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
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('R26 test server failed to become healthy');
}

function spawnServer() {
  return spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(OPS_PORT),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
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
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email, password = '123456') {
  const r = await makeClient().post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return { client: makeClient(r.data.token), user: r.data.user, token: r.data.token };
}

async function run() {
  console.log('[R26 Phần A — Tasks] Starting isolated test server...');
  const proc = spawnServer();
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const thaovy = await login('thaovy@ekotech.io.vn');
    const giahuy = await login('giahuy@ekotech.io.vn');
    const ducminh = await login('ducminh@ekotech.io.vn');

    let taskId1 = '';

    await step('T1. Activity log records create, title, schedule, assignees, status, reopen, subtasks, attachments', async () => {
      const cr = await admin.client.post('/api/tasks', {
        title: 'Task R26 Initial',
        status: 'todo',
        priority: 'medium',
        assignee_ids: [ducminh.user.id],
        due_date: '2026-12-15',
      });
      assert.equal(cr.status, 201);
      assert.equal(cr.data.created_by, admin.user.id);
      taskId1 = cr.data.id;

      await admin.client.patch(`/api/tasks/${taskId1}`, { title: 'Task R26 Renamed' });
      await admin.client.patch(`/api/tasks/${taskId1}`, { start_date: '2026-12-10', due_date: '2026-12-18' });
      await admin.client.patch(`/api/tasks/${taskId1}`, { assignee_ids: [ducminh.user.id, giahuy.user.id] });
      await admin.client.patch(`/api/tasks/${taskId1}`, { status: 'done' });
      await admin.client.patch(`/api/tasks/${taskId1}`, { status: 'in_progress' });
      await admin.client.patch(`/api/tasks/${taskId1}`, {
        subtasks: [{ id: 'sub-r26-1', text: 'Kiểm tra đầu ra', done: false }],
      });
      const spec = await admin.client.post('/api/cloud/files/create-text', {
        name: 'Spec-R26.pdf',
        mime_type: 'application/pdf',
        content: 'Spec R26',
        visibility: 'team',
      });
      assert.equal(spec.status, 201);
      await admin.client.patch(`/api/tasks/${taskId1}`, {
        cloud_files: [{ id: spec.data.file.id, name: 'Spec-R26.pdf', mime_type: 'application/pdf', size_bytes: 1024 }],
      });

      const details = await admin.client.get(`/api/tasks/${taskId1}/details`);
      assert.equal(details.status, 200);
      assert.ok(Array.isArray(details.data.activities));
      const actions = details.data.activities.map((a) => a.action);
      for (const expected of [
        'created',
        'title_changed',
        'schedule_changed',
        'assignees_changed',
        'completed',
        'reopened',
        'subtasks_updated',
        'attachments_updated',
      ]) {
        assert.ok(actions.includes(expected), `Missing activity action '${expected}' in ${JSON.stringify(actions)}`);
      }
      assert.equal(details.data.activities[0].actor_name, admin.user.name);
    });

    await step('T2. Comment @mention notifies + auto-adds follower, supports attachments & author-only edit/delete', async () => {
      // Ensure thaovy is NOT yet a follower
      const beforeTask = await admin.client.get(`/api/tasks/${taskId1}/details`);
      assert.ok(!(beforeTask.data.task.follower_ids || []).includes(thaovy.user.id));

      const shot = await ducminh.client.post('/api/cloud/files/create-text', {
        name: 'Screenshot.png',
        mime_type: 'image/png',
        content: 'png',
        visibility: 'team',
      });
      assert.equal(shot.status, 201);
      const cRes = await ducminh.client.post(`/api/tasks/${taskId1}/comments`, {
        content: 'Nhờ @Thảo Vy kiểm tra giúp tệp này nhé',
        mentions: [thaovy.user.id],
        attachments: [{ id: shot.data.file.id, name: 'Screenshot.png', mime_type: 'image/png', size_bytes: 2048 }],
      });
      assert.equal(cRes.status, 201, `Comment failed: ${JSON.stringify(cRes.data)}`);
      const commentId = cRes.data.comment.id;
      assert.equal(cRes.data.comment.attachments.length, 1);
      assert.ok(cRes.data.task.follower_ids.includes(thaovy.user.id), 'Mentioned user must become task follower');

      const notifs = await thaovy.client.get('/api/notifications');
      const list = Array.isArray(notifs.data) ? notifs.data : notifs.data?.notifications || [];
      assert.ok(
        list.some((n) => n.type === 'mention' && n.target_tab === 'tasks' && n.target_id === taskId1),
        'Mentioned user must receive task mention notification',
      );

      // Non-author (giahuy) cannot edit ducminh's comment
      const badEdit = await giahuy.client.patch(`/api/tasks/${taskId1}/comments/${commentId}`, { content: 'Hack' });
      assert.equal(badEdit.status, 403);

      // Author can edit own comment
      const okEdit = await ducminh.client.patch(`/api/tasks/${taskId1}/comments/${commentId}`, {
        content: 'Nhờ @Thảo Vy kiểm tra lại bản mới',
      });
      assert.equal(okEdit.status, 200);
      assert.ok(okEdit.data.comment.edited_at);

      // Non-author non-admin cannot delete
      const badDel = await giahuy.client.del(`/api/tasks/${taskId1}/comments/${commentId}`);
      assert.equal(badDel.status, 403);

      // Author deletes own comment
      const okDel = await ducminh.client.del(`/api/tasks/${taskId1}/comments/${commentId}`);
      assert.equal(okDel.status, 200);
    });

    await step('T3. Task Lists & Sections: multi-list task, section drag, viewer 403, org isolation', async () => {
      const l1 = await admin.client.post('/api/task-lists', {
        name: 'Danh sách Marketing R26',
        color: '#0052FF',
        sections: ['Backlog', 'Doing'],
        members: [{ user_id: ducminh.user.id, role: 'viewer' }],
      });
      assert.equal(l1.status, 201);
      assert.equal(l1.data.sections.length, 2);
      const secBacklog = l1.data.sections[0].id;
      const secDoing = l1.data.sections[1].id;

      const l2 = await admin.client.post('/api/task-lists', {
        name: 'Danh sách QA R26',
        color: '#0E9F6E',
        sections: ['Review'],
        members: [{ user_id: ducminh.user.id, role: 'editor' }],
      });
      assert.equal(l2.status, 201);

      // Attach same taskId1 to BOTH lists
      const add1 = await admin.client.post(`/api/task-lists/${l1.data.id}/tasks`, {
        task_id: taskId1,
        section_id: secBacklog,
      });
      assert.equal(add1.status, 201);
      const add2 = await ducminh.client.post(`/api/task-lists/${l2.data.id}/tasks`, {
        task_id: taskId1,
      });
      assert.equal(add2.status, 201);
      assert.equal(add2.data.task.lists.length, 2, 'Task must belong to 2 task lists');

      // Viewer (ducminh) gets 403 moving task in l1; owner (admin) succeeds moving Backlog -> Doing
      const vTry = await ducminh.client.patch(`/api/task-lists/${l1.data.id}/tasks/${taskId1}`, {
        section_id: secDoing,
      });
      assert.equal(vTry.status, 403);

      const moveOk = await admin.client.patch(`/api/task-lists/${l1.data.id}/tasks/${taskId1}`, {
        section_id: secDoing,
        position: 500,
      });
      assert.equal(moveOk.status, 200);
      const l1Ref = moveOk.data.task.lists.find((x) => x.list_id === l1.data.id);
      assert.equal(l1Ref.section_name, 'Doing');

      const acts = await admin.client.get(`/api/tasks/${taskId1}/activities`);
      assert.ok(acts.data.some((a) => a.action === 'section_changed'));

      // Org B isolation on task-lists
      const regB = await makeClient().post('/api/auth/register', {
        name: 'Org B R26',
        email: 'orgb-r26@example.com',
        password: 'Password123!',
        company_name: 'Org B Tasks R26',
      });
      assert.equal(regB.status, 201);
      const orgB = makeClient(regB.data.token);
      const bLists = await orgB.get('/api/task-lists');
      assert.equal(bLists.status, 200);
      assert.equal(bLists.data.length, 0, 'Org B must not see Org A task lists');
      const bMut = await orgB.post(`/api/task-lists/${l1.data.id}/tasks`, { task_id: taskId1 });
      assert.equal(bMut.status, 404);
    });

    await step('T4. Kanban fractional position reorder & in_progress status persisted', async () => {
      const t1 = (await admin.client.post('/api/tasks', { title: 'Kanban 1', status: 'todo', position: 1000 })).data;
      const t2 = (await admin.client.post('/api/tasks', { title: 'Kanban 2', status: 'todo', position: 2000 })).data;
      const t3 = (await admin.client.post('/api/tasks', { title: 'Kanban 3', status: 'todo', position: 3000 })).data;

      // Reorder t3 between t1 and t2 using fractional position 1500
      const r1 = await admin.client.patch(`/api/tasks/${t3.id}`, { status: 'todo', position: 1500 });
      assert.equal(r1.status, 200);
      assert.equal(r1.data.position, 1500);

      // Move t2 to in_progress
      const r2 = await admin.client.patch(`/api/tasks/${t2.id}`, { status: 'in_progress' });
      assert.equal(r2.status, 200);
      assert.equal(r2.data.status, 'in_progress');

      const all = await admin.client.get('/api/tasks');
      const ids = all.data.filter((x) => [t1.id, t2.id, t3.id].includes(x.id)).map((x) => x.id);
      assert.deepEqual(ids, [t1.id, t3.id, t2.id], 'Tasks must return sorted by fractional position ASC');
    });

    await step('T5. Dependency blocker returns 409 on both PATCH and toggle-member-done until unblocked', async () => {
      const blocker = (await admin.client.post('/api/tasks', { title: 'Blocker R26', status: 'todo' })).data;
      const child = (await admin.client.post('/api/tasks', {
        title: 'Blocked Child R26',
        status: 'in_progress',
        assignee_ids: [ducminh.user.id],
      })).data;

      const dep = await admin.client.post(`/api/tasks/${child.id}/dependencies`, {
        depends_on_task_id: blocker.id,
      });
      assert.equal(dep.status, 201);

      const pTry = await ducminh.client.patch(`/api/tasks/${child.id}`, { status: 'done' });
      assert.equal(pTry.status, 409, `Expected 409 on blocked PATCH, got ${pTry.status}`);

      const mTry = await ducminh.client.post(`/api/tasks/${child.id}/toggle-member-done`, {});
      assert.equal(mTry.status, 409, `Expected 409 on blocked toggle-member-done, got ${mTry.status}`);

      // Complete blocker -> child can now complete
      const bDone = await admin.client.patch(`/api/tasks/${blocker.id}`, { status: 'done' });
      assert.equal(bDone.status, 200);
      const cDone = await ducminh.client.patch(`/api/tasks/${child.id}`, { status: 'done' });
      assert.equal(cDone.status, 200);
      assert.equal(cDone.data.status, 'done');
    });

    await step('T6. Create task from chat message links source_channel_id, source_channel_name & source_message_id', async () => {
      const msgRes = await admin.client.post('/api/channels/ch-general/messages', {
        content: 'Nhớ kiểm tra KPI 12.12 trước 17h hôm nay nhé',
      });
      assert.equal(msgRes.status, 201);
      const msgId = msgRes.data.id;

      const tRes = await admin.client.post('/api/tasks', {
        title: 'Kiểm tra KPI 12.12',
        source_channel_id: 'ch-general',
        source_message_id: msgId,
      });
      assert.equal(tRes.status, 201);
      assert.equal(tRes.data.source_channel_id, 'ch-general');
      assert.equal(tRes.data.source_message_id, msgId);
      assert.ok(tRes.data.source_channel_name, 'Expected source_channel_name resolved');
      const acts = await admin.client.get(`/api/tasks/${tRes.data.id}/activities`);
      assert.ok(acts.data[0].summary.includes('#'));
    });

    await step('T7. Per-user Task View Prefs persist independently', async () => {
      const putA = await admin.client.put('/api/tasks/view-prefs', {
        prefs: {
          viewMode: 'list',
          groupBy: 'assignee',
          sortBy: 'due_date',
          showSubtasks: false,
          visibleColumns: ['title', 'owners', 'due_date', 'lists', 'status'],
        },
      });
      assert.equal(putA.status, 200);
      const getA = await admin.client.get('/api/tasks/view-prefs');
      assert.equal(getA.status, 200);
      assert.equal(getA.data.prefs.viewMode, 'list');
      assert.equal(getA.data.prefs.showSubtasks, false);

      const getB = await ducminh.client.get('/api/tasks/view-prefs');
      assert.equal(getB.status, 200);
      assert.deepEqual(getB.data.prefs, {});
    });

    await step('T8. OKR KR start/target/current math, KR task auto-progress & dynamic VN cycle default', async () => {
      const cyc = await admin.client.get('/api/okrs/cycles');
      assert.equal(cyc.status, 200);
      assert.ok(/^Q[1-4] \d{4}$/.test(cyc.data.current), `Invalid current cycle: ${cyc.data.current}`);
      assert.ok(Array.isArray(cyc.data.cycles) && cyc.data.cycles.includes(cyc.data.current));

      const okrRes = await ducminh.client.post('/api/okrs', {
        objective: 'Tăng trưởng doanh thu & vận hành Q-hiện-tại',
        owner_dept: 'Kinh doanh',
        progress_mode: 'manual',
        key_results: [
          { title: 'Doanh thu tăng từ 100tr lên 500tr', unit: 'currency', start: 100, target: 500, current: 300, weight: 1 },
          { title: 'Giảm tỷ lệ trễ hạn từ 10 xuống 2', unit: 'number', start: 10, target: 2, current: 6, weight: 1 },
          { title: 'Đạt chứng nhận ISO nội bộ', unit: 'boolean', start: 0, target: 1, current: 1, weight: 1 },
          { title: 'Hoàn tất nhóm task chiến dịch', unit: 'percent', start: 0, target: 100, auto_from_tasks: true, weight: 1 },
        ],
      });
      assert.equal(okrRes.status, 201);
      assert.equal(okrRes.data.quarter, cyc.data.current);
      assert.equal(okrRes.data.key_results[0].progress, 50);
      assert.equal(okrRes.data.key_results[1].progress, 50);
      assert.equal(okrRes.data.key_results[2].progress, 100);

      const krTask = okrRes.data.key_results[3];
      const tA = (await admin.client.post('/api/tasks', { title: 'KR Task 1', status: 'done' })).data;
      const tB = (await admin.client.post('/api/tasks', { title: 'KR Task 2', status: 'todo' })).data;
      await ducminh.client.post(`/api/okrs/${okrRes.data.id}/link-task`, { task_id: tA.id, kr_id: krTask.id });
      const linked = await ducminh.client.post(`/api/okrs/${okrRes.data.id}/link-task`, { task_id: tB.id, kr_id: krTask.id });
      assert.equal(linked.status, 200);
      const updatedKrTask = linked.data.key_results.find((k) => k.id === krTask.id);
      assert.equal(updatedKrTask.linked_task_count, 2);
      assert.equal(updatedKrTask.done_task_count, 1);
      assert.equal(updatedKrTask.progress, 50);
      // Avg of [50, 50, 100, 50] = 62.5 -> 63
      assert.equal(linked.data.progress, 63);

      // Unlink tB -> remaining linked task is 1/1 done (100%) -> avg (50+50+100+100)/4 = 75
      const unlinked = await ducminh.client.post(`/api/okrs/${okrRes.data.id}/link-task`, { task_id: tB.id, unlink: true });
      assert.equal(unlinked.status, 200);
      assert.equal(unlinked.data.linked_tasks.length, 1);
      assert.equal(unlinked.data.progress, 75);
    });

    await step('T9. Parent OKR weighted roll-up from 2 child OKRs & live re-rollup on check-in', async () => {
      const parent = await admin.client.post('/api/okrs', {
        objective: 'OKR Công ty Roll-up R26',
        owner_dept: 'Ban Điều hành',
        key_results: [{ title: 'KR placeholder', target: 100, progress: 0 }],
      });
      assert.equal(parent.status, 201);

      const child1 = await admin.client.post('/api/okrs', {
        objective: 'OKR Con A (trọng số 3)',
        parent_okr_id: parent.data.id,
        weight: 3,
        key_results: [{ title: 'KR A', unit: 'number', start: 0, target: 100, current: 80 }],
      });
      const child2 = await admin.client.post('/api/okrs', {
        objective: 'OKR Con B (trọng số 1)',
        parent_okr_id: parent.data.id,
        weight: 1,
        key_results: [{ title: 'KR B', unit: 'number', start: 0, target: 100, current: 40 }],
      });
      assert.equal(child1.status, 201);
      assert.equal(child2.status, 201);

      const allOkrs = (await admin.client.get('/api/okrs')).data;
      const pLoaded = allOkrs.find((o) => o.id === parent.data.id);
      assert.equal(pLoaded.rollup_from_children, true);
      assert.equal(pLoaded.child_count, 2);
      // (80*3 + 40*1) / (3 + 1) = 280 / 4 = 70
      assert.equal(pLoaded.progress, 70);

      // Update child2 KR to 80 via check-in -> (80*3 + 80*1)/4 = 80
      const ck = await admin.client.post(`/api/okrs/${child2.data.id}/checkins`, {
        kr_id: child2.data.key_results[0].id,
        current: 80,
        confidence: 'high',
        note: 'Bắt kịp tiến độ',
      });
      assert.equal(ck.status, 201);
      const pAfter = (await admin.client.get('/api/okrs')).data.find((o) => o.id === parent.data.id);
      assert.equal(pAfter.progress, 80);
    });

    await step('T10. Check-in rejects invalid kr_id with 400 and records valid metric check-in', async () => {
      const o = (await ducminh.client.post('/api/okrs', {
        objective: 'OKR Check-in Guard R26',
        key_results: [{ title: 'Chốt 20 deal', unit: 'number', start: 0, target: 20, current: 5 }],
      })).data;

      const badCk = await ducminh.client.post(`/api/okrs/${o.id}/checkins`, {
        kr_id: 'kr-not-belong-to-this-okr',
        progress: 50,
        confidence: 'medium',
      });
      assert.equal(badCk.status, 400);

      const goodCk = await ducminh.client.post(`/api/okrs/${o.id}/checkins`, {
        kr_id: o.key_results[0].id,
        current: 15,
        confidence: 'high',
        note: 'Đạt 15/20 hợp đồng',
      });
      assert.equal(goodCk.status, 201);
      assert.equal(goodCk.data.okr.progress, 75);
      assert.equal(goodCk.data.checkin.current_value, 15);
      const hist = await ducminh.client.get(`/api/okrs/${o.id}/checkins`);
      assert.equal(hist.status, 200);
      assert.equal(hist.data.length, 1);
      assert.equal(hist.data[0].current_value, 15);
    });

    await step('T11. OKR edit (title/owner/quarter/status/multi-KR) & delete ACL (owner/admin only)', async () => {
      const o = (await ducminh.client.post('/api/okrs', {
        objective: 'OKR Quyền Sửa & Xóa R26',
        owner_id: ducminh.user.id,
        key_results: [{ title: 'KR cũ', target: 10, current: 2 }],
      })).data;

      const upd = await ducminh.client.patch(`/api/okrs/${o.id}/details`, {
        objective: 'OKR Đã Đổi Tên',
        owner_id: giahuy.user.id,
        owner_dept: 'Media',
        quarter: 'Q2 2027',
        status: 'at_risk',
        key_results: [
          { title: 'KR mới 1', unit: 'number', start: 0, target: 10, current: 5 },
          { title: 'KR mới 2', unit: 'percent', start: 0, target: 100, current: 100 },
        ],
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.data.objective, 'OKR Đã Đổi Tên');
      assert.equal(upd.data.owner_id, giahuy.user.id);
      assert.equal(upd.data.quarter, 'Q2 2027');
      assert.equal(upd.data.status, 'at_risk');
      assert.equal(upd.data.key_results.length, 2);
      assert.equal(upd.data.progress, 75);

      // Duc Minh is no longer owner -> 403; Thao Vy (manager with approval:decide) is not owner or * -> 403
      assert.equal((await ducminh.client.del(`/api/okrs/${o.id}`)).status, 403);
      assert.equal((await thaovy.client.del(`/api/okrs/${o.id}`)).status, 403);
      // Gia Huy (new owner) -> 200
      assert.equal((await giahuy.client.del(`/api/okrs/${o.id}`)).status, 200);

      // Admin (*) can delete another user's OKR
      const o2 = (await ducminh.client.post('/api/okrs', { objective: 'OKR Admin Delete Test' })).data;
      assert.equal((await admin.client.del(`/api/okrs/${o2.id}`)).status, 200);
    });

    await step('T12. Weekly OKR check-in reminder notifies overdue owner once per cooldown', async () => {
      // Member cannot trigger global reminder job
      assert.equal((await ducminh.client.post('/api/okrs/reminders/run-now', { days_threshold: 0 })).status, 403);

      const rem = await admin.client.post('/api/okrs/reminders/run-now', { days_threshold: 0 });
      assert.equal(rem.status, 200);
      assert.ok(rem.data.reminded_count >= 1);

      const notifsRes = await ducminh.client.get('/api/notifications');
      const notifsList = Array.isArray(notifsRes.data) ? notifsRes.data : notifsRes.data?.notifications || [];
      assert.ok(notifsList.some((n) => n.type === 'okr_checkin_reminder'));

      // Re-run immediately: cooldown suppresses duplicate notification
      const rem2 = await admin.client.post('/api/okrs/reminders/run-now', { days_threshold: 0 });
      assert.equal(rem2.status, 200);
      assert.equal(rem2.data.reminded_count, 0);
    });

    console.log(`\n[R26 Phần A + B] ALL ${passed}/12 TASK & OKR TEST SUITES PASSED!`);
  } catch (err) {
    console.error('\n[R26] FAILED:', err);
    if (stderr) console.error('Server stderr:\n', stderr);
    process.exitCode = 1;
  } finally {
    await stopServer(proc);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run();
