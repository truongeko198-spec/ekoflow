import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

// R58: calls stay private: signaling only inside the room, call events and in-call chat only for people in the call.

const TEST_PORT = 3963;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r58-calls-'));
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
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function wsOpen(token) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
      const events = [];
      ws.on('message', (raw) => {
        try {
          events.push(JSON.parse(raw.toString()));
        } catch {}
      });
      ws.on('open', () => resolve({ ws, events, send: (type, payload) => ws.send(JSON.stringify({ type, payload })) }));
      ws.on('error', reject);
    });
  }
  const sockets = [];

  try {
    const caller = await login('thaovy@ekotech.io.vn');
    const callee = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');
    const callerWs = await wsOpen(caller.token);
    const calleeWs = await wsOpen(callee.token);
    const outsiderWs = await wsOpen(outsider.token);
    sockets.push(callerWs, calleeWs, outsiderWs);
    await sleep(300);

    const dm = await caller.post('/api/channels/dm', { target_user_id: 'u-linhchi' });
    assert.ok([200, 201].includes(dm.status), JSON.stringify(dm.data));
    const started = await caller.post('/api/huddles/start', { channel_id: dm.data.id, title: 'R58 private call', participant_ids: ['u-linhchi'] });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    const huddleId = started.data.id;
    assert.equal((await callee.post(`/api/huddles/${huddleId}/join`, {})).status, 200);
    await caller.post(`/api/huddles/${huddleId}/messages`, { content: 'R58 secret in-call line' });
    await sleep(400);

    await step('1. Someone outside a DM call hears nothing about it over the socket', async () => {
      const leaked = outsiderWs.events.filter((e) => JSON.stringify(e).includes(huddleId) || JSON.stringify(e).includes('R58 secret'));
      assert.equal(leaked.length, 0, JSON.stringify(leaked).slice(0, 300));
      assert.ok(calleeWs.events.some((e) => e.type === 'huddle:message'), 'the other participant still gets the chat');
    });

    await step('2. Outsider cannot read, post into, or rewrite notes of the call', async () => {
      assert.equal((await outsider.get(`/api/huddles/${huddleId}/messages`)).status, 403);
      assert.equal((await outsider.post(`/api/huddles/${huddleId}/messages`, { content: 'R58 intrusion' })).status, 403);
      assert.equal((await outsider.put(`/api/huddles/${huddleId}/notes`, { notes_md: 'R58 overwritten' })).status, 403);
      assert.equal((await outsider.post(`/api/huddles/${huddleId}/invite`, { user_ids: ['u-minhanh'] })).status, 403);
      const own = await callee.get(`/api/huddles/${huddleId}/messages`);
      assert.equal(own.status, 200);
      assert.ok(own.data.some((m) => m.content === 'R58 secret in-call line'));
    });

    await step('3. Outsider cannot join the media room or push an offer to the people in it', async () => {
      callerWs.send('rtc:join', { huddleId });
      calleeWs.send('rtc:join', { huddleId });
      await sleep(300);
      outsiderWs.send('rtc:join', { huddleId });
      await sleep(300);
      assert.ok(outsiderWs.events.some((e) => e.type === 'rtc:room-full'), 'outsider join refused');
      const before = callerWs.events.filter((e) => e.type === 'rtc:offer').length;
      outsiderWs.send('rtc:offer', { huddleId, sdp: { type: 'offer', sdp: 'v=0 r58' } });
      outsiderWs.send('rtc:ice-candidate', { huddleId, candidate: { candidate: 'r58' } });
      outsiderWs.send('rtc:media-state', { huddleId, muted: true });
      await sleep(400);
      const got = callerWs.events.filter((e) => e.type === 'rtc:offer' || e.type === 'rtc:ice-candidate' || e.type === 'rtc:media-state');
      assert.equal(callerWs.events.filter((e) => e.type === 'rtc:offer').length, before);
      assert.equal(got.filter((e) => e.payload?.fromUserId === 'u-ducminh' || e.payload?.userId === 'u-ducminh').length, 0);
    });

    await step('4. Participants in the room still signal to each other', async () => {
      calleeWs.send('rtc:offer', { huddleId, targetUserId: 'u-thaovy', sdp: { type: 'offer', sdp: 'v=0 legit' } });
      await sleep(400);
      const offer = callerWs.events.find((e) => e.type === 'rtc:offer' && e.payload?.fromUserId === 'u-linhchi');
      assert.ok(offer, 'legit offer delivered');
    });

    await step('5. An invited teammate outside the DM can open the call; non-members of the company cannot be invited', async () => {
      const inv = await caller.post(`/api/huddles/${huddleId}/invite`, { user_ids: ['u-giahuy', 'u-not-real'] });
      assert.equal(inv.status, 200, JSON.stringify(inv.data));
      assert.equal(inv.data.invited, 1);
      const guest = await login('giahuy@ekotech.io.vn');
      assert.equal((await guest.post(`/api/huddles/${huddleId}/join`, {})).status, 200);
    });

    console.log(`ALL ${passed} R58 CALL PRIVACY TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    for (const s of sockets) s.ws.close();
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
