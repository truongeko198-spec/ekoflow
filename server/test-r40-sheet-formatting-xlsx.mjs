import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ExcelJS from 'exceljs';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import {
  checkProtectedRangeEdits,
  exportSpreadsheetToXlsxBuffer,
  importXlsxBufferToTabs,
  validateXlsxZipSafety,
} from './utils/sheetXlsx.mjs';

const TEST_PORT = 3940;
const OPS_PORT = 3941;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r40-sheet-'));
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
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('R40 test server failed to become healthy');
}

function spawnServer() {
  return spawn('node', ['server/index.mjs'], {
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
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
}

function makeClient(token = null) {
  return async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, ok: r.ok, json, text };
  };
}

async function login(email, password) {
  const api = makeClient();
  const r = await api('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${r.text}`);
  return { token: r.json.token, user: r.json.user };
}

function buildFakeZipBuffer(entries) {
  // Build minimal valid ZIP local+central-directory+EOCD buffer with controlled names & uncompressed sizes
  const parts = [];
  const cdParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(8, 8); // deflate
    localHdr.writeUInt32LE(e.compressedSize || 10, 18);
    localHdr.writeUInt32LE(e.uncompressedSize >>> 0, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    const body = Buffer.alloc(e.compressedSize || 10);
    parts.push(localHdr, nameBuf, body);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt32LE(e.compressedSize || 10, 20);
    cdHdr.writeUInt32LE(e.uncompressedSize >>> 0, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt32LE(offset, 42);
    cdParts.push(cdHdr, nameBuf);

    offset += localHdr.length + nameBuf.length + body.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const msgs = [];
    const waiters = [];
    ws.on('message', (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      msgs.push(msg);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w.pred(msg)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(msg);
        }
      }
    });
    ws.on('open', () => {
      resolve({
        ws,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 4000) => {
          const hit = msgs.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === res);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error('WS timeout waiting for message'));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, reject: rej, timer });
          });
        },
        close: () => {
          try { ws.close(); } catch {}
        },
      });
    });
    ws.on('error', reject);
  });
}

console.log('=== R40 Sheet Formatting & Excel Import/Export Tests ===');

await step('1. Unit: checkProtectedRangeEdits blocks non-owner edits/lock-removal and permits owner', async () => {
  const prev = [{
    id: 't1',
    name: 'Sheet 1',
    cells: { A1: { v: 'Locked' }, B1: { v: 'Free' } },
    protectedRanges: [{ id: 'pr-1', range: 'A1:A5', ownerId: 'u-owner', ownerName: 'Owner' }],
  }];
  const blockedCell = [{
    id: 't1',
    name: 'Sheet 1',
    cells: { A1: { v: 'Hacked' }, B1: { v: 'Free' } },
    protectedRanges: prev[0].protectedRanges,
  }];
  const r1 = checkProtectedRangeEdits({ existingTabs: prev, nextTabs: blockedCell, userId: 'u-other', isOwnerOrAdmin: false });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'cell_locked');

  const blockedLockDelete = [{
    id: 't1',
    name: 'Sheet 1',
    cells: prev[0].cells,
    protectedRanges: [],
  }];
  const r2 = checkProtectedRangeEdits({ existingTabs: prev, nextTabs: blockedLockDelete, userId: 'u-other', isOwnerOrAdmin: false });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'cannot_remove_lock');

  const unlockedCell = [{
    id: 't1',
    name: 'Sheet 1',
    cells: { A1: { v: 'Locked' }, B1: { v: 'Edited' } },
    protectedRanges: prev[0].protectedRanges,
  }];
  assert.equal(checkProtectedRangeEdits({ existingTabs: prev, nextTabs: unlockedCell, userId: 'u-other', isOwnerOrAdmin: false }).ok, true);
  assert.equal(checkProtectedRangeEdits({ existingTabs: prev, nextTabs: blockedCell, userId: 'u-other', isOwnerOrAdmin: true }).ok, true);
});

