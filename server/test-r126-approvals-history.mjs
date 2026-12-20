import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R126: the app loads open approvals plus recent closed ones; older ones load on request.

const TEST_PORT = 4049;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r126-approvals-'));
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


async function loginAs(email, ua) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return makeClient(data.token);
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
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  try {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0';
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(TMP_DB);
    const ins = raw.prepare(
      "INSERT INTO approvals (id, org_id, type, title, requester_id, amount_vnd, date_range, reason, status, created_at) VALUES (?, 'org-ekotech', 'expense', ?, 'u-giahuy', 0, '', '', ?, ?)",
    );
    const base = Date.parse('2024-01-01T00:00:00Z');
    for (let i = 0; i < 260; i++) {
      ins.run(`ap-r126-${i}`, `R126 cũ ${i}`, i % 2 ? 'approved' : 'rejected', new Date(base + i * 60000).toISOString());
    }
    ins.run('ap-r126-open', 'R126 đang chờ', 'pending', new Date(base - 86400000).toISOString());
    raw.close();

    const admin = await loginAs('minhanh@ekotech.io.vn', UA);
    const member = await loginAs('ducminh@ekotech.io.vn', UA);
    const guest = await loginAs('koc.linh@ekotech.io.vn', UA);

    const isClosed = (a) => a.status !== 'pending' && a.status !== 'cancel_pending';
    let firstPage = [];

    await step('1. Bootstrap keeps every open request and the 200 newest closed ones', async () => {
      const boot = await admin.get('/api/bootstrap');
      assert.equal(boot.status, 200);
      firstPage = boot.data.approvals;
      assert.equal(firstPage.filter(isClosed).length, 200);
      assert.equal(boot.data.approvals_has_more, true);
      assert.ok(firstPage.some((a) => a.id === 'ap-r126-open'), 'old pending request must stay');
      assert.ok(firstPage.some((a) => a.id === 'ap-r126-259'));
      assert.ok(!firstPage.some((a) => a.id === 'ap-r126-0'));
    });

    await step('2. History pages through the rest without overlap', async () => {
      const oldest = firstPage.filter(isClosed).map((a) => a.created_at).sort()[0];
      const page = await admin.get(`/api/approvals/history?before=${encodeURIComponent(oldest)}&limit=200`);
      assert.equal(page.status, 200);
      assert.equal(page.data.has_more, false);
      const ids = new Set(firstPage.map((a) => a.id));
      assert.ok(page.data.items.every((a) => isClosed(a) && !ids.has(a.id)));
      assert.ok(page.data.items.some((a) => a.id === 'ap-r126-0'));
      const total = firstPage.filter(isClosed).length + page.data.items.length;
      assert.ok(total >= 260);
      const small = await admin.get(`/api/approvals/history?before=${encodeURIComponent(oldest)}&limit=10`);
      assert.equal(small.data.items.length, 10);
      assert.equal(small.data.has_more, true);
    });

    await step('3. Members and guests only see requests they may view', async () => {
      const boot = await member.get('/api/bootstrap');
      assert.ok(!boot.data.approvals.some((a) => String(a.id).startsWith('ap-r126-')));
      const page = await member.get('/api/approvals/history');
      assert.equal(page.status, 200);
      assert.ok(!page.data.items.some((a) => String(a.id).startsWith('ap-r126-')));
      const g = await guest.get('/api/approvals/history');
      assert.deepEqual(g.data, { items: [], has_more: false });
    });

    await step('4. An older request opened from a link still loads on its own', async () => {
      const flow = await admin.get('/api/approvals/ap-r126-0/flow');
      assert.equal(flow.status, 200);
      assert.equal(flow.data.approval.id, 'ap-r126-0');
      assert.equal(flow.data.approval.status, 'rejected');
      assert.ok(flow.data.approval.created_at);
      assert.equal((await member.get('/api/approvals/ap-r126-0/flow')).status, 404);
    });

    console.log(`R126 approvals history: ${passed}/4 passed`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
