import WebSocket from 'ws';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R100: chat cards in a personal DM reach the other person live.

const TEST_PORT = 4009;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r100-route-'));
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

  try {
    const me = await login('ducminh@ekotech.io.vn');
    const reg = await makeClient().post('/api/auth/register', {
      name: 'Partner R100',
      email: 'partner.r100@outsideco.vn',
      password: 'Password123',
      company_name: 'OutsideCo R100',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const outsider = makeClient(reg.data.token);
    const outsiderId = reg.data.user.id;
    const req1 = await me.post('/api/contacts/requests', { query: 'partner.r100@outsideco.vn' });
    assert.ok([200, 201].includes(req1.status), JSON.stringify(req1.data));
    assert.equal((await outsider.post(`/api/contacts/requests/${req1.data.request.id}/accept`)).status, 200);
    const dm = await me.post('/api/channels/dm', { target_user_id: outsiderId });
    assert.equal(dm.data.is_personal, true);

    const theirSock = await openSocket(outsider.token);
    const otherOrgSock = await openSocket((await login('linhchi@ekotech.io.vn')).token);
    await sleep(150);

    await step('1. A poll posted in a personal DM reaches the other person live', async () => {
      const p = await me.post('/api/polls', { question: 'r100 chọn ngày?', options: ['Thứ 2', 'Thứ 3'], channel_id: dm.data.id });
      assert.equal(p.status, 201, JSON.stringify(p.data));
      await sleep(300);
      assert.ok(
        theirSock.events.some((e) => e.type === 'message:created' && e.payload.channel_id === dm.data.id && e.payload.card_type === 'poll'),
        'outsider got the poll',
      );
    });

    await step('2. A coworker outside the DM does not', async () => {
      assert.ok(!otherOrgSock.events.some((e) => e.payload?.channel_id === dm.data.id));
    });

    theirSock.ws.close();
    otherOrgSock.ws.close();
    console.log(`ALL ${passed} R100 PERSONAL DM CARD TESTS PASSED!`);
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
