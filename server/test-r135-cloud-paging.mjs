import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// R134: wrong field types get a clear 400 instead of a server error.

const TEST_PORT = 4058;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r135-cloud-paging-'));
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


async function loginAs(email, ua) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return makeClient(data.token);
}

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
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0';
    const admin = await loginAs('minhanh@ekotech.io.vn', UA);
    const member = await loginAs('ducminh@ekotech.io.vn', UA);
    const me = await admin.get('/api/auth/me');
    const adminId = me.data.user?.id || me.data.id;
    assert.ok(adminId, JSON.stringify(me.data));

    const folder = await admin.post('/api/cloud/folders', { name: 'R135 thư mục' });
    assert.ok(folder.status === 200 || folder.status === 201, JSON.stringify(folder.data));
    const folderId = folder.data.id || folder.data.folder?.id;

    const db = new DatabaseSync(TMP_DB);
    const insert = db.prepare(
      `INSERT INTO cloud_files (id, org_id, folder_id, name, mime_type, size_bytes, current_version_id, current_version_num,
        full_hash, owner_id, starred, trashed, visibility, created_at, updated_at)
       VALUES (?, 'org-ekotech', ?, ?, 'text/plain', 10, ?, 1, ?, ?, 0, 0, ?, ?, ?)`,
    );
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 45; i += 1) {
      const ts = new Date(base + Math.floor(i / 3) * 1000).toISOString();
      insert.run(
        `cf-r135-${String(i).padStart(2, '0')}`,
        i < 12 ? folderId : 'fld-root',
        i === 7 ? 'R135 bao-cao-dac-biet.txt' : `R135 tep ${i}.txt`,
        `ver-r135-${i}`,
        `hash-r135-${i}`,
        adminId,
        i % 5 === 0 ? 'private' : 'team',
        ts,
        ts,
      );
    }
    db.close();

    await step('1. Paged file list returns every file once, newest first', async () => {
      const full = await admin.get('/api/cloud/overview');
      assert.equal(full.status, 200);
      assert.equal(full.data.files_next_cursor, null);
      const expected = full.data.files.map((f) => f.id);
      const first = await admin.get('/api/cloud/overview?files_limit=10');
      assert.equal(first.data.files.length, 10);
      assert.ok(first.data.files_next_cursor);
      const seen = first.data.files.map((f) => f.id);
      let cursor = first.data.files_next_cursor;
      let guard = 0;
      while (cursor && guard < 50) {
        const page = await admin.get(`/api/cloud/files?limit=10&before=${encodeURIComponent(cursor)}`);
        assert.equal(page.status, 200, JSON.stringify(page.data));
        seen.push(...page.data.items.map((f) => f.id));
        cursor = page.data.next_cursor;
        guard += 1;
      }
      assert.equal(new Set(seen).size, seen.length, 'no duplicates');
      assert.deepEqual([...seen].sort(), [...expected].sort());
      const updatedAt = new Map(full.data.files.map((f) => [f.id, f.updated_at]));
      for (let i = 1; i < seen.length; i += 1) {
        assert.ok(updatedAt.get(seen[i - 1]) >= updatedAt.get(seen[i]), `order at ${i}`);
      }
    });

    await step('2. Folder and name filters, and private files stay hidden from other members', async () => {
      const inFolder = await admin.get(`/api/cloud/files?folder_id=${folderId}&limit=100`);
      assert.equal(inFolder.data.items.length, 12);
      assert.ok(inFolder.data.items.every((f) => f.folder_id === folderId));
      const byName = await admin.get(`/api/cloud/files?q=${encodeURIComponent('dac-biet')}`);
      assert.deepEqual(
        byName.data.items.map((f) => f.id),
        ['cf-r135-07'],
      );
      const wildcard = await admin.get(`/api/cloud/files?q=${encodeURIComponent('%')}`);
      assert.equal(wildcard.data.items.length, 0);
      const memberFiles = [];
      let cursor = null;
      do {
        const page = await member.get(`/api/cloud/files?limit=7${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        memberFiles.push(...page.data.items);
        cursor = page.data.next_cursor;
      } while (cursor);
      const memberIds = new Set(memberFiles.map((f) => f.id));
      for (let i = 0; i < 45; i += 1) {
        const id = `cf-r135-${String(i).padStart(2, '0')}`;
        assert.equal(memberIds.has(id), i % 5 !== 0, id);
      }
    });

    console.log(`R135 cloud paging: ${passed}/2 passed`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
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
