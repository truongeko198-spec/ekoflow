import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3854;
const BASE = `http://localhost:${TEST_PORT}`;

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function loginAs(email) {
  return fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  }).then((r) => r.json());
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-v3-wave1-'));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 100),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: tmpDir,
      EKOFLOW_DB_PATH: path.join(tmpDir, 'ekoflow.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const manager = await loginAs('giahuy@ekotech.io.vn');
    const hdr = (tok) => ({ Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' });

    // 1. Bootstrap includes unreadMailCount, spreadsheets, baseTables
    const boot = await fetch(`${BASE}/api/bootstrap`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.ok(typeof boot.unreadMailCount === 'number');
    assert.ok(Array.isArray(boot.spreadsheets) && boot.spreadsheets.length >= 2, 'Expected >= 2 seeded spreadsheets');
    assert.ok(Array.isArray(boot.baseTables) && boot.baseTables.length >= 2, 'Expected >= 2 seeded baseTables');

    // 2. EkoMail: list, send -> internal inbox delivery, share-to-chat, mail->task
    const mailInbox = await fetch(`${BASE}/api/mail?folder=inbox`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.ok(mailInbox.emails.length >= 3, 'Expected seeded inbox emails');

    const sentRes = await fetch(`${BASE}/api/mail`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({
        to_emails: ['giahuy@ekotech.io.vn'],
        subject: 'Wave1 QA Test Mail Delivery',
        body: 'Kiểm tra gửi mail nội bộ & tạo task tự động.',
        priority: 'high',
        labels: ['QA'],
      }),
    });
    assert.equal(sentRes.status, 201);
    const sentMail = await sentRes.json();

    const huyInbox = await fetch(`${BASE}/api/mail?folder=inbox`, { headers: { Authorization: `Bearer ${manager.token}` } }).then((r) => r.json());
    const delivered = huyInbox.emails.find((e) => e.subject === 'Wave1 QA Test Mail Delivery');
    assert.ok(delivered, 'Internal recipient should receive sent email in Inbox');

    const shareRes = await fetch(`${BASE}/api/mail/${delivered.id}/share-to-chat`, {
      method: 'POST',
      headers: hdr(manager.token),
      body: JSON.stringify({ channel_id: 'ch-general' }),
    });
    assert.equal(shareRes.status, 201);
    const sharedMsg = await shareRes.json();
    assert.equal(sharedMsg.card_type, 'mail');

    const toTaskRes = await fetch(`${BASE}/api/mail/${delivered.id}/to-task`, {
      method: 'POST',
      headers: hdr(manager.token),
      body: JSON.stringify({}),
    });
    assert.equal(toTaskRes.status, 201);
    const createdTask = await toTaskRes.json();
    assert.equal(createdTask.title, 'Wave1 QA Test Mail Delivery');

    // Cleanup test mail & task
    await fetch(`${BASE}/api/mail/${sentMail.id}`, { method: 'DELETE', headers: hdr(admin.token) });
    await fetch(`${BASE}/api/mail/${sentMail.id}`, { method: 'DELETE', headers: hdr(admin.token) });
    await fetch(`${BASE}/api/mail/${delivered.id}`, { method: 'DELETE', headers: hdr(manager.token) });
    await fetch(`${BASE}/api/mail/${delivered.id}`, { method: 'DELETE', headers: hdr(manager.token) });
    await fetch(`${BASE}/api/tasks/${createdTask.id}`, { method: 'DELETE', headers: hdr(admin.token) });

    // 3. Lark Sheet: create, patch cells, verify persistence
    const sheetRes = await fetch(`${BASE}/api/sheets`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ title: 'QA Sheet Test' }),
    });
    assert.equal(sheetRes.status, 201);
    const sheet = await sheetRes.json();

    const patchedSheet = await fetch(`${BASE}/api/sheets/${sheet.id}`, {
      method: 'PATCH',
      headers: hdr(admin.token),
      body: JSON.stringify({
        tabs: [{ id: 't1', name: 'Test', cells: { A1: { v: '100' }, A2: { v: '=A1*2' } } }],
      }),
    }).then((r) => r.json());
    assert.equal(patchedSheet.tabs[0].cells.A2.v, '=A1*2');
    await fetch(`${BASE}/api/sheets/${sheet.id}`, { method: 'DELETE', headers: hdr(admin.token) });

    // 4. Lark Base: create record, patch record, export CSV, delete record
    const baseData = await fetch(`${BASE}/api/base/tables/base-crm/records`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    }).then((r) => r.json());
    assert.ok(baseData.records.length >= 6);

    const newRec = await fetch(`${BASE}/api/base/tables/base-crm/records`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ values: { f_name: 'QA Base Client', f_status: 'Báo giá', f_val: 55000000 } }),
    }).then((r) => r.json());
    assert.equal(newRec.values.f_name, 'QA Base Client');

    const updRec = await fetch(`${BASE}/api/base/records/${newRec.id}`, {
      method: 'PATCH',
      headers: hdr(admin.token),
      body: JSON.stringify({ values: { f_status: 'Đã chốt' } }),
    }).then((r) => r.json());
    assert.equal(updRec.values.f_status, 'Đã chốt');

    const csvText = await fetch(`${BASE}/api/base/tables/base-crm/export/csv`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    }).then((r) => r.text());
    assert.ok(csvText.includes('QA Base Client'));

    await fetch(`${BASE}/api/base/records/${newRec.id}`, { method: 'DELETE', headers: hdr(admin.token) });

    console.log('✅ EkoFlow v3.0 Wave 1 Tests PASSED (EkoMail, Lark Sheet, Lark Base, Cross-Module Share & Task)');
  } finally {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.kill('SIGTERM'); } catch { resolve(); }
    });
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error('❌ Wave 1 Test FAILED:', err);
  process.exit(1);
});
