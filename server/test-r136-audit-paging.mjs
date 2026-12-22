import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// R136: audit log keyset paging.

const TEST_PORT = 4171;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r136-audit-paging-'));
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

    const db = new DatabaseSync(TMP_DB);
    const insert = db.prepare(
      `INSERT INTO audit_logs (id, org_id, actor_id, action, target_type, target_id, detail_json, created_at)
       VALUES (?, ?, 'u-minhanh', ?, 'r136', NULL, ?, ?)`,
    );
    const base = Date.parse('2030-01-01T00:00:00.000Z');
    for (let i = 0; i < 260; i += 1) {
      const ts = new Date(base + Math.floor(i / 4) * 1000).toISOString();
      insert.run(`aud-r136-${String(i).padStart(3, '0')}`, 'org-ekotech', i % 10 === 0 ? 'r136.special' : 'r136.event', JSON.stringify({ n: i }), ts);
      insert.run(`aud-r136-x${String(i).padStart(3, '0')}`, 'org-r136-other', 'r136.event', JSON.stringify({ n: i }), ts);
    }
    const expectedCount = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE org_id = 'org-ekotech'").get().c;
    db.close();

    async function collect(client, query, limit) {
      const seen = [];
      let cursor = null;
      let pages = 0;
      do {
        const page = await client.get(`/api/admin/audit-logs/page?limit=${limit}${query}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        assert.equal(page.status, 200, JSON.stringify(page.data));
        assert.ok(page.data.items.length <= limit);
        seen.push(...page.data.items);
        cursor = page.data.next_cursor;
        pages += 1;
      } while (cursor && pages < 100);
      return { seen, pages };
    }

    await step('1. First page honours limit and the cap', async () => {
      const first = await admin.get('/api/admin/audit-logs/page?limit=25');
      assert.equal(first.status, 200, JSON.stringify(first.data));
      assert.equal(first.data.items.length, 25);
      assert.ok(first.data.next_cursor);
      assert.equal(first.data.items[0].id, 'aud-r136-259');
      assert.deepEqual(first.data.items[0].detail, { n: 259 });
      const capped = await admin.get('/api/admin/audit-logs/page?limit=5000');
      assert.equal(capped.data.items.length, 200);
    });

    await step('2. Cursor walks every row once in (created_at, id) order', async () => {
      const { seen } = await collect(admin, '', 37);
      const ids = seen.map((r) => r.id);
      assert.equal(new Set(ids).size, ids.length, 'no duplicates');
      assert.equal(ids.length, expectedCount, 'no gaps');
      for (let i = 1; i < seen.length; i += 1) {
        const a = seen[i - 1];
        const b = seen[i];
        assert.ok(a.created_at > b.created_at || (a.created_at === b.created_at && a.id > b.id), `order at ${i}`);
      }
    });

    await step('3. Other tenants never appear on any page', async () => {
      const { seen } = await collect(admin, '', 50);
      assert.ok(seen.every((r) => r.org_id === 'org-ekotech'));
      assert.ok(!seen.some((r) => r.id.startsWith('aud-r136-x')));
      const filtered = await collect(admin, `&q=${encodeURIComponent('r136.special')}`, 7);
      assert.equal(filtered.seen.length, 26);
      assert.ok(filtered.seen.every((r) => r.action === 'r136.special' && r.org_id === 'org-ekotech'));
    });

    await step('4. Members without audit access are refused', async () => {
      const r = await member.get('/api/admin/audit-logs/page');
      assert.equal(r.status, 403);
    });

    await step('5. Legacy list, console and CSV export keep working', async () => {
      const legacy = await admin.get('/api/admin/audit-logs');
      assert.equal(legacy.status, 200);
      assert.ok(Array.isArray(legacy.data));
      assert.equal(legacy.data.length, 100);
      assert.ok(legacy.data.every((r) => r.org_id === 'org-ekotech'));
      const legacyFiltered = await admin.get(`/api/admin/audit-logs?q=${encodeURIComponent('r136.special')}&limit=500`);
      assert.equal(legacyFiltered.data.length, 26);
      const consoleRes = await admin.get('/api/admin/console');
      assert.equal(consoleRes.status, 200);
      assert.equal(consoleRes.data.auditLogs.length, 100);
      assert.ok(consoleRes.data.auditLogsNextCursor);
      const next = await admin.get(`/api/admin/audit-logs/page?limit=100&before=${encodeURIComponent(consoleRes.data.auditLogsNextCursor)}`);
      const firstIds = new Set(consoleRes.data.auditLogs.map((r) => r.id));
      assert.ok(next.data.items.length > 0);
      assert.ok(next.data.items.every((r) => !firstIds.has(r.id)));
      const csv = await fetch(`${BASE}/api/admin/audit-logs/export`, { headers: { Authorization: `Bearer ${admin.token}` } });
      assert.equal(csv.status, 200);
      const lines = (await csv.text()).split('\r\n');
      assert.equal(lines.length, expectedCount + 1);
      assert.ok(!lines.some((l) => l.includes('aud-r136-x')));
    });

    console.log(`R136 audit paging: ${passed}/5 passed`);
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
