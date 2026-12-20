import express from 'express';
import { v4 as uuid } from 'uuid';
import { parseJson, recordTaskActivity, serializeTask } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requirePermission } from '../auth.mjs';
import { isUserInOrg, requireOrgRow } from '../utils/guards.mjs';
import { canEditTask, canViewTask } from '../utils/taskAccess.mjs';

const VALID_LIST_ROLES = ['owner', 'editor', 'viewer'];

export function getTaskListRole(db, listRow, user) {
  if (!listRow || !user) return null;
  const orgId = user.active_org_id || 'org-ekotech';
  if ((listRow.org_id || 'org-ekotech') !== orgId) return null;
  if (hasPermission(db, user, '*') || listRow.owner_id === user.id) return 'owner';
  const mem = db.prepare('SELECT role FROM task_list_members WHERE list_id = ? AND user_id = ?').get(listRow.id, user.id);
  return mem?.role || null;
}

export function canEditTaskList(role) {
  return role === 'owner' || role === 'editor';
}

export function serializeTaskList(db, row, currentUser = null) {
  if (!row) return null;
  const sections = db
    .prepare('SELECT * FROM task_list_sections WHERE list_id = ? ORDER BY position ASC, created_at ASC')
    .all(row.id)
    .map((s) => ({ ...s, position: Number(s.position ?? 1000) }));

  const members = db
    .prepare(
      `SELECT m.list_id, m.user_id, m.role, m.added_at, u.name, u.avatar_initials, u.avatar_color, u.department
       FROM task_list_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.list_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.name ASC`,
    )
    .all(row.id);

  const items = db
    .prepare('SELECT list_id, task_id, section_id, position, added_at FROM task_list_items WHERE list_id = ? ORDER BY position ASC, added_at ASC')
    .all(row.id)
    .map((it) => ({ ...it, position: Number(it.position ?? 1000) }));

  const myRole = currentUser ? getTaskListRole(db, row, currentUser) : null;
  return {
    ...row,
    restrict_tasks: Number(row.restrict_tasks || 0) === 1,
    my_role: myRole,
    sections,
    members,
    items,
    task_count: items.length,
  };
}

