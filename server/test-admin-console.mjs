import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3858;
const BASE = `http://localhost:${TEST_PORT}`;

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function loginAs(email, password = '123456') {
  return fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  }).then((r) => r.json());
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-admin-console-'));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 100),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: tmpDir,
      EKOFLOW_DB_PATH: path.join(tmpDir, 'ekoflow.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const member = await loginAs('ducminh@ekotech.io.vn');
    const guest = await loginAs('koc.linh@ekotech.io.vn');

    const hdrAdmin = { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' };
    const hdrMember = { Authorization: `Bearer ${member.token}` };
    const hdrGuest = { Authorization: `Bearer ${guest.token}` };

    // 1. RBAC blocks Member & Guest from /api/admin/console
    assert.equal((await fetch(`${BASE}/api/admin/console`, { headers: hdrMember })).status, 403);
    assert.equal((await fetch(`${BASE}/api/admin/console`, { headers: hdrGuest })).status, 403);

    // 2. Admin Console full payload verification
    const consoleRes = await fetch(`${BASE}/api/admin/console`, { headers: hdrAdmin });
    assert.equal(consoleRes.status, 200);
    const data = await consoleRes.json();
    assert.equal(data.organization?.name, 'Eko Tech Agency');
    assert.equal(data.organization?.org_code, 'EKO-8842-VN');
    assert.ok(Array.isArray(data.departments) && data.departments.length >= 4);
    assert.ok(Array.isArray(data.userGroups) && data.userGroups.length >= 2);
    assert.ok(Array.isArray(data.activitySeries) && data.activitySeries.length === 7);
    assert.ok(data.mailDomains.some((d) => d.domain === 'ekotech.io.vn' && d.is_primary));

    // 3. Department CRUD
    const dept = await fetch(`${BASE}/api/admin/departments`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Phòng Sáng tạo Video', parent_id: 'dept-bod' }),
    }).then((r) => r.json());
    assert.ok(dept.id);
    const deptPatch = await fetch(`${BASE}/api/admin/departments/${dept.id}`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Phòng Studio Video' }),
    }).then((r) => r.json());
    assert.equal(deptPatch.name, 'Phòng Studio Video');
    assert.equal((await fetch(`${BASE}/api/admin/departments/${dept.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    // 4. User Group CRUD + Member assignment
    const grp = await fetch(`${BASE}/api/admin/groups`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Nhóm QA Admin Console', member_ids: ['u-minhanh'] }),
    }).then((r) => r.json());
    assert.ok(grp.id);
    const grpUpd = await fetch(`${BASE}/api/admin/groups/${grp.id}/members`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ member_ids: ['u-minhanh', 'u-thaovy'] }),
    }).then((r) => r.json());
    assert.equal(grpUpd.member_ids.length, 2);
    assert.equal((await fetch(`${BASE}/api/admin/groups/${grp.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    // 5. Mail Domain Lifecycle
    const dom = await fetch(`${BASE}/api/admin/mail-domains`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ domain: 'step3-console.ekotech.io.vn' }),
    }).then((r) => r.json());
    assert.equal(dom.status, 'pending');
    const domVer = await fetch(`${BASE}/api/admin/mail-domains/${dom.id}/verify`, { method: 'POST', headers: hdrAdmin }).then((r) => r.json());
    assert.equal(domVer.status, 'verified');
    assert.equal(domVer.mx_verified, true);
    assert.equal((await fetch(`${BASE}/api/admin/mail-domains/${dom.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    // 6. Admin reset password on temp user
    const tmpEmail = `admqa.${Date.now().toString(36)}@ekotech.io.vn`;
    const tmpU = await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Admin QA User', email: tmpEmail, role_key: 'member' }),
    }).then((r) => r.json());
    const rst = await fetch(`${BASE}/api/admin/users/${tmpU.id}/reset-password`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ password: 'TempReset!2026', must_change_password: true }),
    });
    assert.equal(rst.status, 200);
    const tmpLogin = await loginAs(tmpEmail, 'TempReset!2026');
    assert.equal(tmpLogin.user.must_change_password, true);
    await fetch(`${BASE}/api/admin/users/${tmpU.id}/role`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ active: false }),
    });

    console.log('ALL STEP 3 ENTERPRISE ADMIN CONSOLE TESTS PASSED!');
  } finally {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.kill('SIGTERM'); } catch { resolve(); }
    });
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
