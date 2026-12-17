import express from 'express';
import { v4 as uuid } from 'uuid';
import { getUserOrgId, hasPermission, requireAuth } from '../auth.mjs';
import { requireOrgRow } from '../utils/guards.mjs';
import { serializeTask } from '../db.mjs';
import { getTaskListRole } from './taskLists.mjs';

// Custom task statuses (like ClickUp). Each status belongs to the whole organization
// (list_id NULL) or to one task list, and maps to one of the four built-in categories.
// The task's own `status` column keeps the category, so every report, reminder and
// "done" check keeps working; `custom_status_id` only refines how the task is labelled.

export const TASK_STATUS_CATEGORIES = ['todo', 'in_progress', 'review', 'done'];
export const MAX_STATUSES_PER_SCOPE = 30;

export function normalizeStatusCategory(value) {
  const s = String(value || '');
  return s === 'doing' ? 'in_progress' : s;
}

function canManageOrgStatuses(db, user) {
  if (!user || user.role_key === 'guest') return false;
  return hasPermission(db, user, '*') || ['admin', 'owner', 'manager'].includes(user.role_key);
}

function canManageScope(db, user, orgId, listId) {
  if (!listId) return canManageOrgStatuses(db, user);
  if (!user || user.role_key === 'guest') return false;
  const listRow = requireOrgRow(db, 'task_lists', listId, orgId);
  if (!listRow) return false;
  return getTaskListRole(db, listRow, user) === 'owner';
}

export function serializeTaskStatus(row) {
  if (!row) return null;
  return {
    id: row.id,
    org_id: row.org_id,
    list_id: row.list_id || null,
    name: row.name,
    color: row.color,
    category: row.category,
    position: Number(row.position ?? 1000),
    created_at: row.created_at,
  };
}

/**
 * Finds a custom status the task may use: an org-wide status of the task's org, or
 * a status of a list that the task belongs to. Returns the row or null.
 */
