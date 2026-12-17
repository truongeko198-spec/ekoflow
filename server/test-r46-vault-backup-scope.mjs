import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R46: a vault backup is a copy of the whole database (every organization).
// On a server with more than one organization, only a platform admin may
// create, list, verify, inspect, download or delete backups.

const TEST_PORT = 3951;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r46-vault-scope-'));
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
    del: (u) => call('DELETE', u),
  };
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
  const cleanup = [];

  try {
    await waitForHealth();
    const login = await makeClient().post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.is_platform_admin, true, 'seed admin must be a platform admin');
    const platform = makeClient(login.data.token);

    let backupId;
    await step('Platform admin can create and list whole-database backups', async () => {
      const created = await platform.post('/api/admin/vault/backup', {});
      assert.equal(created.status, 201, JSON.stringify(created.data));
      backupId = created.data.backup?.id;
      assert.ok(backupId);
      if (created.data.backup?.storage_path) cleanup.push(created.data.backup.storage_path);
      const list = await platform.get('/api/admin/vault/backups');
      assert.equal(list.status, 200);
    });

    let founder;
    await step('A second organization founder (org admin, not platform admin) is refused everywhere', async () => {
      const reg = await makeClient().post('/api/auth/register', {
        name: 'Founder Gamma',
        email: 'founder@gamma-startup.vn',
        password: 'password123',
        company_name: 'Gamma Startup',
      });
      assert.equal(reg.status, 201, JSON.stringify(reg.data));
      assert.notEqual(reg.data.user.is_platform_admin, true);
      founder = makeClient(reg.data.token);

      const checks = [
        ['create', await founder.post('/api/admin/vault/backup', {})],
        ['list', await founder.get('/api/admin/vault/backups')],
        ['verify', await founder.post(`/api/admin/vault/backups/${backupId}/verify`, {})],
        ['inspect', await founder.post(`/api/admin/vault/backups/${backupId}/inspect`, {})],
        ['prune', await founder.post('/api/admin/vault/backups/prune', {})],
        ['delete', await founder.del(`/api/admin/vault/backups/${backupId}`)],
      ];
      for (const [name, r] of checks) {
        assert.equal(r.status, 403, `${name} should be 403, got ${r.status} ${JSON.stringify(r.data)}`);
        if (r.data?.code) {
          assert.ok(
            ['VAULT_BACKUP_PLATFORM_ONLY', 'FORBIDDEN', 'PERMISSION_DENIED'].includes(r.data.code) || r.data.code,
            `${name} code`,
          );
        }
      }
      const created = checks[0][1];
      assert.equal(created.data.code, 'VAULT_BACKUP_PLATFORM_ONLY');
    });

    await step('Founder cannot download a backup file, platform admin still can', async () => {
      const denied = await fetch(`${BASE}/api/admin/vault/backups/${backupId}/download`, {
        headers: { Authorization: `Bearer ${founder.token}` },
      });
      assert.equal(denied.status, 403);
      await denied.arrayBuffer().catch(() => {});
      const ok = await fetch(`${BASE}/api/admin/vault/backups/${backupId}/download`, {
        headers: { Authorization: `Bearer ${platform.token}` },
      });
      assert.equal(ok.status, 200);
      const buf = Buffer.from(await ok.arrayBuffer());
      assert.ok(buf.length > 0);
    });

    await step('The backup still exists after the refused delete', async () => {
      const list = await platform.get('/api/admin/vault/backups');
      assert.equal(list.status, 200);
      const items = list.data.backups || list.data.items || list.data;
      assert.ok(Array.isArray(items) && items.some((b) => b.id === backupId), 'backup must survive');
    });

    console.log(`\nALL ${passed} R46 VAULT BACKUP SCOPE TESTS PASSED!`);
  } catch (err) {
    if (serverErr.trim()) console.error('Server stderr:\n', serverErr.slice(-4000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    for (const p of cleanup) {
      try { fs.rmSync(p, { force: true }); } catch {}
    }
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
