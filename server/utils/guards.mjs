import crypto from 'node:crypto';

const ALLOWED_ORG_TABLES = new Set([
  'calendar_events',
  'emails',
  'channels',
  'messages',
  'huddles',
  'tasks',
  'task_lists',
  'task_projects',
  'okrs',
  'approvals',
  'work_shifts',
  'attendance_groups',
  'docs',
  'spreadsheets',
  'base_tables',
  'base_records',
  'mail_folders',
]);

/** Verify whether a user is an active member of the given organization. */
export function isUserInOrg(db, userId, orgId) {
  if (!db || !userId || !orgId) return false;
  const user = db.prepare('SELECT id, active_org_id FROM users WHERE id = ?').get(userId);
  if (!user) return false;
  if ((user.active_org_id || 'org-ekotech') === orgId) return true;
  return Boolean(
    db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, userId),
  );
}

/** Fetch row by id only when it belongs to orgId; returns null for missing or cross-org rows. */
export function requireOrgRow(db, table, id, orgId) {
  if (!db || !id || !orgId || !ALLOWED_ORG_TABLES.has(table)) return null;
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  if (!row) return null;
  if ((row.org_id || 'org-ekotech') !== orgId) return null;
  return row;
}

/** Verify both org existence (404) and channel membership ACL (403). */
export function requireChannelAccess(db, user, channelId, canAccessChannel) {
  const userOrg = user?.active_org_id || 'org-ekotech';
  // Personal DMs with contacts belong to no company: only their two members may reach them,
  // whichever company is active, and anyone else gets the same 404 as a missing channel.
  const personal = db && channelId ? db.prepare("SELECT * FROM channels WHERE id = ? AND org_id = 'personal'").get(channelId) : null;
  if (personal) {
    return canAccessChannel(personal, user)
      ? { ok: true, channel: personal }
      : { ok: false, status: 404, error: 'Không tìm thấy kênh' };
  }
  const ch = requireOrgRow(db, 'channels', channelId, userOrg);
  if (!ch) {
    return { ok: false, status: 404, error: 'Không tìm thấy kênh' };
  }
  if (!canAccessChannel(ch, user)) {
    return { ok: false, status: 403, error: 'Bạn không có quyền truy cập kênh này' };
  }
  return { ok: true, channel: ch };
}

/** Determine whether user is org admin, channel creator, or group owner/admin. */
export function isChannelGroupAdmin(db, ch, user, hasPermission) {
  if (!ch || !user) return false;
  if (typeof hasPermission === 'function' && hasPermission(db, user, '*')) return true;
  if (ch.creator_id && ch.creator_id === user.id) return true;
  const mem = db
    .prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?')
    .get(ch.id, user.id);
  return Boolean(mem && (mem.member_role === 'owner' || mem.member_role === 'admin'));
}

/** Check read/join eligibility for a huddle against org, linked calendar event, or linked channel. */
export function canAccessHuddle(db, huddle, user, canAccessChannel, parseJson) {
  if (!huddle || !user) return { ok: false, status: 404, error: 'Không tìm thấy phòng họp' };
  const userOrg = user.active_org_id || 'org-ekotech';
  const hudOrg = huddle.org_id || 'org-ekotech';
  if (hudOrg !== userOrg) {
    return { ok: false, status: 404, error: 'Không tìm thấy phòng họp' };
  }
  const participants = parseJson(huddle.participants_json, []);
  if (huddle.host_id === user.id || (Array.isArray(participants) && participants.includes(user.id))) {
    return { ok: true };
  }
  // Someone a participant invited into the call (call_invites) may open it too.
  try {
    if (db.prepare('SELECT 1 FROM call_invites WHERE huddle_id = ? AND callee_id = ? LIMIT 1').get(huddle.id, user.id)) {
      return { ok: true };
    }
  } catch {
    // table not created yet
  }
  if (huddle.calendar_event_id) {
    const ev = requireOrgRow(db, 'calendar_events', huddle.calendar_event_id, userOrg);
    if (!ev) {
      return { ok: false, status: 403, error: 'Bạn không có trong danh sách tham dự cuộc họp này' };
    }
    const attendees = parseJson(ev.attendees_json, []);
    if (ev.creator_id === user.id || (Array.isArray(attendees) && attendees.includes(user.id))) {
      return { ok: true };
    }
    return { ok: false, status: 403, error: 'Bạn không có trong danh sách tham dự cuộc họp này' };
  }
  if (huddle.channel_id) {
    const ch = requireOrgRow(db, 'channels', huddle.channel_id, userOrg);
    if (!ch || !canAccessChannel(ch, user)) {
      return { ok: false, status: 403, error: 'Bạn không có quyền truy cập phòng họp của kênh này' };
    }
  }
  return { ok: true };
}

