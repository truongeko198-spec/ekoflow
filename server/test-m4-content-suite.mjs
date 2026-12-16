import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3954;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-m4-${Date.now()}.db`);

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
    const data = await r.json().catch(() => ({}));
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
  assert.ok(data.token, `Expected login token for ${email}`);
  return { http: client(data.token), user: data.user };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DB_PATH: TMP_DB },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('EkoBase dashboard view + analytics + automation run & logs', async () => {
      const tablesRes = await admin.http.get('/api/base/tables');
      assert.equal(tablesRes.status, 200);
      assert.ok(Array.isArray(tablesRes.data) && tablesRes.data.length > 0);
      const table = tablesRes.data[0];

      const vwRes = await admin.http.post(`/api/base/tables/${table.id}/views`, {
        name: 'Biểu đồ KPI',
        view_type: 'dashboard',
        config: {},
      });
      assert.equal(vwRes.status, 201);
      assert.equal(vwRes.data.view_type, 'dashboard');

      const analytics = await admin.http.get(`/api/base/tables/${table.id}/analytics`);
      assert.equal(analytics.status, 200);
      assert.ok(typeof analytics.data.total_records === 'number');
      assert.ok(Array.isArray(analytics.data.series));

      const auto = await admin.http.post(`/api/base/tables/${table.id}/automations`, {
        name: 'Báo cáo tự động M4',
        enabled: true,
        trigger: { event: 'record_created' },
        action: { type: 'chat_message', channel_id: 'ch-general', template: 'Có dòng mới trong Base' },
      });
      assert.equal(auto.status, 201);

      const runRes = await admin.http.post(`/api/base/tables/${table.id}/automations/run`, {
        automation_id: auto.data.id,
      });
      assert.equal(runRes.status, 200);
      assert.equal(runRes.data.executed, 1);

      const logsRes = await admin.http.get(`/api/base/tables/${table.id}/automation-logs`);
      assert.equal(logsRes.status, 200);
      assert.ok(logsRes.data.some((l) => l.automation_id === auto.data.id && l.status === 'success'));
    });

    await step('EkoSheet persists conditionalRules and cell comments in tabs_json', async () => {
      const created = await admin.http.post('/api/sheets', {
        title: 'Bảng tính M4 QA',
        folder: 'Kinh doanh',
      });
      assert.equal(created.status, 201);
      const sheet = created.data;
      const tab0 = sheet.tabs[0];
      const nextTabs = [
        {
          ...tab0,
          cells: {
            ...tab0.cells,
            A2: { v: 'Doanh thu Q1' },
            B2: { v: '25000000', fmt: 'vnd', align: 'right' },
          },
          conditionalRules: [
            { id: 'cr-1', col: 'B', op: 'gt', value: '10000000', tone: 'success' },
          ],
          comments: {
            B2: { text: 'Số liệu đã đối soát kế toán', updated_at: new Date().toISOString() },
          },
        },
      ];
      const patched = await admin.http.patch(`/api/sheets/${sheet.id}`, { tabs: nextTabs });
      assert.equal(patched.status, 200);

      const refetched = await admin.http.get(`/api/sheets/${sheet.id}`);
      assert.equal(refetched.status, 200);
      assert.equal(refetched.data.tabs[0].conditionalRules.length, 1);
      assert.equal(refetched.data.tabs[0].conditionalRules[0].tone, 'success');
      assert.equal(refetched.data.tabs[0].comments.B2.text, 'Số liệu đã đối soát kế toán');
    });

    await step('EkoDocs status workflow, ACL isolation, comments & cross-module links', async () => {
      const createdDoc = await admin.http.post('/api/docs', {
        title: 'Tài liệu Quy trình M4',
        doc_type: 'wiki',
        blocks: [{ id: 'b1', type: 'p', text: 'Nội dung kiểm thử M4' }],
      });
      assert.equal(createdDoc.status, 201);
      const docId = createdDoc.data.id;

      const s1 = await admin.http.patch(`/api/docs/${docId}/status`, { doc_status: 'in_review' });
      assert.equal(s1.status, 200);
      assert.equal(s1.data.doc_status, 'in_review');

      const s2 = await admin.http.patch(`/api/docs/${docId}/status`, { doc_status: 'published' });
      assert.equal(s2.status, 200);
      assert.equal(s2.data.doc_status, 'published');

      // Restrict doc to owner only -> non-owner gets 404
      const restrict = await admin.http.put(`/api/docs/${docId}/permissions`, {
        visibility: 'restricted',
        entries: [],
      });
      assert.equal(restrict.status, 200);
      const deniedMember = await member.http.get(`/api/docs/${docId}/access`);
      assert.equal(deniedMember.status, 404);

      // Grant member comment permission -> member can post comment
      const grant = await admin.http.put(`/api/docs/${docId}/permissions`, {
        visibility: 'restricted',
        entries: [{ subject_type: 'user', subject_id: member.user.id, access_level: 'comment' }],
      });
      assert.equal(grant.status, 200);

      const cmt = await member.http.post(`/api/docs/${docId}/comments`, { content: 'Góp ý từ thành viên' });
      assert.equal(cmt.status, 201);

      const resolved = await admin.http.patch(`/api/docs/${docId}/comments/${cmt.data.id}`, { resolved: true });
      assert.equal(resolved.status, 200);
      assert.equal(resolved.data.resolved, true);

      const delCmt = await admin.http.del(`/api/docs/${docId}/comments/${cmt.data.id}`);
      assert.equal(delCmt.status, 200);

      // Cross-module entity link + backlinks
      const taskRes = await admin.http.post('/api/tasks', { title: 'Task liên kết M4' });
      assert.equal(taskRes.status, 201);
      const lnkRes = await admin.http.post('/api/links', {
        source_type: 'doc',
        source_id: docId,
        target_type: 'task',
        target_id: taskRes.data.id,
        label: 'Triển khai theo SOP',
      });
      assert.equal(lnkRes.status, 201);

      const bkRes = await admin.http.get(`/api/links/backlinks?type=doc&id=${encodeURIComponent(docId)}`);
      assert.equal(bkRes.status, 200);
      assert.ok(bkRes.data.links.some((l) => l.entity_id === taskRes.data.id));

      const delLnk = await admin.http.del(`/api/links/${lnkRes.data.id}`);
      assert.equal(delLnk.status, 200);
    });

    await step('EkoDrive text file creation & password-protected share link', async () => {
      const txtRes = await admin.http.post('/api/cloud/files/create-text', {
        name: 'm4-check.md',
        folder_id: 'fld-root',
        content: '# M4 Verification\nReady',
        mime_type: 'text/markdown',
      });
      assert.equal(txtRes.status, 201);
      const fileId = txtRes.data.file.id;

      const shareRes = await admin.http.post(`/api/cloud/files/${fileId}/share`, {
        password: 'secret-m4',
        expires_hours: 24,
      });
      assert.equal(shareRes.status, 201);

      const ovRes = await admin.http.get('/api/cloud/overview');
      assert.equal(ovRes.status, 200);
      assert.ok(ovRes.data.shares.some((s) => s.file_id === fileId && Boolean(s.has_password)));
    });

    console.log(`\nPASS: ${passed}/4 M4 Content Suite checks passed!`);
  } finally {
    proc.kill();
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
