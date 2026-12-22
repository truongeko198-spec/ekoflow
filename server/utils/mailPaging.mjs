const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const LABEL_FN = 'mail_label_key';
const registered = new WeakSet();

const ACCOUNT_EXPR = "COALESCE(NULLIF(account_id, ''), NULLIF(sender_account_id, ''))";
const SNOOZED_EXPR = "COALESCE(snoozed_until, '') > ?";
const LABELS_SRC = "json_each(CASE WHEN json_valid(labels_json) THEN labels_json ELSE '[]' END)";

function ensureFunctions(db) {
  if (registered.has(db)) return;
  db.function(LABEL_FN, { deterministic: true }, (v) => String(v ?? '').trim().toLowerCase());
  registered.add(db);
}

export function encodeMailCursor(row) {
  return Buffer.from(JSON.stringify([row.is_pinned ? 1 : 0, row.created_at, row.id])).toString('base64url');
}

export function decodeMailCursor(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length !== 3) return null;
    const [pinned, createdAt, id] = v;
    if ((pinned !== 0 && pinned !== 1) || typeof createdAt !== 'string' || typeof id !== 'string' || !id) return null;
    return { pinned, createdAt, id };
  } catch {
    return null;
  }
}

export function mailPageLimit(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, n);
}

function scopeClause(orgId, userId) {
  const orgSql = orgId === 'org-ekotech' ? '(org_id = ? OR org_id IS NULL)' : 'org_id = ?';
  return { sql: `${orgSql} AND owner_user_id IN (?, 'all')`, params: [orgId, userId] };
}

function accountClause(accountId) {
  if (accountId === 'internal') return { sql: `${ACCOUNT_EXPR} IS NULL`, params: [] };
  if (accountId) return { sql: `${ACCOUNT_EXPR} = ?`, params: [accountId] };
  return null;
}

function labelClause(label) {
  return {
    sql: `folder != 'trash' AND EXISTS (SELECT 1 FROM ${LABELS_SRC} WHERE ${LABEL_FN}(value) = ?)`,
    params: [label.trim().toLowerCase()],
  };
}

function folderClause(folder, nowIso) {
  if (!folder) return null;
  if (folder === 'starred') return { sql: "is_starred = 1 AND folder NOT IN ('trash', 'spam')", params: [] };
  if (folder === 'snoozed') return { sql: `${SNOOZED_EXPR} AND folder != 'trash'`, params: [nowIso] };
  if (folder === 'inbox') return { sql: `folder = 'inbox' AND NOT (${SNOOZED_EXPR})`, params: [nowIso] };
  if (folder.startsWith('custom:')) return { sql: "custom_folder_id = ? AND folder != 'trash'", params: [folder.slice(7)] };
  if (folder.startsWith('label:')) return labelClause(folder.slice(6));
  return { sql: 'folder = ?', params: [folder] };
}

function filterClause(filter) {
  if (filter === 'unread') return { sql: 'is_read = 0', params: [] };
  if (filter === 'flagged') return { sql: 'is_starred = 1', params: [] };
  if (filter === 'high') return { sql: "priority = 'high'", params: [] };
  if (filter === 'attachments') {
    return {
      sql: "((CASE WHEN json_valid(cloud_files_json) THEN json_array_length(cloud_files_json) ELSE 0 END) > 0 OR COALESCE(ics_raw, '') != '')",
      params: [],
    };
  }
  return null;
}

function combine(parts) {
  const list = parts.filter(Boolean);
  return { sql: list.map((p) => `(${p.sql})`).join(' AND '), params: list.flatMap((p) => p.params) };
}

