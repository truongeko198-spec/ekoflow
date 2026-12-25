import express from 'express';
import { canEditBase } from '../utils/baseAccess.mjs';
import { v4 as uuid } from 'uuid';
import {
  addVnCalendarDays,
  canAccessChannel,
  canUserDecideStep,
  canViewApproval,
  computeShiftMetrics,
  enrichMessageForUser,
  ensureOrgLeaveTypes,
  getEligibleApproversForStep,
  isShiftOvernight,
  migrateLegacyPendingApprovals,
  parseJson,
  serializeApproval,
  serializeMessageForBroadcast,
  serializeTask,
  toVnDateParts,
  withTransaction,
} from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { isUserInOrg } from '../utils/guards.mjs';
import { resolveCloudFileRefs, sendCloudRefError } from '../utils/cloudFileRefs.mjs';
import { createNotification } from './enterprise.mjs';
import { autoLinkEntities } from './knowledgePro.mjs';
import { dispatchWebhookEvent } from '../utils/webhooks.mjs';
import { checkOutboundUrl, postJsonSafely } from '../utils/safeOutbound.mjs';
import { findUserAttendanceGroup, getVietnamPublicHolidays, resolveShiftForDate } from './attendanceGroups.mjs';
import {
  compileLegacyStepsToGraph,
  deriveFlatStepsFromGraph,
  evaluateWorkflowGraph,
  flattenGraphSummary,
  interpolateWorkflowTemplate,
  validateProcessGraph,
} from '../utils/workflowEngine.mjs';

const DECISIONS = ['approved', 'rejected', 'returned'];

function serializeWorkflow(row) {
  if (!row) return null;
  const steps = parseJson(row.steps_json, []);
  const rawGraph = parseJson(row.process_graph_json, {});
  const processGraph = rawGraph && Array.isArray(rawGraph.nodes) && rawGraph.nodes.length > 0
    ? rawGraph
    : compileLegacyStepsToGraph(steps);
  const settings = parseJson(row.settings_json, {
    dedup_mode: 'none',
    allow_revoke: true,
    quick_card_approval: true,
  });
  return {
    ...row,
    active: Boolean(row.active),
    group_name: row.group_name || 'Tài chính',
    icon_key: row.icon_key || 'receipt',
    steps,
    form_schema: parseJson(row.form_schema_json, []),
    process_graph: processGraph,
    settings,
    graph_summary: flattenGraphSummary(processGraph),
  };
}

function serializeShift(row) {
  if (!row) return null;
  return {
    ...row,
    is_default: Boolean(row.is_default),
    is_flexible: Boolean(row.is_flexible),
    overnight: Boolean(row.overnight),
    early_grace_minutes: Number(row.early_grace_minutes || 0),
  };
}

function currentYear() {
  return Number(toVnDateParts(new Date().toISOString()).workDate.slice(0, 4));
}

function ensureBalance(db, orgId, userId, year = currentYear()) {
  const types = ensureOrgLeaveTypes(db, orgId);
  let row = db.prepare('SELECT * FROM leave_balances WHERE org_id = ? AND user_id = ? AND year = ?').get(orgId, userId, year);
  if (!row) {
    const now = new Date().toISOString();
    const byCode = new Map(types.map((t) => [t.code, Number(t.default_days || 0)]));
    const extra = {};
    for (const t of types) {
      if (!['annual', 'sick', 'unpaid'].includes(t.code)) {
        extra[t.code] = { total: Number(t.default_days || 0), used: 0 };
      }
    }
    db.prepare(
      'INSERT OR IGNORE INTO leave_balances (id, org_id, user_id, year, annual_total, annual_used, sick_total, sick_used, unpaid_used, extra_balances_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      `lb-${year}-${uuid().slice(0, 8)}`,
      orgId,
      userId,
      year,
      byCode.has('annual') ? byCode.get('annual') : 12,
      0,
      byCode.has('sick') ? byCode.get('sick') : 5,
      0,
      0,
      JSON.stringify(extra),
      now,
    );
    row = db.prepare('SELECT * FROM leave_balances WHERE org_id = ? AND user_id = ? AND year = ?').get(orgId, userId, year);
  }
  return row;
}

function serializeBalance(row, db) {
  const user = db.prepare('SELECT id, name, avatar_color, department FROM users WHERE id = ?').get(row.user_id);
  const extra = parseJson(row.extra_balances_json, {});
  const todayVn = toVnDateParts(new Date().toISOString()).workDate;
  const carryActive =
    Number(row.carryover_days || 0) > 0 && (!row.carryover_expires_at || String(row.carryover_expires_at) >= todayVn)
      ? Number(row.carryover_days || 0)
      : 0;
  return {
    ...row,
    user_name: user?.name || row.user_id,
    carryover_days: Number(row.carryover_days || 0),
    annual_remaining: Math.max(0, Number(row.annual_total) + carryActive - Number(row.annual_used)),
    sick_remaining: Math.max(0, Number(row.sick_total) - Number(row.sick_used)),
    extra_balances: extra,
  };
}

function leaveBucket(category, orgLeaveTypes = []) {
  const raw = String(category || '').trim();
  const c = raw.toLowerCase();
  if (!c) return 'annual';
  const matched = orgLeaveTypes.find(
    (t) => String(t.code).toLowerCase() === c || String(t.name).toLowerCase() === c,
  );
  if (matched) return matched.code;
  if (c.includes('ốm') || c.includes('sick')) return 'sick';
  if (c.includes('không lương') || c.includes('unpaid')) return 'unpaid';
  if (c.includes('cưới') || c.includes('marriage')) return 'marriage';
  if (c.includes('tang') || c.includes('bereave')) return 'bereavement';
  if (c.includes('bù') || c.includes('comp')) return 'comp';
  return 'annual';
}

function validateAndApplyLeaveBalance(db, bal, bucket, days, { mutate = false, now = new Date().toISOString() } = {}) {
  const extra = parseJson(bal.extra_balances_json, {});
  const todayVn = toVnDateParts(now).workDate;
  const carryActive =
    Number(bal.carryover_days || 0) > 0 && (!bal.carryover_expires_at || String(bal.carryover_expires_at) >= todayVn)
      ? Number(bal.carryover_days || 0)
      : 0;

  if (bucket === 'annual') {
    const rem = Math.max(0, Number(bal.annual_total) + carryActive - Number(bal.annual_used));
    if (rem < days) return { ok: false, error: `Không đủ quỹ phép năm (còn ${rem} ngày, cần ${days} ngày)` };
    if (mutate && days > 0) {
      db.prepare('UPDATE leave_balances SET annual_used = annual_used + ?, updated_at = ? WHERE id = ?').run(days, now, bal.id);
    }
    return { ok: true, remaining: rem - days };
  }
  if (bucket === 'sick') {
    const rem = Math.max(0, Number(bal.sick_total) - Number(bal.sick_used));
    if (rem < days) return { ok: false, error: `Không đủ quỹ nghỉ ốm (còn ${rem} ngày, cần ${days} ngày)` };
    if (mutate && days > 0) {
      db.prepare('UPDATE leave_balances SET sick_used = sick_used + ?, updated_at = ? WHERE id = ?').run(days, now, bal.id);
    }
    return { ok: true, remaining: rem - days };
  }
  if (bucket === 'unpaid') {
    if (mutate && days > 0) {
      db.prepare('UPDATE leave_balances SET unpaid_used = unpaid_used + ?, updated_at = ? WHERE id = ?').run(days, now, bal.id);
    }
    return { ok: true, remaining: null };
  }
  const slot = extra[bucket] || { total: 0, used: 0 };
  const rem = Math.max(0, Number(slot.total || 0) - Number(slot.used || 0));
  if (rem < days) return { ok: false, error: `Không đủ quỹ phép "${bucket}" (còn ${rem} ngày, cần ${days} ngày)` };
  if (mutate && days > 0) {
    extra[bucket] = { total: Number(slot.total || 0), used: Number(slot.used || 0) + days };
    db.prepare('UPDATE leave_balances SET extra_balances_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(extra),
      now,
      bal.id,
    );
  }
  return { ok: true, remaining: rem - days };
}

/** Pick the steps that apply to a request amount (steps with threshold above the amount are skipped). */
export function resolveSteps(workflow, amountVnd) {
  const steps = (workflow?.steps || []).filter((s) => Number(s.threshold_min_vnd || 0) <= Number(amountVnd || 0));
  return steps
    .sort((a, b) => Number(a.step_order) - Number(b.step_order))
    .map((s, idx) => ({ ...s, step_order: idx + 1 }));
}

function getEffectiveNowIso(bodyNow = null) {
  if (process.env.EKOFLOW_TEST_CLOCK === '1' && bodyNow && !Number.isNaN(Date.parse(String(bodyNow)))) {
    return new Date(String(bodyNow)).toISOString();
  }
  return new Date().toISOString();
}

function addCalendarDaysIso(dateStr, deltaDays) {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function parseDmyOrIsoDate(raw) {
  const s = String(raw || '').trim();
  const iso = s.match(/^\d{4}-\d{2}-\d{2}$/);
  if (iso) return iso[0];
  const dmy = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return null;
}

function computeLeaveWorkingDates(db, requester, fields = {}, dateRange = '', nowIso = new Date().toISOString()) {
  const rawRange = String(dateRange || '');
  const isoMatches = rawRange.match(/\d{4}-\d{2}-\d{2}/g) || [];
  const dmyMatches = (rawRange.match(/\d{2}\/\d{2}\/\d{4}/g) || []).map(parseDmyOrIsoDate).filter(Boolean);
  const startDate =
    parseDmyOrIsoDate(fields.start_date) ||
    isoMatches[0] ||
    dmyMatches[0] ||
    toVnDateParts(nowIso).workDate;
  let endDate =
    parseDmyOrIsoDate(fields.end_date) ||
    isoMatches[1] ||
    dmyMatches[1] ||
    null;
  if (endDate && endDate < startDate) endDate = startDate;

  const groupInfo = requester ? findUserAttendanceGroup(db, requester) : null;
  const holidayCache = new Map();
  const isWorkingDay = (dateStr) => {
    if (groupInfo?.group) {
      return !resolveShiftForDate(db, requester, groupInfo.group, dateStr).is_day_off;
    }
    const year = Number(dateStr.slice(0, 4));
    if (!holidayCache.has(year)) {
      holidayCache.set(year, new Set(getVietnamPublicHolidays(year).map((h) => h.date)));
    }
    if (holidayCache.get(year).has(dateStr)) return false;
    const dow = new Date(`${dateStr}T12:00:00+07:00`).getUTCDay();
    return dow >= 1 && dow <= 5;
  };

  const workingDates = [];
  if (endDate) {
    let cursor = startDate;
    for (let i = 0; i < 62 && cursor <= endDate; i += 1) {
      if (isWorkingDay(cursor)) workingDates.push(cursor);
      cursor = addCalendarDaysIso(cursor, 1);
    }
  } else {
    const requestedCount = Math.max(1, Math.min(30, Math.ceil(Number(fields.leave_days || 1))));
    let cursor = startDate;
    for (let i = 0; i < 62 && workingDates.length < requestedCount; i += 1) {
      if (isWorkingDay(cursor)) workingDates.push(cursor);
      cursor = addCalendarDaysIso(cursor, 1);
    }
  }

  const explicitDays = Number(fields.leave_days || 0);
  const isHalfDay =
    (explicitDays === 0.5 || (Boolean(fields.half_day_session) && !endDate)) &&
    workingDates.length >= 1 &&
    workingDates.length <= 1;
  const halfDaySession = fields.half_day_session === 'afternoon' ? 'afternoon' : 'morning';
  const deductDays = isHalfDay ? 0.5 : workingDates.length;

  return {
    startDate,
    endDate: endDate || workingDates[workingDates.length - 1] || startDate,
    workingDates,
    deductDays,
    isHalfDay,
    halfDaySession,
  };
}

// Approval-flow webhook nodes may only post to public addresses (see utils/safeOutbound.mjs).
function workflowWebhookError(graph) {
  const seen = new Set();
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 8 || seen.has(v)) return null;
    seen.add(v);
    if (typeof v.webhook_url === 'string' && v.webhook_url.trim()) {
      const chk = checkOutboundUrl(v.webhook_url);
      if (!chk.ok) return chk.error;
    }
    for (const child of Array.isArray(v) ? v : Object.values(v)) {
      const err = walk(child, depth + 1);
      if (err) return err;
    }
    return null;
  };
  return walk(graph, 0);
}

