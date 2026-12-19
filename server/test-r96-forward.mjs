import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R96: forwarding keeps text readable, tells the recipients, and has limits.

const TEST_PORT = 4005;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r96-forward-'));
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
      EKOFLOW_FIELD_ENCRYPTION: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  const messagesOf = async (client, chId) => {
    const r = await client.get(`/api/channels/${chId}/messages`);
    return Array.isArray(r.data) ? r.data : r.data.messages || r.data.items || [];
  };

  try {
    const a = await login('giahuy@ekotech.io.vn');
    const b = await login('ducminh@ekotech.io.vn');
    const grp = await a.post('/api/channels', { name: 'R96 Source', visibility: 'private', member_ids: [] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const dm = await a.post('/api/channels/dm', { target_user_id: 'u-ducminh' });
    const src = await a.post(`/api/channels/${grp.data.id}/messages`, { content: 'r96 nội dung bí mật' });
    assert.equal(src.status, 201);

    await step('1. A forwarded message stays readable with field encryption on', async () => {
      const r = await a.post(`/api/messages/${src.data.id}/forward`, { target_channel_ids: [dm.data.id, dm.data.id] });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.forwarded.length, 1, 'duplicate targets count once');
      const seen = (await messagesOf(b, dm.data.id)).find((m) => m.forwarded_from);
      assert.ok(seen, 'recipient sees the forward');
      assert.equal(seen.content, 'r96 nội dung bí mật');
    });

    await step('2. The recipient is notified', async () => {
      const r = await b.get('/api/notifications');
      const list = Array.isArray(r.data) ? r.data : r.data.notifications || r.data.items || [];
      assert.ok(list.some((n) => n.target_id === dm.data.id && n.type === 'chat'), JSON.stringify(list.map((n) => n.title)));
    });

    await step('3. Forwarding to too many chats at once is refused', async () => {
      const ids = Array.from({ length: 21 }, (_, i) => `ch-fake-${i}`);
      const r = await a.post(`/api/messages/${src.data.id}/forward`, { target_channel_ids: ids });
      assert.equal(r.status, 400);
      assert.equal(r.data.code, 'FORWARD_TOO_MANY');
    });

    await step('4. A merged forward shows readable text', async () => {
      const r = await a.post('/api/messages/merge-forward', { message_ids: [src.data.id], target_channel_id: dm.data.id });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const items = r.data.card_payload?.items || [];
      assert.equal(items[0]?.content, 'r96 nội dung bí mật', JSON.stringify(items));
    });

    await step('5. The chat list preview shows readable text, not the stored code', async () => {
      const r = await b.get('/api/channels');
      const list = Array.isArray(r.data) ? r.data : r.data.channels || r.data.items || [];
      const row = list.find((c) => c.id === dm.data.id);
      assert.ok(row && !String(row.last_message_preview).startsWith('ekof1:'), row?.last_message_preview);
      const s2 = await a.get('/api/channels');
      const list2 = Array.isArray(s2.data) ? s2.data : s2.data.channels || s2.data.items || [];
      const srcRow = list2.find((c) => c.id === grp.data.id);
      assert.equal(srcRow.last_message_preview, 'r96 nội dung bí mật');
    });

    console.log(`ALL ${passed} R96 FORWARD TESTS PASSED!`);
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
