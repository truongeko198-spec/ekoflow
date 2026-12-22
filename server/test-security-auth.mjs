import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

const TEST_PORT = 3857;
const BASE = `http://localhost:${TEST_PORT}`;
const WS_URL = `ws://localhost:${TEST_PORT}/ws`;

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
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-security-auth-'));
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

  let createdUserId = null;
  let adminToken = null;

  try {
    await waitForHealth();

    // 1. Security Headers & Request-Id
    const healthRes = await fetch(`${BASE}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.ok(healthRes.headers.get('x-request-id'));

    // 2. Login + Cookie + Admin Console RBAC
    const adminLogin = await loginAs('minhanh@ekotech.io.vn');
    assert.equal(adminLogin.status, 200);
    adminToken = adminLogin.body.token;
    const setCookie = adminLogin.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('ekoflow_session='), 'Expected HttpOnly session cookie on login');
    const cookiePair = setCookie.split(';')[0];

    const guestLogin = await loginAs('koc.linh@ekotech.io.vn');
    assert.equal(guestLogin.status, 200);
    const guestToken = guestLogin.body.token;

    // 3. Protected /uploads/:storedName (401 unauth -> 200 Bearer/Cookie)
    const upUnauth = await fetch(`${BASE}/uploads/sample-koc-poster.svg`);
    assert.equal(upUnauth.status, 401);

    const upQueryToken = await fetch(`${BASE}/uploads/sample-koc-poster.svg?token=${encodeURIComponent(adminToken)}`);
    assert.equal(upQueryToken.status, 401, 'a session token in the URL is not accepted');

    const upBearer = await fetch(`${BASE}/uploads/sample-koc-poster.svg`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(upBearer.status, 200);

    const upCookie = await fetch(`${BASE}/uploads/sample-koc-poster.svg`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(upCookie.status, 200);

    // 4. WebSocket Authentication (rejects unauth, accepts valid token)
    await new Promise((resolve, reject) => {
      const unauthWs = new WebSocket(WS_URL);
      const timer = setTimeout(() => reject(new Error('Unauthenticated WS was not closed')), 6000);
      unauthWs.on('open', () => {
        unauthWs.send(JSON.stringify({ type: 'hello', userId: 'u-minhanh' }));
      });
      unauthWs.on('close', (code) => {
        clearTimeout(timer);
        assert.equal(code, 4401);
        resolve();
      });
    });

    await new Promise((resolve, reject) => {
      const authWs = new WebSocket(`${WS_URL}`, { headers: { Authorization: `Bearer ${adminToken}` } });
      const timer = setTimeout(() => reject(new Error('Authenticated WS failed to stay open')), 3000);
      authWs.on('open', () => {
        setTimeout(() => {
          clearTimeout(timer);
          assert.equal(authWs.readyState, WebSocket.OPEN);
          authWs.close();
          resolve();
        }, 250);
      });
      authWs.on('error', reject);
    });

    const hdrAdmin = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const hdrGuest = { Authorization: `Bearer ${guestToken}`, 'Content-Type': 'application/json' };

    // 5. Temp user for password change + brute-force login rate limit (keeps minhanh pristine)
    const tmpEmail = `secqa.${Date.now().toString(36)}@ekotech.io.vn`;
    const createU = await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Security QA', email: tmpEmail, role_key: 'member' }),
    });
    assert.equal(createU.status, 201);
    const createdUser = await createU.json();
    createdUserId = createdUser.id;

    // 8 failed attempts -> 401, 9th -> 429
    for (let i = 0; i < 8; i++) {
      const bad = await loginAs(tmpEmail, 'wrong-pass');
      assert.equal(bad.status, 401);
    }
    const throttled = await loginAs(tmpEmail, 'wrong-pass');
    assert.equal(throttled.status, 429);

    // Different user login + change password + sessions list/revoke + QR login
    const qaEmail2 = `secqa2.${Date.now().toString(36)}@ekotech.io.vn`;
    const qaCreate2 = await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Session QA', email: qaEmail2, role_key: 'member' }),
    }).then((r) => r.json());
    const qaTempPw = qaCreate2.temp_password;
    assert.ok(qaTempPw && qaTempPw !== '123456', 'Expected random temp_password instead of 123456');
    const qaLogin = await loginAs(qaEmail2, qaTempPw);
    assert.equal(qaLogin.status, 200);
    const qaToken1 = qaLogin.body.token;
    const qaLogin2 = await loginAs(qaEmail2, qaTempPw);
    const qaToken2 = qaLogin2.body.token;

    const chgPw = await fetch(`${BASE}/api/auth/change-password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${qaToken1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_password: qaTempPw, new_password: 'NewPass!2026' }),
    });
    assert.equal(chgPw.status, 200);
    // Đổi mật khẩu thu hồi các phiên khác của người dùng (R32 mục 3).
    assert.ok((await chgPw.json()).revoked_sessions >= 1);
    const oldSessionMe = await fetch(`${BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${qaToken2}` },
    });
    assert.equal(oldSessionMe.status, 401);
    const stillCurrent = await fetch(`${BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${qaToken1}` },
    });
    assert.equal(stillCurrent.status, 200);

    const qaLogin3 = await loginAs(qaEmail2, 'NewPass!2026');
    assert.equal(qaLogin3.status, 200);
    const qaToken3 = qaLogin3.body.token;

    const sessionsList = await fetch(`${BASE}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${qaToken1}` },
    }).then((r) => r.json());
    assert.ok(sessionsList.length >= 2);
    const targetPrefix = qaToken3.slice(0, 12);
    assert.ok(sessionsList.some((s) => s.token_prefix === targetPrefix && !s.is_current));
    const revRes = await fetch(`${BASE}/api/auth/sessions/${targetPrefix}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${qaToken1}` },
    });
    assert.equal(revRes.status, 200);

    const checkRevoked = await fetch(`${BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${qaToken3}` },
    });
    assert.equal(checkRevoked.status, 401);

    // QR Login init -> confirm -> status
    const qrInit = await fetch(`${BASE}/api/auth/qr-init`, { method: 'POST' }).then((r) => r.json());
    assert.ok(qrInit.challenge_id);
    const qrConfirm = await fetch(`${BASE}/api/auth/qr-confirm/${qrInit.challenge_id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${qaToken1}` },
    });
    assert.equal(qrConfirm.status, 200);
    const qrStatus = await fetch(`${BASE}/api/auth/qr-status/${qrInit.challenge_id}`).then((r) => r.json());
    assert.equal(qrStatus.status, 'confirmed');
    assert.ok(qrStatus.token);

    // 6. Self Profile Update
    const profRes = await fetch(`${BASE}/api/users/me/profile`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${qaToken1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bio: 'Đang kiểm thử bảo mật Step 1', vibe_text: 'Tập trung' }),
    });
    assert.equal(profRes.status, 200);
    const profBody = await profRes.json();
    assert.equal(profBody.bio, 'Đang kiểm thử bảo mật Step 1');

    // 7. Admin Console API, Dept, Group, Mail Domain, Policy Toggle, Base Views & Automations
    assert.equal((await fetch(`${BASE}/api/admin/console`, { headers: hdrGuest })).status, 403);
    const consoleRes = await fetch(`${BASE}/api/admin/console`, { headers: hdrAdmin });
    assert.equal(consoleRes.status, 200);
    const consoleData = await consoleRes.json();
    assert.equal(consoleData.organization?.name, 'Eko Tech Agency');
    assert.ok(consoleData.departments.length >= 4);
    assert.ok(consoleData.mailDomains.some((d) => d.domain === 'ekotech.io.vn'));

    const deptCreated = await fetch(`${BASE}/api/admin/departments`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Phòng QA Security' }),
    }).then((r) => r.json());
    assert.ok(deptCreated.id);
    assert.equal((await fetch(`${BASE}/api/admin/departments/${deptCreated.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    const domCreated = await fetch(`${BASE}/api/admin/mail-domains`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ domain: 'qa-agency.ekotech.io.vn' }),
    });
    assert.equal(domCreated.status, 201);
    const domObj = await domCreated.json();
    const domVerified = await fetch(`${BASE}/api/admin/mail-domains/${domObj.id}/verify`, { method: 'POST', headers: hdrAdmin }).then((r) => r.json());
    assert.equal(domVerified.status, 'verified');
    assert.equal((await fetch(`${BASE}/api/admin/mail-domains/${domObj.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    // Org policy disables & re-enables demo-switch
    await fetch(`${BASE}/api/admin/organization`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ policies: { allow_demo_switch: false } }),
    });
    const blockedSwitch = await fetch(`${BASE}/api/auth/demo-switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: 'u-thaovy' }),
    });
    assert.equal(blockedSwitch.status, 403);
    await fetch(`${BASE}/api/admin/organization`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ policies: { allow_demo_switch: true } }),
    });

    // Base views & automations CRUD
    const vwRes = await fetch(`${BASE}/api/base/tables/base-koc/views`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'View QA', view_type: 'grid', config: { rowHeight: 'tall' } }),
    });
    assert.equal(vwRes.status, 201);
    const vwObj = await vwRes.json();
    assert.equal((await fetch(`${BASE}/api/base/views/${vwObj.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    const autoRes = await fetch(`${BASE}/api/base/tables/base-koc/automations`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({ name: 'Notify Chat', trigger: { event: 'record_created' }, action: { type: 'chat_message' } }),
    });
    assert.equal(autoRes.status, 201);
    const autoObj = await autoRes.json();
    assert.equal((await fetch(`${BASE}/api/base/automations/${autoObj.id}`, { method: 'DELETE', headers: hdrAdmin })).status, 200);

    // Cleanly disable temp accounts created during QA
    if (createdUserId) {
      await fetch(`${BASE}/api/admin/users/${createdUserId}/role`, {
        method: 'PATCH',
        headers: hdrAdmin,
        body: JSON.stringify({ active: false }),
      });
    }

    console.log('ALL STEP 1 SECURITY, AUTH, WS & ENTERPRISE SCHEMA TESTS PASSED!');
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
