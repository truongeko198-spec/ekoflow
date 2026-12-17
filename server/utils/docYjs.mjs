import * as Y from 'yjs';
import { v4 as uuid } from 'uuid';
import { parseJson } from '../db.mjs';

export function buildDocRoomKey(orgId, docId) {
  return `${orgId || 'org-ekotech'}:doc:${String(docId || '').trim()}`;
}

export function normalizeDocBlocks(rawBlocks) {
  const arr = Array.isArray(rawBlocks) ? rawBlocks : [];
  if (arr.length === 0) return [{ id: 'b0', type: 'p', text: '' }];
  return arr.map((b, idx) => {
    const obj = b && typeof b === 'object' ? { ...b } : { type: 'p', text: String(b ?? '') };
    obj.id = String(obj.id || `b-${idx}-${uuid().slice(0, 4)}`);
    obj.type = String(obj.type || 'p');
    obj.text = obj.text !== undefined && obj.text !== null ? String(obj.text) : '';
    return obj;
  });
}

export function populateYdocFromBlocks(ydoc, rawBlocks, _title = null) {
  if (!ydoc) return;
  const blocks = normalizeDocBlocks(rawBlocks);
  const yBlocks = ydoc.getMap('blocks');
  const yBlockTexts = ydoc.getMap('blockTexts');
  const yOrder = ydoc.getArray('order');

  ydoc.transact(() => {
    for (const k of Array.from(yBlocks.keys())) yBlocks.delete(k);
    for (const k of Array.from(yBlockTexts.keys())) yBlockTexts.delete(k);
    if (yOrder.length > 0) yOrder.delete(0, yOrder.length);

    const orderIds = [];
    for (const b of blocks) {
      const yt = new Y.Text();
      if (b.text) yt.insert(0, b.text);
      yBlockTexts.set(b.id, yt);
      yBlocks.set(b.id, JSON.stringify(b));
      orderIds.push(b.id);
    }
    if (orderIds.length > 0) yOrder.insert(0, orderIds);
  }, 'server-seed');
}

export function extractBlocksFromYdoc(ydoc) {
  if (!ydoc) return null;
  const yBlocks = ydoc.getMap('blocks');
  const yBlockTexts = ydoc.getMap('blockTexts');
  const yOrder = ydoc.getArray('order');

  if (yOrder.length === 0 && yBlocks.size === 0 && yBlockTexts.size === 0) {
    return null;
  }

  const orderedIds = yOrder.length > 0 ? yOrder.toArray().map(String) : Array.from(yBlocks.keys()).map(String);
  const seen = new Set();
  const blocks = [];

  for (const bid of orderedIds) {
    if (!bid || seen.has(bid)) continue;
    seen.add(bid);
    const raw = yBlocks.get(bid);
    let parsed = null;
    if (typeof raw === 'string') {
      parsed = parseJson(raw, null);
    } else if (raw && typeof raw === 'object') {
      parsed = { ...raw };
    }
    const yt = yBlockTexts.get(bid);
    const textVal = yt instanceof Y.Text ? yt.toString() : yt !== undefined ? String(yt) : parsed?.text ?? '';
    if (!parsed && !yt) continue;
    const normalizedText = String(textVal);
    const blk = {
      ...(parsed || { id: bid, type: 'p' }),
      id: bid,
      type: String(parsed?.type || 'p'),
      text: normalizedText,
    };
    if (Array.isArray(blk.runs)) {
      const joined = blk.runs.map((r) => String(r?.text ?? '')).join('');
      if (joined !== normalizedText || blk.runs.length === 0) {
        delete blk.runs;
      }
    }
    blocks.push(blk);
  }

  return blocks.length > 0 ? blocks : null;
}

export function encodeFreshDocYjsState(rawBlocks, title = null) {
  const tempDoc = new Y.Doc();
  try {
    populateYdocFromBlocks(tempDoc, rawBlocks, title);
    return Buffer.from(Y.encodeStateAsUpdate(tempDoc)).toString('base64');
  } finally {
    try {
      tempDoc.destroy();
    } catch {}
  }
}

