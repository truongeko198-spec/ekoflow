// Admin access to other people's private / restricted Docs and Sheets.
//
// Admins ('*' permission) used to get silent edit rights on every private doc
// and sheet. Now:
//   - by default they only get read access (EKOFLOW_ADMIN_PRIVATE_ACCESS=edit
//     restores edit), and
//   - every time an admin opens, lists or edits such an item without an
//     explicit grant, an audit log entry is written (throttled), and the owner
//     is notified when an admin edits.
import { hasPermission, writeAudit } from '../auth.mjs';

const PRIVATE = new Set(['private', 'restricted']);
const VIEW_THROTTLE_MS = 60 * 60 * 1000;
const EDIT_THROTTLE_MS = 10 * 60 * 1000;
const lastLogged = new Map();

export function isPrivateVisibility(visibility) {
  return PRIVATE.has(visibility || 'org');
}

/** Level an admin gets on someone else's private item when no grant exists. */
export function adminPrivateLevel() {
  return String(process.env.EKOFLOW_ADMIN_PRIVATE_ACCESS || '').toLowerCase() === 'edit' ? 'edit' : 'view';
}

function ownerOf(kind, row) {
  return kind === 'doc' ? row.author_id : row.owner_id;
}

function explicitGrant(db, kind, row, user) {
  const table = kind === 'doc' ? 'doc_permissions' : 'sheet_permissions';
  const col = kind === 'doc' ? 'doc_id' : 'sheet_id';
  let perms = [];
  try {
    perms = db.prepare(`SELECT subject_type, subject_id FROM ${table} WHERE ${col} = ?`).all(row.id);
  } catch {
    return false; // table not present (sheets without per-person grants)
  }
  if (!perms.length) return false;
  let groupIds = null;
  return perms.some((p) => {
    if (p.subject_type === 'user') return p.subject_id === user.id;
    if (p.subject_type === 'department') return Boolean(p.subject_id) && p.subject_id === user.department_id;
    if (p.subject_type === 'group') {
      if (!groupIds) groupIds = db.prepare('SELECT group_id FROM user_group_members WHERE user_id = ?').all(user.id).map((g) => g.group_id);
      return groupIds.includes(p.subject_id);
    }
    return false;
  });
}

/** True when the user only reaches this item because they are an admin. */
export function isAdminPrivateOverride(db, kind, row, user) {
  if (!row || !user) return false;
  if (!isPrivateVisibility(row.visibility)) return false;
  if (ownerOf(kind, row) === user.id) return false;
  if (!hasPermission(db, user, '*')) return false;
  return !explicitGrant(db, kind, row, user);
}

function throttled(key, ms) {
  const now = Date.now();
  const prev = lastLogged.get(key);
  if (prev && now - prev < ms) return true;
  lastLogged.set(key, now);
  if (lastLogged.size > 5000) {
    for (const [k, t] of lastLogged) if (now - t > EDIT_THROTTLE_MS && now - t > VIEW_THROTTLE_MS) lastLogged.delete(k);
  }
  return false;
}

/**
 * Record an admin opening ('view'), changing ('edit') or re-sharing ('share') someone else's private
 * doc/sheet. No-op unless isAdminPrivateOverride. Returns true when an entry
 * was written.
 */
export function recordAdminPrivateAccess(db, { kind, row, user, mode = 'view', via = 'api', notify = null }) {
  if (!isAdminPrivateOverride(db, kind, row, user)) return false;
  const key = `${user.id}|${kind}|${row.id}|${mode}`;
  if (throttled(key, mode === 'view' ? VIEW_THROTTLE_MS : EDIT_THROTTLE_MS)) return false;
  writeAudit(db, {
    actor_id: user.id,
    org_id: row.org_id || 'org-ekotech',
    action: `${kind}.admin_private_${mode}`,
    target_type: kind === 'doc' ? 'doc' : 'spreadsheet',
    target_id: row.id,
    detail: { title: row.title || '', owner_id: ownerOf(kind, row) || null, visibility: row.visibility || 'org', via },
  });
  const ownerId = ownerOf(kind, row);
  if (mode !== 'view' && ownerId && typeof notify === 'function') {
    const what = kind === 'doc' ? 'tài liệu' : 'bảng tính';
    const title = mode === 'share'
      ? `Quản trị viên đã đổi quyền chia sẻ ${what} riêng tư của bạn`
      : `Quản trị viên đã chỉnh sửa ${what} riêng tư của bạn`;
    const body = mode === 'share'
      ? `${user.name || 'Quản trị viên'} đã đổi quyền chia sẻ của "${row.title || ''}".`
      : `${user.name || 'Quản trị viên'} đã chỉnh sửa "${row.title || ''}".`;
    try {
      notify({
        user_id: ownerId,
        org_id: row.org_id || 'org-ekotech',
        title,
        body,
        kind,
        id: row.id,
      });
    } catch {
      // notification is best effort
    }
  }
  return true;
}

/** One audit row per admin per hour for private items that showed up in a list. */
export function recordAdminPrivateListing(db, { kind, rows, user }) {
  if (!user || !Array.isArray(rows) || !rows.length) return false;
  if (!hasPermission(db, user, '*')) return false;
  const hits = rows.filter((r) => isAdminPrivateOverride(db, kind, r, user));
  if (!hits.length) return false;
  if (throttled(`${user.id}|${kind}|list`, VIEW_THROTTLE_MS)) return false;
  writeAudit(db, {
    actor_id: user.id,
    org_id: hits[0].org_id || 'org-ekotech',
    action: `${kind}.admin_private_list`,
    target_type: kind === 'doc' ? 'doc' : 'spreadsheet',
    target_id: null,
    detail: { count: hits.length, ids: hits.slice(0, 50).map((r) => r.id) },
  });
  return true;
}

/** Test helper. */
export function _resetAdminPrivateAccessThrottle() {
  lastLogged.clear();
}
