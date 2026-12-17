import * as Y from 'yjs';
import { v4 as uuid } from 'uuid';
import { parseJson } from '../db.mjs';

export function buildSheetRoomKey(orgId, sheetId) {
  return `${orgId || 'org-ekotech'}:sheet:${String(sheetId || '').trim()}`;
}

export function normalizeSheetLocale(locale) {
  return locale === 'en' ? 'en' : 'vi';
}

export function extractTabMetadata(tab) {
  if (!tab || typeof tab !== 'object') {
    return { id: 'tab-1', name: 'Trang tính 1' };
  }
  const meta = {
    id: String(tab.id || 'tab-1'),
    name: String(tab.name || 'Trang tính 1'),
  };
  if (tab.colWidths && typeof tab.colWidths === 'object') meta.colWidths = tab.colWidths;
  if (typeof tab.frozenRows === 'number') meta.frozenRows = tab.frozenRows;
  if (typeof tab.frozenCols === 'number') meta.frozenCols = tab.frozenCols;
  if (Array.isArray(tab.conditionalRules)) meta.conditionalRules = tab.conditionalRules;
  if (tab.comments && typeof tab.comments === 'object') meta.comments = tab.comments;
  if (Array.isArray(tab.merges)) meta.merges = tab.merges;
  if (Array.isArray(tab.validations)) meta.validations = tab.validations;
  if (Array.isArray(tab.protectedRanges)) meta.protectedRanges = tab.protectedRanges;
  return meta;
}

export function countSheetCells(tabs) {
  if (!Array.isArray(tabs)) return 0;
  let total = 0;
  for (const t of tabs) {
    if (t?.cells && typeof t.cells === 'object') {
      total += Object.keys(t.cells).length;
    }
  }
  return total;
}

export function populateSheetYdoc(ydoc, rawTabs, title = null, locale = 'vi') {
  if (!ydoc) return;
  const tabs = Array.isArray(rawTabs) && rawTabs.length > 0
    ? rawTabs
    : [{ id: 'tab-1', name: 'Trang tính 1', cells: {} }];

  const yCells = ydoc.getMap('cells');
  const yTabsMeta = ydoc.getMap('tabsMeta');
  const yMeta = ydoc.getMap('meta');

  ydoc.transact(() => {
    for (const k of Array.from(yCells.keys())) yCells.delete(k);
    for (const k of Array.from(yTabsMeta.keys())) yTabsMeta.delete(k);

    const orderIds = [];
    for (const tab of tabs) {
      const tabId = String(tab.id || `tab-${orderIds.length + 1}`);
      orderIds.push(tabId);
      yTabsMeta.set(tabId, JSON.stringify(extractTabMetadata({ ...tab, id: tabId })));
      const cells = tab.cells && typeof tab.cells === 'object' ? tab.cells : {};
      for (const [coord, cellObj] of Object.entries(cells)) {
        if (!cellObj || typeof cellObj !== 'object') continue;
        yCells.set(`${tabId}:${coord}`, JSON.stringify(cellObj));
      }
    }

    yMeta.set('tabOrder', JSON.stringify(orderIds));
    if (typeof title === 'string') yMeta.set('title', title);
    yMeta.set('locale', normalizeSheetLocale(locale));
  }, 'server-seed');
}

