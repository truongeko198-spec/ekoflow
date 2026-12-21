import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// R134: wrong field types get a clear 400 instead of a server error.

const TEST_PORT = 4057;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r134-mail-tls-'));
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
  const { shouldVerifyMailTls } = await import(pathToFileURL(path.join('d:\\ekoflow', 'server', 'mailGateway.mjs')).href);

  await step('1. Mail TLS certificates are verified unless the account opts out', async () => {
    const saved = process.env.EKOFLOW_MAIL_TLS_INSECURE;
    delete process.env.EKOFLOW_MAIL_TLS_INSECURE;
    assert.equal(shouldVerifyMailTls({}), true);
    assert.equal(shouldVerifyMailTls({ tls_allow_self_signed: 0 }), true);
    assert.equal(shouldVerifyMailTls({ tls_allow_self_signed: 1 }), false);
    process.env.EKOFLOW_MAIL_TLS_INSECURE = '1';
    assert.equal(shouldVerifyMailTls({}), false);
    if (saved === undefined) delete process.env.EKOFLOW_MAIL_TLS_INSECURE;
    else process.env.EKOFLOW_MAIL_TLS_INSECURE = saved;
  });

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

    await step('2. The self-signed option is saved on create and update', async () => {
      const created = await admin.post('/api/mail/accounts', {
        email_address: 'r134@example.com',
        smtp_host: 'smtp.example.com',
        smtp_port: 587,
        imap_host: 'imap.example.com',
        imap_port: 993,
        app_password: 'secret-pass',
      });
      assert.ok(created.status === 200 || created.status === 201, JSON.stringify(created.data));
      const id = created.data.id || created.data.account?.id;
      assert.ok(id, JSON.stringify(created.data));
      const db = new DatabaseSync(TMP_DB);
      const read = () => db.prepare('SELECT tls_allow_self_signed FROM mail_accounts WHERE id = ?').get(id).tls_allow_self_signed;
      assert.equal(read(), 0);
      const on = await admin.patch(`/api/mail/accounts/${id}`, { tls_allow_self_signed: true });
      assert.equal(on.status, 200, JSON.stringify(on.data));
      assert.equal(read(), 1);
      const off = await admin.patch(`/api/mail/accounts/${id}`, { tls_allow_self_signed: false });
      assert.equal(off.status, 200);
      assert.equal(read(), 0);
      db.close();
    });

    console.log(`R134 mail TLS: ${passed}/2 passed`);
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
