import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import { v4 as uuid } from 'uuid';
import { getOfficeLimits } from './officeLimits.mjs';

function colIndexToLetter(index) {
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

function colLetterToIndex(letters) {
  const clean = String(letters || '').toUpperCase().trim();
  if (!/^[A-Z]+$/.test(clean)) return -1;
  let acc = 0;
  for (let i = 0; i < clean.length; i += 1) {
    acc = acc * 26 + (clean.charCodeAt(i) - 64);
  }
  return acc - 1;
}

export function parseCoord(coord) {
  const m = String(coord || '').trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  const col = colLetterToIndex(m[1]);
  const row = Number(m[2]);
  if (col < 0 || !Number.isInteger(row) || row < 1) return null;
  return { col, row };
}

export function normalizeRangeString(rangeStr) {
  const clean = String(rangeStr || '').trim().toUpperCase();
  if (!clean) return null;
  const [rawA, rawB] = clean.includes(':') ? clean.split(':') : [clean, clean];
  const a = parseCoord(rawA);
  const b = parseCoord(rawB || rawA);
  if (!a || !b) return null;
  const c1 = Math.min(a.col, b.col);
  const c2 = Math.max(a.col, b.col);
  const r1 = Math.min(a.row, b.row);
  const r2 = Math.max(a.row, b.row);
  const start = `${colIndexToLetter(c1)}${r1}`;
  const end = `${colIndexToLetter(c2)}${r2}`;
  return { c1, c2, r1, r2, start, end, label: start === end ? start : `${start}:${end}` };
}

export function isCoordInRange(coord, rangeStr) {
  const p = parseCoord(coord);
  const b = normalizeRangeString(rangeStr);
  if (!p || !b) return false;
  return p.col >= b.c1 && p.col <= b.c2 && p.row >= b.r1 && p.row <= b.r2;
}

function normalizeProtectedRangeSignature(r) {
  const b = normalizeRangeString(r?.range || '');
  return JSON.stringify({
    id: String(r?.id || ''),
    range: b?.label || String(r?.range || ''),
    ownerId: String(r?.ownerId || ''),
  });
}

function cellsEqual(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

// maxRows/maxCols are the Sheet grid itself (client/src/utils/sheetFormula.ts ROWS, COLS_COUNT):
// a file that needs more is refused with the reason, never cut down without telling.
// Tab and cell counts follow officeLimits, the same limits a normal save is held to.
export const XLSX_LIMITS = {
  maxRows: 5000,
  maxCols: 200,
  maxUncompressedBytes: 100 * 1024 * 1024,
  maxZipEntries: 5000,
};

function xlsxTooLarge(message, code) {
  const err = new Error(message);
  err.status = 413;
  err.code = code;
  return err;
}

function zipValidationError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Inspect ZIP Central Directory BEFORE ExcelJS loads the buffer into memory:
 * - Blocks zip-bombs whose declared uncompressed size exceeds 100 MB (or > 5000 entries)
 * - Blocks Zip-Slip traversal paths (`..`, NUL, drive letters, leading slash)
 */
export function validateXlsxZipSafety(
  buffer,
  {
    maxUncompressedBytes = XLSX_LIMITS.maxUncompressedBytes,
    maxEntries = XLSX_LIMITS.maxZipEntries,
  } = {},
) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw zipValidationError('Tệp Excel (.xlsx) không hợp lệ hoặc bị hỏng', 400);
  }
  if (buffer.readUInt32LE(0) !== 0x04034b50) {
    throw zipValidationError('Tệp không đúng định dạng nén .xlsx (ZIP)', 400);
  }

  const minEocdOffset = Math.max(0, buffer.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw zipValidationError('Không tìm thấy bảng mục lục ZIP trong tệp .xlsx', 400);
  }

  let totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let cdSize = buffer.readUInt32LE(eocdOffset + 12);
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    const locOffset = eocdOffset - 20;
    if (locOffset >= 0 && buffer.readUInt32LE(locOffset) === 0x07064b50) {
      const zip64OffsetBig = buffer.readBigUInt64LE(locOffset + 8);
      if (zip64OffsetBig > BigInt(buffer.length - 56)) {
        throw zipValidationError('Cấu trúc ZIP64 không hợp lệ', 400);
      }
      const z64 = Number(zip64OffsetBig);
      if (buffer.readUInt32LE(z64) !== 0x06064b50) {
        throw zipValidationError('Header ZIP64 EOCD không hợp lệ', 400);
      }
      const entriesBig = buffer.readBigUInt64LE(z64 + 32);
      const cdSizeBig = buffer.readBigUInt64LE(z64 + 40);
      const cdOffsetBig = buffer.readBigUInt64LE(z64 + 48);
      if (entriesBig > BigInt(maxEntries)) {
        throw zipValidationError(
          `Tệp Excel vượt quá số lượng thành phần nén cho phép (tối đa ${maxEntries})`,
          413,
        );
      }
      if (cdSizeBig > BigInt(buffer.length) || cdOffsetBig > BigInt(buffer.length)) {
        throw zipValidationError('Cấu trúc thư mục ZIP64 vượt kích thước tệp', 400);
      }
      totalEntries = Number(entriesBig);
      cdSize = Number(cdSizeBig);
      cdOffset = Number(cdOffsetBig);
    }
  }

  if (totalEntries > maxEntries) {
    throw zipValidationError(
      `Tệp Excel vượt quá số lượng thành phần nén cho phép (tối đa ${maxEntries})`,
      413,
    );
  }
  if (cdOffset + cdSize > buffer.length) {
    throw zipValidationError('Mục lục ZIP trong tệp .xlsx bị cắt hoặc không hợp lệ', 400);
  }

  let totalUncompressedBytes = 0;
  const entries = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (pos + 46 > cdEnd || pos + 46 > buffer.length) {
      throw zipValidationError('Mục lục ZIP bị hỏng khi đọc chi tiết tệp nén', 400);
    }
    if (buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw zipValidationError('Chữ ký mục ZIP Central Directory không hợp lệ', 400);
    }

    const method = buffer.readUInt16LE(pos + 10);
    const compSize32 = buffer.readUInt32LE(pos + 20);
    const uncompSize32 = buffer.readUInt32LE(pos + 24);
    const localOffset32 = buffer.readUInt32LE(pos + 42);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);

    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdEnd || nextPos > buffer.length) {
      throw zipValidationError('Độ dài mục ZIP vượt quá ranh giới Central Directory', 400);
    }

    const entryName = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    if (
      entryName.includes('\0') ||
      entryName.startsWith('/') ||
      entryName.startsWith('\\') ||
      /^[A-Za-z]:/.test(entryName) ||
      entryName.split(/[\\/]/).includes('..')
    ) {
      throw zipValidationError('Tệp Excel chứa đường dẫn nén không an toàn', 400);
    }

    let entryUncompBytes = uncompSize32;
    let entryCompBytes = compSize32;
    let entryLocalOffset = localOffset32;
    if (uncompSize32 === 0xffffffff || compSize32 === 0xffffffff || localOffset32 === 0xffffffff) {
      let exPos = pos + 46 + nameLen;
      const exEnd = exPos + extraLen;
      let foundZip64Uncomp = uncompSize32 !== 0xffffffff;
      while (exPos + 4 <= exEnd) {
        const headerId = buffer.readUInt16LE(exPos);
        const dataSize = buffer.readUInt16LE(exPos + 2);
        const fieldStart = exPos + 4;
        if (headerId === 0x0001 && fieldStart + dataSize <= exEnd) {
          let cursor = fieldStart;
          if (uncompSize32 === 0xffffffff && cursor + 8 <= fieldStart + dataSize) {
            const uncompBig = buffer.readBigUInt64LE(cursor);
            if (uncompBig > BigInt(maxUncompressedBytes)) {
              throw zipValidationError(
                'Tệp Excel vượt quá giới hạn dung lượng giải nén tối đa (100 MB)',
                413,
              );
            }
            entryUncompBytes = Number(uncompBig);
            foundZip64Uncomp = true;
            cursor += 8;
          }
          if (compSize32 === 0xffffffff && cursor + 8 <= fieldStart + dataSize) {
            entryCompBytes = Number(buffer.readBigUInt64LE(cursor));
            cursor += 8;
          }
          if (localOffset32 === 0xffffffff && cursor + 8 <= fieldStart + dataSize) {
            entryLocalOffset = Number(buffer.readBigUInt64LE(cursor));
            cursor += 8;
          }
          break;
        }
        exPos = fieldStart + dataSize;
      }
      if (!foundZip64Uncomp) {
        throw zipValidationError('Thiếu kích thước giải nén ZIP64 hợp lệ trong tệp .xlsx', 400);
      }
    }

    totalUncompressedBytes += entryUncompBytes;
    if (totalUncompressedBytes > maxUncompressedBytes) {
      throw zipValidationError(
        'Tệp Excel vượt quá giới hạn dung lượng giải nén tối đa (100 MB)',
        413,
      );
    }
    entries.push({ method, compBytes: entryCompBytes, uncompBytes: entryUncompBytes, localOffset: entryLocalOffset });
    pos = nextPos;
  }

  // The sizes above are what the file claims. A zip bomb can claim a few bytes and inflate to
  // gigabytes inside ExcelJS, so inflate each entry here with its claimed size as a hard cap.
  for (const entry of entries) assertEntryInflatesWithinClaim(buffer, entry);

  return { totalEntries, totalUncompressedBytes };
}

