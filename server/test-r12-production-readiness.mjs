import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3891;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r12-clean-'));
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
  throw new Error('Test server failed to start');
}

function makeClient(token) {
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

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_CLEAN_START: '1',
      EKOFLOW_ADMIN_PASSWORD: 'ekotech2026',
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: 'pipe',
  });

  try {
    await waitForHealth();
    let admin;

    await step('Clean Mode auth providers flags clean_mode=true', async () => {
      const r = await makeClient().get('/api/auth/providers');
      assert.equal(r.status, 200);
      assert.equal(r.data.clean_mode, true);
    });

    await step('Clean Mode logs in default admin trantruong@ekotech.io.vn', async () => {
      const r = await makeClient().post('/api/auth/login', {
        email: 'trantruong@ekotech.io.vn',
        password: 'ekotech2026',
      });
      assert.equal(r.status, 200);
      assert.ok(r.data.token);
      assert.equal(r.data.user.role_key, 'admin');
      admin = makeClient(r.data.token);
    });

    await step('Clean Mode bootstrap has zero demo tasks/docs/emails/users', async () => {
      const b = await admin.get('/api/bootstrap');
      assert.equal(b.status, 200);
      assert.equal(b.data.organization.name, 'EKOTECH AGENCY');
      assert.equal(b.data.users.length, 1);
      assert.equal(b.data.tasks.length, 0);
      assert.equal(b.data.docs.length, 0);
      assert.equal(b.data.approvals.length, 0);
      assert.equal(b.data.checkins.length, 0);
      assert.equal(b.data.unreadMailCount, 0);

      const mails = await admin.get('/api/mail?folder=inbox');
      assert.equal(mails.status, 200);
      assert.equal((mails.data.emails || []).length, 0);
    });

    await step('Shift full CRUD (POST, PUT, DELETE + protect last shift)', async () => {
      const list1 = await admin.get('/api/attendance/shifts');
      assert.equal(list1.status, 200);
      assert.equal(list1.data.shifts.length, 1);
      const baseShift = list1.data.shifts[0];

      // Cannot delete last remaining shift
      const delLast = await admin.del(`/api/attendance/shifts/${baseShift.id}`);
      assert.equal(delLast.status, 400);

      // Create shift
      const created = await admin.post('/api/attendance/shifts', {
        name: 'Ca Tối Support',
        start_time: '13:30',
        end_time: '21:30',
        grace_minutes: 15,
        lunch_minutes: 45,
        is_flexible: false,
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.name, 'Ca Tối Support');

      // Update shift
      const updated = await admin.put(`/api/attendance/shifts/${created.data.id}`, {
        name: 'Ca Chiều KOC',
        start_time: '14:00',
        end_time: '22:00',
        grace_minutes: 5,
        lunch_minutes: 30,
        is_flexible: true,
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.data.name, 'Ca Chiều KOC');
      assert.equal(updated.data.start_time, '14:00');
      assert.equal(updated.data.is_flexible, true);

      // Delete shift
      const deleted = await admin.del(`/api/attendance/shifts/${created.data.id}`);
      assert.equal(deleted.status, 200);
      assert.equal(deleted.data.ok, true);
    });

    await step('Attendance Group strict GPS & Wi-Fi BSSID check-in enforcement', async () => {
      const grpRes = await admin.get('/api/attendance/groups');
      assert.equal(grpRes.status, 200);
      assert.ok(grpRes.data.length >= 1);
      const hq = grpRes.data[0];

      // Update HQ group to strict mode (allow_offsite=false, GPS + Wi-Fi)
      const putRes = await admin.put(`/api/attendance/groups/${hq.id}`, {
        ...hq,
        gps_enabled: true,
        gps_locations: [
          {
            id: 'loc-hq',
            name: 'EKOTECH HQ',
            address: '5D Quốc Lộ 1A, TP.HCM',
            lat: 10.8428,
            lng: 106.6256,
            radius_m: 200,
          },
        ],
        wifi_enabled: true,
        wifi_bssids: [{ id: 'w1', ssid: 'EkoTech-5G', bssid: 'AA:BB:CC:DD:EE:11' }],
        allow_offsite: false,
      });
      assert.equal(putRes.status, 200);

      // 1. Far GPS -> blocked 400
      const failChk = await admin.post('/api/checkins/toggle', {
        mode: 'onsite',
        gps_lat: 10.9,
        gps_lng: 106.7,
      });
      assert.equal(failChk.status, 400);

      // 2. Inside GPS radius -> 201 checked_in
      const okGps = await admin.post('/api/checkins/toggle', {
        mode: 'onsite',
        gps_lat: 10.8429,
        gps_lng: 106.6257,
      });
      assert.equal(okGps.status, 201);
      assert.equal(okGps.data.action, 'checked_in');
      assert.equal(okGps.data.policy.is_offsite, false);

      // 3. Check-out via matching Wi-Fi BSSID -> 200 checked_out
      const okWifiOut = await admin.post('/api/checkins/toggle', {
        mode: 'onsite',
        wifi_bssid: 'aa:bb:cc:dd:ee:11',
      });
      assert.equal(okWifiOut.status, 200);
      assert.equal(okWifiOut.data.action, 'checked_out');
    });

    await step('Multi-platform Health, Network Info & Capacitor CORS preflight', async () => {
      const anonHealth = await makeClient().get('/api/health');
      assert.equal(anonHealth.status, 200);
      assert.deepEqual(anonHealth.data, { ok: true, service: 'ekoflow-v2' });

      const h = await admin.get('/api/health');
      assert.equal(h.status, 200);
      assert.equal(h.data.ok, true);
      assert.equal(h.data.version, '3.1.0');
      assert.equal(h.data.clean_mode, true);
      assert.equal(h.data.db, 'ok');
      assert.ok(h.data.disk);

      const anonNet = await makeClient().get('/api/system/network-info');
      assert.equal(anonNet.status, 401);
      assert.equal(anonNet.data.lan_urls, undefined);

      const net = await admin.get('/api/system/network-info');
      assert.equal(net.status, 200);
      assert.equal(net.data.port, TEST_PORT);
      assert.ok(Array.isArray(net.data.lan_urls));
      assert.equal(typeof net.data.hostname, 'string');

      for (const origin of ['capacitor://localhost', 'https://localhost']) {
        const pre = await fetch(`${BASE}/api/auth/providers`, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'Authorization, Content-Type',
          },
        });
        assert.ok(pre.status === 200 || pre.status === 204, `Expected 200/204 preflight for ${origin}`);
        assert.equal(pre.headers.get('access-control-allow-origin'), origin);
        assert.equal(pre.headers.get('access-control-allow-credentials'), 'true');
      }
    });

    console.log(`\nALL R12 PRODUCTION READINESS TESTS PASSED (${passed} assertions)`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
