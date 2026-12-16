import { hasPermission } from '../auth.mjs';
import { adjustChunkRefs, runGarbageCollect } from '../cloud.mjs';
import { parseJson } from '../db.mjs';

export const CLOUD_TRASH_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;

function collectUserDeptIds(db, user, orgId) {
  const deptIds = new Set();
  if (user?.department) deptIds.add(String(user.department).trim());
  try {
    const deptRow = db
      .prepare("SELECT id, name FROM departments WHERE COALESCE(org_id, 'org-ekotech') = ? AND lower(name) = lower(?)")
      .get(orgId, String(user?.department || '').trim());
    if (deptRow) {
      deptIds.add(deptRow.id);
      deptIds.add(deptRow.name);
    }
  } catch {}
  return Array.from(deptIds).filter(Boolean);
}

function queryGrantedLevel(db, orgId, resourceType, resourceIds, user, deptKeys) {
  if (!resourceIds.length || !user?.id) return null;
  const placeholders = resourceIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT target_type, target_id, permission
       FROM cloud_permissions
       WHERE COALESCE(org_id, 'org-ekotech') = ?
         AND resource_type = ?
         AND resource_id IN (${placeholders})`,
    )
    .all(orgId, resourceType, ...resourceIds);

  let best = null;
  for (const r of rows) {
    const matchesUser = r.target_type === 'user' && r.target_id === user.id;
    const matchesDept = r.target_type === 'department' && deptKeys.some((d) => d.toLowerCase() === String(r.target_id || '').toLowerCase());
    if (!matchesUser && !matchesDept) continue;
    if (r.permission === 'edit') return 'edit';
    if (r.permission === 'view') best = 'view';
  }
  return best;
}

export function getFolderAncestors(db, startFolderId, orgId) {
  const ids = [];
  const seen = new Set();
  let cur = startFolderId;
  for (let hop = 0; hop < 20 && cur && cur !== 'fld-root' && !seen.has(cur); hop++) {
    seen.add(cur);
    const fld = db
      .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(cur, orgId);
    if (!fld) break;
    ids.push(fld);
    cur = fld.parent_id;
  }
  return ids;
}

export function cloudFolderAccessLevel(db, folder, user, orgId = 'org-ekotech') {
  if (!folder || !user) return null;
  if ((folder.org_id || 'org-ekotech') !== orgId) return null;
  if (folder.owner_id === user.id || hasPermission(db, user, '*')) return 'edit';

  const ancestors = folder.id === 'fld-root' ? [] : getFolderAncestors(db, folder.id, orgId);
  const deptKeys = collectUserDeptIds(db, user, orgId);
  const granted = queryGrantedLevel(
    db,
    orgId,
    'folder',
    ancestors.map((a) => a.id),
    user,
    deptKeys,
  );
  if (granted) return granted;

  if (user.role_key === 'guest') {
    return folder.visibility === 'guest' ? 'view' : null;
  }
  if (
    folder.visibility === 'private' ||
    folder.visibility === 'restricted' ||
    ancestors.some((a) => a.visibility === 'private' || a.visibility === 'restricted')
  ) {
    return null;
  }
  return 'view';
}

export function cloudFileAccessLevel(db, file, user, orgId = 'org-ekotech') {
  if (!file || !user) return null;
  if ((file.org_id || 'org-ekotech') !== orgId) return null;
  if (file.owner_id === user.id || hasPermission(db, user, '*')) return 'edit';

  const deptKeys = collectUserDeptIds(db, user, orgId);
  const fileGrant = queryGrantedLevel(db, orgId, 'file', [file.id], user, deptKeys);
  const ancestors = file.folder_id && file.folder_id !== 'fld-root' ? getFolderAncestors(db, file.folder_id, orgId) : [];
  const folderGrant = queryGrantedLevel(
    db,
    orgId,
    'folder',
    ancestors.map((a) => a.id),
    user,
    deptKeys,
  );

  if (fileGrant === 'edit' || folderGrant === 'edit') return 'edit';
  if (fileGrant === 'view' || folderGrant === 'view') return 'view';

  if (user.role_key === 'guest') {
    return file.visibility === 'guest' ? 'view' : null;
  }
  if (
    file.visibility === 'private' ||
    file.visibility === 'restricted' ||
    ancestors.some((a) => a.visibility === 'private' || a.visibility === 'restricted')
  ) {
    return null;
  }
  return 'view';
}

export function isFolderDescendant(db, candidateParentId, folderId, orgId = 'org-ekotech') {
  if (!candidateParentId || candidateParentId === 'fld-root') return false;
  if (candidateParentId === folderId) return true;
  const ancestors = getFolderAncestors(db, candidateParentId, orgId);
  return ancestors.some((a) => a.id === folderId);
}

export function collectSubfolderTreeIds(db, rootFolderId, orgId = 'org-ekotech') {
  const all = db
    .prepare("SELECT id, parent_id FROM cloud_folders WHERE COALESCE(org_id, 'org-ekotech') = ?")
    .all(orgId);
  const byParent = new Map();
  for (const r of all) {
    const p = r.parent_id || 'fld-root';
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(r.id);
  }
  const result = [];
  const seen = new Set();
  const queue = [rootFolderId];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || cur === 'fld-root' || seen.has(cur)) continue;
    seen.add(cur);
    result.push(cur);
    for (const child of byParent.get(cur) || []) {
      queue.push(child);
    }
  }
  return result;
}

export function purgeExpiredCloudTrash(db, { orgId = null, nowMs = Date.now(), retentionDays = CLOUD_TRASH_RETENTION_DAYS } = {}) {
  const cutoffIso = new Date(nowMs - retentionDays * DAY_MS).toISOString();
  const query = orgId
    ? "SELECT * FROM cloud_files WHERE trashed = 1 AND COALESCE(org_id, 'org-ekotech') = ? AND trashed_at IS NOT NULL AND trashed_at <= ?"
    : 'SELECT * FROM cloud_files WHERE trashed = 1 AND trashed_at IS NOT NULL AND trashed_at <= ?';
  const expiredRows = orgId ? db.prepare(query).all(orgId, cutoffIso) : db.prepare(query).all(cutoffIso);
  if (expiredRows.length === 0) return { purged_count: 0, freed_chunks: 0 };

  for (const file of expiredRows) {
    const versions = db.prepare('SELECT chunk_hashes_json FROM cloud_file_versions WHERE file_id = ?').all(file.id);
    for (const v of versions) {
      adjustChunkRefs(db, parseJson(v.chunk_hashes_json, []), -1);
    }
    db.prepare("DELETE FROM cloud_permissions WHERE resource_type = 'file' AND resource_id = ?").run(file.id);
    db.prepare('DELETE FROM cloud_shares WHERE file_id = ?').run(file.id);
    db.prepare('DELETE FROM cloud_file_versions WHERE file_id = ?').run(file.id);
    db.prepare('DELETE FROM cloud_files WHERE id = ?').run(file.id);
  }
  const gc = runGarbageCollect(db);
  return { purged_count: expiredRows.length, freed_chunks: gc?.removedChunks || 0 };
}
