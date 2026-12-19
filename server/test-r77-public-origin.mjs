import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

// R77: links and OAuth callbacks never take their address from spoofable proxy headers.

const TEST_PORT = 3986;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r77-origin-'));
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

const ids = (list) => (Array.isArray(list) ? list.map((t) => t.id) : []);

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      PUBLIC_BASE_URL: '',
      EKOFLOW_TRUST_PROXY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  try {
    const admin = await login('minhanh@ekotech.io.vn');

    await step('1. A forged X-Forwarded-Host does not change the mail OAuth callback address', async () => {
      const r = await fetch(`${BASE}/api/mail/oauth/status`, {
        headers: { Authorization: `Bearer ${admin.token}`, 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(r.status, 200);
      const text = await r.text();
      assert.equal(text.includes('evil.example'), false, text.slice(0, 300));
    });

    await step('2. The helper trusts proxy headers only when told to, and PUBLIC_BASE_URL wins', async () => {
      const { getPublicOrigin } = await import(pathToFileURL(path.join(process.cwd(), 'utils', 'requestOrigin.mjs')).href);
      const req = (headers, protocol = 'http') => ({
        headers,
        protocol,
        get: (k) => headers[String(k).toLowerCase()],
      });
      const saved = { pub: process.env.PUBLIC_BASE_URL, trust: process.env.EKOFLOW_TRUST_PROXY };
      try {
        delete process.env.PUBLIC_BASE_URL;
        delete process.env.EKOFLOW_TRUST_PROXY;
        const spoof = req({ host: 'app.local:3840', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' });
        assert.equal(getPublicOrigin(spoof), 'http://app.local:3840');
        process.env.EKOFLOW_TRUST_PROXY = '1';
        assert.equal(getPublicOrigin(spoof), 'https://evil.example');
        assert.equal(getPublicOrigin(req({ host: 'a.b', 'x-forwarded-host': 'bad host/x' })), 'http://a.b');
        assert.equal(getPublicOrigin(req({ host: 'a.b', 'x-forwarded-proto': 'javascript' })), 'http://a.b');
        assert.equal(getPublicOrigin(req({ host: 'x"><script>' })), 'http://localhost:3840');
        process.env.PUBLIC_BASE_URL = 'https://app.ekoflow.vn/';
        assert.equal(getPublicOrigin(spoof), 'https://app.ekoflow.vn');
      } finally {
        if (saved.pub === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = saved.pub;
        if (saved.trust === undefined) delete process.env.EKOFLOW_TRUST_PROXY;
        else process.env.EKOFLOW_TRUST_PROXY = saved.trust;
      }
    });

    console.log(`ALL ${passed} R77 PUBLIC ORIGIN TESTS PASSED!`);
  } catch (err) {
    console.error(serverErr.slice(-1500));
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
