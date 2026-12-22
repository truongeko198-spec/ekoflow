import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

// R56: one company's admin cannot take over or lock a user who also belongs to another company.

const TEST_PORT = 3961;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r56-admin-'));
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
  await waitForHealth();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    // thaovy founds a second company and becomes its admin; ducminh joins it too.
    const founder = await login('thaovy@ekotech.io.vn');
    const created = await founder.post('/api/orgs', { name: 'R56 Side Company' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const sideOrg = created.data.organization;
    assert.equal((await founder.patch('/api/admin/organization', { code_join_mode: 'open' })).status, 200);
    const dual = await login('ducminh@ekotech.io.vn');
    const joined = await dual.post('/api/orgs/join', { org_code: sideOrg.org_code });
    assert.equal(joined.status, 200, JSON.stringify(joined.data));
    // ducminh goes back to EkoTech as their working company
    assert.equal((await dual.post('/api/orgs/switch', { org_id: 'org-ekotech' })).status, 200);

    await step('1. Side-company admin cannot reset the password of a user who also belongs to EkoTech', async () => {
      const r = await founder.post('/api/admin/users/u-ducminh/reset-password', { password: 'hijacked-9876' });
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.equal(r.data.code, 'MULTI_ORG_USER');
      const stillWorks = await makeClient().post('/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: '123456' });
      assert.equal(stillWorks.status, 200, 'old password must still work');
      const hijack = await makeClient().post('/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: 'hijacked-9876' });
      assert.notEqual(hijack.status, 200);
    });

    await step('2. Side-company admin cannot lock the shared account', async () => {
      const r = await founder.patch('/api/admin/users/u-ducminh/role', { active: false });
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.equal((await dual.get('/api/auth/me')).status, 200);
      // a plain role change inside the side company still works
      const role = await founder.patch('/api/admin/users/u-ducminh/role', { role_key: 'manager' });
      assert.equal(role.status, 200, JSON.stringify(role.data));
    });

    await step('3. Side-company admin cannot edit the status of someone outside their company', async () => {
      const r = await founder.patch('/api/users/u-minhanh/vibe', { vibe_text: 'R56 hacked' });
      assert.equal(r.status, 403);
      const ok = await founder.patch('/api/users/u-ducminh/vibe', { vibe_text: 'R56 fine' });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
    });

    await step('4. EkoTech admin is held to the same rule for the founder (now in two companies)', async () => {
      const admin = await login('minhanh@ekotech.io.vn');
      const r = await admin.post('/api/admin/users/u-thaovy/reset-password', {});
      assert.equal(r.status, 409);
      // single-company users can still be reset, with a temporary password
      const single = await admin.post('/api/admin/users/u-linhchi/reset-password', {});
      assert.equal(single.status, 200, JSON.stringify(single.data));
      assert.ok(single.data.temporary_password);
    });

    await step('5. Removing a member takes them out of that company only and moves their active company', async () => {
      // ducminh works inside the side company and is in its starter channels
      assert.equal((await dual.post('/api/orgs/switch', { org_id: sideOrg.id })).status, 200);
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${dual.token}` } });
      const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
      await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
      await sleep(300);
      const r = await founder.del('/api/admin/users/u-ducminh/membership');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const code = await Promise.race([closed, sleep(3000).then(() => 'timeout')]);
      assert.notEqual(code, 'timeout', 'live socket of the removed member should be closed');
      const me = await dual.get('/api/auth/me');
      assert.equal(me.status, 200, 'account stays usable');
      const meUser = me.data.user || me.data;
      assert.equal(meUser.active_org_id, 'org-ekotech');
      const sw = await dual.post('/api/orgs/switch', { org_id: sideOrg.id });
      assert.equal(sw.status, 403, 'no longer a member of the side company');
      const sideAdmins = await founder.get('/api/admin/users');
      if (sideAdmins.status === 200) {
        const list = Array.isArray(sideAdmins.data) ? sideAdmins.data : sideAdmins.data.users || [];
        assert.equal(list.some((u) => u.id === 'u-ducminh'), false, 'removed member is gone from the side company list');
      }
    });

    await step('6. Single-company users are locked, not removed; self and last admin are protected', async () => {
      const admin = await login('minhanh@ekotech.io.vn');
      const r = await admin.del('/api/admin/users/u-giahuy/membership');
      assert.equal(r.status, 409);
      assert.equal(r.data.code, 'SINGLE_ORG_USER');
      assert.equal((await admin.del('/api/admin/users/u-minhanh/membership')).status, 400);
      assert.equal((await founder.del('/api/admin/users/u-thaovy/membership')).status, 400);
    });

    await step('7. Locking a single-company user signs them out right away', async () => {
      const admin = await login('minhanh@ekotech.io.vn');
      const victim = await login('giahuy@ekotech.io.vn');
      assert.equal((await victim.get('/api/auth/me')).status, 200);
      const lock = await admin.patch('/api/admin/users/u-giahuy/role', { active: false });
      assert.equal(lock.status, 200, JSON.stringify(lock.data));
      assert.equal((await victim.get('/api/auth/me')).status, 401);
      const unlock = await admin.patch('/api/admin/users/u-giahuy/role', { active: true });
      assert.equal(unlock.status, 200);
      await login('giahuy@ekotech.io.vn');
    });

    console.log(`ALL ${passed} R56 ADMIN TENANT BOUNDARY TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
