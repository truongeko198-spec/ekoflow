import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R54: chat files follow their chat (private groups, DMs, forwards, Cloud mirror).

const TEST_PORT = 3959;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r54-files-'));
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  await waitForHealth();


  async function upload(client, name, text, channelId) {
    const fd = new FormData();
    fd.append('files', new Blob([text], { type: 'text/plain' }), name);
    if (channelId) fd.append('channel_id', channelId);
    const r = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${client.token}` }, body: fd });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  }
  async function download(client, url) {
    const r = await fetch(`${BASE}${url}`, { headers: { Authorization: `Bearer ${client.token}` } });
    return r.status;
  }
  async function cloudHas(client, name) {
    const r = await client.get('/api/cloud/overview');
    return JSON.stringify(r.data).includes(name);
  }

  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const member = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');

    const grp = await owner.post('/api/channels', { name: 'R54 Private', visibility: 'private', member_ids: ['u-linhchi'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const pub = await owner.post('/api/channels', { name: 'R54 Public', visibility: 'public', member_ids: ['u-linhchi', 'u-ducminh'] });
    assert.equal(pub.status, 201);

    let secretFile;
    let secretMsg;
    await step('1. File sent in a private group: members download, others get 404', async () => {
      const up = await upload(owner, 'r54-secret-salary.txt', 'salary list', grp.data.id);
      assert.equal(up.status, 201, JSON.stringify(up.data));
      secretFile = up.data.files[0];
      const m = await owner.post(`/api/channels/${grp.data.id}/messages`, { content: 'file', attachments: [{ name: secretFile.original_name, url: secretFile.url, mime_type: 'text/plain', size: 11 }] });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      secretMsg = m.data;
      assert.equal(await download(owner, secretFile.url), 200);
      assert.equal(await download(member, secretFile.url), 200);
      assert.equal(await download(outsider, secretFile.url), 404);
    });

    await step('2. Private group files are not copied into the company Cloud', async () => {
      assert.equal(await cloudHas(owner, 'r54-secret-salary.txt'), false);
      assert.equal(await cloudHas(outsider, 'r54-secret-salary.txt'), false);
    });

    await step('3. Non-members cannot upload into a private group', async () => {
      const up = await upload(outsider, 'r54-sneak.txt', 'x', grp.data.id);
      assert.equal(up.status, 403);
    });

    await step('4. Re-posting a file you cannot open does not unlock it', async () => {
      const m = await outsider.post(`/api/channels/${pub.data.id}/messages`, { content: 'steal', attachments: [{ name: 'x', url: secretFile.url }] });
      assert.equal(m.status, 201);
      assert.equal(await download(outsider, secretFile.url), 404);
    });

    await step('5. Forwarding by a member opens the file to the target channel', async () => {
      const f = await member.post(`/api/messages/${secretMsg.id}/forward`, { target_channel_ids: [pub.data.id], channel_ids: [pub.data.id] });
      assert.ok([200, 201].includes(f.status), JSON.stringify(f.data));
      assert.equal(await download(outsider, secretFile.url), 200);
    });

    await step('6. Public channel files are still mirrored to Cloud; DM files are private', async () => {
      const up = await upload(owner, 'r54-public-brief.txt', 'brief', pub.data.id);
      assert.equal(up.status, 201);
      assert.equal(await cloudHas(owner, 'r54-public-brief.txt'), true);
      const dm = await owner.post('/api/channels/dm', { target_user_id: 'u-linhchi' });
      const dmUp = await upload(owner, 'r54-dm-note.txt', 'dm', dm.data.id);
      assert.equal(dmUp.status, 201);
      assert.equal(await download(member, dmUp.data.files[0].url), 200);
      assert.equal(await download(outsider, dmUp.data.files[0].url), 404);
      assert.equal(await cloudHas(owner, 'r54-dm-note.txt'), false);
    });

    await step('7. Files outside any chat keep the company rule', async () => {
      const up = await upload(owner, 'r54-loose.txt', 'loose', null);
      assert.equal(up.status, 201);
      assert.equal(await download(outsider, up.data.files[0].url), 200);
    });

    console.log(`ALL ${passed} R54 CHAT FILE PRIVACY TESTS PASSED!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
