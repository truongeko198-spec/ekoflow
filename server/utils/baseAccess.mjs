// Who may open or change an EkoBase table.
//
// Levels: 'owner' (creator: edit + sharing), 'edit', 'view', or null (hidden).
// - A table with visibility 'org' is open to the whole company at its org_access level
//   ('edit' by default, which is how every table behaved before sharing existed).
// - A 'restricted' table is open only to its owner and the people added to it.
// - Guests (CTV/KOC) only see tables they were added to, whatever the visibility.
// - Company admins manage every shared table, and can read restricted ones.
import { hasPermission } from '../auth.mjs';

const RANK = { view: 1, edit: 2, owner: 3 };

export function baseAccessLevel(db, table, user) {
  if (!table || !user) return null;
  if ((table.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return null;
  if (table.owner_id === user.id) return 'owner';
  const member = db.prepare('SELECT access_level FROM base_table_members WHERE table_id = ? AND user_id = ?').get(table.id, user.id);
  const granted = member ? (member.access_level === 'edit' ? 'edit' : 'view') : null;
  if (user.role_key === 'guest') return granted;
  const isAdmin = hasPermission(db, user, '*');
  if ((table.visibility || 'org') === 'restricted') {
    if (isAdmin) return granted === 'edit' ? 'edit' : 'view';
    return granted;
  }
  if (isAdmin) return 'edit';
  const orgDefault = table.org_access === 'view' ? 'view' : 'edit';
  return granted && RANK[granted] > RANK[orgDefault] ? granted : orgDefault;
}

export function canViewBase(db, table, user) {
  return Boolean(baseAccessLevel(db, table, user));
}

export function canEditBase(db, table, user) {
  const lvl = baseAccessLevel(db, table, user);
  return lvl === 'edit' || lvl === 'owner';
}

// Owner and company admins change sharing settings.
export function canManageBase(db, table, user) {
  if (!table || !user || user.role_key === 'guest') return false;
  if ((table.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return false;
  return table.owner_id === user.id || hasPermission(db, user, '*');
}

export const BASE_VIEW_ERROR = 'Không tìm thấy bảng Base';
export const BASE_EDIT_ERROR = 'Bạn chỉ có quyền xem bảng Base này';
