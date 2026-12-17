// Size limits for EkoSheet and EkoDocs content saved through the REST API.
// Without them one save could store up to the 25 MB JSON body limit in SQLite,
// which slows every client that loads the sheet and grows the database without bound.

function envInt(name, fallback) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

export function getOfficeLimits() {
  return {
    sheetMaxBytes: envInt('EKOFLOW_SHEET_MAX_BYTES', 5 * 1024 * 1024),
    sheetMaxTabs: envInt('EKOFLOW_SHEET_MAX_TABS', 50),
    sheetMaxCells: envInt('EKOFLOW_SHEET_MAX_CELLS', 200000),
    docMaxBytes: envInt('EKOFLOW_DOC_MAX_BYTES', 5 * 1024 * 1024),
    docMaxBlocks: envInt('EKOFLOW_DOC_MAX_BLOCKS', 20000),
  };
}

function countCells(tabs) {
  let total = 0;
  for (const tab of tabs) {
    const cells = tab && typeof tab === 'object' ? tab.cells : null;
    if (cells && typeof cells === 'object') total += Object.keys(cells).length;
  }
  return total;
}

function mb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(bytes >= 1024 * 1024 ? 1 : 2);
}

// Returns null when the tabs fit, or { status, code, error } to send back.
export function checkSheetTabsLimits(tabs, tabsJson) {
  const limits = getOfficeLimits();
  if (!Array.isArray(tabs)) return null;
  if (tabs.length > limits.sheetMaxTabs) {
    return {
      status: 413,
      code: 'SHEET_TOO_MANY_TABS',
      error: `Bảng tính có tối đa ${limits.sheetMaxTabs} trang tính. Hãy tách bớt sang bảng tính khác.`,
    };
  }
  const cells = countCells(tabs);
  if (cells > limits.sheetMaxCells) {
    return {
      status: 413,
      code: 'SHEET_TOO_MANY_CELLS',
      error: `Bảng tính có tối đa ${limits.sheetMaxCells.toLocaleString('vi-VN')} ô có dữ liệu (hiện ${cells.toLocaleString('vi-VN')}). Hãy tách bớt dữ liệu sang bảng tính khác.`,
    };
  }
  const bytes = Buffer.byteLength(tabsJson ?? JSON.stringify(tabs), 'utf8');
  if (bytes > limits.sheetMaxBytes) {
    return {
      status: 413,
      code: 'SHEET_TOO_LARGE',
      error: `Bảng tính quá lớn (${mb(bytes)} MB, tối đa ${mb(limits.sheetMaxBytes)} MB). Hãy tách bớt dữ liệu sang bảng tính khác.`,
    };
  }
  return null;
}

export function checkDocBlocksLimits(blocks, blocksJson) {
  const limits = getOfficeLimits();
  if (!Array.isArray(blocks)) return null;
  if (blocks.length > limits.docMaxBlocks) {
    return {
      status: 413,
      code: 'DOC_TOO_MANY_BLOCKS',
      error: `Tài liệu có tối đa ${limits.docMaxBlocks.toLocaleString('vi-VN')} khối nội dung. Hãy tách thành nhiều tài liệu.`,
    };
  }
  const bytes = Buffer.byteLength(blocksJson ?? JSON.stringify(blocks), 'utf8');
  if (bytes > limits.docMaxBytes) {
    return {
      status: 413,
      code: 'DOC_TOO_LARGE',
      error: `Tài liệu quá lớn (${mb(bytes)} MB, tối đa ${mb(limits.docMaxBytes)} MB). Ảnh và tệp lớn nên tải lên Cloud rồi chèn liên kết.`,
    };
  }
  return null;
}

// Room key format used by collab_yjs_states (see server/ws.mjs).
export function sheetYjsRoomKey(orgId, sheetId) {
  return `${orgId || 'org-ekotech'}:sheet:${sheetId}`;
}

export const SHEET_TRASH_DAYS = 30;

// Removes one sheet and everything stored for it: snapshots, per-person
// grants (when that table exists) and the live collaboration state.
export function purgeSheetCompletely(db, sheetId, orgId) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM sheet_snapshots WHERE sheet_id = ?').run(sheetId);
    try {
      db.prepare('DELETE FROM sheet_permissions WHERE sheet_id = ?').run(sheetId);
    } catch {}
    db.prepare("DELETE FROM collab_yjs_states WHERE room_key = ? OR (room_type = 'sheet' AND entity_id = ?)").run(sheetYjsRoomKey(orgId, sheetId), sheetId);
    db.prepare('DELETE FROM spreadsheets WHERE id = ?').run(sheetId);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

// Permanently removes sheets that have been in the trash longer than 30 days.
export function purgeExpiredSheetTrash(db, orgId, nowMs = Date.now()) {
  const cutoff = new Date(nowMs - SHEET_TRASH_DAYS * 86400 * 1000).toISOString();
  const expired = db
    .prepare("SELECT id, org_id FROM spreadsheets WHERE deleted_at IS NOT NULL AND deleted_at < ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .all(cutoff, orgId);
  for (const row of expired) purgeSheetCompletely(db, row.id, row.org_id || 'org-ekotech');
  return expired.length;
}
