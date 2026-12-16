import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3964;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-p4-base-${Date.now()}.db`);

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
      ...process.execPath ? { ...process.env } : {},
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');

    let tableId = '';
    const recordIds = [];
    await step('1. Create typed EkoBase table & multiple records (text, number, currency_vnd, select, checkbox, date)', async () => {
      const tblRes = await admin.http.post('/api/base/tables', {
        name: 'P4 Chiến dịch Marketing Q4',
        fields: [
          { id: 'f_name', name: 'Tên chiến dịch', type: 'text', width: 200 },
          { id: 'f_stage', name: 'Trạng thái', type: 'single_select', width: 130, options: ['Mới', 'Đang chạy', 'Hoàn tất'] },
          { id: 'f_qty', name: 'Số lượng', type: 'number', width: 110 },
          { id: 'f_budget', name: 'Ngân sách', type: 'currency_vnd', width: 150 },
          { id: 'f_done', name: 'Đã duyệt', type: 'checkbox', width: 90 },
          { id: 'f_due', name: 'Hạn chốt', type: 'date', width: 120 },
        ],
      });
      assert.ok(tblRes.status === 200 || tblRes.status === 201);
      tableId = tblRes.data.id;
      assert.ok(tableId);

      const r1 = await admin.http.post(`/api/base/tables/${tableId}/records`, {
        values: { f_name: 'KOC 12.12 Mega Live', f_stage: 'Đang chạy', f_qty: 10, f_budget: 50000000, f_done: true, f_due: '2026-12-12' },
      });
      const r2 = await admin.http.post(`/api/base/tables/${tableId}/records`, {
        values: { f_name: 'TikTok Shop Flash Sale', f_stage: 'Đang chạy', f_qty: 5, f_budget: 25000000, f_done: false, f_due: '2026-12-15' },
      });
      const r3 = await admin.http.post(`/api/base/tables/${tableId}/records`, {
        values: { f_name: 'Seed PR Tet 2027', f_stage: 'Mới', f_qty: 2, f_budget: 15000000, f_done: false, f_due: '2026-12-28' },
      });
      assert.ok(r1.data.id && r2.data.id && r3.data.id);
      recordIds.push(r1.data.id, r2.data.id, r3.data.id);
    });

    await step('2. Patch individual record values & verify persistence round-trip', async () => {
      const pRes = await admin.http.patch(`/api/base/records/${recordIds[0]}`, {
        values: {
          f_name: 'KOC 12.12 Mega Live (Updated)',
          f_stage: 'Đang chạy',
          f_qty: 12,
          f_budget: 60000000,
          f_done: true,
          f_due: '2026-12-12',
        },
      });
      assert.equal(pRes.status, 200);

      const listRes = await admin.http.get(`/api/base/tables/${tableId}/records`);
      assert.equal(listRes.status, 200);
      const found = listRes.data.records.find((r) => r.id === recordIds[0]);
      assert.equal(found.values.f_name, 'KOC 12.12 Mega Live (Updated)');
      assert.equal(found.values.f_budget, 60000000);
    });

    await step('3. GET /api/base/tables/:id/analytics returns accurate grouped sums & counts', async () => {
      const anRes = await admin.http.get(`/api/base/tables/${tableId}/analytics?group_by=f_stage&metric=f_budget`);
      assert.equal(anRes.status, 200);
      assert.equal(anRes.data.total_records, 3);
      assert.equal(anRes.data.total_metric, 100000000);
      const runningBucket = anRes.data.series.find((s) => s.label === 'Đang chạy');
      assert.ok(runningBucket);
      assert.equal(runningBucket.count, 2);
      assert.equal(runningBucket.sum, 85000000);
    });

    await step('4. Create automation, run manually & verify automation execution log', async () => {
      const autoRes = await admin.http.post(`/api/base/tables/${tableId}/automations`, {
        name: 'Thông báo P4 Auto',
        enabled: true,
        trigger: { event: 'record_created' },
        action: { type: 'chat_message', channel_id: 'ch-general', template: 'Chạy tự động kiểm thử' },
      });
      assert.ok(autoRes.status === 200 || autoRes.status === 201);
      const autoId = autoRes.data.id;
      assert.ok(autoId);

      const runRes = await admin.http.post(`/api/base/tables/${tableId}/automations/run`, {
        automation_id: autoId,
        record_id: recordIds[0],
      });
      assert.equal(runRes.status, 200);

      const logsRes = await admin.http.get(`/api/base/tables/${tableId}/automation-logs`);
      assert.equal(logsRes.status, 200);
      assert.ok(Array.isArray(logsRes.data) && logsRes.data.length >= 1);
      assert.equal(logsRes.data[0].automation_id, autoId);

      await admin.http.del(`/api/base/automations/${autoId}`);
      for (const rid of recordIds) {
        await admin.http.del(`/api/base/records/${rid}`);
      }
    });

    console.log(`\nPASS: ${passed}/4 P4 EkoBase Zero-Bug Pro checks passed!`);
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
