import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { normalizeSql } from './utils/runtimeMetrics.mjs';

const TEST_PORT = 4161;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-d22-metrics-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const MARKER = `zq${Date.now().toString(36)}marker`;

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

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} failed to become healthy`);
}

async function call(method, url, { token, body } = {}) {
  const r = await fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

async function login(email) {
  const r = await call('POST', '/api/auth/login', { body: { email, password: '123456' } });
  assert.equal(r.status, 200, `login ${email}`);
  return r.data.token;
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_OPS_PORT: '0',
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
    EKOFLOW_SLOW_QUERY_MS: '0',
    EKOFLOW_LOOP_WINDOW_MS: '5000',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
serverProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForHealth(BASE);
  console.log('\nD22 runtime metrics on /api/health/ready');

  await step('normalizeSql strips inlined literals', async () => {
    const out = normalizeSql(`SELECT * FROM users WHERE email = 'a@b.vn' AND xp > 42 AND blob = x'ABCD' -- note\n  LIMIT 5`);
    assert.equal(out, 'SELECT * FROM users WHERE email = ? AND xp > ? AND blob = ? LIMIT ?');
    assert.ok(normalizeSql('SELECT ' + 'a,'.repeat(400) + 'b').length <= 301);
    assert.equal(normalizeSql('SELECT t1.id FROM "tasks" t1'), 'SELECT t1.id FROM "tasks" t1');
  });

  await step('anonymous and non-admin users get only { ok, status }', async () => {
    const anon = await call('GET', '/api/health/ready');
    assert.equal(anon.status, 200);
    assert.deepEqual(anon.data, { ok: true, status: 'ready' });

    const member = await login('thaovy@ekotech.io.vn');
    const r = await call('GET', '/api/health/ready', { token: member });
    assert.deepEqual(r.data, { ok: true, status: 'ready' });
  });

  await step('platform admin sees runtime metrics with sane types', async () => {
    await call('POST', '/api/auth/login', { body: { email: `${MARKER}@example.com`, password: `${MARKER}-pw` } });
    const admin = await login('minhanh@ekotech.io.vn');
    await call('GET', `/api/search?q=${MARKER}`, { token: admin });

    const r = await call('GET', '/api/health/ready', { token: admin });
    assert.equal(r.status, 200);
    const rt = r.data.runtime;
    assert.ok(rt && typeof rt === 'object');
    assert.ok(!Number.isNaN(Date.parse(rt.sampled_at)));

    assert.equal(rt.event_loop.enabled, true);
    for (const k of ['p50_ms', 'p99_ms', 'max_ms', 'mean_ms', 'samples', 'window_sec']) {
      assert.equal(typeof rt.event_loop.current[k], 'number', `event_loop.current.${k}`);
      assert.ok(rt.event_loop.current[k] >= 0);
    }
    assert.ok(rt.event_loop.current.p99_ms >= rt.event_loop.current.p50_ms);

    assert.equal(rt.slow_queries.threshold_ms, 0);
    assert.ok(Number.isInteger(rt.slow_queries.total) && rt.slow_queries.total > 0);
    assert.ok(Array.isArray(rt.slow_queries.top) && rt.slow_queries.top.length > 0 && rt.slow_queries.top.length <= 10);
    for (const q of rt.slow_queries.top) {
      assert.equal(typeof q.sql, 'string');
      assert.ok(q.sql.length <= 301);
      assert.ok(Number.isInteger(q.count) && q.count >= 1);
      assert.equal(typeof q.max_ms, 'number');
      assert.equal(typeof q.avg_ms, 'number');
    }

    assert.ok(Number.isInteger(rt.websocket.connections) && rt.websocket.connections >= 0);

    assert.ok(rt.disk, 'disk status');
    assert.equal(typeof rt.disk.free_pct, 'number');
    assert.equal(typeof rt.disk.used_pct, 'number');
    assert.ok(rt.disk.used_pct >= 0 && rt.disk.used_pct <= 100);

    const opt = r.data.checks.sqlite_optimize;
    assert.equal(opt.ready, true);
    assert.ok(opt.runs >= 1);
    assert.equal(opt.interval_hours, 6);
  });

  await step('slow-query entries never carry bound parameter values', async () => {
    const admin = await login('minhanh@ekotech.io.vn');
    const r = await call('GET', '/api/health/ready', { token: admin });
    const dump = JSON.stringify(r.data.runtime.slow_queries);
    assert.ok(!dump.includes(MARKER), 'marker leaked into slow query report');
    assert.ok(!dump.includes('minhanh@ekotech.io.vn'));
    assert.ok(!dump.includes(admin));
  });

  console.log(`\n${passed} checks passed`);
} finally {
  serverProc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
