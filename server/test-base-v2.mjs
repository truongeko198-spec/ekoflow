import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3859;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-base-v2-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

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

  try {
    await waitForHealth();
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const hdr = { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' };

    // 1. Creating a new Base table seeds 2 default views (Tất cả grid & Chờ kiểm tra kanban)
    const table = await fetch(`${BASE}/api/base/tables`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ name: 'EkoBase Step 5 QA' }),
    }).then((r) => r.json());
    assert.ok(table.id);

    const views = await fetch(`${BASE}/api/base/tables/${table.id}/views`, { headers: hdr }).then((r) => r.json());
    assert.ok(views.length >= 2, 'Expected 2 seeded views on new Base table');
    assert.ok(views.some((v) => v.view_type === 'grid') && views.some((v) => v.view_type === 'kanban'));

    // Patch view config (filter + groupBy + colorRules)
    const patchedView = await fetch(`${BASE}/api/base/views/${views[0].id}`, {
      method: 'PATCH',
      headers: hdr,
      body: JSON.stringify({ config: { rowHeight: 'tall', groupBy: 'f_status' } }),
    }).then((r) => r.json());
    assert.equal(patchedView.config.rowHeight, 'tall');
    assert.equal(patchedView.config.groupBy, 'f_status');

    // 2. End-to-End Automation Execution: record_created -> chat_message in ch-general
    const auto = await fetch(`${BASE}/api/base/tables/${table.id}/automations`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        name: 'Báo cáo dòng mới QA',
        enabled: true,
        trigger: { event: 'record_created' },
        action: { type: 'chat_message', channel_id: 'ch-general', template: 'Đã thêm chiến dịch mới: {{f_title}}' },
      }),
    }).then((r) => r.json());
    assert.ok(auto.id);

    const uniqueTitle = `Chiến dịch AutoQA ${Date.now().toString(36)}`;
    const rec = await fetch(`${BASE}/api/base/tables/${table.id}/records`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ values: { f_title: uniqueTitle, f_status: 'Mới' } }),
    }).then((r) => r.json());
    assert.ok(rec.id);

    // Check ch-general received automated EkoBot message
    const msgs = await fetch(`${BASE}/api/channels/ch-general/messages`, { headers: hdr }).then((r) => r.json());
    const botHit = msgs.find((m) => m.content.includes(uniqueTitle) && m.content.includes('[EkoBase'));
    assert.ok(botHit, 'Expected Base Automation to post message into ch-general');

    // Check last_run_at updated
    const autosAfter = await fetch(`${BASE}/api/base/tables/${table.id}/automations`, { headers: hdr }).then((r) => r.json());
    assert.ok(autosAfter.find((a) => a.id === auto.id)?.last_run_at, 'Expected last_run_at timestamp');

    // Cleanup temp automation, bot message & record
    await fetch(`${BASE}/api/base/automations/${auto.id}`, { method: 'DELETE', headers: hdr });
    await fetch(`${BASE}/api/base/records/${rec.id}`, { method: 'DELETE', headers: hdr });
    await fetch(`${BASE}/api/messages/${botHit.id}`, { method: 'DELETE', headers: hdr });

    console.log('ALL STEP 5 EKOBASE V2 VIEWS & AUTOMATION TESTS PASSED!');
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
