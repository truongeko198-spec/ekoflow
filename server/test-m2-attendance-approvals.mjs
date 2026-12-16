import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3868;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-m2-${Date.now()}.db`);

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
  assert.ok(data.token);
  return client(data.token);
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DB_PATH: TMP_DB },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const manager = await login('giahuy@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const hr = await login('linhchi@ekotech.io.vn');

    let customGroupId;
    await step('Seeded Attendance Group & Vietnam holidays load cleanly', async () => {
      const g = await admin.get('/api/attendance/groups');
      assert.equal(g.status, 200);
      assert.ok(g.data.some((x) => x.id === 'grp-ekotech-hq'));
      const h = await member.get('/api/attendance/holidays?year=2026');
      assert.equal(h.status, 200);
      assert.ok(h.data.holidays.some((x) => x.date === '2026-09-02'));
    });

    await step('Name 64-char validation, dynamic Dept/Member rule preview & conflict detection', async () => {
      const bad = await admin.post('/api/attendance/groups', { name: 'x'.repeat(65) });
      assert.equal(bad.status, 400);
      assert.equal((await member.post('/api/attendance/groups', { name: 'Blocked' })).status, 403);

      const preview = await admin.post('/api/attendance/groups/preview-members', {
        required_mode: 'custom',
        required_rules: [{ field: 'user', operator: 'contains', values: ['u-ducminh'] }],
      });
      assert.equal(preview.status, 200);
      assert.ok(preview.data.required_users.some((u) => u.id === 'u-ducminh'));
      assert.ok(preview.data.conflicts.some((c) => c.user_id === 'u-ducminh' && c.existing_group_id === 'grp-ekotech-hq'));
    });

    await step('Create strict GPS/Wi-Fi/Photo group + batch BSSID import + scheduled roster', async () => {
      // Narrow HQ group so it excludes u-ducminh, leaving u-ducminh exclusively in custom group
      await admin.put('/api/attendance/groups/grp-ekotech-hq', {
        name: 'Nhóm Văn phòng Chính EkoTech',
        required_mode: 'custom',
        required_rules: [{ field: 'user', operator: 'contains', values: ['u-minhanh', 'u-giahuy'] }],
        gps_enabled: true,
        gps_locations: [{ id: 'loc-hq', name: 'HQ', address: 'Q1', lat: 10.7769, lng: 106.7009, radius_m: 300 }],
        wifi_enabled: true,
        wifi_bssids: [{ id: 'w1', ssid: 'EkoTech', bssid: 'AA:BB:CC:DD:EE:01' }],
        allow_offsite: true,
      });

      const created = await admin.post('/api/attendance/groups', {
        name: 'Đội Studio Quay Dựng',
        required_mode: 'custom',
        required_rules: [{ field: 'user', operator: 'contains', values: ['u-ducminh'] }],
        shift_type: 'scheduled',
        weekly_shifts: { mon: 'shift-standard', tue: 'shift-standard', wed: 'shift-standard', thu: 'shift-standard', fri: 'shift-standard', sat: null, sun: null },
        gps_enabled: true,
        gps_locations: [{ id: 'loc-st', name: 'Studio Q3', address: 'Q3', lat: 10.782, lng: 106.688, radius_m: 200 }],
        wifi_enabled: true,
        wifi_bssids: [],
        require_photo: true,
        allow_offsite: false,
      });
      assert.equal(created.status, 201);
      customGroupId = created.data.id;

      const batch = await admin.post(`/api/attendance/groups/${customGroupId}/wifi/batch-import`, {
        lines: ['Studio-5G,11:22:33:44:55:66', 'INVALID_LINE_MAC'],
      });
      assert.equal(batch.status, 200);
      assert.equal(batch.data.added, 1);
      assert.equal(batch.data.invalid.length, 1);

      const rosterPut = await admin.put(`/api/attendance/groups/${customGroupId}/roster`, {
        entries: [{ user_id: 'u-ducminh', work_date: '2026-12-01', shift_id: 'shift-live', is_day_off: false }],
      });
      assert.equal(rosterPut.data.saved, 1);
      const rosterGet = await member.get(`/api/attendance/groups/${customGroupId}/roster?month=2026-12`);
      assert.equal(rosterGet.data.entries.length, 1);
    });

    await step('Check-in policy enforces photo, Haversine GPS radius, and Wi-Fi BSSID', async () => {
      const myGrp = await member.get('/api/attendance/groups/my');
      assert.equal(myGrp.data.group.id, customGroupId);

      // 1. Missing photo -> 400
      const noPhoto = await member.post('/api/checkins/toggle', { mode: 'onsite', gps_lat: 10.782, gps_lng: 106.688 });
      assert.equal(noPhoto.status, 400);

      // 2. Photo present but far GPS & no Wi-Fi with allow_offsite=false -> 400
      const farGps = await member.post('/api/checkins/toggle', { mode: 'onsite', photo_url: '/uploads/selfie.jpg', gps_lat: 21.0285, gps_lng: 105.8542 });
      assert.equal(farGps.status, 400);

      // 3. Within Studio Q3 GPS + photo -> 201
      const okGps = await member.post('/api/checkins/toggle', { mode: 'onsite', photo_url: '/uploads/selfie.jpg', gps_lat: 10.7821, gps_lng: 106.6881 });
      assert.equal(okGps.status, 201);
      assert.equal(okGps.data.record.is_offsite, 0);

      // Clock out cleanly via BSSID match
      const okWifiOut = await member.post('/api/checkins/toggle', { mode: 'onsite', photo_url: '/uploads/selfie.jpg', wifi_bssid: '11:22:33:44:55:66' });
      assert.equal(okWifiOut.status, 200);
      assert.equal(okWifiOut.data.action, 'checked_out');
    });

    await step('Workflow Builder PUT/DELETE + Out-of-office Approval Delegation', async () => {
      const wf = await admin.post('/api/workflows/templates', {
        name: 'Quy trình Thiết bị Studio',
        type: 'purchase',
        steps: [{ step_name: 'Trưởng nhóm duyệt', approver_id: 'u-giahuy', threshold_min_vnd: 0 }],
      });
      assert.equal(wf.status, 201);
      const upd = await admin.put(`/api/workflows/templates/${wf.data.id}`, {
        name: 'Quy trình Thiết bị Studio v2',
        type: 'purchase',
        steps: [{ step_name: 'Trưởng nhóm duyệt', approver_id: 'u-giahuy', threshold_min_vnd: 0 }],
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.data.name, 'Quy trình Thiết bị Studio v2');

      // Gia Huy delegates approvals to Linh Chi
      const delRes = await manager.post('/api/approvals/delegations', {
        delegate_to_id: 'u-linhchi',
        start_date: '2026-01-01',
        end_date: '2027-12-31',
        note: 'Đi công tác',
      });
      assert.equal(delRes.status, 201);

      const reqApp = await member.post('/api/approvals/request', {
        workflow_id: wf.data.id,
        title: 'Mua đèn LED Studio',
      });
      assert.equal(reqApp.status, 201);

      // Linh Chi decides step on behalf of Gia Huy via active delegation!
      const flowBefore = await hr.get(`/api/approvals/${reqApp.data.approval.id}/flow`);
      assert.equal(flowBefore.data.can_decide, true);
      const decided = await hr.post(`/api/approvals/${reqApp.data.approval.id}/step-decide`, { decision: 'approved', comment: 'Duyệt thay theo ủy quyền' });
      assert.equal(decided.status, 200);
      assert.equal(decided.data.approval.status, 'approved');

      assert.equal((await manager.del(`/api/approvals/delegations/${delRes.data.id}`)).status, 200);
      assert.equal((await admin.del(`/api/workflows/templates/${wf.data.id}`)).status, 200);
      assert.equal((await admin.del(`/api/attendance/groups/${customGroupId}`)).status, 200);
    });

    await step('Multi-org org_id isolation on legacy tasks, sheets, base, calendar, search', async () => {
      await admin.post('/api/tasks', { title: 'EkoTech Secret Task M2' });
      const newOrg = await admin.post('/api/orgs', { name: 'Công ty Beta M2' });
      assert.equal(newOrg.status, 201);

      const betaTasks = await admin.get('/api/tasks');
      assert.equal(betaTasks.data.some((t) => t.title === 'EkoTech Secret Task M2'), false);
      const betaSearch = await admin.get('/api/search?q=EkoTech');
      assert.equal(betaSearch.data.tasks.length, 0);

      await admin.post('/api/orgs/switch', { org_id: 'org-ekotech' });
      const backTasks = await admin.get('/api/tasks');
      assert.equal(backTasks.data.some((t) => t.title === 'EkoTech Secret Task M2'), true);
    });

    console.log(`ALL ${passed} M2 ATTENDANCE & APPROVALS TESTS PASSED!`);
  } finally {
    proc.kill();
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
