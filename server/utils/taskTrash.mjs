// Task trash: a deleted task, with its child tasks, is moved here as one snapshot
// so it can be restored for TASK_TRASH_DAYS. The live `tasks` table never holds
// deleted rows, so no other query has to filter them out.
import { v4 as uuid } from 'uuid';
import { canEditTaskWith } from './taskAccess.mjs';

export const TASK_TRASH_DAYS = 30;

const RELATED = [
  { key: 'comments', table: 'task_comments', column: 'task_id' },
  { key: 'activities', table: 'task_activities', column: 'task_id' },
  { key: 'list_items', table: 'task_list_items', column: 'task_id' },
  { key: 'time_logs', table: 'task_time_logs', column: 'task_id' },
];

function tableColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

function insertRow(db, table, row, columns) {
  const cols = Object.keys(row).filter((c) => columns.has(c));
  if (!cols.length) return;
  db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(
    ...cols.map((c) => row[c]),
  );
}

function placeholders(n) {
  return Array.from({ length: n }, () => '?').join(',');
}

// The task and every descendant through parent_task_id, inside one org.
export function collectTaskSubtree(db, orgId, rootId) {
  const out = [];
  const seen = new Set();
  const childStmt = db.prepare("SELECT * FROM tasks WHERE parent_task_id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
  const root = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(rootId, orgId);
  if (!root) return out;
  const queue = [root];
  while (queue.length) {
    const row = queue.shift();
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
    for (const child of childStmt.all(row.id, orgId)) queue.push(child);
  }
  return out;
}

/**
 * Move a task and the child tasks the caller may edit into the trash.
 * Child tasks the caller cannot edit are detached (they become top-level tasks)
 * so nothing points at a task that is gone.
 * Returns { entry, removedIds, detachedIds } or null when the root is missing.
 */
export function trashTask(db, { orgId, rootId, ctx, actorId }) {
  const subtree = collectTaskSubtree(db, orgId, rootId);
  if (!subtree.length) return null;
  const root = subtree[0];
  const keep = new Set([root.id]);
  const detachedIds = [];
  for (const row of subtree.slice(1)) {
    if (keep.has(row.parent_task_id) && canEditTaskWith(ctx, row)) keep.add(row.id);
    else if (keep.has(row.parent_task_id)) detachedIds.push(row.id);
  }
  const rows = subtree.filter((r) => keep.has(r.id));
  const ids = rows.map((r) => r.id);
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    // Stop running timers so a restored task does not resume counting.
    const openLogs = db
      .prepare(`SELECT * FROM task_time_logs WHERE ended_at IS NULL AND task_id IN (${placeholders(ids.length)})`)
      .all(...ids);
    for (const log of openLogs) {
      const mins = Math.max(0, Math.round((Date.now() - new Date(log.started_at).getTime()) / 60000));
      db.prepare('UPDATE task_time_logs SET ended_at = ?, duration_minutes = ? WHERE id = ?').run(now, mins, log.id);
      db.prepare('UPDATE tasks SET actual_minutes = COALESCE(actual_minutes, 0) + ? WHERE id = ?').run(mins, log.task_id);
    }
    const freshRows = db.prepare(`SELECT * FROM tasks WHERE id IN (${placeholders(ids.length)})`).all(...ids);
    const byId = new Map(freshRows.map((r) => [r.id, r]));
    const snapshot = { tasks: ids.map((id) => byId.get(id)).filter(Boolean) };
    for (const rel of RELATED) {
      snapshot[rel.key] = db.prepare(`SELECT * FROM ${rel.table} WHERE ${rel.column} IN (${placeholders(ids.length)})`).all(...ids);
    }
    snapshot.dependencies = db
      .prepare(
        `SELECT * FROM task_dependencies WHERE task_id IN (${placeholders(ids.length)}) OR depends_on_task_id IN (${placeholders(ids.length)})`,
      )
      .all(...ids, ...ids);

    for (const id of detachedIds) db.prepare('UPDATE tasks SET parent_task_id = NULL WHERE id = ?').run(id);
    for (const rel of RELATED) {
      db.prepare(`DELETE FROM ${rel.table} WHERE ${rel.column} IN (${placeholders(ids.length)})`).run(...ids);
    }
    db.prepare(
      `DELETE FROM task_dependencies WHERE task_id IN (${placeholders(ids.length)}) OR depends_on_task_id IN (${placeholders(ids.length)})`,
    ).run(...ids, ...ids);
    db.prepare(`DELETE FROM tasks WHERE id IN (${placeholders(ids.length)})`).run(...ids);

    const entry = {
      id: `ttrash-${uuid().slice(0, 8)}`,
      org_id: orgId,
      task_id: root.id,
      title: root.title || '',
      parent_task_id: root.parent_task_id || null,
      child_count: ids.length - 1,
      created_by: root.created_by || null,
      deleted_by: actorId,
      deleted_at: now,
      snapshot_json: JSON.stringify(snapshot),
    };
    db.prepare(
      `INSERT INTO task_trash (id, org_id, task_id, title, parent_task_id, child_count, created_by, deleted_by, deleted_at, snapshot_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      entry.id,
      entry.org_id,
      entry.task_id,
      entry.title,
      entry.parent_task_id,
      entry.child_count,
      entry.created_by,
      entry.deleted_by,
      entry.deleted_at,
      entry.snapshot_json,
    );
    db.exec('COMMIT');
    return { entry, removedIds: ids, detachedIds };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Put a trashed snapshot back. Links to things that no longer exist (a parent task,
 * a list or section, the other side of a dependency) are dropped.
 * Returns the restored task ids, or { conflict: true } when a task id is taken.
 */
export function restoreTrashEntry(db, entry) {
  let snapshot;
  try {
    snapshot = JSON.parse(entry.snapshot_json || '{}');
  } catch {
    snapshot = {};
  }
  const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
  if (!tasks.length) return { restoredIds: [] };
  const ids = tasks.map((t) => t.id);
  const taken = db.prepare(`SELECT id FROM tasks WHERE id IN (${placeholders(ids.length)})`).all(...ids);
  if (taken.length) return { conflict: true };

  const taskCols = tableColumns(db, 'tasks');
  const idSet = new Set(ids);
  db.exec('BEGIN');
  try {
    for (const t of tasks) {
      const row = { ...t };
      if (row.parent_task_id && !idSet.has(row.parent_task_id)) {
        const parent = db
          .prepare("SELECT id FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
          .get(row.parent_task_id, entry.org_id);
        if (!parent) row.parent_task_id = null;
      }
      insertRow(db, 'tasks', row, taskCols);
    }
    for (const rel of RELATED) {
      const cols = tableColumns(db, rel.table);
      for (const r of Array.isArray(snapshot[rel.key]) ? snapshot[rel.key] : []) {
        if (rel.key === 'list_items') {
          const list = db.prepare('SELECT id FROM task_lists WHERE id = ? AND org_id = ?').get(r.list_id, entry.org_id);
          if (!list) continue;
          const row = { ...r };
          if (row.section_id && !db.prepare('SELECT id FROM task_list_sections WHERE id = ? AND list_id = ?').get(row.section_id, r.list_id)) {
            row.section_id = null;
          }
          insertRow(db, rel.table, row, cols);
          continue;
        }
        insertRow(db, rel.table, r, cols);
      }
    }
    const depCols = tableColumns(db, 'task_dependencies');
    const exists = db.prepare('SELECT 1 FROM tasks WHERE id = ?');
    for (const d of Array.isArray(snapshot.dependencies) ? snapshot.dependencies : []) {
      if (exists.get(d.task_id) && exists.get(d.depends_on_task_id)) insertRow(db, 'task_dependencies', d, depCols);
    }
    db.prepare('DELETE FROM task_trash WHERE id = ?').run(entry.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { restoredIds: ids };
}

export function purgeExpiredTaskTrash(db, now = Date.now()) {
  const cutoff = new Date(now - TASK_TRASH_DAYS * 86400 * 1000).toISOString();
  return Number(db.prepare('DELETE FROM task_trash WHERE deleted_at < ?').run(cutoff).changes || 0);
}

export function serializeTrashEntry(db, row) {
  const deleter = row.deleted_by ? db.prepare('SELECT id, name FROM users WHERE id = ?').get(row.deleted_by) : null;
  const purgeAt = new Date(new Date(row.deleted_at).getTime() + TASK_TRASH_DAYS * 86400 * 1000).toISOString();
  return {
    id: row.id,
    task_id: row.task_id,
    title: row.title,
    child_count: Number(row.child_count || 0),
    deleted_by: row.deleted_by,
    deleted_by_name: deleter?.name || null,
    deleted_at: row.deleted_at,
    purge_at: purgeAt,
  };
}

// Who may see, restore or purge a trash entry: an admin, whoever deleted it,
// or whoever created the task.
export function canManageTrashEntry(isAdmin, userId, row) {
  return Boolean(isAdmin || row.deleted_by === userId || (row.created_by && row.created_by === userId));
}
