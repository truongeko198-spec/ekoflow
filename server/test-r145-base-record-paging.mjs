import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 4591;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-base-paging-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow.db');

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function step(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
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

  try {
    await waitForHealth();
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    const hdr = { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' };
    const get = (url) => fetch(`${BASE}${url}`, { headers: hdr }).then(async (r) => ({ status: r.status, data: await r.json() }));

    const table = await fetch(`${BASE}/api/base/tables`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        name: 'Paging QA',
        fields: [
          { id: 'f_title', name: 'Title', type: 'text' },
          { id: 'f_status', name: 'Status', type: 'single_select', options: ['Open', 'Done'] },
          { id: 'f_val', name: 'Value', type: 'number' },
          { id: 'f_no', name: 'No', type: 'auto_number' },
        ],
      }),
    }).then((r) => r.json());
    assert.ok(table.id);

    const rows = ['Title,Status,Value'];
    for (let i = 1; i <= 1200; i++) rows.push(`Row ${String(i).padStart(4, '0')},${i % 3 === 0 ? 'Done' : 'Open'},${i}`);
    const imp = await fetch(`${BASE}/api/base/tables/${table.id}/import-csv`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ csvText: rows.join('\n') }),
    }).then((r) => r.json());
    assert.equal(imp.imported, 1200);

    await step('without limit the whole table is returned', async () => {
      const all = await get(`/api/base/tables/${table.id}/records`);
      assert.equal(all.status, 200);
      assert.equal(all.data.records.length, 1200);
      assert.equal(all.data.total, undefined);
    });

    await step('plain pages follow table order and report totals', async () => {
      const p1 = await get(`/api/base/tables/${table.id}/records?limit=500`);
      assert.equal(p1.data.records.length, 500);
      assert.equal(p1.data.total, 1200);
      assert.equal(p1.data.has_more, true);
      assert.equal(p1.data.records[0].values.f_title, 'Row 0001');
      assert.equal(p1.data.records[0].values.f_no, 1);
      const p3 = await get(`/api/base/tables/${table.id}/records?limit=500&offset=1000`);
      assert.equal(p3.data.records.length, 200);
      assert.equal(p3.data.has_more, false);
      assert.equal(p3.data.records[199].values.f_title, 'Row 1200');
      assert.equal(p3.data.records[199].values.f_no, 1200);
      const capped = await get(`/api/base/tables/${table.id}/records?limit=99999`);
      assert.equal(capped.data.limit, 1000);
    });

    await step('filters, search and sort run before paging', async () => {
      const filters = encodeURIComponent(JSON.stringify([{ field_id: 'f_status', op: 'equals', value: 'done' }]));
      const done = await get(`/api/base/tables/${table.id}/records?limit=100&filters=${filters}&sort_field=f_val&sort_dir=desc`);
      assert.equal(done.data.total, 400);
      assert.equal(done.data.records.length, 100);
      assert.equal(done.data.records[0].values.f_val, 1200);
      assert.ok(done.data.records.every((r) => r.values.f_status === 'Done'));

      const search = await get(`/api/base/tables/${table.id}/records?limit=50&q=row%20011`);
      assert.equal(search.data.total, 10);

      const byComputed = await get(`/api/base/tables/${table.id}/records?limit=3&sort_field=f_no&sort_dir=desc`);
      assert.deepEqual(byComputed.data.records.map((r) => r.values.f_no), [1200, 1199, 1198]);

      const either = encodeURIComponent(
        JSON.stringify([
          { field_id: 'f_title', op: 'equals', value: 'row 0001' },
          { field_id: 'f_title', op: 'equals', value: 'row 0002' },
        ]),
      );
      const orRes = await get(`/api/base/tables/${table.id}/records?limit=10&filters=${either}&filter_mode=or`);
      assert.equal(orRes.data.total, 2);
    });

    await step('bad filters are rejected and unknown fields ignored', async () => {
      const bad = await get(`/api/base/tables/${table.id}/records?limit=10&filters=%7Bnot-json`);
      assert.equal(bad.status, 400);
      const unknown = encodeURIComponent(JSON.stringify([{ field_id: 'f_missing', op: 'equals', value: 'x' }]));
      const ignored = await get(`/api/base/tables/${table.id}/records?limit=10&filters=${unknown}&sort_field=f_missing`);
      assert.equal(ignored.status, 200);
      assert.equal(ignored.data.total, 1200);
    });

    await step('trashed rows leave the count', async () => {
      const first = await get(`/api/base/tables/${table.id}/records?limit=1`);
      const del = await fetch(`${BASE}/api/base/records/${first.data.records[0].id}`, { method: 'DELETE', headers: hdr });
      assert.ok(del.ok);
      const after = await get(`/api/base/tables/${table.id}/records?limit=1`);
      assert.equal(after.data.total, 1199);
    });

    console.log('\nALL R145 BASE RECORD PAGING CHECKS PASSED!');
  } finally {
    proc.kill();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
