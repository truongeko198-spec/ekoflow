import assert from 'node:assert/strict';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R65: webhooks and automation actions never post into the server's own network.

const TEST_PORT = 3981;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r65-'));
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

async function run() {
  let hits = 0;
  const receiver = http.createServer((req, res) => {
    hits += 1;
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"internal":"secret-config"}');
  });
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  const LOCAL = `http://127.0.0.1:${receiver.address().port}/hook`;

  const proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  try {
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('1. Company webhooks cannot be pointed at internal addresses', async () => {
      for (const url of [
        LOCAL,
        'http://localhost:8080/x',
        'http://127.1/x',
        'http://0x7f000001/x',
        'http://[::1]/x',
        'http://169.254.169.254/latest/meta-data',
        'http://10.0.0.5/hook',
        'http://192.168.1.10/hook',
        'http://metadata.google.internal/x',
        'https://user:pw@example.com/hook',
      ]) {
        const r = await admin.post('/api/admin/webhooks', { name: 'R65', url });
        assert.equal(r.status, 400, `${url} -> ${r.status} ${JSON.stringify(r.data)}`);
      }
      const ok = await admin.post('/api/admin/webhooks', { name: 'R65 ok', url: 'https://hooks.example.com/ekoflow' });
      assert.equal(ok.status, 201, JSON.stringify(ok.data));
      const patch = await admin.patch(`/api/admin/webhooks/${ok.data.id}`, { url: LOCAL });
      assert.equal(patch.status, 400);
    });

    await step('2. Base automation webhook actions are checked the same way', async () => {
      const t = await member.post('/api/base/tables', { name: 'R65 bảng' });
      assert.equal(t.status, 201);
      const bad = await member.post(`/api/base/tables/${t.data.id}/automations`, {
        name: 'R65 hook',
        trigger: { event: 'record_created' },
        action: { type: 'webhook', webhook_url: 'http://169.254.169.254/latest' },
      });
      assert.equal(bad.status, 400, JSON.stringify(bad.data));
      const nested = await member.post(`/api/base/tables/${t.data.id}/automations`, {
        name: 'R65 hook 2',
        trigger: { event: 'record_created' },
        action: { type: 'remind_notify', actions: [{ type: 'webhook', webhook_url: LOCAL }] },
      });
      assert.equal(nested.status, 400);
      const good = await member.post(`/api/base/tables/${t.data.id}/automations`, {
        name: 'R65 hook ok',
        trigger: { event: 'record_created' },
        action: { type: 'webhook', webhook_url: 'https://hooks.example.com/base' },
      });
      assert.equal(good.status, 201, JSON.stringify(good.data));
      const patch = await member.patch(`/api/base/automations/${good.data.id}`, { action: { type: 'webhook', webhook_url: LOCAL } });
      assert.equal(patch.status, 400, JSON.stringify(patch.data));
    });

    await step('3. Approval-flow webhook nodes are checked when the flow is saved', async () => {
      const r = await admin.post('/api/workflows/templates', {
        name: 'R65 flow',
        type: 'expense',
        process_graph: { version: 1, nodes: [{ id: 'wh-1', type: 'webhook', label: 'Hook', webhook_url: 'http://10.1.2.3/hook' }] },
      });
      assert.equal(r.status, 400, JSON.stringify(r.data));
    });

    await step('4. An old webhook that already points inside is refused at send time and nothing is read back', async () => {
      const ok = await admin.post('/api/admin/webhooks', { name: 'R65 legacy', url: 'https://hooks.example.com/legacy' });
      assert.equal(ok.status, 201);
      const db = new DatabaseSync(TMP_DB);
      db.prepare('UPDATE enterprise_webhooks SET url = ? WHERE id = ?').run(LOCAL, ok.data.id);
      db.close();
      const test = await admin.post(`/api/admin/webhooks/${ok.data.id}/test`, {});
      const delivery = test.data.delivery || test.data;
      assert.equal(Boolean(delivery.success), false, JSON.stringify(test.data));
      assert.ok(!String(delivery.response_body || '').includes('secret-config'), 'internal response is not stored');
      assert.match(String(delivery.response_body || ''), /mạng nội bộ/);
      assert.equal(hits, 0, 'the internal receiver was never called');
    });

    console.log(`ALL ${passed} R65 SAFE WEBHOOK TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    proc.kill();
    receiver.close();
    await sleep(400);
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
