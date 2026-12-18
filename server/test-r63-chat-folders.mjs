import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R63: chat folders can be edited and only ever hold chats the user can open.

const TEST_PORT = 3979;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r63-'));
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

function serverEnv() {
  return { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
}
function startServer() {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: 'd:\\ekoflow', env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const F = '/api/lark-power/chat-folders';

async function run() {
  const proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const me = await login('linhchi@ekotech.io.vn');
    const other = await login('ducminh@ekotech.io.vn');
    let secretId;
    let sharedId;
    let folderId;

    await step('1. A new folder keeps only chats the user can open, without duplicates', async () => {
      const secret = await owner.post('/api/channels', { name: 'R63 Secret', visibility: 'private', member_ids: [] });
      assert.equal(secret.status, 201, JSON.stringify(secret.data));
      secretId = secret.data.id;
      const shared = await owner.post('/api/channels', { name: 'R63 Shared', visibility: 'private', member_ids: ['u-linhchi'] });
      assert.equal(shared.status, 201);
      sharedId = shared.data.id;
      const f = await me.post(F, { name: 'R63 Việc', channel_ids: ['ch-general', secretId, 'ch-does-not-exist', 'ch-general'] });
      assert.equal(f.status, 201, JSON.stringify(f.data));
      folderId = f.data.id;
      assert.deepEqual(f.data.channel_ids, ['ch-general']);
    });

    await step('2. A folder can be renamed and chats added or removed; others cannot touch it', async () => {
      let r = await me.patch(`${F}/${folderId}`, { name: 'R63 Dự án', add_channel_id: sharedId });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.name, 'R63 Dự án');
      assert.deepEqual(r.data.channel_ids, ['ch-general', sharedId]);
      r = await me.patch(`${F}/${folderId}`, { add_channel_id: secretId });
      assert.deepEqual(r.data.channel_ids, ['ch-general', sharedId]);
      r = await me.patch(`${F}/${folderId}`, { remove_channel_id: 'ch-general' });
      assert.deepEqual(r.data.channel_ids, [sharedId]);
      r = await me.patch(`${F}/${folderId}`, { channel_ids: ['ch-general', sharedId] });
      assert.deepEqual(r.data.channel_ids, ['ch-general', sharedId]);
      assert.equal((await me.patch(`${F}/${folderId}`, { name: '' })).status, 400);
      assert.equal((await other.patch(`${F}/${folderId}`, { name: 'hijack' })).status, 404);
      assert.equal((await other.del(`${F}/${folderId}`)).status, 404);
    });

    await step('3. A chat the user leaves drops out of their folders', async () => {
      const kick = await owner.del(`/api/channels/${sharedId}/members/u-linhchi`);
      assert.ok(kick.status === 200 || kick.status === 204, JSON.stringify(kick.data));
      const list = await me.get(F);
      const f = list.data.folders.find((x) => x.id === folderId);
      assert.deepEqual(f.channel_ids, ['ch-general']);
    });

    await step('4. At most 20 folders per user', async () => {
      const existing = (await me.get(F)).data.folders.length;
      for (let i = existing; i < 20; i += 1) {
        const r = await me.post(F, { name: `R63 F${i}`, channel_ids: [] });
        assert.equal(r.status, 201, JSON.stringify(r.data));
      }
      const over = await me.post(F, { name: 'R63 too many', channel_ids: [] });
      assert.equal(over.status, 400);
      const del = await me.del(`${F}/${folderId}`);
      assert.equal(del.status, 200);
      assert.equal((await me.post(F, { name: 'R63 again', channel_ids: [] })).status, 201);
    });

    console.log(`ALL ${passed} R63 CHAT FOLDER TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    proc.kill();
    await sleep(400);
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
