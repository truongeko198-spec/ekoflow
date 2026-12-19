import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

// R106: the realtime socket refuses oversized or malformed messages without crashing the server, and "typing" is relayed with only
// the fields peers need, at most once every 2 seconds per chat.

const TEST_PORT = 4024;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r106-ws-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
const TOTAL = 6;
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
  for (let i = 0; i < 120; i++) {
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
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  return { token, post: (u, b = {}) => call('POST', u, b) };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

function openWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`);
    const inbox = [];
    const state = { closeCode: null };
    ws.on('message', (raw) => {
      try {
        inbox.push(JSON.parse(raw.toString()));
      } catch {}
    });
    ws.on('close', (code) => (state.closeCode = code));
    ws.on('error', () => {});
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', token }));
      setTimeout(() => resolve({ ws, inbox, state, send: (type, payload) => ws.send(JSON.stringify({ type, payload })) }), 250);
    });
    setTimeout(() => reject(new Error('ws open timeout')), 5000);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const typingIn = (sock, type = 'typing:start') => sock.inbox.filter((m) => m.type === type);

function startServer() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => (proc.errText += d.toString()));
  return proc;
}

async function run() {
  const proc = startServer();
  const sockets = [];
  try {
    await waitForHealth();
    const owner = await login('thaovy@ekotech.io.vn');
    const member = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');
    const ch = await owner.post('/api/channels', { name: 'R106 Typing', visibility: 'private', member_ids: ['u-linhchi'] });
    assert.equal(ch.status, 201, JSON.stringify(ch.data));
    const chId = ch.data.id;
    const a = await openWs(owner.token);
    const b = await openWs(member.token);
    const c = await openWs(outsider.token);
    sockets.push(a, b, c);

    await step('1. A message larger than the limit closes the socket with 1009; a 3 MB one is accepted', async () => {
      const big = await openWs(owner.token);
      sockets.push(big);
      big.ws.send(JSON.stringify({ type: 'noop', payload: 'x'.repeat(3 * 1024 * 1024) }));
      await sleep(600);
      assert.equal(big.state.closeCode, null, 'a Yjs-sized message still passes');
      big.ws.send(JSON.stringify({ type: 'noop', payload: 'x'.repeat(12 * 1024 * 1024) }));
      for (let i = 0; i < 40 && big.state.closeCode === null; i++) await sleep(100);
      assert.equal(big.state.closeCode, 1009);
      await sleep(300);
      assert.equal(a.state.closeCode, null, 'other sockets stay connected: the server did not crash');
      assert.ok((await fetch(`${BASE}/api/health`)).ok, 'server still up');
    });

    await step('1b. A malformed frame (invalid UTF-8 text) does not bring the server down', async () => {
      const bad = await openWs(owner.token);
      sockets.push(bad);
      bad.ws._socket.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0xc3, 0x28])); // masked text frame, bad UTF-8
      for (let i = 0; i < 30 && bad.state.closeCode === null; i++) await sleep(100);
      assert.notEqual(bad.state.closeCode, null, 'bad socket is closed');
      await sleep(300);
      assert.equal(a.state.closeCode, null, 'other sockets stay connected');
      assert.ok((await fetch(`${BASE}/api/health`)).ok, 'server still up');
    });

    await step('2. Typing is relayed with only channel, topic, thread and user', async () => {
      a.send('typing:start', { channelId: chId, topic_id: null, thread_root_id: 'msg-1', evil: 'x'.repeat(5000), userId: 'u-spoofed' });
      await sleep(400);
      const got = typingIn(b);
      assert.equal(got.length, 1, 'member receives it');
      assert.deepEqual(Object.keys(got[0].payload).sort(), ['channel_id', 'thread_root_id', 'topic_id', 'userId']);
      assert.equal(got[0].payload.channel_id, chId);
      assert.equal(got[0].payload.thread_root_id, 'msg-1');
      assert.equal(got[0].payload.userId, 'u-thaovy', 'sender cannot be spoofed');
    });

    await step('3. Repeated typing:start within 2 seconds is dropped, later ones pass', async () => {
      b.inbox.length = 0;
      for (let i = 0; i < 6; i++) a.send('typing:start', { channelId: chId });
      await sleep(400);
      assert.equal(typingIn(b).length, 0, 'still inside the 2 s window from step 2');
      await sleep(1800);
      for (let i = 0; i < 6; i++) a.send('typing:start', { channel_id: chId });
      await sleep(400);
      assert.equal(typingIn(b).length, 1);
    });

    await step('4. typing:stop is relayed once, a second stop is ignored', async () => {
      b.inbox.length = 0;
      a.send('typing:stop', { channelId: chId });
      a.send('typing:stop', { channelId: chId });
      await sleep(400);
      assert.equal(typingIn(b, 'typing:stop').length, 1);
    });

    await step('5. Someone outside the chat cannot send typing into it', async () => {
      b.inbox.length = 0;
      c.send('typing:start', { channelId: chId });
      await sleep(400);
      assert.equal(typingIn(b).length, 0);
    });
  } finally {
    for (const s of sockets) {
      try {
        s.ws.terminate();
      } catch {}
    }
    proc.kill();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R106 ws payload and typing: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