export function createTaskListsRouter({ db, broadcast }) {
  const router = express.Router();

  // ---------- Per-user Task View Prefs ----------
  router.get('/tasks/view-prefs', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db
      .prepare('SELECT prefs_json, updated_at FROM user_task_view_prefs WHERE user_id = ? AND org_id = ?')
      .get(req.user.id, orgId);
    res.json({
      prefs: parseJson(row?.prefs_json, {}),
      updated_at: row?.updated_at || null,
    });
  });

  router.put('/tasks/view-prefs', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const incoming = req.body?.prefs !== undefined ? req.body.prefs : req.body;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      return res.status(400).json({ error: 'Cấu hình hiển thị không hợp lệ' });
    }
    const existing = db
      .prepare('SELECT prefs_json FROM user_task_view_prefs WHERE user_id = ? AND org_id = ?')
      .get(req.user.id, orgId);
    const merged = { ...parseJson(existing?.prefs_json, {}), ...incoming };
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_task_view_prefs (user_id, org_id, prefs_json, updated_at)
       VALUES (?,?,?,?)
       ON CONFLICT(user_id, org_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at`,
    ).run(req.user.id, orgId, JSON.stringify(merged), now);
    res.json({ prefs: merged, updated_at: now });
  });

  // ---------- Task Lists CRUD & Membership ----------
  router.get('/task-lists', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db.prepare('SELECT * FROM task_lists WHERE org_id = ? ORDER BY created_at ASC').all(orgId);
    const visible = rows.filter((r) => getTaskListRole(db, r, req.user) !== null);
    res.json(visible.map((r) => serializeTaskList(db, r, req.user)));
  });

  router.post('/task-lists', requirePermission(db, 'task:write'), (req, res) => {
    const orgId = getUserOrgId(req);
    const { name, description = '', color = '#0052FF', icon = 'list', sections = [], members = [], restrict_tasks = false } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Tên danh sách tác vụ không được trống' });

    const id = `tlist-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO task_lists (id, org_id, name, description, color, icon, owner_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, String(name).trim(), String(description || ''), String(color || '#0052FF'), String(icon || 'list'), req.user.id, now, now);

    if (restrict_tasks) db.prepare('UPDATE task_lists SET restrict_tasks = 1 WHERE id = ?').run(id);
    const insMem = db.prepare('INSERT OR REPLACE INTO task_list_members (list_id, user_id, role, added_at) VALUES (?,?,?,?)');
    insMem.run(id, req.user.id, 'owner', now);
    if (Array.isArray(members)) {
      for (const m of members) {
        const uid = String(m?.user_id || m || '').trim();
        if (!uid || uid === req.user.id) continue;
        if (!isUserInOrg(db, uid, orgId)) continue;
        const role = VALID_LIST_ROLES.includes(String(m?.role)) ? String(m.role) : 'editor';
        insMem.run(id, uid, role, now);
      }
    }

    const insSec = db.prepare('INSERT INTO task_list_sections (id, list_id, name, position, created_at) VALUES (?,?,?,?,?)');
    const cleanSections = Array.isArray(sections)
      ? sections.map((s) => (typeof s === 'string' ? s.trim() : String(s?.name || '').trim())).filter(Boolean)
      : [];
    if (cleanSections.length > 0) {
      cleanSections.forEach((secName, idx) => {
        insSec.run(`tsec-${uuid().slice(0, 8)}`, id, secName, (idx + 1) * 1000, now);
      });
    } else {
      insSec.run(`tsec-${uuid().slice(0, 8)}`, id, 'Mặc định', 1000, now);
    }

    const created = serializeTaskList(db, db.prepare('SELECT * FROM task_lists WHERE id = ?').get(id), req.user);
    broadcast('task_list:updated', created, null, { orgId });
    res.status(201).json(created);
  });

  router.patch('/task-lists/:listId', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    const role = getTaskListRole(db, listRow, req.user);
    if (!canEditTaskList(role)) {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa danh sách tác vụ này' });
    }
    const { name, description, color, icon, restrict_tasks } = req.body || {};
    if (name !== undefined && !String(name).trim()) {
      return res.status(400).json({ error: 'Tên danh sách không được trống' });
    }
    const now = new Date().toISOString();
    if (restrict_tasks !== undefined) {
      // Making a list private hides its tasks from non-members, so only the owner may change it.
      if (role !== 'owner') {
        return res.status(403).json({ error: 'Chỉ chủ danh sách mới đổi được chế độ riêng tư', code: 'TASK_LIST_PRIVACY_OWNER_ONLY' });
      }
      db.prepare('UPDATE task_lists SET restrict_tasks = ? WHERE id = ?').run(restrict_tasks ? 1 : 0, listRow.id);
      if (Boolean(restrict_tasks) !== (Number(listRow.restrict_tasks || 0) === 1)) {
        // Re-announce the list's tasks so screens add or drop them for each viewer.
        for (const it of db.prepare('SELECT task_id FROM task_list_items WHERE list_id = ?').all(listRow.id)) {
          const tRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(it.task_id);
          if (tRow) broadcast('task:updated', serializeTask(tRow), null, { orgId });
        }
      }
    }
    db.prepare('UPDATE task_lists SET name = ?, description = ?, color = ?, icon = ?, updated_at = ? WHERE id = ?').run(
      name !== undefined ? String(name).trim() : listRow.name,
      description !== undefined ? String(description) : listRow.description,
      color !== undefined ? String(color) : listRow.color,
      icon !== undefined ? String(icon) : listRow.icon,
      now,
      listRow.id,
    );
    const updated = serializeTaskList(db, db.prepare('SELECT * FROM task_lists WHERE id = ?').get(listRow.id), req.user);
    broadcast('task_list:updated', updated, null, { orgId });
    res.json(updated);
  });

  router.delete('/task-lists/:listId', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    const role = getTaskListRole(db, listRow, req.user);
    if (role !== 'owner') {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu hoặc quản trị viên mới được xóa danh sách tác vụ' });
    }
    const affectedTaskIds = db.prepare('SELECT task_id FROM task_list_items WHERE list_id = ?').all(listRow.id).map((r) => r.task_id);
    db.prepare('DELETE FROM task_list_items WHERE list_id = ?').run(listRow.id);
    db.prepare('DELETE FROM task_list_sections WHERE list_id = ?').run(listRow.id);
    db.prepare('DELETE FROM task_list_members WHERE list_id = ?').run(listRow.id);
    // The list's own statuses go with it; its tasks keep their category.
    db.prepare('UPDATE tasks SET custom_status_id = NULL WHERE custom_status_id IN (SELECT id FROM task_statuses WHERE list_id = ?)').run(listRow.id);
    db.prepare('DELETE FROM task_statuses WHERE list_id = ?').run(listRow.id);
    db.prepare('DELETE FROM task_lists WHERE id = ?').run(listRow.id);
    broadcast('task_list:deleted', { id: listRow.id }, null, { orgId });
    for (const tid of affectedTaskIds) {
      const tRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(tid);
      if (tRow) broadcast('task:updated', serializeTask(tRow), null, { orgId });
    }
    res.json({ ok: true, id: listRow.id });
  });

  router.put('/task-lists/:listId/members', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    const role = getTaskListRole(db, listRow, req.user);
    if (role !== 'owner') {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu danh sách mới được phân quyền thành viên' });
    }
    const members = Array.isArray(req.body?.members) ? req.body.members : [];
    const now = new Date().toISOString();
    const validEntries = [];
    for (const m of members) {
      const uid = String(m?.user_id || '').trim();
      if (!uid) continue;
      if (!isUserInOrg(db, uid, orgId)) {
        return res.status(400).json({ error: `Thành viên ${uid} không thuộc tổ chức hiện tại` });
      }
      const mRole = VALID_LIST_ROLES.includes(String(m?.role)) ? String(m.role) : 'editor';
      validEntries.push({ user_id: uid, role: uid === listRow.owner_id ? 'owner' : mRole });
    }
    if (!validEntries.some((e) => e.user_id === listRow.owner_id)) {
      validEntries.unshift({ user_id: listRow.owner_id, role: 'owner' });
    }
    db.prepare('DELETE FROM task_list_members WHERE list_id = ?').run(listRow.id);
    const ins = db.prepare('INSERT INTO task_list_members (list_id, user_id, role, added_at) VALUES (?,?,?,?)');
    for (const e of validEntries) {
      ins.run(listRow.id, e.user_id, e.role, now);
    }
    const updated = serializeTaskList(db, db.prepare('SELECT * FROM task_lists WHERE id = ?').get(listRow.id), req.user);
    broadcast('task_list:updated', updated, null, { orgId });
    res.json(updated);
  });

  // ---------- Sections CRUD ----------
  router.post('/task-lists/:listId/sections', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    if (!canEditTaskList(getTaskListRole(db, listRow, req.user))) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem danh sách này' });
    }
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Tên nhóm (Section) không được trống' });
    const maxPos = db.prepare('SELECT MAX(position) AS m FROM task_list_sections WHERE list_id = ?').get(listRow.id)?.m ?? 0;
    const pos = req.body?.position !== undefined && !Number.isNaN(Number(req.body.position)) ? Number(req.body.position) : Number(maxPos) + 1000;
    const secId = `tsec-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO task_list_sections (id, list_id, name, position, created_at) VALUES (?,?,?,?,?)').run(secId, listRow.id, name, pos, now);
    const updated = serializeTaskList(db, listRow, req.user);
    broadcast('task_list:updated', updated, null, { orgId });
    res.status(201).json(updated.sections.find((s) => s.id === secId));
  });

  router.patch('/task-lists/:listId/sections/:sectionId', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    if (!canEditTaskList(getTaskListRole(db, listRow, req.user))) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem danh sách này' });
    }
    const sec = db.prepare('SELECT * FROM task_list_sections WHERE id = ? AND list_id = ?').get(req.params.sectionId, listRow.id);
    if (!sec) return res.status(404).json({ error: 'Không tìm thấy nhóm (Section)' });
    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() || sec.name : sec.name;
    const nextPos = req.body?.position !== undefined && !Number.isNaN(Number(req.body.position)) ? Number(req.body.position) : Number(sec.position);
    db.prepare('UPDATE task_list_sections SET name = ?, position = ? WHERE id = ?').run(nextName, nextPos, sec.id);
    const updated = serializeTaskList(db, listRow, req.user);
    broadcast('task_list:updated', updated, null, { orgId });
    res.json(updated.sections.find((s) => s.id === sec.id));
  });

  router.delete('/task-lists/:listId/sections/:sectionId', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    if (!canEditTaskList(getTaskListRole(db, listRow, req.user))) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem danh sách này' });
    }
    const info = db.prepare('DELETE FROM task_list_sections WHERE id = ? AND list_id = ?').run(req.params.sectionId, listRow.id);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy nhóm (Section)' });
    db.prepare('UPDATE task_list_items SET section_id = NULL WHERE list_id = ? AND section_id = ?').run(listRow.id, req.params.sectionId);
    const updated = serializeTaskList(db, listRow, req.user);
    broadcast('task_list:updated', updated, null, { orgId });
    res.json({ ok: true, id: req.params.sectionId });
  });

  // ---------- Many-to-Many Task <-> List Membership & Section Reorder ----------
  router.post('/task-lists/:listId/tasks', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    if (!canEditTaskList(getTaskListRole(db, listRow, req.user))) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem danh sách này' });
    }
    const { task_id, section_id = null, position } = req.body || {};
    const taskRow = requireOrgRow(db, 'tasks', task_id, orgId);
    // Adding a task to a list can change who sees it, so the caller must be able to edit the task.
    if (!taskRow || !canEditTask(db, req.user, taskRow)) {
      return res.status(404).json({ error: 'Không tìm thấy công việc trong tổ chức' });
    }

    let cleanSecId = section_id ? String(section_id) : null;
    if (cleanSecId) {
      const sec = db.prepare('SELECT id FROM task_list_sections WHERE id = ? AND list_id = ?').get(cleanSecId, listRow.id);
      if (!sec) return res.status(400).json({ error: 'Nhóm (Section) không thuộc danh sách này' });
    } else {
      const firstSec = db.prepare('SELECT id FROM task_list_sections WHERE list_id = ? ORDER BY position ASC LIMIT 1').get(listRow.id);
      cleanSecId = firstSec?.id || null;
    }

    const maxPos = db.prepare('SELECT MAX(position) AS m FROM task_list_items WHERE list_id = ?').get(listRow.id)?.m ?? 0;
    const pos = position !== undefined && !Number.isNaN(Number(position)) ? Number(position) : Number(maxPos) + 1000;
    const now = new Date().toISOString();
    const already = db.prepare('SELECT * FROM task_list_items WHERE list_id = ? AND task_id = ?').get(listRow.id, taskRow.id);
    db.prepare(
      `INSERT INTO task_list_items (list_id, task_id, section_id, position, added_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(list_id, task_id) DO UPDATE SET section_id = excluded.section_id, position = excluded.position`,
    ).run(listRow.id, taskRow.id, cleanSecId, pos, now);

    if (!already) {
      recordTaskActivity(db, broadcast, {
        orgId,
        taskId: taskRow.id,
        actorId: req.user.id,
        action: 'list_added',
        summary: `đã thêm công việc vào danh sách "${listRow.name}"`,
        meta: { list_id: listRow.id, list_name: listRow.name, section_id: cleanSecId },
      });
    }
    const serializedTask = serializeTask(taskRow);
    const updatedList = serializeTaskList(db, listRow, req.user);
    broadcast('task:updated', serializedTask, null, { orgId });
    broadcast('task_list:updated', updatedList, null, { orgId });
    res.status(already ? 200 : 201).json({ task: serializedTask, list: updatedList });
  });

  router.patch('/task-lists/:listId/tasks/:taskId', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    if (!canEditTaskList(getTaskListRole(db, listRow, req.user))) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem danh sách này' });
    }
    const taskRow = requireOrgRow(db, 'tasks', req.params.taskId, orgId);
    // Being an editor of the list is not enough to see a private task in it: moving it would
    // hand back the whole task, so someone who cannot see it gets "not found".
    if (!taskRow || !canViewTask(db, req.user, taskRow)) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    const item = db.prepare('SELECT * FROM task_list_items WHERE list_id = ? AND task_id = ?').get(listRow.id, taskRow.id);
    if (!item) return res.status(404).json({ error: 'Công việc chưa nằm trong danh sách này' });

    const { section_id, position } = req.body || {};
    let nextSecId = item.section_id || null;
    let nextSecName = null;
    if (section_id !== undefined) {
      if (section_id === null || section_id === '') {
        nextSecId = null;
      } else {
        const sec = db.prepare('SELECT id, name FROM task_list_sections WHERE id = ? AND list_id = ?').get(String(section_id), listRow.id);
        if (!sec) return res.status(400).json({ error: 'Nhóm (Section) không thuộc danh sách này' });
        nextSecId = sec.id;
        nextSecName = sec.name;
      }
    }
    const nextPos = position !== undefined && !Number.isNaN(Number(position)) ? Number(position) : Number(item.position ?? 1000);
    db.prepare('UPDATE task_list_items SET section_id = ?, position = ? WHERE list_id = ? AND task_id = ?').run(
      nextSecId,
      nextPos,
      listRow.id,
      taskRow.id,
    );

    if (section_id !== undefined && nextSecId !== item.section_id) {
      recordTaskActivity(db, broadcast, {
        orgId,
        taskId: taskRow.id,
        actorId: req.user.id,
        action: 'section_changed',
        summary: `đã chuyển nhóm thành "${nextSecName || 'Không phân nhóm'}" trong danh sách "${listRow.name}"`,
        meta: { list_id: listRow.id, from_section_id: item.section_id || null, to_section_id: nextSecId },
      });
    }
    const serializedTask = serializeTask(taskRow);
    const updatedList = serializeTaskList(db, listRow, req.user);
    broadcast('task:updated', serializedTask, null, { orgId });
    broadcast('task_list:updated', updatedList, null, { orgId });
    res.json({ task: serializedTask, list: updatedList });
  });

  router.delete('/task-lists/:listId/tasks/:taskId', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const listRow = requireOrgRow(db, 'task_lists', req.params.listId, orgId);
    if (!listRow) return res.status(404).json({ error: 'Không tìm thấy danh sách tác vụ' });
    if (!canEditTaskList(getTaskListRole(db, listRow, req.user))) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem danh sách này' });
    }
    const taskRow = requireOrgRow(db, 'tasks', req.params.taskId, orgId);
    if (!taskRow || !canViewTask(db, req.user, taskRow)) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    // Taking a task out of a list can change who sees it and clears its list status, so (as
    // with adding it) the caller must be able to edit the task.
    if (!canEditTask(db, req.user, taskRow)) {
      return res.status(403).json({ error: 'Bạn không có quyền sửa công việc này nên không gỡ được khỏi danh sách' });
    }
    const info = db.prepare('DELETE FROM task_list_items WHERE list_id = ? AND task_id = ?').run(listRow.id, taskRow.id);
    if (!info.changes) return res.status(404).json({ error: 'Công việc chưa nằm trong danh sách này' });
    // A status that belongs to this list no longer fits the task once it leaves the list.
    db.prepare('UPDATE tasks SET custom_status_id = NULL WHERE id = ? AND custom_status_id IN (SELECT id FROM task_statuses WHERE list_id = ?)').run(taskRow.id, listRow.id);

    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: taskRow.id,
      actorId: req.user.id,
      action: 'list_removed',
      summary: `đã gỡ công việc khỏi danh sách "${listRow.name}"`,
      meta: { list_id: listRow.id, list_name: listRow.name },
    });
    const serializedTask = serializeTask(taskRow);
    const updatedList = serializeTaskList(db, listRow, req.user);
    broadcast('task:updated', serializedTask, null, { orgId });
    broadcast('task_list:updated', updatedList, null, { orgId });
    res.json({ ok: true, task: serializedTask, list: updatedList });
  });

  return router;
}
