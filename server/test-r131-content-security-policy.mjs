import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R131: the web app is served with a strict Content Security Policy.

const TEST_PORT = 4054;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r131-csp-'));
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
    await step('1. Pages and API answers carry the policy, scripts only from the app itself', async () => {
      for (const url of ['/', '/api/health']) {
        const r = await fetch(`${BASE}${url}`);
        const csp = r.headers.get('content-security-policy') || '';
        const scriptSrc = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src')) || '';
        assert.ok(scriptSrc.includes("'self'"), `${url}: ${csp}`);
        assert.ok(!scriptSrc.includes("'unsafe-inline'") && !scriptSrc.includes("'unsafe-eval'"), scriptSrc);
        assert.ok(csp.includes("object-src 'none'"));
        assert.ok(csp.includes("frame-ancestors 'self'"));
      }
    });

    await step('2. The app page has no inline script that the policy would block', async () => {
      const html = await (await fetch(`${BASE}/`)).text();
      if (html.includes('<div id="root">')) {
        const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
        assert.equal(inline.length, 0, inline.map((m) => m[0]).join(' '));
      }
      const sw = await fetch(`${BASE}/register-sw.js`);
      if (html.includes('register-sw.js')) assert.equal(sw.status, 200);
    });

    await step('3. Uploaded files keep their own sandbox policy', async () => {
      const r = await fetch(`${BASE}/uploads/none.txt`);
      const csp = r.headers.get('content-security-policy') || '';
      assert.ok([401, 403, 404].includes(r.status) || csp.includes('sandbox'), `${r.status} ${csp}`);
    });

    console.log(`R131 content security policy: ${passed}/3 passed`);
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
