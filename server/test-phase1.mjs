import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3851;
const BASE = `http://localhost:${TEST_PORT}`;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-phase1-'));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 100),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: tmpDir,
      EKOFLOW_DB_PATH: path.join(tmpDir, 'ekoflow.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();

    // 1. Auth: invalid login -> 401, valid login -> 200
    const badLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const adminLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    assert.ok(adminLogin.token);
    assert.equal(adminLogin.user.role_key, 'admin');

    const guestLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'koc.linh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    assert.equal(guestLogin.user.role_key, 'guest');

    // 2. RBAC Enforcement: Guest blocked on Admin & Delete & Approval decide
    const guestAdminRes = await fetch(`${BASE}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${guestLogin.token}` },
    });
    assert.equal(guestAdminRes.status, 403);

    const guestApproveRes = await fetch(`${BASE}/api/approvals/app-01/decide`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${guestLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(guestApproveRes.status, 403);

    const adminOverview = await fetch(`${BASE}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    });
    assert.equal(adminOverview.status, 200);

    // 3. Multi-chunk CAS Upload (4.5 MB = 3 chunks: 2MB + 2MB + 0.5MB)
    const CHUNK_SIZE = 2 * 1024 * 1024;
    const totalSize = 4.5 * 1024 * 1024;
    const bigBuf = crypto.randomBytes(totalSize);
    const fullHash = sha256(bigBuf);

    const chunkSlices = [
      bigBuf.subarray(0, CHUNK_SIZE),
      bigBuf.subarray(CHUNK_SIZE, CHUNK_SIZE * 2),
      bigBuf.subarray(CHUNK_SIZE * 2),
    ];
    const chunkHashes = chunkSlices.map(sha256);

    const init1 = await fetch(`${BASE}/api/cloud/uploads/init`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'CAS-Test-Video-4.5MB.bin',
        folder_id: 'fld-root',
        mime_type: 'application/octet-stream',
        size_bytes: totalSize,
        chunk_size: CHUNK_SIZE,
        chunk_hashes: chunkHashes,
      }),
    }).then((r) => r.json());
    assert.equal(init1.totalChunks, 3);

    for (let i = 0; i < chunkSlices.length; i++) {
      const upChunk = await fetch(`${BASE}/api/cloud/uploads/${init1.sessionId}/chunk/${i}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminLogin.token}`,
          'Content-Type': 'application/octet-stream',
          'X-Chunk-Hash': chunkHashes[i],
        },
        body: chunkSlices[i],
      });
      assert.equal(upChunk.status, 200);
    }

    const done1 = await fetch(`${BASE}/api/cloud/uploads/${init1.sessionId}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.json());
    assert.equal(done1.file.full_hash, fullHash);
    assert.equal(done1.file.current_version_num, 1);

    // 4. Full Download SHA-256 verification + Cross-Chunk HTTP 206 Partial Content Range
    const fullDl = Buffer.from(
      await fetch(`${BASE}/api/cloud/files/${done1.file.id}/content`, {
        headers: { Authorization: `Bearer ${adminLogin.token}` },
      }).then((r) => r.arrayBuffer()),
    );
    assert.equal(sha256(fullDl), fullHash);

    const rangeRes = await fetch(`${BASE}/api/cloud/files/${done1.file.id}/content`, {
      headers: {
        Authorization: `Bearer ${adminLogin.token}`,
        Range: `bytes=${CHUNK_SIZE - 8}-${CHUNK_SIZE + 7}`,
      },
    });
    assert.equal(rangeRes.status, 206);
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(rangeBuf.length, 16);
    assert.deepEqual(rangeBuf, bigBuf.subarray(CHUNK_SIZE - 8, CHUNK_SIZE + 8));

    // 5. Instant 0-byte Deduplication on re-upload
    const init2 = await fetch(`${BASE}/api/cloud/uploads/init`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'CAS-Duplicate-Copy.bin',
        folder_id: 'fld-root',
        mime_type: 'application/octet-stream',
        size_bytes: totalSize,
        chunk_size: CHUNK_SIZE,
        chunk_hashes: chunkHashes,
      }),
    }).then((r) => r.json());
    assert.equal(init2.existingChunkHashes.length, 3);
    const done2 = await fetch(`${BASE}/api/cloud/uploads/${init2.sessionId}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.json());
    assert.ok(done2.stats.saved_bytes >= totalSize);

    // 6. Text File Creation -> Edit v2 -> Restore v1 (creates v3)
    const createdTxt = await fetch(`${BASE}/api/cloud/files/create-text`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'test-ver.md', folder_id: 'fld-root', content: 'Version 1 text' }),
    }).then((r) => r.json());

    const v2 = await fetch(`${BASE}/api/cloud/files/${createdTxt.file.id}/save-text`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Version 2 edited', change_note: 'Edit v2' }),
    }).then((r) => r.json());
    assert.equal(v2.file.current_version_num, 2);

    const v3 = await fetch(`${BASE}/api/cloud/files/${createdTxt.file.id}/versions/${createdTxt.version.id}/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.json());
    assert.equal(v3.version.version_num, 3);

    const restoredContent = await fetch(`${BASE}/api/cloud/files/${createdTxt.file.id}/content`, {
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.text());
    assert.equal(restoredContent, 'Version 1 text');

    // 7. Password-protected Share Link
    const share = await fetch(`${BASE}/api/cloud/files/${createdTxt.file.id}/share`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret', expires_hours: 24 }),
    }).then((r) => r.json());
    const badShare = await fetch(`${BASE}/api/share/${share.token}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'nope' }),
    });
    assert.equal(badShare.status, 401);
    const okShare = await fetch(`${BASE}/api/share/${share.token}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    assert.equal(okShare.status, 200);
    assert.equal(await okShare.text(), 'Version 1 text');

    // 8. Cleanup test Cloud files & run Garbage Collector
    for (const fid of [done1.file.id, done2.file.id, createdTxt.file.id]) {
      await fetch(`${BASE}/api/cloud/files/${fid}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminLogin.token}` },
      });
    }

    console.log('ALL PHASE 1 AUTH, RBAC, CAS CHUNK, RANGE 206 & VERSIONING TESTS PASSED');
  } finally {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.kill('SIGTERM'); } catch { resolve(); }
    });
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