/** Require user to be an active participant (or host/admin if allowHostOrAdmin) in the huddle. */
export function requireHuddleMember(db, huddle, user, parseJson, opts = {}) {
  if (!huddle || !user) return { ok: false, status: 404, error: 'Không tìm thấy phòng họp' };
  const userOrg = user.active_org_id || 'org-ekotech';
  if ((huddle.org_id || 'org-ekotech') !== userOrg) {
    return { ok: false, status: 404, error: 'Không tìm thấy phòng họp' };
  }
  const participants = parseJson(huddle.participants_json, []);
  if (Array.isArray(participants) && participants.includes(user.id)) {
    return { ok: true };
  }
  if (opts.allowHostOrAdmin) {
    if (huddle.host_id === user.id) return { ok: true };
    if (typeof opts.hasPermission === 'function' && opts.hasPermission(db, user, '*')) {
      return { ok: true };
    }
  }
  return { ok: false, status: 403, error: 'Chỉ thành viên đang tham gia phòng họp mới có quyền thực hiện thao tác này' };
}

export const VALID_KR_UNITS = ['percent', 'number', 'currency', 'boolean'];
export const VALID_OKR_PROGRESS_MODES = ['manual', 'auto_tasks', 'auto_points', 'auto_hours'];
export const VALID_KR_TASK_METRICS = ['count', 'points', 'hours'];

export function canEditOkr(db, row, user, hasPermission) {
  if (!row || !user || user.role_key === 'guest') return false;
  if (row.owner_id && row.owner_id === user.id) return true;
  if (typeof hasPermission === 'function') {
    if (hasPermission(db, user, '*') || hasPermission(db, user, 'approval:decide')) return true;
  }
  return false;
}

/** Compute linked tasks completion ratio by task count, story points, or estimated hours. */
export function computeLinkedTasksProgress(tasks = [], mode = 'auto_tasks') {
  const list = Array.isArray(tasks) ? tasks : [];
  if (list.length === 0) {
    return {
      progress: 0,
      done_count: 0,
      total_count: 0,
      points_total: 0,
      points_done: 0,
      hours_total: 0,
      hours_done: 0,
      metric: mode === 'auto_points' || mode === 'points' ? 'points' : mode === 'auto_hours' || mode === 'hours' ? 'hours' : 'count',
    };
  }
  let doneCount = 0;
  let pointsTotal = 0;
  let pointsDone = 0;
  let hoursTotal = 0;
  let hoursDone = 0;
  for (const t of list) {
    const isDone = t?.status === 'done';
    const pts = Math.max(0, Number(t?.story_points || 0) || 0);
    const hrs = Math.max(0, Number(t?.estimate_hours || 0) || 0);
    if (isDone) {
      doneCount += 1;
      pointsDone += pts;
      hoursDone += hrs;
    }
    pointsTotal += pts;
    hoursTotal += hrs;
  }
  const m = mode === 'auto_points' || mode === 'points'
    ? 'points'
    : mode === 'auto_hours' || mode === 'hours'
      ? 'hours'
      : 'count';
  let progress;
  if (m === 'points' && pointsTotal > 0) {
    progress = Math.round((pointsDone / pointsTotal) * 100);
  } else if (m === 'hours' && hoursTotal > 0) {
    progress = Math.round((hoursDone / hoursTotal) * 100);
  } else {
    progress = Math.round((doneCount / list.length) * 100);
  }
  return {
    progress: Math.max(0, Math.min(100, progress)),
    done_count: doneCount,
    total_count: list.length,
    points_total: pointsTotal,
    points_done: pointsDone,
    hours_total: Number(hoursTotal.toFixed(2)),
    hours_done: Number(hoursDone.toFixed(2)),
    metric: m,
  };
}

