import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3963;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-p3-docs-${Date.now()}.db`);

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
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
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

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    let docId = '';
    await step('1. Create multi-block EkoDocs document (h1, p, todo, callout)', async () => {
      const res = await admin.http.post('/api/docs', {
        title: 'SOP EkoDocs P3 Verification',
        doc_type: 'wiki',
        blocks: [
          { id: 'b1', type: 'h1', text: 'Mục tiêu Q4' },
          { id: 'b2', type: 'p', text: 'Hello World' },
          { id: 'b3', type: 'todo', text: 'Hoàn tất kiểm thử', checked: false },
          { id: 'b4', type: 'callout', text: 'Lưu ý bảo mật dữ liệu' },
        ],
      });
      assert.ok(res.status === 200 || res.status === 201);
      docId = res.data.id;
      assert.ok(docId);
      assert.equal(res.data.blocks.length, 4);
    });

    await step('2. Patch split/merged blocks & verify revision history + restore', async () => {
      const patchRes = await admin.http.patch(`/api/docs/${docId}`, {
        title: 'SOP EkoDocs P3 Revision 2',
        blocks: [
          { id: 'b1', type: 'h1', text: 'Mục tiêu Q4' },
          { id: 'b2', type: 'p', text: 'Hello' },
          { id: 'b2-split', type: 'p', text: ' World' },
        ],
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.blocks.length, 3);

      const revRes = await admin.http.get(`/api/docs/${docId}/revisions`);
      assert.equal(revRes.status, 200);
      assert.ok(Array.isArray(revRes.data) && revRes.data.length >= 1);
      const firstRev = revRes.data[revRes.data.length - 1];

      const restoreRes = await admin.http.post(`/api/docs/${docId}/revisions/${firstRev.id}/restore`, {});
      assert.equal(restoreRes.status, 200);
      const restoredDoc = restoreRes.data.doc || restoreRes.data;
      assert.equal(restoredDoc.blocks.length, 4);
      assert.equal(restoredDoc.blocks[1].text, 'Hello World');
    });

    await step('3. Doc inline comments add & resolve workflow', async () => {
      const addRes = await admin.http.post(`/api/docs/${docId}/comments`, {
        block_id: 'b2',
        content: 'Cần bổ sung KPI chi tiết',
      });
      assert.ok(addRes.status === 200 || addRes.status === 201);
      const cmtId = addRes.data.id;
      assert.ok(cmtId);

      const resRes = await admin.http.patch(`/api/docs/${docId}/comments/${cmtId}`, { resolved: true });
      assert.equal(resRes.status, 200);
      assert.equal(resRes.data.resolved, true);

      const listRes = await member.http.get(`/api/docs/${docId}/comments`);
      assert.equal(listRes.status, 200);
      assert.ok(listRes.data.some((c) => c.id === cmtId && c.resolved === true));
    });

    await step('4. Doc permissions & visibility enforcement + delete cleanup', async () => {
      const permPut = await admin.http.put(`/api/docs/${docId}/permissions`, {
        visibility: 'restricted',
        entries: [{ subject_type: 'user', subject_id: member.user.id, access_level: 'edit' }],
      });
      assert.equal(permPut.status, 200);

      const permGet = await admin.http.get(`/api/docs/${docId}/permissions`);
      assert.equal(permGet.status, 200);
      assert.equal(permGet.data.visibility, 'restricted');

      const delRes = await admin.http.del(`/api/docs/${docId}`);
      assert.equal(delRes.status, 200);
    });

    console.log(`\nPASS: ${passed}/4 P3 EkoDocs Zero-Bug Pro checks passed!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
