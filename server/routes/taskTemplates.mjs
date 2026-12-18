// Task and list templates: save a task (with its checklist and child tasks) or a
// whole list (sections, custom statuses and tasks) once, then create copies from it.
import express from 'express';
import { v4 as uuid } from 'uuid';
import { parseJson, serializeTask } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requirePermission, writeAudit } from '../auth.mjs';
import { requireOrgRow } from '../utils/guards.mjs';
import { buildTaskAccessContext, canViewTaskWith } from '../utils/taskAccess.mjs';
import { canEditTaskList, getTaskListRole, serializeTaskList } from './taskLists.mjs';

export const TEMPLATE_LIMITS = { maxDepth: 3, maxTasks: 200, maxChecklist: 100 };
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const STATUS_CATEGORIES = ['todo', 'in_progress', 'review', 'done'];

function cleanText(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}

// What a template keeps of a task: the work itself, not who, when or how far along.
function captureTask(db, ctx, row, depth, counter) {
  counter.n += 1;
  if ((row.visibility || 'org') === 'private') counter.hasPrivate = true;
  const checklist = parseJson(row.subtasks_json, [])
    .filter((s) => s && !s.promoted_task_id && String(s.text || '').trim())
    .slice(0, TEMPLATE_LIMITS.maxChecklist)
    .map((s) => ({ text: cleanText(s.text, 500), notes: cleanText(s.notes, 2000) }));
  const out = {
    title: cleanText(row.title, 300),
    description: String(row.description || '').slice(0, 20000),
    priority: PRIORITIES.includes(row.priority) ? row.priority : 'medium',
    tags: parseJson(row.tags_json, []).filter((x) => typeof x === 'string').slice(0, 30),
    checklist,
    estimate_hours: Number(row.estimate_hours ?? 0) || 0,
    story_points: Number(row.story_points || 0),
    completion_mode: row.completion_mode === 'all' ? 'all' : 'any',
    custom_fields: parseJson(row.custom_fields_json, {}),
    children: [],
  };
  if (depth < TEMPLATE_LIMITS.maxDepth) {
    const kids = db
      .prepare('SELECT * FROM tasks WHERE parent_task_id = ? ORDER BY position ASC, created_at ASC')
      .all(row.id)
      .filter((k) => canViewTaskWith(ctx, k));
    for (const kid of kids) {
      if (counter.n >= TEMPLATE_LIMITS.maxTasks) break;
      out.children.push(captureTask(db, ctx, kid, depth + 1, counter));
    }
  }
  return out;
}

function countTasks(node) {
  return 1 + (node.children || []).reduce((sum, c) => sum + countTasks(c), 0);
}

function serializeTemplate(db, row) {
  const payload = parseJson(row.payload_json, {});
  const author = db.prepare('SELECT id, name FROM users WHERE id = ?').get(row.created_by);
  const taskCount =
    row.kind === 'list'
      ? (payload.tasks || []).reduce((sum, t) => sum + countTasks(t.task || {}), 0)
      : payload.task
        ? countTasks(payload.task)
        : 0;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description || '',
    visibility: row.visibility === 'private' ? 'private' : 'org',
    created_by: row.created_by,
    created_by_name: author?.name || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    task_count: taskCount,
    section_names: row.kind === 'list' ? (payload.list?.sections || []) : [],
    preview: row.kind === 'list' ? null : { title: payload.task?.title || '', checklist_count: payload.task?.checklist?.length || 0 },
  };
}

function canSeeTemplate(isAdmin, userId, row) {
  return row.visibility !== 'private' || row.created_by === userId || isAdmin;
}

function canManageTemplate(isAdmin, userId, row) {
  return row.created_by === userId || isAdmin;
}

