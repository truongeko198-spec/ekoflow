import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R119: company-wide time limits for editing, recalling and deleting chat messages.

const TEST_PORT = 4041;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r119-windows-'));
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

  const { DatabaseSync } = await import('node:sqlite');
  const ageMessage = (id, minutes) => {
    const raw = new DatabaseSync(TMP_DB);
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(Date.now() - minutes * 60_000).toISOString(), id);
    raw.close();
  };
  const policies = () => {
    const raw = new DatabaseSync(TMP_DB);
    const row = raw.prepare("SELECT policies_json FROM organizations WHERE id = 'org-ekotech'").get();
    raw.close();
    return JSON.parse(row.policies_json || '{}');
  };

  try {
    const admin = await login('minhanh@ekotech.io.vn');
    const owner = await login('giahuy@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const group = await owner.post('/api/channels', { name: 'R119 Nhóm', visibility: 'private', member_ids: ['u-ducminh'] });
    assert.equal(group.status, 201, JSON.stringify(group.data));
    const send = async (content) => {
      const r = await member.post(`/api/channels/${group.data.id}/messages`, { content });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.id;
    };

    await step('1. By default a message can be recalled or deleted for 24 hours and edited any time', async () => {
      const old = await send('R119 cũ');
      ageMessage(old, 25 * 60);
      const recall = await member.post(`/api/messages/${old}/recall`, {});
      assert.equal(recall.status, 403);
      assert.equal(recall.data.code, 'RECALL_WINDOW_PASSED');
      assert.ok(recall.data.error.includes('1 ngày'), recall.data.error);
      const del = await member.del(`/api/messages/${old}`);
      assert.equal(del.status, 403);
      assert.equal(del.data.code, 'RECALL_WINDOW_PASSED');
      assert.equal((await member.patch(`/api/messages/${old}`, { content: 'R119 cũ đã sửa' })).status, 200);
      assert.equal((await owner.post(`/api/messages/${old}/recall`, {})).status, 200, 'the group owner can still recall it');
      const fresh = await send('R119 mới');
      assert.equal((await member.post(`/api/messages/${fresh}/recall`, {})).status, 200);
    });

    await step('2. Only a company admin can change the limits, and values are kept in range', async () => {
      assert.equal((await owner.patch('/api/admin/organization', { policies: { chat_edit_window_minutes: 5 } })).status, 403);
      const r = await admin.patch('/api/admin/organization', { policies: { chat_edit_window_minutes: 10, chat_recall_window_minutes: 60 } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(policies().chat_edit_window_minutes, 10);
      assert.equal(policies().chat_recall_window_minutes, 60);
      await admin.patch('/api/admin/organization', { policies: { chat_edit_window_minutes: 999999, chat_recall_window_minutes: -3 } });
      assert.equal(policies().chat_edit_window_minutes, 43200);
      assert.equal(policies().chat_recall_window_minutes, 1440);
      await admin.patch('/api/admin/organization', { policies: { chat_edit_window_minutes: 10, chat_recall_window_minutes: 60 } });
    });

    await step('3. The new limits apply to editing, recalling and deleting', async () => {
      const m = await send('R119 giới hạn');
      ageMessage(m, 20);
      const edit = await member.patch(`/api/messages/${m}`, { content: 'R119 sửa muộn' });
      assert.equal(edit.status, 403);
      assert.equal(edit.data.code, 'EDIT_WINDOW_PASSED');
      assert.ok(edit.data.error.includes('10 phút'), edit.data.error);
      assert.equal((await member.post(`/api/messages/${m}/recall`, {})).status, 200, '20 minutes is inside the 1 hour recall limit');
      const later = await send('R119 muộn');
      ageMessage(later, 90);
      const rec = await member.post(`/api/messages/${later}/recall`, {});
      assert.equal(rec.status, 403);
      assert.ok(rec.data.error.includes('1 giờ'), rec.data.error);
    });

    await step('4. Zero means no limit', async () => {
      await admin.patch('/api/admin/organization', { policies: { chat_recall_window_minutes: 0, chat_edit_window_minutes: 0 } });
      const m = await send('R119 không giới hạn');
      ageMessage(m, 60 * 24 * 10);
      assert.equal((await member.patch(`/api/messages/${m}`, { content: 'R119 sửa sau 10 ngày' })).status, 200);
      assert.equal((await member.del(`/api/messages/${m}`)).status, 200);
    });

    await step('5. Members can read the limits so the app hides actions that would fail', async () => {
      await admin.patch('/api/admin/organization', { policies: { chat_recall_window_minutes: 30 } });
      const boot = await member.get('/api/bootstrap');
      assert.equal(boot.status, 200);
      assert.equal(boot.data.organization.policies.chat_recall_window_minutes, 30);
    });

    console.log(`R119 message windows: ${passed}/5 passed`);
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
