import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

// R129: realtime follows the company two-factor rule.

const TEST_PORT = 4052;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r129-ws2fa-'));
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

  const setPolicy = async (value) => {
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(TMP_DB);
    const row = raw.prepare("SELECT policies_json FROM organizations WHERE id = 'org-ekotech'").get();
    const p = JSON.parse(row.policies_json || '{}');
    p.require_2fa = value;
    raw.prepare("UPDATE organizations SET policies_json = ? WHERE id = 'org-ekotech'").run(JSON.stringify(p));
    raw.close();
  };

  const openSocket = (token, viaHello) =>
    new Promise((resolve) => {
      const url = `ws://127.0.0.1:${TEST_PORT}/ws`;
      const ws = new WebSocket(url, viaHello ? undefined : { headers: { Authorization: `Bearer ${token}` } });
      const timer = setTimeout(() => {
        ws.close();
        resolve({ closed: false });
      }, 1500);
      ws.onopen = () => {
        if (viaHello) ws.send(JSON.stringify({ type: 'hello', token }));
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        resolve({ closed: true, code: ev.code });
      };
    });

  try {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0';
    const member = await loginAs('ducminh@ekotech.io.vn', UA);

    await step('1. Without the rule, realtime connects normally', async () => {
      assert.equal((await openSocket(member.token, false)).closed, false);
    });

    await step('2. When the company requires 2FA, users without it get no realtime feed', async () => {
      await setPolicy('all');
      const byQuery = await openSocket(member.token, false);
      assert.equal(byQuery.closed, true);
      assert.equal(byQuery.code, 4428);
      const byHello = await openSocket(member.token, true);
      assert.equal(byHello.closed, true);
      assert.equal(byHello.code, 4428);
    });

    await step('3. An admins-only rule leaves members connected', async () => {
      await setPolicy('admins');
      assert.equal((await openSocket(member.token, false)).closed, false);
      const admin = await loginAs('minhanh@ekotech.io.vn', UA);
      const adminSock = await openSocket(admin.token, false);
      assert.equal(adminSock.code, 4428);
    });

    console.log(`R129 realtime two-factor: ${passed}/3 passed`);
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
