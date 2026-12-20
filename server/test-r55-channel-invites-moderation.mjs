import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

// R55: invite links, join requests, slow mode, pin rights, forward leaks.

const TEST_PORT = 3960;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r55-invites-'));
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
  await waitForHealth();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const friend = await login('linhchi@ekotech.io.vn');
    const joiner = await login('ducminh@ekotech.io.vn');
    const founder = await login('giahuy@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');

    let groupId;
    let secretId;
    let publicId;
    await step('1. Nobody can forward a message from a group they are not in', async () => {
      const g = await owner.post('/api/channels', { name: 'R55 Secret Group', visibility: 'private', member_ids: ['u-linhchi'] });
      assert.equal(g.status, 201, JSON.stringify(g.data));
      groupId = g.data.id;
      const m = await owner.post(`/api/channels/${groupId}/messages`, { content: 'R55 secret plan' });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      secretId = m.data.id;
      const pub = await joiner.get('/api/channels');
      publicId = pub.data.find((c) => c.visibility === 'public' && c.type !== 'dm')?.id;
      assert.ok(publicId, 'needs a public channel');
      const fw = await joiner.post(`/api/messages/${secretId}/forward`, { target_channel_ids: [publicId] });
      assert.equal(fw.status, 404, JSON.stringify(fw.data));
      const mf = await joiner.post('/api/messages/merge-forward', { message_ids: [secretId], target_channel_id: publicId });
      assert.equal(mf.status, 404, JSON.stringify(mf.data));
      const after = await joiner.get(`/api/channels/${publicId}/messages`);
      assert.equal(JSON.stringify(after.data).includes('R55 secret plan'), false);
    });

    let oneUse;
    await step('2. Only managers handle links; a one-use link lets one person in', async () => {
      assert.equal((await joiner.post(`/api/channels/${groupId}/invites`, {})).status, 403);
      assert.equal((await friend.get(`/api/channels/${groupId}/invites`)).status, 403);
      const inv = await owner.post(`/api/channels/${groupId}/invites`, { max_uses: 1, expires_in_hours: 24, label: 'R55' });
      assert.equal(inv.status, 201, JSON.stringify(inv.data));
      oneUse = inv.data.code;
      assert.equal(inv.data.state, 'valid');
      assert.ok(inv.data.expires_at);
      const pre = await joiner.get(`/api/invites/${oneUse}`);
      assert.equal(pre.status, 200, JSON.stringify(pre.data));
      assert.equal(pre.data.channel.name, 'R55 Secret Group');
      assert.equal(pre.data.already_member, false);
      const j = await joiner.post(`/api/invites/${oneUse}/join`, {});
      assert.equal(j.status, 200, JSON.stringify(j.data));
      assert.equal(j.data.status, 'joined');
      assert.equal((await joiner.get(`/api/channels/${groupId}/messages`)).status, 200);
      const again = await founder.post(`/api/invites/${oneUse}/join`, {});
      assert.equal(again.status, 410, JSON.stringify(again.data));
      assert.equal(again.data.code, 'INVITE_USED_UP');
      assert.equal((await founder.get(`/api/channels/${groupId}/messages`)).status, 403);
      assert.equal((await owner.post(`/api/channels/${groupId}/invites`, { max_uses: 0 })).status, 400);
      assert.equal((await owner.post(`/api/channels/${groupId}/invites`, { expires_in_hours: -1 })).status, 400);
    });

    await step('3. A revoked link stops working; guests cannot use links to staff groups', async () => {
      const inv = await owner.post(`/api/channels/${groupId}/invites`, {});
      assert.equal(inv.status, 201);
      const rv = await owner.del(`/api/channels/${groupId}/invites/${inv.data.code}`);
      assert.equal(rv.status, 200);
      assert.equal(rv.data.state, 'revoked');
      const j = await founder.post(`/api/invites/${inv.data.code}/join`, {});
      assert.equal(j.status, 410);
      assert.equal(j.data.code, 'INVITE_REVOKED');
      const g = await guest.get(`/api/invites/${inv.data.code}`);
      assert.equal(g.status, 403);
      assert.equal(g.data.code, 'INVITE_GUEST');
      assert.equal((await owner.get('/api/invites/nope-not-real')).status, 404);
    });

    await step('4. Approval link: request waits, managers approve, plain members cannot', async () => {
      const inv = await owner.post(`/api/channels/${groupId}/invites`, { requires_approval: true });
      assert.equal(inv.status, 201);
      const j = await founder.post(`/api/invites/${inv.data.code}/join`, { note: 'cho mình vào với' });
      assert.equal(j.status, 202, JSON.stringify(j.data));
      assert.equal(j.data.status, 'pending');
      const dup = await founder.post(`/api/invites/${inv.data.code}/join`, {});
      assert.equal(dup.data.request_id, j.data.request_id);
      assert.equal((await founder.get(`/api/channels/${groupId}/messages`)).status, 403);
      assert.equal((await joiner.get(`/api/channels/${groupId}/join-requests`)).status, 403);
      const list = await owner.get(`/api/channels/${groupId}/join-requests`);
      assert.equal(list.status, 200);
      const reqRow = list.data.find((r) => r.user_id === 'u-giahuy');
      assert.ok(reqRow, JSON.stringify(list.data));
      assert.equal(reqRow.note, 'cho mình vào với');
      assert.equal((await joiner.post(`/api/channels/${groupId}/join-requests/${reqRow.id}/approve`)).status, 403);
      const ok = await owner.post(`/api/channels/${groupId}/join-requests/${reqRow.id}/approve`);
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal((await founder.get(`/api/channels/${groupId}/messages`)).status, 200);
      assert.equal((await owner.post(`/api/channels/${groupId}/join-requests/${reqRow.id}/reject`)).status, 409);
    });

    await step('5. Slow mode: members wait, managers do not, forward obeys it', async () => {
      assert.equal((await joiner.patch(`/api/channels/${groupId}`, { slow_mode_seconds: 30 })).status, 403);
      assert.equal((await owner.patch(`/api/channels/${groupId}`, { slow_mode_seconds: 7 })).status, 400);
      const set = await owner.patch(`/api/channels/${groupId}`, { slow_mode_seconds: 30 });
      assert.equal(set.status, 200, JSON.stringify(set.data));
      assert.equal(set.data.slow_mode_seconds, 30);
      assert.equal((await joiner.post(`/api/channels/${groupId}/messages`, { content: 'r55 one' })).status, 201);
      const second = await joiner.post(`/api/channels/${groupId}/messages`, { content: 'r55 two' });
      assert.equal(second.status, 429, JSON.stringify(second.data));
      assert.equal(second.data.code, 'SLOW_MODE');
      assert.ok(second.data.retry_after > 0 && second.data.retry_after <= 30);
      assert.equal((await owner.post(`/api/channels/${publicId}/messages`, { content: 'r55 public' })).status, 201);
      const pubMsg = await joiner.get(`/api/channels/${publicId}/messages`);
      const anyMsg = (pubMsg.data.messages || pubMsg.data).find((m) => !m.recalled && m.msg_type !== 'system');
      const fw = await joiner.post(`/api/messages/${anyMsg.id}/forward`, { target_channel_ids: [groupId] });
      assert.equal(fw.status, 429, JSON.stringify(fw.data));
      assert.equal((await owner.post(`/api/channels/${groupId}/messages`, { content: 'r55 mgr 1' })).status, 201);
      assert.equal((await owner.post(`/api/channels/${groupId}/messages`, { content: 'r55 mgr 2' })).status, 201);
      assert.equal((await owner.patch(`/api/channels/${groupId}`, { slow_mode_seconds: 0 })).status, 200);
    });

    await step('6. Admin-only pins and the server pin list', async () => {
      const set = await owner.patch(`/api/channels/${groupId}`, { pin_policy: 'admins' });
      assert.equal(set.status, 200);
      assert.equal(set.data.pin_policy, 'admins');
      const deny = await joiner.patch(`/api/messages/${secretId}`, { is_pinned: true });
      assert.equal(deny.status, 403, JSON.stringify(deny.data));
      const ok = await owner.patch(`/api/messages/${secretId}`, { is_pinned: true });
      assert.equal(ok.status, 200);
      const pins = await joiner.get(`/api/channels/${groupId}/pins`);
      assert.equal(pins.status, 200);
      assert.deepEqual(pins.data.map((m) => m.id), [secretId]);
      assert.equal((await owner.get(`/api/channels/${publicId}/pins`)).status, 200);
    });

    await step('7. Announcement mode cannot be dodged by forwarding', async () => {
      const mode = await owner.patch(`/api/channels/${groupId}/mode`, { channel_mode: 'announcement' });
      assert.equal(mode.status, 200, JSON.stringify(mode.data));
      assert.equal((await owner.post(`/api/channels/${publicId}/messages`, { content: 'r55 public' })).status, 201);
      const pubMsg = await joiner.get(`/api/channels/${publicId}/messages`);
      const anyMsg = (pubMsg.data.messages || pubMsg.data).find((m) => !m.recalled && m.msg_type !== 'system');
      const fw = await joiner.post(`/api/messages/${anyMsg.id}/forward`, { target_channel_ids: [groupId] });
      assert.equal(fw.status, 403, JSON.stringify(fw.data));
      assert.equal(fw.data.code, 'ANNOUNCEMENT_ONLY');
      const mf = await joiner.post('/api/messages/merge-forward', { message_ids: [anyMsg.id], target_channel_id: groupId });
      assert.equal(mf.status, 403);
    });

    await step('8. Links never reach people outside the company', async () => {
      const org = await founder.post('/api/orgs', { name: 'R55 Other Co' });
      assert.ok([200, 201].includes(org.status), JSON.stringify(org.data));
      const g = await founder.post('/api/channels', { name: 'R55 Other Group', visibility: 'private' });
      assert.equal(g.status, 201, JSON.stringify(g.data));
      const inv = await founder.post(`/api/channels/${g.data.id}/invites`, {});
      assert.equal(inv.status, 201, JSON.stringify(inv.data));
      const pre = await joiner.get(`/api/invites/${inv.data.code}`);
      assert.equal(pre.status, 403);
      assert.equal(pre.data.code, 'INVITE_OTHER_ORG');
      assert.equal(JSON.stringify(pre.data).includes('R55 Other Group'), false);
      assert.equal((await joiner.post(`/api/invites/${inv.data.code}/join`, {})).status, 403);
    });

    console.log(`ALL ${passed} R55 INVITE AND MODERATION TESTS PASSED!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
