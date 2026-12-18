import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R60: unified search covers the user's own personal DMs with contacts, and nobody else's;
// scheduled messages follow the same posting rules as live ones.

const TEST_PORT = 3973;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r60-search-'));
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
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  try {
    await waitForHealth();
    const ducminh = await login('ducminh@ekotech.io.vn');
    const linhchi = await login('linhchi@ekotech.io.vn');
    const reg = await makeClient().post('/api/auth/register', {
      name: 'Partner Search',
      email: 'partner.r60@outsideco.vn',
      password: 'Password123',
      company_name: 'OutsideCo R60',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const outsider = makeClient(reg.data.token);
    const outsiderId = reg.data.user.id;
    const sent = await ducminh.post('/api/contacts/requests', { query: 'partner.r60@outsideco.vn' });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    const ok = await outsider.post(`/api/contacts/requests/${sent.data.request.id}/accept`);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const dm = await ducminh.post('/api/channels/dm', { target_user_id: outsiderId });
    assert.equal(dm.status, 201, JSON.stringify(dm.data));
    const dmId = dm.data.id;
    const msg = await outsider.post(`/api/channels/${dmId}/messages`, { content: 'Hợp đồng zebrafish ký thứ sáu nhé' });
    assert.equal(msg.status, 201, JSON.stringify(msg.data));

    await step('1. Both people in a personal DM find its messages in search', async () => {
      for (const [who, peer] of [[ducminh, 'Partner Search'], [outsider, null]]) {
        const r = await who.get(`/api/search?q=${encodeURIComponent('zebrafish')}`);
        assert.equal(r.status, 200, JSON.stringify(r.data));
        const hit = r.data.results.find((x) => x.type === 'message' && x.channel_id === dmId);
        assert.ok(hit, `personal DM message found: ${JSON.stringify(r.data.results)}`);
        assert.equal(hit.target_id, `${dmId}#${msg.data.id}`);
        if (peer) assert.equal(hit.subtitle, `@${peer}`);
        assert.ok(r.data.messages.some((m) => m.id === msg.data.id));
      }
    });

    await step('2. Partial words match too (fallback scan)', async () => {
      const r = await ducminh.get(`/api/search?q=${encodeURIComponent('zebraf')}`);
      assert.ok(r.data.results.some((x) => x.type === 'message' && x.channel_id === dmId));
    });

    await step('3. A colleague who is not in the DM finds nothing from it', async () => {
      const r = await linhchi.get(`/api/search?q=${encodeURIComponent('zebrafish')}`);
      assert.equal(r.status, 200);
      assert.equal(JSON.stringify(r.data).includes('zebrafish'), false);
    });

    await step('4. Reactions, edits and threads work in a personal DM, for its members only', async () => {
      const react = await ducminh.post(`/api/messages/${msg.data.id}/reactions`, { emoji: '👍' });
      assert.equal(react.status, 200, JSON.stringify(react.data));
      assert.deepEqual(react.data.reactions['👍'], ['u-ducminh']);
      const edit = await outsider.patch(`/api/messages/${msg.data.id}`, { content: 'Hợp đồng zebrafish ký thứ bảy nhé' });
      assert.equal(edit.status, 200, JSON.stringify(edit.data));
      const thread = await ducminh.get(`/api/messages/${msg.data.id}/history`);
      assert.equal(thread.status, 200, JSON.stringify(thread.data));
      assert.equal(thread.data.edits.length, 1);
      const peek = await linhchi.post(`/api/messages/${msg.data.id}/reactions`, { emoji: '👀' });
      assert.equal(peek.status, 404);
      const peekHist = await linhchi.get(`/api/messages/${msg.data.id}/history`);
      assert.equal(peekHist.status, 404);
    });

    await step('5. A scheduled DM cannot get past a block: refused when sent and when scheduled', async () => {
      const sendAt = new Date(Date.now() + 120000).toISOString();
      const sch = await ducminh.post(`/api/channels/${dmId}/scheduled`, { content: 'R60 scheduled hello', send_at: sendAt });
      assert.equal(sch.status, 201, JSON.stringify(sch.data));
      const blk = await outsider.post('/api/contacts/u-ducminh/block');
      assert.equal(blk.status, 200, JSON.stringify(blk.data));
      const now = await ducminh.post(`/api/scheduled/${sch.data.id}/send-now`);
      assert.equal(now.status, 403, JSON.stringify(now.data));
      const read = await outsider.get(`/api/channels/${dmId}/messages`);
      const msgs = Array.isArray(read.data) ? read.data : read.data.messages || [];
      assert.equal(msgs.some((m) => m.content === 'R60 scheduled hello'), false);
      const again = await ducminh.post(`/api/channels/${dmId}/scheduled`, { content: 'R60 again', send_at: sendAt });
      assert.equal(again.status, 403, JSON.stringify(again.data));
    });

    console.log(`ALL ${passed} R60 PERSONAL DM SEARCH TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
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
