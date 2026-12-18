import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3861;
const BASE = `http://localhost:${TEST_PORT}`;
const PLATFORM_OPS_KEY = 'test-ent-platform-ops-key';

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-ent-mesh-'));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 100),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: tmpDir,
      EKOFLOW_DB_PATH: path.join(tmpDir, 'ekoflow.db'),
      EKOFLOW_PLATFORM_OPS_KEY: PLATFORM_OPS_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();

    // 1. Auth providers + Google OAuth login
    const providers = await fetch(`${BASE}/api/auth/providers`).then((r) => r.json());
    assert.equal(typeof providers.google_configured, 'boolean');

    const uniqueEmail = `founder.${Date.now()}@gmail.com`;
    const blockedGg = await fetch(`${BASE}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, name: 'QA Google Founder' }),
    });
    assert.equal(blockedGg.status, 400);

    const ggLogin = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, name: 'QA Google Founder', password: 'Password123' }),
    }).then((r) => r.json());
    assert.ok(ggLogin.token);

    const hdr = { Authorization: `Bearer ${ggLogin.token}`, 'Content-Type': 'application/json' };
    const opsHdr = { ...hdr, 'x-platform-ops-key': PLATFORM_OPS_KEY };

    // 2. Create Company & verify active_org_id + R2 default config
    const createdOrg = await fetch(`${BASE}/api/orgs`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ name: 'QA Mesh Commerce Co', plan: 'Enterprise Mesh' }),
    }).then((r) => r.json());
    assert.ok(createdOrg.organization.id);
    assert.equal(createdOrg.organization.name, 'QA Mesh Commerce Co');
    assert.ok(createdOrg.organization.org_code.startsWith('EKO-'));

    // Join Eko Tech Agency & switch back to created org
    // EkoTech's admin lets its company code admit people directly (the default now asks an admin first).
    const adminLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    const openCode = await fetch(`${BASE}/api/admin/organization`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code_join_mode: 'open' }),
    });
    assert.equal(openCode.status, 200);
    const joined = await fetch(`${BASE}/api/orgs/join`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ org_code: 'EKO-8842-VN' }),
    }).then((r) => r.json());
    assert.equal(joined.organization.id, 'org-ekotech');

    const switched = await fetch(`${BASE}/api/orgs/switch`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ org_id: createdOrg.organization.id }),
    }).then((r) => r.json());
    assert.equal(switched.organization.id, createdOrg.organization.id);

    // 3. Verify ordinary Tenant Admin is blocked (403) from Platform R2 Config, while Platform Operator succeeds
    const r2Blocked = await fetch(`${BASE}/api/mesh/r2-config`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ bucket: 'should-block' }),
    });
    assert.equal(r2Blocked.status, 403);

    const r2Saved = await fetch(`${BASE}/api/mesh/r2-config`, {
      method: 'POST',
      headers: opsHdr,
      body: JSON.stringify({
        bucket: 'qa-edge-buffer',
        buffer_ttl_hours: 12,
        web_storage_mode: 'read_only_redirect',
        enabled: true,
      }),
    }).then((r) => r.json());
    assert.equal(r2Saved.bucket, 'qa-edge-buffer');
    assert.equal(r2Saved.web_storage_mode, 'read_only_redirect');

    const deskNode = await fetch(`${BASE}/api/mesh/nodes/register`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ device_name: 'Founder Tauri Laptop', platform: 'desktop', allocated_gb: 128 }),
    }).then((r) => r.json());
    assert.equal(deskNode.platform, 'desktop');

    const mobNode = await fetch(`${BASE}/api/mesh/nodes/register`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ device_name: 'Founder Capacitor Phone', platform: 'mobile', allocated_gb: 32 }),
    }).then((r) => r.json());
    assert.equal(mobNode.platform, 'mobile');

    // 4. Encrypt & Shard odd-byte-length binary payload (1337 bytes)
    const originalBuf = crypto.randomBytes(1337);
    const originalSha = crypto.createHash('sha256').update(originalBuf).digest('hex');

    const uploaded = await fetch(`${BASE}/api/mesh/encrypt-upload`, {
      method: 'POST',
      headers: opsHdr,
      body: JSON.stringify({
        file_name: 'contract-odd-bytes.bin',
        mime_type: 'application/octet-stream',
        content_base64: originalBuf.toString('base64'),
      }),
    }).then((r) => r.json());
    assert.ok(uploaded.id);
    assert.equal(uploaded.shards.length, 4);
    assert.equal(uploaded.original_sha256, originalSha);

    // 5. Evict R2 Edge Buffer (moving storage responsibility cleanly onto App Mesh)
    const evicted = await fetch(`${BASE}/api/mesh/r2-evict`, { method: 'POST', headers: opsHdr }).then((r) => r.json());
    assert.equal(evicted.evicted_manifests, 1);

    // 6. Take Desktop Node OFFLINE — now ONLY Mobile node shards (2 of 4 shards, no R2!) remain!
    const offRes = await fetch(`${BASE}/api/mesh/nodes/${deskNode.id}`, {
      method: 'PATCH',
      headers: hdr,
      body: JSON.stringify({ status: 'offline' }),
    }).then((r) => r.json());
    assert.equal(offRes.status, 'offline');

    // 7. Reconstruct via GF(256) MDS parity & verify byte-for-byte SHA-256!
    const dlRes = await fetch(`${BASE}/api/mesh/manifests/${uploaded.id}/reconstruct`, { headers: opsHdr });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-mesh-verified'), originalSha);
    const reconstructedBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(reconstructedBuf.length, originalBuf.length);
    assert.equal(Buffer.compare(reconstructedBuf, originalBuf), 0);

    // 8. Notifications auto-trigger on approval + read-all (scoped to same org step-1 approver)
    const memberLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ducminh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    const memberHdr = { Authorization: `Bearer ${memberLogin.token}`, 'Content-Type': 'application/json' };

    const mgrLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'giahuy@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    const mgrHdr = { Authorization: `Bearer ${mgrLogin.token}`, 'Content-Type': 'application/json' };

    const appRes = await fetch(`${BASE}/api/approvals`, {
      method: 'POST',
      headers: memberHdr,
      body: JSON.stringify({ type: 'expense', title: 'QA Notification Approval', amount_vnd: 500000 }),
    }).then((r) => r.json());
    assert.ok(appRes.id);

    const notifs = await fetch(`${BASE}/api/notifications`, { headers: mgrHdr }).then((r) => r.json());
    assert.ok(notifs.notifications.some((n) => n.title.includes('QA Notification Approval')));

    const readAll = await fetch(`${BASE}/api/notifications/read-all`, { method: 'POST', headers: mgrHdr }).then((r) => r.json());
    assert.equal(readAll.ok, true);

    console.log('ALL ENTERPRISE GOOGLE AUTH, MULTI-COMPANY, HYBRID R2 MESH & NOTIFICATIONS TESTS PASSED!');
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