function assertEntryInflatesWithinClaim(buffer, { method, compBytes, uncompBytes, localOffset }) {
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
    throw zipValidationError('Mục nén trong tệp .xlsx trỏ tới vị trí không hợp lệ', 400);
  }
  const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
  const dataEnd = dataStart + compBytes;
  if (dataEnd > buffer.length) {
    throw zipValidationError('Mục nén trong tệp .xlsx bị cắt hoặc không hợp lệ', 400);
  }
  if (method === 0) {
    if (compBytes !== uncompBytes) throw zipValidationError('Kích thước mục nén trong tệp .xlsx không khớp', 400);
    return;
  }
  if (method !== 8) {
    throw zipValidationError('Tệp .xlsx dùng kiểu nén không được hỗ trợ', 400);
  }
  let out;
  try {
    out = zlib.inflateRawSync(buffer.subarray(dataStart, dataEnd), { maxOutputLength: Math.max(1, uncompBytes) });
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
      throw zipValidationError('Tệp Excel giải nén ra lớn hơn kích thước nó khai báo (nghi là tệp nén độc hại)', 413);
    }
    throw zipValidationError('Tệp Excel (.xlsx) bị hỏng, không giải nén được', 400);
  }
  if (out.length !== uncompBytes) {
    throw zipValidationError('Tệp Excel giải nén ra không đúng kích thước nó khai báo', 400);
  }
}

