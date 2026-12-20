import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

// R102: signing out or revoking a device closes that device's realtime socket at once,
// and only that one: the same user's other devices stay connected.

const TEST_PORT = 4021;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r102-ws-revoke-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const OWNER = 'minhanh@ekotech.io.vn';
const OTHER = 'giahuy@ekotech.io.vn';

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
    del: (u) => call('DELETE', u),
  };
}

async function login(email, password = '123456') {
  const r = await makeClient().post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

async function currentPrefix(client) {
  const r = await client.get('/api/auth/sessions');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const mine = r.data.find((s) => s.is_current);
  assert.ok(mine?.token_prefix, 'current session is listed');
  return mine.token_prefix;
}

// Sockets authenticate with the "hello" message, as the app does.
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
    ws.on('close', (code) => {
      state.closeCode = code;
    });
    ws.on('error', reject);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', token }));
      // Give the server a moment to authenticate the socket.
      setTimeout(
        () =>
          resolve({
            ws,
            inbox,
            state,
            isOpen: () => ws.readyState === WebSocket.OPEN,
            waitClosed: async (ms = 3000) => {
              const end = Date.now() + ms;
              while (Date.now() < end) {
                if (state.closeCode !== null) return state.closeCode;
                await new Promise((r) => setTimeout(r, 25));
              }
              throw new Error('socket was not closed');
            },
          }),
        200,
      );
    });
  });
}

function startServer() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_WS_PING_MS: '1500',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => {
    proc.errText += d.toString();
  });
  return proc;
}

async function stillOpen(sock, label) {
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(sock.isOpen(), `${label} stays connected (close code ${sock.state.closeCode})`);
}

async function run() {
  const proc = startServer();
  const sockets = [];
  const track = (s) => (sockets.push(s), s);
  try {
    await waitForHealth();
    const keep = await login(OWNER);
    const keepWs = track(await openWs(keep.token));

    await step('1. Sign-out closes that device socket, with session:revoked, and nothing else', async () => {
      const a = await login(OWNER);
      const aWs = track(await openWs(a.token));
      const r = await a.post('/api/auth/logout');
      assert.equal(r.status, 200);
      assert.equal(await aWs.waitClosed(), 4001);
      assert.ok(aWs.inbox.some((m) => m.type === 'session:revoked'), 'client is told why');
      await stillOpen(keepWs, 'the other device of the same user');
    });

    await step('2. Revoking one device from the device list closes its socket', async () => {
      const c = await login(OWNER);
      const cWs = track(await openWs(c.token));
      const prefix = await currentPrefix(c);
      const r = await keep.del(`/api/auth/sessions/${encodeURIComponent(prefix)}`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.deleted, 1);
      assert.equal(await cWs.waitClosed(), 4001);
      await stillOpen(keepWs, 'the device that revoked it');
    });

    await step('3. Admin revoking an employee session closes the employee socket', async () => {
      const g = await login(OTHER);
      const gWs = track(await openWs(g.token));
      const prefix = await currentPrefix(g);
      const r = await keep.del(`/api/admin/sessions/${encodeURIComponent(prefix)}`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.deleted, 1);
      assert.equal(await gWs.waitClosed(), 4001);
      await stillOpen(keepWs, 'the admin');
    });

    await step('4. Admin password reset closes every socket of that employee', async () => {
      const g1 = track(await openWs((await login(OTHER)).token));
      const g2 = track(await openWs((await login(OTHER)).token));
      const r = await keep.post('/api/admin/users/u-giahuy/reset-password', { password: 'Reset-Pass-2026' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(await g1.waitClosed(), 4001);
      assert.equal(await g2.waitClosed(), 4001);
      await stillOpen(keepWs, 'the admin');
    });

    await step('5. A session removed by any other path is caught by the periodic check', async () => {
      const e = await login(OWNER);
      const eWs = track(await openWs(e.token));
      const prefix = await currentPrefix(e);
      const db = new DatabaseSync(TMP_DB);
      try {
        const n = db
          .prepare("DELETE FROM sessions WHERE substr(COALESCE(token_prefix, ''), 1, ?) = ? OR substr(token, 1, ?) = ?")
          .run(prefix.length, prefix, prefix.length, prefix).changes;
        assert.equal(n, 1);
      } finally {
        db.close();
      }
      assert.equal(await eWs.waitClosed(4500), 4001);
      await stillOpen(keepWs, 'a device whose session is still valid');
    });

    await step('6. Changing the password closes the other devices, keeps the current one', async () => {
      const f = track(await openWs((await login(OWNER)).token));
      const r = await keep.post('/api/auth/change-password', { current_password: '123456', new_password: 'New-Pass-2026' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.ok(r.data.revoked_sessions >= 1);
      assert.equal(await f.waitClosed(), 4001);
      await stillOpen(keepWs, 'the device that changed the password');
    });
  } finally {
    for (const s of sockets) {
      try {
        s.ws.terminate();
      } catch {}
    }
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R102 ws session revoke: ${passed}/6 passed`);
  if (passed !== 6) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