export function getCurrentVnQuarter(nowDate = new Date()) {
  const vnMs = nowDate.getTime() + 7 * 3600 * 1000;
  const vn = new Date(vnMs);
  const q = Math.floor(vn.getUTCMonth() / 3) + 1;
  return `Q${q} ${vn.getUTCFullYear()}`;
}

export function normalizeKrUnit(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === '%' || s === 'percent' || s === 'pct') return 'percent';
  if (s === 'currency' || s === 'vnd' || s === 'vnđ' || s === 'money' || s === 'tien' || s === 'tiền') return 'currency';
  if (s === 'boolean' || s === 'bool' || s === 'yesno' || s === 'yes_no') return 'boolean';
  if (s === 'number' || s === 'num' || s === 'count' || s === 'số' || s === 'so') return 'number';
  return 'percent';
}

/** Calculate Key Result completion percentage (0..100) from start/target/current or boolean/progress. */
export function computeKrProgress(kr) {
  if (!kr || typeof kr !== 'object') return 0;
  const unit = normalizeKrUnit(kr.unit);
  if (unit === 'boolean') {
    if (kr.current === true || kr.current === 'true' || Number(kr.current) >= 1) return 100;
    if (kr.current === false || kr.current === 'false' || kr.current === 0 || kr.current === '0') return 0;
    return Math.max(0, Math.min(100, Math.round(Number(kr.progress || 0))));
  }
  const hasCurrent = kr.current !== null && kr.current !== undefined && String(kr.current).trim() !== '' && Number.isFinite(Number(kr.current));
  const hasTarget = kr.target !== null && kr.target !== undefined && String(kr.target).trim() !== '' && Number.isFinite(Number(kr.target));
  if (hasCurrent && hasTarget) {
    const s = kr.start !== null && kr.start !== undefined && String(kr.start).trim() !== '' && Number.isFinite(Number(kr.start))
      ? Number(kr.start)
      : 0;
    const t = Number(kr.target);
    const c = Number(kr.current);
    if (t === s) return c >= t ? 100 : 0;
    return Math.max(0, Math.min(100, Math.round(((c - s) / (t - s)) * 100)));
  }
  return Math.max(0, Math.min(100, Math.round(Number(kr.progress || 0))));
}

