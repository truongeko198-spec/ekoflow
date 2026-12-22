import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { DatabaseSync } from 'node:sqlite';

// R61: approvals, links and dashboards only show what the viewer may open.

const TEST_PORT = 3977;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r61-'));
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

function serverEnv() {
  return { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
}
function startServer() {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: 'd:\\ekoflow', env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function wsCollect(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    ws.on('message', (raw) => {
      try { events.push(JSON.parse(raw.toString())); } catch {}
    });
    ws.on('open', () => resolve({ ws, events }));
    ws.on('error', reject);
  });
}

async function run() {
  const proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  const sockets = [];
  try {
    // The expense workflow copies u-linhchi (accounting) by default, so she requests and u-ducminh is the bystander.
    const requester = await login('linhchi@ekotech.io.vn');
    const bystander = await login('ducminh@ekotech.io.vn');
    const manager = await login('thaovy@ekotech.io.vn');
    const bystanderWs = await wsCollect(bystander.token);
    const managerWs = await wsCollect(manager.token);
    sockets.push(bystanderWs.ws, managerWs.ws);
    let apId;

    await step('1. An approval is hidden from a colleague who is not part of it', async () => {
      const ap = await requester.post('/api/approvals', { type: 'expense', title: 'R61 tạm ứng riêng', amount_vnd: 5000000, reason: 'R61 lý do riêng' });
      assert.equal(ap.status, 201, JSON.stringify(ap.data));
      apId = ap.data.id || ap.data.approval?.id;
      assert.ok(apId);
      assert.equal((await bystander.get(`/api/approvals/${apId}/flow`)).status, 404);
      assert.equal((await bystander.get(`/api/approvals/${apId}/comments`)).status, 404);
      assert.equal((await bystander.post(`/api/approvals/${apId}/comments`, { content: 'R61 nhìn trộm' })).status, 404);
      const boot = await bystander.get('/api/bootstrap');
      assert.equal(boot.status, 200);
      assert.equal(JSON.stringify(boot.data.approvals || []).includes('R61 tạm ứng riêng'), false);
    });

    await step('2. Requester and a manager who can decide still see it', async () => {
      assert.equal((await requester.get(`/api/approvals/${apId}/flow`)).status, 200);
      assert.equal((await manager.get(`/api/approvals/${apId}/flow`)).status, 200);
      const c = await requester.post(`/api/approvals/${apId}/comments`, { content: 'R61 bình luận' });
      assert.ok(c.status === 200 || c.status === 201, JSON.stringify(c.data));
      const boot = await manager.get('/api/bootstrap');
      assert.ok(JSON.stringify(boot.data.approvals || []).includes('R61 tạm ứng riêng'));
    });

    await step('3. Live approval events only reach people who can see the approval', async () => {
      await sleep(500);
      const leaked = bystanderWs.events.filter((e) => String(e.type || e.event || '').startsWith('approval:') && JSON.stringify(e).includes(apId));
      assert.equal(leaked.length, 0, JSON.stringify(leaked).slice(0, 400));
      const seen = managerWs.events.filter((e) => String(e.type || e.event || '').startsWith('approval:') && JSON.stringify(e).includes(apId));
      assert.ok(seen.length >= 1, 'manager gets approval events');
    });

    await step('4. Someone copied on the approval can see it', async () => {
      const ap = await requester.post('/api/approvals', { type: 'expense', title: 'R61 có cc', amount_vnd: 100000, cc_user_ids: ['u-ducminh'] });
      assert.equal(ap.status, 201, JSON.stringify(ap.data));
      const id = ap.data.id || ap.data.approval?.id;
      assert.equal((await bystander.get(`/api/approvals/${id}/flow`)).status, 200);
    });

    await step('5. Command center lists only approvals the viewer can see', async () => {
      const b = await bystander.get('/api/pulse/command-center');
      assert.equal(b.status, 200, JSON.stringify(b.data));
      assert.equal(JSON.stringify(b.data.bottlenecks.stalled_approvals).includes('R61 tạm ứng riêng'), false);
      const m = await manager.get('/api/pulse/command-center');
      assert.ok(JSON.stringify(m.data.bottlenecks.stalled_approvals).includes('R61 tạm ứng riêng'));
    });

    await step('6. Links never reveal the title of a private doc', async () => {
      const doc = await manager.post('/api/docs', { title: 'R61 Tài liệu kín', visibility: 'private', blocks: [{ id: 'b1', type: 'p', text: 'kín' }] });
      assert.ok(doc.status === 200 || doc.status === 201, JSON.stringify(doc.data));
      const docId = doc.data.id || doc.data.doc?.id;
      const task = await manager.post('/api/tasks', { title: 'R61 việc chung', assignee_id: 'u-ducminh' });
      assert.ok(task.status === 200 || task.status === 201, JSON.stringify(task.data));
      const taskId = task.data.id || task.data.task?.id;
      const link = await manager.post('/api/links', { source_type: 'task', source_id: taskId, target_type: 'doc', target_id: docId });
      assert.ok(link.status === 200 || link.status === 201, JSON.stringify(link.data));
      const back = await bystander.get(`/api/links/backlinks?type=task&id=${taskId}`);
      assert.equal(back.status, 200);
      assert.equal(JSON.stringify(back.data).includes('R61 Tài liệu kín'), false, JSON.stringify(back.data));
      const graph = await bystander.get('/api/links/graph');
      assert.equal(JSON.stringify(graph.data).includes('R61 Tài liệu kín'), false);
      const targets = await bystander.get('/api/links/search-targets?q=R61');
      assert.equal(JSON.stringify(targets.data).includes('R61 Tài liệu kín'), false);
      assert.ok(JSON.stringify(targets.data).includes('R61 việc chung'));
      const own = await bystander.post('/api/links', { source_type: 'task', source_id: taskId, target_type: 'doc', target_id: docId, label: 'x' });
      assert.equal(own.status, 404);
      const pulse = await bystander.get('/api/pulse/command-center');
      assert.equal(JSON.stringify(pulse.data).includes('R61 Tài liệu kín'), false);
      // the owner still sees the link
      const mine = await manager.get(`/api/links/backlinks?type=task&id=${taskId}`);
      assert.ok(JSON.stringify(mine.data).includes('R61 Tài liệu kín'));
    });

    await step('7. Executive summary counts only the viewer\'s own company', async () => {
      const reg = await makeClient().post('/api/auth/register', { name: 'R61 Out', email: 'r61out@example.com', password: 'r61-Pass-123', company_name: 'R61 Co' });
      assert.ok(reg.status === 200 || reg.status === 201, JSON.stringify(reg.data));
      const outsider = makeClient(reg.data.token);
      const s = await outsider.get('/api/work/executive-summary');
      assert.equal(s.status, 200, JSON.stringify(s.data));
      assert.equal(s.data.tasks.total, 0);
      assert.equal(s.data.attendance.late_today, 0);
    });

    console.log(`ALL ${passed} R61 APPROVALS/LINKS PRIVACY TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    for (const s of sockets) try { s.close(); } catch {}
    proc.kill();
    await sleep(400);
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