export function createWorkflowsRouter({ db, broadcast }) {
  const router = express.Router();
  migrateLegacyPendingApprovals();

  const getApproval = (id) => db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
  const getSteps = (id) =>
    db.prepare('SELECT * FROM approval_steps WHERE approval_id = ? ORDER BY step_order ASC, rowid ASC').all(id);
  const userName = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'Ai đó';

  function getActiveStageMeta(approval) {
    if (!approval) {
      return {
        currentStepName: '',
        currentApproverIds: [],
        currentApproverRoles: [],
        delegatedApproverIds: [],
        multiMode: 'or',
        dueAt: null,
      };
    }
    const orgId = approval.org_id || 'org-ekotech';
    const todayVn = toVnDateParts(new Date().toISOString()).workDate;
    const rows = db
      .prepare("SELECT * FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending'")
      .all(approval.id, Number(approval.current_step || 1));
    const approverIds = new Set();
    const approverRoles = new Set();
    const delegatedIds = new Set();
    for (const r of rows) {
      const elig = getEligibleApproversForStep(r, {
        orgId,
        requesterId: approval.requester_id,
        todayVn,
      });
      for (const uid of elig.approverIds) approverIds.add(uid);
      for (const rk of elig.approverRoles) approverRoles.add(rk);
      for (const uid of elig.delegatedUserIds) delegatedIds.add(uid);
    }
    return {
      currentStepName: rows[0]?.step_name || '',
      currentApproverIds: [...approverIds],
      currentApproverRoles: [...approverRoles],
      delegatedApproverIds: [...delegatedIds],
      multiMode: rows[0]?.multi_mode || 'or',
      dueAt: rows[0]?.due_at || null,
    };
  }

  function hydrateFlow(approvalId, viewerUser = null) {
    const approval = getApproval(approvalId);
    if (!approval) return null;
    const rawSteps = getSteps(approvalId);
    const steps = rawSteps.map((s) => ({
      ...s,
      sla_hours: Number(s.sla_hours || 0),
      multi_mode: s.multi_mode || 'or',
      approver_name: s.approver_id ? userName(s.approver_id) : null,
      decided_by_name: s.decided_by ? userName(s.decided_by) : null,
      override_by_name: s.override_by ? userName(s.override_by) : null,
      added_by_name: s.added_by ? userName(s.added_by) : null,
    }));
    const comments = db
      .prepare('SELECT * FROM approval_comments WHERE approval_id = ? ORDER BY created_at ASC')
      .all(approvalId)
      .map((c) => ({ ...c, user_name: userName(c.user_id), attachments: parseJson(c.attachments_json, []) }));
    const workflow = approval.workflow_id
      ? serializeWorkflow(db.prepare('SELECT * FROM approval_workflows WHERE id = ?').get(approval.workflow_id))
      : null;
    const ccUserIds = parseJson(approval.cc_user_ids_json, []);
    const ccUsers = ccUserIds
      .map((uid) => db.prepare('SELECT id, name, avatar_initials, avatar_color FROM users WHERE id = ?').get(uid))
      .filter(Boolean);
    const activeRows = rawSteps.filter(
      (s) => Number(s.step_order) === Number(approval.current_step || 1) && s.status === 'pending',
    );
    const canDecideNormal =
      Boolean(viewerUser) &&
      (approval.status === 'pending' || approval.status === 'cancel_pending') &&
      activeRows.some((s) => canUserDecideStep(viewerUser, s, approval).allowed);
    const canAdminOverride =
      Boolean(viewerUser) &&
      approval.status === 'pending' &&
      approval.requester_id !== viewerUser.id &&
      !canDecideNormal &&
      activeRows.length > 0 &&
      hasPermission(db, viewerUser, '*');
    const meta = getActiveStageMeta(approval);
    return {
      approval: {
        ...serializeApproval(approval),
        cc_user_ids: ccUserIds,
        cc_users: ccUsers,
        requester_name: userName(approval.requester_id),
        can_decide: canDecideNormal,
        can_admin_override: canAdminOverride,
        can_request_cancel:
          Boolean(viewerUser) && approval.status === 'approved' && approval.requester_id === viewerUser.id,
        current_step_approvers: [...new Set([...meta.currentApproverIds, ...meta.delegatedApproverIds])],
      },
      workflow,
      steps,
      comments,
    };
  }

  function syncChatCard(approval) {
    if (!approval?.message_id) return;
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(approval.message_id);
    if (!msgRow) return;
    const payload = parseJson(msgRow.card_payload_json, {});
    const meta = getActiveStageMeta(approval);
    payload.status = approval.status;
    payload.currentStep = Number(approval.current_step || 1);
    payload.totalSteps = Number(approval.total_steps || 1);
    payload.decidedBy = approval.decided_by || null;
    payload.currentStepName = meta.currentStepName;
    payload.currentApproverIds = meta.currentApproverIds;
    payload.currentApproverRoles = meta.currentApproverRoles;
    payload.delegatedApproverIds = meta.delegatedApproverIds;
    payload.multiMode = meta.multiMode;
    payload.dueAt = meta.dueAt;
    db.prepare('UPDATE messages SET card_payload_json = ? WHERE id = ?').run(JSON.stringify(payload), approval.message_id);
    const rawMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(approval.message_id);
    if (rawMsg) {
      broadcast('message:updated', serializeMessageForBroadcast(rawMsg), null, {
        orgId: approval.org_id || 'org-ekotech',
      });
    }
  }

  function applyFinalEffects(approval, actorId, now = new Date().toISOString()) {
    const fields = parseJson(approval.custom_fields_json, {});
    const orgId = approval.org_id || 'org-ekotech';
    const requester = db.prepare('SELECT * FROM users WHERE id = ?').get(approval.requester_id);
    const pendingBroadcasts = [];
    const effects = { type: approval.type };

    if (approval.type === 'leave') {
      const orgLeaveTypes = ensureOrgLeaveTypes(db, orgId);
      const leaveCalc = computeLeaveWorkingDates(db, requester, fields, approval.date_range, now);
      const deductDays = Number(leaveCalc.deductDays || 0);
      const bucket = leaveBucket(fields.leave_category, orgLeaveTypes);
      const year = Number(String(leaveCalc.startDate || '').slice(0, 4)) || currentYear();

      if (deductDays > 0) {
        const bal = ensureBalance(db, orgId, approval.requester_id, year);
        const checkAndDeduct = validateAndApplyLeaveBalance(db, bal, bucket, deductDays, { mutate: true, now });
        if (!checkAndDeduct.ok) {
          const err = new Error(checkAndDeduct.error);
          err.statusCode = 400;
          throw err;
        }
        pendingBroadcasts.push({
          event: 'leave:updated',
          payload: serializeBalance(db.prepare('SELECT * FROM leave_balances WHERE id = ?').get(bal.id), db),
        });
      }

      const checkinIds = [];
      for (const workDate of leaveCalc.workingDates) {
        const exists = db
          .prepare('SELECT id FROM checkins WHERE user_id = ? AND COALESCE(work_date, substr(checked_in_at, 1, 10)) = ?')
          .get(approval.requester_id, workDate);
        if (exists) continue;
        const chkId = `chk-app-${uuid().slice(0, 8)}`;
        let inIso = `${workDate}T08:30:00+07:00`;
        let outIso = `${workDate}T17:30:00+07:00`;
        let mode = 'leave';
        let statusTag = 'leave';
        let note = `Nghỉ phép đã duyệt: ${approval.title}`;
        if (leaveCalc.isHalfDay) {
          mode = 'leave_half';
          if (leaveCalc.halfDaySession === 'afternoon') {
            inIso = `${workDate}T13:30:00+07:00`;
            outIso = `${workDate}T17:30:00+07:00`;
            statusTag = 'leave_half_pm';
            note = `Nghỉ nửa ngày (Chiều): ${approval.title}`;
          } else {
            inIso = `${workDate}T08:30:00+07:00`;
            outIso = `${workDate}T12:00:00+07:00`;
            statusTag = 'leave_half_am';
            note = `Nghỉ nửa ngày (Sáng): ${approval.title}`;
          }
        }
        db.prepare(
          'INSERT INTO checkins (id,org_id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days,work_date,late_minutes,early_leave_minutes,ot_minutes,note,status_tag) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(chkId, orgId, approval.requester_id, mode, '🌴', inIso, outIso, 1, workDate, 0, 0, 0, note, statusTag);
        checkinIds.push(chkId);
        pendingBroadcasts.push({
          event: 'checkin:updated',
          payload: db.prepare('SELECT * FROM checkins WHERE id = ?').get(chkId),
        });
      }

      effects.year = year;
      effects.bucket = bucket;
      effects.leave_deducted_days = deductDays;
      effects.working_dates = leaveCalc.workingDates;
      effects.is_half_day = leaveCalc.isHalfDay;
      effects.half_day_session = leaveCalc.isHalfDay ? leaveCalc.halfDaySession : null;
      effects.leave_checkin_ids = checkinIds;
      db.prepare('UPDATE approvals SET applied_effects_json = ? WHERE id = ?').run(JSON.stringify(effects), approval.id);
    } else if (approval.type === 'attendance_correction') {
      const workDate = String(fields.work_date || '').slice(0, 10);
      const inTime = /^\d{2}:\d{2}$/.test(String(fields.requested_check_in || '')) ? fields.requested_check_in : null;
      const outTime = /^\d{2}:\d{2}$/.test(String(fields.requested_check_out || '')) ? fields.requested_check_out : null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
        const existingRows = db
          .prepare(
            'SELECT * FROM checkins WHERE user_id = ? AND COALESCE(work_date, substr(checked_in_at, 1, 10)) = ? ORDER BY checked_in_at ASC',
          )
          .all(approval.requester_id, workDate);
        const firstRow = existingRows[0] || null;
        const targetRow =
          existingRows.find((r) => Boolean(r.missing_checkout) || !r.checked_out_at) ||
          existingRows[existingRows.length - 1] ||
          null;
        const grpCtx = requester ? findUserAttendanceGroup(db, requester) : null;
        const shift =
          (targetRow?.shift_id ? db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(targetRow.shift_id) : null) ||
          resolveShiftForDate(db, requester, grpCtx?.group || null, workDate).shift;

        const fallbackInParts = targetRow?.checked_in_at ? toVnDateParts(targetRow.checked_in_at) : null;
        const resolvedInTime =
          inTime ||
          (fallbackInParts
            ? `${String(Math.floor(fallbackInParts.mins / 60)).padStart(2, '0')}:${String(fallbackInParts.mins % 60).padStart(2, '0')}`
            : '08:30');
        const inIso = `${workDate}T${resolvedInTime}:00+07:00`;

        let outIso = targetRow?.checked_out_at || null;
        if (outTime) {
          const outDate =
            (isShiftOvernight(shift) || outTime < resolvedInTime) && outTime < resolvedInTime
              ? addVnCalendarDays(workDate, 1)
              : workDate;
          outIso = `${outDate}T${outTime}:00+07:00`;
        }

        const effectiveInForMetrics = firstRow && firstRow.id !== targetRow?.id ? firstRow.checked_in_at : inIso;
        const m = computeShiftMetrics(effectiveInForMetrics, outIso, targetRow?.mode || 'office', shift, workDate);
        const targetMetrics = computeShiftMetrics(inIso, outIso, targetRow?.mode || 'office', shift, workDate);

        let chkId = targetRow?.id;
        if (targetRow) {
          db.prepare(
            `UPDATE checkins
             SET checked_in_at = ?, checked_out_at = ?, work_date = ?, late_minutes = ?, early_leave_minutes = ?, ot_minutes = ?,
                 status_tag = ?, missing_checkout = 0, note = ?
             WHERE id = ?`,
          ).run(
            inIso,
            outIso,
            workDate,
            targetMetrics.lateMinutes,
            targetMetrics.earlyLeaveMinutes,
            targetMetrics.otMinutes,
            targetMetrics.statusTag,
            `Đã giải trình (${fields.correction_type || 'bổ sung'}): ${approval.title}`,
            targetRow.id,
          );
        } else {
          chkId = `chk-fix-${uuid().slice(0, 8)}`;
          db.prepare(
            'INSERT INTO checkins (id,org_id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days,work_date,late_minutes,early_leave_minutes,ot_minutes,note,status_tag,group_id,shift_id,missing_checkout) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          ).run(
            chkId,
            orgId,
            approval.requester_id,
            'office',
            '✅',
            inIso,
            outIso,
            1,
            workDate,
            m.lateMinutes,
            m.earlyLeaveMinutes,
            m.otMinutes,
            `Đã giải trình (${fields.correction_type || 'bổ sung'}): ${approval.title}`,
            m.statusTag,
            grpCtx?.group?.id || null,
            shift?.id || null,
            0,
          );
        }
        pendingBroadcasts.push({
          event: 'checkin:updated',
          payload: db.prepare('SELECT * FROM checkins WHERE id = ?').get(chkId),
        });
      }
    } else if (approval.type === 'ot' || approval.type === 'remote') {
      const dateMatch = String(approval.date_range || fields.work_date || '').match(/\d{4}-\d{2}-\d{2}/);
      const workDate = dateMatch ? dateMatch[0] : toVnDateParts(now).workDate;
      const otMinutes = approval.type === 'ot'
        ? Math.max(30, Math.round(Number(fields.ot_minutes || (Number(fields.ot_hours || 2) * 60))))
        : 0;
      const existing = db
        .prepare('SELECT * FROM checkins WHERE user_id = ? AND COALESCE(work_date, substr(checked_in_at, 1, 10)) = ? LIMIT 1')
        .get(approval.requester_id, workDate);
      let chkId = existing?.id;
      if (existing && approval.type === 'ot') {
        db.prepare("UPDATE checkins SET ot_minutes = COALESCE(ot_minutes, 0) + ?, status_tag = 'ot', note = ? WHERE id = ?")
          .run(otMinutes, `OT duyệt từ đơn: ${approval.title}`, existing.id);
      } else if (!existing) {
        chkId = `chk-app-${uuid().slice(0, 8)}`;
        const isOt = approval.type === 'ot';
        db.prepare(
          'INSERT INTO checkins (id,org_id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days,work_date,late_minutes,early_leave_minutes,ot_minutes,note,status_tag) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          chkId,
          orgId,
          approval.requester_id,
          approval.type,
          '⚡',
          `${workDate}T08:30:00+07:00`,
          isOt ? `${workDate}T19:30:00+07:00` : `${workDate}T17:30:00+07:00`,
          1,
          workDate,
          0,
          0,
          otMinutes,
          `Auto-sync từ đơn: ${approval.title}`,
          isOt ? 'ot' : 'ontime',
        );
      }
      if (chkId) {
        pendingBroadcasts.push({
          event: 'checkin:updated',
          payload: db.prepare('SELECT * FROM checkins WHERE id = ?').get(chkId),
        });
      }

      if (approval.type === 'ot' && otMinutes > 0) {
        const grpInfo = requester ? findUserAttendanceGroup(db, requester) : null;
        const shouldConvert = Boolean(grpInfo?.group?.ot_to_comp_leave) || Boolean(fields.convert_to_comp_leave);
        if (shouldConvert) {
          const rate = Number(grpInfo?.group?.ot_comp_rate || 1);
          const compDays = Math.round(((otMinutes / 480) * rate) * 100) / 100;
          if (compDays > 0) {
            const year = Number(workDate.slice(0, 4)) || currentYear();
            const bal = ensureBalance(db, orgId, approval.requester_id, year);
            const extra = parseJson(bal.extra_balances_json, {});
            const prevComp = extra.comp || { total: 0, used: 0 };
            extra.comp = {
              total: Math.round((Number(prevComp.total || 0) + compDays) * 100) / 100,
              used: Number(prevComp.used || 0),
            };
            db.prepare('UPDATE leave_balances SET extra_balances_json = ?, updated_at = ? WHERE id = ?').run(
              JSON.stringify(extra),
              now,
              bal.id,
            );
            db.prepare('UPDATE approvals SET applied_effects_json = ? WHERE id = ?').run(
              JSON.stringify({ type: 'ot', year, comp_days_added: compDays, ot_minutes: otMinutes }),
              approval.id,
            );
            pendingBroadcasts.push({
              event: 'leave:updated',
              payload: serializeBalance(db.prepare('SELECT * FROM leave_balances WHERE id = ?').get(bal.id), db),
            });
          }
        }
      }
    }

    writeAudit(db, {
      actor_id: actorId,
      org_id: orgId,
      action: 'approval.completed',
      target_type: 'approval',
      target_id: approval.id,
      detail: { title: approval.title, type: approval.type },
    });
    return pendingBroadcasts;
  }

  function revertFinalEffects(approval, actorId, now = new Date().toISOString()) {
    const orgId = approval.org_id || 'org-ekotech';
    const effects = parseJson(approval.applied_effects_json, {});
    const pendingBroadcasts = [];

    if (effects.type === 'leave' && !effects.reverted_at) {
      const days = Number(effects.leave_deducted_days || 0);
      const bucket = effects.bucket || 'annual';
      const year = Number(effects.year) || currentYear();
      if (days > 0) {
        const bal = db
          .prepare('SELECT * FROM leave_balances WHERE org_id = ? AND user_id = ? AND year = ?')
          .get(orgId, approval.requester_id, year);
        if (bal) {
          if (bucket === 'annual' || bucket === 'sick' || bucket === 'unpaid') {
            const col = bucket === 'sick' ? 'sick_used' : bucket === 'unpaid' ? 'unpaid_used' : 'annual_used';
            db.prepare(`UPDATE leave_balances SET ${col} = MAX(0, ${col} - ?), updated_at = ? WHERE id = ?`).run(
              days,
              now,
              bal.id,
            );
          } else {
            const extra = parseJson(bal.extra_balances_json, {});
            const slot = extra[bucket] || { total: 0, used: 0 };
            extra[bucket] = { total: Number(slot.total || 0), used: Math.max(0, Number(slot.used || 0) - days) };
            db.prepare('UPDATE leave_balances SET extra_balances_json = ?, updated_at = ? WHERE id = ?').run(
              JSON.stringify(extra),
              now,
              bal.id,
            );
          }
          pendingBroadcasts.push({
            event: 'leave:updated',
            payload: serializeBalance(db.prepare('SELECT * FROM leave_balances WHERE id = ?').get(bal.id), db),
          });
        }
      }
      const chkIds = Array.isArray(effects.leave_checkin_ids) ? effects.leave_checkin_ids : [];
      for (const chkId of chkIds) {
        const chk = db.prepare('SELECT * FROM checkins WHERE id = ?').get(chkId);
        if (chk) {
          db.prepare('DELETE FROM checkins WHERE id = ?').run(chkId);
          pendingBroadcasts.push({
            event: 'checkin:deleted',
            payload: { id: chkId, user_id: chk.user_id, work_date: chk.work_date },
          });
        }
      }
      db.prepare('UPDATE approvals SET applied_effects_json = ? WHERE id = ?').run(
        JSON.stringify({ ...effects, reverted_at: now }),
        approval.id,
      );
    } else if (effects.type === 'ot' && Number(effects.comp_days_added || 0) > 0 && !effects.reverted_at) {
      const year = Number(effects.year) || currentYear();
      const bal = db
        .prepare('SELECT * FROM leave_balances WHERE org_id = ? AND user_id = ? AND year = ?')
        .get(orgId, approval.requester_id, year);
      if (bal) {
        const extra = parseJson(bal.extra_balances_json, {});
        const compSlot = extra.comp || { total: 0, used: 0 };
        extra.comp = {
          total: Math.max(0, Math.round((Number(compSlot.total || 0) - Number(effects.comp_days_added)) * 100) / 100),
          used: Number(compSlot.used || 0),
        };
        db.prepare('UPDATE leave_balances SET extra_balances_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(extra),
          now,
          bal.id,
        );
        pendingBroadcasts.push({
          event: 'leave:updated',
          payload: serializeBalance(db.prepare('SELECT * FROM leave_balances WHERE id = ?').get(bal.id), db),
        });
      }
      db.prepare('UPDATE approvals SET applied_effects_json = ? WHERE id = ?').run(
        JSON.stringify({ ...effects, reverted_at: now }),
        approval.id,
      );
    }

    writeAudit(db, {
      actor_id: actorId,
      org_id: orgId,
      action: 'approval.cancelled',
      target_type: 'approval',
      target_id: approval.id,
      detail: { title: approval.title },
    });
    return pendingBroadcasts;
  }

  // ---------- Workflow Non-Code Automation Resources & Executor ----------
  function validateWorkflowGraphChannels(graph, user, orgId) {
    const queue = Array.isArray(graph?.nodes) ? [...graph.nodes] : [];
    while (queue.length > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'action_chat') {
        const cid = String(node.channel_id || '').trim();
        if (cid) {
          const ch = db.prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(cid, orgId);
          if (!ch || !canAccessChannel(ch, user)) {
            return { ok: false, error: 'Bạn không có quyền cấu hình tự động đăng tin vào kênh này' };
          }
        }
      } else if (node.type === 'action_base') {
        const tid = String(node.table_id || '').trim();
        if (tid) {
          const tbl = db.prepare("SELECT * FROM base_tables WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(tid, orgId);
          if (!tbl || !canEditBase(db, tbl, user)) {
            return { ok: false, error: 'Bạn không có quyền cấu hình tự động ghi dữ liệu vào bảng Base này' };
          }
        }
      }
      if (Array.isArray(node.branches)) {
        for (const br of node.branches) {
          if (Array.isArray(br?.nodes)) queue.push(...br.nodes);
        }
      }
      if (Array.isArray(node.nodes)) queue.push(...node.nodes);
    }
    return { ok: true };
  }

  function resolveWorkflowPostChannel(explicitChannelId, orgId, user) {
    const cid = String(explicitChannelId || '').trim();
    if (cid) {
      const ch = db.prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(cid, orgId);
      if (!ch) return null;
      const scopedUser = user ? { ...user, active_org_id: orgId } : null;
      if (ch.visibility === 'private' || ch.type === 'dm') {
        if (!scopedUser || !isUserInOrg(db, scopedUser.id, orgId) || !canAccessChannel(ch, scopedUser)) return null;
      } else if (scopedUser?.role_key === 'guest' && !canAccessChannel(ch, scopedUser)) {
        return null;
      }
      return ch;
    }
    return db
      .prepare("SELECT * FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? AND COALESCE(visibility, 'public') = 'public' AND COALESCE(type, 'channel') != 'dm' ORDER BY created_at ASC LIMIT 1")
      .get(orgId) || null;
  }

  router.get('/workflows/automation-resources', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const channels = db
      .prepare("SELECT * FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
      .all(orgId)
      .filter((ch) => canAccessChannel(ch, req.user))
      .map((ch) => ({ id: ch.id, name: ch.name, slug: ch.slug, type: ch.type }));
    const base_tables = db
      .prepare("SELECT * FROM base_tables WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
      .all(orgId)
      .filter((t) => canEditBase(db, t, req.user))
      .map((t) => ({
        id: t.id,
        name: t.name,
        icon: t.icon,
        fields: parseJson(t.fields_json, []),
      }));
    const departments = db
      .prepare("SELECT id, name FROM departments WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY sort_order ASC, name ASC")
      .all(orgId);
    res.json({ channels, base_tables, departments });
  });

  function executeAutomationNodes({ orgId, approval, requester, nodes = [], timing = 'on_submit', customFields = {}, matchedBranches = [] }) {
    const executed = [];
    const now = new Date().toISOString();
    const ctx = {
      title: approval.title,
      amountVnd: approval.amount_vnd,
      requesterName: requester?.name || 'Nhân sự',
      branchName: matchedBranches.join(' · ') || 'Mặc định',
      statusLabel: timing === 'on_approved' ? 'Đã phê duyệt' : 'Đang chờ duyệt',
      customFields,
    };

    for (const node of nodes || []) {
      const nodeTiming = node.trigger_timing === 'on_approved' ? 'on_approved' : 'on_submit';
      if (nodeTiming !== timing) continue;

      if (node.type === 'action_chat') {
        const ch = resolveWorkflowPostChannel(node.channel_id, orgId, requester);
        if (ch) {
          const msgId = `msg-${uuid().slice(0, 8)}`;
          const content =
            interpolateWorkflowTemplate(node.message_template, ctx) ||
            `[Quy trình · ${ctx.statusLabel}] ${approval.title} (${Number(approval.amount_vnd || 0).toLocaleString('vi-VN')} đ)`;
          db.prepare(
            'INSERT INTO messages (id,channel_id,sender_id,content,reply_to_id,msg_type,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
          ).run(
            msgId,
            ch.id,
            'u-ekobot',
            content,
            null,
            'bot',
            'approval_notice',
            JSON.stringify({ approvalId: approval.id, title: approval.title, status: approval.status }),
            '[]',
            '{}',
            0,
            now,
          );
          const rawMsgRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
          if (rawMsgRow) broadcast('message:created', serializeMessageForBroadcast(rawMsgRow), null, { orgId });
          executed.push({ id: node.id, type: node.type, channel_id: ch.id, message_id: msgId });
        }
      } else if (node.type === 'action_task') {
        const taskId = `tsk-${uuid().slice(0, 8)}`;
        const dueDays = Math.max(0, Number(node.due_days ?? 2));
        const due = new Date(Date.now() + dueDays * 86400 * 1000).toISOString().slice(0, 10);
        const taskTitle =
          interpolateWorkflowTemplate(node.task_title, ctx) || `[Từ Phê duyệt] ${approval.title}`;
        const assigneeId = node.assignee_id || requester?.id || approval.requester_id;
        db.prepare(
          'INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,due_date,tags_json,subtasks_json,cloud_files_json,project_id,estimate_hours,actual_minutes,position,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          taskId,
          orgId,
          taskTitle.slice(0, 180),
          `Tạo tự động từ quy trình "${approval.title}"`,
          'todo',
          node.priority || 'medium',
          assigneeId,
          due,
          JSON.stringify(['Tự động hóa']),
          '[]',
          '[]',
          'proj-ekotech',
          2,
          0,
          0,
          now,
        );
        broadcast('task:created', serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)), null, { orgId });
        if (assigneeId) {
          createNotification(db, broadcast, {
            user_id: assigneeId,
            org_id: orgId,
            type: 'task',
            title: `Công việc mới tự động: ${taskTitle.slice(0, 110)}`,
            body: `Sinh tự động từ phiếu "${approval.title}"`,
            target_tab: 'tasks',
            target_id: taskId,
          });
        }
        autoLinkEntities(db, {
          orgId,
          sourceType: 'approval',
          sourceId: approval.id,
          targetType: 'task',
          targetId: taskId,
          label: 'Tạo tự động từ phê duyệt',
          actorId: requester?.id || 'u-ekobot',
        });
        executed.push({ id: node.id, type: node.type, task_id: taskId });
      } else if (node.type === 'action_base') {
        const table = node.table_id
          ? db.prepare("SELECT * FROM base_tables WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(node.table_id, orgId)
          : null;
        const canWriteTarget =
          table &&
          ((table.visibility || 'org') === 'org' && (table.org_access || 'edit') === 'edit'
            ? true
            : requester
              ? canEditBase(db, table, { ...requester, active_org_id: orgId })
              : false);
        if (canWriteTarget) {
          const mapping = node.field_mapping && typeof node.field_mapping === 'object' ? node.field_mapping : {};
          const values = {};
          for (const [colId, tpl] of Object.entries(mapping)) {
            values[colId] = interpolateWorkflowTemplate(String(tpl ?? ''), ctx);
          }
          const recId = `rec-${uuid().slice(0, 8)}`;
          db.prepare(
            'INSERT INTO base_records (id, table_id, values_json, position, created_by, updated_at, created_at) VALUES (?,?,?,?,?,?,?)',
          ).run(recId, table.id, JSON.stringify(values), 0, requester?.id || 'u-ekobot', now, now);
          broadcast('base:updated', { tableId: table.id }, null, { orgId });
          autoLinkEntities(db, {
            orgId,
            sourceType: 'approval',
            sourceId: approval.id,
            targetType: 'base_record',
            targetId: recId,
            label: `Ghi tự động vào ${table.name}`,
            actorId: requester?.id || 'u-ekobot',
          });
          executed.push({ id: node.id, type: node.type, table_id: table.id, record_id: recId });
        }
      } else if (node.type === 'action_email') {
        const uids = Array.isArray(node.to_user_ids) && node.to_user_ids.length > 0 ? node.to_user_ids : [approval.requester_id];
        const recipients = db
          .prepare(`SELECT id, email FROM users WHERE id IN (${uids.map(() => '?').join(',')}) AND active = 1`)
          .all(...uids);
        const subject =
          interpolateWorkflowTemplate(node.subject_template, ctx) || `[EkoFlow Tự động] ${approval.title}`;
        const body =
          interpolateWorkflowTemplate(node.body_template, ctx) ||
          `Thông báo tự động từ quy trình "${approval.title}" · Trạng thái: ${ctx.statusLabel}`;
        const toEmails = recipients.map((r) => r.email).filter(Boolean);
        for (const r of recipients) {
          const mailId = `eml-${uuid().slice(0, 8)}`;
          db.prepare(
            `INSERT INTO emails (id, org_id, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json, subject, body, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, owner_user_id, created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            mailId,
            orgId,
            `thr-${mailId}`,
            'inbox',
            'workflow@ekoflow.local',
            'EkoFlow Tự động hóa',
            JSON.stringify(toEmails.length ? toEmails : [r.email]),
            '[]',
            subject.slice(0, 200),
            body,
            body.slice(0, 160),
            JSON.stringify(['Tự động hóa']),
            '[]',
            0,
            0,
            'normal',
            r.id,
            now,
          );
          createNotification(db, broadcast, {
            user_id: r.id,
            org_id: orgId,
            type: 'mail',
            title: subject.slice(0, 110),
            body: body.slice(0, 120),
            target_tab: 'mail',
            target_id: mailId,
          });
        }
        executed.push({ id: node.id, type: node.type, recipient_count: recipients.length });
      }
    }
    return executed;
  }

  // ---------- Workflow templates ----------
  router.get('/workflows/templates', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const includeInactive = req.query.all === '1' && hasPermission(db, req.user, '*');
    const rows = db
      .prepare(`SELECT * FROM approval_workflows WHERE org_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY created_at ASC`)
      .all(orgId);
    res.json(rows.map(serializeWorkflow));
  });

  router.post('/workflows/templates', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ quản trị viên mới được tạo quy trình phê duyệt' });
    const {
      name,
      type = 'expense',
      description = '',
      group_name = 'Tài chính',
      icon_key = 'receipt',
      steps = [],
      form_schema = [],
      process_graph = null,
      settings = { dedup_mode: 'none', allow_revoke: true, quick_card_approval: true },
    } = req.body || {};
    const hookErr = workflowWebhookError(process_graph);
    if (hookErr) return res.status(400).json({ error: hookErr, code: 'WEBHOOK_URL_BLOCKED' });
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập tên quy trình' });

    let resolvedGraph = process_graph;
    let cleanSteps = [];
    if (resolvedGraph && typeof resolvedGraph === 'object' && Array.isArray(resolvedGraph.nodes)) {
      const check = validateProcessGraph(resolvedGraph);
      if (!check.valid) return res.status(400).json({ error: check.error });
      const chCheck = validateWorkflowGraphChannels(resolvedGraph, req.user, getUserOrgId(req));
      if (!chCheck.ok) return res.status(403).json({ error: chCheck.error, code: 'CHANNEL_ACCESS_DENIED' });
      cleanSteps = deriveFlatStepsFromGraph(resolvedGraph);
    } else {
      if (!Array.isArray(steps) || steps.length === 0) return res.status(400).json({ error: 'Quy trình cần ít nhất 1 bước duyệt' });
      if (steps.length > 6) return res.status(400).json({ error: 'Tối đa 6 bước duyệt cho mỗi quy trình' });
      cleanSteps = steps.map((s, idx) => {
        const approverIds = Array.isArray(s.approver_ids) ? [...new Set(s.approver_ids.map(String).filter(Boolean))] : [];
        return {
          step_order: idx + 1,
          step_name: String(s.step_name || `Bước ${idx + 1}`).slice(0, 120),
          approver_role: s.approver_role || null,
          approver_id: s.approver_id || (approverIds.length === 1 ? approverIds[0] : null),
          approver_ids: approverIds,
          multi_mode: s.multi_mode === 'and' ? 'and' : 'or',
          sla_hours: Math.max(0, Number(s.sla_hours || 0)),
          threshold_min_vnd: Math.max(0, Number(s.threshold_min_vnd || 0)),
        };
      });
      if (cleanSteps.some((s) => !s.approver_id && !s.approver_role && s.approver_ids.length === 0)) {
        return res.status(400).json({ error: 'Mỗi bước cần chọn người duyệt hoặc vai trò duyệt' });
      }
      resolvedGraph = compileLegacyStepsToGraph(cleanSteps);
    }

    const id = `wf-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO approval_workflows (
        id, org_id, name, type, description, group_name, icon_key,
        min_amount_vnd, max_amount_vnd, steps_json, form_schema_json,
        process_graph_json, settings_json, active, created_by, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      getUserOrgId(req),
      String(name).trim(),
      type,
      description,
      String(group_name || 'Tài chính').trim(),
      String(icon_key || 'receipt').trim(),
      0,
      null,
      JSON.stringify(cleanSteps),
      JSON.stringify(Array.isArray(form_schema) ? form_schema : []),
      JSON.stringify(resolvedGraph),
      JSON.stringify(settings && typeof settings === 'object' ? settings : {}),
      1,
      req.user.id,
      now,
    );
    writeAudit(db, { actor_id: req.user.id, org_id: getUserOrgId(req), action: 'workflow.create', target_type: 'approval_workflow', target_id: id, detail: { name } });
    res.status(201).json(serializeWorkflow(db.prepare('SELECT * FROM approval_workflows WHERE id = ?').get(id)));
  });

  router.patch('/workflows/templates/:id', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ quản trị viên mới được sửa quy trình' });
    const wf = db.prepare('SELECT * FROM approval_workflows WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!wf) return res.status(404).json({ error: 'Không tìm thấy quy trình' });
    const { active, name, description } = req.body || {};
    db.prepare('UPDATE approval_workflows SET active = ?, name = ?, description = ? WHERE id = ?').run(
      active === undefined ? wf.active : active ? 1 : 0,
      name ? String(name).trim() : wf.name,
      description !== undefined ? String(description) : wf.description,
      wf.id,
    );
    res.json(serializeWorkflow(db.prepare('SELECT * FROM approval_workflows WHERE id = ?').get(wf.id)));
  });

  router.put('/workflows/templates/:id', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ quản trị viên mới được sửa quy trình' });
    const orgId = getUserOrgId(req);
    const wf = db.prepare('SELECT * FROM approval_workflows WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!wf) return res.status(404).json({ error: 'Không tìm thấy quy trình' });
    const {
      name,
      type = wf.type,
      description = '',
      group_name = wf.group_name || 'Tài chính',
      icon_key = wf.icon_key || 'receipt',
      steps = [],
      form_schema = [],
      process_graph = null,
      settings = null,
      active = true,
    } = req.body || {};
    const hookErr = workflowWebhookError(process_graph);
    if (hookErr) return res.status(400).json({ error: hookErr, code: 'WEBHOOK_URL_BLOCKED' });
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập tên quy trình' });

    let resolvedGraph = process_graph;
    let cleanSteps = [];
    if (resolvedGraph && typeof resolvedGraph === 'object' && Array.isArray(resolvedGraph.nodes)) {
      const check = validateProcessGraph(resolvedGraph);
      if (!check.valid) return res.status(400).json({ error: check.error });
      const chCheck = validateWorkflowGraphChannels(resolvedGraph, req.user, getUserOrgId(req));
      if (!chCheck.ok) return res.status(403).json({ error: chCheck.error, code: 'CHANNEL_ACCESS_DENIED' });
      cleanSteps = deriveFlatStepsFromGraph(resolvedGraph);
    } else {
      if (!Array.isArray(steps) || steps.length === 0) return res.status(400).json({ error: 'Quy trình cần ít nhất 1 bước duyệt' });
      if (steps.length > 6) return res.status(400).json({ error: 'Tối đa 6 bước duyệt cho mỗi quy trình' });
      cleanSteps = steps.map((s, idx) => {
        const approverIds = Array.isArray(s.approver_ids) ? [...new Set(s.approver_ids.map(String).filter(Boolean))] : [];
        return {
          step_order: idx + 1,
          step_name: String(s.step_name || `Bước ${idx + 1}`).slice(0, 120),
          approver_role: s.approver_role || null,
          approver_id: s.approver_id || (approverIds.length === 1 ? approverIds[0] : null),
          approver_ids: approverIds,
          multi_mode: s.multi_mode === 'and' ? 'and' : 'or',
          sla_hours: Math.max(0, Number(s.sla_hours || 0)),
          threshold_min_vnd: Math.max(0, Number(s.threshold_min_vnd || 0)),
        };
      });
      if (cleanSteps.some((s) => !s.approver_id && !s.approver_role && s.approver_ids.length === 0)) {
        return res.status(400).json({ error: 'Mỗi bước cần chọn người duyệt hoặc vai trò duyệt' });
      }
      resolvedGraph = compileLegacyStepsToGraph(cleanSteps);
    }

    const nextSettingsJson = settings !== null ? JSON.stringify(settings) : (wf.settings_json || '{}');
    db.prepare(
      'UPDATE approval_workflows SET name = ?, type = ?, description = ?, group_name = ?, icon_key = ?, steps_json = ?, form_schema_json = ?, process_graph_json = ?, settings_json = ?, active = ? WHERE id = ? AND org_id = ?',
    ).run(
      String(name).trim(),
      type,
      String(description),
      String(group_name || 'Tài chính').trim(),
      String(icon_key || 'receipt').trim(),
      JSON.stringify(cleanSteps),
      JSON.stringify(Array.isArray(form_schema) ? form_schema : []),
      JSON.stringify(resolvedGraph),
      nextSettingsJson,
      active ? 1 : 0,
      wf.id,
      orgId,
    );
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'workflow.update', target_type: 'approval_workflow', target_id: wf.id, detail: { name } });
    res.json(serializeWorkflow(db.prepare('SELECT * FROM approval_workflows WHERE id = ?').get(wf.id)));
  });

  router.delete('/workflows/templates/:id', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ quản trị viên mới được xóa quy trình' });
    const orgId = getUserOrgId(req);
    const info = db.prepare('DELETE FROM approval_workflows WHERE id = ? AND org_id = ?').run(req.params.id, orgId);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy quy trình' });
    res.json({ ok: true });
  });

  // ---------- Approval Delegations ----------
  router.get('/approvals/delegations', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const showAll = req.query.all === '1' && hasPermission(db, req.user, '*');
    const rows = showAll
      ? db.prepare('SELECT * FROM approval_delegations WHERE org_id = ? ORDER BY created_at DESC').all(orgId)
      : db.prepare('SELECT * FROM approval_delegations WHERE org_id = ? AND (delegator_id = ? OR delegate_to_id = ?) ORDER BY created_at DESC').all(orgId, req.user.id, req.user.id);
    res.json(
      rows.map((d) => ({
        ...d,
        active: Boolean(d.active),
        delegator_name: userName(d.delegator_id),
        delegate_to_name: userName(d.delegate_to_id),
      })),
    );
  });

  router.post('/approvals/delegations', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const { delegate_to_id, start_date, end_date, note = '' } = req.body || {};
    const ISO = /^\d{4}-\d{2}-\d{2}$/;
    if (!delegate_to_id) return res.status(400).json({ error: 'Vui lòng chọn người được ủy quyền' });
    if (delegate_to_id === req.user.id) return res.status(400).json({ error: 'Không thể tự ủy quyền cho chính mình' });
    if (!ISO.test(String(start_date || '')) || !ISO.test(String(end_date || '')) || start_date > end_date) {
      return res.status(400).json({ error: 'Khoảng ngày ủy quyền không hợp lệ' });
    }
    const target = db.prepare('SELECT id, name, role_key FROM users WHERE id = ? AND active = 1').get(delegate_to_id);
    if (!target || target.id === 'u-ekobot' || !isUserInOrg(db, delegate_to_id, orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy nhân sự được ủy quyền trong tổ chức' });
    }
    const memRole = db.prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, delegate_to_id)?.role_key;
    if ((memRole || target.role_key) === 'guest') {
      return res.status(400).json({ error: 'Không thể ủy quyền phê duyệt cho tài khoản khách' });
    }
    const id = `del-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO approval_delegations (id, org_id, delegator_id, delegate_to_id, start_date, end_date, note, active, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, req.user.id, delegate_to_id, start_date, end_date, String(note).slice(0, 300), 1, now);
    createNotification(db, broadcast, {
      user_id: delegate_to_id,
      org_id: orgId,
      type: 'approval',
      title: `${req.user.name} đã ủy quyền phê duyệt cho bạn`,
      body: `Hiệu lực từ ${start_date} đến ${end_date}${note ? ` · ${String(note).slice(0, 60)}` : ''}`,
      target_tab: 'approvals',
      target_id: id,
    });
    const created = db.prepare('SELECT * FROM approval_delegations WHERE id = ?').get(id);
    res.status(201).json({ ...created, active: true, delegator_name: req.user.name, delegate_to_name: target.name });
  });

  router.delete('/approvals/delegations/:id', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const d = db.prepare('SELECT * FROM approval_delegations WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!d) return res.status(404).json({ error: 'Không tìm thấy thiết lập ủy quyền' });
    if (d.delegator_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Bạn chỉ hủy được ủy quyền của chính mình' });
    }
    db.prepare('DELETE FROM approval_delegations WHERE id = ?').run(d.id);
    res.json({ ok: true });
  });

  // ---------- Unified Approval Engine Helpers & Core ----------
  function httpErr(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
  }

  function resolveFallbackWorkflow(orgId, type = 'expense') {
    const row =
      db
        .prepare('SELECT * FROM approval_workflows WHERE org_id = ? AND type = ? AND active = 1 ORDER BY created_at ASC LIMIT 1')
        .get(orgId, type || 'expense') ||
      db
        .prepare('SELECT * FROM approval_workflows WHERE org_id = ? AND active = 1 ORDER BY created_at ASC LIMIT 1')
        .get(orgId);
    if (row) return serializeWorkflow(row);
    const defaultSteps = [
      {
        step_order: 1,
        step_name: 'Quản lý phê duyệt',
        approver_role: 'manager',
        approver_id: null,
        approver_ids: [],
        multi_mode: 'or',
        sla_hours: 24,
      },
    ];
    return {
      id: null,
      org_id: orgId,
      name: 'Quy trình phê duyệt mặc định',
      type: type || 'expense',
      form_schema: [],
      steps: defaultSteps,
      process_graph: compileLegacyStepsToGraph(defaultSteps),
      settings: { dedup_mode: 'none', allow_revoke: true, quick_card_approval: true },
    };
  }

  function buildEvaluatedStages(wf, { amountVnd = 0, customFields = {}, requesterId = null, requesterRole = null } = {}) {
    const dagResult = evaluateWorkflowGraph(wf.process_graph, {
      amountVnd,
      customFields,
      requesterId,
      settings: wf.settings,
    });
    let stages = Array.isArray(dagResult.steps) ? dagResult.steps : [];
    if (stages.length === 0) {
      const fallbackRole = requesterRole === 'admin' ? 'manager' : 'admin';
      stages = [
        {
          step_order: 1,
          step_name: 'Quản trị viên phê duyệt',
          approver_role: fallbackRole,
          approver_id: null,
          approver_ids: [],
          node_type: 'approver',
          branch_name: '',
          multi_mode: 'or',
          sla_hours: 24,
        },
      ];
    }
    return { dagResult, stages };
  }

  function materializeApprovalSteps(approvalId, stages, nowIso = new Date().toISOString()) {
    const insStep = db.prepare(
      `INSERT INTO approval_steps
        (id, approval_id, step_order, step_name, approver_role, approver_id, status, decided_by, comment, decided_at, node_type, branch_name, multi_mode, sla_hours, due_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const nowMs = Date.parse(nowIso) || Date.now();
    let stageNum = 0;
    for (const s of stages) {
      stageNum += 1;
      const slaHours = Math.max(0, Number(s.sla_hours || 0));
      const dueAt = stageNum === 1 && slaHours > 0 ? new Date(nowMs + slaHours * 3600000).toISOString() : null;
      const multiMode = s.multi_mode === 'and' ? 'and' : 'or';
      const ids = Array.isArray(s.approver_ids) ? [...new Set(s.approver_ids.map(String).filter(Boolean))] : [];
      if (ids.length > 0) {
        for (const uid of ids) {
          insStep.run(
            `ast-${uuid().slice(0, 8)}`,
            approvalId,
            stageNum,
            s.step_name || `Bước ${stageNum}`,
            s.approver_role || null,
            uid,
            'pending',
            null,
            '',
            null,
            s.node_type || 'approver',
            s.branch_name || '',
            multiMode,
            slaHours,
            dueAt,
          );
        }
      } else {
        insStep.run(
          `ast-${uuid().slice(0, 8)}`,
          approvalId,
          stageNum,
          s.step_name || `Bước ${stageNum}`,
          s.approver_role || null,
          s.approver_id || null,
          'pending',
          null,
          '',
          null,
          s.node_type || 'approver',
          s.branch_name || '',
          multiMode,
          slaHours,
          dueAt,
        );
      }
    }
    return Math.max(1, stageNum);
  }

  function notifyStepApprovers(approvalId, stepOrder, requester) {
    const approval = getApproval(approvalId);
    if (!approval) return;
    const orgId = approval.org_id || 'org-ekotech';
    const order = Number(stepOrder || approval.current_step || 1);
    const stepRows = db
      .prepare("SELECT * FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending'")
      .all(approvalId, order);
    if (!stepRows.length) return;

    const todayVn = toVnDateParts(new Date().toISOString()).workDate;
    const targetIds = new Set();
    for (const step of stepRows) {
      if (step.approver_id && step.approver_id !== approval.requester_id) {
        targetIds.add(step.approver_id);
      } else if (step.approver_role) {
        const roleUsers = db
          .prepare(
            `SELECT id FROM users
             WHERE active = 1 AND role_key = ? AND id != ? AND id != 'u-ekobot'
               AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))`,
          )
          .all(step.approver_role, approval.requester_id, orgId, orgId);
        for (const u of roleUsers) targetIds.add(u.id);
      }
      const elig = getEligibleApproversForStep(step, {
        orgId,
        requesterId: approval.requester_id,
        todayVn,
      });
      for (const uid of elig.delegatedUserIds) targetIds.add(uid);
    }

    const stepName = stepRows[0]?.step_name || `Bước ${order}`;
    const reqName = requester?.name || userName(approval.requester_id);
    for (const uid of targetIds) {
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'approval',
        title_key: 'notifications.approvalStepWaitingTitle',
        title_params: { order, total: approval.total_steps, title: approval.title },
        body_key: 'notifications.approvalStepWaitingBody',
        body_params: { requester: reqName, step: stepName },
        target_tab: 'approvals',
        target_id: approvalId,
      });
    }
  }

  function createApprovalRequestCore(user, body = {}, { legacyAdapter = false } = {}) {
    if (!user || !user.active || user.role_key === 'guest') {
      throw httpErr(403, 'Khách không có quyền tạo đề xuất phê duyệt');
    }
    const orgId = user.active_org_id || 'org-ekotech';
    const {
      workflow_id = null,
      type = 'expense',
      title,
      amount_vnd = 0,
      reason = '',
      date_range = '',
      custom_fields = {},
      channel_id = null,
      cloud_files = [],
      cc_user_ids = [],
    } = body || {};

    if (!String(title || '').trim()) throw httpErr(400, 'Thiếu tiêu đề đề xuất');
    const amount = Number(amount_vnd) || 0;
    if (amount < 0) throw httpErr(400, 'Số tiền không hợp lệ');
    const approvalCloudRefs = resolveCloudFileRefs(db, { user, orgId, refs: cloud_files });
    if (!approvalCloudRefs.ok) throw httpErr(approvalCloudRefs.status, approvalCloudRefs.error);

    let wf = null;
    if (workflow_id) {
      wf = serializeWorkflow(
        db.prepare('SELECT * FROM approval_workflows WHERE id = ? AND org_id = ? AND active = 1').get(workflow_id, orgId),
      );
      if (!wf) throw httpErr(404, 'Quy trình phê duyệt không tồn tại hoặc đã tắt');
    } else {
      wf = resolveFallbackWorkflow(orgId, type);
    }

    const effectiveType = body.workflow_id ? wf.type : type || wf.type || 'expense';
    const fields = custom_fields && typeof custom_fields === 'object' ? { ...custom_fields } : {};
    const now = getEffectiveNowIso(body?.now);

    if (effectiveType === 'expense' && legacyAdapter && !fields.payment_method && amount >= 10000000) {
      fields.payment_method = 'Chuyển khoản công ty';
    }
    if (effectiveType === 'leave') {
      if (!fields.leave_category) fields.leave_category = 'Phép năm';
      if (fields.leave_days === undefined || fields.leave_days === null || fields.leave_days === '') {
        const calcPre = computeLeaveWorkingDates(db, user, fields, date_range, now);
        fields.leave_days = calcPre.deductDays > 0 ? calcPre.deductDays : 1;
      }
    }

    const orgLeaveTypes = effectiveType === 'leave' ? ensureOrgLeaveTypes(db, orgId) : [];

    if (!legacyAdapter && workflow_id && Array.isArray(wf.form_schema)) {
      for (const f of wf.form_schema) {
        const v = fields[f.key];
        if (f.required && (v === undefined || v === null || String(v).trim() === '')) {
          throw httpErr(400, `Vui lòng điền "${f.label}"`);
        }
        if (f.type === 'number' && v !== undefined && v !== '' && Number.isNaN(Number(v))) {
          throw httpErr(400, `"${f.label}" phải là số`);
        }
        if (f.type === 'select' && v && Array.isArray(f.options)) {
          const allowedOpts =
            f.key === 'leave_category'
              ? [...new Set([...f.options, ...orgLeaveTypes.map((lt) => lt.name), ...orgLeaveTypes.map((lt) => lt.code)])]
              : f.options;
          if (!allowedOpts.includes(v)) {
            throw httpErr(400, `Giá trị "${f.label}" không hợp lệ`);
          }
        }
      }
    }

    if (effectiveType === 'leave') {
      const explicitDays = Number(fields.leave_days || 0);
      if (!(explicitDays > 0) || explicitDays > 30) {
        throw httpErr(400, 'Số ngày nghỉ phải từ 0,5 đến 30 ngày');
      }
      const leaveCalc = computeLeaveWorkingDates(db, user, fields, date_range, now);
      if (!(leaveCalc.deductDays > 0)) {
        throw httpErr(400, 'Khoảng ngày nghỉ chỉ gồm ngày nghỉ/ngày lễ, không có ngày làm việc cần trừ phép');
      }
      const checkDays = leaveCalc.deductDays;
      const bucket = leaveBucket(fields.leave_category, orgLeaveTypes);
      const year = Number(String(leaveCalc.startDate || '').slice(0, 4)) || currentYear();
      const bal = ensureBalance(db, orgId, user.id, year);
      const preCheck = validateAndApplyLeaveBalance(db, bal, bucket, checkDays, { mutate: false, now });
      if (!preCheck.ok) {
        throw httpErr(400, preCheck.error);
      }
    }

    const { dagResult, stages } = buildEvaluatedStages(wf, {
      amountVnd: amount,
      customFields: fields,
      requesterId: user.id,
      requesterRole: user.role_key,
    });

    const cleanCc = Array.isArray(cc_user_ids)
      ? [...new Set([...cc_user_ids.map(String), ...(dagResult.ccUserIds || [])].filter((uid) => uid && uid !== user.id))]
      : [...new Set((dagResult.ccUserIds || []).filter((uid) => uid && uid !== user.id))];

    let validChannelId = null;
    if (channel_id) {
      const ch = db
        .prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(String(channel_id), orgId);
      if (ch && canAccessChannel(ch, user)) validChannelId = ch.id;
    }

    const id = `app-${uuid().slice(0, 8)}`;
    const msgId = validChannelId ? `msg-${uuid().slice(0, 8)}` : null;
    const totalStages = stages.length;

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO approvals
          (id, org_id, type, title, requester_id, amount_vnd, date_range, reason, status, decided_by, decided_at, channel_id, message_id, created_at, workflow_id, current_step, total_steps, custom_fields_json, cloud_files_json, cc_user_ids_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        orgId,
        effectiveType,
        String(title).trim(),
        user.id,
        amount,
        date_range,
        reason,
        'pending',
        null,
        null,
        validChannelId,
        msgId,
        now,
        wf.id || null,
        1,
        totalStages,
        JSON.stringify(fields),
        JSON.stringify(approvalCloudRefs.refs),
        JSON.stringify(cleanCc),
      );

      const finalStageCount = materializeApprovalSteps(id, stages, now);
      if (finalStageCount !== totalStages) {
        db.prepare('UPDATE approvals SET total_steps = ? WHERE id = ?').run(finalStageCount, id);
      }

      if (validChannelId && msgId) {
        const createdApproval = getApproval(id);
        const meta = getActiveStageMeta(createdApproval);
        db.prepare(
          'INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        ).run(
          msgId,
          validChannelId,
          user.id,
          `Yêu cầu phê duyệt: ${String(title).trim()}`,
          'approval',
          JSON.stringify({
            approvalId: id,
            type: effectiveType,
            title: String(title).trim(),
            amountVnd: amount,
            dateRange: date_range,
            reason,
            status: 'pending',
            requesterId: user.id,
            currentStep: 1,
            totalSteps: finalStageCount,
            currentStepName: meta.currentStepName,
            currentApproverIds: meta.currentApproverIds,
            currentApproverRoles: meta.currentApproverRoles,
            delegatedApproverIds: meta.delegatedApproverIds,
            multiMode: meta.multiMode,
            dueAt: meta.dueAt,
          }),
          '[]',
          '{}',
          0,
          now,
        );
      }
    });

    if (msgId) {
      const rawCardMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
      if (rawCardMsg) {
        broadcast('message:created', serializeMessageForBroadcast(rawCardMsg), null, { orgId });
      }
    }

    notifyStepApprovers(id, 1, user);
    for (const ccUid of cleanCc) {
      createNotification(db, broadcast, {
        user_id: ccUid,
        org_id: orgId,
        type: 'approval',
        title: `Bạn được CC trên phiếu: ${String(title).trim()}`,
        body: `${user.name} đã gửi đề xuất (${wf.name}) và CC cho bạn theo dõi.`,
        target_tab: 'approvals',
        target_id: id,
      });
    }
    writeAudit(db, {
      actor_id: user.id,
      org_id: orgId,
      action: 'approval.request',
      target_type: 'approval',
      target_id: id,
      detail: { workflow: wf.name, amount, matched_branches: dagResult.matchedBranches, via_legacy: legacyAdapter },
    });

    const flow = hydrateFlow(id, user);
    broadcast('approval:created', flow.approval, null, { orgId });
    dispatchWebhookEvent(db, orgId, 'approval.created', {
      id,
      title: flow.approval.title,
      amount_vnd: amount,
      workflow: wf.name,
      matched_branches: dagResult.matchedBranches,
    });
    const triggeredWebhooks = [];
    for (const wh of dagResult.webhookNodes || []) {
      if (wh.trigger_timing === 'on_approved') continue;
      triggeredWebhooks.push(wh);
      dispatchWebhookEvent(db, orgId, wh.event_name || 'approval.branch_triggered', {
        id,
        title: flow.approval.title,
        branch: wh.branch_name,
        node_label: wh.label,
      });
      if (wh.webhook_url && /^https?:\/\//i.test(wh.webhook_url)) {
        postJsonSafely(wh.webhook_url, {
          body: ({
            event: wh.event_name || 'approval.branch_triggered',
            approval_id: id,
            title: flow.approval.title,
            amount_vnd: amount,
            branch: wh.branch_name,
          }),
        }).catch(() => {});
      }
    }
    const triggeredAutomations = executeAutomationNodes({
      orgId,
      approval: flow.approval,
      requester: user,
      nodes: dagResult.automationNodes || [],
      timing: 'on_submit',
      customFields: fields,
      matchedBranches: dagResult.matchedBranches,
    });

    return {
      ...flow,
      matched_branches: dagResult.matchedBranches,
      triggered_webhooks: triggeredWebhooks,
      triggered_automations: triggeredAutomations,
    };
  }

  function decideApprovalStepCore(user, approvalId, body = {}) {
    if (!user || !user.active || user.role_key === 'guest') {
      throw httpErr(403, 'Bạn không có quyền xử lý phê duyệt');
    }
    const orgId = user.active_org_id || 'org-ekotech';
    const approval = getApproval(approvalId);
    if (!approval || (approval.org_id || 'org-ekotech') !== orgId) {
      throw httpErr(404, 'Không tìm thấy phiếu duyệt');
    }
    if (!['pending', 'cancel_pending'].includes(approval.status)) {
      throw httpErr(409, 'Phiếu này đã được xử lý xong');
    }
    const { decision, comment = '', admin_override = false } = body || {};
    if (!DECISIONS.includes(decision)) {
      throw httpErr(400, 'Quyết định không hợp lệ');
    }
    if (approval.status === 'cancel_pending' && decision === 'returned') {
      throw httpErr(400, 'Yêu cầu hủy đơn chỉ hỗ trợ duyệt hủy hoặc từ chối hủy');
    }
    if ((decision === 'rejected' || decision === 'returned') && !String(comment).trim()) {
      throw httpErr(400, 'Vui lòng ghi lý do khi từ chối hoặc trả lại');
    }
    if (approval.requester_id === user.id) {
      throw httpErr(403, 'Không thể tự phê duyệt đơn của chính mình');
    }

    const activeRows = db
      .prepare("SELECT * FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending' ORDER BY rowid ASC")
      .all(approval.id, Number(approval.current_step || 1));
    if (!activeRows.length) {
      throw httpErr(409, 'Không có bước nào đang chờ duyệt');
    }

    const now = getEffectiveNowIso(body?.now);
    const todayVn = toVnDateParts(now).workDate;

    let matchedRow = null;
    let checkRes = { allowed: false };
    for (const row of activeRows) {
      const res = canUserDecideStep(user, row, approval, { allowAdminOverride: false, todayVn });
      if (res.allowed) {
        matchedRow = row;
        checkRes = res;
        break;
      }
    }

    if (!matchedRow && admin_override === true) {
      if (!String(comment || '').trim()) {
        throw httpErr(400, 'Vui lòng nhập lý do ghi đè khi Admin duyệt thay');
      }
      const overrideRes = canUserDecideStep(user, activeRows[0], approval, { allowAdminOverride: true, todayVn });
      if (overrideRes.allowed) {
        matchedRow = activeRows[0];
        checkRes = overrideRes;
      }
    }

    if (!matchedRow) {
      throw httpErr(403, 'Bạn không thuộc danh sách người duyệt ở bước hiện tại');
    }

    const trimComment = String(comment || '').trim();
    let outcomeType = 'step_voted'; // 'step_voted' | 'stage_advanced' | 'final_decided' | 'cancel_decided'
    let finalStatus = null;
    let nextStepOrder = null;
    let txBroadcasts = [];

    withTransaction(db, () => {
      db.prepare(
        'UPDATE approval_steps SET status = ?, decided_by = ?, comment = ?, decided_at = ?, override_by = ?, override_reason = ? WHERE id = ?',
      ).run(
        decision,
        user.id,
        trimComment,
        now,
        checkRes.viaAdminOverride ? user.id : null,
        checkRes.viaAdminOverride ? trimComment : null,
        matchedRow.id,
      );

      if (checkRes.viaAdminOverride) {
        const overrideLog = `[Admin Override] ${user.name} xử lý thay bước "${matchedRow.step_name}": ${trimComment}`;
        db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
          `acm-${uuid().slice(0, 8)}`,
          approval.id,
          user.id,
          overrideLog,
          '[]',
          now,
        );
        writeAudit(db, {
          actor_id: user.id,
          org_id: orgId,
          action: 'approval.admin_override',
          target_type: 'approval',
          target_id: approval.id,
          detail: { step_id: matchedRow.id, step_name: matchedRow.step_name, decision, reason: trimComment },
        });
      } else if (trimComment) {
        db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
          `acm-${uuid().slice(0, 8)}`,
          approval.id,
          user.id,
          trimComment,
          '[]',
          now,
        );
      }

      if (approval.status === 'cancel_pending') {
        outcomeType = 'cancel_decided';
        if (decision === 'approved') {
          finalStatus = 'cancelled';
          db.prepare("UPDATE approval_steps SET status = 'skipped' WHERE approval_id = ? AND status = 'pending'").run(approval.id);
          db.prepare("UPDATE approvals SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE id = ?").run(
            user.id,
            now,
            approval.id,
          );
          txBroadcasts = revertFinalEffects(approval, user.id, now);
          db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
            `acm-${uuid().slice(0, 8)}`,
            approval.id,
            user.id,
            `Đã phê duyệt hủy đơn và hoàn lại dữ liệu phép/chấm công`,
            '[]',
            now,
          );
        } else {
          finalStatus = 'cancel_rejected';
          db.prepare("UPDATE approvals SET status = 'approved' WHERE id = ?").run(approval.id);
          db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
            `acm-${uuid().slice(0, 8)}`,
            approval.id,
            user.id,
            `Từ chối yêu cầu hủy đơn: ${trimComment}`,
            '[]',
            now,
          );
        }
        return;
      }

      if (decision === 'rejected' || decision === 'returned') {
        outcomeType = 'final_decided';
        finalStatus = decision;
        db.prepare("UPDATE approval_steps SET status = 'skipped' WHERE approval_id = ? AND status = 'pending'").run(approval.id);
        db.prepare('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(
          finalStatus,
          user.id,
          now,
          approval.id,
        );
        return;
      }

      // decision === 'approved'
      const stageMode = checkRes.viaAdminOverride ? 'or' : matchedRow.multi_mode === 'and' ? 'and' : 'or';
      let stageCompleted = true;
      if (stageMode === 'or') {
        db.prepare("UPDATE approval_steps SET status = 'skipped' WHERE approval_id = ? AND step_order = ? AND status = 'pending'").run(
          approval.id,
          Number(approval.current_step || 1),
        );
      } else {
        const rem = db
          .prepare("SELECT COUNT(*) as c FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending'")
          .get(approval.id, Number(approval.current_step || 1));
        stageCompleted = Number(rem?.c || 0) === 0;
      }

      if (!stageCompleted) {
        outcomeType = 'step_voted';
        return;
      }

      const nextRow = db
        .prepare("SELECT MIN(step_order) AS next_order FROM approval_steps WHERE approval_id = ? AND step_order > ? AND status = 'pending'")
        .get(approval.id, Number(approval.current_step || 1));

      if (nextRow && nextRow.next_order !== null) {
        outcomeType = 'stage_advanced';
        nextStepOrder = Number(nextRow.next_order);
        db.prepare('UPDATE approvals SET current_step = ? WHERE id = ?').run(nextStepOrder, approval.id);
        const nextStageRows = db
          .prepare("SELECT id, sla_hours FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending'")
          .all(approval.id, nextStepOrder);
        const nowMs = Date.parse(now) || Date.now();
        for (const nr of nextStageRows) {
          const sla = Number(nr.sla_hours || 0);
          if (sla > 0) {
            db.prepare('UPDATE approval_steps SET due_at = ? WHERE id = ?').run(new Date(nowMs + sla * 3600000).toISOString(), nr.id);
          }
        }
      } else {
        outcomeType = 'final_decided';
        finalStatus = 'approved';
        db.prepare('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(
          'approved',
          user.id,
          now,
          approval.id,
        );
        const updated = getApproval(approval.id);
        txBroadcasts = applyFinalEffects(updated, user.id, now);
      }
    });

    for (const evt of txBroadcasts) {
      broadcast(evt.event, evt.payload, null, { orgId });
    }

    const updated = getApproval(approval.id);
    if (outcomeType === 'cancel_decided') {
      createNotification(db, broadcast, {
        user_id: approval.requester_id,
        org_id: orgId,
        type: 'approval',
        title: finalStatus === 'cancelled' ? `Đã duyệt hủy đơn: ${approval.title}` : `Từ chối hủy đơn: ${approval.title}`,
        body: finalStatus === 'cancelled'
          ? `${user.name} đã xác nhận hủy đơn và hoàn dữ liệu liên quan.`
          : `${user.name}: ${trimComment}`,
        target_tab: 'approvals',
        target_id: approval.id,
      });
    } else if (outcomeType === 'final_decided') {
      const label = finalStatus === 'approved' ? 'Đã duyệt' : finalStatus === 'rejected' ? 'Bị từ chối' : 'Cần bổ sung';
      createNotification(db, broadcast, {
        user_id: approval.requester_id,
        org_id: orgId,
        type: 'approval',
        title: `${label}: ${approval.title}`,
        body: `${user.name} – ${matchedRow.step_name}${trimComment ? `: “${trimComment.slice(0, 80)}”` : ''}`,
        target_tab: 'approvals',
        target_id: approval.id,
      });
      dispatchWebhookEvent(db, orgId, `approval.${finalStatus}`, { id: updated.id, title: updated.title, amount_vnd: updated.amount_vnd });
      if (finalStatus === 'approved' && updated.workflow_id) {
        const wfRow = db.prepare('SELECT * FROM approval_workflows WHERE id = ?').get(updated.workflow_id);
        if (wfRow) {
          const wfObj = serializeWorkflow(wfRow);
          const customFields = parseJson(updated.custom_fields_json, {});
          const requester = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(updated.requester_id) || { id: updated.requester_id, name: 'Nhân sự' };
          const postDag = evaluateWorkflowGraph(wfObj.process_graph, {
            amountVnd: updated.amount_vnd,
            customFields,
            requesterId: updated.requester_id,
            settings: wfObj.settings,
          });
          executeAutomationNodes({
            orgId,
            approval: updated,
            requester,
            nodes: postDag.automationNodes || [],
            timing: 'on_approved',
            customFields,
            matchedBranches: postDag.matchedBranches,
          });
          for (const wh of (postDag.webhookNodes || []).filter((w) => w.trigger_timing === 'on_approved')) {
            dispatchWebhookEvent(db, orgId, wh.event_name || 'approval.branch_approved', {
              id: updated.id,
              title: updated.title,
              branch: wh.branch_name,
              node_label: wh.label,
            });
            if (wh.webhook_url && /^https?:\/\//i.test(wh.webhook_url)) {
              postJsonSafely(wh.webhook_url, {
                body: ({
                  event: wh.event_name || 'approval.branch_approved',
                  approval_id: updated.id,
                  title: updated.title,
                  amount_vnd: updated.amount_vnd,
                  branch: wh.branch_name,
                  status: 'approved',
                }),
              }).catch(() => {});
            }
          }
        }
      }
    } else if (outcomeType === 'stage_advanced' && nextStepOrder !== null) {
      const nextStep = db
        .prepare('SELECT * FROM approval_steps WHERE approval_id = ? AND step_order = ? LIMIT 1')
        .get(approval.id, nextStepOrder);
      const requester = db.prepare('SELECT id, name FROM users WHERE id = ?').get(approval.requester_id) || { id: approval.requester_id, name: 'Đồng nghiệp' };
      notifyStepApprovers(approval.id, nextStepOrder, requester);
      createNotification(db, broadcast, {
        user_id: approval.requester_id,
        org_id: orgId,
        type: 'approval',
        title_key: 'notifications.approvalStepPassedTitle',
        title_params: { stepOrder: matchedRow.step_order, title: approval.title },
        body_key: 'notifications.approvalStepPassedBody',
        body_params: { actor: user.name, nextStep: nextStep?.step_name || '...' },
        target_tab: 'approvals',
        target_id: approval.id,
      });
    }

    writeAudit(db, {
      actor_id: user.id,
      org_id: orgId,
      action: `approval.step.${decision}`,
      target_type: 'approval',
      target_id: approval.id,
      detail: { step: matchedRow.step_name, outcome: outcomeType, via_delegation: checkRes.viaDelegation, via_override: checkRes.viaAdminOverride },
    });
    syncChatCard(updated);
    broadcast('approval:updated', serializeApproval(updated), null, { orgId });
    return hydrateFlow(approval.id, user);
  }

  function runApprovalSlaCheck(nowIso = getEffectiveNowIso(), orgId = null) {
    const nowMs = Date.parse(nowIso);
    if (Number.isNaN(nowMs)) return { warned: 0, escalated: 0 };
    const overdueSteps = orgId
      ? db
          .prepare(
            `SELECT s.*, a.org_id, a.title, a.requester_id, a.channel_id, a.total_steps
             FROM approval_steps s
             JOIN approvals a ON s.approval_id = a.id
             WHERE a.status = 'pending'
               AND COALESCE(a.org_id, 'org-ekotech') = ?
               AND s.step_order = a.current_step
               AND s.status = 'pending'
               AND s.sla_hours > 0
               AND s.due_at IS NOT NULL`,
          )
          .all(orgId)
      : db
          .prepare(
            `SELECT s.*, a.org_id, a.title, a.requester_id, a.channel_id, a.total_steps
             FROM approval_steps s
             JOIN approvals a ON s.approval_id = a.id
             WHERE a.status = 'pending'
               AND s.step_order = a.current_step
               AND s.status = 'pending'
               AND s.sla_hours > 0
               AND s.due_at IS NOT NULL`,
          )
          .all();

    let warned = 0;
    let escalated = 0;
    const warnedApprovals = new Set();
    const escalatedApprovals = new Set();

    for (const st of overdueSteps) {
      const dueMs = Date.parse(st.due_at);
      if (Number.isNaN(dueMs)) continue;
      const slaMs = Number(st.sla_hours) * 3600000;
      const orgId = st.org_id || 'org-ekotech';

      // 1x SLA: remind approvers + bot chat message
      if (nowMs >= dueMs && !st.sla_warned_at) {
        db.prepare('UPDATE approval_steps SET sla_warned_at = ? WHERE id = ?').run(nowIso, st.id);
        warned += 1;
        const elig = getEligibleApproversForStep(st, {
          orgId,
          requesterId: st.requester_id,
          todayVn: toVnDateParts(nowIso).workDate,
        });
        const targets = new Set([...elig.approverIds, ...elig.delegatedUserIds]);
        if (elig.approverIds.length === 0 && elig.approverRoles.length > 0) {
          for (const rk of elig.approverRoles) {
            const roleUsers = db
              .prepare(
                `SELECT id FROM users
                 WHERE active = 1 AND role_key = ? AND id != ? AND id != 'u-ekobot'
                   AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))`,
              )
              .all(rk, st.requester_id, orgId, orgId);
            for (const u of roleUsers) targets.add(u.id);
          }
        }
        for (const uid of targets) {
          createNotification(db, broadcast, {
            user_id: uid,
            org_id: orgId,
            type: 'approval',
            title_key: 'notifications.approvalSlaReminderTitle',
            title_params: { hours: st.sla_hours, title: st.title },
            body_key: 'notifications.approvalSlaReminderBody',
            body_params: { step: st.step_name },
            target_tab: 'approvals',
            target_id: st.approval_id,
          });
        }
        if (!warnedApprovals.has(`${st.approval_id}:${st.step_order}`)) {
          warnedApprovals.add(`${st.approval_id}:${st.step_order}`);
          const requesterRow = st.requester_id
            ? db.prepare('SELECT id, role_key, active_org_id FROM users WHERE id = ?').get(st.requester_id)
            : null;
          const ch = resolveWorkflowPostChannel(st.channel_id, orgId, requesterRow);
          if (ch) {
            const msgId = `msg-${uuid().slice(0, 8)}`;
            db.prepare(
              'INSERT INTO messages (id,channel_id,sender_id,content,reply_to_id,msg_type,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
            ).run(
              msgId,
              ch.id,
              'u-ekobot',
              `[Nhắc SLA] Phiếu "${st.title}" (bước "${st.step_name}") đã quá hạn ${st.sla_hours}h chờ duyệt.`,
              null,
              'bot',
              'approval_sla',
              JSON.stringify({ approvalId: st.approval_id, title: st.title, stepName: st.step_name, slaHours: st.sla_hours }),
              '[]',
              '{}',
              0,
              nowIso,
            );
            const rawBotMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
            if (rawBotMsg) broadcast('message:created', serializeMessageForBroadcast(rawBotMsg), null, { orgId });
          }
        }
      }

      // 2x SLA: escalate / notify requester
      if (nowMs >= dueMs + slaMs && !st.sla_escalated_at) {
        db.prepare('UPDATE approval_steps SET sla_escalated_at = ? WHERE id = ?').run(nowIso, st.id);
        escalated += 1;
        if (!escalatedApprovals.has(`${st.approval_id}:${st.step_order}`)) {
          escalatedApprovals.add(`${st.approval_id}:${st.step_order}`);
          createNotification(db, broadcast, {
            user_id: st.requester_id,
            org_id: orgId,
            type: 'approval',
            title_key: 'notifications.approvalSla2xTitle',
            title_params: { title: st.title },
            body_key: 'notifications.approvalSla2xBody',
            body_params: { step: st.step_name, hours: st.sla_hours * 2 },
            target_tab: 'approvals',
            target_id: st.approval_id,
          });
        }
      }
    }
    return { warned, escalated };
  }

  // ---------- Multi-step approval requests ----------
  router.post('/approvals/request', requireNonGuest, (req, res) => {
    try {
      const result = createApprovalRequestCore(req.user, req.body, { legacyAdapter: false });
      res.status(201).json(result);
    } catch (err) {
      res.status(err.statusCode || 400).json({ error: err.message || 'Không thể tạo phiếu duyệt' });
    }
  });

  router.post('/approvals/check-sla', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !req.user.is_platform_admin) {
      return res.status(403).json({ error: 'Chỉ quản trị viên mới được chạy kiểm tra SLA' });
    }
    const effectiveNow = getEffectiveNowIso(req.body?.now);
    const scopeOrgId = req.user.is_platform_admin && req.body?.all_orgs ? null : getUserOrgId(req);
    const result = runApprovalSlaCheck(effectiveNow, scopeOrgId);
    res.json({ ok: true, now: effectiveNow, ...result });
  });

  router.get('/approvals/:id/flow', requireAuth, (req, res) => {
    const flow = hydrateFlow(req.params.id, req.user);
    if (!flow) return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    if ((flow.approval.org_id || 'org-ekotech') !== getUserOrgId(req) || !canViewApproval(req.user, getApproval(req.params.id))) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    res.json({
      ...flow,
      can_decide: flow.approval.can_decide,
      can_admin_override: flow.approval.can_admin_override,
      can_request_cancel: flow.approval.can_request_cancel,
    });
  });

  router.post('/approvals/:id/step-decide', requireNonGuest, (req, res) => {
    try {
      const result = decideApprovalStepCore(req.user, req.params.id, req.body);
      res.json(result);
    } catch (err) {
      res.status(err.statusCode || 400).json({ error: err.message || 'Không thể xử lý bước duyệt' });
    }
  });

  router.post('/approvals/:id/resubmit', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const approval = getApproval(req.params.id);
    if (!approval || (approval.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    if (approval.requester_id !== req.user.id) {
      return res.status(403).json({ error: 'Chỉ người tạo mới được gửi lại đề xuất' });
    }
    if (approval.status !== 'returned') {
      return res.status(409).json({ error: 'Chỉ gửi lại được phiếu đang ở trạng thái cần bổ sung' });
    }

    const {
      title,
      amount_vnd,
      date_range,
      reason,
      custom_fields,
      cloud_files,
      cc_user_ids,
      comment = '',
    } = req.body || {};

    const nextTitle = title !== undefined ? String(title).trim() : approval.title;
    if (!nextTitle) return res.status(400).json({ error: 'Thiếu tiêu đề đề xuất' });
    const nextAmount = amount_vnd !== undefined ? Number(amount_vnd) : Number(approval.amount_vnd || 0);
    if (Number.isNaN(nextAmount) || nextAmount < 0) return res.status(400).json({ error: 'Số tiền không hợp lệ' });
    const nextDateRange = date_range !== undefined ? String(date_range) : approval.date_range;
    const nextReason = reason !== undefined ? String(reason) : approval.reason;
    const existingFields = parseJson(approval.custom_fields_json, {});
    const nextFields = custom_fields && typeof custom_fields === 'object' ? { ...existingFields, ...custom_fields } : existingFields;
    let nextFiles = parseJson(approval.cloud_files_json, []);
    if (cloud_files !== undefined) {
      const resolved = resolveCloudFileRefs(db, { user: req.user, orgId, refs: cloud_files, previous: nextFiles });
      if (!resolved.ok) return sendCloudRefError(res, resolved);
      nextFiles = resolved.refs;
    }

    const wf = approval.workflow_id
      ? serializeWorkflow(db.prepare('SELECT * FROM approval_workflows WHERE id = ? AND org_id = ?').get(approval.workflow_id, orgId))
      : resolveFallbackWorkflow(orgId, approval.type);

    if (wf && Array.isArray(wf.form_schema) && approval.workflow_id) {
      for (const f of wf.form_schema) {
        const v = nextFields[f.key];
        if (f.required && (v === undefined || v === null || String(v).trim() === '')) {
          return res.status(400).json({ error: `Vui lòng điền "${f.label}"` });
        }
        if (f.type === 'number' && v !== undefined && v !== '' && Number.isNaN(Number(v))) {
          return res.status(400).json({ error: `"${f.label}" phải là số` });
        }
        if (f.type === 'select' && v && Array.isArray(f.options) && !f.options.includes(v)) {
          return res.status(400).json({ error: `Giá trị "${f.label}" không hợp lệ` });
        }
      }
    }

    const now = getEffectiveNowIso(req.body?.now);
    if (approval.type === 'leave') {
      const explicitDays = Number(nextFields.leave_days || 0);
      if (!(explicitDays > 0) || explicitDays > 30) {
        return res.status(400).json({ error: 'Số ngày nghỉ phải từ 0,5 đến 30 ngày' });
      }
      const leaveCalc = computeLeaveWorkingDates(db, req.user, nextFields, nextDateRange, now);
      if (!(leaveCalc.deductDays > 0)) {
        return res.status(400).json({ error: 'Khoảng ngày nghỉ chỉ gồm ngày nghỉ/ngày lễ' });
      }
      const bucket = leaveBucket(nextFields.leave_category);
      const year = Number(String(leaveCalc.startDate || '').slice(0, 4)) || currentYear();
      const bal = ensureBalance(db, orgId, req.user.id, year);
      if (bucket === 'annual' && Number(bal.annual_total) - Number(bal.annual_used) < leaveCalc.deductDays) {
        return res.status(400).json({ error: `Không đủ quỹ phép năm (còn ${Math.max(0, Number(bal.annual_total) - Number(bal.annual_used))} ngày)` });
      }
      if (bucket === 'sick' && Number(bal.sick_total) - Number(bal.sick_used) < leaveCalc.deductDays) {
        return res.status(400).json({ error: `Không đủ quỹ nghỉ ốm (còn ${Math.max(0, Number(bal.sick_total) - Number(bal.sick_used))} ngày)` });
      }
    }

    const { dagResult, stages } = buildEvaluatedStages(wf, {
      amountVnd: nextAmount,
      customFields: nextFields,
      requesterId: req.user.id,
      requesterRole: req.user.role_key,
    });
    const nextCc = Array.isArray(cc_user_ids)
      ? [...new Set([...cc_user_ids.map(String), ...(dagResult.ccUserIds || [])].filter((uid) => uid && uid !== req.user.id))]
      : parseJson(approval.cc_user_ids_json, []);

    withTransaction(db, () => {
      db.prepare('DELETE FROM approval_steps WHERE approval_id = ?').run(approval.id);
      const totalStages = materializeApprovalSteps(approval.id, stages, now);
      db.prepare(
        `UPDATE approvals
         SET title = ?, amount_vnd = ?, date_range = ?, reason = ?, custom_fields_json = ?, cloud_files_json = ?, cc_user_ids_json = ?,
             status = 'pending', current_step = 1, total_steps = ?, decided_by = NULL, decided_at = NULL
         WHERE id = ?`,
      ).run(
        nextTitle,
        nextAmount,
        nextDateRange,
        nextReason,
        JSON.stringify(nextFields),
        JSON.stringify(nextFiles),
        JSON.stringify(nextCc),
        totalStages,
        approval.id,
      );
      const logContent = String(comment || '').trim()
        ? `${req.user.name} đã chỉnh sửa & gửi lại: ${String(comment).trim()}`
        : `${req.user.name} đã chỉnh sửa thông tin và gửi lại đề xuất`;
      db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
        `acm-${uuid().slice(0, 8)}`,
        approval.id,
        req.user.id,
        logContent,
        '[]',
        now,
      );
    });

    notifyStepApprovers(approval.id, 1, req.user);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'approval.resubmit',
      target_type: 'approval',
      target_id: approval.id,
      detail: { title: nextTitle, amount_vnd: nextAmount, total_steps: stages.length },
    });
    const updated = getApproval(approval.id);
    syncChatCard(updated);
    broadcast('approval:updated', serializeApproval(updated), null, { orgId });
    res.json(hydrateFlow(approval.id, req.user));
  });

  router.post('/approvals/:id/withdraw', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const approval = getApproval(req.params.id);
    if (!approval || (approval.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    if (approval.requester_id !== req.user.id) {
      return res.status(403).json({ error: 'Chỉ người tạo mới có quyền thu hồi đề xuất' });
    }
    if (!['pending', 'returned'].includes(approval.status)) {
      return res.status(400).json({ error: 'Chỉ có thể thu hồi phiếu đang chờ duyệt hoặc cần bổ sung' });
    }
    const now = new Date().toISOString();
    db.prepare("UPDATE approvals SET status = 'withdrawn', decided_by = ?, decided_at = ? WHERE id = ?").run(
      req.user.id,
      now,
      approval.id,
    );
    db.prepare("UPDATE approval_steps SET status = 'skipped' WHERE approval_id = ? AND status = 'pending'").run(approval.id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'approval.withdraw',
      target_type: 'approval',
      target_id: approval.id,
      detail: { title: approval.title },
    });
    const updated = getApproval(approval.id);
    syncChatCard(updated);
    broadcast('approval:updated', serializeApproval(updated), null, { orgId });
    res.json(hydrateFlow(approval.id, req.user));
  });

  router.post('/approvals/:id/request-cancel', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const approval = getApproval(req.params.id);
    if (!approval || (approval.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    if (approval.requester_id !== req.user.id) {
      return res.status(403).json({ error: 'Chỉ người tạo mới được gửi yêu cầu hủy đơn đã duyệt' });
    }
    if (approval.status !== 'approved') {
      return res.status(409).json({ error: 'Chỉ yêu cầu hủy được phiếu đã ở trạng thái Đã duyệt' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'Vui lòng nhập lý do hủy đơn' });

    const lastApprovedRow = db
      .prepare(
        `SELECT decided_by FROM approval_steps
         WHERE approval_id = ? AND status = 'approved' AND decided_by IS NOT NULL
         ORDER BY step_order DESC, decided_at DESC LIMIT 1`,
      )
      .get(approval.id);
    const cancelApproverId =
      (lastApprovedRow?.decided_by && lastApprovedRow.decided_by !== req.user.id ? lastApprovedRow.decided_by : null) ||
      (approval.decided_by && approval.decided_by !== req.user.id ? approval.decided_by : null);

    const now = getEffectiveNowIso(req.body?.now);
    const maxOrder =
      db.prepare('SELECT COALESCE(MAX(step_order), 0) AS m FROM approval_steps WHERE approval_id = ?').get(approval.id)?.m ||
      Number(approval.total_steps || 1);
    const nextOrder = Number(maxOrder) + 1;

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO approval_steps
          (id, approval_id, step_order, step_name, approver_role, approver_id, status, decided_by, comment, decided_at, node_type, branch_name, multi_mode, sla_hours, due_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        `ast-${uuid().slice(0, 8)}`,
        approval.id,
        nextOrder,
        'Phê duyệt hủy đơn',
        cancelApproverId ? null : 'admin',
        cancelApproverId,
        'pending',
        null,
        '',
        null,
        'cancel_approver',
        '',
        'or',
        24,
        new Date(Date.parse(now) + 24 * 3600000).toISOString(),
      );
      db.prepare("UPDATE approvals SET status = 'cancel_pending', current_step = ?, total_steps = ?, cancel_reason = ? WHERE id = ?").run(
        nextOrder,
        nextOrder,
        reason,
        approval.id,
      );
      db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
        `acm-${uuid().slice(0, 8)}`,
        approval.id,
        req.user.id,
        `Yêu cầu hủy đơn đã duyệt: ${reason}`,
        '[]',
        now,
      );
    });

    notifyStepApprovers(approval.id, nextOrder, req.user);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'approval.request_cancel',
      target_type: 'approval',
      target_id: approval.id,
      detail: { reason, approver_id: cancelApproverId },
    });
    const updated = getApproval(approval.id);
    syncChatCard(updated);
    broadcast('approval:updated', serializeApproval(updated), null, { orgId });
    res.json(hydrateFlow(approval.id, req.user));
  });

  router.post('/approvals/:id/add-sign', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const approval = getApproval(req.params.id);
    if (!approval || (approval.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    if (approval.status !== 'pending') {
      return res.status(409).json({ error: 'Chỉ có thể thêm người duyệt khi phiếu đang chờ duyệt' });
    }
    const activeRows = db
      .prepare("SELECT * FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending' ORDER BY rowid ASC")
      .all(approval.id, Number(approval.current_step || 1));
    if (!activeRows.length) return res.status(409).json({ error: 'Không có bước nào đang chờ duyệt' });

    const todayVn = toVnDateParts(new Date().toISOString()).workDate;
    const callerCanDecide = activeRows.some((r) => canUserDecideStep(req.user, r, approval, { todayVn }).allowed);
    if (!callerCanDecide) {
      return res.status(403).json({ error: 'Chỉ người duyệt bước hiện tại mới được thêm người duyệt (add-sign)' });
    }

    const { user_id, position = 'before', reason = '', step_name = '' } = req.body || {};
    if (!['before', 'after'].includes(position)) {
      return res.status(400).json({ error: 'Vị trí chèn không hợp lệ (chỉ hỗ trợ before hoặc after)' });
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) return res.status(400).json({ error: 'Vui lòng nhập lý do thêm người duyệt' });
    const targetId = String(user_id || '').trim();
    if (!targetId) return res.status(400).json({ error: 'Vui lòng chọn người duyệt cần thêm' });
    if (targetId === approval.requester_id) {
      return res.status(400).json({ error: 'Không thể thêm chính người tạo đơn làm người duyệt' });
    }
    const targetUser = db
      .prepare("SELECT id, name FROM users WHERE id = ? AND active = 1 AND role_key != 'guest' AND id != 'u-ekobot'")
      .get(targetId);
    if (!targetUser || !isUserInOrg(db, targetId, orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy nhân sự hợp lệ trong tổ chức' });
    }

    const now = getEffectiveNowIso(req.body?.now);
    const curOrder = Number(approval.current_step || 1);
    const insertOrder = position === 'before' ? curOrder : curOrder + 1;
    const label = String(step_name || '').trim() || (position === 'before' ? `Bổ sung duyệt trước (${targetUser.name})` : `Bổ sung duyệt sau (${targetUser.name})`);
    const defaultSla = Number(activeRows[0]?.sla_hours || 24);
    const dueAt = position === 'before' && defaultSla > 0 ? new Date(Date.parse(now) + defaultSla * 3600000).toISOString() : null;

    withTransaction(db, () => {
      db.prepare('UPDATE approval_steps SET step_order = step_order + 1 WHERE approval_id = ? AND step_order >= ?').run(
        approval.id,
        insertOrder,
      );
      db.prepare(
        `INSERT INTO approval_steps
          (id, approval_id, step_order, step_name, approver_role, approver_id, status, decided_by, comment, decided_at, node_type, branch_name, multi_mode, sla_hours, due_at, added_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        `ast-${uuid().slice(0, 8)}`,
        approval.id,
        insertOrder,
        label.slice(0, 120),
        null,
        targetUser.id,
        'pending',
        null,
        '',
        null,
        'add_sign',
        '',
        'or',
        defaultSla,
        dueAt,
        req.user.id,
      );
      const maxOrder = db.prepare('SELECT COALESCE(MAX(step_order), 1) AS m FROM approval_steps WHERE approval_id = ?').get(approval.id)?.m || 1;
      db.prepare('UPDATE approvals SET total_steps = ? WHERE id = ?').run(Number(maxOrder), approval.id);
      const posLabel = position === 'before' ? 'trước bước hiện tại' : 'sau bước hiện tại';
      db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
        `acm-${uuid().slice(0, 8)}`,
        approval.id,
        req.user.id,
        `[Add-Sign] ${req.user.name} đã thêm ${targetUser.name} duyệt ${posLabel}: ${cleanReason}`,
        '[]',
        now,
      );
    });

    if (position === 'before') {
      notifyStepApprovers(approval.id, insertOrder, req.user);
    } else {
      createNotification(db, broadcast, {
        user_id: targetUser.id,
        org_id: orgId,
        type: 'approval',
        title_key: 'notifications.approvalAddedTitle',
        title_params: { title: approval.title },
        body_key: 'notifications.approvalAddedBody',
        body_params: { actor: req.user.name, stepOrder: insertOrder, reason: cleanReason },
        target_tab: 'approvals',
        target_id: approval.id,
      });
    }
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'approval.add_sign',
      target_type: 'approval',
      target_id: approval.id,
      detail: { added_user_id: targetUser.id, position, reason: cleanReason, insert_order: insertOrder },
    });
    const updated = getApproval(approval.id);
    syncChatCard(updated);
    broadcast('approval:updated', serializeApproval(updated), null, { orgId });
    res.json(hydrateFlow(approval.id, req.user));
  });

  router.post('/approvals/:id/transfer', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const approval = getApproval(req.params.id);
    if (!approval || (approval.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    if (approval.status !== 'pending') {
      return res.status(409).json({ error: 'Phiếu này đã xử lý xong' });
    }
    const activeRows = db
      .prepare("SELECT * FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending' ORDER BY rowid ASC")
      .all(approval.id, Number(approval.current_step || 1));
    if (!activeRows.length) return res.status(409).json({ error: 'Không có bước nào đang chờ duyệt' });
    const step = activeRows.find((r) => canUserDecideStep(req.user, r, approval).allowed);
    if (!step) {
      return res.status(403).json({ error: 'Bạn không phải người duyệt ở bước này' });
    }

    const toUserId = String(req.body?.to_user_id || '').trim();
    const comment = String(req.body?.comment || '').trim();
    if (!toUserId) return res.status(400).json({ error: 'Vui lòng chọn người nhận chuyển duyệt' });
    if (toUserId === approval.requester_id) {
      return res.status(400).json({ error: 'Không thể chuyển duyệt cho chính người tạo đề xuất' });
    }
    const targetUser = db
      .prepare("SELECT id, name, active FROM users WHERE id = ? AND active = 1 AND role_key != 'guest' AND id != 'u-ekobot'")
      .get(toUserId);
    if (!targetUser || !isUserInOrg(db, toUserId, orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy nhân sự nhận chuyển duyệt hợp lệ' });
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE approval_steps SET approver_id = ?, approver_role = NULL WHERE id = ?').run(
      targetUser.id,
      step.id,
    );
    const logMsg = `Chuyển bước duyệt "${step.step_name}" cho ${targetUser.name}${comment ? `: ${comment}` : ''}`;
    db.prepare(
      'INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)',
    ).run(`acm-${uuid().slice(0, 8)}`, approval.id, req.user.id, logMsg, '[]', now);

    createNotification(db, broadcast, {
      user_id: targetUser.id,
      org_id: orgId,
      type: 'approval',
      title_key: 'notifications.approvalTransferredTitle',
      title_params: { title: approval.title },
      body_key: 'notifications.approvalTransferredBody',
      body_params: { actor: req.user.name, step: step.step_name },
      target_tab: 'approvals',
      target_id: approval.id,
    });
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'approval.transfer',
      target_type: 'approval',
      target_id: approval.id,
      detail: { step_id: step.id, to_user_id: targetUser.id },
    });
    const updated = getApproval(approval.id);
    syncChatCard(updated);
    broadcast('approval:updated', serializeApproval(updated), null, { orgId });
    res.json(hydrateFlow(approval.id, req.user));
  });

  router.get('/approvals/:id/comments', requireAuth, (req, res) => {
    const flow = hydrateFlow(req.params.id);
    if (!flow || (flow.approval.org_id || 'org-ekotech') !== getUserOrgId(req) || !canViewApproval(req.user, getApproval(req.params.id))) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    res.json(flow.comments);
  });

  router.post('/approvals/:id/comments', requireAuth, (req, res) => {
    const approval = getApproval(req.params.id);
    if (!approval || (approval.org_id || 'org-ekotech') !== getUserOrgId(req) || !canViewApproval(req.user, approval)) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu duyệt' });
    }
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Nội dung bình luận trống' });
    if (content.length > 2000) return res.status(400).json({ error: 'Bình luận tối đa 2000 ký tự' });
    const commentFiles = resolveCloudFileRefs(db, { user: req.user, orgId: getUserOrgId(req), refs: req.body?.attachments, max: 10 });
    if (!commentFiles.ok) return sendCloudRefError(res, commentFiles);
    const id = `acm-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO approval_comments (id, approval_id, user_id, content, attachments_json, created_at) VALUES (?,?,?,?,?,?)').run(
      id, approval.id, req.user.id, content, JSON.stringify(commentFiles.refs), now,
    );
    if (approval.requester_id !== req.user.id) {
      createNotification(db, broadcast, {
        user_id: approval.requester_id,
        org_id: approval.org_id || getUserOrgId(req),
        type: 'comment',
        title_key: 'notifications.approvalCommentTitle',
        title_params: { title: approval.title },
        body_key: 'notifications.approvalCommentBody',
        body_params: { actor: req.user.name, snippet: content.slice(0, 80) },
        target_tab: 'approvals',
        target_id: approval.id,
      });
    }
    const row = db.prepare('SELECT * FROM approval_comments WHERE id = ?').get(id);
    res.status(201).json({ ...row, user_name: req.user.name, attachments: parseJson(row.attachments_json, []) });
  });

  // ---------- Configurable Leave Types & Balances ----------
  router.get('/attendance/leave-types', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const list = ensureOrgLeaveTypes(db, orgId).map((t) => ({
      ...t,
      paid: Boolean(t.paid),
      active: Boolean(t.active),
    }));
    res.json(req.query.all === '1' ? list : list.filter((t) => t.active));
  });

  router.post('/attendance/leave-types', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'approval:decide')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới được cấu hình loại phép' });
    }
    const orgId = getUserOrgId(req);
    ensureOrgLeaveTypes(db, orgId);
    const {
      code,
      name,
      default_days = 0,
      accrual_per_month = 0,
      carryover_max = 0,
      expiry_month = null,
      paid = true,
    } = req.body || {};
    const cleanCode = String(code || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!cleanCode || !String(name || '').trim()) {
      return res.status(400).json({ error: 'Vui lòng nhập mã và tên loại phép' });
    }
    const existing = db.prepare('SELECT id FROM leave_types WHERE org_id = ? AND code = ?').get(orgId, cleanCode);
    if (existing) return res.status(409).json({ error: 'Mã loại phép đã tồn tại trong tổ chức' });
    const id = `lt-${orgId.slice(0, 8)}-${cleanCode}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO leave_types (id, org_id, code, name, default_days, accrual_per_month, carryover_max, expiry_month, paid, active, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,1,?)`,
    ).run(
      id,
      orgId,
      cleanCode,
      String(name).trim(),
      Math.max(0, Number(default_days) || 0),
      Math.max(0, Number(accrual_per_month) || 0),
      Math.max(0, Number(carryover_max) || 0),
      expiry_month ? Number(expiry_month) : null,
      paid ? 1 : 0,
      now,
    );
    const created = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(id);
    res.status(201).json({ ...created, paid: Boolean(created.paid), active: Boolean(created.active) });
  });

  router.put('/attendance/leave-types/:id', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'approval:decide')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới được sửa loại phép' });
    }
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM leave_types WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy loại phép' });
    const b = req.body || {};
    db.prepare(
      `UPDATE leave_types
       SET name = ?, default_days = ?, accrual_per_month = ?, carryover_max = ?, expiry_month = ?, paid = ?, active = ?
       WHERE id = ? AND org_id = ?`,
    ).run(
      b.name !== undefined ? String(b.name).trim() || existing.name : existing.name,
      b.default_days !== undefined ? Math.max(0, Number(b.default_days) || 0) : existing.default_days,
      b.accrual_per_month !== undefined ? Math.max(0, Number(b.accrual_per_month) || 0) : existing.accrual_per_month,
      b.carryover_max !== undefined ? Math.max(0, Number(b.carryover_max) || 0) : existing.carryover_max,
      b.expiry_month !== undefined ? (b.expiry_month ? Number(b.expiry_month) : null) : existing.expiry_month,
      b.paid === undefined ? existing.paid : b.paid ? 1 : 0,
      b.active === undefined ? existing.active : b.active ? 1 : 0,
      existing.id,
      orgId,
    );
    const updated = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(existing.id);
    res.json({ ...updated, paid: Boolean(updated.paid), active: Boolean(updated.active) });
  });

  router.post('/attendance/leave-balances/accrue', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên mới được chạy cộng dồn / chuyển năm phép' });
    }
    const orgId = getUserOrgId(req);
    const types = ensureOrgLeaveTypes(db, orgId);
    const annualCfg = types.find((t) => t.code === 'annual') || { accrual_per_month: 1, carryover_max: 5, expiry_month: 3 };
    const mode = req.body?.mode === 'carryover' ? 'carryover' : 'monthly';
    const year = Number(req.body?.year) || currentYear();
    const now = getEffectiveNowIso(req.body?.now);
    const vnParts = toVnDateParts(now);
    const month = Math.min(12, Math.max(1, Number(req.body?.month) || Number(vnParts.workDate.slice(5, 7)) || 1));
    const periodKey = `${year}-${String(month).padStart(2, '0')}`;
    const force = Boolean(req.body?.force);

    if (mode === 'monthly' && !force) {
      const alreadyRan = db
        .prepare("SELECT id FROM audit_logs WHERE org_id = ? AND action = 'attendance.leave_accrue_monthly' AND target_id = ? LIMIT 1")
        .get(orgId, periodKey);
      if (alreadyRan) {
        return res.status(409).json({
          error: `Đã chạy cộng dồn phép cho tháng ${periodKey}. Truyền force=true nếu muốn cộng lại.`,
          code: 'LEAVE_ACCRUE_ALREADY_RAN',
          period: periodKey,
        });
      }
    }

    const staff = db
      .prepare(
        `SELECT id FROM users
         WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'
           AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))`,
      )
      .all(orgId, orgId);

    let updatedCount = 0;
    for (const u of staff) {
      if (mode === 'monthly') {
        const inc = Math.max(0, Number(req.body?.amount ?? annualCfg.accrual_per_month ?? 1));
        if (inc <= 0) continue;
        const bal = ensureBalance(db, orgId, u.id, year);
        db.prepare('UPDATE leave_balances SET annual_total = annual_total + ?, updated_at = ? WHERE id = ?').run(inc, now, bal.id);
        updatedCount += 1;
      } else {
        const prevBal = db
          .prepare('SELECT * FROM leave_balances WHERE org_id = ? AND user_id = ? AND year = ?')
          .get(orgId, u.id, year - 1);
        const remPrev = prevBal ? Math.max(0, Number(prevBal.annual_total) - Number(prevBal.annual_used)) : 0;
        const carryCap = Math.max(0, Number(annualCfg.carryover_max ?? 5));
        const carry = Math.min(remPrev, carryCap);
        const expMonth = Number(annualCfg.expiry_month || 3);
        const lastDay = new Date(Date.UTC(year, expMonth, 0)).getUTCDate();
        const expiresAt = `${year}-${String(expMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        const nextBal = ensureBalance(db, orgId, u.id, year);
        db.prepare('UPDATE leave_balances SET carryover_days = ?, carryover_expires_at = ?, updated_at = ? WHERE id = ?').run(
          carry,
          expiresAt,
          now,
          nextBal.id,
        );
        updatedCount += 1;
      }
    }
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: mode === 'monthly' ? 'attendance.leave_accrue_monthly' : 'attendance.leave_carryover',
      target_type: 'leave_balance',
      target_id: mode === 'monthly' ? periodKey : String(year),
      detail: { mode, year, month: mode === 'monthly' ? month : undefined, force, updated_count: updatedCount },
    });
    res.json({ ok: true, mode, year, month: mode === 'monthly' ? month : undefined, period: mode === 'monthly' ? periodKey : String(year), updated_count: updatedCount, updated: updatedCount });
  });

  // ---------- Leave balances ----------
  router.get('/attendance/leave-balances', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const year = Number(req.query.year) || currentYear();
    const isManager = hasPermission(db, req.user, '*') || hasPermission(db, req.user, 'approval:decide');
    if (req.query.all === '1' && isManager) {
      const staff = db
        .prepare(
          `SELECT id FROM users
           WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'
             AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))`,
        )
        .all(orgId, orgId);
      for (const u of staff) ensureBalance(db, orgId, u.id, year);
      const rows = db.prepare('SELECT * FROM leave_balances WHERE org_id = ? AND year = ? ORDER BY user_id').all(orgId, year);
      return res.json(rows.map((r) => serializeBalance(r, db)));
    }
    return res.json([serializeBalance(ensureBalance(db, orgId, req.user.id, year), db)]);
  });

  router.patch('/attendance/leave-balances/:userId', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ quản trị viên mới được điều chỉnh quỹ phép' });
    const orgId = getUserOrgId(req);
    if (!isUserInOrg(db, req.params.userId, orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy nhân sự trong tổ chức' });
    }
    const bal = ensureBalance(db, orgId, req.params.userId, Number(req.body?.year) || currentYear());
    const annualTotal = req.body?.annual_total !== undefined ? Number(req.body.annual_total) : bal.annual_total;
    const sickTotal = req.body?.sick_total !== undefined ? Number(req.body.sick_total) : bal.sick_total;
    if (!(annualTotal >= 0 && annualTotal <= 60) || !(sickTotal >= 0 && sickTotal <= 60)) {
      return res.status(400).json({ error: 'Số ngày phép phải trong khoảng 0–60' });
    }
    db.prepare('UPDATE leave_balances SET annual_total = ?, sick_total = ?, updated_at = ? WHERE id = ?').run(annualTotal, sickTotal, new Date().toISOString(), bal.id);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'leave.adjust', target_type: 'user', target_id: req.params.userId, detail: { annualTotal, sickTotal } });
    res.json(serializeBalance(db.prepare('SELECT * FROM leave_balances WHERE id = ?').get(bal.id), db));
  });

  // ---------- Work shifts ----------
  router.get('/attendance/shifts', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const shifts = db.prepare('SELECT * FROM work_shifts WHERE org_id = ? ORDER BY is_default DESC, start_time ASC').all(orgId).map(serializeShift);
    const counts = db
      .prepare(
        `SELECT shift_id, COUNT(*) as c
         FROM users
         WHERE active = 1
           AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))
         GROUP BY shift_id`,
      )
      .all(orgId, orgId);
    const my = db.prepare('SELECT shift_id FROM users WHERE id = ?').get(req.user.id)?.shift_id || null;
    res.json({ shifts: shifts.map((s) => ({ ...s, member_count: counts.find((c) => c.shift_id === s.id)?.c || 0 })), my_shift_id: my });
  });

  function validateShiftInput(body) {
    const {
      name,
      start_time,
      end_time,
      grace_minutes = 10,
      early_grace_minutes = 0,
      lunch_minutes = 60,
      is_flexible = false,
      overnight = false,
    } = body || {};
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!String(name || '').trim()) return { error: 'Vui lòng nhập tên ca' };
    if (!hhmm.test(String(start_time)) || !hhmm.test(String(end_time))) {
      return { error: 'Giờ bắt đầu/kết thúc phải có dạng HH:MM' };
    }
    if (String(start_time) === String(end_time)) {
      return { error: 'Giờ kết thúc phải khác giờ bắt đầu' };
    }
    const isOvernight = Boolean(overnight);
    if (String(start_time) > String(end_time) && !isOvernight) {
      return { error: 'Giờ kết thúc phải sau giờ bắt đầu (hoặc bật cờ ca qua đêm overnight)' };
    }
    return {
      ok: true,
      name: String(name).trim(),
      start_time: String(start_time),
      end_time: String(end_time),
      grace_minutes: Math.max(0, Number(grace_minutes) || 0),
      early_grace_minutes: Math.max(0, Number(early_grace_minutes) || 0),
      lunch_minutes: Math.max(0, Number(lunch_minutes) ?? 60),
      is_flexible: is_flexible ? 1 : 0,
      overnight: isOvernight ? 1 : 0,
    };
  }

  router.post('/attendance/shifts', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'approval:decide')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới được tạo ca làm việc' });
    }
    const v = validateShiftInput(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    const id = `shift-${uuid().slice(0, 8)}`;
    db.prepare(
      'INSERT INTO work_shifts (id, org_id, name, start_time, end_time, grace_minutes, early_grace_minutes, lunch_minutes, is_default, is_flexible, overnight, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      getUserOrgId(req),
      v.name,
      v.start_time,
      v.end_time,
      v.grace_minutes,
      v.early_grace_minutes,
      v.lunch_minutes,
      0,
      v.is_flexible,
      v.overnight,
      new Date().toISOString(),
    );
    res.status(201).json(serializeShift(db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(id)));
  });

  router.put('/attendance/shifts/:id', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'approval:decide')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới được sửa ca làm việc' });
    }
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM work_shifts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy ca làm việc' });
    const v = validateShiftInput(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    db.prepare(
      'UPDATE work_shifts SET name = ?, start_time = ?, end_time = ?, grace_minutes = ?, early_grace_minutes = ?, lunch_minutes = ?, is_flexible = ?, overnight = ? WHERE id = ? AND org_id = ?',
    ).run(
      v.name,
      v.start_time,
      v.end_time,
      v.grace_minutes,
      v.early_grace_minutes,
      v.lunch_minutes,
      v.is_flexible,
      v.overnight,
      existing.id,
      orgId,
    );
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'shift.update', target_type: 'work_shift', target_id: existing.id, detail: { name: v.name } });
    res.json(serializeShift(db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(existing.id)));
  });

  router.delete('/attendance/shifts/:id', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'approval:decide')) {
      return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới được xóa ca làm việc' });
    }
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM work_shifts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy ca làm việc' });
    const total = db.prepare('SELECT COUNT(*) as c FROM work_shifts WHERE org_id = ?').get(orgId)?.c || 0;
    if (total <= 1) return res.status(400).json({ error: 'Không thể xóa ca làm việc cuối cùng của công ty' });

    const fallback = db
      .prepare('SELECT id FROM work_shifts WHERE org_id = ? AND id != ? ORDER BY is_default DESC, created_at ASC LIMIT 1')
      .get(orgId, existing.id);
    if (existing.is_default && fallback?.id) {
      db.prepare('UPDATE work_shifts SET is_default = 1 WHERE id = ?').run(fallback.id);
    }
    if (fallback?.id) {
      db.prepare('UPDATE users SET shift_id = ? WHERE shift_id = ?').run(fallback.id, existing.id);
      db.prepare('UPDATE attendance_groups SET default_shift_id = ? WHERE default_shift_id = ? AND org_id = ?').run(fallback.id, existing.id, orgId);
      db.prepare('UPDATE attendance_shift_roster SET shift_id = ? WHERE shift_id = ? AND org_id = ?').run(fallback.id, existing.id, orgId);
    }
    db.prepare('DELETE FROM work_shifts WHERE id = ? AND org_id = ?').run(existing.id, orgId);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'shift.delete', target_type: 'work_shift', target_id: existing.id });
    res.json({ ok: true, id: existing.id, reassigned_to: fallback?.id || null });
  });

  router.post('/attendance/shifts/assign', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ quản trị viên mới được phân ca' });
    const orgId = getUserOrgId(req);
    const { user_id, shift_id } = req.body || {};
    if (typeof user_id !== 'string' || typeof shift_id !== 'string') {
      return res.status(400).json({ error: 'Thiếu nhân viên hoặc ca làm việc' });
    }
    const shift = db.prepare('SELECT id FROM work_shifts WHERE id = ? AND org_id = ?').get(shift_id, orgId);
    if (!shift) return res.status(404).json({ error: 'Không tìm thấy ca làm việc' });
    if (!isUserInOrg(db, user_id, orgId)) return res.status(404).json({ error: 'Không tìm thấy nhân viên trong tổ chức' });
    db.prepare('UPDATE users SET shift_id = ? WHERE id = ?').run(shift_id, user_id);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'shift.assign', target_type: 'user', target_id: user_id, detail: { shift_id } });
    res.json({ ok: true, user_id, shift_id });
  });

  // ---------- Attendance corrections (templates, monthly quota, preview, submit) ----------
  function getCorrectionQuotaInfo(orgId, user, monthStr) {
    const grpInfo = findUserAttendanceGroup(db, user);
    const limit = grpInfo?.group ? Math.max(0, Number(grpInfo.group.max_corrections_per_month ?? 3)) : 3;
    const usedRow = db
      .prepare(
        `SELECT COUNT(*) AS c FROM approvals
         WHERE org_id = ? AND requester_id = ? AND type = 'attendance_correction'
           AND status NOT IN ('rejected', 'withdrawn', 'cancelled')
           AND COALESCE(date_range, '') LIKE ?`,
      )
      .get(orgId, user.id, `${monthStr}%`);
    const used = Number(usedRow?.c || 0);
    return { limit, used, remaining: Math.max(0, limit - used), group: grpInfo?.group || null };
  }

  function resolveCorrectionInputs(user, body = {}) {
    const {
      work_date,
      requested_check_in = '',
      requested_check_out = '',
      correction_type = 'both',
    } = body || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(work_date || ''))) {
      return { error: 'Ngày giải trình không hợp lệ' };
    }
    const existingRows = db
      .prepare(
        'SELECT * FROM checkins WHERE user_id = ? AND COALESCE(work_date, substr(checked_in_at, 1, 10)) = ? ORDER BY checked_in_at ASC',
      )
      .all(user.id, work_date);
    const targetRow =
      existingRows.find((r) => Boolean(r.missing_checkout) || !r.checked_out_at) ||
      existingRows[existingRows.length - 1] ||
      null;

    let inTime = String(requested_check_in || '').trim();
    let outTime = String(requested_check_out || '').trim();
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;

    if (!inTime && targetRow?.checked_in_at) {
      const p = toVnDateParts(targetRow.checked_in_at);
      inTime = `${String(Math.floor(p.mins / 60)).padStart(2, '0')}:${String(p.mins % 60).padStart(2, '0')}`;
    }
    if (!outTime && targetRow?.checked_out_at && !targetRow.missing_checkout) {
      const p = toVnDateParts(targetRow.checked_out_at);
      outTime = `${String(Math.floor(p.mins / 60)).padStart(2, '0')}:${String(p.mins % 60).padStart(2, '0')}`;
    }

    if (correction_type === 'forgot_checkout') {
      if (!inTime) inTime = '08:30';
      if (!hhmm.test(outTime)) return { error: 'Vui lòng nhập giờ ra thực tế (HH:MM) cho mẫu Quên check-out' };
    } else if (correction_type === 'forgot_checkin') {
      if (!hhmm.test(inTime)) return { error: 'Vui lòng nhập giờ vào thực tế (HH:MM) cho mẫu Quên check-in' };
      if (outTime && !hhmm.test(outTime)) return { error: 'Giờ ra phải có dạng HH:MM' };
    } else {
      if (!hhmm.test(inTime)) return { error: 'Giờ vào phải có dạng HH:MM' };
      if (outTime && !hhmm.test(outTime)) return { error: 'Giờ ra phải có dạng HH:MM' };
    }

    return { ok: true, work_date, inTime, outTime, correction_type, existingRows, targetRow };
  }

  router.post('/attendance/corrections/preview', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const parsed = resolveCorrectionInputs(req.user, req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const quota = getCorrectionQuotaInfo(orgId, req.user, parsed.work_date.slice(0, 7));
    const shift =
      (parsed.targetRow?.shift_id ? db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(parsed.targetRow.shift_id) : null) ||
      resolveShiftForDate(db, req.user, quota.group, parsed.work_date).shift;

    const before = parsed.targetRow
      ? {
          status: parsed.targetRow.missing_checkout ? 'missing_checkout' : parsed.targetRow.status_tag,
          late_minutes: Number(parsed.targetRow.late_minutes || 0),
          early_leave_minutes: Number(parsed.targetRow.early_leave_minutes || 0),
          ot_minutes: Number(parsed.targetRow.ot_minutes || 0),
          worked_hours: parsed.targetRow.missing_checkout ? 0 : computeShiftMetrics(parsed.targetRow.checked_in_at, parsed.targetRow.checked_out_at, parsed.targetRow.mode, shift, parsed.work_date).workedHours,
        }
      : { status: 'absent', late_minutes: 0, early_leave_minutes: 0, ot_minutes: 0, worked_hours: 0 };

    const inIso = `${parsed.work_date}T${parsed.inTime}:00+07:00`;
    let outIso = null;
    if (parsed.outTime) {
      const outDate = parsed.outTime < parsed.inTime ? addVnCalendarDays(parsed.work_date, 1) : parsed.work_date;
      outIso = `${outDate}T${parsed.outTime}:00+07:00`;
    }
    const m = computeShiftMetrics(inIso, outIso, 'office', shift, parsed.work_date);
    res.json({
      work_date: parsed.work_date,
      correction_type: parsed.correction_type,
      requested_check_in: parsed.inTime,
      requested_check_out: parsed.outTime,
      shift: shift ? { id: shift.id, name: shift.name, start_time: shift.start_time, end_time: shift.end_time } : null,
      quota: { limit: quota.limit, used: quota.used, remaining: quota.remaining },
      before,
      after: {
        status: m.statusTag,
        late_minutes: m.lateMinutes,
        early_leave_minutes: m.earlyLeaveMinutes,
        ot_minutes: m.otMinutes,
        worked_hours: m.workedHours,
      },
    });
  });

  router.post('/attendance/corrections', requireNonGuest, (req, res, next) => {
    const orgId = getUserOrgId(req);
    const parsed = resolveCorrectionInputs(req.user, req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const reason = String(req.body?.reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'Vui lòng ghi lý do giải trình' });

    const quota = getCorrectionQuotaInfo(orgId, req.user, parsed.work_date.slice(0, 7));
    if (quota.limit > 0 && quota.used >= quota.limit) {
      return res.status(400).json({
        error: `Bạn đã dùng hết ${quota.used}/${quota.limit} đơn bổ sung công trong tháng ${parsed.work_date.slice(0, 7)}`,
      });
    }

    const wf = db
      .prepare("SELECT id FROM approval_workflows WHERE org_id = ? AND type = 'attendance_correction' AND active = 1 ORDER BY created_at ASC LIMIT 1")
      .get(orgId);
    if (!wf) return res.status(404).json({ error: 'Công ty chưa bật quy trình giải trình chấm công' });
    const tplLabel =
      parsed.correction_type === 'forgot_checkout'
        ? 'Quên check-out'
        : parsed.correction_type === 'forgot_checkin'
          ? 'Quên check-in'
          : 'Giải trình chấm công';
    req.body = {
      workflow_id: wf.id,
      title: `${tplLabel} ngày ${parsed.work_date.split('-').reverse().join('/')}`,
      reason,
      date_range: parsed.work_date,
      custom_fields: {
        work_date: parsed.work_date,
        requested_check_in: parsed.inTime,
        requested_check_out: parsed.outTime,
        correction_type: parsed.correction_type,
      },
    };
    req.url = '/approvals/request';
    return router.handle(req, res, next);
  });

  const slaTimer = setInterval(() => {
    try {
      runApprovalSlaCheck();
    } catch {}
  }, 60_000);
  if (typeof slaTimer.unref === 'function') slaTimer.unref();

  router.approvalEngine = {
    createApprovalRequestCore,
    decideApprovalStepCore,
    runApprovalSlaCheck,
  };

  return router;
}