function isForeignProtectedRule(rule, userId) {
  if (!rule) return false;
  if (rule.ownerId && rule.ownerId === userId) return false;
  if (Array.isArray(rule.allowedUserIds) && rule.allowedUserIds.includes(userId)) return false;
  return true;
}

/**
 * Enforce protectedRanges during non-owner/non-admin edits:
 * 1) A non-owner/non-admin cannot remove or alter another user's protectedRanges rule.
 * 2) A non-owner/non-admin cannot modify any cell covered by another user's protectedRanges rule.
 */
export function checkProtectedRangeEdits({ existingTabs = [], nextTabs = [], userId, isOwnerOrAdmin = false }) {
  if (isOwnerOrAdmin) return { ok: true };
  const prevById = new Map();
  for (const t of Array.isArray(existingTabs) ? existingTabs : []) {
    if (t?.id) prevById.set(String(t.id), t);
  }
  const nextById = new Map();
  for (const nt of Array.isArray(nextTabs) ? nextTabs : []) {
    if (nt?.id) nextById.set(String(nt.id), nt);
  }

  for (const [tid, pt] of prevById.entries()) {
    const prevRules = Array.isArray(pt.protectedRanges) ? pt.protectedRanges : [];
    const foreignRules = prevRules.filter((r) => isForeignProtectedRule(r, userId));
    if (foreignRules.length === 0) continue;
    if (!nextById.has(tid)) {
      return { ok: false, tabId: tid, range: foreignRules[0]?.range || null, reason: 'cannot_remove_lock' };
    }
  }

  for (const nt of Array.isArray(nextTabs) ? nextTabs : []) {
    const tid = String(nt?.id || '');
    const pt = prevById.get(tid);
    if (!pt) continue;
    const prevRules = Array.isArray(pt.protectedRanges) ? pt.protectedRanges : [];
    const foreignRules = prevRules.filter((r) => isForeignProtectedRule(r, userId));
    if (foreignRules.length === 0) continue;

    const nextRuleSigs = new Set((Array.isArray(nt.protectedRanges) ? nt.protectedRanges : []).map(normalizeProtectedRangeSignature));
    for (const fr of foreignRules) {
      if (!nextRuleSigs.has(normalizeProtectedRangeSignature(fr))) {
        return { ok: false, tabId: tid, range: fr.range, reason: 'cannot_remove_lock' };
      }
    }

    const prevCells = pt.cells && typeof pt.cells === 'object' ? pt.cells : {};
    const nextCells = nt.cells && typeof nt.cells === 'object' ? nt.cells : {};
    const allCoords = new Set([...Object.keys(prevCells), ...Object.keys(nextCells)]);
    for (const coord of allCoords) {
      if (cellsEqual(prevCells[coord], nextCells[coord])) continue;
      for (const fr of foreignRules) {
        if (isCoordInRange(coord, fr.range)) {
          return { ok: false, tabId: tid, coord, range: fr.range, reason: 'cell_locked' };
        }
      }
    }
  }
  return { ok: true };
}

