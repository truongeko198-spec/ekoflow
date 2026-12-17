import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R51: friend requests by email or phone, inside and outside the company.

const TEST_PORT = 3956;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r51-contacts-'));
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

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const ducminh = await login('ducminh@ekotech.io.vn');
    const linhchi = await login('linhchi@ekotech.io.vn');
    const thaovy = await login('thaovy@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');

    const reg = await makeClient().post('/api/auth/register', {
      name: 'Partner Outside',
      email: 'partner.r51@outsideco.vn',
      password: 'Password123',
      company_name: 'OutsideCo R51',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const outsider = makeClient(reg.data.token);
    const outsiderId = reg.data.user.id;
    const prof = await outsider.patch('/api/users/me/profile', { phone: '0912 345 678' });
    assert.equal(prof.status, 200, JSON.stringify(prof.data));

    await step('Find someone outside the company by exact email or phone, nothing more', async () => {
      const byEmail = await ducminh.post('/api/contacts/lookup', { query: 'Partner.R51@OutsideCo.vn' });
      assert.equal(byEmail.status, 200, JSON.stringify(byEmail.data));
      assert.equal(byEmail.data.match?.id, outsiderId);
      assert.equal(byEmail.data.match.same_org, false);
      assert.equal(byEmail.data.match.relationship, 'none');
      assert.equal(byEmail.data.match.email, undefined, 'no email echoed back');
      assert.equal(byEmail.data.match.phone, undefined, 'no phone echoed back');
      const byPhone = await ducminh.post('/api/contacts/lookup', { query: '+84 912-345-678' });
      assert.equal(byPhone.data.match?.id, outsiderId, 'phone formats normalize');
      const none = await ducminh.post('/api/contacts/lookup', { query: 'nobody.r51@outsideco.vn' });
      assert.equal(none.status, 200);
      assert.equal(none.data.match, null);
      const bad = await ducminh.post('/api/contacts/lookup', { query: 'Partner' });
      assert.equal(bad.status, 400, 'partial names are not searchable');
    });

    await step('Discovery switches hide strangers but not colleagues', async () => {
      const off = await outsider.patch('/api/contacts/settings', { discover_by_phone: false });
      assert.equal(off.status, 200);
      const byPhone = await ducminh.post('/api/contacts/lookup', { query: '0912345678' });
      assert.equal(byPhone.data.match, null, 'phone discovery off looks like no match');
      const byEmail = await ducminh.post('/api/contacts/lookup', { query: 'partner.r51@outsideco.vn' });
      assert.equal(byEmail.data.match?.id, outsiderId, 'email still on');
      await outsider.patch('/api/contacts/settings', { discover_by_phone: true });

      await ducminh.patch('/api/contacts/settings', { discover_by_email: false });
      const colleague = await linhchi.post('/api/contacts/lookup', { query: 'ducminh@ekotech.io.vn' });
      assert.equal(colleague.data.match?.id, 'u-ducminh');
      assert.equal(colleague.data.match.same_org, true);
      const stranger = await outsider.post('/api/contacts/lookup', { query: 'ducminh@ekotech.io.vn' });
      assert.equal(stranger.data.match, null, 'strangers cannot find ducminh by email now');
      await ducminh.patch('/api/contacts/settings', { discover_by_email: true });
    });

    let requestId;
    await step('No direct message across companies before a friend request is accepted', async () => {
      const dm = await ducminh.post('/api/channels/dm', { target_user_id: outsiderId });
      assert.equal(dm.status, 403, `cross-company DM must be refused, got ${dm.status}`);
      assert.equal(dm.data.code, 'DM_NOT_CONNECTED');
      const byId = await ducminh.post('/api/contacts/requests', { user_id: outsiderId });
      assert.equal(byId.status, 404, 'strangers cannot be reached by account id');
      const sent = await ducminh.post('/api/contacts/requests', { query: 'partner.r51@outsideco.vn', message: 'Chào anh, kết nối nhé' });
      assert.equal(sent.status, 201, JSON.stringify(sent.data));
      assert.equal(sent.data.status, 'pending');
      requestId = sent.data.request.id;
      const again = await ducminh.post('/api/contacts/requests', { query: 'partner.r51@outsideco.vn' });
      assert.equal(again.status, 200);
      assert.equal(again.data.request.id, requestId, 'no duplicate requests');
      const inbox = await outsider.get('/api/contacts');
      assert.equal(inbox.status, 200);
      const inc = inbox.data.incoming.find((r) => r.id === requestId);
      assert.ok(inc, 'outsider sees the request');
      assert.equal(inc.user.id, 'u-ducminh');
      assert.equal(inc.message, 'Chào anh, kết nối nhé');
      const notifs = await outsider.get('/api/notifications');
      const list = Array.isArray(notifs.data) ? notifs.data : notifs.data.notifications || notifs.data.items || [];
      assert.ok(list.some((n) => n.target_id === requestId), 'outsider is notified');
    });

    let personalDm;
    await step('After accepting, the two can chat in a personal DM only they can see', async () => {
      const wrong = await linhchi.post(`/api/contacts/requests/${requestId}/accept`);
      assert.equal(wrong.status, 404, 'only the recipient can accept');
      const ok = await outsider.post(`/api/contacts/requests/${requestId}/accept`);
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      const mine = await ducminh.get('/api/contacts');
      assert.ok(mine.data.contacts.some((c) => c.id === outsiderId && c.relationship === 'contact'));
      const theirs = await outsider.get('/api/contacts');
      assert.ok(theirs.data.contacts.some((c) => c.id === 'u-ducminh'));

      const dm = await ducminh.post('/api/channels/dm', { target_user_id: outsiderId });
      assert.equal(dm.status, 201, JSON.stringify(dm.data));
      personalDm = dm.data;
      assert.equal(personalDm.is_personal, true);
      assert.equal(personalDm.dm_peer?.id, outsiderId);
      const same = await ducminh.post('/api/channels/dm', { target_user_id: outsiderId });
      assert.equal(same.data.id, personalDm.id, 'same DM is reused');

      const outChannels = await outsider.get('/api/channels');
      const seen = outChannels.data.find((c) => c.id === personalDm.id);
      assert.ok(seen, 'outsider sees the DM in their own company');
      assert.equal(seen.dm_peer?.id, 'u-ducminh');
      assert.equal(seen.name, seen.dm_peer?.name, 'personal DM is named after the other person');
      assert.notEqual(seen.name, personalDm.name, 'each side sees the other person');
      const boot = await ducminh.get('/api/bootstrap');
      assert.ok((boot.data.channels || []).some((c) => c.id === personalDm.id), 'DM is in bootstrap too');

      const msg = await outsider.post(`/api/channels/${personalDm.id}/messages`, { content: 'Rất vui được kết nối' });
      assert.equal(msg.status, 201, JSON.stringify(msg.data));
      const read = await ducminh.get(`/api/channels/${personalDm.id}/messages`);
      assert.equal(read.status, 200);
      const msgs = Array.isArray(read.data) ? read.data : read.data.messages || [];
      assert.ok(msgs.some((m) => m.content === 'Rất vui được kết nối'));
      const peek = await linhchi.get(`/api/channels/${personalDm.id}/messages`);
      assert.equal(peek.status, 403, 'a colleague cannot read the personal DM');
      const adminPeek = await admin.get(`/api/channels/${personalDm.id}/messages`);
      assert.equal(adminPeek.status, 403, 'an admin cannot read the personal DM');
      const linhChannels = await linhchi.get('/api/channels');
      assert.ok(!linhChannels.data.some((c) => c.id === personalDm.id));
    });

    await step('Blocking removes the friendship, stops messages and hides the person', async () => {
      const blk = await outsider.post('/api/contacts/u-ducminh/block');
      assert.equal(blk.status, 200, JSON.stringify(blk.data));
      const mine = await ducminh.get('/api/contacts');
      assert.ok(!mine.data.contacts.some((c) => c.id === outsiderId), 'friendship removed');
      const msg = await ducminh.post(`/api/channels/${personalDm.id}/messages`, { content: 'còn đó không?' });
      assert.equal(msg.status, 403);
      const look = await ducminh.post('/api/contacts/lookup', { query: 'partner.r51@outsideco.vn' });
      assert.equal(look.data.match, null, 'blocked looks like no match');
      const req = await ducminh.post('/api/contacts/requests', { query: 'partner.r51@outsideco.vn' });
      assert.equal(req.status, 404);
      const theirs = await outsider.get('/api/contacts');
      assert.ok(theirs.data.blocked.some((b) => b.id === 'u-ducminh'));
      const strangerBlock = await outsider.post('/api/contacts/u-thaovy/block');
      assert.equal(strangerBlock.status, 404, 'cannot probe ids by blocking strangers');
      const un = await outsider.del('/api/contacts/u-ducminh/block');
      assert.equal(un.status, 200);
    });

    await step('Declines are silent and asking each other connects at once', async () => {
      const sent = await thaovy.post('/api/contacts/requests', { query: '0912345678' });
      assert.equal(sent.status, 201, JSON.stringify(sent.data));
      const dec = await outsider.post(`/api/contacts/requests/${sent.data.request.id}/decline`);
      assert.equal(dec.status, 200);
      const out = await thaovy.get('/api/contacts');
      const still = out.data.outgoing.find((r) => r.id === sent.data.request.id);
      assert.equal(still?.status, 'pending', 'sender is not told about the decline');
      const again = await thaovy.post('/api/contacts/requests', { query: '0912345678' });
      assert.equal(again.data.request.id, sent.data.request.id, 'declined request is not re-sent');

      const first = await outsider.post('/api/contacts/requests', { query: 'linhchi@ekotech.io.vn' });
      assert.equal(first.status, 201, JSON.stringify(first.data));
      const back = await linhchi.post('/api/contacts/requests', { query: 'partner.r51@outsideco.vn' });
      assert.equal(back.status, 200, JSON.stringify(back.data));
      assert.equal(back.data.status, 'accepted');
    });

    await step('Guest accounts only connect inside the company that invited them', async () => {
      const look = await guest.post('/api/contacts/lookup', { query: 'partner.r51@outsideco.vn' });
      assert.equal(look.status, 200);
      assert.equal(look.data.match, null);
      const req = await guest.post('/api/contacts/requests', { query: 'partner.r51@outsideco.vn' });
      assert.ok([403, 404].includes(req.status), `guest request outside should fail, got ${req.status}`);
      const inside = await guest.post('/api/contacts/lookup', { query: 'ducminh@ekotech.io.vn' });
      assert.equal(inside.data.match?.id, 'u-ducminh');
    });

    await step('Lookups are rate limited', async () => {
      let last;
      for (let i = 0; i < 25; i++) {
        last = await thaovy.post('/api/contacts/lookup', { query: `probe${i}@nowhere-r51.vn` });
        if (last.status === 429) break;
      }
      assert.equal(last.status, 429, 'should hit the hourly lookup limit');
      assert.equal(last.data.code, 'CONTACT_RATE_LIMITED');
    });

    console.log(`\nALL ${passed} R51 CONTACTS TESTS PASSED!`);
  } catch (err) {
    if (serverErr.trim()) console.error('Server stderr:\n', serverErr.slice(-4000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