export function extractTabsFromSheetYdoc(ydoc, fallbackTabs = []) {
  if (!ydoc) return null;
  const yCells = ydoc.getMap('cells');
  const yTabsMeta = ydoc.getMap('tabsMeta');
  const yMeta = ydoc.getMap('meta');

  const rawOrder = yMeta.get('tabOrder');
  if (yCells.size === 0 && yTabsMeta.size === 0 && !rawOrder) {
    return null;
  }

  const cellsByTab = {};
  for (const [key, raw] of yCells.entries()) {
    const sep = key.indexOf(':');
    if (sep <= 0) continue;
    const tabId = key.slice(0, sep);
    const coord = key.slice(sep + 1);
    const parsed = typeof raw === 'string' ? parseJson(raw, null) : raw;
    if (!parsed || typeof parsed !== 'object') continue;
    if (!cellsByTab[tabId]) cellsByTab[tabId] = {};
    cellsByTab[tabId][coord] = parsed;
  }

  const metaByTab = {};
  for (const [tabId, raw] of yTabsMeta.entries()) {
    const parsed = typeof raw === 'string' ? parseJson(raw, null) : raw;
    if (parsed && typeof parsed === 'object') {
      metaByTab[tabId] = parsed;
    }
  }

  const fallbackById = {};
  const fallbackOrder = [];
  for (const t of Array.isArray(fallbackTabs) ? fallbackTabs : []) {
    if (!t?.id) continue;
    fallbackById[t.id] = t;
    fallbackOrder.push(t.id);
  }

  const explicitOrder = typeof rawOrder === 'string' ? parseJson(rawOrder, null) : Array.isArray(rawOrder) ? rawOrder : null;
  const seen = new Set();
  const orderedIds = [];

  if (Array.isArray(explicitOrder) && explicitOrder.length > 0) {
    for (const id of explicitOrder) {
      const sid = String(id || '').trim();
      if (sid && !seen.has(sid)) {
        seen.add(sid);
        orderedIds.push(sid);
      }
    }
  } else {
    for (const id of fallbackOrder) {
      if (id && !seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
  }

  for (const id of Object.keys(metaByTab)) {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }
  for (const id of Object.keys(cellsByTab)) {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }

  if (orderedIds.length === 0) return null;

  return orderedIds.map((id) => {
    const base = fallbackById[id] || { id, name: 'Trang tính 1' };
    const meta = metaByTab[id] || {};
    const mergedMeta = extractTabMetadata({ ...base, ...meta, id });
    return {
      ...mergedMeta,
      cells: cellsByTab[id] || base.cells || {},
    };
  });
}

export function mergeSheetMetadataOntoTabs(existingTabs, tabsMeta) {
  const existingById = {};
  for (const t of Array.isArray(existingTabs) ? existingTabs : []) {
    if (t?.id) existingById[String(t.id)] = t;
  }
  if (!Array.isArray(tabsMeta) || tabsMeta.length === 0) {
    return Array.isArray(existingTabs) ? existingTabs : [];
  }
  return tabsMeta.map((meta, idx) => {
    const id = String(meta?.id || `tab-${idx + 1}`);
    const prev = existingById[id];
    const cleanMeta = extractTabMetadata({ ...(prev || {}), ...(meta || {}), id });
    return {
      ...cleanMeta,
      cells: prev?.cells && typeof prev.cells === 'object' ? prev.cells : {},
    };
  });
}

export function maybeCreateSheetSnapshot(
  db,
  { sheetId, orgId = 'org-ekotech', versionNum = 1, title = '', tabsJson = '[]', locale = 'vi', editorId = null, summary = '', force = false },
) {
  if (!db || !sheetId) return null;
  const intervalMs = Math.max(0, Number(process.env.SHEET_SNAPSHOT_INTERVAL_MS || 600_000));
  const latest = db
    .prepare('SELECT id, version_num, title, tabs_json, locale, created_at FROM sheet_snapshots WHERE sheet_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(sheetId);

  if (!force && latest) {
    const elapsedMs = Date.now() - (Date.parse(latest.created_at || '') || 0);
    const unchanged =
      String(latest.tabs_json || '[]') === String(tabsJson || '[]') &&
      String(latest.title || '') === String(title || '') &&
      normalizeSheetLocale(latest.locale) === normalizeSheetLocale(locale);
    if (elapsedMs < intervalMs || unchanged) {
      return null;
    }
  }

  const snapId = `ssnap-${uuid().slice(0, 12)}`;
  const now = new Date().toISOString();
  const nextSnapVer = Number(versionNum || 1);
  const safeLocale = normalizeSheetLocale(locale);
  const safeSummary = String(summary || '').trim() || (force ? 'Lưu mốc bảng tính' : 'Tự động lưu mốc 10 phút');

  db.prepare(
    `INSERT INTO sheet_snapshots (id, sheet_id, org_id, version_num, title, tabs_json, locale, editor_id, summary, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(snapId, sheetId, orgId, nextSnapVer, String(title || ''), String(tabsJson || '[]'), safeLocale, editorId || null, safeSummary, now);

  try {
    db.prepare(
      `DELETE FROM sheet_snapshots
       WHERE sheet_id = ? AND id NOT IN (
         SELECT id FROM sheet_snapshots WHERE sheet_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100
       )`,
    ).run(sheetId, sheetId);
  } catch {}

  return {
    id: snapId,
    sheet_id: sheetId,
    org_id: orgId,
    version_num: nextSnapVer,
    title: String(title || ''),
    locale: safeLocale,
    editor_id: editorId || null,
    summary: safeSummary,
    tab_count: parseJson(tabsJson, []).length,
    cell_count: countSheetCells(parseJson(tabsJson, [])),
    created_at: now,
  };
}

export function encodeFreshSheetYjsState(tabs, title = null, locale = 'vi') {
  const tempDoc = new Y.Doc();
  try {
    populateSheetYdoc(tempDoc, tabs, title, locale);
    return Buffer.from(Y.encodeStateAsUpdate(tempDoc)).toString('base64');
  } finally {
    try {
      tempDoc.destroy();
    } catch {}
  }
}

export function ensureSheetYjsMigrated({ db, sheetRow, serializeSpreadsheet }) {
  if (!db || !sheetRow) return null;
  const orgId = sheetRow.org_id || 'org-ekotech';
  const roomKey = buildSheetRoomKey(orgId, sheetRow.id);
  const existing = db.prepare('SELECT state_b64, reset_epoch FROM collab_yjs_states WHERE room_key = ?').get(roomKey);
  if (existing?.state_b64) {
    return { state_b64: existing.state_b64, reset_epoch: Number(existing.reset_epoch || 1) };
  }
  const serialized = typeof serializeSpreadsheet === 'function' ? serializeSpreadsheet(sheetRow) : sheetRow;
  const tabs = Array.isArray(serialized?.tabs) ? serialized.tabs : parseJson(sheetRow.tabs_json, []);
  const locale = normalizeSheetLocale(serialized?.locale || sheetRow.locale);
  const stateB64 = encodeFreshSheetYjsState(tabs, serialized?.title || sheetRow.title || '', locale);
  db.prepare(
    `INSERT INTO collab_yjs_states (room_key, org_id, room_type, entity_id, state_b64, reset_epoch, updated_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(room_key) DO UPDATE SET state_b64 = excluded.state_b64, updated_at = excluded.updated_at`,
  ).run(roomKey, orgId, 'sheet', sheetRow.id, stateB64, 1, new Date().toISOString());
  return { state_b64: stateB64, reset_epoch: 1 };
}

export function migrateAllLegacySheetsToYjs({ db, serializeSpreadsheet }) {
  if (!db) return 0;
  const missing = db
    .prepare(
      `SELECT s.* FROM spreadsheets s
       WHERE NOT EXISTS (
         SELECT 1 FROM collab_yjs_states c
         WHERE c.room_key = COALESCE(s.org_id, 'org-ekotech') || ':sheet:' || s.id
       )`,
    )
    .all();
  let migrated = 0;
  for (const row of missing) {
    try {
      ensureSheetYjsMigrated({ db, sheetRow: row, serializeSpreadsheet });
      migrated += 1;
    } catch {}
  }
  return migrated;
}

export function projectYjsToSheetRow({ db, room, serializeSpreadsheet, broadcast }) {
  if (!db || !room || room.roomType !== 'sheet' || !room.ydoc) return { changed: false };
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(room.entityId);
  if (!existing || existing.deleted_at) return { changed: false };

  const currentSerialized = typeof serializeSpreadsheet === 'function' ? serializeSpreadsheet(existing) : existing;
  const fallbackTabs = Array.isArray(currentSerialized?.tabs) ? currentSerialized.tabs : parseJson(existing.tabs_json, []);
  const extractedTabs = extractTabsFromSheetYdoc(room.ydoc, fallbackTabs);
  if (!extractedTabs) {
    return {
      changed: false,
      current_version: Number(existing.version || 1),
      updated_at: existing.updated_at,
    };
  }

  const nextTabsJson = JSON.stringify(extractedTabs);
  const prevTabsJson = String(existing.tabs_json || '[]');
  const orgId = existing.org_id || room.orgId || 'org-ekotech';

  if (nextTabsJson === prevTabsJson) {
    maybeCreateSheetSnapshot(db, {
      sheetId: existing.id,
      orgId,
      versionNum: Number(existing.version || 1),
      title: existing.title,
      tabsJson: nextTabsJson,
      locale: normalizeSheetLocale(existing.locale),
      editorId: room.lastEditorId || existing.owner_id || null,
      force: false,
    });
    return {
      changed: false,
      current_version: Number(existing.version || 1),
      updated_at: existing.updated_at,
    };
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE spreadsheets SET tabs_json = ?, updated_at = ? WHERE id = ?').run(
    nextTabsJson,
    now,
    existing.id,
  );

  maybeCreateSheetSnapshot(db, {
    sheetId: existing.id,
    orgId,
    versionNum: Number(existing.version || 1),
    title: existing.title,
    tabsJson: nextTabsJson,
    locale: normalizeSheetLocale(existing.locale),
    editorId: room.lastEditorId || existing.owner_id || null,
    force: false,
  });

  if (typeof broadcast === 'function') {
    const updatedRow = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(existing.id);
    if (updatedRow) {
      broadcast(
        'sheet:updated',
        typeof serializeSpreadsheet === 'function' ? serializeSpreadsheet(updatedRow) : updatedRow,
        null,
        { orgId },
      );
    }
  }

  return {
    changed: true,
    current_version: Number(existing.version || 1),
    updated_at: now,
  };
}