/** Normalize an array of KR payloads into canonical objects with calculated progress. */
export function normalizeKeyResults(rawKrs, fallbackPrefix = '') {
  if (!Array.isArray(rawKrs)) return [];
  const out = [];
  for (let i = 0; i < rawKrs.length; i += 1) {
    const kr = rawKrs[i];
    if (!kr || typeof kr !== 'object') continue;
    const title = String(kr.title || '').trim();
    if (!title) continue;
    const unit = normalizeKrUnit(kr.unit);
    const start = kr.start !== null && kr.start !== undefined && String(kr.start).trim() !== '' && Number.isFinite(Number(kr.start))
      ? Number(kr.start)
      : 0;
    let target = unit === 'boolean' ? 1 : 100;
    if (kr.target !== null && kr.target !== undefined && String(kr.target).trim() !== '') {
      target = Number.isFinite(Number(kr.target)) ? Number(kr.target) : String(kr.target).trim();
    }
    const current = kr.current !== null && kr.current !== undefined && String(kr.current).trim() !== '' && Number.isFinite(Number(kr.current))
      ? Number(kr.current)
      : null;
    const w = Number(kr.weight ?? 1);
    const weight = Number.isFinite(w) && w > 0 ? w : 1;
    const id = kr.id
      ? String(kr.id).trim()
      : fallbackPrefix
        ? `kr-${fallbackPrefix}-${i}`
        : `kr-${crypto.randomUUID().slice(0, 6)}-${i}`;
    const taskMetric = VALID_KR_TASK_METRICS.includes(String(kr.task_metric || '').trim().toLowerCase())
      ? String(kr.task_metric).trim().toLowerCase()
      : 'count';
    const item = {
      id,
      title,
      unit,
      start,
      target,
      current,
      weight,
      auto_from_tasks: Boolean(kr.auto_from_tasks),
      task_metric: taskMetric,
      progress: Number(kr.progress || 0),
    };
    item.progress = computeKrProgress(item);
    out.push(item);
  }
  return out;
}

/** Prefetch org-scoped OKRs, linked tasks, check-in stats, and owners once to eliminate N+1 SQL queries. */
export function buildOkrComputeContext(db, orgId = 'org-ekotech') {
  const oid = orgId || 'org-ekotech';
  const okrRows = db
    .prepare("SELECT * FROM okrs WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
    .all(oid);
  const childrenByParentId = new Map();
  for (const r of okrRows) {
    if (!r.parent_okr_id) continue;
    if (!childrenByParentId.has(r.parent_okr_id)) childrenByParentId.set(r.parent_okr_id, []);
    childrenByParentId.get(r.parent_okr_id).push(r);
  }

  const tasksByOkrId = new Map();
  const linkedRows = db
    .prepare(
      "SELECT id, title, status, assignee_id, story_points, estimate_hours, okr_id, okr_kr_id FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND okr_id IS NOT NULL",
    )
    .all(oid);
  for (const t of linkedRows) {
    if (!tasksByOkrId.has(t.okr_id)) tasksByOkrId.set(t.okr_id, []);
    tasksByOkrId.get(t.okr_id).push(t);
  }

  const checkinStatsByOkrId = new Map();
  const statRows = db
    .prepare(
      "SELECT okr_id, COUNT(*) as c, MAX(created_at) as last_dt FROM okr_checkins WHERE COALESCE(org_id, 'org-ekotech') = ? GROUP BY okr_id",
    )
    .all(oid);
  for (const s of statRows) {
    checkinStatsByOkrId.set(s.okr_id, { c: Number(s.c || 0), last_dt: s.last_dt || null });
  }

  const ownerNamesById = new Map(
    db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]),
  );

  return {
    orgId: oid,
    childrenByParentId,
    tasksByOkrId,
    checkinStatsByOkrId,
    ownerNamesById,
    memo: new Map(),
  };
}

/** Batch compute OKR progress objects with shared prefetched context. */
export function computeOkrsWithProgressBatch(db, rows, serializeOkr, orgId = 'org-ekotech') {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const ctx = buildOkrComputeContext(db, orgId || rows[0]?.org_id || 'org-ekotech');
  return rows.map((row) => computeOkrWithProgress(db, row, serializeOkr, new Set(), ctx));
}

