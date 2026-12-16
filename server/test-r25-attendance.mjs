import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const TEST_PORT = 3925;
const OPS_PORT = 3926;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r25-att-'));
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
  throw new Error('R25 test server failed to become healthy');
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

async function login(email, password = '123456') {
  const c = makeClient();
  const r = await c.post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return { client: makeClient(r.data.token), user: r.data.user, token: r.data.token };
}

async function approveAllSteps(approverClients, approvalId) {
  for (let i = 0; i < 6; i++) {
    const flow = await approverClients[0].get(`/api/approvals/${approvalId}/flow`);
    const row = flow.data?.approval;
    assert.ok(row, `Approval ${approvalId} flow not found: ${JSON.stringify(flow.data)}`);
    if (row.status === 'approved') return row;
    let acted = false;
    for (const c of approverClients) {
      const r = await c.post(`/api/approvals/${approvalId}/step-decide`, { decision: 'approved', comment: 'R25 OK' });
      if (r.status === 200) {
        acted = true;
        if (r.data?.approval?.status === 'approved') return r.data.approval;
        break;
      }
    }
    assert.ok(acted, `No approver could decide ${approvalId} at current step`);
  }
  throw new Error(`Approval ${approvalId} did not complete in 6 steps`);
}

async function run() {
  console.log('[R25] Starting isolated test server...');
  const proc = spawnServer();
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const manager = await login('linhchi@ekotech.io.vn');
    const giahuy = await login('giahuy@ekotech.io.vn');
    const thaovy = await login('thaovy@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    let overnightShiftId = null;
    let customLunchShiftId = null;
    let mainGroupId = null;

    await step('1. Overnight shift (22:00-06:00) metrics & early_grace_minutes', async () => {
      // Without overnight flag, 22:00-06:00 is still rejected (backward compat)
      const bad = await admin.client.post('/api/attendance/shifts', {
        name: 'Bad Non-Overnight',
        start_time: '22:00',
        end_time: '06:00',
      });
      assert.equal(bad.status, 400, 'Expected 400 when start >= end without overnight flag');

      const res = await admin.client.post('/api/attendance/shifts', {
        name: 'Ca Đêm R25',
        start_time: '22:00',
        end_time: '06:00',
        grace_minutes: 10,
        early_grace_minutes: 10,
        lunch_minutes: 0,
        overnight: true,
      });
      assert.equal(res.status, 201, `Create overnight shift failed: ${JSON.stringify(res.data)}`);
      assert.equal(res.data.overnight, true);
      assert.equal(res.data.early_grace_minutes, 10);
      overnightShiftId = res.data.id;

      // Assign overnight shift to ducminh
      const asg = await admin.client.post('/api/attendance/shifts/assign', {
        user_id: member.user.id,
        shift_id: overnightShiftId,
      });
      assert.equal(asg.status, 200);

      // Night 1: check in 22:05, check out 05:55 next day (within 10m grace & early grace)
      const in1 = await member.client.post('/api/checkins/toggle', {
        mode: 'onsite',
        now: '2026-08-10T22:05:00+07:00',
      });
      assert.equal(in1.status, 201);
      assert.equal(in1.data.record.work_date, '2026-08-10');

      const out1 = await member.client.post('/api/checkins/toggle', {
        now: '2026-08-11T05:55:00+07:00',
      });
      assert.equal(out1.status, 200);
      assert.equal(out1.data.action, 'checked_out');
      assert.equal(out1.data.metrics.workDate, '2026-08-10');
      assert.equal(out1.data.metrics.lateMinutes, 0, '22:05 is within 10m grace');
      assert.equal(out1.data.metrics.earlyLeaveMinutes, 0, '05:55 is within 10m early grace');
      assert.ok(out1.data.metrics.workedHours > 7.5 && out1.data.metrics.workedHours < 8.1, `Expected ~7.83h got ${out1.data.metrics.workedHours}`);

      // Night 2: check in 22:00, check out 05:30 -> 30m early minus 10m early grace = 20m
      await member.client.post('/api/checkins/toggle', { mode: 'onsite', now: '2026-08-11T22:00:00+07:00' });
      const out2 = await member.client.post('/api/checkins/toggle', { now: '2026-08-12T05:30:00+07:00' });
      assert.equal(out2.status, 200);
      assert.equal(out2.data.metrics.earlyLeaveMinutes, 20);
      assert.equal(out2.data.metrics.statusTag, 'early');
    });

    await step('2. Stale shift auto-close after shift_end+4h & next toggle opens new shift', async () => {
      // Switch ducminh back to Ca Hành chính (08:30 - 17:30, lunch 60)
      await admin.client.post('/api/attendance/shifts/assign', {
        user_id: member.user.id,
        shift_id: 'shift-standard',
      });

      const cin = await member.client.post('/api/checkins/toggle', {
        mode: 'onsite',
        now: '2026-08-13T08:30:00+07:00',
      });
      assert.equal(cin.status, 201);
      const staleId = cin.data.record.id;

      // Auto-close past 17:30 + 4h = 21:30 -> 2026-08-13T22:00:00+07:00
      const auto = await admin.client.post('/api/attendance/auto-close-stale', {
        now: '2026-08-13T22:00:00+07:00',
      });
      assert.equal(auto.status, 200);
      assert.ok(auto.data.closed >= 1, `Expected closed >= 1, got ${JSON.stringify(auto.data)}`);

      const notifs = await member.client.get('/api/notifications');
      const notifList = Array.isArray(notifs.data) ? notifs.data : notifs.data?.notifications || [];
      assert.ok(
        notifList.some((n) => n.target_id === staleId && /Thiếu check-out/.test(n.title)),
        'User should receive missing checkout notification',
      );

      // Next toggle on 2026-08-14 opens a brand-new shift instead of closing 08-13's stale shift
      const nextIn = await member.client.post('/api/checkins/toggle', {
        mode: 'onsite',
        now: '2026-08-14T08:25:00+07:00',
      });
      assert.equal(nextIn.status, 201);
      assert.equal(nextIn.data.action, 'checked_in');
      assert.equal(nextIn.data.record.work_date, '2026-08-14');

      // Check timesheet for 2026-08 right after clocking in on 08-14: 08-13 is missing_checkout (0h & 0 workDays), 08-14 is active today
      const ts = await admin.client.get(`/api/attendance/timesheet?month=2026-08&now=${encodeURIComponent('2026-08-14T09:00:00+07:00')}`);
      assert.equal(ts.status, 200);
      const row = ts.data.rows.find((r) => r.user.id === member.user.id);
      assert.ok(row, 'ducminh row present');
      assert.equal(row.cells['2026-08-13'].status, 'missing_checkout');
      assert.equal(row.cells['2026-08-13'].workedHours, 0);
      assert.equal(row.summary.missingCheckoutDays, 1);

      // Close 08-14 punch 1 so step 3 runs cleanly on 2026-08-14
      const p1Out = await member.client.post('/api/checkins/toggle', { now: '2026-08-14T10:30:00+07:00' });
      assert.equal(p1Out.status, 200);
    });

    await step('3. Multiple punches in 1 day (3 pairs) aggregated first-in to last-out', async () => {
      // Punch 1 (08:25 - 10:30) was punched in Step 2; add Punch 2 & Punch 3 on 2026-08-14
      await member.client.post('/api/checkins/toggle', { mode: 'onsite', now: '2026-08-14T11:00:00+07:00' });
      await member.client.post('/api/checkins/toggle', { now: '2026-08-14T14:00:00+07:00' });
      await member.client.post('/api/checkins/toggle', { mode: 'onsite', now: '2026-08-14T14:30:00+07:00' });
      await member.client.post('/api/checkins/toggle', { now: '2026-08-14T17:35:00+07:00' });

      const ts = await admin.client.get(`/api/attendance/timesheet?month=2026-08&now=${encodeURIComponent('2026-08-18T18:00:00+07:00')}`);
      const row = ts.data.rows.find((r) => r.user.id === member.user.id);
      const cell = row.cells['2026-08-14'];
      assert.equal(cell.punchCount, 3, 'Expected 3 punches recorded');
      assert.equal(cell.checkIn, '08:25');
      assert.equal(cell.checkOut, '17:35');
      assert.equal(cell.status, 'ontime');
      // 08:25 -> 17:35 = 9h10m (550m) - 60m lunch = 490m = 8.17h
      assert.ok(Math.abs(cell.workedHours - 8.17) < 0.05, `Expected ~8.17h, got ${cell.workedHours}`);
      // Work days = 2026-08-10 (1) + 2026-08-11 (1) + 2026-08-14 (1, counted once!) = 3
      assert.equal(row.summary.workDays, 3, `Multi-punch day should count as 1 workDay, got ${row.summary.workDays}`);
    });

    await step('4. Custom lunch_minutes + Timesheet absent, VN public holiday, leave & group holiday', async () => {
      const shRes = await admin.client.post('/api/attendance/shifts', {
        name: 'Ca Nghỉ Trưa 90p',
        start_time: '08:00',
        end_time: '17:30',
        grace_minutes: 5,
        lunch_minutes: 90,
      });
      assert.equal(shRes.status, 201);
      customLunchShiftId = shRes.data.id;

      // Put thaovy on Ca Nghỉ Trưa 90p and create a group with custom holiday for thaovy/ducminh
      await admin.client.post('/api/attendance/shifts/assign', {
        user_id: thaovy.user.id,
        shift_id: customLunchShiftId,
      });
      const grpRes = await admin.client.post('/api/attendance/groups', {
        name: 'Nhóm R25 Test',
        required_mode: 'custom',
        required_rules: [{ field: 'user', operator: 'contains', values: [member.user.id, thaovy.user.id] }],
        default_shift_id: customLunchShiftId,
        auto_public_holidays: true,
        special_offdays: [{ date: '2026-09-08', reason: 'Ngày thành lập R25' }],
        max_corrections_per_month: 3,
        ot_to_comp_leave: true,
        ot_comp_rate: 1,
      });
      assert.equal(grpRes.status, 201, `Create group failed: ${JSON.stringify(grpRes.data)}`);
      mainGroupId = grpRes.data.id;

      // thaovy checks in 08:00, checks out 17:30 on 2026-09-07 (Mon): 9.5h - 1.5h lunch = 8.0h
      await thaovy.client.post('/api/checkins/toggle', { mode: 'onsite', now: '2026-09-07T08:00:00+07:00' });
      const tvOut = await thaovy.client.post('/api/checkins/toggle', { now: '2026-09-07T17:30:00+07:00' });
      assert.equal(tvOut.status, 200);
      assert.equal(tvOut.data.metrics.workedHours, 8, '9h30 - 90m lunch must equal 8h');

      // thaovy submits and gets approved leave for 2026-09-09
      const lvReq = await thaovy.client.post('/api/approvals/request', {
        workflow_id: 'wf-leave',
        title: 'Nghỉ phép R25 09/09',
        date_range: '2026-09-09',
        reason: 'Việc gia đình R25',
        custom_fields: {
          leave_category: 'Phép năm',
          leave_days: 1,
          start_date: '2026-09-09',
          end_date: '2026-09-09',
        },
      });
      assert.equal(lvReq.status, 201, `Leave create failed: ${JSON.stringify(lvReq.data)}`);
      await approveAllSteps([giahuy.client, manager.client, admin.client], lvReq.data.approval.id);

      const ts = await admin.client.get(`/api/attendance/timesheet?month=2026-09&now=${encodeURIComponent('2026-09-10T18:00:00+07:00')}`);
      assert.equal(ts.status, 200);
      const tvRow = ts.data.rows.find((r) => r.user.id === thaovy.user.id);
      assert.equal(tvRow.cells['2026-09-02'].status, 'holiday', '02/09 VN National Day must be holiday');
      assert.equal(tvRow.cells['2026-09-08'].status, 'holiday', 'Group special_offday 09-08 must be holiday');
      assert.equal(tvRow.cells['2026-09-09'].status, 'leave', 'Approved leave 09-09 must be leave');
      assert.equal(tvRow.cells['2026-09-01'].status, 'absent', 'Unworked past weekday 09-01 must be absent');
      assert.equal(tvRow.cells['2026-09-05'], undefined, 'Weekend 09-05 (Sat) must not be marked absent');
      assert.equal(tvRow.cells['2026-09-07'].workedHours, 8);
      assert.ok(tvRow.summary.holidayDays >= 2);
      assert.ok(tvRow.summary.absentDays >= 1);
      assert.equal(tvRow.summary.leaveDays, 1);
    });

    await step('5. Forgot check-out correction preview + real metric recalculation + monthly quota (3)', async () => {
      // Preview forgot_checkout on 2026-08-13 (shift on group is 08:00-17:30, 90m lunch; 17:00 checkout -> 30m early)
      const prev = await member.client.post('/api/attendance/corrections/preview', {
        work_date: '2026-08-13',
        correction_type: 'forgot_checkout',
        requested_check_out: '17:00',
      });
      assert.equal(prev.status, 200, `Preview failed: ${JSON.stringify(prev.data)}`);
      assert.equal(prev.data.quota.limit, 3);
      assert.equal(prev.data.quota.used, 0);
      assert.equal(prev.data.requested_check_in, '08:30', 'Auto-filled from existing checkin on 08-13');
      assert.ok(prev.data.after.early_leave_minutes > 0, 'Preview must calculate real early_leave_minutes, not 0');

      // Submit & approve #1: forgot_checkout on 2026-08-13 with 08:30 (25m late beyond 5m grace for 08:00 shift!) & 17:00 (30m early)
      const c1 = await member.client.post('/api/attendance/corrections', {
        work_date: '2026-08-13',
        correction_type: 'forgot_checkout',
        requested_check_out: '17:00',
        reason: 'Quên bấm tan ca 13/08',
      });
      assert.equal(c1.status, 201, `Correction 1 failed: ${JSON.stringify(c1.data)}`);
      await approveAllSteps([giahuy.client, manager.client, admin.client], c1.data.approval?.id || c1.data.id);

      const tsAfter = await admin.client.get(`/api/attendance/timesheet?month=2026-08&now=${encodeURIComponent('2026-08-18T18:00:00+07:00')}`);
      const mRow = tsAfter.data.rows.find((r) => r.user.id === member.user.id);
      assert.equal(mRow.cells['2026-08-13'].status, 'early');
      assert.equal(mRow.cells['2026-08-13'].earlyLeaveMinutes, 30, '17:00 on 08:30-17:30 shift must compute 30m early leave');
      assert.ok(mRow.cells['2026-08-13'].workedHours > 0, 'Approved correction must restore real workedHours');

      // Submit & approve #2: late check-in 08:30 on 08:00-17:30 (grace 5m) shift -> real lateMinutes = 25 (NOT 0!)
      const c2 = await member.client.post('/api/attendance/corrections', {
        work_date: '2026-08-17',
        correction_type: 'forgot_checkin',
        requested_check_in: '08:30',
        requested_check_out: '17:30',
        reason: 'Giải trình lần 2',
      });
      assert.equal(c2.status, 201);
      await approveAllSteps([giahuy.client, manager.client, admin.client], c2.data.approval?.id || c2.data.id);
      const tsAfter2 = await admin.client.get(`/api/attendance/timesheet?month=2026-08&now=${encodeURIComponent('2026-08-18T18:00:00+07:00')}`);
      const mRow2 = tsAfter2.data.rows.find((r) => r.user.id === member.user.id);
      assert.equal(mRow2.cells['2026-08-17'].lateMinutes, 25, '08:30 on 08:00 (grace 5) shift must compute 25m late, not 0');
      const c3 = await member.client.post('/api/attendance/corrections', {
        work_date: '2026-08-18',
        correction_type: 'both',
        requested_check_in: '08:05',
        requested_check_out: '17:35',
        reason: 'Giải trình lần 3',
      });
      assert.equal(c3.status, 201);
      const c4 = await member.client.post('/api/attendance/corrections', {
        work_date: '2026-08-19',
        correction_type: 'forgot_checkin',
        requested_check_in: '08:00',
        reason: 'Vượt hạn mức 3 lần/tháng',
      });
      assert.equal(c4.status, 400, `4th correction in month must be rejected, got ${c4.status}: ${JSON.stringify(c4.data)}`);
    });

    await step('6. GPS accuracy > 100m rejected, IP rule verification, & offsite report', async () => {
      const grpList = await admin.client.get('/api/attendance/groups');
      const curGrp = grpList.data.find((g) => g.id === mainGroupId);
      assert.ok(curGrp, 'Current R25 group found');

      const upd = await admin.client.put(`/api/attendance/groups/${mainGroupId}`, {
        ...curGrp,
        gps_enabled: true,
        gps_locations: [{ id: 'loc-1', name: 'VP HCM', lat: 10.7769, lng: 106.7009, radius_m: 150 }],
        ip_rules: ['203.113.10.0/24'],
        allow_offsite: false,
      });
      assert.equal(upd.status, 200, `Update group failed: ${JSON.stringify(upd.data)}`);

      // GPS accuracy 250m > 100m must be rejected 400
      const badAcc = await member.client.post('/api/checkins/toggle', {
        mode: 'onsite',
        gps_lat: 10.7769,
        gps_lng: 106.7009,
        gps_accuracy: 250,
        now: '2026-08-20T08:00:00+07:00',
      });
      assert.equal(badAcc.status, 400, `Expected 400 for accuracy 250m, got ${badAcc.status}: ${JSON.stringify(badAcc.data)}`);

      // Matching office IP rule on web without GPS/Wi-Fi must succeed (not offsite)
      const ipIn = await member.client.post('/api/checkins/toggle', {
        mode: 'onsite',
        client_ip: '203.113.10.42',
        now: '2026-08-20T08:00:00+07:00',
      });
      assert.equal(ipIn.status, 201, `Expected IP check-in 201, got ${ipIn.status}: ${JSON.stringify(ipIn.data)}`);
      assert.equal(ipIn.data.policy.verified_by, 'ip');
      assert.equal(ipIn.data.policy.is_offsite, false);
      await member.client.post('/api/checkins/toggle', { client_ip: '203.113.10.42', now: '2026-08-20T17:30:00+07:00' });

      // Enable allow_offsite -> far GPS with good accuracy succeeds as is_offsite=true and shows in offsite report
      const upd2 = await admin.client.put(`/api/attendance/groups/${mainGroupId}`, { ...upd.data, allow_offsite: true });
      assert.equal(upd2.status, 200);
      const offIn = await member.client.post('/api/checkins/toggle', {
        mode: 'remote',
        gps_lat: 21.0285,
        gps_lng: 105.8542,
        gps_accuracy: 15,
        client_ip: '1.2.3.4',
        note: 'Đi gặp đối tác Hà Nội',
        now: '2026-08-21T08:05:00+07:00',
      });
      assert.equal(offIn.status, 201);
      assert.equal(offIn.data.policy.is_offsite, true);
      await member.client.post('/api/checkins/toggle', {
        gps_lat: 21.0285,
        gps_lng: 105.8542,
        gps_accuracy: 15,
        client_ip: '1.2.3.4',
        now: '2026-08-21T17:30:00+07:00',
      });

      const rep = await admin.client.get('/api/attendance/offsite-report?month=2026-08');
      assert.equal(rep.status, 200);
      assert.ok(rep.data.items.some((i) => i.user_id === member.user.id && i.work_date === '2026-08-21' && i.gps_accuracy === 15));
    });

    await step('7. Multi-org isolation: Org B cannot see Org A users in timesheet or CSV', async () => {
      const reg = await makeClient().post('/api/auth/register', {
        name: 'Org B Admin R25',
        email: 'orgb-r25@example.com',
        password: 'Password123!',
        org_name: 'Beta Org R25',
      });
      assert.equal(reg.status, 201, `Register Org B failed: ${JSON.stringify(reg.data)}`);
      const orgBToken = reg.data.token;
      const orgB = makeClient(orgBToken);

      const tsB = await orgB.get(`/api/attendance/timesheet?month=2026-08&now=${encodeURIComponent('2026-08-24T12:00:00+07:00')}`);
      assert.equal(tsB.status, 200);
      const idsB = new Set(tsB.data.rows.map((r) => r.user.id));
      assert.ok(!idsB.has(member.user.id), 'Org B timesheet must NOT include Org A ducminh');
      assert.ok(!idsB.has(manager.user.id), 'Org B timesheet must NOT include Org A linhchi');
      assert.ok(idsB.has(reg.data.user.id), 'Org B timesheet must include Org B user');

      const csvRes = await fetch(`${BASE}/api/attendance/export/csv?month=2026-11`, {
        headers: { Authorization: `Bearer ${orgBToken}` },
      });
      assert.equal(csvRes.status, 200);
      const csvText = await csvRes.text();
      assert.ok(!csvText.includes('Đức Minh'), 'Org B CSV must NOT leak Org A user names');
      assert.ok(csvText.includes('Org B Admin R25'), 'Org B CSV must contain Org B user');
    });

    await step('8. Configurable leave types + accrual/carryover + OT to Comp leave conversion', async () => {
      const lts = await admin.client.get('/api/attendance/leave-types');
      assert.equal(lts.status, 200);
      const codes = new Set(lts.data.map((t) => t.code));
      for (const c of ['annual', 'sick', 'marriage', 'bereavement', 'unpaid', 'comp']) {
        assert.ok(codes.has(c), `Missing leave type code ${c}`);
      }

      const beforeBals = await member.client.get('/api/attendance/leave-balances');
      const beforeRow = beforeBals.data.find((b) => b.user_id === member.user.id);
      const beforeAnnual = beforeRow?.annual_total || 12;
      const beforeComp = Number(beforeRow?.extra_balances?.comp?.total || 0);

      const acc = await admin.client.post('/api/attendance/leave-balances/accrue', { mode: 'monthly', amount: 1 });
      assert.equal(acc.status, 200);
      assert.ok(acc.data.updated_count >= 1);

      const afterAccBals = await member.client.get('/api/attendance/leave-balances');
      const afterAnnual = afterAccBals.data.find((b) => b.user_id === member.user.id)?.annual_total;
      assert.equal(afterAnnual, beforeAnnual + 1, 'Monthly accrual should increase annual_total by 1');

      // Submit & approve 8h OT for ducminh -> group has ot_to_comp_leave=true, rate=1 -> +1 comp day
      const otReq = await member.client.post('/api/approvals/request', {
        type: 'ot',
        title: 'OT R25 8 giờ cuối tuần',
        reason: 'Triển khai release R25',
        custom_fields: {
          work_date: '2026-08-22',
          ot_hours: 8,
        },
      });
      assert.equal(otReq.status, 201, `OT create failed: ${JSON.stringify(otReq.data)}`);
      await approveAllSteps([giahuy.client, manager.client, admin.client], otReq.data.approval.id);

      const afterOtBals = await member.client.get('/api/attendance/leave-balances');
      const afterComp = Number(afterOtBals.data.find((b) => b.user_id === member.user.id)?.extra_balances?.comp?.total || 0);
      assert.equal(afterComp, beforeComp + 1, `Expected comp_days ${beforeComp + 1}, got ${afterComp}`);
    });

    await step('9. Legacy DB checkins (NULL work_date, default org_id/missing_checkout) display cleanly', async () => {
      const db = new DatabaseSync(TMP_DB);
      db.prepare(
        `INSERT INTO checkins (id, user_id, mode, mood, checked_in_at, checked_out_at, streak_days, work_date, late_minutes, early_leave_minutes, ot_minutes, note, status_tag)
         VALUES (?, ?, 'onsite', '⚡', '2026-10-15T01:30:00.000Z', '2026-10-15T10:30:00.000Z', 1, NULL, 0, 0, 0, 'Legacy DB row', 'ontime')`,
      ).run('chk-legacy-r25', member.user.id);
      db.close();

      const ts = await admin.client.get(`/api/attendance/timesheet?month=2026-10&now=${encodeURIComponent('2026-10-20T18:00:00+07:00')}`);
      assert.equal(ts.status, 200);
      const mRow = ts.data.rows.find((r) => r.user.id === member.user.id);
      assert.ok(mRow.cells['2026-10-15'], 'Legacy row with NULL work_date must render on 2026-10-15 (VN)');
      assert.equal(mRow.cells['2026-10-15'].checkIn, '08:30');
      assert.equal(mRow.cells['2026-10-15'].checkOut, '17:30');
      assert.equal(mRow.cells['2026-10-15'].workedHours, 7.5, '08:30-17:30 minus group shift 90m lunch = 7.5h');

      // Also verify seeded 2026-11 demo checkins render cleanly
      const tsNov = await admin.client.get(`/api/attendance/timesheet?month=2026-11&now=${encodeURIComponent('2026-11-28T18:00:00+07:00')}`);
      assert.equal(tsNov.status, 200);
      const adminNov = tsNov.data.rows.find((r) => r.user.id === admin.user.id);
      assert.ok(adminNov.summary.workDays >= 9, `Seeded 2026-11 checkins must render cleanly, got ${adminNov.summary.workDays}`);
    });

    console.log(`\n[R25] ALL ${passed}/9 TEST SCENARIOS PASSED!`);
  } catch (err) {
    console.error('\n[R25] FAILED:', err);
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
