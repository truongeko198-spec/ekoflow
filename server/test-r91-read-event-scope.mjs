import WebSocket from 'ws';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R91: read updates only reach the chat's members.

const TEST_PORT = 4000;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r91-reads-'));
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function openSocket(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    ws.on('message', (raw) => {
      try {
        events.push(JSON.parse(raw.toString()));
      } catch {
        /* ignore */
      }
    });
    ws.on('open', () => resolve({ ws, events }));
    ws.on('error', reject);
  });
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

  const readEvents = (sock) => sock.events.filter((e) => e.type === 'channel:reads_updated');

  try {
    const sender = await login('giahuy@ekotech.io.vn');
    const reader = await login('ducminh@ekotech.io.vn');
    const outsider = await login('linhchi@ekotech.io.vn');
    const dm = await sender.post('/api/channels/dm', { target_user_id: 'u-ducminh' });
    assert.ok([200, 201].includes(dm.status), JSON.stringify(dm.data));
    const chId = dm.data.id;
    assert.equal((await sender.post(`/api/channels/${chId}/messages`, { content: 'r91 hi' })).status, 201);

    const senderSock = await openSocket(sender.token);
    const outsiderSock = await openSocket(outsider.token);
    const readerSock = await openSocket(reader.token);

    await step('1. Reading a DM tells the other member, with how far it was read', async () => {
      assert.equal((await reader.post(`/api/channels/${chId}/read`, {})).status, 200);
      await sleep(300);
      const ev = readEvents(senderSock).find((e) => e.payload.channel_id === chId);
      assert.ok(ev, 'sender heard the read');
      assert.equal(ev.payload.user_id, 'u-ducminh');
      assert.ok(ev.payload.last_read_at);
    });

    await step('2. Someone outside the DM hears nothing about it', async () => {
      assert.equal(readEvents(outsiderSock).length, 0, JSON.stringify(readEvents(outsiderSock)));
    });

    await step('3. Mark-all-read only reaches the reader', async () => {
      const before = { s: readEvents(senderSock).length, o: readEvents(outsiderSock).length };
      assert.equal((await reader.post('/api/channels/mark-all-read', {})).status, 200);
      await sleep(300);
      assert.equal(readEvents(senderSock).length, before.s);
      assert.equal(readEvents(outsiderSock).length, before.o);
      assert.ok(readEvents(readerSock).some((e) => !e.payload.channel_id && e.payload.user_id === 'u-ducminh'));
    });

    for (const s of [senderSock, outsiderSock, readerSock]) s.ws.close();
    console.log(`ALL ${passed} R91 READ EVENT SCOPE TESTS PASSED!`);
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
