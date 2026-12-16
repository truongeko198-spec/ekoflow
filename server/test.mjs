import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

const TEST_PORT = 3849;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-core-test-'));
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

async function runTests() {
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

    // 1. Auth & Bootstrap
    const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    assert.ok(loginRes.token);
    const token = loginRes.token;
    const authHdr = { Authorization: `Bearer ${token}` };
    const jsonHdr = { ...authHdr, 'Content-Type': 'application/json' };

    const boot = await fetch(`${BASE}/api/bootstrap`, { headers: authHdr }).then((r) => r.json());
    assert.ok(boot.users.length >= 6);
    assert.equal(boot.skills.length, 12);
    assert.ok(boot.channels.length >= 7);

    // 2. Two WebSocket clients real-time broadcast check (authenticated)
    const ws1 = new WebSocket(`ws://localhost:${TEST_PORT}/ws?token=${encodeURIComponent(token)}`);
    const ws2 = new WebSocket(`ws://localhost:${TEST_PORT}/ws?token=${encodeURIComponent(token)}`);
    await Promise.all([
      new Promise((res) => ws1.on('open', res)),
      new Promise((res) => ws2.on('open', res)),
    ]);

    const wsReceived = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS broadcast timeout')), 4000);
      ws2.on('message', (raw) => {
        const pkt = JSON.parse(raw.toString());
        if (pkt.type === 'message:created' && pkt.payload.content === 'EkoFlow WS test ping') {
          clearTimeout(timer);
          resolve(pkt.payload);
        }
      });
    });

    // 3. Message CRUD + Reaction + Pin + Delete
    const createdMsg = await fetch(`${BASE}/api/channels/ch-general/messages`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ content: 'EkoFlow WS test ping' }),
    }).then((r) => r.json());
    assert.equal(createdMsg.content, 'EkoFlow WS test ping');
    const wsMsg = await wsReceived;
    assert.equal(wsMsg.id, createdMsg.id);

    const reacted = await fetch(`${BASE}/api/messages/${createdMsg.id}/reactions`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ emoji: '🔥' }),
    }).then((r) => r.json());
    assert.deepEqual(reacted.reactions['🔥'], ['u-minhanh']);

    await fetch(`${BASE}/api/messages/${createdMsg.id}`, { method: 'DELETE', headers: authHdr });

    // 4. Multipart Vietnamese UTF-8 file upload + download byte check
    const payloadText = 'Báo cáo KPI chiến dịch KOC 12.12 — EkoTech Agency 🚀';
    const form = new FormData();
    form.append('uploader_id', 'u-minhanh');
    form.append('channel_id', 'ch-general');
    form.append('files', new Blob([payloadText], { type: 'text/plain; charset=utf-8' }), 'Báo cáo Q4 EkoTech.txt');

    const upRes = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: authHdr, body: form }).then((r) => r.json());
    assert.equal(upRes.files.length, 1);
    const uploaded = upRes.files[0];
    assert.equal(uploaded.original_name, 'Báo cáo Q4 EkoTech.txt');

    const dlText = await fetch(`${BASE}${uploaded.url}?download=1`, { headers: authHdr }).then((r) => r.text());
    assert.equal(dlText, payloadText);
    await fetch(`${BASE}/api/files/${uploaded.id}`, { method: 'DELETE', headers: authHdr });

    // 5. Tasks CRUD
    const task = await fetch(`${BASE}/api/tasks`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ title: 'Test Task Automated', priority: 'high', assignee_id: 'u-giahuy' }),
    }).then((r) => r.json());
    assert.equal(task.status, 'todo');
    const patchedTask = await fetch(`${BASE}/api/tasks/${task.id}`, {
      method: 'PATCH',
      headers: jsonHdr,
      body: JSON.stringify({ status: 'done' }),
    }).then((r) => r.json());
    assert.equal(patchedTask.status, 'done');
    await fetch(`${BASE}/api/tasks/${task.id}`, { method: 'DELETE', headers: authHdr });

    // 6. Docs CRUD (soft-delete + restore under R21)
    const doc = await fetch(`${BASE}/api/docs`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ title: 'Test Doc Automated', blocks: [{ id: '1', type: 'p', text: 'Hello' }] }),
    }).then((r) => r.json());
    assert.equal(doc.title, 'Test Doc Automated');
    const delDoc = await fetch(`${BASE}/api/docs/${doc.id}`, { method: 'DELETE', headers: authHdr }).then((r) => r.json());
    assert.equal(delDoc.ok, true);
    assert.ok(delDoc.deleted_at);

    // 7. Search & Skills Toggle
    const searchRes = await fetch(`${BASE}/api/search?q=EkoTech`, { headers: authHdr }).then((r) => r.json());
    assert.ok(searchRes.docs.length >= 1);

    const toggledOff = await fetch(`${BASE}/api/skills/okr`, {
      method: 'PATCH',
      headers: jsonHdr,
      body: JSON.stringify({ enabled: false }),
    }).then((r) => r.json());
    assert.equal(toggledOff.enabled, false);
    await fetch(`${BASE}/api/skills/okr`, {
      method: 'PATCH',
      headers: jsonHdr,
      body: JSON.stringify({ enabled: true }),
    });

    ws1.close();
    ws2.close();
    console.log('ALL EKOFLOW API & WEBSOCKET TESTS PASSED');
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