function hexToArgb(hex) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return `FF${clean.toUpperCase()}`;
}

function argbToHex(argb) {
  const clean = String(argb || '').trim();
  if (/^[0-9a-fA-F]{8}$/.test(clean)) return `#${clean.slice(2).toUpperCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toUpperCase()}`;
  return null;
}

function cssBorderToExcel(cssVal) {
  if (!cssVal || cssVal === 'none') return undefined;
  const parts = String(cssVal).trim().split(/\s+/);
  const width = parts[0] || '1px';
  const colorPart = parts.find((p) => p.startsWith('#')) || '#1F2329';
  const argb = hexToArgb(colorPart) || 'FF1F2329';
  const style = width.startsWith('2') ? 'medium' : 'thin';
  return { style, color: { argb } };
}

function excelBorderToCss(edge) {
  if (!edge || !edge.style) return undefined;
  const px = ['medium', 'thick', 'double'].includes(edge.style) ? '2px' : '1px';
  const hex = argbToHex(edge.color?.argb) || '#1F2329';
  return `${px} solid ${hex}`;
}

function buildNumberFormat(cell) {
  const dec = typeof cell?.decimals === 'number' && Number.isFinite(cell.decimals)
    ? Math.min(6, Math.max(0, Math.round(cell.decimals)))
    : null;
  if (cell?.fmt === 'vnd') return '#,##0"₫"';
  if (cell?.fmt === 'pct') {
    const zeros = dec !== null ? (dec > 0 ? `.${'0'.repeat(dec)}` : '') : '.0';
    return `0${zeros}%`;
  }
  if (cell?.fmt === 'number') {
    const zeros = dec !== null ? (dec > 0 ? `.${'0'.repeat(dec)}` : '') : '.####';
    return `#,##0${zeros}`;
  }
  if (cell?.fmt === 'date') {
    if (cell.dateFormat === 'yyyy-MM-dd') return 'yyyy-mm-dd';
    if (cell.dateFormat === 'dd/MM/yyyy HH:mm') return 'dd/mm/yyyy hh:mm';
    return 'dd/mm/yyyy';
  }
  return undefined;
}

