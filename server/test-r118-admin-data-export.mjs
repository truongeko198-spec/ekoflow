import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R118: company admins export members and chat history as CSV, and invite people in bulk.

const TEST_PORT = 4040;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r118-export-'));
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

async function getText(token, url) {
  const r = await fetch(`${BASE}${url}`, { headers: { Authorization: `Bearer ${token}` } });
  const bytes = new Uint8Array(await r.arrayBuffer());
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { status: r.status, type: r.headers.get('content-type') || '', bom, text: new TextDecoder().decode(bytes) };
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
    const manager = await login('giahuy@ekotech.io.vn');
    const { DatabaseSync } = await import('node:sqlite');

    const group = await manager.post('/api/channels', { name: 'R118 Nhóm', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(group.status, 201, JSON.stringify(group.data));
    const groupId = group.data.id;
    for (const content of ['R118 chào cả nhóm', '=HYPERLINK("http://example.test","bấm")', 'R118 tin sẽ thu hồi']) {
      assert.equal((await manager.post(`/api/channels/${groupId}/messages`, { content })).status, 201);
    }
    const msgs = await manager.get(`/api/channels/${groupId}/messages`);
    const list = msgs.data.messages || msgs.data;
    const toRecall = list.find((m) => m.content === 'R118 tin sẽ thu hồi');
    assert.equal((await manager.post(`/api/messages/${toRecall.id}/recall`, {})).status, 200);

    const dm = await manager.post('/api/channels/dm', { target_user_id: 'u-thaovy' });
    const dmId = dm.data?.id;

    await step('1. Only a company admin can export', async () => {
      assert.equal((await getText(manager.token, '/api/admin/export/members.csv')).status, 403);
      assert.equal((await manager.get('/api/admin/export/channels')).status, 403);
      assert.equal((await getText(manager.token, `/api/admin/export/channels/${groupId}/messages.csv`)).status, 403);
    });

    await step('2. Member list downloads as CSV, formula cells are neutralised', async () => {
      const raw = new DatabaseSync(TMP_DB);
      raw.prepare("UPDATE users SET department = '=1+2' WHERE id = 'u-linhchi'").run();
      raw.close();
      const r = await getText(admin.token, '/api/admin/export/members.csv');
      assert.equal(r.status, 200);
      assert.ok(r.type.includes('text/csv'), r.type);
      assert.ok(r.bom, 'starts with a UTF-8 BOM so Excel reads Vietnamese');
      assert.ok(r.text.startsWith('"Họ tên"'), r.text.slice(0, 40));
      assert.ok(r.text.includes('"minhanh@ekotech.io.vn"'));
      assert.ok(r.text.includes(`"'=1+2"`), 'department starting with = is prefixed');
      assert.ok(!r.text.includes('u-ekobot'));
    });

    await step('3. The channel list covers groups and channels but not one-to-one chats', async () => {
      const r = await admin.get('/api/admin/export/channels');
      assert.equal(r.status, 200);
      const ids = r.data.map((c) => c.id);
      assert.ok(ids.includes(groupId), 'admin sees a private group they are not in');
      assert.ok(ids.includes('ch-general'));
      if (dmId) assert.ok(!ids.includes(dmId), 'one-to-one chats are not listed');
      const g = r.data.find((c) => c.id === groupId);
      assert.ok(g.message_count >= 3 && g.member_count >= 2, JSON.stringify(g));
    });

    await step('4. Chat history exports in order, recalled text stays out', async () => {
      const r = await getText(admin.token, `/api/admin/export/channels/${groupId}/messages.csv`);
      assert.equal(r.status, 200, r.text);
      assert.ok(r.text.includes('R118 chào cả nhóm'));
      assert.ok(r.text.includes(`"'=HYPERLINK(`), 'formula content is prefixed');
      assert.ok(!r.text.includes('R118 tin sẽ thu hồi'), 'recalled text is not exported');
      assert.ok(r.text.includes('Đã thu hồi'));
      assert.ok(r.text.indexOf('R118 chào cả nhóm') < r.text.indexOf('HYPERLINK'), 'oldest first');
    });

    await step('5. Date range, one-to-one chats and other companies are handled', async () => {
      const empty = await getText(admin.token, `/api/admin/export/channels/${groupId}/messages.csv?from=2000-01-01&to=2000-01-02`);
      assert.equal(empty.status, 200);
      assert.ok(!empty.text.includes('R118'), 'nothing outside the range');
      const bad = await getText(admin.token, `/api/admin/export/channels/${groupId}/messages.csv?from=2030-01-02&to=2030-01-01`);
      assert.equal(bad.status, 400);
      if (dmId) assert.equal((await getText(admin.token, `/api/admin/export/channels/${dmId}/messages.csv`)).status, 404);
      const raw = new DatabaseSync(TMP_DB);
      raw
        .prepare("INSERT INTO channels (id, name, slug, type, visibility, created_at, org_id) VALUES ('ch-r118-other', 'Khác', 'khac-r118', 'channel', 'public', ?, 'org-r118-other')")
        .run(new Date().toISOString());
      const audits = raw.prepare("SELECT action FROM audit_logs WHERE action LIKE 'admin.export_%'").all().map((a) => a.action);
      raw.close();
      assert.equal((await getText(admin.token, '/api/admin/export/channels/ch-r118-other/messages.csv')).status, 404);
      assert.ok(audits.includes('admin.export_members') && audits.includes('admin.export_messages'), JSON.stringify(audits));
    });

    await step('6. Bulk invite makes one invitation per new person and explains every skip', async () => {
      assert.equal((await manager.post('/api/admin/invites/bulk', { entries: [{ email: 'a@r118.test' }] })).status, 403);
      const r = await admin.post('/api/admin/invites/bulk', {
        entries: [
          { email: 'New.One@r118.test', role_key: 'member' },
          { email: 'new.one@r118.test' },
          { email: 'giahuy@ekotech.io.vn' },
          { email: 'not-an-email' },
          { phone: '0912 345 678', role_key: 'guest' },
          {},
        ],
      });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.created.length, 2, JSON.stringify(r.data));
      assert.equal(r.data.created[0].email, 'new.one@r118.test');
      assert.equal(r.data.created[1].role_key, 'guest');
      const reasons = Object.fromEntries(r.data.skipped.map((x) => [x.index, x.reason]));
      assert.deepEqual(reasons, { 1: 'duplicate', 2: 'member', 3: 'invalid_email', 5: 'missing' });
    });

    await step('7. A second run skips people who already have an open invitation; limits are enforced', async () => {
      const again = await admin.post('/api/admin/invites/bulk', { entries: [{ email: 'new.one@r118.test' }] });
      assert.equal(again.status, 200);
      assert.equal(again.data.created.length, 0);
      assert.equal(again.data.skipped[0].reason, 'pending');
      const tooMany = await admin.post('/api/admin/invites/bulk', { entries: Array.from({ length: 201 }, (_, i) => ({ email: `u${i}@r118.test` })) });
      assert.equal(tooMany.status, 400);
      assert.equal(tooMany.data.code, 'TOO_MANY');
      assert.equal((await admin.post('/api/admin/invites/bulk', { entries: [] })).status, 400);
      const single = await admin.post('/api/admin/invites', { email: 'single@r118.test' });
      assert.equal(single.status, 201, JSON.stringify(single.data));
      assert.equal(single.data.max_uses, 1);
      assert.equal((await admin.post('/api/admin/invites', { email: 'bad' })).status, 400);
    });

    await step('8. Task, approval and audit exports neutralise formulas and quote names safely', async () => {
      assert.equal((await admin.post('/api/tasks', { title: '=2+3 việc R118', assignee_id: 'u-minhanh' })).status, 201);
      const tasks = await getText(admin.token, '/api/tasks/export/csv');
      assert.equal(tasks.status, 200);
      assert.ok(tasks.text.includes(`"'=2+3 việc R118"`), 'task title starting with = is prefixed');
      const raw = new DatabaseSync(TMP_DB);
      raw.prepare(`UPDATE users SET name = 'Minh "Boss" =Anh' WHERE id = 'u-minhanh'`).run();
      raw.close();
      const audit = await getText(admin.token, '/api/admin/audit-logs/export?limit=50');
      assert.equal(audit.status, 200);
      assert.ok(audit.text.includes('"Minh ""Boss"" =Anh"'), 'quotes in a name are escaped');
    });

    console.log(`R118 admin data export: ${passed}/8 passed`);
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
