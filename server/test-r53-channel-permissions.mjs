import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

// R53: channel management permissions (self-join, cross-company admins, roles, WS leaks).

const TEST_PORT = 3958;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r53-channels-'));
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

  function wsCollect(token) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
      const events = [];
      ws.on('message', (raw) => {
        try { events.push(JSON.parse(raw.toString())); } catch {}
      });
      ws.on('open', () => resolve({ ws, events }));
      ws.on('error', reject);
    });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const friend = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');
    const founder = await login('giahuy@ekotech.io.vn');

    const outsiderWs = await wsCollect(outsider.token);
    await sleep(300);

    let groupId;
    await step('1. Private group is created; outsider gets no WS event about it', async () => {
      const r = await owner.post('/api/channels', { name: 'R53 Secret Group', visibility: 'private', member_ids: ['u-linhchi'] });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      groupId = r.data.id;
      await owner.post(`/api/channels/${groupId}/messages`, { content: 'R53 top secret line' });
      await sleep(400);
      const leaked = outsiderWs.events.filter((e) => JSON.stringify(e).includes(groupId) || JSON.stringify(e).includes('R53 top secret'));
      assert.equal(leaked.length, 0, `outsider got: ${JSON.stringify(leaked).slice(0, 300)}`);
    });

    await step('2. Outsider cannot join a private group by saving own notification prefs', async () => {
      const r = await outsider.patch(`/api/channels/${groupId}/members/u-ducminh`, { muted: false, pinned_chat: true });
      assert.equal(r.status, 403);
      const msgs = await outsider.get(`/api/channels/${groupId}/messages`);
      assert.equal(msgs.status, 403);
    });

    let dmId;
    await step('3. Outsider cannot join a DM between two colleagues', async () => {
      const dm = await owner.post('/api/channels/dm', { target_user_id: 'u-linhchi' });
      assert.ok([200, 201].includes(dm.status));
      dmId = dm.data.id;
      const r = await outsider.patch(`/api/channels/${dmId}/members/u-ducminh`, { notification_mode: 'all' });
      assert.equal(r.status, 403);
      const add = await friend.post(`/api/channels/${dmId}/members`, { user_ids: ['u-ducminh'] });
      assert.equal(add.status, 400, 'nobody can be added into a DM');
      assert.equal((await outsider.get(`/api/channels/${dmId}/messages`)).status, 403);
    });

    await step('4. Roles: invalid role rejected, admin cannot make an owner, last owner protected', async () => {
      const bad = await owner.patch(`/api/channels/${groupId}/members/u-linhchi`, { member_role: 'superuser' });
      assert.equal(bad.status, 400);
      const mkAdmin = await owner.patch(`/api/channels/${groupId}/members/u-linhchi`, { member_role: 'admin' });
      assert.equal(mkAdmin.status, 200);
      const grab = await friend.patch(`/api/channels/${groupId}/members/u-linhchi`, { member_role: 'owner' });
      assert.equal(grab.status, 403, 'group admin cannot promote to owner');
      const demoteOwner = await friend.patch(`/api/channels/${groupId}/members/u-thaovy`, { member_role: 'member' });
      assert.equal(demoteOwner.status, 403, 'group admin cannot demote the owner');
      const kickOwner = await friend.del(`/api/channels/${groupId}/members/u-thaovy`);
      assert.equal(kickOwner.status, 403, 'group admin cannot remove the owner');
      const selfDemote = await owner.patch(`/api/channels/${groupId}/members/u-thaovy`, { member_role: 'member' });
      assert.equal(selfDemote.status, 400, 'last owner cannot step down');
      const leave = await owner.del(`/api/channels/${groupId}/members/u-thaovy`);
      assert.equal(leave.status, 400, 'last owner cannot leave while others remain');
      const notMember = await owner.patch(`/api/channels/${groupId}/members/u-ducminh`, { member_role: 'admin' });
      assert.equal(notMember.status, 404);
    });

    await step('5. Settings validation: bad visibility rejected, DM cannot be renamed', async () => {
      assert.equal((await owner.patch(`/api/channels/${groupId}`, { visibility: 'everyone' })).status, 400);
      assert.equal((await owner.patch(`/api/channels/${dmId}`, { name: 'hijack' })).status, 400);
      assert.equal((await owner.post('/api/channels', { name: 'x', type: 'dm' })).status, 400);
    });

    await step('6. Admin of another company cannot touch this company\'s channels', async () => {
      const org = await founder.post('/api/orgs', { name: 'R53 Other Co' });
      assert.equal(org.status, 201, JSON.stringify(org.data));
      assert.equal((await founder.patch(`/api/channels/${groupId}`, { name: 'pwned' })).status, 404);
      assert.equal((await founder.post(`/api/channels/${groupId}/members`, { user_ids: ['u-giahuy'] })).status, 404);
      assert.equal((await founder.del(`/api/channels/${groupId}/members/u-linhchi`)).status, 404);
      assert.equal((await founder.patch(`/api/channels/${groupId}/members/u-linhchi`, { member_role: 'member' })).status, 404);
      // and cannot add people from another company into own channels
      const own = await founder.post('/api/channels', { name: 'R53 Other Co room', visibility: 'private', member_ids: ['u-thaovy'] });
      assert.equal(own.status, 201);
      const members = await founder.get(`/api/channels/${own.data.id}/members`);
      assert.equal(members.data.some((m) => m.user_id === 'u-thaovy'), false);
      const add = await founder.post(`/api/channels/${own.data.id}/members`, { user_ids: ['u-thaovy'] });
      assert.equal(add.status, 200);
      const members2 = await founder.get(`/api/channels/${own.data.id}/members`);
      assert.equal(members2.data.some((m) => m.user_id === 'u-thaovy'), false);
      const name = await owner.get(`/api/channels/${groupId}/members`);
      assert.equal(name.status, 200);
    });

    await step('7. Removed member gets a refresh event; payload carries no message text', async () => {
      const friendWs = await wsCollect(friend.token);
      await sleep(300);
      // friend is admin now: owner removes them
      const r = await owner.del(`/api/channels/${groupId}/members/u-linhchi`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await sleep(400);
      const ev = friendWs.events.find((e) => e.type === 'channel:updated' && e.payload?.id === groupId);
      assert.ok(ev, 'removed member should hear the update');
      assert.equal(JSON.stringify(ev.payload).includes('secret line'), false);
      assert.deepEqual(Object.keys(ev.payload).sort(), ['channel_id', 'id', 'org_id']);
      friendWs.ws.close();
    });

    await step('8. Public channel can still be joined via prefs', async () => {
      const pub = await owner.post('/api/channels', { name: 'R53 Public', visibility: 'public' });
      assert.equal(pub.status, 201);
      const r = await outsider.patch(`/api/channels/${pub.data.id}/members/u-ducminh`, { pinned_chat: true });
      assert.equal(r.status, 200);
    });

    outsiderWs.ws.close();
    console.log(`ALL ${passed} R53 CHANNEL PERMISSION TESTS PASSED!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