export function createTaskTemplatesRouter({ db, broadcast }) {
  const router = express.Router();

  function insertTaskFromNode(node, { orgId, user, parentId, position, dueDate, titleOverride, now }) {
    const id = `task-${uuid().slice(0, 8)}`;
    const checklist = (node.checklist || []).map((c) => ({
      id: `sub-${uuid().slice(0, 8)}`,
      text: cleanText(c.text, 500),
      notes: cleanText(c.notes, 2000),
      done: false,
    }));
    db.prepare(
      `INSERT INTO tasks (
        id, org_id, title, description, status, priority, assignee_id, assignee_ids_json, follower_ids_json,
        completion_mode, completed_by_json, due_date, tags_json, subtasks_json, cloud_files_json, project_id,
        parent_task_id, estimate_hours, actual_minutes, story_points, custom_fields_json, position, created_by,
        created_at, visibility
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      cleanText(titleOverride || node.title, 300) || 'Công việc mới',
      String(node.description || ''),
      'todo',
      PRIORITIES.includes(node.priority) ? node.priority : 'medium',
      user.id,
      JSON.stringify([user.id]),
      '[]',
      node.completion_mode === 'all' ? 'all' : 'any',
      '[]',
      dueDate || '',
      JSON.stringify(Array.isArray(node.tags) ? node.tags : []),
      JSON.stringify(checklist),
      '[]',
      'proj-ekotech',
      parentId || null,
      Number(node.estimate_hours ?? 0) || 0,
      0,
      Number(node.story_points || 0),
      JSON.stringify(node.custom_fields && typeof node.custom_fields === 'object' ? node.custom_fields : {}),
      position,
      user.id,
      now,
      'org',
    );
    const created = [id];
    (node.children || []).forEach((child, idx) => {
      created.push(...insertTaskFromNode(child, { orgId, user, parentId: id, position: idx + 1, dueDate: '', now }));
    });
    return created;
  }

  function addToList(listId, sectionId, taskId, position, now) {
    db.prepare(
      `INSERT INTO task_list_items (list_id, task_id, section_id, position, added_at) VALUES (?,?,?,?,?)
       ON CONFLICT(list_id, task_id) DO UPDATE SET section_id = excluded.section_id, position = excluded.position`,
    ).run(listId, taskId, sectionId || null, position, now);
  }

  router.get('/task-templates', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const isAdmin = hasPermission(db, req.user, '*');
    const kind = req.query.kind === 'list' || req.query.kind === 'task' ? req.query.kind : null;
    const rows = db
      .prepare('SELECT * FROM task_templates WHERE org_id = ? ORDER BY updated_at DESC LIMIT 500')
      .all(orgId)
      .filter((r) => (!kind || r.kind === kind) && canSeeTemplate(isAdmin, req.user.id, r));
    res.json(rows.map((r) => serializeTemplate(db, r)));
  });

  router.post('/task-templates', requirePermission(db, 'task:write'), (req, res) => {
    const orgId = getUserOrgId(req);
    const body = req.body || {};
    const name = cleanText(body.name, 120);
    if (!name) return res.status(400).json({ error: 'Đặt tên cho mẫu', code: 'TEMPLATE_NAME_REQUIRED' });
    let visibility = body.visibility === 'private' ? 'private' : 'org';
    const counter = { n: 0, hasPrivate: false };
    const ctx = buildTaskAccessContext(db, req.user, orgId);
    let kind;
    let payload;

    if (body.source_task_id) {
      const row = requireOrgRow(db, 'tasks', String(body.source_task_id), orgId);
      if (!row || !canViewTaskWith(ctx, row)) return res.status(404).json({ error: 'Không tìm thấy công việc' });
      kind = 'task';
      payload = { task: captureTask(db, ctx, row, 1, counter) };
    } else if (body.source_list_id) {
      const list = requireOrgRow(db, 'task_lists', String(body.source_list_id), orgId);
      if (!list || !getTaskListRole(db, list, req.user)) return res.status(404).json({ error: 'Không tìm thấy danh sách' });
      const sections = db.prepare('SELECT * FROM task_list_sections WHERE list_id = ? ORDER BY position ASC, created_at ASC').all(list.id);
      const sectionIndex = new Map(sections.map((s, i) => [s.id, i]));
      const statuses = db
        .prepare('SELECT name, color, category, position FROM task_statuses WHERE list_id = ? AND org_id = ? ORDER BY position ASC')
        .all(list.id, orgId);
      const items = db
        .prepare(
          `SELECT t.*, i.section_id AS list_section_id FROM task_list_items i JOIN tasks t ON t.id = i.task_id
           WHERE i.list_id = ? ORDER BY i.position ASC, i.added_at ASC`,
        )
        .all(list.id)
        .filter((t) => canViewTaskWith(ctx, t));
      const inList = new Set(items.map((t) => t.id));
      const tasks = [];
      for (const t of items) {
        // A child task whose parent is in the list comes along with the parent.
        if (t.parent_task_id && inList.has(t.parent_task_id)) continue;
        if (counter.n >= TEMPLATE_LIMITS.maxTasks) break;
        tasks.push({ section_index: sectionIndex.has(t.list_section_id) ? sectionIndex.get(t.list_section_id) : 0, task: captureTask(db, ctx, t, 1, counter) });
      }
      kind = 'list';
      payload = {
        list: {
          name: list.name,
          description: list.description || '',
          color: list.color || '#0052FF',
          icon: list.icon || 'list',
          restrict_tasks: Number(list.restrict_tasks || 0) === 1,
          sections: sections.map((s) => s.name),
          statuses: statuses.map((s) => ({ name: s.name, color: s.color, category: s.category, position: Number(s.position || 0) })),
        },
        tasks,
      };
    } else {
      return res.status(400).json({ error: 'Chọn công việc hoặc danh sách để lưu làm mẫu', code: 'TEMPLATE_SOURCE_REQUIRED' });
    }

    // A template copied from a private task stays private to its author.
    if (counter.hasPrivate) visibility = 'private';
    const id = `ttpl-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_templates (id, org_id, kind, name, description, visibility, payload_json, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, orgId, kind, name, cleanText(body.description, 500), visibility, JSON.stringify(payload), req.user.id, now, now);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'task_template.create', target_type: 'task_template', target_id: id, detail: { kind, name } });
    const created = serializeTemplate(db, db.prepare('SELECT * FROM task_templates WHERE id = ?').get(id));
    if (visibility === 'org') broadcast('task_template:changed', { id, kind }, null, { orgId });
    res.status(201).json(created);
  });

  function loadTemplate(req, res, { manage = false } = {}) {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM task_templates WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    const isAdmin = hasPermission(db, req.user, '*');
    if (!row || !canSeeTemplate(isAdmin, req.user.id, row)) {
      res.status(404).json({ error: 'Không tìm thấy mẫu', code: 'TEMPLATE_NOT_FOUND' });
      return null;
    }
    if (manage && !canManageTemplate(isAdmin, req.user.id, row)) {
      res.status(403).json({ error: 'Chỉ người tạo mẫu hoặc quản trị viên mới sửa được', code: 'TEMPLATE_READ_ONLY' });
      return null;
    }
    return row;
  }

  router.patch('/task-templates/:id', requirePermission(db, 'task:write'), (req, res) => {
    const row = loadTemplate(req, res, { manage: true });
    if (!row) return;
    const body = req.body || {};
    const name = body.name !== undefined ? cleanText(body.name, 120) : row.name;
    if (!name) return res.status(400).json({ error: 'Đặt tên cho mẫu', code: 'TEMPLATE_NAME_REQUIRED' });
    const description = body.description !== undefined ? cleanText(body.description, 500) : row.description;
    const visibility = body.visibility === 'private' || body.visibility === 'org' ? body.visibility : row.visibility;
    db.prepare('UPDATE task_templates SET name = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ?').run(
      name,
      description,
      visibility,
      new Date().toISOString(),
      row.id,
    );
    broadcast('task_template:changed', { id: row.id, kind: row.kind }, null, { orgId: row.org_id });
    res.json(serializeTemplate(db, db.prepare('SELECT * FROM task_templates WHERE id = ?').get(row.id)));
  });

  router.delete('/task-templates/:id', requirePermission(db, 'task:write'), (req, res) => {
    const row = loadTemplate(req, res, { manage: true });
    if (!row) return;
    db.prepare('DELETE FROM task_templates WHERE id = ?').run(row.id);
    writeAudit(db, { actor_id: req.user.id, org_id: row.org_id, action: 'task_template.delete', target_type: 'task_template', target_id: row.id, detail: { name: row.name } });
    broadcast('task_template:changed', { id: row.id, kind: row.kind, deleted: true }, null, { orgId: row.org_id });
    res.json({ ok: true, id: row.id });
  });

  router.post('/task-templates/:id/apply', requirePermission(db, 'task:write'), (req, res) => {
    const row = loadTemplate(req, res);
    if (!row) return;
    const orgId = row.org_id;
    const payload = parseJson(row.payload_json, {});
    const body = req.body || {};
    const now = new Date().toISOString();
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.due_date || '')) ? String(body.due_date) : '';

    if (row.kind === 'task') {
      if (!payload.task) return res.status(400).json({ error: 'Mẫu bị hỏng', code: 'TEMPLATE_BROKEN' });
      let list = null;
      let sectionId = null;
      if (body.list_id) {
        list = requireOrgRow(db, 'task_lists', String(body.list_id), orgId);
        if (!list || !canEditTaskList(getTaskListRole(db, list, req.user))) {
          return res.status(403).json({ error: 'Bạn không thêm được công việc vào danh sách này' });
        }
        if (body.section_id) {
          const sec = db.prepare('SELECT id FROM task_list_sections WHERE id = ? AND list_id = ?').get(String(body.section_id), list.id);
          if (!sec) return res.status(400).json({ error: 'Nhóm không thuộc danh sách này' });
          sectionId = sec.id;
        } else {
          sectionId = db.prepare('SELECT id FROM task_list_sections WHERE list_id = ? ORDER BY position ASC LIMIT 1').get(list.id)?.id || null;
        }
      }
      let ids;
      db.exec('BEGIN');
      try {
        const maxPos = db.prepare("SELECT MAX(position) AS m FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ?").get(orgId)?.m ?? 0;
        ids = insertTaskFromNode(payload.task, { orgId, user: req.user, parentId: null, position: Number(maxPos) + 1, dueDate, titleOverride: body.title, now });
        if (list) {
          const maxItem = db.prepare('SELECT MAX(position) AS m FROM task_list_items WHERE list_id = ?').get(list.id)?.m ?? 0;
          addToList(list.id, sectionId, ids[0], Number(maxItem) + 1000, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      const tasks = ids.map((id) => serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)));
      tasks.forEach((t, idx) => broadcast('task:created', t, null, { orgId, rollup: idx === 0 ? undefined : false }));
      if (list) broadcast('task_list:updated', serializeTaskList(db, list, req.user), null, { orgId });
      return res.status(201).json({ task: tasks[0], tasks });
    }

    // List template: a new list with the template's sections, statuses and tasks.
    const tpl = payload.list || {};
    const listId = `tlist-${uuid().slice(0, 8)}`;
    const name = cleanText(body.name, 120) || cleanText(tpl.name, 120) || row.name;
    const createdIds = [];
    db.exec('BEGIN');
    try {
      db.prepare(
        'INSERT INTO task_lists (id, org_id, name, description, color, icon, owner_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(listId, orgId, name, String(tpl.description || ''), String(tpl.color || '#0052FF'), String(tpl.icon || 'list'), req.user.id, now, now);
      if (tpl.restrict_tasks) db.prepare('UPDATE task_lists SET restrict_tasks = 1 WHERE id = ?').run(listId);
      db.prepare('INSERT OR REPLACE INTO task_list_members (list_id, user_id, role, added_at) VALUES (?,?,?,?)').run(listId, req.user.id, 'owner', now);
      const sectionNames = (Array.isArray(tpl.sections) && tpl.sections.length ? tpl.sections : ['Mặc định']).map((s) => cleanText(s, 120) || 'Mặc định');
      const sectionIds = sectionNames.map((secName, idx) => {
        const sid = `tsec-${uuid().slice(0, 8)}`;
        db.prepare('INSERT INTO task_list_sections (id, list_id, name, position, created_at) VALUES (?,?,?,?,?)').run(sid, listId, secName, (idx + 1) * 1000, now);
        return sid;
      });
      for (const st of Array.isArray(tpl.statuses) ? tpl.statuses : []) {
        if (!STATUS_CATEGORIES.includes(st.category) || !cleanText(st.name, 60)) continue;
        db.prepare(
          'INSERT INTO task_statuses (id, org_id, list_id, name, color, category, position, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        ).run(`tst-${uuid().slice(0, 8)}`, orgId, listId, cleanText(st.name, 60), String(st.color || '#667085'), st.category, Number(st.position || 0), req.user.id, now);
      }
      let pos = 0;
      for (const entry of Array.isArray(payload.tasks) ? payload.tasks : []) {
        if (!entry?.task) continue;
        const ids = insertTaskFromNode(entry.task, { orgId, user: req.user, parentId: null, position: pos + 1, dueDate: '', now });
        pos += 1;
        const sid = sectionIds[Number(entry.section_index) || 0] || sectionIds[0];
        addToList(listId, sid, ids[0], pos * 1000, now);
        createdIds.push(...ids);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    const tasks = createdIds.map((id) => serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)));
    tasks.forEach((t) => broadcast('task:created', t, null, { orgId, rollup: false }));
    const list = serializeTaskList(db, db.prepare('SELECT * FROM task_lists WHERE id = ?').get(listId), req.user);
    broadcast('task_list:updated', list, null, { orgId });
    broadcast('task_status:updated', { org_id: orgId, list_id: listId }, null, { orgId });
    res.status(201).json({ list, tasks });
  });

  return router;
}
