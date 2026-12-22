// Excel import runs on worker threads: rows land the same as before, the server keeps answering
// other requests during a large import, and the pool handles timeouts, crashes, a full queue
// and a worker that cannot start.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ExcelJS from 'exceljs';
import { importXlsxBufferWithReport } from './utils/sheetXlsx.mjs';
import { closeXlsxImportPool, importXlsxOffThread } from './utils/xlsxImportPool.mjs';
import { createWorkerPool } from './utils/workerPool.mjs';

const TEST_PORT = 4185;
const OPS_PORT = 4186;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-d22-xlsx-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const ROWS = 4500;
const COLS = 24;

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function buildLargeXlsx() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Dữ liệu');
  for (let r = 1; r <= ROWS; r += 1) {
    const row = [];
    for (let c = 1; c <= COLS; c += 1) row.push(c % 3 === 0 ? r * c : `R${r}C${c}`);
    ws.addRow(row);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function stripIds(tabs) {
  return tabs.map(({ id, ...rest }) => rest);
}

const TEST_WORKER = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ id, payload }) => {
  if (payload.op === 'spin') { const end = Date.now() + payload.ms; while (Date.now() < end) {} }
  if (payload.op === 'crash') process.exit(3);
  if (payload.op === 'fail') return parentPort.postMessage({ id, ok: false, error: { message: 'bad input', status: 413, code: 'X_CODE' } });
  parentPort.postMessage({ id, ok: true, value: { n: payload.n * 2, bytes: payload.data ? payload.data.byteLength : 0 } });
});
parentPort.postMessage({ ready: true });
`;

function testPool(opts = {}) {
  return createWorkerPool({ name: 'test-pool', filename: TEST_WORKER, workerOptions: { eval: true }, size: 1, ...opts });
}

let proc = null;
try {
  const xlsx = await buildLargeXlsx();

  await step('1. Worker import returns exactly what the in-process import returns', async () => {
    const expected = await importXlsxBufferWithReport(Buffer.from(xlsx));
    const actual = await importXlsxOffThread(Buffer.from(xlsx));
    assert.deepEqual(stripIds(actual.tabs), stripIds(expected.tabs));
    assert.equal(Object.keys(actual.tabs[0].cells).length, ROWS * COLS);
  });

  await step('2. Worker import keeps limit errors, status and code unchanged', async () => {
    const prev = process.env.EKOFLOW_SHEET_MAX_CELLS;
    process.env.EKOFLOW_SHEET_MAX_CELLS = '1000';
    try {
      let syncErr = null;
      await importXlsxBufferWithReport(Buffer.from(xlsx)).catch((e) => (syncErr = e));
      let workerErr = null;
      await importXlsxOffThread(Buffer.from(xlsx)).catch((e) => (workerErr = e));
      assert.ok(syncErr && workerErr);
      assert.equal(workerErr.message, syncErr.message);
      assert.equal(workerErr.status, 413);
      assert.equal(workerErr.code, 'XLSX_TOO_MANY_CELLS');
      let badErr = null;
      await importXlsxOffThread(Buffer.from('not-an-xlsx-file')).catch((e) => (badErr = e));
      let badSync = null;
      await importXlsxBufferWithReport(Buffer.from('not-an-xlsx-file')).catch((e) => (badSync = e));
      assert.equal(badErr.message, badSync.message);
      assert.equal(badErr.status, badSync.status);
    } finally {
      if (prev === undefined) delete process.env.EKOFLOW_SHEET_MAX_CELLS;
      else process.env.EKOFLOW_SHEET_MAX_CELLS = prev;
    }
    await closeXlsxImportPool();
  });

  await step('3. Pool: transfer, job errors, timeout, crash restart and full queue', async () => {
    const pool = testPool({ timeoutMs: 300, maxQueue: 1 });
    try {
      const data = new ArrayBuffer(1024);
      const ok = await pool.run({ n: 21, data }, [data]);
      assert.deepEqual(ok, { n: 42, bytes: 1024 });
      assert.equal(data.byteLength, 0, 'buffer should be transferred, not copied');

      const failed = await pool.run({ op: 'fail' }).catch((e) => e);
      assert.equal(failed.message, 'bad input');
      assert.equal(failed.status, 413);
      assert.equal(failed.code, 'X_CODE');

      const timedOut = await pool.run({ op: 'spin', ms: 5000 }).catch((e) => e);
      assert.equal(timedOut.poolFailure, 'timeout');
      assert.equal((await pool.run({ n: 1 })).n, 2, 'pool recovers after a timeout');

      const crashed = await pool.run({ op: 'crash' }).catch((e) => e);
      assert.equal(crashed.poolFailure, 'crash');
      assert.equal((await pool.run({ n: 2 })).n, 4, 'pool restarts a crashed worker');

      const running = pool.run({ op: 'spin', ms: 150 });
      const queued = pool.run({ n: 3 });
      const rejected = await pool.run({ n: 4 }).catch((e) => e);
      assert.equal(rejected.poolFailure, 'busy');
      await running;
      assert.equal((await queued).n, 6);
    } finally {
      await pool.close();
    }
    const closedErr = await pool.run({ n: 1 }).catch((e) => e);
    assert.equal(closedErr.poolFailure, 'closed');
  });

  await step('4. Pool falls back to in-process work once when a worker cannot start', async () => {
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    const pool = createWorkerPool({
      name: 'broken-pool',
      filename: new URL('./utils/does-not-exist-worker.mjs', import.meta.url),
      size: 1,
      inlineFallback: (payload) => ({ inline: payload.n }),
    });
    try {
      assert.deepEqual(await pool.run({ n: 7 }), { inline: 7 });
      assert.deepEqual(await pool.run({ n: 8 }), { inline: 8 });
      assert.equal(pool.stats.inline, true);
      assert.equal(warnings.filter((w) => w.includes('broken-pool')).length, 1);
    } finally {
      console.warn = origWarn;
      await pool.close();
    }
  });

  proc = spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(OPS_PORT),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  proc.stdout.on('data', (d) => (serverLog += d));
  proc.stderr.on('data', (d) => (serverLog += d));
  let healthy = false;
  for (let i = 0; i < 80 && !healthy; i += 1) {
    try {
      healthy = (await fetch(`${BASE}/api/health`)).ok;
    } catch {}
    if (!healthy) await sleep(250);
  }
  assert.ok(healthy, `server did not start:\n${serverLog}`);

  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ducminh@ekotech.io.vn', password: '123456' }),
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();

  await step('5. HTTP: large import lands every row and the server keeps answering meanwhile', async () => {
    const fd = new FormData();
    fd.append('file', new Blob([xlsx], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'large.xlsx');
    fd.append('title', 'Large import');
    const started = Date.now();
    let importDone = false;
    const importPromise = fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    }).finally(() => {
      importDone = true;
    });

    const latencies = [];
    await sleep(50);
    while (!importDone) {
      const t0 = Date.now();
      const r = await fetch(`${BASE}/api/health`);
      await r.arrayBuffer();
      if (!importDone) latencies.push(Date.now() - t0);
      await sleep(20);
    }
    const res = await importPromise;
    const elapsed = Date.now() - started;
    assert.equal(res.status, 201);
    const created = await res.json();
    const cells = created.tabs[0].cells;
    assert.equal(Object.keys(cells).length, ROWS * COLS);
    assert.equal(cells.A1.v, 'R1C1');
    assert.equal(String(cells[`C${ROWS}`].v), String(ROWS * 3));
    assert.equal(cells[`W${ROWS}`].v, `R${ROWS}C23`);

    assert.ok(latencies.length >= 10, `expected several health replies during a ${elapsed} ms import, got ${latencies.length}`);
    const worst = Math.max(...latencies);
    assert.ok(worst < 120, `health check waited ${worst} ms during the import (import took ${elapsed} ms)`);
  });

  console.log(`\nALL D22 XLSX WORKER TESTS PASSED (${passed}/${passed})`);
} finally {
  await closeXlsxImportPool();
  if (proc) {
    try {
      proc.kill('SIGTERM');
    } catch {}
    await sleep(400);
  }
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
