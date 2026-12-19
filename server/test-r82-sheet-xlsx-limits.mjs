// Excel import limits without a server: real zip bombs are refused even when they lie about
// their size, data is never cut silently at the old 200 x 26 box, and anything beyond the Sheet
// grid or the cell limit is refused with the reason.
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';

process.env.EKOFLOW_SHEET_MAX_CELLS = '2000';

const { importXlsxBufferWithReport, validateXlsxZipSafety, checkProtectedRangeEdits, XLSX_LIMITS } = await import(
  './utils/sheetXlsx.mjs'
);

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

// One-entry ZIP whose central directory claims `claimedSize` for deflated `data`.
function zipWithClaim(name, data, claimedSize) {
  const nameBuf = Buffer.from(name, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(claimedSize >>> 0, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(claimedSize >>> 0, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  const body = Buffer.concat([local, nameBuf, data]);
  const cdBuf = Buffer.concat([cd, nameBuf]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, cdBuf, eocd]);
}

async function workbookBuffer(fill) {
  const wb = new ExcelJS.Workbook();
  fill(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

await step('1. A zip bomb that claims a tiny size is refused (413) before ExcelJS inflates it', async () => {
  const payload = Buffer.alloc(20 * 1024 * 1024, 0x41); // 20 MB of "A" deflates to ~20 KB
  const deflated = zlib.deflateRawSync(payload);
  assert.ok(deflated.length < 100 * 1024);
  const lying = zipWithClaim('xl/worksheets/sheet1.xml', deflated, 4096);
  assert.throws(() => validateXlsxZipSafety(lying), (err) => err?.status === 413 && /lớn hơn kích thước/.test(err.message));

  const honest = zipWithClaim('xl/worksheets/sheet1.xml', zlib.deflateRawSync(Buffer.from('<x/>')), 4);
  assert.doesNotThrow(() => validateXlsxZipSafety(honest));

  const garbage = zipWithClaim('xl/worksheets/sheet1.xml', Buffer.alloc(64, 0xff), 64);
  assert.throws(() => validateXlsxZipSafety(garbage), (err) => err?.status === 400);
});

await step('2. A real workbook passes the zip check and imports', async () => {
  const buf = await workbookBuffer((wb) => {
    wb.addWorksheet('Data').getCell('A1').value = 'ok';
  });
  assert.doesNotThrow(() => validateXlsxZipSafety(buf));
  const { tabs } = await importXlsxBufferWithReport(buf);
  assert.equal(tabs[0].cells.A1.v, 'ok');
});

await step('3. Data past the old 200 x 26 box but inside the grid is imported in full', async () => {
  const lastCol = 'GR';
  const buf = await workbookBuffer((wb) => {
    const ws = wb.addWorksheet('Wide');
    ws.getCell('A1').value = 'in';
    ws.getCell('AB1').value = 'col 28';
    ws.getCell('A205').value = 'row 205';
    ws.getCell(`${lastCol}${XLSX_LIMITS.maxRows}`).value = 'corner';
  });
  const result = await importXlsxBufferWithReport(buf);
  const cells = result.tabs[0].cells;
  assert.equal(cells.AB1.v, 'col 28');
  assert.equal(cells.A205.v, 'row 205');
  assert.equal(cells[`${lastCol}${XLSX_LIMITS.maxRows}`].v, 'corner');
  assert.equal('truncated' in result, false, 'no truncation report: nothing is cut');
});

await step('4. Data outside the grid is refused with the cell and the limit, not cut', async () => {
  const rowBuf = await workbookBuffer((wb) => {
    const ws = wb.addWorksheet('Tall');
    ws.getCell('A1').value = 'in';
    ws.getCell(`B${XLSX_LIMITS.maxRows + 1}`).value = 'too far';
  });
  await assert.rejects(importXlsxBufferWithReport(rowBuf), (err) => {
    assert.equal(err.status, 413);
    assert.equal(err.code, 'XLSX_OUT_OF_GRID');
    assert.match(err.message, new RegExp(`B${XLSX_LIMITS.maxRows + 1}`));
    assert.match(err.message, /Tall/);
    return true;
  });

  const colBuf = await workbookBuffer((wb) => {
    wb.addWorksheet('Wide').getCell(1, XLSX_LIMITS.maxCols + 1).value = 'too wide';
  });
  await assert.rejects(importXlsxBufferWithReport(colBuf), (err) => err.status === 413 && err.code === 'XLSX_OUT_OF_GRID');
});

await step('5. More cells than one sheet may hold is refused (413), not cut', async () => {
  const buf = await workbookBuffer((wb) => {
    const ws = wb.addWorksheet('Many');
    for (let r = 1; r <= 60; r += 1) for (let c = 1; c <= 40; c += 1) ws.getCell(r, c).value = r * c;
  });
  await assert.rejects(importXlsxBufferWithReport(buf), (err) => err.status === 413 && err.code === 'XLSX_TOO_MANY_CELLS');
});

await step('6. Restoring an older version is checked against range locks like any other write', async () => {
  const lock = { id: 'lock-1', range: 'A1:B2', ownerId: 'owner-1' };
  const current = [{ id: 'tab-1', cells: { A1: { v: 'locked now' }, C1: { v: 'free' } }, protectedRanges: [lock] }];
  const oldVersion = [{ id: 'tab-1', cells: { A1: { v: 'before lock' }, C1: { v: 'free' } } }];
  const editor = checkProtectedRangeEdits({ existingTabs: current, nextTabs: oldVersion, userId: 'editor-2' });
  assert.equal(editor.ok, false);
  const owner = checkProtectedRangeEdits({ existingTabs: current, nextTabs: oldVersion, userId: 'owner-1' });
  assert.equal(owner.ok, true);
});

console.log(`\nALL R82 TESTS PASSED (${passed}/${passed})`);
