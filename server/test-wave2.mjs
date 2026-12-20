import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3855;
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-wave2-'));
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
    const hdr = { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' };

    // 1. Notion Nested Docs (parent_id, full_width, show_cover)
    const boot = await fetch(`${BASE}/api/bootstrap`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.ok(boot.docs.some((d) => d.parent_id), 'Expected seeded nested sub-page with parent_id');

    const childRes = await fetch(`${BASE}/api/docs`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        title: 'Wave2 Subpage QA',
        parent_id: 'note-daily-standup',
        full_width: true,
        show_cover: true,
        blocks: [{ id: 'b1', type: 'toggle', text: 'Toggle test', open: true, childrenText: 'Hidden body' }],
      }),
    });
    assert.equal(childRes.status, 201);
    const child = await childRes.json();
    assert.equal(child.parent_id, 'note-daily-standup');
    assert.equal(child.full_width, true);
    assert.equal(child.show_cover, true);
    await fetch(`${BASE}/api/docs/${child.id}`, { method: 'DELETE', headers: hdr });

    // 2. Telegram Merge-Forward
    for (const content of ['Wave2 tin 1', 'Wave2 tin 2']) {
      const sent = await fetch(`${BASE}/api/channels/ch-general/messages`, { method: 'POST', headers: hdr, body: JSON.stringify({ content }) });
      assert.equal(sent.status, 201);
    }
    const msgs = await fetch(`${BASE}/api/channels/ch-general/messages`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.ok(msgs.length >= 2);
    const mergeRes = await fetch(`${BASE}/api/messages/merge-forward`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        message_ids: [msgs[0].id, msgs[1].id],
        target_channel_id: 'ch-dev',
        title: 'Gộp tin nhắn QA Wave2',
      }),
    });
    assert.equal(mergeRes.status, 201);
    const merged = await mergeRes.json();
    assert.equal(merged.card_type, 'merged');
    assert.equal(merged.card_payload.count, 2);
    await fetch(`${BASE}/api/messages/${merged.id}`, { method: 'DELETE', headers: hdr });

    // 3. Lark Calendar (events + taskDeadlines + create/delete)
    const cal = await fetch(`${BASE}/api/calendar?month=2026-11`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.ok(cal.events.length >= 5, 'Expected >= 5 seeded November events');
    assert.ok(Array.isArray(cal.taskDeadlines));

    const newEv = await fetch(`${BASE}/api/calendar`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        title: 'Cuộc họp QA Wave2',
        event_date: '2026-11-28',
        start_time: '14:00',
        end_time: '15:00',
        event_type: 'review',
      }),
    });
    assert.equal(newEv.status, 201);
    const ev = await newEv.json();
    assert.equal(ev.title, 'Cuộc họp QA Wave2');
    await fetch(`${BASE}/api/calendar/${ev.id}`, { method: 'DELETE', headers: hdr });

    console.log('✅ Wave 2 Full Suite PASSED (Notion Nested Tree, Telegram Merge-Forward, Lark Calendar)');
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
  console.error('❌ Wave 2 Test FAILED:', err);
  process.exit(1);
});
