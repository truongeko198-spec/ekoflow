import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

const TEST_PORT = 3897;
const OPS_PORT = 3898;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r24-approvals-'));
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
  throw new Error('R24 test server failed to become healthy');
}

function spawnServer() {
  return spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(OPS_PORT),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_TEST_CLOCK: '1',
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
    return { status: r.status, data, headers: r.headers };
  };
  return {
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    const waiters = [];
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      } catch {}
    });
    ws.on('open', () => {
      resolve({
        ws,
        events,
        waitFor: (pred, timeoutMs = 3000, label = 'WS event') => {
          const hit = events.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`Timeout waiting for ${label}`));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        close: () => ws.close(),
      });
    });
    ws.on('error', reject);
  });
}

async function login(email) {
  const c = makeClient();
  const r = await c.post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return { client: makeClient(r.data.token), user: r.data.user, token: r.data.token };
}

async function run() {
  console.log('[R24] Starting server 1 to initialize schema & test startup migration...');
  let proc = spawnServer();
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d.toString()));
  proc.stderr.on('data', (d) => (logs += d.toString()));

  try {
    await waitForHealth();
    // Stop server 1 and inject an orphaned legacy pending approval without approval_steps
    await stopServer(proc);
    proc = null;

    const directDb = new DatabaseSync(TMP_DB);
    directDb
      .prepare(
        `INSERT INTO approvals (id, org_id, type, title, requester_id, amount_vnd, date_range, reason, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'app-legacy-orphan',
        'org-ekotech',
        'expense',
        'Legacy Pending Expense Without Steps',
        'u-ducminh',
        12000000,
        '',
        'Old pending request before R24',
        'pending',
        new Date().toISOString(),
      );
    directDb.close();

    // Start server 2 to verify startup migration + all R24 tests
    proc = spawnServer();
    proc.stdout.on('data', (d) => (logs += d.toString()));
    proc.stderr.on('data', (d) => (logs += d.toString()));
    await waitForHealth();

    const admin = await login('minhanh@ekotech.io.vn'); // u-minhanh (admin)
    const manager = await login('giahuy@ekotech.io.vn'); // u-giahuy (manager)
    const thaovy = await login('thaovy@ekotech.io.vn'); // u-thaovy (manager)
    const member = await login('ducminh@ekotech.io.vn'); // u-ducminh (member)
    const hr = await login('linhchi@ekotech.io.vn'); // u-linhchi (member HR)

    await step('T1: Legacy routes delegate to workflow engine & startup migration backfills pending DB rows', async () => {
      // Migrated legacy orphan must have steps and be approvable sequentially (no step-skipping)
      const orphanFlow = await member.client.get('/api/approvals/app-legacy-orphan/flow');
      assert.equal(orphanFlow.status, 200);
      assert.ok(orphanFlow.data.steps.length >= 2, 'Migrated orphan expense >=10M should have >=2 steps');
      assert.equal(orphanFlow.data.approval.total_steps, 2);

      // Admin cannot skip step 1 on orphan
      const skipTry = await admin.client.patch('/api/approvals/app-legacy-orphan/decide', { status: 'approved' });
      assert.equal(skipTry.status, 403);

      // Step 1 manager approves via legacy PATCH, step 2 admin approves via legacy PATCH
      const o1 = await manager.client.patch('/api/approvals/app-legacy-orphan/decide', { status: 'approved' });
      assert.equal(o1.status, 200);
      assert.equal(o1.data.status, 'pending');
      assert.equal(o1.data.current_step, 2);
      const o2 = await admin.client.patch('/api/approvals/app-legacy-orphan/decide', { status: 'approved' });
      assert.equal(o2.status, 200);
      assert.equal(o2.data.status, 'approved');

      // New request via legacy POST /api/approvals runs through engine & blocks self-approval
      const legCreate = await manager.client.post('/api/approvals', {
        type: 'expense',
        title: 'Legacy Endpoint Tier Check',
        amount_vnd: 15000000,
        reason: 'Must route through 2 steps',
        channel_id: '',
      });
      assert.equal(legCreate.status, 201);
      assert.ok(legCreate.data.id);
      // Since requester is u-giahuy, step 1 (u-giahuy) was auto-skipped by workflowEngine leaving admin step 1
      assert.equal(legCreate.data.steps.length, 1);
      assert.equal(legCreate.data.steps[0].approver_id, 'u-minhanh');

      // Manager cannot self-approve own legacy request
      const selfTry = await manager.client.patch(`/api/approvals/${legCreate.data.id}/decide`, { status: 'approved' });
      assert.equal(selfTry.status, 403);
    });

    await step('T2: Admin cannot self-approve or silently decide another step; explicit admin_override requires reason & logs audit', async () => {
      // Admin creates a request -> workflow skips minhanh, leaving giahuy (manager)
      const admReq = await admin.client.post('/api/approvals/request', {
        workflow_id: 'wf-expense-tier',
        title: 'Admin Own Expense Request',
        amount_vnd: 5000000,
        custom_fields: { cost_center: 'BOD-01', payment_method: 'Chuyển khoản công ty' },
      });
      assert.equal(admReq.status, 201);
      const admAppId = admReq.data.approval.id;
      assert.equal(admReq.data.steps[0].approver_id, 'u-giahuy');

      // Admin CANNOT self-approve (even with admin_override!)
      const self1 = await admin.client.post(`/api/approvals/${admAppId}/step-decide`, { decision: 'approved' });
      assert.equal(self1.status, 403);
      const self2 = await admin.client.post(`/api/approvals/${admAppId}/step-decide`, {
        decision: 'approved',
        admin_override: true,
        comment: 'Self override attempt',
      });
      assert.equal(self2.status, 403);

      // Member creates a 2-step request (step 1 giahuy, step 2 minhanh)
      const memReq = await member.client.post('/api/approvals/request', {
        workflow_id: 'wf-expense-tier',
        title: 'Override Audit Test Expense',
        amount_vnd: 15000000,
        custom_fields: { cost_center: 'DESIGN-1', payment_method: 'Chuyển khoản công ty' },
      });
      assert.equal(memReq.status, 201);
      const memAppId = memReq.data.approval.id;

      // Admin CANNOT silently decide step 1 owned by giahuy
      const silentTry = await admin.client.post(`/api/approvals/${memAppId}/step-decide`, { decision: 'approved' });
      assert.equal(silentTry.status, 403);

      // Admin override WITHOUT comment fails 400
      const noReasonTry = await admin.client.post(`/api/approvals/${memAppId}/step-decide`, {
        decision: 'approved',
        admin_override: true,
        comment: '   ',
      });
      assert.equal(noReasonTry.status, 400);

      // Admin override WITH mandatory reason succeeds & writes timeline + audit
      const okOverride = await admin.client.post(`/api/approvals/${memAppId}/step-decide`, {
        decision: 'approved',
        admin_override: true,
        comment: 'Trưởng nhóm đi công tác xa, duyệt gấp',
      });
      assert.equal(okOverride.status, 200);
      assert.equal(okOverride.data.approval.current_step, 2);
      assert.equal(okOverride.data.steps[0].override_by, 'u-minhanh');
      assert.ok(
        okOverride.data.comments.some((c) => c.content.includes('[Admin Override]') && c.content.includes('duyệt gấp')),
      );

      const dbCheck = new DatabaseSync(TMP_DB);
      const auditRow = dbCheck
        .prepare("SELECT * FROM audit_logs WHERE action = 'approval.admin_override' AND target_id = ?")
        .get(memAppId);
      dbCheck.close();
      assert.ok(auditRow, 'Audit log must record approval.admin_override');
    });

    await step('T3: Delegation works on BOTH approver_role steps and approver_id steps (and blocks expired delegations)', async () => {
      // Create a custom workflow with Step 1 = approver_role 'manager' (no fixed approver_id), Step 2 = approver_id 'u-thaovy'
      const wfRes = await admin.client.post('/api/workflows/templates', {
        name: 'Delegation Role + User Flow',
        type: 'expense',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'nd-role', type: 'approver', label: 'Quản lý theo vai trò', approver_role: 'manager', approver_id: null, multi_mode: 'or', sla_hours: 12 },
            { id: 'nd-usr', type: 'approver', label: 'Thảo Vy duyệt cuối', approver_id: 'u-thaovy', approver_role: null, multi_mode: 'or', sla_hours: 12 },
          ],
        },
      });
      assert.equal(wfRes.status, 201);
      const wfId = wfRes.data.id;

      const todayVn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
      // Expired delegation from giahuy -> ducminh (should NOT grant access)
      const expDel = await manager.client.post('/api/approvals/delegations', {
        delegate_to_id: 'u-ducminh',
        start_date: '2025-01-01',
        end_date: '2025-01-05',
        note: 'Expired test',
      });
      assert.equal(expDel.status, 201);

      const req1 = await hr.client.post('/api/approvals/request', {
        workflow_id: wfId,
        title: 'Delegation Test Request',
        amount_vnd: 3000000,
      });
      assert.equal(req1.status, 201);
      const appId = req1.data.approval.id;

      // Ducminh with expired delegation must be rejected (403)
      const expTry = await member.client.post(`/api/approvals/${appId}/step-decide`, { decision: 'approved' });
      assert.equal(expTry.status, 403);

      // Active delegation: giahuy (role manager) -> ducminh (member), and thaovy (approver_id) -> linhchi? No, requester is linhchi so thaovy -> ducminh!
      const actDelRole = await manager.client.post('/api/approvals/delegations', {
        delegate_to_id: 'u-ducminh',
        start_date: todayVn,
        end_date: todayVn,
        note: 'Ủy quyền theo role manager',
      });
      assert.equal(actDelRole.status, 201);

      const actDelUser = await thaovy.client.post('/api/approvals/delegations', {
        delegate_to_id: 'u-ducminh',
        start_date: todayVn,
        end_date: todayVn,
        note: 'Ủy quyền theo user thaovy',
      });
      assert.equal(actDelUser.status, 201);

      // Now ducminh approves Step 1 via role delegation!
      const step1Ok = await member.client.post(`/api/approvals/${appId}/step-decide`, {
        decision: 'approved',
        comment: 'Duyệt thay theo ủy quyền role manager',
      });
      assert.equal(step1Ok.status, 200);
      assert.equal(step1Ok.data.approval.current_step, 2);

      // And ducminh approves Step 2 via user delegation!
      const step2Ok = await member.client.post(`/api/approvals/${appId}/step-decide`, {
        decision: 'approved',
        comment: 'Duyệt thay Thảo Vy',
      });
      assert.equal(step2Ok.status, 200);
      assert.equal(step2Ok.data.approval.status, 'approved');

      // Clean up active delegations so subsequent tests stay clean
      await manager.client.del(`/api/approvals/delegations/${actDelRole.data.id}`);
      await thaovy.client.del(`/api/approvals/delegations/${actDelUser.data.id}`);
    });

    await step('T4: Parallel AND requires all approvers while Parallel OR advances on first approval', async () => {
      const wfParallel = await admin.client.post('/api/workflows/templates', {
        name: 'Parallel AND + OR Flow',
        type: 'expense',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'nd-and', type: 'approver', label: 'Đồng thuận 2 Quản lý', approver_ids: ['u-giahuy', 'u-thaovy'], multi_mode: 'and', sla_hours: 24 },
            { id: 'nd-or', type: 'approver', label: '1 trong 2 duyệt cuối', approver_ids: ['u-linhchi', 'u-minhanh'], multi_mode: 'or', sla_hours: 24 },
          ],
        },
      });
      assert.equal(wfParallel.status, 201);

      const reqP = await member.client.post('/api/approvals/request', {
        workflow_id: wfParallel.data.id,
        title: 'Parallel Approval Request',
        amount_vnd: 9000000,
      });
      assert.equal(reqP.status, 201);
      const appId = reqP.data.approval.id;
      assert.equal(reqP.data.approval.total_steps, 2, 'Two logical stages even though 4 step rows');
      assert.equal(reqP.data.steps.length, 4);

      // Step 1 (AND): 1st approver (giahuy) approves -> step 1 MUST remain pending!
      const firstVote = await manager.client.post(`/api/approvals/${appId}/step-decide`, {
        decision: 'approved',
        comment: 'Gia Huy đồng ý',
      });
      assert.equal(firstVote.status, 200);
      assert.equal(firstVote.data.approval.status, 'pending');
      assert.equal(firstVote.data.approval.current_step, 1, 'AND step cannot advance after only 1 of 2 approvers');

      // Duplicate vote by giahuy should fail 403 because his row is already approved
      const dupVote = await manager.client.post(`/api/approvals/${appId}/step-decide`, { decision: 'approved' });
      assert.equal(dupVote.status, 403);

      // 2nd approver (thaovy) approves -> stage advances to step 2!
      const secondVote = await thaovy.client.post(`/api/approvals/${appId}/step-decide`, {
        decision: 'approved',
        comment: 'Thảo Vy đồng ý',
      });
      assert.equal(secondVote.status, 200);
      assert.equal(secondVote.data.approval.status, 'pending');
      assert.equal(secondVote.data.approval.current_step, 2);

      // Step 2 (OR): 1st approver (hr linhchi) approves -> finishes immediately & skips minhanh row!
      const orVote = await hr.client.post(`/api/approvals/${appId}/step-decide`, {
        decision: 'approved',
        comment: 'HR xác nhận xong',
      });
      assert.equal(orVote.status, 200);
      assert.equal(orVote.data.approval.status, 'approved');
      const skippedRow = orVote.data.steps.find((s) => s.step_order === 2 && s.approver_id === 'u-minhanh');
      assert.equal(skippedRow?.status, 'skipped');
    });

    await step('T5: SLA overdue check notifies approvers + bot chat at 1x SLA and requester at 2x SLA', async () => {
      const wfSla = await admin.client.post('/api/workflows/templates', {
        name: 'SLA 2h Flow',
        type: 'expense',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'nd-sla', type: 'approver', label: 'Duyệt nhanh 2h', approver_id: 'u-giahuy', multi_mode: 'or', sla_hours: 2 },
          ],
        },
      });
      assert.equal(wfSla.status, 201);

      const reqSla = await member.client.post('/api/approvals/request', {
        workflow_id: wfSla.data.id,
        title: 'SLA Timing Test Request',
        amount_vnd: 2500000,
        channel_id: 'ch-general',
        now: '2026-12-03T01:00:00.000Z',
      });
      assert.equal(reqSla.status, 201);
      assert.equal(reqSla.data.steps[0].due_at, '2026-12-03T03:00:00.000Z');

      // Before 1x SLA -> no warnings
      const chk0 = await admin.client.post('/api/approvals/check-sla', { now: '2026-12-03T02:00:00.000Z' });
      assert.equal(chk0.status, 200);
      assert.equal(chk0.data.warned, 0);
      assert.equal(chk0.data.escalated, 0);

      // After 1x SLA (3h) -> warned=1, manager notified, bot message posted
      const chk1 = await admin.client.post('/api/approvals/check-sla', { now: '2026-12-03T03:15:00.000Z' });
      assert.equal(chk1.status, 200);
      assert.equal(chk1.data.warned, 1);
      assert.equal(chk1.data.escalated, 0);

      const mgrNotifs = await manager.client.get('/api/notifications');
      assert.ok(mgrNotifs.data.notifications.some((n) => n.title.includes('SLA') && n.title.includes('SLA Timing Test Request')));
      const msgs = await member.client.get('/api/channels/ch-general/messages');
      assert.ok(Array.isArray(msgs.data));
      assert.ok(msgs.data.some((m) => m.sender_id === 'u-ekobot' && m.content.includes('SLA Timing Test Request')));

      // Idempotent before 2x SLA
      const chk1b = await admin.client.post('/api/approvals/check-sla', { now: '2026-12-03T04:00:00.000Z' });
      assert.equal(chk1b.data.warned, 0);
      assert.equal(chk1b.data.escalated, 0);

      // After 2x SLA (5h = 01:00 + 4h) -> escalated=1, requester notified
      const chk2 = await admin.client.post('/api/approvals/check-sla', { now: '2026-12-03T05:15:00.000Z' });
      assert.equal(chk2.status, 200);
      assert.equal(chk2.data.escalated, 1);
      const reqNotifs = await member.client.get('/api/notifications');
      assert.ok(reqNotifs.data.notifications.some((n) => n.title.includes('2x SLA') && n.title.includes('SLA Timing Test Request')));
    });

    await step('T6: Resubmit allows editing fields/amount & re-evaluates workflow branches', async () => {
      // Submit under 10M -> 1 step (giahuy only)
      const reqRes = await member.client.post('/api/approvals/request', {
        workflow_id: 'wf-expense-tier',
        title: 'Chi phí ban đầu 5tr',
        amount_vnd: 5000000,
        custom_fields: { cost_center: 'MKT-01', payment_method: 'Chuyển khoản công ty' },
      });
      assert.equal(reqRes.status, 201);
      assert.equal(reqRes.data.steps.length, 1);
      const appId = reqRes.data.approval.id;

      // Return to requester
      const ret = await manager.client.post(`/api/approvals/${appId}/step-decide`, {
        decision: 'returned',
        comment: 'Cần cập nhật lại ngân sách lên 15tr',
      });
      assert.equal(ret.status, 200);
      assert.equal(ret.data.approval.status, 'returned');

      // Resubmit with 15M -> should re-evaluate branch to 2 steps!
      const resub = await member.client.post(`/api/approvals/${appId}/resubmit`, {
        title: 'Chi phí cập nhật 15tr',
        amount_vnd: 15000000,
        custom_fields: { cost_center: 'MKT-02', payment_method: 'Chuyển khoản công ty' },
        comment: 'Đã cập nhật giá trị mới',
      });
      assert.equal(resub.status, 200);
      assert.equal(resub.data.approval.status, 'pending');
      assert.equal(resub.data.approval.title, 'Chi phí cập nhật 15tr');
      assert.equal(resub.data.approval.amount_vnd, 15000000);
      assert.equal(resub.data.approval.total_steps, 2);
      assert.equal(resub.data.steps.length, 2);
    });

    let approvedMultiLeaveId = '';
    await step('T7: Multi-day leave skips weekends, 0.5-day leave creates half-shift, and transaction re-checks leave balance', async () => {
      // Check ducminh balance before
      const balBeforeRes = await member.client.get('/api/attendance/leave-balances');
      const usedBefore = balBeforeRes.data[0].annual_used;

      // 3 calendar days Thu 2026-12-03 .. Sat 2026-12-05 (Sat is day off -> 2 working days)
      const leaveReq = await member.client.post('/api/approvals/request', {
        workflow_id: 'wf-leave',
        title: 'Nghỉ phép dài ngày T12',
        date_range: '2026-12-03 → 2026-12-05',
        reason: 'Về quê',
        custom_fields: {
          leave_category: 'Phép năm',
          leave_days: 3,
          start_date: '2026-12-03',
          end_date: '2026-12-05',
        },
      });
      assert.equal(leaveReq.status, 201);
      approvedMultiLeaveId = leaveReq.data.approval.id;

      await manager.client.post(`/api/approvals/${approvedMultiLeaveId}/step-decide`, { decision: 'approved' });
      const finalLeave = await hr.client.post(`/api/approvals/${approvedMultiLeaveId}/step-decide`, { decision: 'approved' });
      assert.equal(finalLeave.status, 200);
      assert.equal(finalLeave.data.approval.status, 'approved');
      assert.equal(finalLeave.data.approval.applied_effects.leave_deducted_days, 2);
      assert.deepEqual(finalLeave.data.approval.applied_effects.working_dates, ['2026-12-03', '2026-12-04']);

      const balAfterRes = await member.client.get('/api/attendance/leave-balances');
      assert.equal(balAfterRes.data[0].annual_used, usedBefore + 2, 'Should deduct 2 working days, not 3 calendar days');

      const sheetRes = await member.client.get('/api/attendance/timesheet?month=2026-12');
      const memRow = sheetRes.data.rows.find((r) => r.user.id === 'u-ducminh');
      assert.equal(memRow.cells['2026-12-03']?.status, 'leave');
      assert.equal(memRow.cells['2026-12-04']?.status, 'leave');
      assert.equal(memRow.cells['2026-12-05'], undefined, 'Saturday should NOT receive a leave checkin');

      // Half-day leave (0.5 morning) for thaovy
      const halfReq = await thaovy.client.post('/api/approvals/request', {
        workflow_id: 'wf-leave',
        title: 'Nghỉ nửa ngày sáng',
        date_range: '2026-12-08',
        custom_fields: {
          leave_category: 'Phép năm',
          leave_days: 0.5,
          start_date: '2026-12-08',
          end_date: '2026-12-08',
          half_day_session: 'morning',
        },
      });
      assert.equal(halfReq.status, 201);
      await manager.client.post(`/api/approvals/${halfReq.data.approval.id}/step-decide`, { decision: 'approved' });
      const halfDone = await hr.client.post(`/api/approvals/${halfReq.data.approval.id}/step-decide`, { decision: 'approved' });
      assert.equal(halfDone.status, 200);
      assert.equal(halfDone.data.approval.applied_effects.leave_deducted_days, 0.5);

      const sheetHalf = await thaovy.client.get('/api/attendance/timesheet?month=2026-12');
      const vyRow = sheetHalf.data.rows.find((r) => r.user.id === 'u-thaovy');
      assert.equal(vyRow.cells['2026-12-08']?.status, 'leave');
      assert.equal(vyRow.cells['2026-12-08']?.checkOut, '12:00');
      assert.equal(vyRow.summary.leaveDays, 0.5);

      // Final-approval transaction balance re-check
      const raceReq = await thaovy.client.post('/api/approvals/request', {
        workflow_id: 'wf-leave',
        title: 'Race Leave Balance Check',
        date_range: '2026-12-10 → 2026-12-11',
        custom_fields: { leave_category: 'Phép năm', leave_days: 2, start_date: '2026-12-10', end_date: '2026-12-11' },
      });
      assert.equal(raceReq.status, 201);
      await manager.client.post(`/api/approvals/${raceReq.data.approval.id}/step-decide`, { decision: 'approved' });
      // Admin lowers thaovy's annual_total to 1 (used is 0.5 -> remaining 0.5 < 2)
      const adj = await admin.client.patch('/api/attendance/leave-balances/u-thaovy', { annual_total: 1, year: 2026 });
      assert.equal(adj.status, 200);
      // Final step tries to approve -> must reject 400 and leave approval pending!
      const raceFinal = await hr.client.post(`/api/approvals/${raceReq.data.approval.id}/step-decide`, { decision: 'approved' });
      assert.equal(raceFinal.status, 400);
      const raceCheck = await thaovy.client.get(`/api/approvals/${raceReq.data.approval.id}/flow`);
      assert.equal(raceCheck.data.approval.status, 'pending', 'Transaction must roll back status to pending');
    });

    await step('T8: Revoke approved leave runs 1-step cancel approval & restores balance + deletes leave checkins', async () => {
      const balBefore = (await member.client.get('/api/attendance/leave-balances')).data[0].annual_used;

      const reqCancel = await member.client.post(`/api/approvals/${approvedMultiLeaveId}/request-cancel`, {
        reason: 'Hủy phép để chạy sự kiện 12.12',
      });
      assert.equal(reqCancel.status, 200);
      assert.equal(reqCancel.data.approval.status, 'cancel_pending');

      // Last approver (u-linhchi) approves cancellation
      const appCancel = await hr.client.post(`/api/approvals/${approvedMultiLeaveId}/step-decide`, {
        decision: 'approved',
        comment: 'Đồng ý hủy phép',
      });
      assert.equal(appCancel.status, 200);
      assert.equal(appCancel.data.approval.status, 'cancelled');

      const balAfter = (await member.client.get('/api/attendance/leave-balances')).data[0].annual_used;
      assert.equal(balAfter, balBefore - 2, 'Leave balance must be refunded after cancel approval');

      const sheetAfter = await member.client.get('/api/attendance/timesheet?month=2026-12');
      const memRow = sheetAfter.data.rows.find((r) => r.user.id === 'u-ducminh');
      for (const d of ['2026-12-03', '2026-12-04']) {
        const cell = memRow.cells[d];
        assert.notEqual(cell?.status, 'leave', `Checkin ${d} must no longer be leave`);
        if (cell) {
          assert.equal(cell.status, 'absent', `Past workday ${d} with deleted checkin shows absent`);
          assert.equal(cell.punchCount, 0);
        }
      }
      assert.equal(memRow.summary.leaveDays, 0, 'Leave days summary must return to 0 after cancel');

      const inspectDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const leftover = inspectDb
          .prepare(
            "SELECT COUNT(*) as c FROM checkins WHERE user_id = 'u-ducminh' AND mode = 'leave' AND (checked_in_at LIKE '2026-12-03%' OR checked_in_at LIKE '2026-12-04%')",
          )
          .get();
        assert.equal(leftover.c, 0, 'Checkins 2026-12-03 & 2026-12-04 must be deleted from DB');
      } finally {
        inspectDb.close();
      }
    });

    await step('T9: Add-sign inserts approver before & after current step with reason logged in timeline', async () => {
      const reqAs = await member.client.post('/api/approvals/request', {
        workflow_id: 'wf-expense-tier',
        title: 'Add-Sign Flow Test',
        amount_vnd: 15000000,
        custom_fields: { cost_center: 'R24', payment_method: 'Chuyển khoản công ty' },
      });
      assert.equal(reqAs.status, 201);
      const appId = reqAs.data.approval.id;

      // Missing reason rejected 400
      const badAs = await manager.client.post(`/api/approvals/${appId}/add-sign`, {
        user_id: 'u-thaovy',
        position: 'before',
        reason: '',
      });
      assert.equal(badAs.status, 400);

      // giahuy adds thaovy BEFORE himself
      const beforeRes = await manager.client.post(`/api/approvals/${appId}/add-sign`, {
        user_id: 'u-thaovy',
        position: 'before',
        reason: 'Cần KOC Lead xác nhận ngân sách trước',
      });
      assert.equal(beforeRes.status, 200);
      assert.equal(beforeRes.data.approval.total_steps, 3);
      assert.equal(beforeRes.data.approval.current_step, 1);
      assert.equal(beforeRes.data.steps[0].approver_id, 'u-thaovy');
      assert.equal(beforeRes.data.steps[1].approver_id, 'u-giahuy');
      assert.ok(beforeRes.data.comments.some((c) => c.content.includes('[Add-Sign]') && c.content.includes('KOC Lead')));

      // thaovy approves -> now step 2 (giahuy)
      const vyOk = await thaovy.client.post(`/api/approvals/${appId}/step-decide`, { decision: 'approved' });
      assert.equal(vyOk.status, 200);
      assert.equal(vyOk.data.approval.current_step, 2);

      // giahuy adds linhchi AFTER himself
      const afterRes = await manager.client.post(`/api/approvals/${appId}/add-sign`, {
        user_id: 'u-linhchi',
        position: 'after',
        reason: 'Kế toán kiểm tra hóa đơn',
      });
      assert.equal(afterRes.status, 200);
      assert.equal(afterRes.data.approval.total_steps, 4);
      assert.equal(afterRes.data.steps[2].approver_id, 'u-linhchi');
      assert.equal(afterRes.data.steps[3].approver_id, 'u-minhanh');
    });

    await step('T10: Chat approval card emits WS message:created & updates via message:updated on decision', async () => {
      const wsMgr = await connectWs(manager.token);
      const wsAdm = await connectWs(admin.token);
      try {
        const reqChat = await member.client.post('/api/approvals/request', {
          workflow_id: 'wf-expense-tier',
          title: 'Chat Card Live Sync Test',
          amount_vnd: 12000000,
          channel_id: 'ch-general',
          custom_fields: { cost_center: 'CHAT-1', payment_method: 'Chuyển khoản công ty' },
        });
        assert.equal(reqChat.status, 201);
        const appId = reqChat.data.approval.id;

        const createdEvt = await wsMgr.waitFor(
          (e) => e.type === 'message:created' && e.payload?.card_type === 'approval' && e.payload?.card_payload?.approvalId === appId,
          3000,
          'approval card message:created',
        );
        assert.deepEqual(createdEvt.payload.card_payload.currentApproverIds, ['u-giahuy']);
        assert.equal(createdEvt.payload.card_payload.status, 'pending');

        const step1 = await manager.client.post(`/api/approvals/${appId}/step-decide`, { decision: 'approved' });
        assert.equal(step1.status, 200);

        const updatedEvt = await wsAdm.waitFor(
          (e) =>
            e.type === 'message:updated' &&
            e.payload?.card_payload?.approvalId === appId &&
            e.payload?.card_payload?.currentStep === 2,
          3000,
          'approval card message:updated',
        );
        assert.deepEqual(updatedEvt.payload.card_payload.currentApproverIds, ['u-minhanh']);
        assert.equal(updatedEvt.payload.card_payload.status, 'pending');
      } finally {
        wsMgr.close();
        wsAdm.close();
      }
    });

    console.log(`\nALL R24 UNIFIED APPROVAL ENGINE TESTS PASSED! (${passed}/10)`);
  } catch (err) {
    console.error('\nR24 TEST FAILURE:', err);
    console.error('Server logs:\n', logs);
    process.exitCode = 1;
  } finally {
    await stopServer(proc);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run();
