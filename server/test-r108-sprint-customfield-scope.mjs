import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// R108: a sprint can only be attached to a project of the user's own company, and only people
// who manage work may add or remove the company-wide task custom fields.

const TEST_PORT = 4026;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r108-scope-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
const TOTAL = 4;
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
  return { token, get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), del: (u) => call('DELETE', u) };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

function startServer() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => (proc.errText += d.toString()));
  return proc;
}

async function run() {
  const proc = startServer();
  try {
    await waitForHealth();
    const manager = await login('giahuy@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const orgId = (await manager.get('/api/auth/me')).data.user.active_org_id;
    const sprintBody = { name: 'R108 Sprint', start_date: '2026-12-01', end_date: '2026-12-14' };

    // A project that belongs to another company.
    const db = new DatabaseSync(TMP_DB);
    try {
      db.prepare(
        "INSERT INTO task_projects (id, org_id, name, code, owner_id, created_at) VALUES ('proj-r108-foreign', 'org-r108-other', 'Foreign', 'FRN', 'u-x', ?)",
      ).run(new Date().toISOString());
    } finally {
      db.close();
    }

    await step('1. A sprint cannot be attached to another company\'s project', async () => {
      const r = await member.post('/api/sprints', { ...sprintBody, project_id: 'proj-r108-foreign' });
      assert.equal(r.status, 404, JSON.stringify(r.data));
      assert.equal(r.data.code, 'PROJECT_NOT_FOUND');
      const missing = await member.post('/api/sprints', { ...sprintBody, project_id: 'proj-does-not-exist' });
      assert.equal(missing.status, 404);
    });

    await step('2. Without a project the sprint goes to the company\'s own first project', async () => {
      const projects = (await manager.get('/api/projects')).data;
      assert.ok(Array.isArray(projects) && projects.length > 0, 'company has projects');
      const r = await member.post('/api/sprints', sprintBody);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.project_id, projects[0].id);
      assert.ok(projects.some((p) => p.id === r.data.project_id));
      const own = await member.post('/api/sprints', { ...sprintBody, project_id: projects[projects.length - 1].id });
      assert.equal(own.status, 201);
      assert.equal(own.data.project_id, projects[projects.length - 1].id);
      void orgId;
    });

    let fieldId;
    await step('3. A regular member cannot add a company-wide custom field; a manager can', async () => {
      const denied = await member.post('/api/tasks/custom-fields', { name: 'R108 Field', field_type: 'text' });
      assert.equal(denied.status, 403, JSON.stringify(denied.data));
      assert.equal(denied.data.code, 'TASK_FIELD_MANAGE_REQUIRED');
      const ok = await manager.post('/api/tasks/custom-fields', { name: 'R108 Field', field_type: 'text' });
      assert.equal(ok.status, 201, JSON.stringify(ok.data));
      fieldId = ok.data.id;
      const list = (await member.get('/api/tasks/custom-fields')).data;
      assert.ok(list.some((f) => f.id === fieldId), 'members still see and use the fields');
    });

    await step('4. Only a manager can remove it', async () => {
      const denied = await member.del(`/api/tasks/custom-fields/${fieldId}`);
      assert.equal(denied.status, 403);
      const ok = await manager.del(`/api/tasks/custom-fields/${fieldId}`);
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R108 sprint and custom field scope: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
