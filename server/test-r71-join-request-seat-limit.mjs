import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R71: Admin join-request approval enforces org max_users seat cap (402 SEAT_LIMIT_EXCEEDED) and succeeds after upgrading seats.

const TEST_PORT = 3987;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r71-seats-'));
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
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

const orgIds = async (client) => {
  const r = await client.get('/api/orgs');
  const list = Array.isArray(r.data) ? r.data : r.data.organizations || [];
  return list.map((o) => o.id);
};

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

  try {
    const founder = await login('thaovy@ekotech.io.vn');
    const created = await founder.post('/api/orgs', { name: 'R71 Seat Cap Co' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const org = created.data.organization;
    assert.equal(org.max_users, 15);
    const settings = await founder.get('/api/admin/console');
    assert.equal(settings.status, 200);
    assert.equal(settings.data.organization.code_join_mode, 'approval');

    let jrId = null;
    let outsiderClient = null;

    await step('1. Outsider submits join request and stays pending until approved', async () => {
      const reg = await makeClient().post('/api/auth/register', {
        name: 'R71 Applicant',
        email: 'applicant.r71@example.com',
        password: 'Password123',
        company_name: 'Applicant Co',
      });
      assert.equal(reg.status, 201, JSON.stringify(reg.data));
      outsiderClient = makeClient(reg.data.token);

      const joinRes = await outsiderClient.post('/api/orgs/join', { org_code: org.org_code });
      assert.equal(joinRes.status, 202, JSON.stringify(joinRes.data));
      assert.equal(joinRes.data.pending, true);
      jrId = joinRes.data.request?.id;
      assert.ok(jrId, 'join request id returned');
    });

    await step('2. Founder fills all 15 free seats (members #2..#15)', async () => {
      for (let i = 2; i <= 15; i++) {
        const addRes = await founder.post('/api/admin/users', {
          name: `Seat Member ${i}`,
          email: `seat${i}.r71@example.com`,
          role_key: 'member',
        });
        assert.equal(addRes.status, 201, `Seat #${i} add failed: ${JSON.stringify(addRes.data)}`);
      }
      const consoleRes = await founder.get('/api/admin/console');
      assert.equal(consoleRes.status, 200);
      const activeCount = (consoleRes.data.users || []).filter((u) => u.active && u.id !== 'u-ekobot').length;
      assert.equal(activeCount, 15);
    });

    await step('3. Approving join request when full returns 402 SEAT_LIMIT_EXCEEDED and keeps request pending', async () => {
      const decideRes = await founder.post(`/api/admin/join-requests/${jrId}/decide`, {
        decision: 'approved',
        role_key: 'member',
      });
      assert.equal(decideRes.status, 402, JSON.stringify(decideRes.data));
      assert.equal(decideRes.data.code, 'SEAT_LIMIT_EXCEEDED');

      const listRes = await founder.get('/api/admin/join-requests');
      assert.equal(listRes.status, 200);
      const pending = (listRes.data || []).find((r) => r.id === jrId);
      assert.ok(pending, 'join request still exists');
      assert.equal(pending.status, 'pending');
      assert.equal((await orgIds(outsiderClient)).includes(org.id), false, 'outsider not yet member');
    });

    await step('4. After upgrading plan to 20 seats, approving the same join request succeeds (200)', async () => {
      const upg = await founder.post('/api/billing/checkout/card', {
        seats: 20,
        billing_cycle: 'annual',
        cardholder_name: 'FOUNDER R71',
        card_number: '4111111111111111',
        exp_month: '12',
        exp_year: '2028',
        cvc: '123',
      });
      assert.equal(upg.status, 200, JSON.stringify(upg.data));
      assert.equal(upg.data.max_users, 20);

      const decideOk = await founder.post(`/api/admin/join-requests/${jrId}/decide`, {
        decision: 'approved',
        role_key: 'member',
      });
      assert.equal(decideOk.status, 200, JSON.stringify(decideOk.data));
      assert.equal(decideOk.data.request?.status, 'approved');
      assert.ok((await orgIds(outsiderClient)).includes(org.id), 'outsider joined org after seat upgrade');
    });

    console.log(`ALL ${passed} R71 JOIN REQUEST SEAT LIMIT TESTS PASSED!`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
