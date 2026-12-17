import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3944;
const OPS_PORT = 3945;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r42-offline-'));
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
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('R42 test server failed to become healthy');
}

function spawnServer() {
  return spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(OPS_PORT),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
}

function makeClient(token = null) {
  return async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, ok: r.ok, json, text };
  };
}

async function login(email, password = '123456') {
  const r = await makeClient()('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${r.text}`);
  return { token: r.json.token, user: r.json.user };
}

console.log('=== R42 Offline Cache & Reconnect Sync Server Compatibility Tests ===');

let proc;
try {
  proc = spawnServer();
  await waitForHealth();

  const owner = await login('minhanh@ekotech.io.vn');
  const member = await login('ducminh@ekotech.io.vn');
  const ownerApi = makeClient(owner.token);
  const memberApi = makeClient(member.token);

  let docId = null;
  let sheetId = null;

  await step('1. Bootstrap exposes docs & spreadsheets arrays for client offline IndexedDB caching', async () => {
    const boot = await memberApi('GET', '/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.ok(Array.isArray(boot.json.docs), 'bootstrap.docs should be an array');
    assert.ok(Array.isArray(boot.json.spreadsheets), 'bootstrap.spreadsheets should be an array');
  });

  await step('2. Doc queued offline PATCH payload (title + blocks) replays cleanly on reconnect', async () => {
    const created = await memberApi('POST', '/api/docs', {
      title: 'Offline Doc Base',
      visibility: 'org',
      blocks: [{ id: 'b1', type: 'p', text: 'Initial online text' }],
    });
    assert.equal(created.status, 201);
    docId = created.json.id;

    // Replay coalesced offline patch payload without expected_version (matches upsertEntityOutboxItem)
    const replayed = await memberApi('PATCH', `/api/docs/${docId}`, {
      title: 'Offline Doc Edited',
      blocks: [
        { id: 'b1', type: 'p', text: 'Edited while offline and synced on reconnect' },
        { id: 'b2', type: 'todo', text: 'Verify sync', checked: true },
      ],
    });
    assert.equal(replayed.status, 200, replayed.text);
    assert.equal(replayed.json.title, 'Offline Doc Edited');
    assert.equal(replayed.json.blocks.length, 2);
    assert.equal(replayed.json.blocks[1].checked, true);

    const listRes = await ownerApi('GET', '/api/docs');
    const fetched = listRes.json.find((d) => d.id === docId);
    assert.equal(fetched.title, 'Offline Doc Edited');
    assert.equal(fetched.blocks[0].text, 'Edited while offline and synced on reconnect');
  });

  await step('3. Sheet queued offline PATCH payload (title + tabs + locale) replays cleanly on reconnect', async () => {
    const created = await ownerApi('POST', '/api/sheets', {
      title: 'Offline Sheet Base',
      org_access: 'edit',
      tabs: [{ id: 't1', name: 'Sheet1', cells: { A1: { v: '10' } } }],
    });
    assert.equal(created.status, 201);
    sheetId = created.json.id;

    // Replay coalesced offline sheet patch
    const replayed = await memberApi('PATCH', `/api/sheets/${sheetId}`, {
      title: 'Offline Sheet Updated',
      locale: 'en',
      tabs: [
        {
          id: 't1',
          name: 'Sheet1',
          cells: {
            A1: { v: '10' },
            A2: { v: '25' },
            A3: { v: '=SUM(A1:A2)', bold: true },
          },
        },
      ],
    });
    assert.equal(replayed.status, 200, replayed.text);
    assert.equal(replayed.json.title, 'Offline Sheet Updated');
    assert.equal(replayed.json.locale, 'en');
    assert.equal(replayed.json.tabs[0].cells.A3.v, '=SUM(A1:A2)');

    const fetched = await ownerApi('GET', `/api/sheets/${sheetId}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.tabs[0].cells.A2.v, '25');
  });

  await step('4. Cross-org user cannot replay queued offline patches onto another workspace doc/sheet', async () => {
    const ext = await makeClient()('POST', '/api/auth/register', {
      email: 'r42outsider@other.vn',
      password: 'Password123!',
      name: 'R42 Outsider',
      orgName: 'Other Org',
    });
    assert.equal(ext.status, 201);
    const extApi = makeClient(ext.json.token);

    const rDoc = await extApi('PATCH', `/api/docs/${docId}`, { title: 'Hijack' });
    assert.ok([403, 404].includes(rDoc.status), `Expected 403/404, got ${rDoc.status}`);
    const rSheet = await extApi('PATCH', `/api/sheets/${sheetId}`, { title: 'Hijack' });
    assert.ok([403, 404].includes(rSheet.status), `Expected 403/404, got ${rSheet.status}`);
    const checkSheet = await ownerApi('GET', `/api/sheets/${sheetId}`);
    assert.equal(checkSheet.json.title, 'Offline Sheet Updated');
  });

  console.log(`\nALL R42 TESTS PASSED (${passed}/${passed})`);
} finally {
  await stopServer(proc);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
