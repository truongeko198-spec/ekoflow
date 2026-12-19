import { v4 as uuid } from 'uuid';
import { postJsonSafely } from './safeOutbound.mjs';
import { isUserInOrg } from './guards.mjs';
import { canAccessChannel, parseJson, serializeBaseRecord, serializeBaseTable, toVnDateParts } from '../db.mjs';
import { autoLinkEntities } from '../routes/knowledgePro.mjs';

export function normalizeBaseTrigger(trigger = {}) {
  const next = trigger && typeof trigger === 'object' ? { ...trigger } : {};
  if (!next.event && next.type) next.event = next.type;
  return next;
}

export function normalizeBaseAction(action = {}) {
  if (!action || typeof action !== 'object') return {};
  const next = { ...action };
  if (next.type === 'send_chat') next.type = 'chat_message';
  if (Array.isArray(next.actions)) {
    next.actions = next.actions.map((a) => (a && a.type === 'send_chat' ? { ...a, type: 'chat_message' } : a));
  }
  return next;
}

export function interpolateBaseRecordTemplate(template, record = {}, fields = [], tableRow = {}) {
  const raw = String(template || '');
  if (!raw) return '';
  const values = record?.values || {};
  return raw.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, token) => {
    const k = String(token || '').trim();
    const kl = k.toLowerCase();
    if (kl === 'table' || kl === 'bảng') return String(tableRow?.name || '');
    if (kl === 'record_id') return String(record?.id || '');
    if (kl === 'record_title') {
      const firstFieldId = Array.isArray(fields) && fields[0]?.id ? fields[0].id : null;
      const candidate =
        (firstFieldId ? values[firstFieldId] : null) ??
        Object.values(values).find((v) => v !== '' && v !== null && v !== undefined) ??
        record?.id ??
        '';
      return Array.isArray(candidate) ? candidate.join(', ') : String(candidate ?? '');
    }
    if (Object.prototype.hasOwnProperty.call(values, k)) {
      const v = values[k];
      return Array.isArray(v) ? v.join(', ') : String(v ?? '');
    }
    const matchedField = (fields || []).find((f) => String(f.name || '').trim().toLowerCase() === kl);
    if (matchedField && Object.prototype.hasOwnProperty.call(values, matchedField.id)) {
      const v = values[matchedField.id];
      return Array.isArray(v) ? v.join(', ') : String(v ?? '');
    }
    return '';
  });
}

function evalSingleCondition(rule, values = {}) {
  const fid = rule?.field_id;
  if (!fid) return true;
  const raw = values?.[fid];
  const str = Array.isArray(raw) ? raw.join(', ').trim().toLowerCase() : String(raw ?? '').trim().toLowerCase();
  const target = String(rule.value ?? rule.equals ?? '').trim().toLowerCase();
  const op = String(rule.operator || 'eq').toLowerCase();

  if (op === 'is_empty') return str === '';
  if (op === 'not_empty') return str !== '';
  if (op === 'neq') return str !== target;
  if (op === 'contains') return target ? str.includes(target) : true;
  if (op === 'gt' || op === 'lt') {
    const l = Number(String(raw ?? '').replace(/[,\s₫%]/g, ''));
    const r = Number(String(rule.value ?? rule.equals ?? '').replace(/[,\s₫%]/g, ''));
    if (Number.isNaN(l) || Number.isNaN(r)) return false;
    return op === 'gt' ? l > r : l < r;
  }
  return target ? str === target : true;
}

export function evaluateBaseRecordConditions(trigger = {}, record = {}) {
  const values = record?.values || {};
  if (Array.isArray(trigger.conditions) && trigger.conditions.length > 0) {
    const logic = String(trigger.logic || 'and').toLowerCase();
    return logic === 'or'
      ? trigger.conditions.some((c) => evalSingleCondition(c, values))
      : trigger.conditions.every((c) => evalSingleCondition(c, values));
  }
  if (trigger.field_id && (trigger.equals !== undefined || trigger.value !== undefined || trigger.operator)) {
    return evalSingleCondition(
      { field_id: trigger.field_id, operator: trigger.operator || 'eq', value: trigger.equals ?? trigger.value ?? '' },
      values,
    );
  }
  return true;
}

