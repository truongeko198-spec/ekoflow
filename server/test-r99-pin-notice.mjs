import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R99: pinning shows who pinned what, with a limit per chat.

const TEST_PORT = 4008;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r99-pins-'));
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

  const messagesOf = async (client, chId) => {
    const r = await client.get(`/api/channels/${chId}/messages?limit=200`);
    return Array.isArray(r.data) ? r.data : r.data.messages || r.data.items || [];
  };

  try {
    const a = await login('giahuy@ekotech.io.vn');
    const b = await login('ducminh@ekotech.io.vn');
    const grp = await a.post('/api/channels', { name: 'R99 Team', visibility: 'private', member_ids: ['u-ducminh'] });
    const chId = grp.data.id;

    await step('1. Pinning posts a notice everyone in the chat sees', async () => {
      const m = await a.post(`/api/channels/${chId}/messages`, { content: 'r99 chốt lịch họp thứ hai 9h' });
      assert.equal((await b.patch(`/api/messages/${m.data.id}`, { is_pinned: true })).status, 200);
      const sys = (await messagesOf(a, chId)).filter((x) => x.msg_type === 'system' && x.content.includes('đã ghim'));
      assert.equal(sys.length, 1);
      assert.ok(sys[0].content.includes('r99 chốt lịch'), sys[0].content);
    });

    await step('2. Unpinning stays quiet', async () => {
      const pinned = (await messagesOf(a, chId)).find((x) => x.is_pinned);
      assert.equal((await b.patch(`/api/messages/${pinned.id}`, { is_pinned: false })).status, 200);
      const sys = (await messagesOf(a, chId)).filter((x) => x.msg_type === 'system' && x.content.includes('ghim'));
      assert.equal(sys.length, 1);
    });

    await step('3. A chat can hold at most 50 pinned messages', async () => {
      const dm = await a.post('/api/channels/dm', { target_user_id: 'u-ducminh' });
      for (let i = 0; i < 50; i++) {
        const m = await a.post(`/api/channels/${dm.data.id}/messages`, { content: `r99 pin ${i}` });
        const p = await a.patch(`/api/messages/${m.data.id}`, { is_pinned: true });
        assert.equal(p.status, 200, `pin ${i}: ${JSON.stringify(p.data)}`);
      }
      const extra = await a.post(`/api/channels/${dm.data.id}/messages`, { content: 'r99 one too many' });
      const r = await a.patch(`/api/messages/${extra.data.id}`, { is_pinned: true });
      assert.equal(r.status, 400);
      assert.equal(r.data.code, 'PIN_LIMIT');
    });

    console.log(`ALL ${passed} R99 PIN NOTICE TESTS PASSED!`);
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
