import crypto from 'crypto';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^\d{2}:\d{2}$/;
const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);

export const VALID_COMPLETION_MODES = ['any', 'all'];
export const VALID_REMINDER_RULES = [
  'none',
  'at_due',
  '15m_before',
  '1h_before',
  'on_due_1800',
  '1d_before_0900',
  '2d_before_0900',
  '1w_before_0900',
  'custom',
];
export const VALID_RECURRENCE_RULES = [
  'none',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'yearly',
  'custom',
];

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function toVnDateIso(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Returns active user IDs belonging to the specified organization.
 */
export function getOrgValidUserIds(db, orgId) {
  const rows = db
    .prepare(
      `SELECT u.id FROM users u
       WHERE u.active = 1 AND (
         COALESCE(u.active_org_id, 'org-ekotech') = ?
         OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id)
       )`,
    )
    .all(orgId, orgId);
  return new Set(rows.map((r) => r.id));
}

/**
 * Deduplicates and strictly scopes a list of user IDs to active members of orgId.
 */
export function normalizeOrgUserIds(db, orgId, rawIds, fallbackId = null) {
  const validSet = getOrgValidUserIds(db, orgId);
  const input = Array.isArray(rawIds) ? rawIds : [];
  const seen = new Set();
  const out = [];
  for (const id of input) {
    const clean = String(id || '').trim();
    if (!clean || seen.has(clean) || !validSet.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  if (out.length === 0 && fallbackId && validSet.has(fallbackId)) {
    out.push(fallbackId);
  }
  return out;
}

/**
 * Normalizes rich subtasks array, enforcing org member isolation and tracking done/assignment transitions.
 */
export function normalizeSubtasks(db, orgId, rawSubtasks, prevSubtasks = [], actorId = null) {
  const validSet = getOrgValidUserIds(db, orgId);
  const prevById = new Map(
    (Array.isArray(prevSubtasks) ? prevSubtasks : []).map((s) => [String(s?.id || ''), s]),
  );
  const input = Array.isArray(rawSubtasks) ? rawSubtasks : [];
  const nowIso = new Date().toISOString();
  const newlyAssigned = [];
  const subtasks = [];

  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i];
    if (!raw || typeof raw !== 'object') continue;
    const text = String(raw.text || raw.title || '').trim().slice(0, 300);
    if (!text) continue;

    const id = String(raw.id || `sub-${Date.now()}-${i}`).trim();
    const prev = prevById.get(id);
    const done = Boolean(raw.done);
    const prevDone = Boolean(prev?.done);

    const rawOwners = Array.isArray(raw.assignee_ids)
      ? raw.assignee_ids
      : raw.assignee_id
      ? [raw.assignee_id]
      : [];
    const seenOwners = new Set();
    const assignee_ids = [];
    for (const uid of rawOwners) {
      const cleanUid = String(uid || '').trim();
      if (!cleanUid || seenOwners.has(cleanUid) || !validSet.has(cleanUid)) continue;
      seenOwners.add(cleanUid);
      assignee_ids.push(cleanUid);
    }

    const prevOwners = new Set(Array.isArray(prev?.assignee_ids) ? prev.assignee_ids : []);
    for (const uid of assignee_ids) {
      if (!prevOwners.has(uid) && uid !== actorId) {
        newlyAssigned.push({ userId: uid, subtaskId: id, subtaskText: text });
      }
    }

    const due_date = ISO_DATE_RE.test(String(raw.due_date || '')) ? String(raw.due_date) : null;
    const due_time = HHMM_RE.test(String(raw.due_time || '')) ? String(raw.due_time) : null;
    const priority = VALID_PRIORITIES.has(String(raw.priority || '')) ? String(raw.priority) : 'medium';
    const notes = String(raw.notes || '').slice(0, 1000);

    let completed_at = prev?.completed_at || null;
    let completed_by = prev?.completed_by || null;
    if (done && !prevDone) {
      completed_at = nowIso;
      completed_by = actorId || null;
    } else if (!done) {
      completed_at = null;
      completed_by = null;
    }

    subtasks.push({
      id,
      text,
      done,
      assignee_ids,
      due_date,
      due_time,
      priority,
      notes,
      completed_at,
      completed_by,
      promoted_task_id: raw.promoted_task_id || prev?.promoted_task_id || null,
    });
  }

  return { subtasks, newlyAssigned };
}

/**
 * Pure UTC date arithmetic helper returning YYYY-MM-DD shifted by deltaDays.
 */
export function shiftIsoDate(isoDate, deltaDays) {
  if (!ISO_DATE_RE.test(String(isoDate || ''))) return null;
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return null;
  dt.setUTCDate(dt.getUTCDate() + Number(deltaDays || 0));
  return dt.toISOString().slice(0, 10);
}

function diffDaysIso(fromIso, toIso) {
  if (!ISO_DATE_RE.test(String(fromIso || '')) || !ISO_DATE_RE.test(String(toIso || ''))) return 0;
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/**
 * Computes UTC ISO timestamp for task reminder in Vietnam local time (+07:00).
 */
export function computeReminderAt({ dueDate, dueTime, reminderRule, customReminderAt }) {
  const rule = String(reminderRule || 'none');
  if (rule === 'none') return null;

  if (rule === 'custom') {
    if (!customReminderAt) return null;
    const parsed = new Date(customReminderAt);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  if (!ISO_DATE_RE.test(String(dueDate || ''))) return null;
  const effectiveTime = HHMM_RE.test(String(dueTime || '')) ? String(dueTime) : '18:00';
  const baseDueMs = Date.parse(`${dueDate}T${effectiveTime}:00+07:00`);
  if (Number.isNaN(baseDueMs)) return null;

  if (rule === 'at_due') return new Date(baseDueMs).toISOString();
  if (rule === '15m_before') return new Date(baseDueMs - 15 * 60 * 1000).toISOString();
  if (rule === '1h_before') return new Date(baseDueMs - 60 * 60 * 1000).toISOString();
  if (rule === 'on_due_1800') return new Date(`${dueDate}T18:00:00+07:00`).toISOString();
  if (rule === '1d_before_0900') {
    const d = shiftIsoDate(dueDate, -1);
    return d ? new Date(`${d}T09:00:00+07:00`).toISOString() : null;
  }
  if (rule === '2d_before_0900') {
    const d = shiftIsoDate(dueDate, -2);
    return d ? new Date(`${d}T09:00:00+07:00`).toISOString() : null;
  }
  if (rule === '1w_before_0900') {
    const d = shiftIsoDate(dueDate, -7);
    return d ? new Date(`${d}T09:00:00+07:00`).toISOString() : null;
  }
  return null;
}

function addMonthsClamped(isoDate, monthsToAdd) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + monthsToAdd;
  const targetY = Math.floor(totalMonths / 12);
  const targetMZero = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetY, targetMZero + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, maxDay);
  return `${String(targetY).padStart(4, '0')}-${String(targetMZero + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Computes the next due date (YYYY-MM-DD) according to recurrence rule & config, or null when ended.
 */
export function computeNextRecurrenceDate(baseDateStr, rule, config = {}) {
  const effectiveRule = String(rule || 'none');
  if (effectiveRule === 'none') return null;

  const cfg = config && typeof config === 'object' ? config : {};
  if (cfg.end_type === 'count') {
    const curOcc = Math.max(1, Number(cfg.occurrence_index || 1));
    const maxCount = Math.max(1, Number(cfg.max_count || 1));
    if (curOcc >= maxCount) return null;
  }

  const base = ISO_DATE_RE.test(String(baseDateStr || '')) ? String(baseDateStr) : toVnDateIso();
  const interval = Math.max(1, Number(cfg.interval || 1));
  let nextDue = null;

  if (effectiveRule === 'daily') {
    nextDue = shiftIsoDate(base, 1);
  } else if (effectiveRule === 'weekdays') {
    const dt = new Date(`${base}T00:00:00Z`);
    do {
      dt.setUTCDate(dt.getUTCDate() + 1);
    } while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6);
    nextDue = dt.toISOString().slice(0, 10);
  } else if (effectiveRule === 'weekly') {
    const selectedDays = Array.isArray(cfg.weekdays)
      ? [...new Set(cfg.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
      : [];
    if (selectedDays.length === 0) {
      nextDue = shiftIsoDate(base, 7 * interval);
    } else {
      const dt = new Date(`${base}T00:00:00Z`);
      const curDay = dt.getUTCDay();
      // Express days in Mon=1..Sun=7 order so "next day in same week" follows Vietnamese calendar Mon-Sun
      const toMonOrder = (d) => (d === 0 ? 7 : d);
      const curOrder = toMonOrder(curDay);
      const sorted = selectedDays.slice().sort((a, b) => toMonOrder(a) - toMonOrder(b));
      const laterSameWeek = sorted.find((d) => toMonOrder(d) > curOrder);
      if (laterSameWeek !== undefined) {
        nextDue = shiftIsoDate(base, toMonOrder(laterSameWeek) - curOrder);
      } else {
        const firstDayOrder = toMonOrder(sorted[0]);
        const daysToNextWeekMonday = 7 - curOrder + 1;
        const offset = daysToNextWeekMonday + (interval - 1) * 7 + (firstDayOrder - 1);
        nextDue = shiftIsoDate(base, offset);
      }
    }
  } else if (effectiveRule === 'monthly') {
    nextDue = addMonthsClamped(base, interval);
  } else if (effectiveRule === 'yearly') {
    nextDue = addMonthsClamped(base, 12 * interval);
  } else if (effectiveRule === 'custom') {
    const unit = cfg.unit || 'day';
    if (unit === 'week') nextDue = shiftIsoDate(base, 7 * interval);
    else if (unit === 'month') nextDue = addMonthsClamped(base, interval);
    else if (unit === 'year') nextDue = addMonthsClamped(base, 12 * interval);
    else nextDue = shiftIsoDate(base, interval);
  }

  if (!nextDue) return null;
  if (cfg.end_type === 'date' && ISO_DATE_RE.test(String(cfg.end_date || '')) && nextDue > String(cfg.end_date)) {
    return null;
  }
  return nextDue;
}

/**
 * Spawns the next recurring task instance idempotently, shifting dates, resetting subtasks,
 * recomputing reminders, and notifying all assignees.
 */
export function spawnNextRecurringInstance({ db, taskRow, broadcast, createNotification, serializeTask }) {
  const rule = taskRow?.recurrence_rule || 'none';
  if (rule === 'none') return null;

  const cfg = safeJsonParse(taskRow.recurrence_config_json, {});
  const oldDue = ISO_DATE_RE.test(String(taskRow.due_date || '')) ? String(taskRow.due_date) : toVnDateIso();
  const nextDue = computeNextRecurrenceDate(oldDue, rule, cfg);
  if (!nextDue) return null;

  const orgId = taskRow.org_id || 'org-ekotech';
  const seriesId = taskRow.recurrence_series_id || `rser-${taskRow.id}`;

  // Idempotency: prevent duplicate open occurrence in the same series & due date
  const dup = db
    .prepare(
      "SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND recurrence_series_id = ? AND due_date = ? AND status != 'done' LIMIT 1",
    )
    .get(orgId, seriesId, nextDue);
  if (dup) {
    return serializeTask(dup);
  }

  // Ensure parent carries seriesId for traceability
  if (!taskRow.recurrence_series_id) {
    db.prepare('UPDATE tasks SET recurrence_series_id = ? WHERE id = ?').run(seriesId, taskRow.id);
  }

  const deltaDays = diffDaysIso(oldDue, nextDue);
  const nextStart = taskRow.start_date ? shiftIsoDate(taskRow.start_date, deltaDays) : null;

  const prevSubs = safeJsonParse(taskRow.subtasks_json, []);
  const resetSubs = (Array.isArray(prevSubs) ? prevSubs : []).map((s) => ({
    ...s,
    done: false,
    completed_at: null,
    completed_by: null,
    promoted_task_id: null,
    due_date: s.due_date ? shiftIsoDate(s.due_date, deltaDays) : null,
  }));

  const nextReminderAt = computeReminderAt({
    dueDate: nextDue,
    dueTime: taskRow.due_time,
    reminderRule: taskRow.reminder_rule || 'none',
    customReminderAt: null,
  });

  const nextCfg = {
    ...cfg,
    occurrence_index: Math.max(1, Number(cfg.occurrence_index || 1)) + 1,
  };

  const parsedAssignees = safeJsonParse(taskRow.assignee_ids_json, []);
  const assigneeIds =
    Array.isArray(parsedAssignees) && parsedAssignees.length > 0
      ? parsedAssignees
      : taskRow.assignee_id
      ? [taskRow.assignee_id]
      : [];

  const newId = `task-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO tasks (
      id, org_id, title, description, status, priority, assignee_id, assignee_ids_json,
      follower_ids_json, completion_mode, completed_by_json, start_date, start_time, due_date, due_time,
      reminder_rule, reminder_at, reminder_sent_at, tags_json, subtasks_json, cloud_files_json,
      project_id, sprint_id, story_points, okr_id, custom_fields_json, recurrence_rule,
      recurrence_config_json, recurrence_series_id, parent_task_id, estimate_hours, actual_minutes, position, created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    newId,
    orgId,
    taskRow.title,
    taskRow.description || '',
    'todo',
    taskRow.priority || 'medium',
    assigneeIds[0] || taskRow.assignee_id || null,
    JSON.stringify(assigneeIds),
    taskRow.follower_ids_json || '[]',
    taskRow.completion_mode || 'any',
    '[]',
    nextStart,
    taskRow.start_time || null,
    nextDue,
    taskRow.due_time || null,
    taskRow.reminder_rule || 'none',
    nextReminderAt,
    null,
    taskRow.tags_json || '[]',
    JSON.stringify(resetSubs),
    taskRow.cloud_files_json || '[]',
    taskRow.project_id || 'proj-ekotech',
    taskRow.sprint_id || null,
    Number(taskRow.story_points || 0),
    taskRow.okr_id || null,
    taskRow.custom_fields_json || '{}',
    rule,
    JSON.stringify(nextCfg),
    seriesId,
    null,
    Number(taskRow.estimate_hours ?? 2),
    0,
    0,
    now,
  );

  const created = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(newId));
  broadcast?.('task:created', created, null, { orgId });

  if (typeof createNotification === 'function') {
    for (const uid of assigneeIds) {
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'task',
        title: `Chu kỳ lặp mới: ${created.title}`,
        body: `Nhiệm vụ lặp lại vừa được tạo tự động cho hạn ${nextDue}${created.due_time ? ` ${created.due_time}` : ''}.`,
        target_tab: 'tasks',
        target_id: created.id,
      });
    }
  }

  return created;
}

