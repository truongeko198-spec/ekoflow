import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R133: wrong field types get a clear 400 instead of a server error.

const TEST_PORT = 4056;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r133-types-'));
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
    const admin = await loginAs('minhanh@ekotech.io.vn', UA);

    await step('1. Text fields with the wrong type are refused with 400', async () => {
      const cases = [
        ['post', '/api/tasks', { title: ['x'] }],
        ['post', '/api/channels', { name: 123 }],
        ['post', '/api/docs', { title: { a: 1 } }],
        ['post', '/api/admin/users', { email: 5, name: 'A' }],
        ['patch', '/api/admin/organization', { name: [] }],
        ['post', '/api/cloud/folders', { name: true }],
      ];
      for (const [method, url, body] of cases) {
        const r = await admin[method](url, body);
        assert.equal(r.status, 400, `${method} ${url} -> ${r.status} ${JSON.stringify(r.data)}`);
        assert.equal(r.data.code, 'INVALID_FIELD_TYPE');
      }
    });

    await step('2. Normal requests still work and shift assignment checks its input', async () => {
      const ok = await admin.post('/api/tasks', { title: 'R133 việc thường' });
      assert.equal(ok.status, 201);
      const assign = await admin.post('/api/attendance/shifts/assign', {});
      assert.equal(assign.status, 400);
      const health = await fetch(`${BASE}/api/health`);
      assert.equal(health.status, 200);
    });

    console.log(`R133 input types: ${passed}/2 passed`);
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
