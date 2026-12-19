import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// R80: people can hide message content from phone and desktop notifications.

const TEST_PORT = 3989;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r80-preview-'));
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

  try {
    const me = await login('linhchi@ekotech.io.vn');

    await step('1. The setting is on by default and can be turned off and back on', async () => {
      const cur = await me.get('/api/notifications/preferences');
      assert.equal(cur.status, 200);
      assert.equal(cur.data.show_preview, true);
      const off = await me.patch('/api/notifications/preferences', { show_preview: false });
      assert.equal(off.status, 200);
      assert.equal(off.data.show_preview, false);
      assert.equal((await me.get('/api/notifications/preferences')).data.show_preview, false);
      assert.equal(off.data.push_enabled, cur.data.push_enabled, 'other settings stay as they were');
    });

    await step('2. With previews off, the push sent to the phone carries no sender or message text', async () => {
      const { buildPushPayload } = await import(new URL('./pushEngine.mjs', import.meta.url).href);
      const db = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const note = { id: 'n1', type: 'chat', title: 'Gia Huy: lương tháng 12', body: 'Bảng lương đính kèm', target_tab: 'chat', target_id: 'ch-1' };
        const hidden = buildPushPayload(db, 'u-linhchi', note);
        assert.equal(hidden.title, 'EkoFlow');
        assert.equal(JSON.stringify(hidden).includes('lương'), false);
        assert.equal(hidden.target_tab, 'chat', 'tapping still opens the right place');
        const shown = buildPushPayload(db, 'u-linhchi', note, { show_preview: true });
        assert.equal(shown.title, note.title);
      } finally {
        db.close();
      }
    });

    console.log(`ALL ${passed} R80 NOTIFICATION PREVIEW TESTS PASSED!`);
  } catch (err) {
    console.error(serverErr.slice(-1500));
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
