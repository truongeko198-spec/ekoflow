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
    const item = {
      id,
      title,
      unit,
      start,
      target,
      current,
      weight,
      auto_from_tasks: Boolean(kr.auto_from_tasks),
      progress: Number(kr.progress || 0),
    };
    item.progress = computeKrProgress(item);
    out.push(item);
  }
  return out;
}

/** Shared OKR serializer including KR math, KR task linkage, recursive child roll-up, check-in status, and owner name. */
export function computeOkrWithProgress(db, row, serializeOkr, _visited = new Set()) {
  if (!row) return null;
  const okr = serializeOkr(row);
  const orgId = okr.org_id || 'org-ekotech';
  const linked = db
    .prepare('SELECT id, title, status, assignee_id, story_points, okr_kr_id FROM tasks WHERE okr_id = ?')
    .all(okr.id);

  const rawKrs = normalizeKeyResults(okr.key_results, okr.id.slice(-4));
  const keyResults = rawKrs.map((kr) => {
    const krTasks = linked.filter((t) => t.okr_kr_id === kr.id);
    const doneKrTasks = krTasks.filter((t) => t.status === 'done').length;
    const krProgress =
      (kr.auto_from_tasks || krTasks.length > 0) && krTasks.length > 0
        ? Math.round((doneKrTasks / krTasks.length) * 100)
        : computeKrProgress(kr);
    return {
      ...kr,
      progress: krProgress,
      linked_task_count: krTasks.length,
      done_task_count: doneKrTasks,
    };
  });

  const taskProgress = linked.length
    ? Math.round((linked.filter((t) => t.status === 'done').length / linked.length) * 100)
    : 0;
  const totalKrWeight = keyResults.reduce((s, kr) => s + (kr.weight > 0 ? kr.weight : 1), 0);
  const krWeightedAvg = keyResults.length
    ? Math.round(keyResults.reduce((s, kr) => s + Number(kr.progress || 0) * (kr.weight > 0 ? kr.weight : 1), 0) / totalKrWeight)
    : 0;

  // Weighted roll-up from child OKRs when children exist
  const nextVisited = new Set(_visited);
  nextVisited.add(okr.id);
  const childRows = db
    .prepare("SELECT * FROM okrs WHERE parent_okr_id = ? AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
    .all(okr.id, orgId)
    .filter((ch) => !nextVisited.has(ch.id));
  const children = childRows.map((ch) => computeOkrWithProgress(db, ch, serializeOkr, nextVisited)).filter(Boolean);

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
    progress = okr.progress_mode === 'auto_tasks' && linked.length ? taskProgress : krWeightedAvg;
  }

  const owner = okr.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(okr.owner_id)?.name : null;
  const checkinStats = db
    .prepare('SELECT COUNT(*) as c, MAX(created_at) as last_dt FROM okr_checkins WHERE okr_id = ?')
    .get(okr.id);
  const checkinCount = checkinStats?.c || 0;
  const lastCheckinAt = checkinStats?.last_dt || null;
  const refIso = lastCheckinAt || row.updated_at || null;
  const refMs = refIso ? Date.parse(refIso) : NaN;
  const needsWeeklyCheckin =
    okr.status !== 'done' &&
    (!lastCheckinAt || (Number.isFinite(refMs) && Date.now() - refMs >= 7 * 86400 * 1000));

  return {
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
    owner_name: owner || null,
  };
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
      title_key: 'notifications.okrReminderTitle',
      body_key: 'notifications.okrReminderBody',
      body_params: { objective: row.objective },
      target_tab: 'goals',
      target_id: row.id,
    });
    db.prepare('UPDATE okrs SET last_reminder_at = ? WHERE id = ?').run(nowIso, row.id);
    ids.push(row.id);
  }
  return { reminded_count: ids.length, okr_ids: ids };
}
