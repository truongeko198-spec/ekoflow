import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 3976;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r76-${Date.now()}.db`);
const TMP_DATA_ROOT = path.join(os.tmpdir(), `ekoflow-r76-root-${Date.now()}`);
fs.mkdirSync(TMP_DATA_ROOT, { recursive: true });

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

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

async function waitForHealth(getErr) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Test server failed to start. stderr=${getErr()}`);
}

function client(token) {
  const call = async (method, url, body, extraHeaders = {}) => {
    const isRaw = Buffer.isBuffer(body);
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        ...(isRaw ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data, text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}, h = {}) => call('PUT', u, b, h),
    patch: (u, b = {}) => call('PATCH', u, b),
  };
}

async function login(email, password = '123456') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DATA_ROOT: TMP_DATA_ROOT,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth(() => serverErr);
    console.log('\n=== R76 Perf / Quota / Bootstrap / Accrue Idempotency ===');

    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const outsider = await login('linhchi@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');

    const { DatabaseSync } = await import('node:sqlite');

    await step('1. All 14 hot-path DB indexes exist in sqlite_master', async () => {
      const expected = [
        'idx_files_stored_name',
        'idx_files_org_in_cloud',
        'idx_base_records_table_del_pos',
        'idx_cloud_files_org_trashed_upd',
        'idx_cloud_files_folder',
        'idx_cloud_file_versions_file_num',
        'idx_cloud_shares_file',
        'idx_approvals_org_status_created',
        'idx_approval_steps_approval_order',
        'idx_approval_steps_approver',
        'idx_channel_members_user',
        'idx_sessions_user',
        'idx_sessions_expires',
        'idx_huddles_org_active_started',
      ];
      const d = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const names = new Set(
          d.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name),
        );
        for (const idx of expected) {
          assert.ok(names.has(idx), `Missing index ${idx}`);
        }
      } finally {
        d.close();
      }
    });

    await step('2. /api/bootstrap hides private-channel files from outsider/guest and shows shared restricted spreadsheet', async () => {
      const privCh = await admin.http.post('/api/channels', { name: 'r76-priv-files', visibility: 'private', member_ids: [admin.user.id] });
      assert.equal(privCh.status, 201);
      const d = new DatabaseSync(TMP_DB);
      try {
        d.prepare(
          'INSERT INTO files (id, org_id, original_name, stored_name, mime_type, size_bytes, url, uploader_id, channel_id, in_cloud, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        ).run('file-r76-priv', 'org-ekotech', 'SecretR76.pdf', 'secret-r76.pdf', 'application/pdf', 123, '/uploads/secret-r76.pdf', admin.user.id, privCh.data.id, 0, new Date().toISOString());
      } finally {
        d.close();
      }

      const bOut = await outsider.http.get('/api/bootstrap');
      assert.equal(bOut.data.files.some((f) => f.id === 'file-r76-priv'), false);
      const bGuest = await guest.http.get('/api/bootstrap');
      assert.equal(bGuest.data.files.some((f) => f.id === 'file-r76-priv'), false);
      const bAdmin = await admin.http.get('/api/bootstrap');
      assert.equal(bAdmin.data.files.some((f) => f.id === 'file-r76-priv'), true);

      // Shared restricted spreadsheet appears in bootstrap for recipient
      const sh = await admin.http.post('/api/sheets', { title: 'SharedRestrictedR76', visibility: 'restricted' });
      assert.equal(sh.status, 201);
      const perm = await admin.http.put(`/api/sheets/${sh.data.id}/permissions`, {
        visibility: 'restricted',
        entries: [{ subject_type: 'user', subject_id: member.user.id, access_level: 'view' }],
      });
      assert.equal(perm.status, 200, JSON.stringify(perm.data));
      const bMem = await member.http.get('/api/bootstrap');
      assert.equal(bMem.data.spreadsheets.some((s) => s.id === sh.data.id), true);
      const bOut2 = await outsider.http.get('/api/bootstrap');
      assert.equal(bOut2.data.spreadsheets.some((s) => s.id === sh.data.id), false);
    });

    await step('3. getCloudStats batches >1200 chunk hashes and includes office_bytes; uploads/complete re-checks quota (413)', async () => {
      process.env.EKOFLOW_DB_PATH = TMP_DB;
      process.env.EKOFLOW_DATA_ROOT = TMP_DATA_ROOT;
      const { getCloudStats } = await import('./cloud.mjs');
      const d = new DatabaseSync(TMP_DB);
      try {
        const fakeHashes = Array.from({ length: 1250 }, (_, i) => sha256(Buffer.from(`chunk-${i}`)));
        d.prepare(
          'INSERT INTO cloud_files (id, org_id, folder_id, name, mime_type, size_bytes, current_version_id, current_version_num, full_hash, owner_id, starred, trashed, visibility, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run('cf-r76-many', 'org-ekotech', 'fld-root', 'many.bin', 'application/octet-stream', 1250, 'cfv-r76-many', 1, 'h-many', admin.user.id, 0, 0, 'team', new Date().toISOString(), new Date().toISOString());
        d.prepare(
          'INSERT INTO cloud_file_versions (id, file_id, version_num, size_bytes, chunk_size, chunk_hashes_json, full_hash, editor_id, change_note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        ).run('cfv-r76-many', 'cf-r76-many', 1, 1250, 1, JSON.stringify(fakeHashes), 'h-many', admin.user.id, 'test', new Date().toISOString());
        const stats = getCloudStats(d, 'org-ekotech');
        assert.equal(typeof stats.office_bytes, 'number');
        assert.ok(stats.office_bytes >= 0);
        assert.equal(
          stats.total_used_bytes,
          stats.logical_bytes + stats.recordings_bytes + stats.chat_files_bytes + stats.office_bytes,
        );

        // Clean fake row before quota test
        d.prepare('DELETE FROM cloud_file_versions WHERE id = ?').run('cfv-r76-many');
        d.prepare('DELETE FROM cloud_files WHERE id = ?').run('cf-r76-many');
      } finally {
        d.close();
      }

      // Under-report size_bytes at init, upload larger real chunk, expect 413 at complete
      const bigChunk = Buffer.alloc(1024, 0x41);
      const hBig = sha256(bigChunk);
      const init = await admin.http.post('/api/cloud/uploads/init', {
        name: 'lie.bin',
        mime_type: 'application/octet-stream',
        size_bytes: 1,
        chunk_hashes: [hBig],
      });
      assert.ok(init.status === 200 || init.status === 201);
      const put = await admin.http.put(`/api/cloud/uploads/${init.data.sessionId}/chunk/0`, bigChunk, {
        'Content-Type': 'application/octet-stream',
        'X-Chunk-Hash': hBig,
      });
      assert.equal(put.status, 200);

      // Tighten org quota right before complete (simulating concurrent uploads or lying size_bytes)
      const d2 = new DatabaseSync(TMP_DB);
      try {
        d2.prepare("UPDATE organizations SET storage_quota_bytes = 500 WHERE id = 'org-ekotech'").run();
      } finally {
        d2.close();
      }
      const complete = await admin.http.post(`/api/cloud/uploads/${init.data.sessionId}/complete`, {});
      assert.equal(complete.status, 413, `Expected 413, got ${complete.status}: ${JSON.stringify(complete.data)}`);
    });

    await step('4. GET /api/notifications pages accurately via SQL LIMIT/OFFSET', async () => {
      const d = new DatabaseSync(TMP_DB);
      try {
        const ins = d.prepare(
          'INSERT INTO notifications (id, org_id, user_id, type, title, body, is_read, created_at) VALUES (?,?,?,?,?,?,?,?)',
        );
        for (let i = 1; i <= 5; i++) {
          ins.run(`ntf-r76-${i}`, 'org-ekotech', outsider.user.id, 'task', `NTF ${i}`, '', 0, `2026-12-19T0${i}:00:00.000Z`);
        }
      } finally {
        d.close();
      }
      const page = await outsider.http.get('/api/notifications?limit=2&offset=1');
      assert.equal(page.status, 200);
      assert.equal(page.data.notifications.length, 2);
      assert.ok(page.data.total >= 5);
    });

    await step('5. Monthly leave accrual is idempotent per org/month (returns 409 on repeat)', async () => {
      const r1 = await admin.http.post('/api/attendance/leave-balances/accrue', { mode: 'monthly', year: 2026, month: 12, amount: 1 });
      assert.equal(r1.status, 200, JSON.stringify(r1.data));
      const r2 = await admin.http.post('/api/attendance/leave-balances/accrue', { mode: 'monthly', year: 2026, month: 12, amount: 1 });
      assert.equal(r2.status, 409, JSON.stringify(r2.data));
    });

    console.log(`\nPASS: test-r76-perf-quota-bootstrap (${passed}/5 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    for (const p of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`, TMP_DATA_ROOT]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
