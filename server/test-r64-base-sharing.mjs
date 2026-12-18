import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R64: EkoBase tables can be shared with chosen people, read-only or editable, and stay hidden from everyone else.

const TEST_PORT = 3980;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r64-'));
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

function serverEnv() {
  return { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
}
function startServer() {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: 'd:\\ekoflow', env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = '/api/base/tables';

async function run() {
  const proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const viewer = await login('linhchi@ekotech.io.vn');
    const other = await login('ducminh@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');
    const admin = await login('minhanh@ekotech.io.vn');
    let tableId;
    let secretRecId;
    let lookupTableId;

    await step('1. A new table is open to the company as before, but not to guests', async () => {
      const t = await owner.post(T, { name: 'R64 Hợp đồng KOC' });
      assert.equal(t.status, 201, JSON.stringify(t.data));
      tableId = t.data.id;
      const list = await other.get(T);
      const row = list.data.find((x) => x.id === tableId);
      assert.ok(row, 'member sees company table');
      assert.equal(row.my_access, 'edit');
      const rec = await other.post(`${T}/${tableId}/records`, { values: { f_title: 'Dòng của Đức Minh' } });
      assert.equal(rec.status, 201, JSON.stringify(rec.data));
      const secret = await owner.post(`${T}/${tableId}/records`, { values: { f_title: 'Giá KOC BÍ MẬT ZEBRA64' } });
      assert.equal(secret.status, 201);
      secretRecId = secret.data.id;
      assert.ok(!(await guest.get(T)).data.some((x) => x.id === tableId), 'guest does not see it');
      assert.equal((await guest.get(`${T}/${tableId}/records`)).status, 404);
      // A company table that looks up the first one, made while it was still open.
      const lk = await owner.post(T, {
        name: 'R64 Tra cứu',
        fields: [
          { id: 'f_title', name: 'Tiêu đề', type: 'text' },
          { id: 'f_link', name: 'Liên kết', type: 'text' },
          { id: 'f_lk', name: 'Giá', type: 'lookup', config: { link_field_id: 'f_link', target_table_id: tableId, target_field_id: 'f_title' } },
        ],
      });
      assert.equal(lk.status, 201, JSON.stringify(lk.data));
      lookupTableId = lk.data.id;
      const r = await owner.post(`${T}/${lookupTableId}/records`, { values: { f_title: 'Dòng tra cứu', f_link: secretRecId } });
      assert.equal(r.status, 201);
    });

    await step('2. Owner restricts the table to chosen people; a guest can only be given read access', async () => {
      const r = await owner.put(`${T}/${tableId}/sharing`, {
        visibility: 'restricted',
        members: [
          { user_id: 'u-linhchi', access_level: 'view' },
          { user_id: 'u-guest', access_level: 'edit' },
          { user_id: 'u-thaovy', access_level: 'view' },
        ],
      });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.visibility, 'restricted');
      const byId = Object.fromEntries(r.data.members.map((m) => [m.user_id, m.access_level]));
      assert.equal(byId['u-linhchi'], 'view');
      assert.equal(byId['u-thaovy'], undefined, 'owner is never stored as a member');
      const guestId = Object.keys(byId).find((id) => id !== 'u-linhchi');
      assert.ok(guestId, 'guest stored');
      assert.equal(byId[guestId], 'view');
    });

    await step('3. People left out cannot see, read, export or change the table', async () => {
      assert.ok(!(await other.get(T)).data.some((x) => x.id === tableId));
      assert.equal((await other.get(`${T}/${tableId}/records`)).status, 404);
      assert.equal((await other.get(`${T}/${tableId}/export/csv`)).status, 404);
      assert.equal((await other.get(`${T}/${tableId}/views`)).status, 404);
      assert.equal((await other.get(`/api/base/records/${secretRecId}/history`)).status, 404);
      assert.equal((await other.post(`${T}/${tableId}/records`, { values: { f_title: 'x' } })).status, 404);
      assert.equal((await other.patch(`/api/base/records/${secretRecId}`, { values: { f_title: 'x' } })).status, 404);
      assert.equal((await other.patch(`${T}/${tableId}`, { name: 'hijack' })).status, 404);
      assert.equal((await other.get(`${T}/${tableId}/sharing`)).status, 404);
      const s = await other.get(`/api/search?q=${encodeURIComponent('ZEBRA64')}`);
      assert.equal(s.status, 200);
      assert.ok(!s.data.results.some((x) => x.table_id === tableId), `hidden in search: ${JSON.stringify(s.data.results)}`);
    });

    await step('4. Read-only people and guests can read but not change; only owner and admin manage sharing', async () => {
      for (const who of [viewer, guest]) {
        const rec = await who.get(`${T}/${tableId}/records`);
        assert.equal(rec.status, 200, JSON.stringify(rec.data));
        assert.equal(rec.data.table.my_access, 'view');
        assert.ok(rec.data.records.some((x) => x.id === secretRecId));
        assert.notEqual((await who.post(`${T}/${tableId}/records`, { values: { f_title: 'x' } })).status, 201);
        assert.notEqual((await who.patch(`/api/base/records/${secretRecId}`, { values: { f_title: 'x' } })).status, 200);
        assert.notEqual((await who.del(`/api/base/records/${secretRecId}`)).status, 200);
      }
      assert.equal((await viewer.post(`${T}/${tableId}/views`, { name: 'R64 view' })).status, 403);
      assert.equal((await viewer.get(`${T}/${tableId}/sharing`)).status, 403);
      assert.equal((await viewer.put(`${T}/${tableId}/sharing`, { visibility: 'org' })).status, 403);
      const adm = await admin.get(`${T}/${tableId}/sharing`);
      assert.equal(adm.status, 200, JSON.stringify(adm.data));
      assert.equal((await admin.get(`${T}/${tableId}/records`)).status, 200);
      const s = await viewer.get(`/api/search?q=${encodeURIComponent('ZEBRA64')}`);
      assert.ok(s.data.results.some((x) => x.table_id === tableId), 'shared person finds it in search');
    });

    await step('5. Lookups never show values from a table the reader cannot open', async () => {
      const mine = await owner.get(`${T}/${lookupTableId}/records`);
      assert.equal(mine.status, 200);
      assert.equal(mine.data.records[0].values.f_lk, 'Giá KOC BÍ MẬT ZEBRA64');
      const theirs = await other.get(`${T}/${lookupTableId}/records`);
      assert.equal(theirs.status, 200);
      assert.equal(theirs.data.records[0].values.f_lk || '', '');
      const bad = await other.post(T, {
        name: 'R64 lén',
        fields: [{ id: 'f_lk', name: 'Lén', type: 'lookup', config: { link_field_id: 'f_title', target_table_id: tableId } }],
      });
      assert.equal(bad.status, 400);
      const outsider = await makeClient().post('/api/auth/register', {
        name: 'R64 Outsider', email: 'r64@outside-co.vn', password: 'password123', company_name: 'R64 Outside Co',
      });
      assert.equal(outsider.status, 201, JSON.stringify(outsider.data));
      const out = makeClient(outsider.data.token);
      const cross = await out.post(T, {
        name: 'R64 cross',
        fields: [{ id: 'f_lk', name: 'X', type: 'lookup', config: { link_field_id: 'f_title', target_table_id: lookupTableId } }],
      });
      assert.equal(cross.status, 400);
      const share = await owner.put(`${T}/${tableId}/sharing`, { members: [{ user_id: outsider.data.user.id, access_level: 'view' }] });
      assert.equal(share.status, 400, 'cannot share with people outside the company');
    });

    await step('6. A company-wide read-only table still lets chosen people edit', async () => {
      let r = await owner.put(`${T}/${tableId}/sharing`, { visibility: 'org', org_access: 'view', members: [] });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const rec = await other.get(`${T}/${tableId}/records`);
      assert.equal(rec.status, 200);
      assert.equal(rec.data.table.my_access, 'view');
      assert.equal((await other.post(`${T}/${tableId}/records`, { values: { f_title: 'x' } })).status, 403);
      assert.ok(!(await guest.get(T)).data.some((x) => x.id === tableId), 'guest removed from members loses access');
      r = await owner.put(`${T}/${tableId}/sharing`, { members: [{ user_id: 'u-ducminh', access_level: 'edit' }] });
      assert.equal(r.status, 200);
      assert.equal((await other.post(`${T}/${tableId}/records`, { values: { f_title: 'Được sửa' } })).status, 201);
    });

    console.log(`ALL ${passed} R64 BASE SHARING TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    proc.kill();
    await sleep(400);
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
