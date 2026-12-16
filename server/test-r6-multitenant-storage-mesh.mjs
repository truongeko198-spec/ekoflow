import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { MESH_NODES_DIR } from './meshStorage.mjs';

const TEST_PORT = 3970;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r6-mesh-${Date.now()}.db`);
const PLATFORM_OPS_KEY = 'test-r6-platform-ops-key';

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
  throw new Error('Test server failed to start');
}

function client(token, extraHeaders = {}) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data, headers: r.headers };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function googleLogin(email, name) {
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password: 'Password123' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}`);
  return {
    http: client(data.token),
    ops: client(data.token, { 'x-platform-ops-key': PLATFORM_OPS_KEY }),
    token: data.token,
    user: data.user,
  };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_PLATFORM_OPS_KEY: PLATFORM_OPS_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const createdNodeDirs = [];

  try {
    await waitForHealth();

    const founderA = await googleLogin(`alpha.${Date.now()}@startup.vn`, 'Founder Alpha');
    const founderB = await googleLogin(`beta.${Date.now()}@startup.vn`, 'Founder Beta');

    let orgAlphaId = '';
    let alphaNodes = [];
    let manifestId = '';
    let originalBuf = null;
    let originalSha = '';

    await step('1. Multi-Company Provisioning: Startup Alpha & Beta get isolated 50GB R2 Free Buffer configs', async () => {
      const resA = await founderA.http.post('/api/orgs', { name: 'Startup Alpha Tech', plan: 'Startup Mesh' });
      assert.equal(resA.status, 201);
      orgAlphaId = resA.data.organization.id;
      assert.equal(resA.data.organization.storage_quota_bytes, 5 * 1024 * 1024 * 1024);

      const resB = await founderB.http.post('/api/orgs', { name: 'Startup Beta Studio', plan: 'Startup Mesh' });
      assert.equal(resB.status, 201);
      assert.notEqual(resB.data.organization.id, orgAlphaId);

      const topoTenantA = await founderA.http.get('/api/mesh/topology');
      assert.equal(topoTenantA.status, 200);
      assert.equal(topoTenantA.data.r2Config, null, 'Startup Tenant Admin must not receive internal R2 config');
      assert.equal(topoTenantA.data.summary.storageQuotaBytes, 5 * 1024 * 1024 * 1024);

      const topoA = await founderA.ops.get('/api/mesh/topology');
      assert.equal(topoA.status, 200);
      assert.equal(topoA.data.r2Config.quota_bytes, 5 * 1024 * 1024 * 1024);
      assert.equal(topoA.data.r2Config.adaptive_redundancy, true);
    });

    await step('2. Adaptive RS(4,2) (150% overhead) & strict User Anti-Affinity across 6 distinct users', async () => {
      for (let i = 1; i <= 6; i++) {
        const reg = await founderA.http.post('/api/mesh/nodes/register', {
          device_name: `Alpha Desktop Staff #${i}`,
          platform: 'desktop',
          allocated_gb: 20,
          user_id: `u-alpha-staff-${i}`,
        });
        assert.equal(reg.status, 201);
        assert.equal(reg.data.endpoint_hint, undefined, 'Tenant response must strip internal endpoint_hint');
        alphaNodes.push(reg.data);
        createdNodeDirs.push(reg.data.id);
      }

      originalBuf = crypto.randomBytes(17_531);
      originalSha = crypto.createHash('sha256').update(originalBuf).digest('hex');

      const up = await founderA.ops.post('/api/mesh/encrypt-upload', {
        file_name: 'startup-pitch-deck.pdf',
        mime_type: 'application/pdf',
        content_base64: originalBuf.toString('base64'),
      });
      assert.equal(up.status, 201);
      manifestId = up.data.id;
      assert.equal(up.data.redundancy_mode, 'rs42');
      assert.equal(up.data.k_required, 4);
      assert.equal(up.data.n_total, 6);
      assert.equal(up.data.shards.length, 6);
      assert.equal(Boolean(up.data.anti_affinity_ok), true);

      const topo = await founderA.ops.get('/api/mesh/topology');
      const mInfo = topo.data.manifests.find((m) => m.id === manifestId);
      assert.equal(mInfo.distinct_users, 6, 'RS(4,2) must spread shards across 6 distinct users');
      assert.equal(mInfo.anti_affinity_ok, true);
      assert.equal(mInfo.health_status, 'healthy');
    });

    await step('3. Strict Multi-Tenant Guard blocks Startup Beta from Startup Alpha manifests/nodes', async () => {
      const r1 = await fetch(`${BASE}/api/mesh/manifests/${manifestId}/reconstruct`, {
        headers: { Authorization: `Bearer ${founderB.token}` },
      });
      assert.equal(r1.status, 403);

      const r2 = await founderB.ops.post(`/api/mesh/manifests/${manifestId}/hydrate`, {});
      assert.equal(r2.status, 403);

      const r3 = await founderB.http.post(`/api/mesh/nodes/${alphaNodes[0].id}/decommission`, {});
      assert.equal(r3.status, 403);
    });

    await step('4. Evict 50GB R2 + take 2 Desktop nodes offline -> RS(4,2) parity reconstructs 100% SHA-256', async () => {
      const ev = await founderA.ops.post('/api/mesh/r2-evict', { respect_quota: false });
      assert.equal(ev.status, 200);
      assert.equal(ev.data.evicted_manifests, 1);

      // Take shard 0 and shard 4 (P0 parity) offline simultaneously — only 4 of 6 shards remain online!
      await founderA.http.patch(`/api/mesh/nodes/${alphaNodes[0].id}`, { status: 'offline' });
      await founderA.http.patch(`/api/mesh/nodes/${alphaNodes[4].id}`, { status: 'offline' });

      const dl = await fetch(`${BASE}/api/mesh/manifests/${manifestId}/reconstruct`, {
        headers: { Authorization: `Bearer ${founderA.token}`, 'x-platform-ops-key': PLATFORM_OPS_KEY },
      });
      assert.equal(dl.status, 200);
      assert.equal(dl.headers.get('x-mesh-verified'), originalSha);
      const gotBuf = Buffer.from(await dl.arrayBuffer());
      assert.equal(Buffer.compare(gotBuf, originalBuf), 0, 'RS(4,2) must reconstruct byte-for-byte with 2 nodes down');

      // Bring node 4 back online, leave node 0 offline for decommission test
      await founderA.http.patch(`/api/mesh/nodes/${alphaNodes[4].id}`, { status: 'online' });
    });

    await step('5. Node Decommission (App Uninstall) & Self-Healing regenerates missing shard onto 7th peer', async () => {
      const reg7 = await founderA.http.post('/api/mesh/nodes/register', {
        device_name: 'Alpha Desktop Staff #7',
        platform: 'desktop',
        allocated_gb: 20,
        user_id: 'u-alpha-staff-7',
      });
      assert.equal(reg7.status, 201);
      createdNodeDirs.push(reg7.data.id);

      const dec = await founderA.ops.post(`/api/mesh/nodes/${alphaNodes[0].id}/decommission`, {});
      assert.equal(dec.status, 200);
      assert.equal(dec.data.ok, true);
      assert.ok(dec.data.shards_regenerated >= 1, 'Decommission must self-heal missing shards onto healthy peer');

      const topo = await founderA.ops.get('/api/mesh/topology');
      const mInfo = topo.data.manifests.find((m) => m.id === manifestId);
      assert.equal(mInfo.live_shards, 6);
      assert.equal(mInfo.health_status, 'healthy');
    });

    await step('6. Proof-of-Storage catches intentional disk bit-rot & heals + Cold Hydrate + Presign + Heartbeat', async () => {
      // Corrupt 1 live shard file on disk intentionally
      const topoBefore = await founderA.ops.get('/api/mesh/topology');
      const mBefore = topoBefore.data.manifests.find((m) => m.id === manifestId);
      const targetShard = mBefore.shards.find((s) => s.node_ids?.length > 0);
      const shardFile = path.join(MESH_NODES_DIR, targetShard.node_ids[0], `${targetShard.hash}.shard`);
      fs.writeFileSync(shardFile, Buffer.from('corrupted-bit-rot-bytes'));

      const audit = await founderA.ops.post('/api/mesh/audit-proof', {});
      assert.equal(audit.status, 200);
      assert.equal(audit.data.corrupted_shards, 1);
      assert.ok(audit.data.shards_regenerated >= 1, 'Proof-of-storage must auto-heal corrupted shard');

      // Hydrate back into 50GB Hot R2 Tier
      const hyd = await founderA.ops.post(`/api/mesh/manifests/${manifestId}/hydrate`, {});
      assert.equal(hyd.status, 200);
      assert.equal(hyd.data.r2_buffer_status, 'buffered');
      assert.ok(hyd.data.hydrated_bytes > 0);

      // Presign URL & Heartbeat
      const pre = await founderA.ops.post('/api/mesh/presign', { shard_hash: targetShard.hash, method: 'GET' });
      assert.equal(pre.status, 200);
      assert.ok(pre.data.object_key.includes(`orgs/${orgAlphaId}/`));

      const hb = await founderA.http.post(`/api/mesh/nodes/${alphaNodes[1].id}/heartbeat`, {
        free_disk_bytes: 25 * 1024 * 1024 * 1024,
        battery_charging: true,
        wifi_connected: true,
      });
      assert.equal(hb.status, 200);
      assert.equal(hb.data.free_disk_bytes, 25 * 1024 * 1024 * 1024);
    });

    await step('7. SaaS Tenant Isolation: Startup Admin receives 403 on Platform Infra APIs & zero infra leaks in topology', async () => {
      const blockedEndpoints = [
        ['/api/mesh/r2-config', { bucket: 'hijack-bucket' }],
        ['/api/mesh/r2-evict', { respect_quota: false }],
        ['/api/mesh/heal', {}],
        ['/api/mesh/audit-proof', {}],
        ['/api/mesh/presign', { shard_hash: 'abc123' }],
        [`/api/mesh/manifests/${manifestId}/hydrate`, {}],
        ['/api/admin/cloud/gc', {}],
      ];
      for (const [url, body] of blockedEndpoints) {
        const res = await founderA.http.post(url, body);
        assert.equal(res.status, 403, `Expected 403 Forbidden for Startup Tenant Admin on ${url}`);
      }

      const tenantTopo = await founderA.http.get('/api/mesh/topology');
      assert.equal(tenantTopo.status, 200);
      assert.equal(tenantTopo.data.r2Config, null);
      assert.equal(tenantTopo.data.repairLogs.length, 0);
      assert.equal(tenantTopo.data.nodes.some((n) => n.platform === 'cloudflare_r2'), false);
      assert.equal(tenantTopo.data.nodes.some((n) => 'endpoint_hint' in n || 'audit_status' in n), false);
      assert.equal(tenantTopo.data.summary.estimatedMonthlyR2CostUsd, undefined);
      assert.equal(tenantTopo.data.summary.adaptiveScheme, undefined);
      assert.equal(tenantTopo.data.summary.storageQuotaBytes, 5 * 1024 * 1024 * 1024);
      assert.equal(tenantTopo.data.summary.protectionHealthPct, 100);

      const mClean = tenantTopo.data.manifests.find((m) => m.id === manifestId);
      assert.ok(mClean);
      assert.equal(mClean.protection_status, 'protected');
      assert.equal(mClean.shards, undefined);
      assert.equal(mClean.redundancy_mode, undefined);
      assert.equal(mClean.r2_buffer_status, undefined);

      // Tenant normal upload & download also strip internal fields/headers
      const upTenant = await founderA.http.post('/api/mesh/encrypt-upload', {
        file_name: 'tenant-clean-upload.txt',
        mime_type: 'text/plain',
        content_base64: Buffer.from('hello-startup-world').toString('base64'),
      });
      assert.equal(upTenant.status, 201);
      assert.equal(upTenant.data.protection_status, 'protected');
      assert.equal(upTenant.data.shards, undefined);
      assert.equal(upTenant.data.redundancy_mode, undefined);

      const dlTenant = await fetch(`${BASE}/api/mesh/manifests/${upTenant.data.id}/reconstruct`, {
        headers: { Authorization: `Bearer ${founderA.token}` },
      });
      assert.equal(dlTenant.status, 200);
      assert.equal(dlTenant.headers.get('x-mesh-reconstructed-from'), null);
      assert.equal(dlTenant.headers.get('x-mesh-verified'), null);
      assert.equal(await dlTenant.text(), 'hello-startup-world');
    });

    console.log(`\nPASS: test-r6-multitenant-storage-mesh (${passed}/7 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try {
      for (const nid of createdNodeDirs) {
        fs.rmSync(path.join(MESH_NODES_DIR, nid), { recursive: true, force: true });
      }
      fs.rmSync(TMP_DB, { force: true });
      fs.rmSync(`${TMP_DB}-wal`, { force: true });
      fs.rmSync(`${TMP_DB}-shm`, { force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
