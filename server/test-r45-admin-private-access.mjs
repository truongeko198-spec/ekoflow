import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TEST_PORT = 3949;
const EDIT_PORT = 3950;
let BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r45-admin-${Date.now()}.db`);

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
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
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
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

function startServer(port, dbPath, extraEnv = {}) {
  return spawn(process.execPath, ['server/index.mjs'], {
    cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    env: {
      ...process.env,
      PORT: String(port),
      EKOFLOW_DB_PATH: dbPath,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function auditRows(dbPath, action, targetId) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return targetId
      ? db.prepare('SELECT * FROM audit_logs WHERE action = ? AND target_id = ?').all(action, targetId)
      : db.prepare('SELECT * FROM audit_logs WHERE action = ?').all(action);
  } finally {
    db.close();
  }
}

async function notificationsFor(dbPath, userId, titleLike) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT * FROM notifications WHERE user_id = ? AND title LIKE ?').all(userId, `%${titleLike}%`);
  } finally {
    db.close();
  }
}

async function stop(proc, dbPath) {
  proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    } catch {}
  }
}

async function run() {
  let proc = startServer(TEST_PORT, TMP_DB);
  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const owner = await login('ducminh@ekotech.io.vn');

    const docRes = await owner.http.post('/api/docs', { title: 'Nhật ký riêng R45', visibility: 'private', blocks: [{ id: 'b1', type: 'p', text: 'bí mật' }] });
    assert.equal(docRes.status, 201, JSON.stringify(docRes.data));
    const docId = docRes.data.id;
    const sheetRes = await owner.http.post('/api/sheets', { title: 'Lương riêng R45', visibility: 'private' });
    assert.equal(sheetRes.status, 201);
    const sheetId = sheetRes.data.id;

    await step('1. Admin seeing a private doc in the list leaves one audit row (throttled)', async () => {
      const list = await admin.http.get('/api/docs');
      assert.equal(list.status, 200);
      assert.ok(list.data.some((d) => d.id === docId), 'admin still sees the doc');
      await admin.http.get('/api/docs');
      const rows = await auditRows(TMP_DB, 'doc.admin_private_list');
      assert.equal(rows.length, 1);
      assert.ok(JSON.parse(rows[0].detail_json || rows[0].detail || '{}').ids.includes(docId));
      const ownerList = await owner.http.get('/api/docs');
      assert.ok(ownerList.data.some((d) => d.id === docId));
      assert.equal((await auditRows(TMP_DB, 'doc.admin_private_list')).length, 1, 'owner listing is not logged');
    });

    await step('2. Admin is read-only on private doc and sheet by default', async () => {
      const p1 = await admin.http.patch(`/api/docs/${docId}`, { title: 'đổi' });
      assert.equal(p1.status, 403);
      const p2 = await admin.http.patch(`/api/sheets/${sheetId}`, { title: 'đổi' });
      assert.equal(p2.status, 403);
      assert.equal((await auditRows(TMP_DB, 'doc.admin_private_edit')).length, 0);
    });

    await step('3. Admin opening a private sheet is logged once per hour', async () => {
      const g1 = await admin.http.get(`/api/sheets/${sheetId}`);
      assert.equal(g1.status, 200);
      await admin.http.get(`/api/sheets/${sheetId}`);
      assert.equal((await auditRows(TMP_DB, 'sheet.admin_private_view', sheetId)).length, 1);
      await owner.http.get(`/api/sheets/${sheetId}`);
      assert.equal((await auditRows(TMP_DB, 'sheet.admin_private_view', sheetId)).length, 1);
    });

    await step('4. Shared docs, and private docs shared with the admin, are unchanged and not logged', async () => {
      const orgDoc = await owner.http.post('/api/docs', { title: 'Chung R45', visibility: 'org' });
      assert.equal(orgDoc.status, 201);
      assert.equal((await admin.http.patch(`/api/docs/${orgDoc.data.id}`, { title: 'Chung R45 sửa' })).status, 200);
      const share = await owner.http.put(`/api/docs/${docId}/permissions`, {
        entries: [{ subject_type: 'user', subject_id: admin.user.id, access_level: 'edit' }],
      });
      assert.equal(share.status, 200, JSON.stringify(share.data));
      assert.equal((await admin.http.patch(`/api/docs/${docId}`, { title: 'Được chia sẻ' })).status, 200);
      assert.equal((await auditRows(TMP_DB, 'doc.admin_private_edit')).length, 0);
      assert.equal((await auditRows(TMP_DB, 'doc.admin_private_share')).length, 0);
    });

    await step('5. Admin re-sharing someone else\'s private doc is logged and the owner told', async () => {
      const doc2 = await owner.http.post('/api/docs', { title: 'Riêng 2 R45', visibility: 'private' });
      const share = await admin.http.put(`/api/docs/${doc2.data.id}/permissions`, {
        entries: [{ subject_type: 'user', subject_id: admin.user.id, access_level: 'edit' }],
      });
      assert.equal(share.status, 200);
      assert.equal((await auditRows(TMP_DB, 'doc.admin_private_share', doc2.data.id)).length, 1);
      assert.equal((await notificationsFor(TMP_DB, owner.user.id, 'đổi quyền chia sẻ')).length, 1);
    });
  } finally {
    await stop(proc, TMP_DB);
  }

  const EDIT_DB = TMP_DB.replace('.db', '-edit.db');
  BASE = `http://localhost:${EDIT_PORT}`;
  proc = startServer(EDIT_PORT, EDIT_DB, { EKOFLOW_ADMIN_PRIVATE_ACCESS: 'edit' });
  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const owner = await login('ducminh@ekotech.io.vn');
    await step('6. With EKOFLOW_ADMIN_PRIVATE_ACCESS=edit, admin edits are allowed, logged and the owner told', async () => {
      const doc = await owner.http.post('/api/docs', { title: 'Riêng 3 R45', visibility: 'private' });
      const sheet = await owner.http.post('/api/sheets', { title: 'Riêng 4 R45', visibility: 'private' });
      assert.equal((await admin.http.patch(`/api/docs/${doc.data.id}`, { title: 'Admin sửa' })).status, 200);
      assert.equal((await admin.http.patch(`/api/docs/${doc.data.id}`, { title: 'Admin sửa lần 2' })).status, 200);
      assert.equal((await admin.http.patch(`/api/sheets/${sheet.data.id}`, { title: 'Admin sửa' })).status, 200);
      assert.equal((await auditRows(EDIT_DB, 'doc.admin_private_edit', doc.data.id)).length, 1, 'edits throttled to one row per 10 minutes');
      assert.equal((await auditRows(EDIT_DB, 'sheet.admin_private_edit', sheet.data.id)).length, 1);
      assert.equal((await notificationsFor(EDIT_DB, owner.user.id, 'đã chỉnh sửa')).length, 2);
    });
    console.log(`\nPASS: test-r45-admin-private-access (${passed}/6 steps passed)\n`);
  } finally {
    await stop(proc, EDIT_DB);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