await step('2. Unit: exportSpreadsheetToXlsxBuffer & importXlsxBufferToTabs roundtrip preserves merges, borders, dates, decimals & validations', async () => {
  const sampleSheet = {
    title: 'Budget Q4',
    tabs: [
      {
        id: 't1',
        name: 'Kế hoạch',
        cells: {
          A1: { v: 'BÁO CÁO QUÝ 4', bold: true, align: 'center', border: { bottom: '2px solid #0B1F5C' } },
          A2: { v: '2026-12-17', fmt: 'date', dateFormat: 'dd/MM/yyyy' },
          B2: { v: '1234.567', fmt: 'number', decimals: 2, border: { top: '1px solid #1F2329', right: '1px solid #1F2329', bottom: '1px solid #1F2329', left: '1px solid #1F2329' } },
          C2: { v: '=B2*2', fmt: 'number', decimals: 1 },
          D2: { v: 'Đang chạy' },
        },
        merges: [{ start: 'A1', end: 'D1' }],
        validations: [{ range: 'D2:D5', type: 'list', options: ['Mới', 'Đang chạy', 'Hoàn thành'] }],
      },
    ],
  };
  const buf = await exportSpreadsheetToXlsxBuffer(sampleSheet);
  assert.ok(Buffer.isBuffer(buf) && buf.length > 500);

  const importedTabs = await importXlsxBufferToTabs(buf);
  assert.equal(importedTabs.length, 1);
  const tab = importedTabs[0];
  assert.equal(tab.name, 'Kế hoạch');
  assert.deepEqual(tab.merges, [{ start: 'A1', end: 'D1' }]);
  assert.equal(tab.cells.A2.fmt, 'date');
  assert.equal(tab.cells.A2.dateFormat, 'dd/MM/yyyy');
  assert.equal(tab.cells.B2.fmt, 'number');
  assert.equal(tab.cells.B2.decimals, 2);
  assert.ok(tab.cells.B2.border?.top);
  assert.equal(tab.cells.C2.v, '=B2*2');
  assert.equal(tab.cells.C2.decimals, 1);
  assert.equal(tab.validations?.length, 1);
  assert.equal(tab.validations[0].range, 'D2:D5');
  assert.deepEqual(tab.validations[0].options, ['Mới', 'Đang chạy', 'Hoàn thành']);
});