/** Shared OKR serializer including KR math, KR task linkage, recursive child roll-up, check-in status, and owner name. */
export function computeOkrWithProgress(db, row, serializeOkr, _visited = new Set(), ctx = null) {
  if (!row) return null;
  if (ctx?.memo?.has(row.id) && _visited.size === 0) {
    return ctx.memo.get(row.id);
  }
  const okr = serializeOkr(row);
  const orgId = okr.org_id || 'org-ekotech';
  const linked = ctx
    ? (ctx.tasksByOkrId.get(okr.id) || [])
    : db
        .prepare('SELECT id, title, status, assignee_id, story_points, estimate_hours, okr_kr_id FROM tasks WHERE okr_id = ?')
        .all(okr.id);

  const okrMetricMode =
    okr.progress_mode === 'auto_points' || okr.progress_mode === 'auto_hours' ? okr.progress_mode : 'auto_tasks';

  const rawKrs = normalizeKeyResults(okr.key_results, okr.id.slice(-4));
  const keyResults = rawKrs.map((kr) => {
    const krTasks = linked.filter((t) => t.okr_kr_id === kr.id);
    const krMode = kr.task_metric && kr.task_metric !== 'count' ? kr.task_metric : okrMetricMode;
    const krStats = computeLinkedTasksProgress(krTasks, krMode);
    const krProgress =
      (kr.auto_from_tasks || krTasks.length > 0) && krTasks.length > 0
        ? krStats.progress
        : computeKrProgress(kr);
    return {
      ...kr,
      progress: krProgress,
      linked_task_count: krTasks.length,
      done_task_count: krStats.done_count,
      linked_points_total: krStats.points_total,
      linked_points_done: krStats.points_done,
      linked_hours_total: krStats.hours_total,
      linked_hours_done: krStats.hours_done,
    };
  });

  const okrTaskStats = computeLinkedTasksProgress(linked, okrMetricMode);
  const taskProgress = okrTaskStats.progress;
  const totalKrWeight = keyResults.reduce((s, kr) => s + (kr.weight > 0 ? kr.weight : 1), 0);
  const krWeightedAvg = keyResults.length
    ? Math.round(keyResults.reduce((s, kr) => s + Number(kr.progress || 0) * (kr.weight > 0 ? kr.weight : 1), 0) / totalKrWeight)
    : 0;

  // Weighted roll-up from child OKRs when children exist
  const nextVisited = new Set(_visited);
  nextVisited.add(okr.id);
  const childRows = (
    ctx
      ? (ctx.childrenByParentId.get(okr.id) || [])
      : db
          .prepare("SELECT * FROM okrs WHERE parent_okr_id = ? AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
          .all(okr.id, orgId)
  ).filter((ch) => !nextVisited.has(ch.id));
  const children = childRows.map((ch) => computeOkrWithProgress(db, ch, serializeOkr, nextVisited, ctx)).filter(Boolean);

  let progress;
  let rollupFromChildren = false;
  if (children.length > 0) {
    const totalChildWeight = children.reduce((s, ch) => s + (Number(ch.weight) > 0 ? Number(ch.weight) : 1), 0);
    progress = Math.round(
      children.reduce((s, ch) => s + Number(ch.progress || 0) * (Number(ch.weight) > 0 ? Number(ch.weight) : 1), 0) /
        (totalChildWeight || children.length),
    );
    rollupFromChildren = true;
  } else {
    const isAutoMode = ['auto_tasks', 'auto_points', 'auto_hours'].includes(okr.progress_mode);
    progress = isAutoMode && linked.length ? taskProgress : krWeightedAvg;
  }

  const owner = okr.owner_id
    ? ctx
      ? ctx.ownerNamesById.get(okr.owner_id) || null
      : db.prepare('SELECT name FROM users WHERE id = ?').get(okr.owner_id)?.name || null
    : null;
  const checkinStats = ctx
    ? ctx.checkinStatsByOkrId.get(okr.id)
    : db.prepare('SELECT COUNT(*) as c, MAX(created_at) as last_dt FROM okr_checkins WHERE okr_id = ?').get(okr.id);
  const checkinCount = checkinStats?.c || 0;
  const lastCheckinAt = checkinStats?.last_dt || null;
  const refIso = lastCheckinAt || row.updated_at || null;
  const refMs = refIso ? Date.parse(refIso) : NaN;
  const needsWeeklyCheckin =
    okr.status !== 'done' &&
    (!lastCheckinAt || (Number.isFinite(refMs) && Date.now() - refMs >= 7 * 86400 * 1000));

  const computed = {
    ...okr,
    key_results: keyResults,
    parent_okr_id: row.parent_okr_id || null,
    weight: Number(okr.weight ?? 1) || 1,
    checkin_count: checkinCount,
    last_checkin_at: lastCheckinAt,
    needs_weekly_checkin: needsWeeklyCheckin,
    rollup_from_children: rollupFromChildren,
    child_count: children.length,
    children_summary: children.map((ch) => ({
      id: ch.id,
      objective: ch.objective,
      progress: ch.progress,
      weight: ch.weight,
      status: ch.status,
      owner_name: ch.owner_name,
    })),
    progress,
    linked_tasks: linked,
    linked_points_total: okrTaskStats.points_total,
    linked_points_done: okrTaskStats.points_done,
    linked_hours_total: okrTaskStats.hours_total,
    linked_hours_done: okrTaskStats.hours_done,
    owner_name: owner || null,
  };
  if (ctx?.memo && _visited.size === 0) {
    ctx.memo.set(row.id, computed);
  }
  return computed;
}

/** Unified OKR update handler shared by PATCH /api/okrs/:id and PATCH /api/okrs/:id/details. */
export function updateOkrWithSharedRules({
  db,
  row,
  body = {},
  user,
  orgId,
  hasPermission,
  serializeOkr,
  broadcast,
}) {
  if (!row) return { status: 404, error: 'Không tìm thấy mục tiêu' };
  if (!canEditOkr(db, row, user, hasPermission)) {
    return { status: 403, error: 'Chỉ chủ sở hữu OKR hoặc Quản lý mới được chỉnh sửa mục tiêu' };
  }

  const {
    objective,
    status,
    progress_mode,
    key_results,
    owner_id,
    owner_dept,
    quarter,
    weight,
    parent_okr_id,
  } = body || {};

  if (objective !== undefined && !String(objective).trim()) {
    return { status: 400, error: 'Tiêu đề mục tiêu không được để trống' };
  }
  if (status !== undefined && !['on_track', 'at_risk', 'off_track', 'done'].includes(status)) {
    return { status: 400, error: 'Trạng thái không hợp lệ' };
  }
  if (progress_mode !== undefined && !VALID_OKR_PROGRESS_MODES.includes(progress_mode)) {
    return { status: 400, error: 'Cách tính tiến độ không hợp lệ' };
  }
  if (key_results !== undefined && (!Array.isArray(key_results) || key_results.length > 10)) {
    return { status: 400, error: 'Tối đa 10 kết quả then chốt' };
  }
  const nextWeight = weight !== undefined ? Number(weight) : Number(row.weight ?? 1);
  if (!Number.isFinite(nextWeight) || nextWeight <= 0) {
    return { status: 400, error: 'Trọng số OKR phải lớn hơn 0' };
  }

  let nextOwnerId = row.owner_id;
  if (owner_id !== undefined) {
    if (owner_id && !isUserInOrg(db, owner_id, orgId)) {
      return { status: 404, error: 'Không tìm thấy người phụ trách trong tổ chức' };
    }
    nextOwnerId = owner_id || null;
  }

  let nextParentId = row.parent_okr_id || null;
  if (parent_okr_id !== undefined) {
    if (parent_okr_id === row.id) {
      return { status: 400, error: 'Mục tiêu không thể liên kết làm cha của chính nó' };
    }
    if (parent_okr_id) {
      let cur = db
        .prepare("SELECT id, parent_okr_id FROM okrs WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(parent_okr_id, orgId);
      if (!cur) return { status: 404, error: 'Không tìm thấy mục tiêu cấp trên' };
      const seen = new Set([row.id]);
      while (cur) {
        if (seen.has(cur.id)) return { status: 400, error: 'Liên kết này tạo vòng lặp phân cấp mục tiêu' };
        seen.add(cur.id);
        cur = cur.parent_okr_id
          ? db
              .prepare("SELECT id, parent_okr_id FROM okrs WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
              .get(cur.parent_okr_id, orgId)
          : null;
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

  const ctx = buildOkrComputeContext(db, orgId);
  const updatedRow = db.prepare('SELECT * FROM okrs WHERE id = ?').get(row.id);
  const computed = computeOkrWithProgress(db, updatedRow, serializeOkr, new Set(), ctx);
  if (typeof broadcast === 'function') {
    broadcast('okr:updated', computed, null, { orgId });
    const ancestorIds = new Set([nextParentId, prevParentId].filter(Boolean));
    for (const startParentId of ancestorIds) {
      let curParent = startParentId;
      let hops = 0;
      const seen = new Set([row.id]);
      while (curParent && !seen.has(curParent) && hops < 10) {
        seen.add(curParent);
        hops += 1;
        const pRow = db.prepare("SELECT * FROM okrs WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(curParent, orgId);
        if (!pRow) break;
        broadcast('okr:updated', computeOkrWithProgress(db, pRow, serializeOkr, new Set(), ctx), null, { orgId });
        curParent = pRow.parent_okr_id;
      }
    }
  }
  return { status: 200, okr: computed };
}

/** Send weekly check-in reminder notifications for active OKRs overdue for a check-in. */
export function runScheduledOkrReminders({
  db,
  broadcast,
  createNotification,
  orgId = null,
  daysThreshold = 7,
  nowIso = new Date().toISOString(),
}) {
  if (!db || typeof createNotification !== 'function') return { reminded_count: 0, okr_ids: [] };
  const nowMs = Date.parse(nowIso) || Date.now();
  const parsedThreshold = daysThreshold !== undefined && daysThreshold !== null ? Number(daysThreshold) : 7;
  const thresholdMs = Math.max(0, Number.isFinite(parsedThreshold) ? parsedThreshold : 7) * 86400 * 1000;
  const cooldownMs = 6 * 86400 * 1000;
  const sql = orgId
    ? "SELECT * FROM okrs WHERE COALESCE(org_id, 'org-ekotech') = ? AND COALESCE(status, 'on_track') != 'done' AND owner_id IS NOT NULL"
    : "SELECT * FROM okrs WHERE COALESCE(status, 'on_track') != 'done' AND owner_id IS NOT NULL";
  const rows = orgId ? db.prepare(sql).all(orgId) : db.prepare(sql).all();
  const ids = [];
  for (const row of rows) {
    const lastCheckin = db.prepare('SELECT MAX(created_at) as dt FROM okr_checkins WHERE okr_id = ?').get(row.id)?.dt;
    const refIso = lastCheckin || row.updated_at;
    const refMs = refIso ? Date.parse(refIso) : 0;
    const overdue = !lastCheckin
      ? thresholdMs === 0 || (Number.isFinite(refMs) && nowMs - refMs >= thresholdMs)
      : Number.isFinite(refMs) && nowMs - refMs >= thresholdMs;
    if (!overdue) continue;
    const lastRemMs = row.last_reminder_at ? Date.parse(row.last_reminder_at) : 0;
    if (lastRemMs && nowMs - lastRemMs < cooldownMs) continue;

    const okrOrg = row.org_id || 'org-ekotech';
    createNotification(db, broadcast, {
      user_id: row.owner_id,
      org_id: okrOrg,
      type: 'okr_checkin_reminder',
      title: 'Nhắc check-in OKR tuần này',
      body: `OKR "${row.objective}" cần cập nhật tiến độ định kỳ hàng tuần.`,
      target_tab: 'goals',
      target_id: row.id,
    });
    db.prepare('UPDATE okrs SET last_reminder_at = ? WHERE id = ?').run(nowIso, row.id);
    ids.push(row.id);
  }
  return { reminded_count: ids.length, okr_ids: ids };
}