export function resolveStatusForTask(db, orgId, statusId, taskId) {
  const row = db.prepare('SELECT * FROM task_statuses WHERE id = ? AND org_id = ?').get(String(statusId || ''), orgId);
  if (!row) return null;
  if (!row.list_id) return row;
  if (!taskId) return null;
  const inList = db.prepare('SELECT 1 FROM task_list_items WHERE list_id = ? AND task_id = ?').get(row.list_id, taskId);
  return inList ? row : null;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function cleanName(v) {
  return String(v ?? '').trim().slice(0, 40);
}

export function createTaskStatusesRouter({ db, broadcast }) {
  const router = express.Router();

  const announce = (orgId) => {
    broadcast('task_status:updated', { org_id: orgId }, null, { orgId });
  };

  router.get('/task-statuses', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare('SELECT * FROM task_statuses WHERE org_id = ? ORDER BY list_id IS NOT NULL, position ASC, created_at ASC')
      .all(orgId);
    const isGuest = req.user.role_key === 'guest';
    const listRoleCache = new Map();
    const visible = rows.filter((r) => {
      if (!r.list_id) return true;
      if (!listRoleCache.has(r.list_id)) {
        const listRow = requireOrgRow(db, 'task_lists', r.list_id, orgId);
        const role = listRow ? getTaskListRole(db, listRow, req.user) : null;
        const restricted = listRow ? Number(listRow.restrict_tasks || 0) === 1 : true;
        listRoleCache.set(r.list_id, Boolean(listRow) && (Boolean(role) || (!isGuest && !restricted)));
      }
      return listRoleCache.get(r.list_id);
    });
    res.json(visible.map(serializeTaskStatus));
  });

  router.post('/task-statuses', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const b = req.body || {};
    const listId = b.list_id ? String(b.list_id) : null;
    if (listId && !requireOrgRow(db, 'task_lists', listId, orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    }
    if (!canManageScope(db, req.user, orgId, listId)) {
      return res.status(403).json({
        error: listId ? 'Chỉ chủ danh sách mới thêm được trạng thái' : 'Chỉ quản lý hoặc quản trị mới thêm được trạng thái chung',
        code: 'TASK_STATUS_FORBIDDEN',
      });
    }
    const name = cleanName(b.name);
    if (!name) return res.status(400).json({ error: 'Tên trạng thái không được trống' });
    const category = normalizeStatusCategory(b.category);
    if (!TASK_STATUS_CATEGORIES.includes(category)) {
      return res.status(400).json({ error: 'Nhóm trạng thái phải là todo, in_progress, review hoặc done' });
    }
    const color = HEX.test(String(b.color || '')) ? String(b.color) : '#667085';
    const count = db
      .prepare('SELECT COUNT(*) AS c FROM task_statuses WHERE org_id = ? AND COALESCE(list_id, \'\') = ?')
      .get(orgId, listId || '').c;
    if (count >= MAX_STATUSES_PER_SCOPE) {
      return res.status(400).json({ error: `Tối đa ${MAX_STATUSES_PER_SCOPE} trạng thái`, code: 'TASK_STATUS_LIMIT' });
    }
    const dup = db
      .prepare('SELECT 1 FROM task_statuses WHERE org_id = ? AND COALESCE(list_id, \'\') = ? AND lower(name) = lower(?)')
      .get(orgId, listId || '', name);
    if (dup) return res.status(409).json({ error: 'Đã có trạng thái cùng tên', code: 'TASK_STATUS_DUPLICATE' });
    const maxPos = db
      .prepare('SELECT MAX(position) AS m FROM task_statuses WHERE org_id = ? AND COALESCE(list_id, \'\') = ?')
      .get(orgId, listId || '').m;
    const id = `tst-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO task_statuses (id, org_id, list_id, name, color, category, position, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, listId, name, color, category, Number(maxPos || 0) + 1000, req.user.id, now);
    announce(orgId);
    res.status(201).json(serializeTaskStatus(db.prepare('SELECT * FROM task_statuses WHERE id = ?').get(id)));
  });

  router.patch('/task-statuses/:id', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM task_statuses WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy trạng thái' });
    if (!canManageScope(db, req.user, orgId, row.list_id)) {
      return res.status(403).json({ error: 'Bạn không có quyền sửa trạng thái này', code: 'TASK_STATUS_FORBIDDEN' });
    }
    const b = req.body || {};
    const name = b.name !== undefined ? cleanName(b.name) : row.name;
    if (!name) return res.status(400).json({ error: 'Tên trạng thái không được trống' });
    if (b.name !== undefined && name.toLowerCase() !== String(row.name).toLowerCase()) {
      const dup = db
        .prepare('SELECT 1 FROM task_statuses WHERE org_id = ? AND COALESCE(list_id, \'\') = ? AND lower(name) = lower(?) AND id <> ?')
        .get(orgId, row.list_id || '', name, row.id);
      if (dup) return res.status(409).json({ error: 'Đã có trạng thái cùng tên', code: 'TASK_STATUS_DUPLICATE' });
    }
    let category = row.category;
    if (b.category !== undefined) {
      category = normalizeStatusCategory(b.category);
      if (!TASK_STATUS_CATEGORIES.includes(category)) {
        return res.status(400).json({ error: 'Nhóm trạng thái phải là todo, in_progress, review hoặc done' });
      }
    }
    const color = b.color !== undefined && HEX.test(String(b.color)) ? String(b.color) : row.color;
    const position = b.position !== undefined && Number.isFinite(Number(b.position)) ? Number(b.position) : row.position;
    db.prepare('UPDATE task_statuses SET name = ?, color = ?, category = ?, position = ? WHERE id = ?').run(
      name,
      color,
      category,
      position,
      row.id,
    );
    if (category !== row.category) {
      // Moving a status to another category moves its tasks with it, so reports stay right.
      const now = new Date().toISOString();
      const tasks = db.prepare('SELECT id FROM tasks WHERE custom_status_id = ?').all(row.id);
      db.prepare(
        `UPDATE tasks SET status = ?, completed_at = CASE WHEN ? = 'done' THEN COALESCE(completed_at, ?) ELSE NULL END,
           version = COALESCE(version, 1) + 1 WHERE custom_status_id = ?`,
      ).run(category, category, now, row.id);
      for (const t of tasks) {
        broadcast('task:updated', serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id)), null, { orgId });
      }
    }
    announce(orgId);
    res.json(serializeTaskStatus(db.prepare('SELECT * FROM task_statuses WHERE id = ?').get(row.id)));
  });

  router.delete('/task-statuses/:id', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM task_statuses WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy trạng thái' });
    if (!canManageScope(db, req.user, orgId, row.list_id)) {
      return res.status(403).json({ error: 'Bạn không có quyền xóa trạng thái này', code: 'TASK_STATUS_FORBIDDEN' });
    }
    // Tasks keep their category (todo, in progress, review, done); only the label goes.
    const affected = db.prepare('SELECT id FROM tasks WHERE custom_status_id = ?').all(row.id).length;
    db.prepare('UPDATE tasks SET custom_status_id = NULL WHERE custom_status_id = ?').run(row.id);
    db.prepare('DELETE FROM task_statuses WHERE id = ?').run(row.id);
    announce(orgId);
    res.json({ ok: true, id: row.id, tasks_reset: affected });
  });

  return router;
}
