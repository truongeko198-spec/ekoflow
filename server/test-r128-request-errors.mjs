import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R128: a failing request never takes the server down.

const TEST_PORT = 4051;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r128-errors-'));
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
    const member = await loginAs('ducminh@ekotech.io.vn', UA);
    const manager = await loginAs('giahuy@ekotech.io.vn', UA);

    await step('1. A malformed chat message gets an error reply and the server keeps running', async () => {
      const group = await manager.post('/api/channels', { name: 'R128 Nhóm', visibility: 'private', member_ids: ['u-ducminh'] });
      assert.equal(group.status, 201);
      const bad = await member.post(`/api/channels/${group.data.id}/messages`, { content: 12345 });
      assert.ok(bad.status >= 400 && bad.status < 600, String(bad.status));
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(proc.exitCode, null, 'server process must still be running');
      const health = await fetch(`${BASE}/api/health`);
      assert.equal(health.status, 200);
    });

    await step('2. Async handlers that throw reach the error handler with a generic message', async () => {
      const { createRequire } = await import('node:module');
      const req = createRequire(new URL('./package.json', import.meta.url));
      const express = req('express');
      const { installAsyncErrorForwarding } = await import(new URL('./middleware/asyncErrors.mjs', import.meta.url));
      const { errorHandler } = await import(new URL('./middleware/security.mjs', import.meta.url));
      installAsyncErrorForwarding();
      const app = express();
      app.get('/boom', async () => {
        throw new Error('SQLITE_ERROR: no such column secret_col');
      });
      app.get('/bad', async () => {
        const err = new Error('Thiếu dữ liệu');
        err.statusCode = 400;
        throw err;
      });
      app.use(errorHandler);
      const srv = app.listen(0);
      const port = srv.address().port;
      try {
        const boom = await fetch(`http://127.0.0.1:${port}/boom`);
        assert.equal(boom.status, 500);
        const body = await boom.json();
        assert.ok(!JSON.stringify(body).includes('secret_col'));
        const bad = await fetch(`http://127.0.0.1:${port}/bad`);
        assert.equal(bad.status, 400);
        assert.equal((await bad.json()).error, 'Thiếu dữ liệu');
      } finally {
        srv.close();
      }
    });

    await step('3. Cookies are shared only with the app\'s own origins', async () => {
      const probe = async (origin) => {
        const r = await fetch(`${BASE}/api/health`, { headers: origin ? { Origin: origin } : {} });
        return { allowOrigin: r.headers.get('access-control-allow-origin'), creds: r.headers.get('access-control-allow-credentials') };
      };
      const evil = await probe('https://evil.example');
      assert.equal(evil.allowOrigin, 'https://evil.example');
      assert.equal(evil.creds, null);
      assert.equal((await probe(BASE)).creds, 'true');
      assert.equal((await probe('capacitor://localhost')).creds, 'true');
      assert.equal((await probe('null')).creds, null);
    });

    console.log(`R128 request errors: ${passed}/3 passed`);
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
