import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R92: voice notes upload as plain audio and play inline.

const TEST_PORT = 4001;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r92-voice-'));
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
  const base = `http://127.0.0.1:${TEST_PORT}`;

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const dm = await sender.post('/api/channels/dm', { target_user_id: 'u-ducminh' });
    const chId = dm.data.id;
    let file;

    await step('1. A recording labelled with a codec is stored as plain audio', async () => {
      const fd = new FormData();
      fd.append('files', new Blob([Buffer.alloc(2048, 1)], { type: 'audio/webm;codecs=opus' }), 'voice-20261219-101500.webm');
      fd.append('channel_id', chId);
      const r = await fetch(`${base}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${sender.token}` }, body: fd });
      const data = await r.json();
      assert.equal(r.status, 201, JSON.stringify(data));
      file = (Array.isArray(data) ? data : data.files || [])[0];
      assert.equal(file.mime_type, 'audio/webm');
      assert.equal(file.category, 'audio');
    });

    await step('2. It is served to play inline, not forced to download', async () => {
      const r = await fetch(`${base}${file.url}`, { headers: { Authorization: `Bearer ${sender.token}` } });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'audio/webm');
      assert.equal(r.headers.get('content-disposition'), null);
    });

    await step('3. It can be sent as a message with no text', async () => {
      const m = await sender.post(`/api/channels/${chId}/messages`, { content: '', attachments: [file] });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      assert.equal(m.data.attachments?.[0]?.mime_type, 'audio/webm');
    });

    console.log(`ALL ${passed} R92 VOICE NOTE TESTS PASSED!`);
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
