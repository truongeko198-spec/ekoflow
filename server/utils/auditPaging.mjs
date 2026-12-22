import { parseJson } from '../db.mjs';

const SCAN_LIMIT = 5000;

export function encodeAuditCursor(row) {
  return Buffer.from(`${row.created_at}|${row.id}`).toString('base64url');
}

export function decodeAuditCursor(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const cut = text.lastIndexOf('|');
  if (cut <= 0 || cut === text.length - 1) return null;
  return { created_at: text.slice(0, cut), id: text.slice(cut + 1) };
}

// Keyset page over audit_logs ordered by (created_at DESC, id DESC).
// Filters run in JS to keep the existing matching semantics; scanning stops after
// SCAN_LIMIT rows and returns a cursor so callers can continue.
export function pageAuditLogs(db, orgId, opts = {}) {
  const maxLimit = Number(opts.maxLimit) || 200;
  const limit = Math.min(maxLimit, Math.max(1, parseInt(opts.limit, 10) || Number(opts.defaultLimit) || 100));
  const q = String(opts.q || '').trim().toLowerCase();
  const actionFilter = String(opts.action || '').trim().toLowerCase();
  const matches = (r) => {
    if (actionFilter && !String(r.action || '').toLowerCase().includes(actionFilter)) return false;
    if (!q) return true;
    return (
      String(r.action || '').toLowerCase().includes(q) ||
      String(r.target_type || '').toLowerCase().includes(q) ||
      JSON.stringify(r.detail || {}).toLowerCase().includes(q)
    );
  };
  const firstStmt = db.prepare('SELECT * FROM audit_logs WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT ?');
  const nextStmt = db.prepare(
    'SELECT * FROM audit_logs WHERE org_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?',
  );
  const batchSize = q || actionFilter ? Math.max(limit * 2, 200) : limit + 1;
  let cursor = decodeAuditCursor(opts.before);
  const items = [];
  let lastScanned = null;
  let scanned = 0;
  let exhausted = false;
  while (items.length < limit && scanned < SCAN_LIMIT) {
    const batch = cursor
      ? nextStmt.all(orgId, cursor.created_at, cursor.created_at, cursor.id, batchSize)
      : firstStmt.all(orgId, batchSize);
    if (!batch.length) {
      exhausted = true;
      break;
    }
    let stoppedEarly = false;
    for (let i = 0; i < batch.length; i += 1) {
      const row = batch[i];
      lastScanned = row;
      scanned += 1;
      const item = { ...row, detail: parseJson(row.detail_json, {}) };
      if (!matches(item)) continue;
      items.push(item);
      if (items.length >= limit) {
        stoppedEarly = i < batch.length - 1;
        break;
      }
    }
    if (!stoppedEarly && batch.length < batchSize) {
      exhausted = true;
      break;
    }
    cursor = { created_at: lastScanned.created_at, id: lastScanned.id };
  }
  return { items, next_cursor: exhausted || !lastScanned ? null : encodeAuditCursor(lastScanned) };
}
