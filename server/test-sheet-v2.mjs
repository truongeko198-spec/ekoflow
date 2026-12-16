import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3860;
const BASE = `http://localhost:${TEST_PORT}`;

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

async function loginAs(email) {
  return fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  }).then((r) => r.json());
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-sheet-v2-'));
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
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const hdr = { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' };

    // 1. Create sheet
    const created = await fetch(`${BASE}/api/sheets`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ title: 'EkoSheet v2 Test', folder: 'QA' }),
    }).then((r) => r.json());
    assert.ok(created.id);
    assert.equal(created.title, 'EkoSheet v2 Test');

    // 2. Patch sheet with multi-tab cells, colWidths, frozenRows, frozenCols, underline, vnd, bg, color
    const patchedTabs = [
      {
        id: 'tab-qa-1',
        name: 'Doanh thu Q4',
        colWidths: { A: 200, B: 140 },
        frozenRows: 1,
        frozenCols: 1,
        cells: {
          A1: { v: 'Kênh', bold: true, underline: true, bg: '#EEF4FF', color: '#3370FF' },
          B1: { v: 'Doanh số', bold: true, align: 'right' },
          A2: { v: 'TikTok' },
          B2: { v: '125000000', fmt: 'vnd', align: 'right' },
          B3: { v: '=SUM(B2:B2)', fmt: 'vnd', bold: true, align: 'right' },
        },
      },
      {
        id: 'tab-qa-2',
        name: 'KPI Team',
        cells: {
          A1: { v: 'Tỷ lệ' },
          B1: { v: '=ROUND(10/3, 2)', fmt: 'number' },
        },
      },
    ];

    const updated = await fetch(`${BASE}/api/sheets/${created.id}`, {
      method: 'PATCH',
      headers: hdr,
      body: JSON.stringify({ title: 'EkoSheet v2 Updated', tabs: patchedTabs }),
    }).then((r) => r.json());
    assert.equal(updated.title, 'EkoSheet v2 Updated');
    assert.equal(updated.tabs.length, 2);

    // 3. Re-fetch & verify deep persistence
    const fetched = await fetch(`${BASE}/api/sheets/${created.id}`, { headers: hdr }).then((r) => r.json());
    assert.equal(fetched.tabs[0].frozenRows, 1);
    assert.equal(fetched.tabs[0].frozenCols, 1);
    assert.equal(fetched.tabs[0].colWidths.A, 200);
    assert.equal(fetched.tabs[0].cells.A1.underline, true);
    assert.equal(fetched.tabs[0].cells.B2.fmt, 'vnd');
    assert.equal(fetched.tabs[0].cells.A1.bg, '#EEF4FF');
    assert.equal(fetched.tabs[1].cells.B1.v, '=ROUND(10/3, 2)');

    // 4. Delete cleanup
    const delRes = await fetch(`${BASE}/api/sheets/${created.id}`, { method: 'DELETE', headers: hdr }).then((r) => r.json());
    assert.equal(delRes.ok, true);

    const notFound = await fetch(`${BASE}/api/sheets/${created.id}`, { headers: hdr });
    assert.equal(notFound.status, 404);

    console.log('ALL STEP 6 EKOSHEET V2 TESTS PASSED!');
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
