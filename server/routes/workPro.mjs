import express from 'express';
import { v4 as uuid } from 'uuid';
import { parseJson, recordTaskActivity, serializeOkr, serializeTask, toVnDateParts } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { createNotification } from './enterprise.mjs';
import { dispatchWebhookEvent } from '../utils/webhooks.mjs';
import { TASK_READONLY_ERROR, buildTaskAccessContext, canEditTask, canViewTask, canViewTaskWith, filterVisibleTasks } from '../utils/taskAccess.mjs';
import { VALID_RECURRENCE_RULES, spawnNextRecurringInstance } from '../utils/taskEngine.mjs';
import {
  computeKrProgress,
  computeOkrWithProgress,
  getCurrentVnQuarter,
  isUserInOrg,
  normalizeKeyResults,
  requireOrgRow,
  runScheduledOkrReminders,
} from '../utils/guards.mjs';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_CAPACITY_HOURS_PER_DAY = 8;

/** True when adding edge task -> dependsOn would create a cycle (dependsOn already reaches task). */
export function wouldCreateCycle(edges, taskId, dependsOnId) {
  if (taskId === dependsOnId) return true;
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.task_id)) adj.set(e.task_id, []);
    adj.get(e.task_id).push(e.depends_on_task_id);
  }
  const queue = [dependsOnId];
  const seen = new Set();
  while (queue.length) {
    const cur = queue.shift();
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const nxt of adj.get(cur) || []) queue.push(nxt);
  }
  return false;
}