// Keyset page ordered by (is_pinned DESC, created_at DESC, id DESC).
export function pageMailRows(db, { orgId, userId, folder = '', label = '', filter = '', accountId = '', limit, before, nowIso }) {
  ensureFunctions(db);
  const size = mailPageLimit(limit);
  const parts = [
    scopeClause(orgId, userId),
    accountClause(accountId),
    folderClause(folder, nowIso),
    label ? labelClause(label) : null,
    filterClause(filter),
  ];
  if (before) {
    parts.push({
      sql: 'is_pinned < ? OR (is_pinned = ? AND (created_at < ? OR (created_at = ? AND id < ?)))',
      params: [before.pinned, before.pinned, before.createdAt, before.createdAt, before.id],
    });
  }
  const where = combine(parts);
  const rows = db
    .prepare(`SELECT * FROM emails WHERE ${where.sql} ORDER BY is_pinned DESC, created_at DESC, id DESC LIMIT ?`)
    .all(...where.params, size + 1);
  const hasMore = rows.length > size;
  const page = hasMore ? rows.slice(0, size) : rows;
  return { rows: page, nextCursor: hasMore ? encodeMailCursor(page[page.length - 1]) : null };
}

export function computeMailCounts(db, { orgId, userId, accountId = '', nowIso }) {
  ensureFunctions(db);
  const scope = scopeClause(orgId, userId);
  const scoped = combine([scope, accountClause(accountId)]);
  const snz = `(${SNOOZED_EXPR})`;
  const agg = db
    .prepare(
      `SELECT
        COALESCE(SUM(folder = 'inbox' AND NOT ${snz}), 0) AS inbox,
        COALESCE(SUM(folder = 'inbox' AND NOT ${snz} AND is_read = 0), 0) AS unread,
        COALESCE(SUM(is_starred = 1 AND folder NOT IN ('trash', 'spam')), 0) AS starred,
        COALESCE(SUM(is_pinned = 1 AND folder NOT IN ('trash', 'spam')), 0) AS pinned,
        COALESCE(SUM(${snz} AND folder != 'trash'), 0) AS snoozed,
        COALESCE(SUM(folder = 'outbox'), 0) AS outbox,
        COALESCE(SUM(folder = 'sent'), 0) AS sent,
        COALESCE(SUM(folder = 'drafts'), 0) AS drafts,
        COALESCE(SUM(folder = 'scheduled'), 0) AS scheduled,
        COALESCE(SUM(folder = 'archive'), 0) AS archive,
        COALESCE(SUM(folder = 'trash'), 0) AS trash,
        COALESCE(SUM(folder = 'spam'), 0) AS spam
      FROM emails WHERE ${scoped.sql}`,
    )
    .get(nowIso, nowIso, nowIso, ...scoped.params);

  const custom = {};
  for (const r of db
    .prepare(
      `SELECT custom_folder_id AS fid, COUNT(*) AS c FROM emails
       WHERE ${scope.sql} AND COALESCE(custom_folder_id, '') != '' AND folder != 'trash' GROUP BY custom_folder_id`,
    )
    .all(...scope.params)) {
    custom[r.fid] = r.c;
  }

  const labels = {};
  for (const r of db
    .prepare(
      `SELECT j.value AS lbl, COUNT(*) AS c FROM emails, ${LABELS_SRC} AS j
       WHERE ${scope.sql} AND folder != 'trash' GROUP BY j.value`,
    )
    .all(...scope.params)) {
    const key = String(r.lbl || '').trim();
    if (key) labels[key] = (labels[key] || 0) + r.c;
  }

  const byAccount = { internal: 0 };
  for (const r of db
    .prepare(
      `SELECT COALESCE(${ACCOUNT_EXPR}, 'internal') AS aid, COUNT(*) AS c FROM emails
       WHERE ${scope.sql} AND folder = 'inbox' AND NOT ${snz} AND is_read = 0 GROUP BY aid`,
    )
    .all(...scope.params, nowIso)) {
    byAccount[r.aid] = (byAccount[r.aid] || 0) + r.c;
  }

  const n = (v) => Number(v) || 0;
  return {
    inbox: n(agg.inbox),
    unread: n(agg.unread),
    starred: n(agg.starred),
    pinned: n(agg.pinned),
    snoozed: n(agg.snoozed),
    outbox: n(agg.outbox),
    sent: n(agg.sent),
    drafts: n(agg.drafts),
    scheduled: n(agg.scheduled),
    archive: n(agg.archive),
    trash: n(agg.trash),
    spam: n(agg.spam),
    custom,
    labels,
    by_account: byAccount,
  };
}
