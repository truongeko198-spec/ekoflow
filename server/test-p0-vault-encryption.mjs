import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { getChunkPath } from './cloud.mjs';

const TEST_PORT = 3960;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-p0-vault-${Date.now()}.db`);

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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function waitForHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

function client(token) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, headers: r.headers, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  const createdArtifactsToCleanup = [];
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[server stderr] ${d}`));

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');

    await step('1. Cloud CAS chunk encrypted at rest (EKOV1) & transparently decrypted on download', async () => {
      const marker = Buffer.from('SECRET-CHUNK-DATA-EKOVAULT-TEST-');
      const plainBuf = Buffer.concat([marker, crypto.randomBytes(64 * 1024)]);
      const chunkHash = sha256(plainBuf);

      const initRes = await admin.http.post('/api/cloud/uploads/init', {
        name: 'vault-secret-test.bin',
        folder_id: 'fld-root',
        mime_type: 'application/octet-stream',
        size_bytes: plainBuf.length,
        chunk_size: plainBuf.length,
        chunk_hashes: [chunkHash],
      });
      assert.ok(initRes.status === 200 || initRes.status === 201, `Expected 200/201, got ${initRes.status}`);
      assert.ok(initRes.data.sessionId);

      const upRes = await fetch(`${BASE}/api/cloud/uploads/${initRes.data.sessionId}/chunk/0`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/octet-stream',
          'X-Chunk-Hash': chunkHash,
        },
        body: plainBuf,
      });
      assert.equal(upRes.status, 200);

      const doneRes = await admin.http.post(`/api/cloud/uploads/${initRes.data.sessionId}/complete`, {});
      assert.ok(doneRes.status === 200 || doneRes.status === 201, `Expected 200/201, got ${doneRes.status}`);
      const fileId = doneRes.data.file.id;

      // Check chunk file on disk starts with EKOV1 and never leaks plaintext marker
      const diskPath = getChunkPath(chunkHash);
      assert.ok(fs.existsSync(diskPath), `Chunk file should exist at ${diskPath}`);
      createdArtifactsToCleanup.push(diskPath);
      const diskBytes = fs.readFileSync(diskPath);
      assert.equal(diskBytes.subarray(0, 5).toString('ascii'), 'EKOV1');
      assert.equal(diskBytes.includes(marker), false, 'Encrypted chunk on disk must not contain plaintext');

      // Download full content via API -> exact original bytes
      const dlRes = await fetch(`${BASE}/api/cloud/files/${fileId}/content`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(dlRes.status, 200);
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      assert.equal(sha256(dlBuf), chunkHash);
    });

    await step('2. Call Recording encrypted on disk (EKOB1 64KB blocks) & HTTP 206 Range streams exact plaintext', async () => {
      const startRes = await admin.http.post('/api/huddles/start', {
        channel_id: 'ch-general',
        title: 'Vault Recording Test',
      });
      assert.equal(startRes.status, 201);
      const huddleId = startRes.data.id;

      const marker = Buffer.from('WEBM-PLAINTEXT-MARKER-99887766:');
      const recPlain = Buffer.concat([marker, crypto.randomBytes(140 * 1024)]);
      const fd = new FormData();
      fd.append('file', new Blob([recPlain], { type: 'video/webm' }), 'vault-rec.webm');
      fd.append('duration_sec', '22');

      const upRes = await fetch(`${BASE}/api/huddles/${huddleId}/recording`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}` },
        body: fd,
      });
      assert.equal(upRes.status, 201);
      const upData = await upRes.json();
      const recId = upData.recording.id;

      // Inspect recording file path in SQLite & verify EKOB1 header on disk
      let storagePath = '';
      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = roDb.prepare('SELECT storage_path FROM huddle_recordings WHERE id = ?').get(recId);
        storagePath = row?.storage_path || '';
      } finally {
        roDb.close();
      }
      assert.ok(storagePath && fs.existsSync(storagePath), 'Recording file must exist on disk');
      createdArtifactsToCleanup.push(storagePath);

      const diskRec = fs.readFileSync(storagePath);
      assert.equal(diskRec.subarray(0, 5).toString('ascii'), 'EKOB1');
      assert.equal(diskRec.includes(marker), false, 'Encrypted recording on disk must not contain plaintext marker');

      // Cross-block Range request bytes=0-65550 (crosses 64KB boundary!)
      const rangeRes = await fetch(
        `${BASE}/api/huddles/recordings/${recId}/stream?token=${encodeURIComponent(admin.token)}`,
        { headers: { Range: 'bytes=0-65550' } },
      );
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
      const slice = Buffer.from(await rangeRes.arrayBuffer());
      assert.equal(slice.length, 65551);
      assert.equal(Buffer.compare(slice, recPlain.subarray(0, 65551)), 0);
    });

    await step('3. Sessions stored as SHA-256 hashes (not raw tokens) & prefix revoke works', async () => {
      const extraSession = await login('ducminh@ekotech.io.vn');

      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const rows = roDb.prepare('SELECT token, token_prefix FROM sessions').all();
        assert.ok(rows.length >= 2);
        for (const r of rows) {
          assert.ok(String(r.token).startsWith('sha256:'), `Session token must be sha256 hashed, got: ${r.token}`);
          assert.notEqual(r.token, admin.token);
          assert.notEqual(r.token, extraSession.token);
          assert.ok(String(r.token_prefix).length >= 8);
        }
      } finally {
        roDb.close();
      }

      const listRes = await extraSession.http.get('/api/auth/sessions');
      assert.equal(listRes.status, 200);
      assert.ok(Array.isArray(listRes.data) && listRes.data.length >= 1);
      const selfSession = listRes.data.find((s) => s.current) || listRes.data[0];
      assert.ok(selfSession.token_prefix);

      const delRes = await extraSession.http.del(`/api/auth/sessions/${selfSession.token_prefix}`);
      assert.equal(delRes.status, 200);

      const afterRevoke = await extraSession.http.get('/api/auth/me');
      assert.equal(afterRevoke.status, 401);
    });

    let hookId = '';
    const plainGemini = 'AIzaSyTestSecretKey-Vault-12345';
    await step('4. Field-level encryption (ekov1:) for bot_settings & enterprise_webhooks secrets', async () => {
      const botRes = await admin.http.patch('/api/bot/settings', { gemini_api_key: plainGemini });
      assert.equal(botRes.status, 200);
      assert.equal(botRes.data.has_gemini_key, true);

      const whRes = await admin.http.post('/api/admin/webhooks', {
        name: 'Vault Secret Hook',
        url: 'https://example.com/hook-vault',
        events: ['task.created'],
      });
      assert.equal(whRes.status, 201);
      hookId = whRes.data.id;
      const returnedPlainSecret = whRes.data.secret;
      assert.ok(returnedPlainSecret && returnedPlainSecret.startsWith('whsec_'));

      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const botRow = roDb.prepare("SELECT value FROM bot_settings WHERE key IN ('org-ekotech:gemini_api_key', 'gemini_api_key') ORDER BY updated_at DESC LIMIT 1").get();
        assert.ok(String(botRow?.value).startsWith('ekov1:'), `bot_settings value must be ekov1 encrypted`);
        assert.equal(String(botRow?.value).includes(plainGemini), false);

        const whRow = roDb.prepare('SELECT secret FROM enterprise_webhooks WHERE id = ?').get(hookId);
        assert.ok(String(whRow?.secret).startsWith('ekov1:'), `webhook secret must be ekov1 encrypted`);
        assert.notEqual(whRow?.secret, returnedPlainSecret);
      } finally {
        roDb.close();
      }
    });

    await step('5. Audit Log hash chain verifies intact, then detects tampering & identifies broken_id', async () => {
      const okRes = await admin.http.get('/api/admin/vault/audit-verify');
      assert.equal(okRes.status, 200);
      assert.equal(okRes.data.valid, true);
      assert.ok(okRes.data.checked > 0);

      let targetId = '';
      let originalDetail = '';
      const rwDb = new DatabaseSync(TMP_DB);
      try {
        const row = rwDb
          .prepare("SELECT id, detail_json FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY rowid DESC LIMIT 1")
          .get();
        assert.ok(row?.id);
        targetId = row.id;
        originalDetail = row.detail_json;
        rwDb.prepare('UPDATE audit_logs SET detail_json = ? WHERE id = ?').run('{"tampered":true}', targetId);
      } finally {
        rwDb.close();
      }

      const failRes = await admin.http.get('/api/admin/vault/audit-verify');
      assert.equal(failRes.status, 200);
      assert.equal(failRes.data.valid, false);
      assert.equal(failRes.data.broken_id, targetId);

      // Restore original detail so chain returns clean afterwards
      const restoreDb = new DatabaseSync(TMP_DB);
      try {
        restoreDb.prepare('UPDATE audit_logs SET detail_json = ? WHERE id = ?').run(originalDetail, targetId);
      } finally {
        restoreDb.close();
      }
      const restoredRes = await admin.http.get('/api/admin/vault/audit-verify');
      assert.equal(restoredRes.data.valid, true);
    });

    await step('6. Org DEK rotation increments version (v1 -> v2) and re-encrypts DB secrets', async () => {
      const rotRes = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rotRes.status, 200);
      assert.equal(rotRes.data.ok, true);
      assert.ok(rotRes.data.key_version >= 2);
      assert.ok(rotRes.data.reencrypted_secrets >= 2);

      const stRes = await admin.http.get('/api/admin/vault/status');
      assert.equal(stRes.status, 200);
      assert.equal(stRes.data.active_key_version, rotRes.data.key_version);
      assert.equal(stRes.data.algorithm, 'AES-256-GCM');

      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const whRow = roDb.prepare('SELECT secret FROM enterprise_webhooks WHERE id = ?').get(hookId);
        assert.ok(
          String(whRow?.secret).startsWith(`ekov1:${rotRes.data.key_version}:`),
          `Expected webhook secret re-encrypted under v${rotRes.data.key_version}, got: ${whRow?.secret}`,
        );
      } finally {
        roDb.close();
      }
    });

    await step('7. Encrypted Cold Backup (.ekobak) VACUUM INTO + Integrity Verification + Download', async () => {
      const bakRes = await admin.http.post('/api/admin/vault/backup', {});
      assert.equal(bakRes.status, 201);
      const backup = bakRes.data.backup;
      assert.ok(backup?.id);
      assert.ok(backup?.storage_path && fs.existsSync(backup.storage_path));
      createdArtifactsToCleanup.push(backup.storage_path);

      const diskBak = fs.readFileSync(backup.storage_path);
      assert.equal(diskBak.subarray(0, 5).toString('ascii'), 'EKOB1');

      const verifyRes = await admin.http.post(`/api/admin/vault/backups/${backup.id}/verify`, {});
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.data.ok, true);
      assert.equal(verifyRes.data.integrity, 'ok');
      assert.equal(verifyRes.data.sha256_match, true);

      // A session token in the URL no longer opens the download.
      const tokenInUrl = await fetch(
        `${BASE}/api/admin/vault/backups/${backup.id}/download?token=${encodeURIComponent(admin.token)}`,
      );
      assert.equal(tokenInUrl.status, 401);
      const ticketRes = await fetch(`${BASE}/api/admin/vault/backups/${backup.id}/download-ticket`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(ticketRes.status, 200);
      const { url } = await ticketRes.json();
      const dlRes = await fetch(`${BASE}${url}`);
      assert.equal(dlRes.status, 200);
      assert.equal((await fetch(`${BASE}${url}`)).status, 401, 'a ticket works only once');
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      assert.equal(Buffer.compare(dlBuf, diskBak), 0);
    });

    console.log(`\nPASS: ${passed}/7 P0 EkoVault KMS & Encrypted Backup checks passed!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 250));
    for (const p of createdArtifactsToCleanup) {
      try { fs.unlinkSync(p); } catch {}
    }
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
