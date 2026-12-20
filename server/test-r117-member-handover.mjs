import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R117: an admin hands a departing member's work over to a colleague.

const TEST_PORT = 4039;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r117-handover-'));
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

  try {
    const admin = await login('minhanh@ekotech.io.vn');
    const leaver = await login('giahuy@ekotech.io.vn');
    const successor = await login('linhchi@ekotech.io.vn');

    const openTask = await leaver.post('/api/tasks', { title: 'R117 việc đang làm', assignee_id: 'u-giahuy' });
    assert.equal(openTask.status, 201, JSON.stringify(openTask.data));
    const sharedTask = await leaver.post('/api/tasks', { title: 'R117 việc chung', assignee_ids: ['u-giahuy', 'u-ducminh'] });
    assert.equal(sharedTask.status, 201, JSON.stringify(sharedTask.data));
    const doneTask = await leaver.post('/api/tasks', { title: 'R117 việc đã xong', assignee_id: 'u-giahuy', status: 'done' });
    assert.equal(doneTask.status, 201, JSON.stringify(doneTask.data));
    const doc = await leaver.post('/api/docs', { title: 'R117 tài liệu' });
    assert.equal(doc.status, 201, JSON.stringify(doc.data));
    const sheet = await leaver.post('/api/sheets', { title: 'R117 bảng tính' });
    assert.equal(sheet.status, 201, JSON.stringify(sheet.data));
    const group = await leaver.post('/api/channels', { name: 'R117 Nhóm', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(group.status, 201, JSON.stringify(group.data));

    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(TMP_DB);
    const now = new Date().toISOString();
    raw
      .prepare("INSERT INTO approvals (id, type, title, requester_id, status, created_at, org_id) VALUES ('apr-r117', 'expense', 'R117 tạm ứng', 'u-thaovy', 'pending', ?, 'org-ekotech')")
      .run(now);
    raw
      .prepare("INSERT INTO approval_steps (id, approval_id, step_order, step_name, approver_id, status) VALUES ('aps-r117', 'apr-r117', 1, 'Duyệt', 'u-giahuy', 'pending')")
      .run();
    raw.close();

    await step('1. Only a company admin can see or run a handover', async () => {
      assert.equal((await leaver.get('/api/admin/users/u-giahuy/handover')).status, 403);
      assert.equal((await successor.post('/api/admin/users/u-giahuy/handover', { successor_id: 'u-linhchi' })).status, 403);
    });

    await step('2. The preview counts the open work the person holds', async () => {
      const r = await admin.get('/api/admin/users/u-giahuy/handover');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const c = r.data.counts;
      assert.ok(c.tasks >= 2, `tasks ${c.tasks}`);
      assert.ok(c.docs >= 1 && c.sheets >= 1, JSON.stringify(c));
      assert.ok(c.channels >= 1, `channels ${c.channels}`);
      assert.ok(c.approval_steps >= 1, `approval steps ${c.approval_steps}`);
    });

    await step('3. The successor must be someone else, active, staff and in the company', async () => {
      const self = await admin.post('/api/admin/users/u-giahuy/handover', { successor_id: 'u-giahuy' });
      assert.equal(self.data.code, 'SUCCESSOR_SELF');
      const guest = await admin.post('/api/admin/users/u-giahuy/handover', { successor_id: 'u-guest' });
      assert.equal(guest.data.code, 'SUCCESSOR_GUEST');
      const stranger = await admin.post('/api/admin/users/u-giahuy/handover', { successor_id: 'u-nobody' });
      assert.equal(stranger.status, 404);
      assert.equal((await admin.post('/api/admin/users/u-giahuy/handover', {})).data.code, 'SUCCESSOR_REQUIRED');
    });

    await step('4. Open tasks, documents, groups and pending approvals move to the successor', async () => {
      const r = await admin.post('/api/admin/users/u-giahuy/handover', { successor_id: 'u-linhchi' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.ok(r.data.counts.tasks >= 2);

      const check = new DatabaseSync(TMP_DB);
      const taskRow = (id) => check.prepare('SELECT assignee_id, assignee_ids_json FROM tasks WHERE id = ?').get(id);
      assert.equal(taskRow(openTask.data.id).assignee_id, 'u-linhchi');
      const shared = JSON.parse(taskRow(sharedTask.data.id).assignee_ids_json);
      assert.ok(shared.includes('u-linhchi') && shared.includes('u-ducminh') && !shared.includes('u-giahuy'), JSON.stringify(shared));
      assert.equal(taskRow(doneTask.data.id).assignee_id, 'u-giahuy', 'finished work keeps its history');
      assert.equal(check.prepare('SELECT author_id FROM docs WHERE id = ?').get(doc.data.id).author_id, 'u-linhchi');
      assert.equal(check.prepare('SELECT owner_id FROM spreadsheets WHERE id = ?').get(sheet.data.id).owner_id, 'u-linhchi');
      assert.equal(check.prepare("SELECT approver_id FROM approval_steps WHERE id = 'aps-r117'").get().approver_id, 'u-linhchi');
      const roles = Object.fromEntries(
        check.prepare('SELECT user_id, member_role FROM channel_members WHERE channel_id = ?').all(group.data.id).map((m) => [m.user_id, m.member_role]),
      );
      check.close();
      assert.equal(roles['u-linhchi'], 'owner');
      assert.equal(roles['u-giahuy'], 'member');
    });

    await step('5. The successor is told, and nothing is left to hand over', async () => {
      const notes = await successor.get('/api/notifications');
      const list = Array.isArray(notes.data) ? notes.data : notes.data.notifications || notes.data.items || [];
      assert.ok(list.some((n) => String(n.title).includes('bàn giao')), JSON.stringify(list.map((n) => n.title)));
      const after = await admin.get('/api/admin/users/u-giahuy/handover');
      assert.equal(after.data.counts.tasks, 0);
      assert.equal(after.data.counts.docs, 0);
      assert.equal(after.data.counts.channels, 0);
      assert.equal(after.data.counts.approval_steps, 0);
    });

    console.log(`R117 member handover: ${passed}/5 passed`);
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