function detectFormatFromNumFmt(numFmt) {
  const s = String(numFmt || '').trim();
  if (!s || s === 'General') return {};
  if (s.includes('₫')) return { fmt: 'vnd' };
  if (s.includes('%')) {
    const m = s.match(/\.(0+)/);
    return { fmt: 'pct', ...(m ? { decimals: m[1].length } : {}) };
  }
  if (/[ymd]/i.test(s) && !/^[@0#.,\s-]+$/.test(s)) {
    const low = s.toLowerCase();
    const dateFormat = low.includes('yyyy-mm-dd')
      ? 'yyyy-MM-dd'
      : low.includes('hh:mm')
        ? 'dd/MM/yyyy HH:mm'
        : 'dd/MM/yyyy';
    return { fmt: 'date', dateFormat };
  }
  if (/[0#]/.test(s)) {
    const m = s.match(/\.(0+)/);
    return { fmt: 'number', ...(m ? { decimals: m[1].length } : {}) };
  }
  return {};
}

function sanitizeSheetName(rawName, existingNames) {
  const cleaned = String(rawName || 'Sheet')
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31) || 'Sheet';
  let candidate = cleaned;
  let n = 2;
  while (existingNames.has(candidate.toLowerCase())) {
    const suffix = ` (${n})`;
    candidate = `${cleaned.slice(0, 31 - suffix.length)}${suffix}`;
    n += 1;
  }
  existingNames.add(candidate.toLowerCase());
  return candidate;
}

export async function exportSpreadsheetToXlsxBuffer(spreadsheet) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'EkoFlow EkoSheet';
  wb.created = new Date();
  const usedNames = new Set();
  const tabs = Array.isArray(spreadsheet?.tabs) && spreadsheet.tabs.length > 0
    ? spreadsheet.tabs
    : [{ id: 'tab-1', name: 'Trang tính 1', cells: {} }];

  for (const tab of tabs) {
    const ws = wb.addWorksheet(sanitizeSheetName(tab.name, usedNames));
    if ((tab.frozenRows || 0) > 0 || (tab.frozenCols || 0) > 0) {
      ws.views = [{ state: 'frozen', ySplit: Number(tab.frozenRows || 0), xSplit: Number(tab.frozenCols || 0) }];
    }

    if (tab.colWidths && typeof tab.colWidths === 'object') {
      for (const [colLetter, px] of Object.entries(tab.colWidths)) {
        const cIdx = colLetterToIndex(colLetter);
        if (cIdx >= 0 && Number(px) > 0) {
          ws.getColumn(cIdx + 1).width = Math.max(6, Math.round(Number(px) / 7.5));
        }
      }
    }

    const cells = tab.cells && typeof tab.cells === 'object' ? tab.cells : {};
    for (const [coord, cell] of Object.entries(cells)) {
      if (!cell || typeof cell !== 'object') continue;
      const p = parseCoord(coord);
      if (!p) continue;
      const excelCell = ws.getCell(p.row, p.col + 1);
      const raw = String(cell.v ?? '');
      if (raw.startsWith('=') && raw.length > 1) {
        excelCell.value = { formula: raw.slice(1) };
      } else if (cell.fmt === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        excelCell.value = new Date(`${raw}T00:00:00.000Z`);
      } else if (raw !== '' && !Number.isNaN(Number(raw)) && ['number', 'vnd', 'pct'].includes(cell.fmt || '')) {
        excelCell.value = Number(raw);
      } else if (raw !== '' && !Number.isNaN(Number(raw)) && !raw.startsWith('0') && raw.length < 15) {
        excelCell.value = Number(raw);
      } else {
        excelCell.value = raw;
      }

      const font = {};
      if (cell.bold) font.bold = true;
      if (cell.italic) font.italic = true;
      if (cell.underline) font.underline = true;
      if (cell.fontSize) font.size = Number(cell.fontSize);
      const fontArgb = hexToArgb(cell.color);
      if (fontArgb) font.color = { argb: fontArgb };
      if (Object.keys(font).length > 0) excelCell.font = font;

      const bgArgb = hexToArgb(cell.bg);
      if (bgArgb && bgArgb !== 'FFFFFFFF') {
        excelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
      }

      if (cell.align || cell.wrap) {
        excelCell.alignment = {
          ...(cell.align ? { horizontal: cell.align } : {}),
          ...(cell.wrap ? { wrapText: true } : {}),
          vertical: 'middle',
        };
      }

      if (cell.border && typeof cell.border === 'object') {
        const b = {};
        if (cell.border.top) b.top = cssBorderToExcel(cell.border.top);
        if (cell.border.right) b.right = cssBorderToExcel(cell.border.right);
        if (cell.border.bottom) b.bottom = cssBorderToExcel(cell.border.bottom);
        if (cell.border.left) b.left = cssBorderToExcel(cell.border.left);
        if (Object.keys(b).length > 0) excelCell.border = b;
      }

      const numFmt = buildNumberFormat(cell);
      if (numFmt) excelCell.numFmt = numFmt;
    }

    if (tab.comments && typeof tab.comments === 'object') {
      for (const [coord, cmt] of Object.entries(tab.comments)) {
        if (!cmt?.text) continue;
        const p = parseCoord(coord);
        if (p) ws.getCell(p.row, p.col + 1).note = String(cmt.text);
      }
    }

    for (const m of Array.isArray(tab.merges) ? tab.merges : []) {
      const b = normalizeRangeString(`${m.start}:${m.end}`);
      if (!b || (b.c1 === b.c2 && b.r1 === b.r2)) continue;
      try {
        ws.mergeCells(b.r1, b.c1 + 1, b.r2, b.c2 + 1);
      } catch {
        // skip overlapping merge
      }
    }

    for (const valRule of Array.isArray(tab.validations) ? tab.validations : []) {
      if (!valRule?.range || !Array.isArray(valRule.options) || valRule.options.length === 0) continue;
      const b = normalizeRangeString(valRule.range);
      if (!b) continue;
      const formulaList = `"${valRule.options.map((o) => String(o).replace(/"/g, '""')).join(',')}"`;
      for (let r = b.r1; r <= Math.min(b.r2, b.r1 + 199); r += 1) {
        for (let c = b.c1; c <= Math.min(b.c2, b.c1 + 25); c += 1) {
          ws.getCell(r, c + 1).dataValidation = {
            type: 'list',
            allowBlank: true,
            formulae: [formulaList],
          };
        }
      }
    }
  }

  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}

