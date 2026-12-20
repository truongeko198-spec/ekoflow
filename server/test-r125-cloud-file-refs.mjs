import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R125: cloud file references are checked against the caller's access.

const TEST_PORT = 4048;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r125-cloudrefs-'));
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


async function loginAs(email, ua) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return makeClient(data.token);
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
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0';
    const admin = await loginAs('minhanh@ekotech.io.vn', UA);
    const manager = await loginAs('giahuy@ekotech.io.vn', UA);
    const member = await loginAs('ducminh@ekotech.io.vn', UA);

    const makeFile = async (client, name, visibility = 'team') => {
      const r = await client.post('/api/cloud/files/create-text', { name, mime_type: 'text/plain', content: name, visibility });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.file;
    };
    const secret = await makeFile(admin, 'R125-bi-mat.txt', 'private');
    const shared = await makeFile(member, 'R125-chung.txt');

    await step('1. Chat messages only accept files the sender can open', async () => {
      const group = await manager.post('/api/channels', { name: 'R125 Nhóm', visibility: 'private', member_ids: ['u-ducminh'] });
      assert.equal(group.status, 201, JSON.stringify(group.data));
      const blocked = await member.post(`/api/channels/${group.data.id}/messages`, { content: 'x', cloud_files: [{ id: secret.id, name: 'cover.txt' }] });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.data.code, 'CLOUD_FILE_FORBIDDEN');
      const fake = await member.post(`/api/channels/${group.data.id}/messages`, { content: '', cloud_files: [{ id: 'cf-khong-ton-tai' }] });
      assert.equal(fake.status, 403);
      const ok = await member.post(`/api/channels/${group.data.id}/messages`, {
        content: '',
        cloud_files: [{ id: shared.id, name: 'doi-ten.exe', mime_type: 'application/x-msdownload', size_bytes: 1 }],
      });
      assert.equal(ok.status, 201, JSON.stringify(ok.data));
      const cf = ok.data.cloud_files[0];
      assert.equal(cf.name, 'R125-chung.txt');
      assert.equal(cf.mime_type, 'text/plain');
      assert.ok(cf.size_bytes > 1);
    });

    let taskId = '';
    await step('2. Tasks and task comments reject files the user cannot open', async () => {
      const bad = await member.post('/api/tasks', { title: 'R125 việc', cloud_files: [{ id: secret.id }] });
      assert.equal(bad.status, 403);
      const created = await member.post('/api/tasks', { title: 'R125 việc', cloud_files: [shared.id] });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      taskId = created.data.id || created.data.task?.id;
      const patchBad = await member.patch(`/api/tasks/${taskId}`, { cloud_files: [{ id: shared.id }, { id: secret.id }] });
      assert.equal(patchBad.status, 403);
      const cBad = await member.post(`/api/tasks/${taskId}/comments`, { content: 'xem', attachments: [{ id: secret.id, name: 'a' }] });
      assert.equal(cBad.status, 403);
      const tooMany = await member.post(`/api/tasks/${taskId}/comments`, {
        content: 'nhiều',
        attachments: Array.from({ length: 11 }, (_, i) => ({ id: `cf-${i}` })),
      });
      assert.equal(tooMany.status, 400);
      assert.equal(tooMany.data.code, 'CLOUD_FILES_TOO_MANY');
    });

    await step('3. Editing keeps files attached earlier even after they are trashed', async () => {
      const own = await makeFile(member, 'R125-tam.txt');
      const c = await member.post(`/api/tasks/${taskId}/comments`, { content: 'đính kèm', attachments: [{ id: own.id, name: 'gia.txt' }] });
      assert.equal(c.status, 201, JSON.stringify(c.data));
      assert.equal(c.data.comment.attachments[0].name, 'R125-tam.txt');
      const trashed = await member.patch(`/api/cloud/files/${own.id}`, { trashed: true });
      assert.equal(trashed.status, 200, JSON.stringify(trashed.data));
      const edit = await member.patch(`/api/tasks/${taskId}/comments/${c.data.comment.id}`, {
        content: 'đã sửa',
        attachments: c.data.comment.attachments,
      });
      assert.equal(edit.status, 200, JSON.stringify(edit.data));
      assert.equal(edit.data.comment.attachments.length, 1);
      const fresh = await member.post(`/api/tasks/${taskId}/comments`, { content: 'lại', attachments: [{ id: own.id }] });
      assert.equal(fresh.status, 403);
    });

    await step('4. Docs and approvals use the stored file details', async () => {
      const doc = await member.post('/api/docs', { title: 'R125 tài liệu', cloud_files: [{ id: secret.id }] });
      assert.equal(doc.status, 403);
      const okDoc = await member.post('/api/docs', { title: 'R125 tài liệu', cloud_files: [{ id: shared.id, name: 'x' }] });
      assert.equal(okDoc.status, 201, JSON.stringify(okDoc.data));
      const patched = await member.patch(`/api/docs/${okDoc.data.id}`, { cloud_files: Array.from({ length: 21 }, (_, i) => `cf-${i}`) });
      assert.equal(patched.status, 400);

      const ap = await member.post('/api/approvals', { type: 'expense', title: 'R125 đề xuất', amount_vnd: 1000, cloud_files: [{ id: secret.id }] });
      assert.equal(ap.status, 403);
      const okAp = await member.post('/api/approvals', { type: 'expense', title: 'R125 đề xuất', amount_vnd: 1000, cloud_files: [{ id: shared.id, name: 'y' }] });
      assert.equal(okAp.status, 201, JSON.stringify(okAp.data));
      assert.equal(okAp.data.approval.cloud_files[0].name, 'R125-chung.txt');
      const cm = await member.post(`/api/approvals/${okAp.data.approval.id}/comments`, { content: 'kèm', attachments: [{ id: secret.id }] });
      assert.equal(cm.status, 403);
      const cmOk = await member.post(`/api/approvals/${okAp.data.approval.id}/comments`, { content: 'kèm', attachments: [{ id: shared.id, name: 'z' }] });
      assert.equal(cmOk.status, 201, JSON.stringify(cmOk.data));
      assert.equal(cmOk.data.attachments[0].name, 'R125-chung.txt');
    });

    console.log(`R125 cloud file refs: ${passed}/4 passed`);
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
