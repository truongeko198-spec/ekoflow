import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R69: joining a company goes through invitations (code asks an admin, invite-only, email and phone invites).

const TEST_PORT = 3985;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r69-invites-'));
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
  await waitForHealth();

  const orgIds = async (client) => {
    const r = await client.get('/api/orgs');
    const list = Array.isArray(r.data) ? r.data : r.data.organizations || [];
    return list.map((o) => o.id);
  };

  try {
    const founder = await login('thaovy@ekotech.io.vn');
    const created = await founder.post('/api/orgs', { name: 'R69 Invite Co' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const org = created.data.organization;
    const settings = await founder.get('/api/admin/console');
    assert.equal(settings.data.organization.code_join_mode, 'approval');

    await step('1. The company code alone sends a request for an admin to approve', async () => {
      const duc = await login('ducminh@ekotech.io.vn');
      const r = await duc.post('/api/orgs/join', { org_code: org.org_code });
      assert.equal(r.status, 202, JSON.stringify(r.data));
      assert.equal(r.data.pending, true);
      assert.ok(!(await orgIds(duc)).includes(org.id));
      const again = await duc.post('/api/orgs/join', { org_code: org.org_code });
      assert.equal(again.data.request.id, r.data.request.id, 'one pending request per person');
      const list = await founder.get('/api/admin/join-requests');
      const jr = (Array.isArray(list.data) ? list.data : list.data.requests || []).find((x) => x.user_id === 'u-ducminh');
      assert.ok(jr, 'admin sees the request');
      const ok = await founder.post(`/api/admin/join-requests/${jr.id}/decide`, { decision: 'approved' });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.ok((await orgIds(duc)).includes(org.id));
      const twice = await founder.post(`/api/admin/join-requests/${jr.id}/decide`, { decision: 'rejected' });
      assert.equal(twice.status, 409);
    });

    await step('2. Invite-only companies turn the code away', async () => {
      assert.equal((await founder.patch('/api/admin/organization', { code_join_mode: 'invite_only' })).status, 200);
      const lc = await login('linhchi@ekotech.io.vn');
      const r = await lc.post('/api/orgs/join', { org_code: org.org_code });
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'INVITE_ONLY');
      const req = await lc.post('/api/orgs/join-requests', { org_code: org.org_code });
      assert.equal(req.status, 403);
      assert.ok(!(await orgIds(lc)).includes(org.id));
    });

    await step('3. Open companies still let the code in directly', async () => {
      assert.equal((await founder.patch('/api/admin/organization', { code_join_mode: 'open' })).status, 200);
      const lc = await login('linhchi@ekotech.io.vn');
      const r = await lc.post('/api/orgs/join', { org_code: org.org_code });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.ok((await orgIds(lc)).includes(org.id));
      assert.equal((await founder.patch('/api/admin/organization', { code_join_mode: 'invite_only' })).status, 200);
    });

    await step('4. An email invitation shows up for that person, who can accept it once', async () => {
      const inv = await founder.post('/api/admin/invites', { email: 'giahuy@ekotech.io.vn', role_key: 'member' });
      assert.equal(inv.status, 201, JSON.stringify(inv.data));
      assert.equal(inv.data.max_uses, 1);
      const other = await login('minhanh@ekotech.io.vn');
      assert.equal((await other.get('/api/orgs/invites/mine')).data.some((i) => i.id === inv.data.id), false);
      assert.equal((await other.post(`/api/orgs/invites/${inv.data.id}/accept`)).status, 404);
      const gh = await login('giahuy@ekotech.io.vn');
      const notes = await gh.get('/api/notifications');
      const noteList = Array.isArray(notes.data) ? notes.data : notes.data.notifications || notes.data.items || [];
      assert.ok(noteList.some((n) => n.type === 'org_invite' && String(n.title).includes('R69 Invite Co')), 'invitee is notified');
      const mine = await gh.get('/api/orgs/invites/mine');
      assert.ok(mine.data.some((i) => i.id === inv.data.id && i.org_name === 'R69 Invite Co'));
      assert.equal(JSON.stringify(mine.data).includes(inv.data.code), false, 'the code itself stays private');
      const acc = await gh.post(`/api/orgs/invites/${inv.data.id}/accept`);
      assert.equal(acc.status, 200, JSON.stringify(acc.data));
      assert.ok((await orgIds(gh)).includes(org.id));
      assert.equal((await gh.get('/api/orgs/invites/mine')).data.length, 0);
    });

    await step('5. A phone invitation works only for that phone, with its code', async () => {
      const inv = await founder.post('/api/admin/invites', { phone: '0912 345 678' });
      assert.equal(inv.status, 201, JSON.stringify(inv.data));
      assert.equal(inv.data.max_uses, 1);
      assert.ok(inv.data.phone);
      const ma = await login('minhanh@ekotech.io.vn');
      const wrong = await ma.post('/api/orgs/join', { org_code: inv.data.code });
      assert.equal(wrong.status, 403, 'no matching phone on the account');
      assert.equal((await ma.patch('/api/users/me/profile', { phone: '+84912345678' })).status, 200);
      assert.equal((await ma.get('/api/orgs/invites/mine')).data.length, 0, 'phone invites are not listed without the code');
      const ok = await ma.post('/api/orgs/join', { org_code: inv.data.code });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.ok((await orgIds(ma)).includes(org.id));
      const bad = await founder.post('/api/admin/invites', { phone: 'abc' });
      assert.equal(bad.status, 400);
    });

    await step('6. A revoked invitation stops working', async () => {
      const inv = await founder.post('/api/admin/invites', { email: 'koc.linh@ekotech.io.vn' });
      assert.equal(inv.status, 201);
      const rev = await founder.del(`/api/admin/invites/${inv.data.id}`);
      assert.ok(rev.status === 200 || rev.status === 204, JSON.stringify(rev.data));
      const guest = await login('koc.linh@ekotech.io.vn');
      assert.equal((await guest.get('/api/orgs/invites/mine')).data.length, 0);
      assert.equal((await guest.post('/api/orgs/join', { org_code: inv.data.code })).status, 400);
    });

    console.log(`ALL ${passed} R69 ORG INVITE TESTS PASSED!`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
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
