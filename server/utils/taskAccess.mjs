// Who may see and edit a task.
//
// Rules (on top of the org check and the role permissions callers already do):
// - People on a task (creator, assignees, followers) always see it.
// - visibility = 'private': only people on the task see it, admins included.
// - A task in a list with restrict_tasks = 1 ("private list") is seen only by
//   that list's owner and members (admins count as owners) and by people on it.
//   Members with the 'viewer' role can see but not edit those tasks.
// - Guests see only tasks they are on, or tasks in a list they are a member of.
import { hasPermission } from '../auth.mjs';

export const TASK_VISIBILITIES = ['org', 'private'];

function parseIds(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function taskParticipantIds(task) {
  const ids = new Set();
  if (!task) return ids;
  if (task.created_by) ids.add(String(task.created_by));
  if (task.assignee_id) ids.add(String(task.assignee_id));
  for (const id of task.assignee_ids || parseIds(task.assignee_ids_json)) ids.add(String(id));
  for (const id of task.follower_ids || parseIds(task.follower_ids_json)) ids.add(String(id));
  return ids;
}

function hasTable(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  } catch {
    return false;
  }
}

function hasColumn(db, table, column) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  } catch {
    return false;
  }
}

// Builds what the checks need for one user in one org, with a few queries.
// Reuse it for a whole list of tasks.
export function buildTaskAccessContext(db, user, orgId = null) {
  const oid = orgId || user?.active_org_id || 'org-ekotech';
  const ctx = {
    userId: user?.id || null,
    isGuest: user?.role_key === 'guest',
    isAdmin: Boolean(user && hasPermission(db, user, '*')),
    // list id -> my role ('owner' | 'editor' | 'viewer')
    myListRoles: new Map(),
    // task id -> [private list ids]
    restrictedLists: new Map(),
    // task id -> [any list ids] (guests only)
    anyLists: new Map(),
  };
  if (!user || !hasTable(db, 'task_lists')) return ctx;
  const restrictCol = hasColumn(db, 'task_lists', 'restrict_tasks');

  for (const row of db
    .prepare(
      `SELECT l.id, l.owner_id, m.role
       FROM task_lists l
       LEFT JOIN task_list_members m ON m.list_id = l.id AND m.user_id = ?
       WHERE COALESCE(l.org_id, 'org-ekotech') = ?`,
    )
    .all(user.id, oid)) {
    if (row.owner_id === user.id) ctx.myListRoles.set(row.id, 'owner');
    else if (row.role) ctx.myListRoles.set(row.id, row.role);
  }

  if (restrictCol) {
    for (const row of db
      .prepare(
        `SELECT i.task_id, i.list_id
         FROM task_list_items i
         JOIN task_lists l ON l.id = i.list_id
         WHERE COALESCE(l.org_id, 'org-ekotech') = ? AND COALESCE(l.restrict_tasks, 0) = 1`,
      )
      .all(oid)) {
      if (!ctx.restrictedLists.has(row.task_id)) ctx.restrictedLists.set(row.task_id, []);
      ctx.restrictedLists.get(row.task_id).push(row.list_id);
    }
  }

  if (ctx.isGuest && ctx.myListRoles.size > 0) {
    const mine = [...ctx.myListRoles.keys()];
    const placeholders = mine.map(() => '?').join(',');
    for (const row of db.prepare(`SELECT task_id, list_id FROM task_list_items WHERE list_id IN (${placeholders})`).all(...mine)) {
      if (!ctx.anyLists.has(row.task_id)) ctx.anyLists.set(row.task_id, []);
      ctx.anyLists.get(row.task_id).push(row.list_id);
    }
  }
  return ctx;
}

function bestListRole(ctx, listIds) {
  let best = null;
  for (const id of listIds || []) {
    const r = ctx.isAdmin && !ctx.isGuest ? 'owner' : ctx.myListRoles.get(id);
    if (r === 'owner') return 'owner';
    if (r === 'editor') best = 'editor';
    else if (r === 'viewer' && !best) best = 'viewer';
  }
  return best;
}

export function canViewTaskWith(ctx, task) {
  if (!task || !ctx.userId) return false;
  const onTask = taskParticipantIds(task).has(ctx.userId);
  if (onTask) return true;
  if ((task.visibility || 'org') === 'private') return false;
  if (ctx.isGuest) return (ctx.anyLists.get(task.id) || []).length > 0;
  const restricted = ctx.restrictedLists.get(task.id);
  if (restricted && restricted.length > 0) return bestListRole(ctx, restricted) !== null;
  return true;
}

export function canEditTaskWith(ctx, task) {
  if (!canViewTaskWith(ctx, task)) return false;
  if (taskParticipantIds(task).has(ctx.userId)) return true;
  if (ctx.isGuest) {
    const role = bestListRole(ctx, ctx.anyLists.get(task.id));
    return role === 'owner' || role === 'editor';
  }
  const restricted = ctx.restrictedLists.get(task.id);
  if (restricted && restricted.length > 0) {
    const role = bestListRole(ctx, restricted);
    return role === 'owner' || role === 'editor';
  }
  return true;
}

// Only the creator, an assignee or an admin may change who can see a task.
export function canChangeTaskVisibility(ctx, task) {
  if (!task || !ctx.userId || ctx.isGuest) return false;
  if (ctx.isAdmin) return true;
  if (String(task.created_by || '') === ctx.userId) return true;
  const assignees = new Set([task.assignee_id, ...(task.assignee_ids || parseIds(task.assignee_ids_json))].filter(Boolean).map(String));
  return assignees.has(ctx.userId);
}

export function canViewTask(db, user, task) {
  if (!task || !user) return false;
  if ((task.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return false;
  return canViewTaskWith(buildTaskAccessContext(db, user, task.org_id || 'org-ekotech'), task);
}

export function canEditTask(db, user, task) {
  if (!task || !user) return false;
  if ((task.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return false;
  return canEditTaskWith(buildTaskAccessContext(db, user, task.org_id || 'org-ekotech'), task);
}

export function filterVisibleTasks(db, user, tasks, orgId = null) {
  if (!user) return [];
  const ctx = buildTaskAccessContext(db, user, orgId);
  return (tasks || []).filter((t) => canViewTaskWith(ctx, t));
}

export const TASK_HIDDEN_ERROR = 'Không tìm thấy task';
export const TASK_READONLY_ERROR = 'Bạn chỉ có quyền xem công việc này';