export function ensureDocYjsMigrated({ db, docRow, serializeDoc }) {
  if (!db || !docRow) return null;
  const orgId = docRow.org_id || 'org-ekotech';
  const roomKey = buildDocRoomKey(orgId, docRow.id);
  const existing = db.prepare('SELECT state_b64, reset_epoch FROM collab_yjs_states WHERE room_key = ?').get(roomKey);
  if (existing?.state_b64) {
    return { state_b64: existing.state_b64, reset_epoch: Number(existing.reset_epoch || 1) };
  }
  const serialized = typeof serializeDoc === 'function' ? serializeDoc(docRow) : docRow;
  const blocks = Array.isArray(serialized?.blocks) ? serialized.blocks : parseJson(serialized?.blocks_json, []);
  const stateB64 = encodeFreshDocYjsState(blocks, serialized?.title || docRow.title || '');
  db.prepare(
    `INSERT INTO collab_yjs_states (room_key, org_id, room_type, entity_id, state_b64, reset_epoch, updated_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(room_key) DO UPDATE SET state_b64 = excluded.state_b64, updated_at = excluded.updated_at`,
  ).run(roomKey, orgId, 'doc', docRow.id, stateB64, 1, new Date().toISOString());
  return { state_b64: stateB64, reset_epoch: 1 };
}

export function migrateAllLegacyDocsToYjs({ db, serializeDoc }) {
  if (!db) return 0;
  const missing = db
    .prepare(
      `SELECT d.* FROM docs d
       WHERE d.deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM collab_yjs_states s
           WHERE s.room_key = COALESCE(d.org_id, 'org-ekotech') || ':doc:' || d.id
         )`,
    )
    .all();
  let migrated = 0;
  for (const row of missing) {
    try {
      ensureDocYjsMigrated({ db, docRow: row, serializeDoc });
      migrated += 1;
    } catch {}
  }
  return migrated;
}

export function projectYjsToDocRow({ db, room, serializeDoc, encryptField, broadcast, docBroadcastMeta }) {
  if (!db || !room || room.roomType !== 'doc' || !room.ydoc) return { changed: false };
  const extracted = extractBlocksFromYdoc(room.ydoc);
  if (!extracted) return { changed: false };

  const existing = db.prepare('SELECT * FROM docs WHERE id = ? AND deleted_at IS NULL').get(room.entityId);
  if (!existing) return { changed: false };

  const orgId = existing.org_id || room.orgId || 'org-ekotech';
  const decrypted = typeof serializeDoc === 'function' ? serializeDoc(existing) : existing;
  const prevPlainJson = decrypted?.blocks_json || existing.blocks_json || '[]';
  const nextPlainJson = JSON.stringify(extracted);

  const metaTitle = room.ydoc.getMap('meta')?.get('title');
  const nextTitle = typeof metaTitle === 'string' && metaTitle.trim() ? metaTitle : existing.title;

  if (prevPlainJson === nextPlainJson && nextTitle === existing.title) {
    return {
      changed: false,
      current_version: Number(existing.current_version || 1),
      updated_at: existing.updated_at,
    };
  }

  const storedBlocksJson =
    process.env.EKOFLOW_FIELD_ENCRYPTION === '1' && typeof encryptField === 'function'
      ? encryptField(nextPlainJson, { db, orgId, aad: `doc:${existing.id}` })
      : nextPlainJson;

  const now = new Date().toISOString();
  const nextVer = Number(existing.current_version || 1) + 1;
  db.prepare('UPDATE docs SET title = ?, blocks_json = ?, current_version = ?, updated_at = ? WHERE id = ?').run(
    nextTitle,
    storedBlocksJson,
    nextVer,
    now,
    existing.id,
  );

  // Periodic checkpoint revision (at most every 120s from Yjs debounce)
  const latestRev = db
    .prepare('SELECT id, created_at FROM doc_revisions WHERE doc_id = ? ORDER BY version_num DESC LIMIT 1')
    .get(existing.id);
  const lastRevMs = latestRev?.created_at ? Date.parse(latestRev.created_at) : 0;
  if (!latestRev || Date.now() - lastRevMs >= 120_000) {
    const editorId = room.lastEditorId || existing.author_id || 'u-minhanh';
    db.prepare(
      'INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(`rev-${uuid().slice(0, 8)}`, existing.id, nextVer, nextTitle, nextPlainJson, editorId, `Tự động lưu v${nextVer}`, now);
  }

  const rawUpdated = db.prepare('SELECT * FROM docs WHERE id = ?').get(existing.id);
  const serialized = typeof serializeDoc === 'function' ? serializeDoc(rawUpdated) : rawUpdated;
  if (typeof broadcast === 'function' && typeof docBroadcastMeta === 'function') {
    broadcast('doc:updated', docBroadcastMeta(serialized), null, { orgId, docRow: rawUpdated });
  }
  return { changed: true, current_version: nextVer, updated_at: now };
}
