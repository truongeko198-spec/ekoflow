import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3967;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r3-deep-${Date.now()}.db`);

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
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    return { ok: r.ok, status: r.status, data: json, headers: r.headers, rawText: text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b),
    patch: (u, b) => call('PATCH', u, b),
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
  proc.stderr.on('data', (d) => process.stderr.write(`[server stderr] ${d}`));

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');

    await step('1. EkoTasks: Duplicate Task & Bulk Status / Bulk Delete', async () => {
      const t1 = await admin.http.post('/api/tasks', {
        title: 'Triển khai R3',
        priority: 'high',
        subtasks: [{ id: 's1', text: 'Bước 1', done: true }],
      });
      assert.ok(t1.ok, `Task create failed: ${t1.status}`);

      const dup = await admin.http.post(`/api/tasks/${t1.data.id}/duplicate`, {});
      assert.equal(dup.status, 201, `Duplicate failed: ${dup.status}`);
      assert.equal(dup.data.title, 'Triển khai R3 (Bản sao)');
      assert.equal(dup.data.status, 'todo');
      assert.equal(dup.data.subtasks[0].done, false);

      const bulkUp = await admin.http.post('/api/tasks/bulk', {
        ids: [t1.data.id, dup.data.id],
        action: 'status',
        value: 'done',
      });
      assert.ok(bulkUp.ok, `Bulk status failed: ${bulkUp.status}`);
      assert.equal(bulkUp.data.affected, 2);

      const tasksAfter = await admin.http.get('/api/tasks');
      const m1 = tasksAfter.data.find((x) => x.id === t1.data.id);
      const m2 = tasksAfter.data.find((x) => x.id === dup.data.id);
      assert.equal(m1.status, 'done');
      assert.equal(m2.status, 'done');

      const bulkDel = await admin.http.post('/api/tasks/bulk', {
        ids: [t1.data.id, dup.data.id],
        action: 'delete',
      });
      assert.ok(bulkDel.ok);
      assert.equal(bulkDel.data.affected, 2);
    });

    await step('2. EkoApprovals: CSV Export includes BOM & created approval row', async () => {
      const title = `Thanh toán R3 ${Date.now()}`;
      const ap = await admin.http.post('/api/approvals', {
        type: 'expense',
        title,
        amount_vnd: 5500000,
        reason: 'Chi phí kiểm thử R3',
      });
      assert.ok(ap.ok, `Approval create failed: ${ap.status}`);

      const csv = await admin.http.get('/api/approvals/export/csv');
      assert.equal(csv.status, 200);
      assert.ok(String(csv.headers.get('content-type') || '').includes('text/csv'));
      assert.ok(csv.rawText.includes('"Mã phiếu","Tiêu đề"'));
      assert.ok(csv.rawText.includes(title));
    });

    await step('3. EkoVault: Prune older .ekobak snapshots keeps latest N and deletes files from disk', async () => {
      const paths = [];
      for (let i = 0; i < 3; i++) {
        const res = await admin.http.post('/api/admin/vault/backup', {});
        assert.ok(res.ok, `Backup ${i + 1} failed: ${res.status}`);
        paths.push(res.data.backup.storage_path);
        await new Promise((r) => setTimeout(r, 30));
      }

      const pruned = await admin.http.post('/api/admin/vault/backups/prune', { keep: 1 });
      assert.ok(pruned.ok, `Prune failed: ${pruned.status}`);
      assert.ok(pruned.data.deleted_count >= 2);
      assert.equal(pruned.data.remaining_count, 1);

      const list = await admin.http.get('/api/admin/vault/backups');
      assert.equal(list.data.backups.length, 1);
      const survivorId = list.data.backups[0].id;
      assert.ok(!fs.existsSync(paths[0]) || !fs.existsSync(paths[1]), 'Pruned backup files must be deleted from disk');

      const del = await admin.http.del(`/api/admin/vault/backups/${encodeURIComponent(survivorId)}`);
      assert.ok(del.ok);
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) {
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }

  console.log(`\nPASS: test-r3-deep-upgrade (${passed} checks)`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