/**
 * Executes due task reminders and due-today subtask reminders idempotently.
 */
export function runScheduledTaskReminders({ db, broadcast, createNotification, serializeTask, now = new Date() }) {
  const nowIso = now.toISOString();
  const todayVnIso = toVnDateIso(now);

  const dueTasks = db
    .prepare(
      `SELECT * FROM tasks
       WHERE status != 'done'
         AND reminder_at IS NOT NULL
         AND reminder_at != ''
         AND reminder_at <= ?
         AND (reminder_sent_at IS NULL OR reminder_sent_at = '')
       LIMIT 50`,
    )
    .all(nowIso);

  let firedTaskReminders = 0;
  for (const row of dueTasks) {
    const orgId = row.org_id || 'org-ekotech';
    const claim = db
      .prepare("UPDATE tasks SET reminder_sent_at = ? WHERE id = ? AND (reminder_sent_at IS NULL OR reminder_sent_at = '')")
      .run(nowIso, row.id);
    if (!claim.changes) continue;

    const validSet = getOrgValidUserIds(db, orgId);
    const owners = safeJsonParse(row.assignee_ids_json, []);
    const followers = safeJsonParse(row.follower_ids_json, []);
    const recipients = new Set();
    for (const uid of [...(Array.isArray(owners) ? owners : []), row.assignee_id, ...(Array.isArray(followers) ? followers : [])]) {
      if (uid && validSet.has(uid)) recipients.add(uid);
    }

    const dueLabel = [row.due_date, row.due_time].filter(Boolean).join(' ') || 'hôm nay';
    if (typeof createNotification === 'function') {
      for (const uid of recipients) {
        createNotification(db, broadcast, {
          user_id: uid,
          org_id: orgId,
          type: 'task',
          title: `⏰ Nhắc việc: ${row.title}`,
          body: `Sắp đến hạn xử lý (${dueLabel}).`,
          target_tab: 'tasks',
          target_id: row.id,
        });
      }
    }

    const updated = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(row.id));
    if (updated) broadcast?.('task:updated', updated, null, { orgId });
    firedTaskReminders += 1;
  }

  // Subtask due-today reminders (deduped once per 20h via audit_logs)
  const cutoff20h = new Date(now.getTime() - 20 * 3600 * 1000).toISOString();
  const recentSubSet = new Set(
    db
      .prepare("SELECT target_id FROM audit_logs WHERE action = 'task.subtask_reminder' AND created_at >= ?")
      .all(cutoff20h)
      .map((r) => r.target_id),
  );

  const openTasks = db
    .prepare("SELECT id, org_id, title, subtasks_json FROM tasks WHERE status != 'done' AND subtasks_json != '[]' LIMIT 200")
    .all();

  let firedSubtaskReminders = 0;
  for (const t of openTasks) {
    const subs = safeJsonParse(t.subtasks_json, []);
    if (!Array.isArray(subs) || subs.length === 0) continue;
    const orgId = t.org_id || 'org-ekotech';
    const validSet = getOrgValidUserIds(db, orgId);

    for (const sub of subs) {
      if (!sub || sub.done || sub.due_date !== todayVnIso) continue;
      const owners = Array.isArray(sub.assignee_ids) ? sub.assignee_ids.filter((u) => validSet.has(u)) : [];
      if (owners.length === 0) continue;
      const dedupKey = `${t.id}:${sub.id}`;
      if (recentSubSet.has(dedupKey)) continue;

      recentSubSet.add(dedupKey);
      db.prepare(
        'INSERT INTO audit_logs (id, org_id, actor_id, action, target_type, target_id, detail_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(
        `aud-${crypto.randomUUID().slice(0, 8)}`,
        orgId,
        owners[0],
        'task.subtask_reminder',
        'subtask',
        dedupKey,
        JSON.stringify({ task_id: t.id, subtask_id: sub.id, due_date: todayVnIso }),
        nowIso,
      );

      if (typeof createNotification === 'function') {
        for (const uid of owners) {
          createNotification(db, broadcast, {
            user_id: uid,
            org_id: orgId,
            type: 'task',
            title: `⏰ Tác vụ con đến hạn: ${sub.text}`,
            body: `Thuộc công việc "${t.title}" — hạn ${sub.due_date}${sub.due_time ? ` ${sub.due_time}` : ''}.`,
            target_tab: 'tasks',
            target_id: t.id,
          });
        }
      }
      firedSubtaskReminders += 1;
    }
  }

  return {
    fired_task_reminders: firedTaskReminders,
    fired_subtask_reminders: firedSubtaskReminders,
  };
}
