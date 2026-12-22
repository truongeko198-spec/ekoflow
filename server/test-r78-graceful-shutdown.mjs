import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import * as Y from 'yjs';

// R78: a restart saves live Doc edits, tells apps to reconnect and exits cleanly.

const TEST_PORT = 3987;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r78-shutdown-'));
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


function startServer() {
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
  proc.errText = '';
  proc.stderr.on('data', (d) => {
    proc.errText += d.toString();
  });
  return proc;
}

function openWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const inbox = [];
    ws.on('message', (raw) => {
      try {
        inbox.push(JSON.parse(raw.toString()));
      } catch {}
    });
    ws.on('error', reject);
    ws.on('open', () =>
      resolve({
        ws,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: async (pred, ms = 4000) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            const i = inbox.findIndex(pred);
            if (i >= 0) return inbox.splice(i, 1)[0];
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error('WS waitFor timeout');
        },
      }),
    );
  });
}

async function run() {
  let proc = startServer();
  await waitForHealth();
  try {
    const owner = await login('minhanh@ekotech.io.vn');
    const created = await owner.post('/api/docs', { title: 'R78 Doc', blocks: [{ id: 'b1', type: 'p', text: 'start' }] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const docId = created.data.id;

    let closeCode = null;
    let exitInfo = null;
    await step('1. SIGTERM right after an edit: the edit is saved, apps get 1012, the server exits', async () => {
      const live = await openWs(owner.token);
      live.ws.on('close', (code) => {
        closeCode = code;
      });
      live.send('collab:join', { roomType: 'doc', entityId: docId });
      await live.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === docId);
      const ydoc = new Y.Doc();
      ydoc.getMap('meta').set('title', 'Saved On Shutdown');
      live.send('collab:update', {
        roomType: 'doc',
        entityId: docId,
        updateB64: Buffer.from(Y.encodeStateAsUpdate(ydoc)).toString('base64'),
      });
      await new Promise((r) => setTimeout(r, 150)); // well inside the 2-second save delay
      const exited = new Promise((r) => proc.once('exit', (code, signal) => r({ code, signal, at: Date.now() })));
      const sentAt = Date.now();
      proc.kill('SIGTERM');
      exitInfo = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 9000))]);
      assert.ok(exitInfo, 'server exits after SIGTERM');
      assert.equal(exitInfo.code, 0);
      assert.ok(exitInfo.at - sentAt < 6000, `exited in ${exitInfo.at - sentAt} ms`);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(closeCode, 1012);

      const db = new DatabaseSync(TMP_DB, { readOnly: true });
      const row = db.prepare('SELECT state_b64 FROM collab_yjs_states WHERE entity_id = ?').get(docId);
      db.close();
      assert.ok(row, 'live room state was written');
      const restored = new Y.Doc();
      Y.applyUpdate(restored, new Uint8Array(Buffer.from(row.state_b64, 'base64')));
      assert.equal(restored.getMap('meta').get('title'), 'Saved On Shutdown');
    });

    await step('2. After the restart the edit comes back to a new connection', async () => {
      proc = startServer();
      await waitForHealth();
      const again = await login('minhanh@ekotech.io.vn');
      const live = await openWs(again.token);
      live.send('collab:join', { roomType: 'doc', entityId: docId });
      const sync = await live.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === docId);
      const restored = new Y.Doc();
      Y.applyUpdate(restored, new Uint8Array(Buffer.from(sync.payload.updateB64, 'base64')));
      assert.equal(restored.getMap('meta').get('title'), 'Saved On Shutdown');
      live.ws.close();
    });

    console.log(`ALL ${passed} R78 GRACEFUL SHUTDOWN TESTS PASSED!`);
  } catch (err) {
    console.error(String(proc.errText || '').slice(-1500));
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
