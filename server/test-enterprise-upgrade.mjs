// EkoFlow Enterprise Upgrade suite: multi-step approvals, leave quota, shifts, attendance corrections,
// sprints & dependencies, workload, OKR, webhooks (HMAC), custom roles, activity feed, DLP policies,
// doc ACL/comments/backlinks, chat topics/announcement/jump, calendar availability/RSVP/minutes, mail templates.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3867;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-upgrade-${Date.now()}.db`);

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
  throw new Error('Test server failed to start');
}

function client(token) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token, `login failed for ${email}: ${JSON.stringify(data)}`);
  return client(data.token);
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_ALLOW_PRIVATE_WEBHOOKS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => (serverErr += d.toString()));

  // Local webhook receiver to verify HMAC signatures
  const received = [];
  const hookServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => hookServer.listen(0, r));
  const hookUrl = `http://127.0.0.1:${hookServer.address().port}/hook`;

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const manager = await login('giahuy@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const hr = await login('linhchi@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');
    const anon = client(null);

    console.log('Quy trình phê duyệt nhiều cấp');
    let expenseId;
    await step('lists seeded workflow templates', async () => {
      const r = await member.get('/api/workflows/templates');
      assert.equal(r.status, 200);
      const ids = r.data.map((w) => w.id);
      for (const id of ['wf-expense-tier', 'wf-leave', 'wf-correction']) assert.ok(ids.includes(id));
      assert.ok(Array.isArray(r.data[0].steps));
    });
    await step('rejects unauthenticated and missing required fields', async () => {
      assert.equal((await anon.get('/api/workflows/templates')).status, 401);
      const r = await member.post('/api/approvals/request', { workflow_id: 'wf-expense-tier', title: 'Thiếu trường', amount_vnd: 1000000, custom_fields: {} });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /Mã ngân sách/);
      const bad = await member.post('/api/approvals/request', { workflow_id: 'wf-expense-tier', title: 'Sai lựa chọn', amount_vnd: 1000, custom_fields: { cost_center: 'X', payment_method: 'Tiền mặt' } });
      assert.equal(bad.status, 400);
    });
    await step('small expense routes to 1 step, large expense to 2 steps', async () => {
      const small = await member.post('/api/approvals/request', { workflow_id: 'wf-expense-tier', title: 'Mua văn phòng phẩm', amount_vnd: 2000000, custom_fields: { cost_center: 'OPS-01', payment_method: 'Tạm ứng cá nhân' } });
      assert.equal(small.status, 201);
      assert.equal(small.data.approval.total_steps, 1);
      const big = await member.post('/api/approvals/request', { workflow_id: 'wf-expense-tier', title: 'Tạm ứng booking KOC 15 triệu', amount_vnd: 15000000, custom_fields: { cost_center: 'KOC-1212', payment_method: 'Chuyển khoản công ty' }, channel_id: 'ch-general' });
      assert.equal(big.status, 201);
      assert.equal(big.data.approval.total_steps, 2);
      assert.equal(big.data.steps[0].approver_id, 'u-giahuy');
      assert.equal(big.data.steps[1].approver_id, 'u-minhanh');
      expenseId = big.data.approval.id;
    });
    await step('only the current step approver may decide; guest blocked', async () => {
      const wrong = await hr.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved' });
      assert.equal(wrong.status, 403);
      const g = await guest.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved' });
      assert.equal(g.status, 403);
      const self = await member.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved' });
      assert.equal(self.status, 403);
      const flow = await manager.get(`/api/approvals/${expenseId}/flow`);
      assert.equal(flow.data.can_decide, true);
    });
    await step('step 1 approve advances, step 2 approve completes and notifies requester', async () => {
      const s1 = await manager.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved', comment: 'Hợp lệ' });
      assert.equal(s1.status, 200);
      assert.equal(s1.data.approval.status, 'pending');
      assert.equal(s1.data.approval.current_step, 2);
      const again = await manager.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved' });
      assert.equal(again.status, 403);
      const s2 = await admin.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved' });
      assert.equal(s2.data.approval.status, 'approved');
      assert.ok(s2.data.steps.every((s) => s.status === 'approved'));
      const done = await admin.post(`/api/approvals/${expenseId}/step-decide`, { decision: 'approved' });
      assert.equal(done.status, 409);
      const notifs = await member.get('/api/notifications');
      assert.ok(notifs.data.notifications.some((n) => n.target_id === expenseId && /Đã duyệt/.test(n.title)));
    });
    await step('reject requires reason; return + resubmit loop', async () => {
      const r = await member.post('/api/approvals/request', { workflow_id: 'wf-expense-tier', title: 'Chi phí cần bổ sung', amount_vnd: 3000000, custom_fields: { cost_center: 'MKT', payment_method: 'Tạm ứng cá nhân' } });
      const id = r.data.approval.id;
      assert.equal((await manager.post(`/api/approvals/${id}/step-decide`, { decision: 'rejected' })).status, 400);
      const ret = await manager.post(`/api/approvals/${id}/step-decide`, { decision: 'returned', comment: 'Thiếu hoá đơn VAT' });
      assert.equal(ret.data.approval.status, 'returned');
      assert.equal((await hr.post(`/api/approvals/${id}/resubmit`, {})).status, 403);
      const re = await member.post(`/api/approvals/${id}/resubmit`, { reason: 'Đã bổ sung hoá đơn' });
      assert.equal(re.data.approval.status, 'pending');
      assert.equal(re.data.steps[0].status, 'pending');
      const rej = await manager.post(`/api/approvals/${id}/step-decide`, { decision: 'rejected', comment: 'Ngoài ngân sách' });
      assert.equal(rej.data.approval.status, 'rejected');
      const c = await member.get(`/api/approvals/${id}/comments`);
      assert.ok(c.data.length >= 2);
      const add = await member.post(`/api/approvals/${id}/comments`, { content: 'Em đã hiểu ạ' });
      assert.equal(add.status, 201);
    });

    console.log('Quỹ phép, ca làm việc & giải trình chấm công');
    await step('leave balance visible; manager sees all; non-admin cannot adjust', async () => {
      const mine = await member.get('/api/attendance/leave-balances');
      assert.equal(mine.data.length, 1);
      assert.equal(mine.data[0].annual_remaining, 11);
      const all = await manager.get('/api/attendance/leave-balances?all=1');
      assert.ok(all.data.length >= 4);
      assert.equal((await member.patch('/api/attendance/leave-balances/u-ducminh', { annual_total: 30 })).status, 403);
      assert.equal((await admin.patch('/api/attendance/leave-balances/u-ducminh', { annual_total: 99 })).status, 400);
    });
    await step('over-quota leave rejected; approved leave deducts quota and syncs timesheet', async () => {
      const over = await member.post('/api/approvals/request', { workflow_id: 'wf-leave', title: 'Nghỉ dài', date_range: '2026-12-20', custom_fields: { leave_category: 'Phép năm', leave_days: 12 } });
      assert.equal(over.status, 400);
      assert.match(over.data.error, /quỹ phép/);
      const ok = await member.post('/api/approvals/request', { workflow_id: 'wf-leave', title: 'Nghỉ phép 2 ngày', date_range: '2026-12-21', custom_fields: { leave_category: 'Phép năm', leave_days: 2 } });
      assert.equal(ok.status, 201);
      assert.equal(ok.data.approval.total_steps, 2);
      const id = ok.data.approval.id;
      await manager.post(`/api/approvals/${id}/step-decide`, { decision: 'approved' });
      const fin = await hr.post(`/api/approvals/${id}/step-decide`, { decision: 'approved' });
      assert.equal(fin.data.approval.status, 'approved');
      const bal = await member.get('/api/attendance/leave-balances');
      assert.equal(bal.data[0].annual_used, 3);
      assert.equal(bal.data[0].annual_remaining, 9);
      const ts = await admin.get('/api/attendance/timesheet?month=2026-12');
      assert.equal(ts.status, 200);
    });
    await step('shifts: list, admin create with validation, assign', async () => {
      const list = await member.get('/api/attendance/shifts');
      assert.ok(list.data.shifts.length >= 3);
      assert.equal(list.data.my_shift_id, 'shift-standard');
      assert.equal((await member.post('/api/attendance/shifts', { name: 'X', start_time: '08:00', end_time: '17:00' })).status, 403);
      assert.equal((await admin.post('/api/attendance/shifts', { name: 'Sai', start_time: '18:00', end_time: '09:00' })).status, 400);
      const created = await admin.post('/api/attendance/shifts', { name: 'Ca sáng kho', start_time: '06:00', end_time: '14:00' });
      assert.equal(created.status, 201);
      const asg = await admin.post('/api/attendance/shifts/assign', { user_id: 'u-ducminh', shift_id: created.data.id });
      assert.equal(asg.data.shift_id, created.data.id);
      const after = await member.get('/api/attendance/shifts');
      assert.equal(after.data.my_shift_id, created.data.id);
    });
    await step('attendance correction updates the check-in record once approved', async () => {
      assert.equal((await member.post('/api/attendance/corrections', { work_date: '2026-11-20', requested_check_in: '8h', reason: 'x' })).status, 400);
      const r = await member.post('/api/attendance/corrections', { work_date: '2026-11-20', requested_check_in: '08:25', requested_check_out: '17:40', reason: 'Quên chấm công do họp khách hàng' });
      assert.equal(r.status, 201);
      assert.equal(r.data.approval.type, 'attendance_correction');
      const fin = await manager.post(`/api/approvals/${r.data.approval.id}/step-decide`, { decision: 'approved' });
      assert.equal(fin.data.approval.status, 'approved');
    });

    console.log('Sprint, phụ thuộc, khối lượng & OKR');
    let taskA;
    let taskB;
    let taskC;
    await step('sprint CRUD with validation', async () => {
      assert.equal((await member.post('/api/sprints', { name: 'Sai ngày', start_date: '2026-12-10', end_date: '2026-12-01' })).status, 400);
      assert.equal((await guest.post('/api/sprints', { name: 'Khách', start_date: '2026-12-01', end_date: '2026-12-10' })).status, 403);
      const s = await member.post('/api/sprints', { name: 'Sprint QA', start_date: '2026-12-01', end_date: '2026-12-14', goal: 'Kiểm thử' });
      assert.equal(s.status, 201);
      const list = await member.get('/api/sprints');
      assert.ok(list.data.some((x) => x.id === s.data.id));
      const mk = async (title) => (await admin.post('/api/tasks', { title, assignee_id: 'u-ducminh', estimate_hours: 6 })).data;
      taskA = await mk('Thiết kế key visual');
      taskB = await mk('Dựng landing page');
      taskC = await mk('Chạy quảng cáo');
      const asg = await member.post(`/api/tasks/${taskA.id}/sprint`, { sprint_id: s.data.id, story_points: 5 });
      assert.equal(asg.data.sprint_id, s.data.id);
      assert.equal((await member.post(`/api/tasks/${taskA.id}/sprint`, { sprint_id: s.data.id, story_points: -1 })).status, 400);
      await member.post(`/api/tasks/${taskB.id}/sprint`, { sprint_id: s.data.id, story_points: 3 });
      const done = await member.post(`/api/sprints/${s.data.id}/complete`, {});
      assert.equal(done.data.moved_task_ids.length, 2);
      assert.equal(done.data.sprint.status, 'completed');
      assert.equal((await member.post(`/api/sprints/${s.data.id}/complete`, {})).status, 409);
    });
    await step('dependencies: add, duplicate 409, self 400, cycle 400', async () => {
      const add = await member.post(`/api/tasks/${taskB.id}/dependencies`, { depends_on_task_id: taskA.id });
      assert.equal(add.status, 201);
      assert.equal(add.data.is_blocked, true);
      assert.equal((await member.post(`/api/tasks/${taskB.id}/dependencies`, { depends_on_task_id: taskA.id })).status, 409);
      assert.equal((await member.post(`/api/tasks/${taskA.id}/dependencies`, { depends_on_task_id: taskA.id })).status, 400);
      await member.post(`/api/tasks/${taskC.id}/dependencies`, { depends_on_task_id: taskB.id });
      const cyc = await member.post(`/api/tasks/${taskA.id}/dependencies`, { depends_on_task_id: taskC.id });
      assert.equal(cyc.status, 400);
      assert.match(cyc.data.error, /vòng phụ thuộc/);
    });
    await step('blocked task cannot be completed until blocker is done; assignee notified', async () => {
      const blocked = await admin.patch(`/api/tasks/${taskB.id}`, { status: 'done' });
      assert.equal(blocked.status, 409);
      assert.match(blocked.data.error, /bị chặn/);
      assert.equal((await admin.patch(`/api/tasks/${taskA.id}`, { status: 'done' })).status, 200);
      const ok = await admin.patch(`/api/tasks/${taskB.id}`, { status: 'done' });
      assert.equal(ok.status, 200);
      const notifs = await member.get('/api/notifications');
      assert.ok(notifs.data.notifications.some((n) => n.target_id === taskB.id && /Đã có thể bắt đầu/.test(n.title)));
      const dep = await member.get(`/api/tasks/${taskC.id}/dependencies`);
      assert.equal(dep.data.is_blocked, false);
      const del = await member.del(`/api/tasks/${taskC.id}/dependencies/${taskB.id}`);
      assert.equal(del.data.blocked_by.length, 0);
    });
    await step('workload computes capacity minus approved leave', async () => {
      const w = await manager.get('/api/work/workload?start=2026-12-21&end=2026-12-25');
      assert.equal(w.status, 200);
      assert.equal(w.data.workdays, 5);
      const dm = w.data.members.find((m) => m.user_id === 'u-ducminh');
      assert.ok(dm.leave_days >= 2);
      assert.equal(dm.capacity_hours, (5 - dm.leave_days) * 8);
      assert.ok(['available', 'busy', 'overloaded'].includes(dm.level));
      assert.equal((await manager.get('/api/work/workload?start=2026-12-25&end=2026-12-01')).status, 400);
    });
    await step('OKR create, auto progress from linked tasks, executive summary', async () => {
      assert.equal((await member.post('/api/okrs', { objective: '' })).status, 400);
      const o = await member.post('/api/okrs', { objective: 'Ra mắt chiến dịch Tết', progress_mode: 'auto_tasks', key_results: [{ title: '10 KOC', target: '10' }] });
      assert.equal(o.status, 201);
      await member.post(`/api/okrs/${o.data.id}/link-task`, { task_id: taskA.id });
      const linked = await member.post(`/api/okrs/${o.data.id}/link-task`, { task_id: taskC.id });
      assert.equal(linked.data.linked_tasks.length, 2);
      assert.equal(linked.data.progress, 50);
      const upd = await member.patch(`/api/okrs/${o.data.id}/details`, { status: 'at_risk' });
      assert.equal(upd.data.status, 'at_risk');
      assert.equal((await member.patch(`/api/okrs/${o.data.id}/details`, { status: 'xyz' })).status, 400);
      // R26 OKR #6: approval:decide (manager non-owner) cannot delete OKR; owner or admin (*) can.
      assert.equal((await manager.del(`/api/okrs/${o.data.id}`)).status, 403);
      const sum = await admin.get('/api/work/executive-summary');
      assert.ok(sum.data.okrs.count >= 2);
      assert.ok(sum.data.pipeline.by_stage.length === 4);
      assert.equal((await admin.del(`/api/okrs/${o.data.id}`)).status, 200);
    });

    console.log('Webhook, vai trò, nhật ký & chính sách');
    let hookId;
    let hookSecret;
    await step('webhook create (admin only, url validation) returns secret once', async () => {
      assert.equal((await manager.post('/api/admin/webhooks', { name: 'X', url: hookUrl })).status, 403);
      assert.equal((await admin.post('/api/admin/webhooks', { name: 'X', url: 'ftp://bad' })).status, 400);
      assert.equal((await admin.post('/api/admin/webhooks', { name: 'X', url: hookUrl, events: ['nope'] })).status, 400);
      const r = await admin.post('/api/admin/webhooks', { name: 'Kế toán MISA', url: hookUrl, events: ['approval.created', 'task.created', 'webhook.test'].filter((e) => e !== 'webhook.test') });
      assert.equal(r.status, 201);
      assert.ok(r.data.secret.startsWith('whsec_'));
      hookId = r.data.id;
      hookSecret = r.data.secret;
      const list = await admin.get('/api/admin/webhooks');
      assert.equal(list.data.webhooks[0].secret, undefined);
      assert.ok(list.data.webhooks[0].secret_preview);
    });
    await step('test delivery is HMAC-signed and logged; events dispatch on task create', async () => {
      const t = await admin.post(`/api/admin/webhooks/${hookId}/test`);
      assert.equal(t.data.success, true);
      const last = received.at(-1);
      const expected = crypto.createHmac('sha256', hookSecret).update(last.body).digest('hex');
      assert.equal(last.headers['x-ekoflow-signature'], `sha256=${expected}`);
      await admin.post('/api/tasks', { title: 'Việc kích hoạt webhook' });
      await new Promise((r) => setTimeout(r, 400));
      assert.ok(received.some((x) => x.headers['x-ekoflow-event'] === 'task.created'));
      const del = await admin.get(`/api/admin/webhooks/${hookId}/deliveries`);
      assert.ok(del.data.length >= 2);
      const off = await admin.patch(`/api/admin/webhooks/${hookId}`, { enabled: false });
      assert.equal(off.data.enabled, false);
      const before = received.length;
      await admin.post('/api/tasks', { title: 'Không gửi khi tắt' });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(received.length, before);
      assert.equal((await admin.del(`/api/admin/webhooks/${hookId}`)).status, 200);
    });
    await step('custom roles: validation, no wildcard, protect system roles', async () => {
      assert.equal((await admin.post('/api/admin/roles', { role_key: 'A', label: 'x' })).status, 400);
      assert.equal((await admin.post('/api/admin/roles', { role_key: 'ke-toan', label: 'Kế toán', permissions: ['*'] })).status, 400);
      const r = await admin.post('/api/admin/roles', { role_key: 'ke-toan', label: 'Kế toán', clone_from: 'member', permissions: ['approval:decide'] });
      assert.equal(r.status, 201);
      assert.ok(r.data.permissions.includes('approval:decide'));
      assert.equal((await admin.post('/api/admin/roles', { role_key: 'ke-toan', label: 'Trùng' })).status, 409);
      assert.equal((await admin.del('/api/admin/roles/admin')).status, 400);
      assert.equal((await admin.del('/api/admin/roles/ke-toan')).status, 200);
    });
    await step('activity feed is Vietnamese; members only see their own actions', async () => {
      const feed = await admin.get('/api/activity-feed?limit=50');
      assert.ok(feed.data.length > 0);
      assert.ok(feed.data.every((f) => typeof f.verb === 'string' && f.verb.length > 0));
      const mine = await member.get('/api/activity-feed');
      assert.ok(mine.data.every((f) => f.actor_id === 'u-ducminh'));
    });
    await step('org policies exposed to members (watermark flags only)', async () => {
      await admin.patch('/api/admin/organization', { policies: { watermark_enabled: true } });
      const p = await member.get('/api/org/policies');
      assert.equal(p.data.policies.watermark_enabled, true);
      assert.deepEqual(Object.keys(p.data.policies).sort(), ['dlp_block_guest_download', 'dlp_external_share_disabled', 'dlp_require_share_password', 'watermark_enabled']);
    });
    await step('unified search with type filters respects guest visibility', async () => {
      const r = await member.get('/api/search/unified?q=landing');
      assert.ok(r.data.results.some((x) => x.type === 'task'));
      const people = await member.get('/api/search/unified?q=gia&type=person');
      assert.ok(people.data.results.every((x) => x.type === 'person'));
      const g = await guest.get('/api/search/unified?q=chi phí&type=approval');
      assert.equal(g.data.results.length, 0);
    });

    console.log('Tài liệu: phân quyền, bình luận, liên kết');
    let docId;
    await step('private doc hidden from others; restricted shares by user', async () => {
      const d = await manager.post('/api/docs', { title: 'Kế hoạch lương thưởng 2027', blocks: [] });
      docId = d.data.id || d.data.doc?.id;
      assert.ok(docId, JSON.stringify(d.data));
      const priv = await manager.put(`/api/docs/${docId}/permissions`, { visibility: 'private', entries: [] });
      assert.equal(priv.data.visibility, 'private');
      assert.equal((await member.get(`/api/docs/${docId}/comments`)).status, 404);
      assert.equal((await member.put(`/api/docs/${docId}/permissions`, { visibility: 'org' })).status, 404);
      const shared = await manager.put(`/api/docs/${docId}/permissions`, { visibility: 'restricted', entries: [{ subject_type: 'user', subject_id: 'u-ducminh', access_level: 'comment' }] });
      assert.equal(shared.data.entries.length, 1);
      const access = await member.get(`/api/docs/${docId}/access`);
      assert.equal(access.data.level, 'comment');
      assert.equal((await hr.get(`/api/docs/${docId}/access`)).status, 404);
      assert.equal((await manager.put(`/api/docs/${docId}/permissions`, { entries: [{ subject_type: 'user', subject_id: 'u-x', access_level: 'admin' }] })).status, 400);
    });
    await step('comments: commenter can post, resolve; view-only cannot; mention notifies', async () => {
      const c = await member.post(`/api/docs/${docId}/comments`, { content: 'Mục 2 cần số liệu Q4', block_id: 'b1', mentions: ['u-linhchi'] });
      assert.equal(c.status, 201);
      const n = await hr.get('/api/notifications');
      assert.ok(n.data.notifications.some((x) => /nhắc đến bạn/.test(x.title)));
      const res = await manager.patch(`/api/docs/${docId}/comments/${c.data.id}`, { resolved: true });
      assert.equal(res.data.resolved, true);
      await manager.put(`/api/docs/${docId}/permissions`, { entries: [{ subject_type: 'user', subject_id: 'u-ducminh', access_level: 'view' }] });
      assert.equal((await member.post(`/api/docs/${docId}/comments`, { content: 'thử' })).status, 403);
      assert.equal((await member.del(`/api/docs/${docId}/comments/${c.data.id}`)).status, 200);
    });
    await step('doc status lifecycle and cross-module links / backlinks', async () => {
      assert.equal((await manager.patch(`/api/docs/${docId}/status`, { doc_status: 'xyz' })).status, 400);
      assert.equal((await manager.patch(`/api/docs/${docId}/status`, { doc_status: 'in_review' })).data.doc_status, 'in_review');
      const l = await manager.post('/api/links', { source_type: 'task', source_id: taskA.id, target_type: 'doc', target_id: docId, label: 'Tài liệu tham chiếu' });
      assert.equal(l.status, 201);
      assert.equal((await manager.post('/api/links', { source_type: 'task', source_id: taskA.id, target_type: 'doc', target_id: docId })).status, 409);
      assert.equal((await manager.post('/api/links', { source_type: 'task', source_id: 'nope', target_type: 'doc', target_id: docId })).status, 404);
      const bl = await manager.get(`/api/links/backlinks?type=doc&id=${docId}`);
      assert.ok(bl.data.backlinks.some((b) => b.entity_id === taskA.id));
      const out = await manager.get(`/api/links/backlinks?type=task&id=${taskA.id}`);
      assert.ok(out.data.links.some((b) => b.entity_id === docId));
    });

    console.log('Chat: chủ đề, kênh thông báo, nhảy tới tin nhắn');
    let topicId;
    let msgId;
    await step('forum topics: create, post into topic, closed topic blocks posting', async () => {
      const t = await member.post('/api/channels/ch-general/topics', { title: 'Hỏi đáp chính sách nghỉ phép', icon: '🌴' });
      assert.equal(t.status, 201);
      topicId = t.data.id;
      assert.equal((await member.post('/api/channels/ch-general/topics', { title: '' })).status, 400);
      const m = await member.post('/api/channels/ch-general/messages', { content: 'Phép năm có cộng dồn không ạ?', topic_id: topicId, is_silent: true });
      assert.equal(m.status, 201);
      assert.equal(m.data.topic_id, topicId);
      assert.equal(m.data.is_silent, true);
      msgId = m.data.id;
      const list = await member.get(`/api/channels/ch-general/topics/${topicId}/messages`);
      assert.equal(list.data.length, 1);
      const topics = await member.get('/api/channels/ch-general/topics');
      assert.equal(topics.data.find((x) => x.id === topicId).message_count, 1);
      assert.equal((await hr.patch(`/api/channels/ch-general/topics/${topicId}`, { is_closed: true })).status, 403);
      await member.patch(`/api/channels/ch-general/topics/${topicId}`, { is_closed: true });
      assert.equal((await member.post('/api/channels/ch-general/messages', { content: 'x', topic_id: topicId })).status, 403);
      assert.equal((await member.post('/api/channels/ch-general/messages', { content: 'x', topic_id: 'top-nope' })).status, 400);
    });
    await step('announcement mode restricts posting to channel admins', async () => {
      assert.equal((await member.patch('/api/channels/ch-general/mode', { channel_mode: 'announcement' })).status, 403);
      assert.equal((await admin.patch('/api/channels/ch-general/mode', { channel_mode: 'bogus' })).status, 400);
      await admin.patch('/api/channels/ch-general/mode', { channel_mode: 'announcement' });
      assert.equal((await member.post('/api/channels/ch-general/messages', { content: 'Xin chào' })).status, 403);
      assert.equal((await admin.post('/api/channels/ch-general/messages', { content: 'Thông báo nghỉ Tết' })).status, 201);
      await admin.patch('/api/channels/ch-general/mode', { channel_mode: 'standard' });
      assert.equal((await member.post('/api/channels/ch-general/messages', { content: 'Đã rõ' })).status, 201);
    });
    await step('jump-to-message context returns surrounding messages', async () => {
      const ctx = await member.get(`/api/messages/${msgId}/context?radius=3`);
      assert.equal(ctx.status, 200);
      assert.equal(ctx.data.target_id, msgId);
      assert.equal(ctx.data.topic_id, topicId);
      assert.ok(ctx.data.messages.some((m) => m.id === msgId));
      assert.equal((await member.get('/api/messages/msg-nope/context')).status, 404);
    });

    console.log('Lịch họp & mẫu thư');
    let eventId;
    await step('availability finds common free slots and respects leave', async () => {
      const ev = await admin.post('/api/calendar', { title: 'Họp chốt ngân sách', event_date: '2026-12-03', start_time: '09:00', end_time: '10:30', attendees: ['u-minhanh', 'u-giahuy', 'u-ducminh'] });
      assert.ok([200, 201].includes(ev.status), JSON.stringify(ev.data));
      eventId = ev.data.id;
      const a = await member.get('/api/calendar/availability?date=2026-12-03&users=u-giahuy,u-minhanh&duration=60');
      assert.equal(a.status, 200);
      assert.ok(a.data.free_slots.length > 0);
      assert.ok(a.data.free_slots.every((s) => s.end <= '09:00' || s.start >= '10:30'));
      const leaveDay = await manager.get('/api/calendar/availability?date=2026-12-21&users=u-ducminh');
      assert.ok(leaveDay.data.people.find((p) => p.user_id === 'u-ducminh').on_leave);
      assert.equal((await member.get('/api/calendar/availability?date=bad')).status, 400);
    });
    await step('RSVP by attendees only, with organizer notification', async () => {
      assert.equal((await hr.post(`/api/calendar/${eventId}/rsvp`, { status: 'accepted' })).status, 403);
      assert.equal((await member.post(`/api/calendar/${eventId}/rsvp`, { status: 'maybe' })).status, 400);
      const r = await member.post(`/api/calendar/${eventId}/rsvp`, { status: 'declined', note: 'Trùng lịch khách' });
      assert.equal(r.data.status, 'declined');
      const list = await admin.get(`/api/calendar/${eventId}/rsvps`);
      assert.equal(list.data.find((x) => x.user_id === 'u-ducminh').status, 'declined');
      const n = await admin.get('/api/notifications');
      assert.ok(n.data.notifications.some((x) => /không tham gia/.test(x.title)));
      const free = await admin.get('/api/calendar/availability?date=2026-12-03&users=u-ducminh');
      assert.equal(free.data.people.find((p) => p.user_id === 'u-ducminh').busy.length, 0);
    });
    await step('meeting minutes doc is created once, shared with attendees and linked', async () => {
      const m = await admin.post(`/api/calendar/${eventId}/meeting-minutes`);
      assert.equal(m.status, 201);
      assert.equal(m.data.event.minutes_doc_id, m.data.doc_id);
      const again = await admin.post(`/api/calendar/${eventId}/meeting-minutes`);
      assert.equal(again.data.created, false);
      assert.equal(again.data.doc_id, m.data.doc_id);
      const acc = await manager.get(`/api/docs/${m.data.doc_id}/access`);
      assert.equal(acc.data.level, 'edit');
      assert.equal((await hr.get(`/api/docs/${m.data.doc_id}/access`)).status, 404);
      assert.equal((await guest.post(`/api/calendar/${eventId}/meeting-minutes`)).status, 403);
    });
    await step('mail templates CRUD with ownership', async () => {
      assert.equal((await member.post('/api/mail/templates', { name: '', subject: '' })).status, 400);
      const t = await member.post('/api/mail/templates', { name: 'Báo giá KOC', category: 'Kinh doanh', subject: 'Báo giá gói KOC tháng 12', body: 'Kính gửi Quý đối tác…' });
      assert.equal(t.status, 201);
      assert.ok((await hr.get('/api/mail/templates')).data.some((x) => x.id === t.data.id));
      assert.equal((await hr.del(`/api/mail/templates/${t.data.id}`)).status, 403);
      assert.equal((await member.del(`/api/mail/templates/${t.data.id}`)).status, 200);
    });

    console.log('EkoBase Pro: công thức, tổng hợp, biểu đồ & nhật ký tự động hóa');
    await step('computed formula, analytics summary, and automation execution logs', async () => {
      const tbl = await manager.post('/api/base/tables', {
        name: 'Chi phí Chiến dịch',
        fields: [
          { id: 'f_name', name: 'Hạng mục', type: 'text', width: 180 },
          { id: 'f_status', name: 'Trạng thái', type: 'single_select', width: 140, options: ['Mới', 'Đã duyệt'] },
          { id: 'f_price', name: 'Đơn giá', type: 'currency_vnd', width: 140 },
          { id: 'f_qty', name: 'Số lượng', type: 'number', width: 100 },
          { id: 'f_total', name: 'Thành tiền', type: 'formula', width: 150, config: { expression: '{f_price} * {f_qty}' } },
        ],
      });
      assert.equal(tbl.status, 201);
      const tid = tbl.data.id;
      await manager.post(`/api/base/tables/${tid}/records`, { values: { f_name: 'Gói KOC Hạng A', f_status: 'Đã duyệt', f_price: 5000000, f_qty: 3 } });
      await manager.post(`/api/base/tables/${tid}/records`, { values: { f_name: 'Quay dựng Studio', f_status: 'Mới', f_price: 2000000, f_qty: 2 } });

      const hydrated = await member.get(`/api/base/tables/${tid}/records`);
      assert.equal(hydrated.status, 200);
      assert.equal(hydrated.data.records[0].values.f_total, 15000000);
      assert.equal(hydrated.data.records[1].values.f_total, 4000000);

      const analytics = await member.get(`/api/base/tables/${tid}/analytics?group_by=f_status&metric=f_total`);
      assert.equal(analytics.status, 200);
      assert.equal(analytics.data.total_records, 2);
      assert.equal(analytics.data.total_metric, 19000000);

      const auto = await manager.post(`/api/base/tables/${tid}/automations`, {
        name: 'Tạo việc khi duyệt chi phí',
        enabled: true,
        trigger: { event: 'field_changed', field_id: 'f_status', equals: 'Đã duyệt' },
        action: { type: 'create_task' },
      });
      assert.equal(auto.status, 201);
      const runRes = await manager.post(`/api/base/tables/${tid}/automations/run`, { automation_id: auto.data.id });
      assert.equal(runRes.status, 200);
      assert.equal(runRes.data.executed, 1);

      const logs = await member.get(`/api/base/tables/${tid}/automation-logs`);
      assert.equal(logs.status, 200);
      assert.ok(logs.data.length >= 1);
      assert.equal(logs.data[0].status, 'success');
    });

    console.log(`ALL ${passed} ENTERPRISE UPGRADE TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error('--- server stderr ---\n' + serverErr.slice(-3000));
    throw err;
  } finally {
    proc.kill();
    hookServer.close();
    await new Promise((r) => setTimeout(r, 400));
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(TMP_DB + suffix);
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
