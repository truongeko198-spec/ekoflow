import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R116: the demo workspace starts with empty channels. The seeded chat posts read like
// developer notes ("Phase 1 ... RBAC ... SHA-256", "CAS Chunk Store ...") and are gone;
// what they pointed at (the approval, the tasks) still exists on its own.

const TEST_PORT = 4038;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r116-seed-'));

let passed = 0;
const TOTAL = 3;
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
  for (let i = 0; i < 120; i++) {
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
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  return { get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b) };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: path.join(TMP_ROOT, 'data', 'ekoflow-v2.db'),
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errText = '';
  proc.stderr.on('data', (d) => (errText += d.toString()));
  try {
    await waitForHealth();
    const login = await makeClient().post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    const admin = makeClient(login.data.token);

    await step('1. Demo channels open empty: no seeded chat posts', async () => {
      for (const ch of ['ch-general', 'ch-koc', 'ch-dev']) {
        const r = await admin.get(`/api/channels/${ch}/messages`);
        assert.equal(r.status, 200, `${ch}: ${JSON.stringify(r.data)}`);
        const list = Array.isArray(r.data) ? r.data : r.data.messages || [];
        assert.equal(list.length, 0, `${ch} should start empty, got: ${list.map((m) => m.content).join(' | ')}`);
      }
    });

    await step('2. No unread badge or pin points at a removed post', async () => {
      const r = await admin.get('/api/channels');
      assert.equal(r.status, 200);
      const list = Array.isArray(r.data) ? r.data : r.data.channels || [];
      for (const ch of list.filter((c) => ['ch-general', 'ch-koc', 'ch-dev'].includes(c.id))) {
        assert.ok(!ch.unread_count, `${ch.id} shows ${ch.unread_count} unread with no messages`);
        assert.ok(!ch.pinned_message_id, `${ch.id} pins a removed message`);
      }
    });

    await step('3. The seeded approval and tasks are still there', async () => {
      const appr = await admin.get('/api/approvals/app-01/flow');
      assert.equal(appr.status, 200, `app-01 should remain: ${JSON.stringify(appr.data)}`);
      const tasks = await admin.get('/api/tasks');
      assert.equal(tasks.status, 200);
      const list = Array.isArray(tasks.data) ? tasks.data : tasks.data.tasks || [];
      assert.ok(list.some((t) => t.id === 'task-01'), 'task-01 should remain');
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R116 demo workspace has no seeded chat posts: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
