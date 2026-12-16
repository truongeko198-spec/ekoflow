import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  deleteColAt,
  deleteRowAt,
  evaluateCell,
  insertColAt,
  insertRowAt,
  parseCellRef,
  parseCellRefWithLocks,
  shiftFormulaRefs,
} from '../client/src/utils/sheetFormula.ts';

const TEST_PORT = 3961;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-p1-sheet-${Date.now()}.db`);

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

async function run() {
  await step('1. shiftFormulaRefs respects $, skips quoted literals, and guards #REF! bounds', () => {
    assert.equal(shiftFormulaRefs('=B2*$A$1', 1, 2), '=C4*$A$1');
    assert.equal(shiftFormulaRefs('=$B2+C$3', 2, 3), '=$B5+E$3');
    assert.equal(shiftFormulaRefs('=SUM(B2:D5)', 1, 1), '=SUM(C3:E6)');
    assert.equal(shiftFormulaRefs('=IF(B2>10,"B2",B2)', 1, 1), '=IF(C3>10,"B2",C3)');
    assert.equal(shiftFormulaRefs('=A1', -1, 0), '=#REF!');
    assert.equal(shiftFormulaRefs('=A60', 0, 1), '=A61');
    assert.equal(shiftFormulaRefs('=A5000', 0, 1), '=#REF!');
    assert.equal(shiftFormulaRefs('=A40', 0, 1), '=A41');
    assert.equal(shiftFormulaRefs('12345', 3, 3), '12345');

    const lock = parseCellRefWithLocks('$C$12');
    assert.deepEqual(lock, { col: 2, row: 12, colAbs: true, rowAbs: true });
    assert.deepEqual(parseCellRef('$B$5'), { col: 1, row: 5 });
  });

  await step('2. evaluateCell handles $A$1, $A1, A$1 across SUM, IF & arithmetic', () => {
    const cells = {
      A1: { v: '10' },
      B1: { v: '20' },
      B2: { v: '30' },
      C1: { v: '=B2*$A$1' },
      C2: { v: '=SUM($B$1:B2)' },
      C3: { v: '=IF($A1=10,$B$1+5,0)' },
    };
    assert.equal(evaluateCell('C1', cells), 300);
    assert.equal(evaluateCell('C2', cells), 50);
    assert.equal(evaluateCell('C3', cells), 25);
  });

  await step('3. insertRowAt / deleteRowAt / insertColAt / deleteColAt shift formula refs accurately', () => {
    const base = {
      B1: { v: '10' },
      B2: { v: '20' },
      B3: { v: '30' },
      C1: { v: '=SUM(B1:B3)' },
      C2: { v: '=B2*2' },
    };
    const afterInsRow = insertRowAt(base, 2);
    assert.equal(afterInsRow.B3?.v, '20');
    assert.equal(afterInsRow.B4?.v, '30');
    assert.equal(afterInsRow.C1?.v, '=SUM(B1:B4)');
    assert.equal(afterInsRow.C3?.v, '=B3*2');

    const afterDelRow = deleteRowAt(afterInsRow, 3);
    assert.equal(afterDelRow.C1?.v, '=SUM(B1:B3)');
    assert.equal(afterDelRow.C2?.v, undefined);

    const afterInsCol = insertColAt({ A1: { v: '5' }, B1: { v: '=A1*3' } }, 0);
    assert.equal(afterInsCol.B1?.v, '5');
    assert.equal(afterInsCol.C1?.v, '=B1*3');

    const afterDelCol = deleteColAt(afterInsCol, 1);
    assert.equal(afterDelCol.B1?.v, '=#REF!*3');
  });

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

  try {
    await waitForHealth();
    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    assert.ok(loginRes.token);
    const hdr = { Authorization: `Bearer ${loginRes.token}`, 'Content-Type': 'application/json' };

    await step('4. Sheet API persistence round-trip preserves shifted formulas & $ locks', async () => {
      const created = await fetch(`${BASE}/api/sheets`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ title: 'P1 Engine Persistence', folder: 'QA' }),
      }).then((r) => r.json());
      assert.ok(created.id);

      const tabs = [
        {
          id: 'tab-p1',
          name: 'Dữ liệu chuẩn',
          cells: {
            A1: { v: '100', bold: true },
            B10: { v: '1' },
            C10: { v: '=B10*$A$1', fmt: 'number', color: '#0052FF' },
          },
        },
      ];
      const patchRes = await fetch(`${BASE}/api/sheets/${created.id}`, {
        method: 'PATCH',
        headers: hdr,
        body: JSON.stringify({ title: 'P1 Engine Persistence Updated', tabs }),
      });
      assert.equal(patchRes.status, 200);

      const reloaded = await fetch(`${BASE}/api/sheets/${created.id}`, { headers: hdr }).then((r) => r.json());
      assert.equal(reloaded.title, 'P1 Engine Persistence Updated');
      assert.equal(reloaded.tabs[0].cells.B10.v, '1');
      assert.equal(reloaded.tabs[0].cells.C10.v, '=B10*$A$1');
      assert.equal(reloaded.tabs[0].cells.C10.color, '#0052FF');

      const delRes = await fetch(`${BASE}/api/sheets/${created.id}`, { method: 'DELETE', headers: hdr });
      assert.equal(delRes.status, 200);
    });

    console.log(`\nPASS: ${passed}/4 P1 EkoSheet Zero-Bug Engine checks passed!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