export function isDateReminderDue(trigger = {}, record = {}, todayVnIso) {
  const dateFieldId = trigger.date_field_id || trigger.field_id;
  if (!dateFieldId) return false;
  const rawDate = String(record?.values?.[dateFieldId] || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) return false;

  const baseMs = Date.parse(`${rawDate}T00:00:00Z`);
  if (Number.isNaN(baseMs)) return false;
  const offsetDays = Number(trigger.offset_days || 0); // >0: Trước N ngày, 0: Đúng hạn, <0: Sau N ngày
  const targetIso = new Date(baseMs - offsetDays * 86400 * 1000).toISOString().slice(0, 10);

  if (trigger.include_overdue) {
    return todayVnIso >= targetIso;
  }
  return todayVnIso === targetIso;
}

export function executeBaseRuleActions({
  db,
  broadcast,
  createNotification,
  enrichMessageForUser,
  serializeTask,
  tableRow,
  record,
  rule,
  actorUser = null,
  eventType = 'manual',
  todayVnIso = null,
}) {
  const now = new Date().toISOString();
  const vnDate = todayVnIso || toVnDateParts(now).workDate;
  const orgId = tableRow.org_id || actorUser?.active_org_id || 'org-ekotech';
  const fields = parseJson(tableRow.fields_json, []);
  const parsedAction = parseJson(rule.action_json, {});
  const actionsList =
    Array.isArray(parsedAction?.actions) && parsedAction.actions.length > 0
      ? parsedAction.actions
      : [parsedAction];

  const fallbackVal =
    Object.values(record?.values || {}).find((v) => v !== '' && v !== null && v !== undefined) ||
    record?.id ||
    tableRow.name;

  const detail = {
    rule_name: rule.name,
    event: eventType,
    trigger_date: vnDate,
    action_type: actionsList[0]?.type || 'chat_message',
    steps_executed: [],
    summary: String(fallbackVal),
  };

  for (const act of actionsList) {
    if (!act || !act.type) continue;

    if (act.type === 'remind_notify') {
      const explicitTargets = Array.isArray(act.notify_user_ids) ? act.notify_user_ids.filter(Boolean) : [];
      const fallbackTarget = actorUser?.id || tableRow.owner_id;
      const targets = (explicitTargets.length > 0 ? explicitTargets : fallbackTarget ? [fallbackTarget] : []).filter((uid) =>
        isUserInOrg(db, uid, orgId),
      );
      const msgBody =
        interpolateBaseRecordTemplate(act.template, record, fields, tableRow) ||
        `Nhắc việc từ bảng "${tableRow.name}": ${fallbackVal}`;

      for (const uid of targets) {
        if (typeof createNotification === 'function') {
          createNotification(db, broadcast, {
            user_id: uid,
            org_id: orgId,
            type: 'base',
            title: `Nhắc việc · ${rule.name}`,
            body: msgBody,
            target_tab: 'base',
            target_id: tableRow.id,
          });
        }
      }
      detail.steps_executed.push(`remind_notify(${targets.length})`);
    } else if (act.type === 'create_task') {
      const taskId = `tsk-${uuid().slice(0, 8)}`;
      const dueDays = Number.isFinite(Number(act.due_days)) ? Number(act.due_days) : 3;
      const due = new Date(Date.now() + dueDays * 86400 * 1000).toISOString().slice(0, 10);
      const renderedTitle =
        interpolateBaseRecordTemplate(act.title_template || act.template, record, fields, tableRow) ||
        `[Base · ${tableRow.name}] ${String(fallbackVal).slice(0, 80)}`;
      const rawAssigneeId = act.assignee_id || actorUser?.id || tableRow.owner_id || 'u-minhanh';
      const assigneeId = isUserInOrg(db, rawAssigneeId, orgId) ? rawAssigneeId : tableRow.owner_id;

      db.prepare(
        'INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,due_date,tags_json,subtasks_json,cloud_files_json,project_id,estimate_hours,actual_minutes,position,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        taskId,
        orgId,
        renderedTitle.slice(0, 180),
        `Tạo tự động bởi EkoBase "${rule.name}"`,
        'todo',
        act.priority || 'medium',
        assigneeId,
        due,
        JSON.stringify(['ekobase', 'auto']),
        '[]',
        '[]',
        'proj-ekotech',
        2,
        0,
        0,
        now,
      );
      detail.created_task_id = taskId;
      detail.steps_executed.push('create_task');
      if (record?.id) {
        autoLinkEntities(db, {
          orgId,
          sourceType: 'base_record',
          sourceId: record.id,
          targetType: 'task',
          targetId: taskId,
          label: `Sinh tự động từ ${tableRow.name}`,
          actorId: actorUser?.id || 'u-ekobot',
        });
      }
      if (typeof serializeTask === 'function') {
        broadcast('task:created', serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)), null, { orgId });
      }
      if (assigneeId && typeof createNotification === 'function') {
        createNotification(db, broadcast, {
          user_id: assigneeId,
          org_id: orgId,
          type: 'task',
          title: `Nhắc việc tự động: ${renderedTitle.slice(0, 120)}`,
          body: `Tạo từ bảng "${tableRow.name}" (${rule.name})`,
          target_tab: 'tasks',
          target_id: taskId,
        });
      }
    } else if (act.type === 'send_email') {
      const uids = Array.isArray(act.to_user_ids) ? act.to_user_ids.filter(Boolean) : [];
      const targets = (
        uids.length > 0
          ? uids
          : actorUser?.id
          ? [actorUser.id]
          : tableRow.owner_id
          ? [tableRow.owner_id]
          : []
      ).filter((uid) => isUserInOrg(db, uid, orgId));
      const userRows = targets.length
        ? db
            .prepare(`SELECT id, email, name FROM users WHERE id IN (${targets.map(() => '?').join(',')}) AND active = 1`)
            .all(...targets)
        : [];
      const subject =
        interpolateBaseRecordTemplate(act.subject_template || act.template, record, fields, tableRow) ||
        `[Nhắc việc EkoBase] ${tableRow.name}: ${fallbackVal}`;
      const body =
        interpolateBaseRecordTemplate(act.template, record, fields, tableRow) ||
        `Quy tắc "${rule.name}" vừa kích hoạt trên dòng dữ liệu: ${fallbackVal}`;
      const toList = userRows.map((u) => u.email).filter(Boolean);

      for (const u of userRows) {
        const mailId = `eml-${uuid().slice(0, 8)}`;
        db.prepare(
          `INSERT INTO emails (id, org_id, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json, subject, body, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, owner_user_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          mailId,
          orgId,
          `thr-${mailId}`,
          'inbox',
          'automation@ekoflow.local',
          'EkoBase Nhắc việc Tự động',
          JSON.stringify(toList.length ? toList : [u.email]),
          '[]',
          subject.slice(0, 200),
          body,
          body.slice(0, 160),
          JSON.stringify(['Tự động hóa']),
          '[]',
          0,
          0,
          'normal',
          u.id,
          now,
        );
        if (typeof createNotification === 'function') {
          createNotification(db, broadcast, {
            user_id: u.id,
            org_id: orgId,
            type: 'mail',
            title: subject.slice(0, 120),
            body: body.slice(0, 120),
            target_tab: 'mail',
            target_id: mailId,
          });
        }
      }
      detail.steps_executed.push(`send_email(${userRows.length})`);
    } else if (act.type === 'update_record') {
      if (record?.id && act.target_field_id) {
        const nextVal = interpolateBaseRecordTemplate(act.new_value ?? '', record, fields, tableRow);
        const nextValues = { ...(record.values || {}), [act.target_field_id]: nextVal };
        record.values = nextValues;
        db.prepare('UPDATE base_records SET values_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(nextValues),
          now,
          record.id,
        );
        broadcast('base:updated', { tableId: tableRow.id }, null, { orgId });
        detail.steps_executed.push(`update_record(${act.target_field_id})`);
      }
    } else if (act.type === 'webhook') {
      const url = String(act.webhook_url || '').trim();
      if (url && /^https?:\/\//i.test(url)) {
        postJsonSafely(url, {
          body: ({
            event: act.event_name || `base.${eventType}`,
            table_id: tableRow.id,
            table_name: tableRow.name,
            rule_id: rule.id,
            rule_name: rule.name,
            record_id: record?.id || null,
            values: record?.values || {},
            triggered_at: now,
          }),
        }).catch(() => {});
        detail.steps_executed.push('webhook');
      }
    } else {
      // Default / 'chat_message'
      const targetChannel = String(act.channel_id || '').trim();
      let validCh = null;
      if (targetChannel) {
        const ch = db.prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(targetChannel, orgId);
        const isRestricted = ch && (ch.visibility === 'private' || ch.type === 'dm');
        const scopedActor = actorUser ? { ...actorUser, active_org_id: orgId } : null;
        if (ch && ((!isRestricted && scopedActor?.role_key !== 'guest') || (scopedActor && canAccessChannel(ch, scopedActor)))) {
          validCh = ch;
        } else {
          detail.skipped_channel = targetChannel;
        }
      } else {
        validCh = db
          .prepare("SELECT * FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? AND COALESCE(visibility, 'public') = 'public' AND COALESCE(type, 'channel') != 'dm' ORDER BY created_at ASC LIMIT 1")
          .get(orgId);
      }
      if (validCh) {
        const msgId = `msg-${uuid().slice(0, 8)}`;
        const customText = interpolateBaseRecordTemplate(act.template, record, fields, tableRow);
        const content = customText
          ? `[EkoBase · ${tableRow.name}] ${customText}`
          : `[EkoBase · ${tableRow.name}] ${rule.name}: ${fallbackVal}`;
        db.prepare(
          'INSERT INTO messages (id,channel_id,sender_id,content,reply_to_id,msg_type,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(msgId, validCh.id, 'u-ekobot', content, null, 'bot', null, null, '[]', '{}', 0, now);
        detail.message_id = msgId;
        detail.steps_executed.push('chat_message');
        if (typeof enrichMessageForUser === 'function') {
          broadcast(
            'message:created',
            enrichMessageForUser(db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId), actorUser?.id || 'u-ekobot'),
            null,
            { orgId },
          );
        }
      }
    }
  }

  const logId = `bal-${uuid().slice(0, 8)}`;
  db.prepare(
    'INSERT INTO base_automation_logs (id, org_id, automation_id, table_id, record_id, status, detail_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(logId, orgId, rule.id, tableRow.id, record?.id || null, 'success', JSON.stringify(detail), now);
  db.prepare('UPDATE base_automations SET last_run_at = ? WHERE id = ?').run(now, rule.id);

  return {
    id: logId,
    automation_id: rule.id,
    table_id: tableRow.id,
    record_id: record?.id || null,
    status: 'success',
    detail,
    created_at: now,
  };
}

export function nextBaseAutoNumber(db, tableId) {
  const row = db.prepare('SELECT COALESCE(MAX(auto_number), 0) as m FROM base_records WHERE table_id = ?').get(tableId);
  return Number(row?.m || 0) + 1;
}

export function recordBaseHistory(
  db,
  { orgId = 'org-ekotech', tableId, recordId, actorId = null, action = 'update', beforeValues = {}, afterValues = {} },
) {
  const id = `bh-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO base_record_history (id, org_id, table_id, record_id, actor_id, action, before_json, after_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, orgId, tableId, recordId, actorId, action, JSON.stringify(beforeValues || {}), JSON.stringify(afterValues || {}), now);
  return id;
}

export function runBaseAutomationsForTable({
  db,
  broadcast,
  createNotification,
  enrichMessageForUser,
  serializeTask,
  tableRow,
  record,
  eventType,
  actorUser = null,
  prevValues = null,
}) {
  try {
    const rules = db.prepare('SELECT * FROM base_automations WHERE table_id = ? AND enabled = 1').all(tableRow.id);
    if (!rules.length) return [];
    const logs = [];
    for (const rule of rules) {
      const trigger = normalizeBaseTrigger(parseJson(rule.trigger_json, {}));
      const trigEvent = trigger.event || '';
      if (!trigEvent) continue;
      if (eventType === 'record_updated') {
        if (trigEvent !== 'record_updated' && trigEvent !== 'field_changed') continue;
        if (trigEvent === 'field_changed' && trigger.field_id && prevValues !== null) {
          const prevVal = prevValues[trigger.field_id] ?? '';
          const nextVal = record?.values?.[trigger.field_id] ?? '';
          if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) continue;
        }
      } else if (trigEvent !== eventType) {
        continue;
      }
      if (!evaluateBaseRecordConditions(trigger, record)) continue;
      const log = executeBaseRuleActions({
        db,
        broadcast,
        createNotification,
        enrichMessageForUser,
        serializeTask,
        tableRow,
        record,
        rule,
        actorUser,
        eventType: trigEvent,
      });
      logs.push(log);
    }
    return logs;
  } catch {
    return [];
  }
}

export function runScheduledBaseReminders({
  db,
  broadcast,
  createNotification,
  enrichMessageForUser,
  serializeTask,
  tableId = null,
  automationId = null,
  force = false,
  todayVnIso = null,
  actorUser = null,
}) {
  const vnToday = todayVnIso || toVnDateParts(new Date().toISOString()).workDate;
  const rules = db
    .prepare(
      `SELECT ba.*, bt.org_id as table_org_id, bt.name as table_name, bt.fields_json, bt.owner_id as table_owner_id
       FROM base_automations ba
       JOIN base_tables bt ON bt.id = ba.table_id
       WHERE ba.enabled = 1
       ${tableId ? 'AND ba.table_id = ?' : ''}
       ${automationId ? 'AND ba.id = ?' : ''}`,
    )
    .all(...[...(tableId ? [tableId] : []), ...(automationId ? [automationId] : [])]);

  const logs = [];
  for (const rule of rules) {
    const trigger = parseJson(rule.trigger_json, {});
    const isReminderRule = trigger.event === 'date_reminder' || trigger.event === 'scheduled_recurring';
    if (!force && !isReminderRule) continue;

    const tableRow = {
      id: rule.table_id,
      org_id: rule.table_org_id || 'org-ekotech',
      name: rule.table_name,
      fields_json: rule.fields_json,
      owner_id: rule.table_owner_id,
    };

    const records = db
      .prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC')
      .all(rule.table_id)
      .map(serializeBaseRecord);

    const targets = records.length > 0 ? records : [{ id: null, values: {} }];
    for (const rec of targets) {
      if (trigger.event === 'date_reminder') {
        if (!isDateReminderDue(trigger, rec, vnToday)) continue;
      }
      if (!evaluateBaseRecordConditions(trigger, rec)) continue;

      if (!force && rec.id) {
        const alreadySent = db
          .prepare('SELECT id FROM base_automation_logs WHERE automation_id = ? AND record_id = ? AND detail_json LIKE ? LIMIT 1')
          .get(rule.id, rec.id, `%"trigger_date":"${vnToday}"%`);
        if (alreadySent) continue;
      }

      const log = executeBaseRuleActions({
        db,
        broadcast,
        createNotification,
        enrichMessageForUser,
        serializeTask,
        tableRow,
        record: rec,
        rule,
        actorUser,
        eventType: trigger.event || 'manual',
        todayVnIso: vnToday,
      });
      logs.push(log);

      // Scheduled recurring (table summary) only runs once per rule trigger unless iterating per-record
      if (trigger.event === 'scheduled_recurring') break;
    }
  }
  return logs;
}
