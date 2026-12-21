import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R132: the app loads open tasks plus recent finished ones; older finished tasks load on request.

const TEST_PORT = 4055;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r132-tasks-'));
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
      "INSERT INTO tasks (id, org_id, title, status, priority, assignee_id, created_at, completed_at, parent_task_id, visibility) VALUES (?, 'org-ekotech', ?, ?, 'medium', 'u-giahuy', ?, ?, ?, 'org')",
    );
    const old = Date.parse('2024-03-01T00:00:00Z');
    for (let i = 0; i < 30; i++) {
      const at = new Date(old + i * 3600000).toISOString();
      ins.run(`task-r132-old-${i}`, `R132 cũ ${i}`, 'done', at, at, null);
    }
    const recentAt = new Date(Date.now() - 2 * 86400000).toISOString();
    ins.run('task-r132-recent', 'R132 mới xong', 'done', recentAt, recentAt, null);
    ins.run('task-r132-parent', 'R132 việc mẹ', 'todo', recentAt, null, null);
    ins.run('task-r132-child', 'R132 việc con xong lâu', 'done', new Date(old).toISOString(), new Date(old).toISOString(), 'task-r132-parent');
    raw.close();

    const admin = await loginAs('minhanh@ekotech.io.vn', UA);
    let boot;

    await step('1. Bootstrap keeps open tasks, recent finished ones and finished subtasks of open tasks', async () => {
      boot = await admin.get('/api/bootstrap');
      assert.equal(boot.status, 200);
      const ids = new Set(boot.data.tasks.map((t) => t.id));
      assert.ok(ids.has('task-r132-parent'));
      assert.ok(ids.has('task-r132-recent'));
      assert.ok(ids.has('task-r132-child'));
      assert.ok(!ids.has('task-r132-old-0'));
      assert.ok(boot.data.tasks_done_cursor, 'older finished tasks should be reachable');
    });

    await step('2. Older finished tasks page in without overlap', async () => {
      const seen = new Set(boot.data.tasks.map((t) => t.id));
      let cursor = boot.data.tasks_done_cursor;
      const loaded = [];
      for (let i = 0; i < 10 && cursor; i++) {
        const page = await admin.get(`/api/tasks/done-history?before=${encodeURIComponent(cursor)}&limit=7`);
        assert.equal(page.status, 200);
        for (const t of page.data.items) {
          assert.equal(t.status, 'done');
          if (t.id !== 'task-r132-child') assert.ok(!seen.has(t.id), `duplicate ${t.id}`);
          seen.add(t.id);
          loaded.push(t.id);
        }
        cursor = page.data.next_cursor;
      }
      for (let i = 0; i < 30; i++) assert.ok(seen.has(`task-r132-old-${i}`), `missing old ${i}`);
      assert.equal((await admin.get('/api/tasks/done-history')).status, 400);
    });

    await step('3. Private tasks of others stay hidden in history', async () => {
      const { DatabaseSync: D } = await import('node:sqlite');
      const r = new D(TMP_DB);
      const at = new Date(old - 86400000).toISOString();
      r.prepare(
        "INSERT INTO tasks (id, org_id, title, status, priority, assignee_id, created_by, created_at, completed_at, visibility) VALUES ('task-r132-private', 'org-ekotech', 'R132 riêng', 'done', 'medium', 'u-giahuy', 'u-giahuy', ?, ?, 'private')",
      ).run(at, at);
      r.close();
      const member = await loginAs('ducminh@ekotech.io.vn', UA);
      const page = await member.get(`/api/tasks/done-history?before=${encodeURIComponent(new Date().toISOString())}&limit=500`);
      assert.equal(page.status, 200);
      assert.ok(!page.data.items.some((t) => t.id === 'task-r132-private'));
    });

    console.log(`R132 bootstrap done tasks: ${passed}/3 passed`);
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
