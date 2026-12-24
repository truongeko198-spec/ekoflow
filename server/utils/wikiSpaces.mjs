// Wiki spaces: a set of pages with its own members. Space roles decide page access, and a
// page marked private or restricted stays closed for its whole subtree.
import { hasPermission } from '../auth.mjs';
import { adminPrivateLevel, isPrivateVisibility } from './adminPrivateAccess.mjs';

export const SPACE_ROLES = ['view', 'edit', 'admin'];
const ROLE_RANK = { view: 1, edit: 2, admin: 3 };
const MAX_DEPTH = 32;

export function higherRole(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return ROLE_RANK[b] > ROLE_RANK[a] ? b : a;
}

export function getWikiSpace(db, id) {
  return id ? db.prepare('SELECT * FROM wiki_spaces WHERE id = ?').get(String(id)) || null : null;
}

function memberRole(db, spaceId, user) {
  const rows = db.prepare('SELECT subject_type, subject_id, role FROM wiki_space_members WHERE space_id = ?').all(spaceId);
  if (!rows.length) return null;
  const groupIds = rows.some((r) => r.subject_type === 'group')
    ? new Set(db.prepare('SELECT group_id FROM user_group_members WHERE user_id = ?').all(user.id).map((g) => g.group_id))
    : new Set();
  let best = null;
  for (const r of rows) {
    const match =
      (r.subject_type === 'user' && r.subject_id === user.id) ||
      (r.subject_type === 'department' && r.subject_id && r.subject_id === user.department_id) ||
      (r.subject_type === 'group' && groupIds.has(r.subject_id));
    if (match) best = higherRole(best, r.role);
  }
  return best;
}

/** The user's role in a space: 'admin' | 'edit' | 'view' | null. */
export function wikiSpaceRole(db, space, user) {
  if (!space || !user) return null;
  if ((space.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return null;
  const granted = memberRole(db, space.id, user);
  const isPrivate = space.visibility === 'private';
  if (hasPermission(db, user, '*')) {
    if (!isPrivate) return 'admin';
    return higherRole(granted, adminPrivateLevel() === 'edit' ? 'edit' : 'view');
  }
  if (isPrivate || user.role_key === 'guest') return granted;
  return higherRole(granted, space.default_access === 'edit' ? 'edit' : 'view');
}

/** True when the page or one of its ancestors is private or restricted. */
export function wikiPageRestricted(db, doc) {
  let current = doc;
  for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
    if (isPrivateVisibility(current.visibility)) return true;
    if (!current.parent_id) return false;
    current = db.prepare('SELECT id, parent_id, visibility, wiki_space_id FROM docs WHERE id = ? AND deleted_at IS NULL').get(current.parent_id);
    if (current && current.wiki_space_id !== doc.wiki_space_id) return false;
  }
  return false;
}

/** Why a page may not sit under `parentId`, or null when it may. */
export function wikiParentError(db, doc, parentId) {
  if (!parentId) return null;
  if (parentId === doc.id) return 'Trang không thể nằm dưới chính nó';
  const parent = db.prepare('SELECT id, parent_id, wiki_space_id, org_id FROM docs WHERE id = ? AND deleted_at IS NULL').get(parentId);
  if (!parent || (parent.org_id || 'org-ekotech') !== (doc.org_id || 'org-ekotech')) return 'Không tìm thấy trang cha';
  if ((parent.wiki_space_id || null) !== (doc.wiki_space_id || null)) return 'Trang cha phải thuộc cùng không gian';
  let current = parent;
  for (let depth = 0; current?.parent_id && depth < MAX_DEPTH; depth++) {
    if (current.parent_id === doc.id) return 'Không thể chuyển trang vào trang con của nó';
    current = db.prepare('SELECT id, parent_id FROM docs WHERE id = ?').get(current.parent_id);
  }
  return null;
}