let proc;
try {
  proc = spawnServer();
  await waitForHealth();

  const owner = await login('minhanh@ekotech.io.vn', '123456');
  const member = await login('ducminh@ekotech.io.vn', '123456');
  const ownerApi = makeClient(owner.token);
  const memberApi = makeClient(member.token);

  let createdSheetId = null;

  await step('3. HTTP: Create & reload spreadsheet with merges, dates, decimals, borders, dropdowns, and protectedRanges', async () => {
    const res = await ownerApi('POST', '/api/sheets', {
      title: 'R40 Formatting Test',
      org_access: 'edit',
      tabs: [
        {
          id: 'tab-main',
          name: 'Dữ liệu',
          cells: {
            A1: { v: 'Tiêu đề gộp', bold: true, align: 'center', border: { bottom: '2px solid #0B1F5C' } },
            A2: { v: '2026-12-17', fmt: 'date', dateFormat: 'yyyy-MM-dd' },
            B2: { v: '42.345', fmt: 'number', decimals: 2, border: { top: '1px solid #1F2329', right: '1px solid #1F2329', bottom: '1px solid #1F2329', left: '1px solid #1F2329' } },
            C2: { v: '=B2*10', fmt: 'number', decimals: 3 },
            D2: { v: 'Approved' },
            E2: { v: 'Editable' },
          },
          merges: [{ start: 'A1', end: 'C1' }],
          validations: [{ range: 'D2:D4', type: 'list', options: ['Pending', 'Approved', 'Rejected'] }],
          protectedRanges: [
            { id: 'lock-1', range: 'A1:B5', ownerId: owner.user.id, ownerName: owner.user.name, label: 'Locked Header & Cost' },
          ],
        },
      ],
    });
    assert.equal(res.status, 201, res.text);
    createdSheetId = res.json.id;

    const getRes = await memberApi('GET', `/api/sheets/${createdSheetId}`);
    assert.equal(getRes.status, 200);
    const tab = getRes.json.tabs[0];
    assert.deepEqual(tab.merges, [{ start: 'A1', end: 'C1' }]);
    assert.equal(tab.cells.A2.dateFormat, 'yyyy-MM-dd');
    assert.equal(tab.cells.B2.decimals, 2);
    assert.equal(tab.validations[0].options[1], 'Approved');
    assert.equal(tab.protectedRanges[0].range, 'A1:B5');
  });

  await step('4. HTTP: Protected range blocks non-owner cell edit and lock removal (403 SHEET_RANGE_LOCKED) while allowing unlocked cells & owner edits', async () => {
    const getRes = await memberApi('GET', `/api/sheets/${createdSheetId}`);
    const baseTab = getRes.json.tabs[0];

    // Non-owner edits locked cell B2 -> 403
    const lockedEdit = structuredClone(baseTab);
    lockedEdit.cells.B2 = { ...lockedEdit.cells.B2, v: '9999' };
    const rLocked = await memberApi('PATCH', `/api/sheets/${createdSheetId}`, { tabs: [lockedEdit] });
    assert.equal(rLocked.status, 403, rLocked.text);
    assert.equal(rLocked.json.code, 'SHEET_RANGE_LOCKED');

    // Non-owner tries to strip owner's protectedRanges -> 403
    const stripLock = structuredClone(baseTab);
    stripLock.protectedRanges = [];
    const rStrip = await memberApi('PATCH', `/api/sheets/${createdSheetId}`, { tabs: [stripLock] });
    assert.equal(rStrip.status, 403, rStrip.text);
    assert.equal(rStrip.json.code, 'SHEET_RANGE_LOCKED');

    // Non-owner edits unlocked cell E2 -> 200
    const freeEdit = structuredClone(baseTab);
    freeEdit.cells.E2 = { v: 'Member Updated' };
    const rFree = await memberApi('PATCH', `/api/sheets/${createdSheetId}`, { tabs: [freeEdit] });
    assert.equal(rFree.status, 200, rFree.text);

    // Owner edits locked cell B2 -> 200
    const ownerEdit = structuredClone(rFree.json.tabs[0]);
    ownerEdit.cells.B2 = { ...ownerEdit.cells.B2, v: '50.125' };
    const rOwner = await ownerApi('PATCH', `/api/sheets/${createdSheetId}`, { tabs: [ownerEdit] });
    assert.equal(rOwner.status, 200, rOwner.text);
    assert.equal(rOwner.json.tabs[0].cells.B2.v, '50.125');
  });

  let exportedBuf = null;

  await step('5. HTTP: GET /api/sheets/:id/export-xlsx produces valid Excel workbook with merges, borders, formulas, numFmt & validations', async () => {
    const r = await fetch(`${BASE}/api/sheets/${createdSheetId}/export-xlsx`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(r.status, 200);
    assert.ok(r.headers.get('content-type')?.includes('spreadsheetml.sheet'));
    exportedBuf = Buffer.from(await r.arrayBuffer());
    assert.ok(exportedBuf.length > 500);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exportedBuf);
    const ws = wb.getWorksheet('Dữ liệu');
    assert.ok(ws, 'Worksheet "Dữ liệu" should exist');
    assert.ok(ws.model.merges.includes('A1:C1'), 'Merge A1:C1 exported');
    assert.equal(ws.getCell('C2').value?.formula, 'B2*10');
    assert.equal(ws.getCell('B2').numFmt, '#,##0.00');
    assert.equal(ws.getCell('A2').numFmt, 'yyyy-mm-dd');
    assert.ok(ws.getCell('B2').border?.top?.style);
    assert.equal(ws.getCell('D3').dataValidation?.type, 'list');
  });

  await step('6. HTTP: POST /api/sheets/import-xlsx creates new sheet and appends to existing sheet, rejects invalid file', async () => {
    const fd = new FormData();
    fd.append('file', new Blob([exportedBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'imported-budget.xlsx');
    fd.append('title', 'Imported R40');
    const rNew = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
      body: fd,
    });
    assert.equal(rNew.status, 201);
    const created = await rNew.json();
    assert.equal(created.title, 'Imported R40');
    assert.deepEqual(created.tabs[0].merges, [{ start: 'A1', end: 'C1' }]);
    assert.equal(created.tabs[0].cells.C2.v, '=B2*10');
    assert.equal(created.tabs[0].validations[0].range, 'D2:D4');

    // Append onto created.id
    const fdAppend = new FormData();
    fdAppend.append('file', new Blob([exportedBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'more.xlsx');
    fdAppend.append('sheet_id', created.id);
    const rAppend = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
      body: fdAppend,
    });
    assert.equal(rAppend.status, 200);
    const updated = await rAppend.json();
    assert.equal(updated.tabs.length, 2);

    // Invalid binary -> 400
    const fdBad = new FormData();
    fdBad.append('file', new Blob([Buffer.from('not-an-xlsx-file')], { type: 'application/octet-stream' }), 'broken.xlsx');
    const rBad = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
      body: fdBad,
    });
    assert.equal(rBad.status, 400);
  });

  await step('7. HTTP: Cross-org isolation blocks other workspace from exporting or importing onto sheet', async () => {
    const extReg = await makeClient()('POST', '/api/auth/register', {
      email: 'r40outsider@other.vn',
      password: 'Password123!',
      name: 'R40 Outsider',
      orgName: 'Other Workspace',
    });
    assert.equal(extReg.status, 201, extReg.text);
    const extToken = extReg.json.token;

    const rExp = await fetch(`${BASE}/api/sheets/${createdSheetId}/export-xlsx`, {
      headers: { Authorization: `Bearer ${extToken}` },
    });
    assert.equal(rExp.status, 404);

    const fd = new FormData();
    fd.append('file', new Blob([exportedBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'hijack.xlsx');
    fd.append('sheet_id', createdSheetId);
    const rImp = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${extToken}` },
      body: fd,
    });
    assert.ok([403, 404].includes(rImp.status), `Expected 403/404, got ${rImp.status}`);
  });

  await step('8. HTTP: Import keeps data past 200 rows x 26 cols in full and refuses data outside the grid with 413', async () => {
    const bigWb = new ExcelJS.Workbook();
    const ws = bigWb.addWorksheet('Oversize');
    ws.getCell(1, 28).value = 'Col AB';
    ws.getCell(205, 1).value = 'Row 205';
    ws.getCell(1, 1).value = 'In bounds';
    const bigBuf = Buffer.from(await bigWb.xlsx.writeBuffer());

    const fd = new FormData();
    fd.append('file', new Blob([bigBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'big.xlsx');
    const r = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
      body: fd,
    });
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.truncated, undefined);
    assert.equal(body.tabs[0].cells.A1.v, 'In bounds');
    assert.equal(body.tabs[0].cells.A205.v, 'Row 205');
    assert.equal(body.tabs[0].cells.AB1.v, 'Col AB');

    const tooBig = new ExcelJS.Workbook();
    tooBig.addWorksheet('Tall').getCell(5001, 1).value = 'Row 5001';
    const fd2 = new FormData();
    fd2.append('file', new Blob([Buffer.from(await tooBig.xlsx.writeBuffer())], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'tall.xlsx');
    const r2 = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
      body: fd2,
    });
    assert.equal(r2.status, 413);
    const body2 = await r2.json();
    assert.equal(body2.code, 'XLSX_OUT_OF_GRID');
    assert.match(body2.error, /A5001/);
  });

  await step('9. Security: Reject zip-bomb (>100 MB uncompressed) and Zip-Slip paths before ExcelJS loads', async () => {
    const bombBuf = buildFakeZipBuffer([
      { name: 'xl/worksheets/sheet1.xml', compressedSize: 64, uncompressedSize: 120 * 1024 * 1024 },
    ]);
    assert.throws(() => validateXlsxZipSafety(bombBuf), (err) => err?.status === 413);

    const slipBuf = buildFakeZipBuffer([
      { name: '../../etc/evil.xml', compressedSize: 16, uncompressedSize: 16 },
    ]);
    assert.throws(() => validateXlsxZipSafety(slipBuf), (err) => err?.status === 400);

    const fd = new FormData();
    fd.append('file', new Blob([bombBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'bomb.xlsx');
    const r = await fetch(`${BASE}/api/sheets/import-xlsx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
      body: fd,
    });
    assert.equal(r.status, 413, `Expected 413 for zip bomb, got ${r.status}`);
  });

  await step('10. WS Yjs: Block non-owner from modifying protectedRanges cells or rules via collab:update', async () => {
    const lockSheet = await ownerApi('POST', '/api/sheets', {
      title: 'R40 Yjs Lock Sheet',
      tabs: [
        {
          id: 't1',
          name: 'Sheet 1',
          cells: { A1: { v: 'Original Locked' }, B1: { v: 'Original Open' } },
          protectedRanges: [{ id: 'pr-yjs-1', range: 'A1:A5', ownerId: owner.user.id }],
        },
      ],
    });
    assert.equal(lockSheet.status, 201, lockSheet.text);
    const sid = lockSheet.json.id;
    assert.equal((await ownerApi('PATCH', `/api/sheets/${sid}`, { org_access: 'edit' })).status, 200);

    const wsMember = await connectWs(member.token);
    try {
      wsMember.send('collab:join', { roomType: 'sheet', entityId: sid });
      const syncMsg = await wsMember.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === sid);
      assert.equal(syncMsg.payload.canWrite, true);

      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, new Uint8Array(Buffer.from(syncMsg.payload.updateB64, 'base64')));

      // Attempt 1: edit locked cell A1 -> must receive collab:denied and collab:sync
      const badUpdates = [];
      const h1 = (u) => badUpdates.push(u);
      ydoc.on('update', h1);
      ydoc.transact(() => {
        ydoc.getMap('cells').set('t1:A1', JSON.stringify({ v: 'Tampered via Yjs!' }));
      }, 'local');
      ydoc.off('update', h1);
      for (const u of badUpdates) {
        wsMember.send('collab:update', {
          roomType: 'sheet',
          entityId: sid,
          resetEpoch: syncMsg.payload.resetEpoch,
          updateB64: Buffer.from(u).toString('base64'),
        });
      }
      const denied1 = await wsMember.waitFor((m) => m.type === 'collab:denied' && m.payload?.entityId === sid);
      assert.equal(denied1.payload.reason, 'cell_locked');

      // Reset local YDoc from server state and verify B1 unlocked edit succeeds + A1 remains intact
      const reset1 = await wsMember.waitFor((m) => m.type === 'collab:reset' && m.payload?.entityId === sid);
      const cleanDoc = new Y.Doc();
      Y.applyUpdate(cleanDoc, new Uint8Array(Buffer.from(reset1.payload.updateB64, 'base64')));
      assert.equal(JSON.parse(cleanDoc.getMap('cells').get('t1:A1')).v, 'Original Locked');

      const goodUpdates = [];
      const h2 = (u) => goodUpdates.push(u);
      cleanDoc.on('update', h2);
      cleanDoc.transact(() => {
        cleanDoc.getMap('cells').set('t1:B1', JSON.stringify({ v: 'Allowed Yjs Edit' }));
      }, 'local');
      cleanDoc.off('update', h2);
      for (const u of goodUpdates) {
        wsMember.send('collab:update', {
          roomType: 'sheet',
          entityId: sid,
          resetEpoch: reset1.payload.resetEpoch,
          updateB64: Buffer.from(u).toString('base64'),
        });
      }
      const ack = await wsMember.waitFor((m) => m.type === 'collab:ack' && m.payload?.entityId === sid);
      assert.equal(ack.payload.entityId, sid);
    } finally {
      wsMember.close();
    }
  });

  console.log(`\nALL R40 TESTS PASSED (${passed}/${passed})`);
} finally {
  await stopServer(proc);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