function businessDaysBetween(startIso, endIso) {
  const start = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso}T00:00:00Z`);
  let count = 0;
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}

export function createWorkProRouter({ db, broadcast }) {
  const router = express.Router();

  // 404 when the caller may not see the task, 403 when they may only view it.
  function denyTaskEdit(req, res, task) {
    if (!task || !canViewTask(db, req.user, task)) {
      res.status(404).json({ error: 'Không tìm thấy công việc' });
      return true;
    }
    if (!canEditTask(db, req.user, task)) {
      res.status(403).json({ error: TASK_READONLY_ERROR, code: 'TASK_READ_ONLY' });
      return true;
    }
    return false;
  }
  const today = () => toVnDateParts(new Date().toISOString()).workDate;

  db.exec(`
    CREATE TABLE IF NOT EXISTS task_custom_fields (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL DEFAULT 'org-ekotech',
      name TEXT NOT NULL,
      field_type TEXT NOT NULL DEFAULT 'text',
      options_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deal_activities (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL DEFAULT 'org-ekotech',
      deal_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      activity_type TEXT NOT NULL DEFAULT 'note',
      content TEXT NOT NULL,
      next_action_date TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS okr_checkins (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL DEFAULT 'org-ekotech',
      okr_id TEXT NOT NULL,
      kr_id TEXT,
      user_id TEXT NOT NULL,
      progress INTEGER NOT NULL DEFAULT 0,
      confidence TEXT NOT NULL DEFAULT 'medium',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  const ensureCol = (tbl, col, sql) => {
    const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col} ${sql}`);
  };
  ensureCol('tasks', 'recurrence_rule', "TEXT DEFAULT 'none'");
  ensureCol('tasks', 'okr_kr_id', 'TEXT');
  ensureCol('okrs', 'parent_okr_id', 'TEXT');
  ensureCol('okrs', 'weight', 'REAL NOT NULL DEFAULT 1');
  ensureCol('okrs', 'last_reminder_at', 'TEXT');
  ensureCol('okr_checkins', 'current_value', 'REAL');
  ensureCol('deals', 'probability', 'INTEGER NOT NULL DEFAULT 30');
  ensureCol('deals', 'contact_name', "TEXT NOT NULL DEFAULT ''");
  ensureCol('deals', 'contact_email', "TEXT NOT NULL DEFAULT ''");

  function serializeSprint(row) {
    if (!row) return null;
    const tasks = db.prepare('SELECT status, story_points FROM tasks WHERE sprint_id = ?').all(row.id);
    const totalPts = tasks.reduce((s, t) => s + Number(t.story_points || 0), 0);
    const donePts = tasks.filter((t) => t.status === 'done').reduce((s, t) => s + Number(t.story_points || 0), 0);
    return {
      ...row,
      task_count: tasks.length,
      done_count: tasks.filter((t) => t.status === 'done').length,
      total_points: totalPts,
      done_points: donePts,
      progress: totalPts > 0 ? Math.round((donePts / totalPts) * 100) : tasks.length ? Math.round((tasks.filter((t) => t.status === 'done').length / tasks.length) * 100) : 0,
    };
  }

  function okrWithProgress(row) {
    return computeOkrWithProgress(db, row, serializeOkr);
  }

  function broadcastOkrAndAncestors(okrId, orgId, eventName = 'okr:updated') {
    const first = db.prepare('SELECT * FROM okrs WHERE id = ?').get(okrId);
    if (!first) return null;
    const computedFirst = okrWithProgress(first);
    broadcast(eventName, computedFirst, null, { orgId });
    let curParentId = first.parent_okr_id;
    let hops = 0;
    const seen = new Set([first.id]);
    while (curParentId && !seen.has(curParentId) && hops < 10) {
      seen.add(curParentId);
      hops += 1;
      const pRow = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(curParentId, orgId);
      if (!pRow) break;
      broadcast('okr:updated', okrWithProgress(pRow), null, { orgId });
      curParentId = pRow.parent_okr_id;
    }
    return computedFirst;
  }

  // ---------- Sprints ----------
  router.get('/sprints', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const params = [orgId];
    let sql = 'SELECT * FROM task_sprints WHERE org_id = ?';
    if (req.query.project_id) {
      sql += ' AND project_id = ?';
      params.push(String(req.query.project_id));
    }
    sql += " ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, start_date DESC";
    res.json(db.prepare(sql).all(...params).map(serializeSprint));
  });

  router.post('/sprints', requireNonGuest, (req, res) => {
    const { name, goal = '', project_id = null, start_date, end_date } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập tên Sprint' });
    if (!ISO_DATE.test(String(start_date)) || !ISO_DATE.test(String(end_date))) return res.status(400).json({ error: 'Ngày bắt đầu/kết thúc không hợp lệ' });
    if (start_date > end_date) return res.status(400).json({ error: 'Ngày kết thúc phải sau ngày bắt đầu' });
    // The project must belong to this company. Without one, use the company's first project
    // (it used to default to the demo company's 'proj-ekotech' for everyone).
    const sprintOrgId = getUserOrgId(req);
    const project = project_id
      ? db.prepare("SELECT id FROM task_projects WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(String(project_id), sprintOrgId)
      : db.prepare("SELECT id FROM task_projects WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC LIMIT 1").get(sprintOrgId);
    if (!project) {
      return res
        .status(project_id ? 404 : 400)
        .json({ error: project_id ? 'Không tìm thấy dự án' : 'Hãy tạo một dự án trước khi tạo Sprint', code: project_id ? 'PROJECT_NOT_FOUND' : 'PROJECT_REQUIRED' });
    }
    const id = `spr-${uuid().slice(0, 8)}`;
    const status = start_date <= today() && end_date >= today() ? 'active' : 'planned';
    db.prepare('INSERT INTO task_sprints (id, org_id, project_id, name, goal, start_date, end_date, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(
      id, sprintOrgId, project.id, String(name).trim(), String(goal), start_date, end_date, status, new Date().toISOString(),
    );
    const sprint = serializeSprint(db.prepare('SELECT * FROM task_sprints WHERE id = ?').get(id));
    broadcast('sprint:updated', sprint, null, { orgId: getUserOrgId(req) });
    res.status(201).json(sprint);
  });

  router.patch('/sprints/:id', requireNonGuest, (req, res) => {
    const sp = db.prepare('SELECT * FROM task_sprints WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!sp) return res.status(404).json({ error: 'Không tìm thấy Sprint' });
    const { name, goal, status } = req.body || {};
    if (status && !['planned', 'active', 'completed'].includes(status)) return res.status(400).json({ error: 'Trạng thái Sprint không hợp lệ' });
    db.prepare('UPDATE task_sprints SET name = ?, goal = ?, status = ? WHERE id = ?').run(name ? String(name).trim() : sp.name, goal ?? sp.goal, status || sp.status, sp.id);
    const sprint = serializeSprint(db.prepare('SELECT * FROM task_sprints WHERE id = ?').get(sp.id));
    broadcast('sprint:updated', sprint, null, { orgId: getUserOrgId(req) });
    res.json(sprint);
  });

  router.post('/sprints/:id/complete', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const sp = db.prepare('SELECT * FROM task_sprints WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!sp) return res.status(404).json({ error: 'Không tìm thấy Sprint' });
    if (sp.status === 'completed') return res.status(409).json({ error: 'Sprint này đã kết thúc' });
    const { rollover_to = null } = req.body || {};
    if (rollover_to) {
      const target = db.prepare("SELECT id FROM task_sprints WHERE id = ? AND org_id = ? AND status != 'completed'").get(rollover_to, orgId);
      if (!target) return res.status(400).json({ error: 'Sprint nhận việc chuyển tiếp không hợp lệ' });
    }
    const unfinished = db.prepare("SELECT id FROM tasks WHERE sprint_id = ? AND status != 'done'").all(sp.id);
    db.prepare("UPDATE tasks SET sprint_id = ? WHERE sprint_id = ? AND status != 'done'").run(rollover_to, sp.id);
    db.prepare("UPDATE task_sprints SET status = 'completed' WHERE id = ?").run(sp.id);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'sprint.complete', target_type: 'sprint', target_id: sp.id, detail: { moved: unfinished.length, rollover_to } });
    for (const t of unfinished) broadcast('task:updated', serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id)), null, { orgId });
    const sprint = serializeSprint(db.prepare('SELECT * FROM task_sprints WHERE id = ?').get(sp.id));
    broadcast('sprint:updated', sprint, null, { orgId });
    dispatchWebhookEvent(db, orgId, 'sprint.completed', { id: sp.id, name: sp.name, moved_tasks: unfinished.length });
    res.json({ sprint, moved_task_ids: unfinished.map((t) => t.id) });
  });

  router.post('/tasks/:id/sprint', requireNonGuest, (req, res) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
    if (!task) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    if (denyTaskEdit(req, res, task)) return;
    const { sprint_id = null, story_points } = req.body || {};
    if (sprint_id && !db.prepare('SELECT id FROM task_sprints WHERE id = ? AND org_id = ?').get(sprint_id, getUserOrgId(req))) {
      return res.status(404).json({ error: 'Không tìm thấy Sprint' });
    }
    const pts = story_points === undefined ? task.story_points : Number(story_points);
    if (!Number.isInteger(pts) || pts < 0 || pts > 100) return res.status(400).json({ error: 'Điểm ước lượng phải là số nguyên 0–100' });
    db.prepare('UPDATE tasks SET sprint_id = ?, story_points = ? WHERE id = ?').run(sprint_id, pts, task.id);
    const updated = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id));
    broadcast('task:updated', updated, null, { orgId: getUserOrgId(req) });
    res.json(updated);
  });

  // ---------- Dependencies ----------
  function depsFor(taskId) {
    const blockedBy = db
      .prepare('SELECT d.id, d.depends_on_task_id as task_id, t.title, t.status FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ?')
      .all(taskId);
    const blocking = db
      .prepare('SELECT d.id, d.task_id as task_id, t.title, t.status FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on_task_id = ?')
      .all(taskId);
    return { blocked_by: blockedBy, blocking, is_blocked: blockedBy.some((b) => b.status !== 'done') };
  }

  router.get('/tasks/dependencies/all', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare('SELECT d.task_id, d.depends_on_task_id, t.status as blocker_status FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.org_id = ?')
      .all(orgId);
    const taskCache = new Map();
    const canSee = (tid) => {
      if (taskCache.has(tid)) return taskCache.get(tid);
      const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(tid);
      const ok = Boolean(t && canViewTask(db, req.user, t));
      taskCache.set(tid, ok);
      return ok;
    };
    res.json(rows.filter((r) => canSee(r.task_id) && canSee(r.depends_on_task_id)));
  });

  router.get('/tasks/:id/dependencies', requireAuth, (req, res) => {
    const depTask = requireOrgRow(db, 'tasks', req.params.id, getUserOrgId(req));
    if (!depTask || !canViewTask(db, req.user, depTask)) {
      return res.status(404).json({ error: 'Không tìm thấy công việc' });
    }
    res.json(depsFor(req.params.id));
  });

  router.post('/tasks/:id/dependencies', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const taskId = req.params.id;
    const { depends_on_task_id } = req.body || {};
    const task = requireOrgRow(db, 'tasks', taskId, orgId);
    const blocker = requireOrgRow(db, 'tasks', depends_on_task_id, orgId);
    if (!task || !blocker || !canViewTask(db, req.user, blocker)) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    if (denyTaskEdit(req, res, task)) return;
    if (taskId === depends_on_task_id) return res.status(400).json({ error: 'Công việc không thể phụ thuộc chính nó' });
    const edges = db.prepare('SELECT task_id, depends_on_task_id FROM task_dependencies').all();
    if (edges.some((e) => e.task_id === taskId && e.depends_on_task_id === depends_on_task_id)) {
      return res.status(409).json({ error: 'Liên kết phụ thuộc này đã tồn tại' });
    }
    if (wouldCreateCycle(edges, taskId, depends_on_task_id)) {
      return res.status(400).json({ error: 'Không thể thêm: liên kết này tạo vòng phụ thuộc khép kín' });
    }
    db.prepare('INSERT INTO task_dependencies (id, org_id, task_id, depends_on_task_id, dep_type, created_at) VALUES (?,?,?,?,?,?)').run(
      `tdep-${uuid().slice(0, 8)}`, orgId, taskId, depends_on_task_id, 'blocks', new Date().toISOString(),
    );
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'task.dependency.add', target_type: 'task', target_id: taskId, detail: { depends_on_task_id } });
    const result = depsFor(taskId);
    broadcast('task:dependencies', { task_id: taskId, ...result }, null, { orgId });
    res.status(201).json(result);
  });

  router.delete('/tasks/:id/dependencies/:depTaskId', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const task = requireOrgRow(db, 'tasks', req.params.id, orgId);
    if (!task) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    if (denyTaskEdit(req, res, task)) return;
    const info = db
      .prepare("DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .run(req.params.id, req.params.depTaskId, orgId);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy liên kết phụ thuộc' });
    const result = depsFor(req.params.id);
    broadcast('task:dependencies', { task_id: req.params.id, ...result }, null, { orgId });
    res.json(result);
  });

  // Guard: block moving a task to "done" while blockers are unfinished (registered before legacy PATCH /tasks/:id).
  router.patch('/tasks/:id', requireAuth, (req, res, next) => {
    const existingTask = requireOrgRow(db, 'tasks', req.params.id, getUserOrgId(req));
    if (!existingTask || !canViewTask(db, req.user, existingTask)) {
      return res.status(404).json({ error: 'Không tìm thấy công việc' });
    }
    if (req.body?.status === 'done' && req.query.force !== '1') {
      const open = db
        .prepare("SELECT t.title FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND t.status != 'done'")
        .all(req.params.id);
      if (open.length) {
        return res.status(409).json({ error: `Chưa thể hoàn thành: còn bị chặn bởi “${open[0].title}”${open.length > 1 ? ` và ${open.length - 1} việc khác` : ''}` });
      }
    }
    next();
  });

  // ---------- Workload ----------
  router.get('/work/workload', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const start = ISO_DATE.test(String(req.query.start || '')) ? String(req.query.start) : today();
    const endDefault = new Date(`${start}T00:00:00Z`);
    endDefault.setUTCDate(endDefault.getUTCDate() + 13);
    const end = ISO_DATE.test(String(req.query.end || '')) ? String(req.query.end) : endDefault.toISOString().slice(0, 10);
    if (start > end) return res.status(400).json({ error: 'Khoảng thời gian không hợp lệ' });
    const workdays = businessDaysBetween(start, end);
    const users = db
      .prepare(
        `SELECT id, name, avatar_color, department, role_key FROM users
         WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'
           AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))
         ORDER BY name`,
      )
      .all(orgId, orgId);
    const openTasks = db
      .prepare("SELECT * FROM tasks WHERE status != 'done' AND assignee_id IS NOT NULL AND COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    const workloadCtx = buildTaskAccessContext(db, req.user, orgId);
    const leaves = db
      .prepare("SELECT requester_id, custom_fields_json, date_range FROM approvals WHERE type = 'leave' AND status = 'approved'")
      .all();
    const rows = users.map((u) => {
      const mine = openTasks.filter((t) => t.assignee_id === u.id && (!t.due_date || (t.due_date.slice(0, 10) <= end)));
      const leaveDays = leaves
        .filter((l) => l.requester_id === u.id)
        .filter((l) => {
          const d = String(l.date_range || '').match(/\d{4}-\d{2}-\d{2}/)?.[0];
          return d && d >= start && d <= end;
        })
        .reduce((s, l) => s + Math.max(0, Number(parseJson(l.custom_fields_json, {}).leave_days || 1)), 0);
      const capacity = Math.max(0, (workdays - leaveDays) * DEFAULT_CAPACITY_HOURS_PER_DAY);
      const assigned = mine.reduce((s, t) => s + Math.max(0, Number(t.estimate_hours || 0) - Number(t.actual_minutes || 0) / 60), 0);
      const load = capacity > 0 ? Math.round((assigned / capacity) * 100) : assigned > 0 ? 999 : 0;
      return {
        user_id: u.id,
        name: u.name,
        avatar_color: u.avatar_color,
        department: u.department,
        capacity_hours: Math.round(capacity * 10) / 10,
        assigned_hours: Math.round(assigned * 10) / 10,
        leave_days: leaveDays,
        load_percent: load,
        level: load > 100 ? 'overloaded' : load >= 75 ? 'busy' : 'available',
        overdue_count: mine.filter((t) => t.due_date && t.due_date.slice(0, 10) < today()).length,
        // Hours count every open task; titles only show for tasks the viewer may see.
        tasks: mine
          .filter((t) => canViewTaskWith(workloadCtx, t))
          .map((t) => ({ id: t.id, title: t.title, estimate_hours: Number(t.estimate_hours || 0), due_date: t.due_date, priority: t.priority, status: t.status })),
        hidden_task_count: mine.filter((t) => !canViewTaskWith(workloadCtx, t)).length,
      };
    });
    res.json({ start, end, workdays, hours_per_day: DEFAULT_CAPACITY_HOURS_PER_DAY, members: rows });
  });

  // ---------- OKR ----------
  router.get('/okrs/cycles', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const current = getCurrentVnQuarter();
    const curYear = Number(current.slice(-4)) || new Date().getFullYear();
    const dbCycles = db
      .prepare('SELECT DISTINCT quarter FROM okrs WHERE org_id = ? AND quarter IS NOT NULL')
      .all(orgId)
      .map((r) => String(r.quarter || '').trim())
      .filter(Boolean);
    const base = [
      `Q1 ${curYear}`,
      `Q2 ${curYear}`,
      `Q3 ${curYear}`,
      `Q4 ${curYear}`,
      `Cả năm ${curYear}`,
      `Q1 ${curYear + 1}`,
      `Q2 ${curYear + 1}`,
      `Q3 ${curYear + 1}`,
      `Q4 ${curYear + 1}`,
      `Cả năm ${curYear + 1}`,
    ];
    const seen = new Set();
    const cycles = [];
    for (const c of [current, ...dbCycles, ...base]) {
      if (!seen.has(c)) {
        seen.add(c);
        cycles.push(c);
      }
    }
    res.json({ current, cycles });
  });

  router.post('/okrs/reminders/run-now', requireAuth, (req, res) => {
    const canTrigger = hasPermission(db, req.user, '*') || hasPermission(db, req.user, 'approval:decide');
    if (!canTrigger) {
      return res.status(403).json({ error: 'Chỉ quản lý hoặc quản trị viên mới có quyền gửi nhắc nhở check-in OKR' });
    }
    const orgId = getUserOrgId(req);
    const daysThreshold = req.body?.days_threshold !== undefined ? Math.max(0, Number(req.body.days_threshold) || 0) : 7;
    const result = runScheduledOkrReminders({
      db,
      broadcast,
      createNotification,
      orgId,
      daysThreshold,
    });
    res.json(result);
  });

  router.get('/okrs', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const quarter = String(req.query.quarter || '').trim();
    const rows =
      quarter && quarter !== 'all'
        ? db.prepare('SELECT * FROM okrs WHERE org_id = ? AND quarter = ? ORDER BY updated_at DESC').all(orgId, quarter)
        : db.prepare('SELECT * FROM okrs WHERE org_id = ? ORDER BY updated_at DESC').all(orgId);
    res.json(rows.map(okrWithProgress));
  });

  router.post('/okrs', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const {
      objective,
      owner_dept = 'Chung',
      quarter,
      key_results = [],
      owner_id = null,
      progress_mode = 'manual',
      status = 'on_track',
      weight = 1,
      parent_okr_id = null,
    } = req.body || {};
    if (!String(objective || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập mục tiêu' });
    if (!['manual', 'auto_tasks'].includes(progress_mode)) return res.status(400).json({ error: 'Cách tính tiến độ không hợp lệ' });
    if (!['on_track', 'at_risk', 'off_track', 'done'].includes(status)) return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    if (!Array.isArray(key_results) || key_results.length > 10) return res.status(400).json({ error: 'Tối đa 10 kết quả then chốt' });
    const parsedWeight = Number(weight ?? 1);
    if (!Number.isFinite(parsedWeight) || parsedWeight <= 0) return res.status(400).json({ error: 'Trọng số OKR phải lớn hơn 0' });
    const resolvedOwnerId = owner_id || req.user.id;
    if (resolvedOwnerId && !isUserInOrg(db, resolvedOwnerId, orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy người phụ trách trong tổ chức' });
    }
    if (parent_okr_id) {
      const parentRow = requireOrgRow(db, 'okrs', parent_okr_id, orgId);
      if (!parentRow) return res.status(404).json({ error: 'Không tìm thấy OKR cấp trên' });
    }
    const cleanQuarter = String(quarter || '').trim() || getCurrentVnQuarter();
    const krs = normalizeKeyResults(key_results);
    const id = `okr-${uuid().slice(0, 8)}`;
    db.prepare(
      'INSERT INTO okrs (id, org_id, objective, owner_dept, quarter, key_results_json, owner_id, parent_okr_id, status, progress_mode, weight, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      orgId,
      String(objective).trim(),
      String(owner_dept || 'Chung').trim() || 'Chung',
      cleanQuarter,
      JSON.stringify(krs),
      resolvedOwnerId,
      parent_okr_id || null,
      status,
      progress_mode,
      parsedWeight,
      new Date().toISOString(),
    );
    const okr = okrWithProgress(db.prepare('SELECT * FROM okrs WHERE id = ?').get(id));
    broadcast('okr:created', okr, null, { orgId });
    broadcast('okr:updated', okr, null, { orgId });
    if (parent_okr_id) broadcastOkrAndAncestors(parent_okr_id, orgId);
    res.status(201).json(okr);
  });

  router.patch('/okrs/:id/details', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mục tiêu' });
    const canEdit =
      !row.owner_id ||
      row.owner_id === req.user.id ||
      hasPermission(db, req.user, '*') ||
      hasPermission(db, req.user, 'approval:decide');
    if (!canEdit) return res.status(403).json({ error: 'Chỉ chủ sở hữu OKR hoặc Quản lý mới được chỉnh sửa mục tiêu' });

    const { objective, status, progress_mode, key_results, owner_id, owner_dept, quarter, weight, parent_okr_id } = req.body || {};
    if (objective !== undefined && !String(objective).trim()) return res.status(400).json({ error: 'Tiêu đề mục tiêu không được để trống' });
    if (status !== undefined && !['on_track', 'at_risk', 'off_track', 'done'].includes(status)) return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    if (progress_mode !== undefined && !['manual', 'auto_tasks'].includes(progress_mode)) return res.status(400).json({ error: 'Cách tính tiến độ không hợp lệ' });
    if (key_results !== undefined && (!Array.isArray(key_results) || key_results.length > 10)) {
      return res.status(400).json({ error: 'Tối đa 10 kết quả then chốt' });
    }
    const nextWeight = weight !== undefined ? Number(weight) : Number(row.weight ?? 1);
    if (!Number.isFinite(nextWeight) || nextWeight <= 0) return res.status(400).json({ error: 'Trọng số OKR phải lớn hơn 0' });
    let nextOwnerId = row.owner_id;
    if (owner_id !== undefined) {
      if (owner_id && !isUserInOrg(db, owner_id, orgId)) {
        return res.status(404).json({ error: 'Không tìm thấy người phụ trách trong tổ chức' });
      }
      nextOwnerId = owner_id || null;
    }
    let nextParentId = row.parent_okr_id || null;
    if (parent_okr_id !== undefined) {
      if (parent_okr_id === row.id) return res.status(400).json({ error: 'Mục tiêu không thể liên kết làm cha của chính nó' });
      if (parent_okr_id) {
        let cur = db.prepare('SELECT id, parent_okr_id FROM okrs WHERE id = ? AND org_id = ?').get(parent_okr_id, orgId);
        if (!cur) return res.status(404).json({ error: 'Không tìm thấy mục tiêu cấp trên' });
        const seen = new Set([row.id]);
        while (cur) {
          if (seen.has(cur.id)) return res.status(400).json({ error: 'Liên kết này tạo vòng lặp phân cấp mục tiêu' });
          seen.add(cur.id);
          cur = cur.parent_okr_id ? db.prepare('SELECT id, parent_okr_id FROM okrs WHERE id = ? AND org_id = ?').get(cur.parent_okr_id, orgId) : null;
        }
      }
      nextParentId = parent_okr_id || null;
    }

    const krJson = Array.isArray(key_results) ? JSON.stringify(normalizeKeyResults(key_results)) : row.key_results_json;
    const prevParentId = row.parent_okr_id || null;
    db.prepare(
      'UPDATE okrs SET objective = ?, owner_id = ?, owner_dept = ?, quarter = ?, status = ?, progress_mode = ?, weight = ?, parent_okr_id = ?, key_results_json = ?, updated_at = ? WHERE id = ?',
    ).run(
      objective !== undefined ? String(objective).trim() : row.objective,
      nextOwnerId,
      owner_dept !== undefined ? String(owner_dept || 'Chung').trim() || 'Chung' : row.owner_dept,
      quarter !== undefined ? String(quarter).trim() || row.quarter : row.quarter,
      status || row.status || 'on_track',
      progress_mode || row.progress_mode || 'manual',
      nextWeight,
      nextParentId,
      krJson,
      new Date().toISOString(),
      row.id,
    );
    const okr = broadcastOkrAndAncestors(row.id, orgId);
    if (prevParentId && prevParentId !== nextParentId) {
      broadcastOkrAndAncestors(prevParentId, orgId);
    }
    res.json(okr);
  });

  router.post('/okrs/:id/link-task', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mục tiêu' });
    const { task_id, kr_id = null, unlink = false } = req.body || {};
    const task = requireOrgRow(db, 'tasks', task_id, orgId);
    if (!task) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    if (!unlink && kr_id) {
      const krs = normalizeKeyResults(parseJson(row.key_results_json, []), row.id.slice(-4));
      if (!krs.some((kr) => kr.id === kr_id)) {
        return res.status(400).json({ error: 'Kết quả then chốt (kr_id) không thuộc OKR này' });
      }
    }
    db.prepare('UPDATE tasks SET okr_id = ?, okr_kr_id = ? WHERE id = ?').run(unlink ? null : row.id, unlink ? null : kr_id || null, task.id);
    const okr = broadcastOkrAndAncestors(row.id, orgId);
    res.json(okr);
  });

  router.delete('/okrs/:id', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mục tiêu' });
    const canDelete = row.owner_id === req.user.id || hasPermission(db, req.user, '*');
    if (!canDelete) return res.status(403).json({ error: 'Chỉ chủ sở hữu OKR hoặc Quản trị viên mới được xóa mục tiêu' });
    db.prepare('DELETE FROM okrs WHERE id = ? AND org_id = ?').run(row.id, orgId);
    db.prepare('UPDATE tasks SET okr_id = NULL, okr_kr_id = NULL WHERE okr_id = ?').run(row.id);
    db.prepare('UPDATE okrs SET parent_okr_id = NULL WHERE parent_okr_id = ? AND org_id = ?').run(row.id, orgId);
    db.prepare('DELETE FROM okr_checkins WHERE okr_id = ?').run(row.id);
    broadcast('okr:deleted', { id: row.id }, null, { orgId });
    if (row.parent_okr_id) broadcastOkrAndAncestors(row.parent_okr_id, orgId);
    res.json({ ok: true });
  });

  // ---------- Executive summary ----------
  router.get('/work/executive-summary', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const t = today();
    // Only this company's data, and only tasks the viewer may see. Guests (CTV/KOC)
    // get their own tasks and nothing about revenue, approvals or attendance.
    const isGuest = req.user.role_key === 'guest';
    const tasks = filterVisibleTasks(
      db,
      req.user,
      db.prepare("SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ?").all(orgId),
      orgId,
    );
    const deals = isGuest ? [] : db.prepare('SELECT stage, value_vnd FROM deals WHERE org_id = ?').all(orgId);
    const okrs = isGuest ? [] : db.prepare('SELECT * FROM okrs WHERE org_id = ?').all(orgId).map(okrWithProgress);
    const pendingApprovals = isGuest
      ? { c: 0, s: 0 }
      : db.prepare("SELECT COUNT(*) as c, COALESCE(SUM(amount_vnd),0) as s FROM approvals WHERE status = 'pending' AND COALESCE(org_id,'org-ekotech') = ?").get(orgId);
    const lateToday = isGuest
      ? 0
      : db
          .prepare(
            `SELECT COUNT(*) as c FROM checkins c
             WHERE COALESCE(c.work_date, substr(c.checked_in_at,1,10)) = ? AND c.status_tag = 'late'
               AND c.user_id IN (SELECT user_id FROM organization_members WHERE org_id = ?
                                 UNION SELECT id FROM users WHERE COALESCE(active_org_id, 'org-ekotech') = ?)`,
          )
          .get(t, orgId, orgId)?.c || 0;
    res.json({
      tasks: {
        total: tasks.length,
        done: tasks.filter((x) => x.status === 'done').length,
        overdue: tasks.filter((x) => x.status !== 'done' && x.due_date && x.due_date.slice(0, 10) < t).length,
        urgent_open: tasks.filter((x) => x.status !== 'done' && x.priority === 'urgent').length,
      },
      pipeline: {
        open_value_vnd: deals.filter((d) => d.stage !== 'won').reduce((s, d) => s + Number(d.value_vnd || 0), 0),
        won_value_vnd: deals.filter((d) => d.stage === 'won').reduce((s, d) => s + Number(d.value_vnd || 0), 0),
        by_stage: ['lead', 'proposal', 'negotiation', 'won'].map((stage) => ({
          stage,
          count: deals.filter((d) => d.stage === stage).length,
          value_vnd: deals.filter((d) => d.stage === stage).reduce((s, d) => s + Number(d.value_vnd || 0), 0),
        })),
      },
      okrs: {
        count: okrs.length,
        avg_progress: okrs.length ? Math.round(okrs.reduce((s, o) => s + o.progress, 0) / okrs.length) : 0,
        at_risk: okrs.filter((o) => o.status === 'at_risk' || o.status === 'off_track').length,
      },
      approvals: { pending: pendingApprovals?.c || 0, pending_amount_vnd: pendingApprovals?.s || 0 },
      attendance: { late_today: lateToday },
    });
  });

  // Notify assignee when a blocker is completed (unblocked).
  router.post('/tasks/:id/notify-unblocked', requireNonGuest, (req, res) => {
    const blocker = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
    if (!blocker || (blocker.org_id || 'org-ekotech') !== getUserOrgId(req) || !canViewTask(db, req.user, blocker)) {
      return res.status(404).json({ error: 'Không tìm thấy task' });
    }
    const dependents = db
      .prepare('SELECT t.id, t.title, t.assignee_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on_task_id = ?')
      .all(req.params.id);
    let notified = 0;
    for (const dep of dependents) {
      const stillBlocked = db
        .prepare("SELECT 1 FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND t.status != 'done'")
        .get(dep.id);
      if (!stillBlocked && dep.assignee_id) {
        createNotification(db, broadcast, { user_id: dep.assignee_id, org_id: blocker.org_id || getUserOrgId(req), type: 'task', title: `Đã có thể bắt đầu: ${dep.title}`, body: 'Các việc chặn trước đó đã hoàn thành.', target_tab: 'tasks', target_id: dep.id });
        notified += 1;
      }
    }
    res.json({ notified });
  });

  // ---------- Task Custom Fields, Recurrence & Meta ----------
  router.get('/tasks/custom-fields', requireAuth, (req, res) => {
    const rows = db.prepare('SELECT * FROM task_custom_fields WHERE org_id = ? ORDER BY created_at ASC').all(getUserOrgId(req));
    res.json(rows.map((r) => ({ ...r, options: parseJson(r.options_json, []) })));
  });

  // Custom fields are shared by every task in the company, so only people who manage work
  // (admins, or roles with task:delete such as managers) may add or remove them.
  const canManageTaskFields = (req) => hasPermission(db, req.user, '*') || hasPermission(db, req.user, 'task:delete');
  const TASK_FIELD_DENIED = { error: 'Chỉ quản lý mới được thêm hoặc xóa trường tùy chỉnh', code: 'TASK_FIELD_MANAGE_REQUIRED' };

  router.post('/tasks/custom-fields', requireNonGuest, (req, res) => {
    if (!canManageTaskFields(req)) return res.status(403).json(TASK_FIELD_DENIED);
    const { name, field_type = 'text', options = [] } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập tên trường' });
    if (!['text', 'number', 'select', 'date', 'checkbox'].includes(field_type)) {
      return res.status(400).json({ error: 'Kiểu trường không hợp lệ' });
    }
    const id = `tcf-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO task_custom_fields (id, org_id, name, field_type, options_json, created_at) VALUES (?,?,?,?,?,?)').run(
      id,
      getUserOrgId(req),
      String(name).trim(),
      field_type,
      JSON.stringify(Array.isArray(options) ? options : []),
      now,
    );
    const created = db.prepare('SELECT * FROM task_custom_fields WHERE id = ?').get(id);
    res.status(201).json({ ...created, options: parseJson(created.options_json, []) });
  });

  router.delete('/tasks/custom-fields/:id', requireNonGuest, (req, res) => {
    if (!canManageTaskFields(req)) return res.status(403).json(TASK_FIELD_DENIED);
    const info = db.prepare('DELETE FROM task_custom_fields WHERE id = ? AND org_id = ?').run(req.params.id, getUserOrgId(req));
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy trường tùy chỉnh' });
    res.json({ ok: true });
  });

  router.patch('/tasks/:id/meta', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const task = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(req.params.id, orgId);
    if (!task) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    if (denyTaskEdit(req, res, task)) return;
    const { recurrence_rule, recurrence_config, custom_fields, story_points, sprint_id } = req.body || {};
    if (recurrence_rule !== undefined && !VALID_RECURRENCE_RULES.includes(String(recurrence_rule))) {
      return res.status(400).json({ error: 'Quy tắc lặp lại không hợp lệ' });
    }
    const nextRec = recurrence_rule !== undefined ? recurrence_rule : task.recurrence_rule || 'none';
    const nextRecCfg =
      recurrence_config !== undefined
        ? JSON.stringify({ ...parseJson(task.recurrence_config_json, {}), ...recurrence_config })
        : task.recurrence_config_json || '{}';
    const nextSeriesId = nextRec !== 'none' ? task.recurrence_series_id || `rser-${uuid().slice(0, 8)}` : task.recurrence_series_id || null;
    const nextCf = custom_fields !== undefined ? JSON.stringify({ ...parseJson(task.custom_fields_json, {}), ...custom_fields }) : task.custom_fields_json || '{}';
    const nextPts = story_points !== undefined ? Number(story_points) || 0 : task.story_points || 0;
    const nextSprint = sprint_id !== undefined ? sprint_id : task.sprint_id;
    db.prepare(
      'UPDATE tasks SET recurrence_rule = ?, recurrence_config_json = ?, recurrence_series_id = ?, custom_fields_json = ?, story_points = ?, sprint_id = ? WHERE id = ?',
    ).run(nextRec, nextRecCfg, nextSeriesId, nextCf, nextPts, nextSprint, task.id);
    const updated = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id));
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: task.id,
      actorId: req.user.id,
      action: 'meta_updated',
      summary: 'đã cập nhật thuộc tính bổ sung / lặp lại',
      meta: { recurrence_rule: nextRec, story_points: nextPts, sprint_id: nextSprint },
    });
    broadcast('task:updated', updated, null, { orgId });
    res.json(updated);
  });

  router.post('/tasks/:id/spawn-next', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const task = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(req.params.id, orgId);
    if (!task) return res.status(404).json({ error: 'Không tìm thấy công việc' });
    if (denyTaskEdit(req, res, task)) return;
    const rule = task.recurrence_rule || 'none';
    if (rule === 'none') return res.status(400).json({ error: 'Công việc này chưa bật chế độ lặp lại' });
    const created = spawnNextRecurringInstance({ db, taskRow: task, broadcast, createNotification, serializeTask });
    if (!created) return res.status(400).json({ error: 'Chuỗi lặp lại đã đạt giới hạn kết thúc' });
    res.status(201).json(created);
  });

  // ---------- OKR Check-ins & Parent Alignment ----------
  router.get('/okrs/:id/checkins', requireAuth, (req, res) => {
    const okr = db.prepare('SELECT id FROM okrs WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!okr) return res.status(404).json({ error: 'Không tìm thấy mục tiêu' });
    const rows = db.prepare('SELECT * FROM okr_checkins WHERE okr_id = ? ORDER BY created_at DESC LIMIT 30').all(okr.id);
    const usersMap = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    res.json(rows.map((r) => ({ ...r, user_name: usersMap.get(r.user_id) || r.user_id })));
  });

  router.post('/okrs/:id/checkins', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mục tiêu' });
    const { kr_id = null, progress, current, confidence = 'medium', note = '' } = req.body || {};
    if (!['high', 'medium', 'low'].includes(confidence)) return res.status(400).json({ error: 'Mức tự tin không hợp lệ' });

    const krs = normalizeKeyResults(parseJson(row.key_results_json, []), row.id.slice(-4));
    const trimmedKrId = kr_id !== null && kr_id !== undefined ? String(kr_id).trim() : '';
    let targetKr = null;
    if (trimmedKrId) {
      targetKr = krs.find((kr) => kr.id === trimmedKrId) || null;
      if (!targetKr) {
        return res.status(400).json({ error: 'Kết quả then chốt (kr_id) không thuộc OKR này' });
      }
    }

    const hasCurrent = current !== undefined && current !== null && String(current).trim() !== '';
    let currentVal = null;
    let pct;
    if (hasCurrent) {
      currentVal = Number(current);
      if (!Number.isFinite(currentVal)) return res.status(400).json({ error: 'Giá trị hiện tại không hợp lệ' });
      if (targetKr) {
        pct = computeKrProgress({ ...targetKr, current: currentVal });
      } else {
        pct = Number(progress ?? 0);
        if (Number.isNaN(pct) || pct < 0 || pct > 100) return res.status(400).json({ error: 'Tiến độ phải từ 0 đến 100%' });
      }
    } else {
      pct = Number(progress ?? 0);
      if (Number.isNaN(pct) || pct < 0 || pct > 100) return res.status(400).json({ error: 'Tiến độ phải từ 0 đến 100%' });
    }

    const id = `ochk-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO okr_checkins (id, org_id, okr_id, kr_id, user_id, progress, current_value, confidence, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      orgId,
      row.id,
      trimmedKrId || null,
      req.user.id,
      Math.round(pct),
      currentVal,
      confidence,
      String(note).slice(0, 500),
      now,
    );

    let nextKrJson = row.key_results_json;
    if (targetKr) {
      const updatedKrs = krs.map((kr) => {
        if (kr.id !== targetKr.id) return kr;
        if (hasCurrent) {
          const next = { ...kr, current: currentVal };
          next.progress = computeKrProgress(next);
          return next;
        }
        let nextCur = kr.current;
        if (kr.current !== null && kr.current !== undefined && kr.unit !== 'boolean' && Number.isFinite(Number(kr.target))) {
          const s = Number.isFinite(Number(kr.start)) ? Number(kr.start) : 0;
          const t = Number(kr.target);
          nextCur = Math.round((s + ((t - s) * Math.round(pct)) / 100) * 100) / 100;
        } else if (kr.unit === 'boolean') {
          nextCur = Math.round(pct) >= 100 ? 1 : 0;
        }
        return { ...kr, current: nextCur, progress: Math.round(pct) };
      });
      nextKrJson = JSON.stringify(updatedKrs);
    }
    db.prepare('UPDATE okrs SET key_results_json = ?, updated_at = ? WHERE id = ?').run(nextKrJson, now, row.id);
    const okr = broadcastOkrAndAncestors(row.id, orgId);
    const checkin = db.prepare('SELECT * FROM okr_checkins WHERE id = ?').get(id);
    res.status(201).json({ checkin: { ...checkin, user_name: req.user.name }, okr });
  });

  router.patch('/okrs/:id/parent', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mục tiêu' });
    const { parent_okr_id = null } = req.body || {};
    if (parent_okr_id === row.id) return res.status(400).json({ error: 'Mục tiêu không thể liên kết làm cha của chính nó' });
    if (parent_okr_id) {
      let cur = db.prepare('SELECT id, parent_okr_id FROM okrs WHERE id = ? AND org_id = ?').get(parent_okr_id, orgId);
      if (!cur) return res.status(404).json({ error: 'Không tìm thấy mục tiêu cấp trên' });
      const seen = new Set([row.id]);
      while (cur) {
        if (seen.has(cur.id)) return res.status(400).json({ error: 'Liên kết này tạo vòng lặp phân cấp mục tiêu' });
        seen.add(cur.id);
        cur = cur.parent_okr_id ? db.prepare('SELECT id, parent_okr_id FROM okrs WHERE id = ? AND org_id = ?').get(cur.parent_okr_id, orgId) : null;
      }
    }
    const prevParentId = row.parent_okr_id || null;
    db.prepare('UPDATE okrs SET parent_okr_id = ?, updated_at = ? WHERE id = ?').run(parent_okr_id || null, new Date().toISOString(), row.id);
    const okr = broadcastOkrAndAncestors(row.id, orgId);
    if (prevParentId && prevParentId !== parent_okr_id) {
      broadcastOkrAndAncestors(prevParentId, orgId);
    }
    res.json(okr);
  });

  // ---------- CRM Deal Activities & Weighted Forecast ----------
  const STAGE_WEIGHTS = { lead: 15, proposal: 40, negotiation: 70, won: 100 };

  router.get('/deals/forecast', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const deals = db.prepare('SELECT * FROM deals WHERE org_id = ?').all(orgId);
    let totalRaw = 0;
    let totalWeighted = 0;
    let wonVnd = 0;
    let openCount = 0;
    const byStage = ['lead', 'proposal', 'negotiation', 'won'].map((stage) => {
      const list = deals.filter((d) => d.stage === stage);
      const raw = list.reduce((s, d) => s + Number(d.value_vnd || 0), 0);
      const weightPct = STAGE_WEIGHTS[stage] ?? 30;
      const weighted = list.reduce((s, d) => {
        const p = stage === 'won' ? 100 : stage === 'lead' ? 15 : Number(d.probability) > 0 && Number(d.probability) !== 30 ? Number(d.probability) : weightPct;
        return s + Math.round((Number(d.value_vnd || 0) * p) / 100);
      }, 0);
      totalRaw += raw;
      totalWeighted += weighted;
      if (stage === 'won') wonVnd += raw;
      else openCount += list.length;
      return { stage, count: list.length, weight_pct: weightPct, raw_vnd: raw, weighted_vnd: weighted };
    });
    res.json({ total_raw_vnd: totalRaw, total_weighted_vnd: totalWeighted, won_vnd: wonVnd, open_count: openCount, by_stage: byStage });
  });

  router.get('/deals/:id/activities', requireNonGuest, (req, res) => {
    const deal = db.prepare('SELECT id FROM deals WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!deal) return res.status(404).json({ error: 'Không tìm thấy cơ hội kinh doanh' });
    const rows = db.prepare('SELECT * FROM deal_activities WHERE deal_id = ? ORDER BY created_at DESC LIMIT 50').all(deal.id);
    const usersMap = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    res.json(rows.map((r) => ({ ...r, user_name: usersMap.get(r.user_id) || r.user_id })));
  });

  router.post('/deals/:id/activities', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const deal = db.prepare('SELECT id FROM deals WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!deal) return res.status(404).json({ error: 'Không tìm thấy cơ hội kinh doanh' });
    const { activity_type = 'note', content = '', next_action_date = null } = req.body || {};
    if (!['note', 'call', 'meeting', 'email', 'stage_change'].includes(activity_type)) {
      return res.status(400).json({ error: 'Loại hoạt động chăm sóc không hợp lệ' });
    }
    if (!String(content).trim()) return res.status(400).json({ error: 'Vui lòng nhập nội dung hoạt động' });
    const id = `dact-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO deal_activities (id, org_id, deal_id, user_id, activity_type, content, next_action_date, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      id,
      orgId,
      deal.id,
      req.user.id,
      activity_type,
      String(content).trim().slice(0, 1000),
      next_action_date || null,
      now,
    );
    const created = db.prepare('SELECT * FROM deal_activities WHERE id = ?').get(id);
    res.status(201).json({ ...created, user_name: req.user.name });
  });

  return router;
}