export async function importXlsxBufferWithReport(buffer, limits = getOfficeLimits()) {
  validateXlsxZipSafety(buffer);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const tabs = [];
  const { sheetMaxTabs, sheetMaxCells } = limits;
  const lastColLetter = colIndexToLetter(XLSX_LIMITS.maxCols - 1);

  if (wb.worksheets.length > sheetMaxTabs) {
    throw xlsxTooLarge(
      `Tệp có ${wb.worksheets.length} trang tính, Sheet chứa tối đa ${sheetMaxTabs}. Hãy tách tệp rồi nhập lại.`,
      'XLSX_TOO_MANY_TABS',
    );
  }
  let cellCount = 0;

  for (let idx = 0; idx < wb.worksheets.length; idx += 1) {
    const ws = wb.worksheets[idx];
    const cells = {};
    const colWidths = {};
    const comments = {};
    const validations = [];
    const validationBuckets = new Map();

    for (let c = 1; c <= Math.min(XLSX_LIMITS.maxCols, ws.columnCount || XLSX_LIMITS.maxCols); c += 1) {
      const col = ws.getColumn(c);
      if (col?.width && Number.isFinite(col.width)) {
        colWidths[colIndexToLetter(c - 1)] = Math.max(60, Math.min(480, Math.round(col.width * 7.5)));
      }
    }

    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (excelCell, colNumber) => {
        const coord = `${colIndexToLetter(colNumber - 1)}${rowNumber}`;
        if (rowNumber > XLSX_LIMITS.maxRows || colNumber > XLSX_LIMITS.maxCols) {
          throw xlsxTooLarge(
            `Trang "${ws.name}" có dữ liệu ở ô ${coord}, ngoài vùng Sheet chứa được (A1:${lastColLetter}${XLSX_LIMITS.maxRows}, ${XLSX_LIMITS.maxRows} dòng × ${XLSX_LIMITS.maxCols} cột). Hãy tách tệp rồi nhập lại.`,
            'XLSX_OUT_OF_GRID',
          );
        }
        cellCount += 1;
        if (cellCount > sheetMaxCells) {
          throw xlsxTooLarge(
            `Tệp có hơn ${sheetMaxCells.toLocaleString('vi-VN')} ô có dữ liệu, vượt giới hạn của một bảng tính. Hãy tách tệp rồi nhập lại.`,
            'XLSX_TOO_MANY_CELLS',
          );
        }
        if (excelCell.isMerged && excelCell.master && excelCell.master.address !== excelCell.address) {
          // still inspect styles below only for master or non-merged
          return;
        }

        const outCell = { v: '' };
        const val = excelCell.value;
        if (val && typeof val === 'object' && 'formula' in val) {
          outCell.v = `=${val.formula}`;
        } else if (val instanceof Date) {
          outCell.v = val.toISOString().slice(0, 10);
          outCell.fmt = 'date';
        } else if (val && typeof val === 'object' && Array.isArray(val.richText)) {
          outCell.v = val.richText.map((rt) => rt.text || '').join('');
        } else if (val && typeof val === 'object' && 'text' in val) {
          outCell.v = String(val.text || '');
        } else if (val !== null && val !== undefined) {
          outCell.v = String(val);
        }

        const numMeta = detectFormatFromNumFmt(excelCell.numFmt);
        if (numMeta.fmt && !outCell.fmt) outCell.fmt = numMeta.fmt;
        if (numMeta.dateFormat) outCell.dateFormat = numMeta.dateFormat;
        if (typeof numMeta.decimals === 'number') outCell.decimals = numMeta.decimals;

        if (excelCell.font) {
          if (excelCell.font.bold) outCell.bold = true;
          if (excelCell.font.italic) outCell.italic = true;
          if (excelCell.font.underline) outCell.underline = true;
          if (excelCell.font.size) outCell.fontSize = Number(excelCell.font.size);
          const hex = argbToHex(excelCell.font.color?.argb);
          if (hex && hex !== '#000000') outCell.color = hex;
        }

        if (excelCell.fill?.type === 'pattern' && excelCell.fill?.fgColor?.argb) {
          const hex = argbToHex(excelCell.fill.fgColor.argb);
          if (hex && hex !== '#000000') outCell.bg = hex;
        }

        if (excelCell.alignment?.horizontal && ['left', 'center', 'right'].includes(excelCell.alignment.horizontal)) {
          outCell.align = excelCell.alignment.horizontal;
        }
        if (excelCell.alignment?.wrapText) outCell.wrap = true;

        if (excelCell.border) {
          const border = {};
          const top = excelBorderToCss(excelCell.border.top);
          const right = excelBorderToCss(excelCell.border.right);
          const bottom = excelBorderToCss(excelCell.border.bottom);
          const left = excelBorderToCss(excelCell.border.left);
          if (top) border.top = top;
          if (right) border.right = right;
          if (bottom) border.bottom = bottom;
          if (left) border.left = left;
          if (Object.keys(border).length > 0) outCell.border = border;
        }

        if (typeof excelCell.note === 'string' && excelCell.note.trim()) {
          comments[coord] = { text: excelCell.note.trim(), updated_at: new Date().toISOString() };
        }

        if (excelCell.dataValidation?.type === 'list' && Array.isArray(excelCell.dataValidation.formulae)) {
          const rawFormula = String(excelCell.dataValidation.formulae[0] || '').trim();
          if (rawFormula.startsWith('"') && rawFormula.endsWith('"')) {
            const opts = rawFormula
              .slice(1, -1)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            if (opts.length > 0) {
              const bucketKey = opts.join('\u0000');
              if (!validationBuckets.has(bucketKey)) validationBuckets.set(bucketKey, { opts, coords: new Set() });
              validationBuckets.get(bucketKey).coords.add(coord);
            }
          }
        }

        cells[coord] = outCell;
      });
    });

    if (ws.dataValidations?.model && typeof ws.dataValidations.model === 'object') {
      for (const [addr, dv] of Object.entries(ws.dataValidations.model)) {
        if (dv?.type !== 'list' || !Array.isArray(dv.formulae)) continue;
        const p = parseCoord(addr);
        if (!p || p.col >= XLSX_LIMITS.maxCols || p.row > XLSX_LIMITS.maxRows) continue;
        const rawFormula = String(dv.formulae[0] || '').trim();
        if (!rawFormula.startsWith('"') || !rawFormula.endsWith('"')) continue;
        const opts = rawFormula.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
        if (opts.length === 0) continue;
        const bucketKey = opts.join('\u0000');
        if (!validationBuckets.has(bucketKey)) validationBuckets.set(bucketKey, { opts, coords: new Set() });
        validationBuckets.get(bucketKey).coords.add(addr.toUpperCase());
      }
    }

    const merges = [];
    const mergeModel = ws.model?.merges || [];
    for (const rangeRef of mergeModel) {
      const b = normalizeRangeString(rangeRef);
      if (b && (b.c1 !== b.c2 || b.r1 !== b.r2)) {
        merges.push({ start: b.start, end: b.end });
      }
    }

    for (const { opts, coords: coordSet } of validationBuckets.values()) {
      const coords = Array.from(coordSet);
      if (coords.length === 1) {
        validations.push({ range: coords[0], type: 'list', options: opts });
      } else if (coords.length > 1) {
        let minC = Infinity;
        let maxC = -1;
        let minR = Infinity;
        let maxR = -1;
        for (const crd of coords) {
          const p = parseCoord(crd);
          if (!p) continue;
          minC = Math.min(minC, p.col);
          maxC = Math.max(maxC, p.col);
          minR = Math.min(minR, p.row);
          maxR = Math.max(maxR, p.row);
        }
        if (maxC >= minC && maxR >= minR) {
          validations.push({
            range: `${colIndexToLetter(minC)}${minR}:${colIndexToLetter(maxC)}${maxR}`,
            type: 'list',
            options: opts,
          });
        }
      }
    }

    const view = Array.isArray(ws.views) ? ws.views[0] : null;
    tabs.push({
      id: `tab-${uuid().slice(0, 6)}`,
      name: ws.name || `Trang tính ${idx + 1}`,
      cells,
      ...(Object.keys(colWidths).length > 0 ? { colWidths } : {}),
      ...(view?.state === 'frozen' && view.ySplit ? { frozenRows: Number(view.ySplit) } : {}),
      ...(view?.state === 'frozen' && view.xSplit ? { frozenCols: Number(view.xSplit) } : {}),
      ...(merges.length > 0 ? { merges } : {}),
      ...(validations.length > 0 ? { validations } : {}),
      ...(Object.keys(comments).length > 0 ? { comments } : {}),
    });
  }

  const finalTabs = tabs.length > 0 ? tabs : [{ id: 'tab-1', name: 'Trang tính 1', cells: {} }];
  return { tabs: finalTabs };
}

export async function importXlsxBufferToTabs(buffer) {
  const { tabs } = await importXlsxBufferWithReport(buffer);
  return tabs;
}
