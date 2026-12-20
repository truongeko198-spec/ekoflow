import { parseJson } from '../db.mjs';
import { isCompanyMember } from './orgMembership.mjs';

const ORG = "COALESCE(org_id, 'org-ekotech')";

const OWNED_TABLES = [
  { key: 'docs', table: 'docs', column: 'author_id', extra: 'AND deleted_at IS NULL' },
  { key: 'sheets', table: 'spreadsheets', column: 'owner_id', extra: 'AND deleted_at IS NULL' },
  { key: 'bases', table: 'base_tables', column: 'owner_id', extra: '' },
  { key: 'files', table: 'cloud_files', column: 'owner_id', extra: '' },
  { key: 'folders', table: 'cloud_folders', column: 'owner_id', extra: '' },
  { key: 'task_lists', table: 'task_lists', column: 'owner_id', extra: '' },
  { key: 'deals', table: 'deals', column: 'owner_id', extra: '' },
  { key: 'okrs', table: 'okrs', column: 'owner_id', extra: '' },
];

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function openTaskRows(db, userId, orgId) {
  return db
    .prepare(
      `SELECT id, assignee_id, assignee_ids_json FROM tasks
       WHERE ${ORG} = ? AND status != 'done'
         AND (assignee_id = ? OR assignee_ids_json LIKE ?)`,
    )
    .all(orgId, userId, `%"${userId}"%`)
    .filter((t) => t.assignee_id === userId || parseJson(t.assignee_ids_json, []).includes(userId));
}

function pendingStepRows(db, userId, orgId) {
  return db
    .prepare(
      `SELECT s.id, s.approval_id FROM approval_steps s
       JOIN approvals a ON a.id = s.approval_id
       WHERE s.approver_id = ? AND s.status = 'pending' AND a.status = 'pending'
         AND COALESCE(a.org_id, 'org-ekotech') = ?`,
    )
    .all(userId, orgId);
}

function ownedChannelRows(db, userId, orgId) {
  return db
    .prepare(
      `SELECT c.id FROM channel_members cm
       JOIN channels c ON c.id = cm.channel_id
       WHERE cm.user_id = ? AND cm.member_role = 'owner' AND c.type != 'dm'
         AND COALESCE(c.org_id, 'org-ekotech') = ?`,
    )
    .all(userId, orgId);
}

function pendingScheduledCount(db, userId, orgId) {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM scheduled_messages s
         JOIN channels c ON c.id = s.channel_id
         WHERE s.sender_id = ? AND s.status = 'pending' AND COALESCE(c.org_id, 'org-ekotech') = ?`,
      )
      .get(userId, orgId)?.c || 0
  );
}

export function summarizeHandover(db, userId, orgId) {
  const counts = {
    tasks: openTaskRows(db, userId, orgId).length,
    approval_steps: pendingStepRows(db, userId, orgId).length,
    channels: ownedChannelRows(db, userId, orgId).length,
    scheduled_messages: pendingScheduledCount(db, userId, orgId),
  };
  for (const spec of OWNED_TABLES) {
    if (!tableExists(db, spec.table) || !hasColumn(db, spec.table, spec.column)) {
      counts[spec.key] = 0;
      continue;
    }
    counts[spec.key] =
      db.prepare(`SELECT COUNT(*) AS c FROM ${spec.table} WHERE ${spec.column} = ? AND ${ORG} = ? ${spec.extra}`).get(userId, orgId)?.c ||
      0;
  }
  counts.total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return counts;
}

export function validateSuccessor(db, { userId, successorId, orgId }) {
  if (!successorId) return { ok: false, status: 400, error: 'Chọn người nhận bàn giao', code: 'SUCCESSOR_REQUIRED' };
  if (successorId === userId) {
    return { ok: false, status: 400, error: 'Người nhận bàn giao phải là người khác', code: 'SUCCESSOR_SELF' };
  }
  const successor = db.prepare('SELECT id, name, active FROM users WHERE id = ?').get(successorId);
  if (!successor || !isCompanyMember(db, successorId, orgId)) {
    return { ok: false, status: 404, error: 'Người nhận bàn giao không thuộc công ty này', code: 'SUCCESSOR_NOT_MEMBER' };
  }
  if (Number(successor.active) !== 1) {
    return { ok: false, status: 400, error: 'Tài khoản người nhận bàn giao đang bị khóa', code: 'SUCCESSOR_LOCKED' };
  }
  const role = db.prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, successorId)?.role_key;
  if (role === 'guest') {
    return { ok: false, status: 400, error: 'Khách không thể nhận bàn giao công việc', code: 'SUCCESSOR_GUEST' };
  }
  return { ok: true, successor };
}

export function performHandover(db, { userId, successorId, orgId, nowIso = new Date().toISOString() }) {
  const result = { tasks: 0, approval_steps: 0, channels: 0, scheduled_messages: 0, delegations: 0 };
  const taskIds = [];
  const approvalIds = new Set();
  const channelIds = [];

  db.exec('BEGIN');
  try {
    {
      const updateTask = db.prepare('UPDATE tasks SET assignee_id = ?, assignee_ids_json = ? WHERE id = ?');
      for (const task of openTaskRows(db, userId, orgId)) {
        const ids = parseJson(task.assignee_ids_json, []).map((id) => (id === userId ? successorId : id));
        const unique = [...new Set(ids)];
        const nextPrimary = task.assignee_id === userId ? successorId : task.assignee_id;
        if (nextPrimary && !unique.includes(nextPrimary)) unique.unshift(nextPrimary);
        updateTask.run(nextPrimary, JSON.stringify(unique), task.id);
        taskIds.push(task.id);
      }
      result.tasks = taskIds.length;
    }

    const updateStep = db.prepare('UPDATE approval_steps SET approver_id = ? WHERE id = ?');
    for (const step of pendingStepRows(db, userId, orgId)) {
      updateStep.run(successorId, step.id);
      approvalIds.add(step.approval_id);
      result.approval_steps += 1;
    }

    const upsertOwner = db.prepare(
      `INSERT INTO channel_members (channel_id, user_id, member_role, muted, pinned_chat, joined_at)
       VALUES (?, ?, 'owner', 0, 0, ?)
       ON CONFLICT(channel_id, user_id) DO UPDATE SET member_role = 'owner'`,
    );
    const demote = db.prepare("UPDATE channel_members SET member_role = 'member' WHERE channel_id = ? AND user_id = ?");
    for (const ch of ownedChannelRows(db, userId, orgId)) {
      upsertOwner.run(ch.id, successorId, nowIso);
      demote.run(ch.id, userId);
      channelIds.push(ch.id);
    }
    result.channels = channelIds.length;

    for (const spec of OWNED_TABLES) {
      if (!tableExists(db, spec.table) || !hasColumn(db, spec.table, spec.column)) {
        result[spec.key] = 0;
        continue;
      }
      result[spec.key] = db
        .prepare(`UPDATE ${spec.table} SET ${spec.column} = ? WHERE ${spec.column} = ? AND ${ORG} = ? ${spec.extra}`)
        .run(successorId, userId, orgId).changes;
    }

    result.scheduled_messages = db
      .prepare(
        `UPDATE scheduled_messages SET status = 'rejected', error_reason = ?
         WHERE sender_id = ? AND status = 'pending'
           AND channel_id IN (SELECT id FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ?)`,
      )
      .run('Người hẹn giờ đã bàn giao công việc', userId, orgId).changes;

    if (tableExists(db, 'approval_delegations')) {
      result.delegations = db
        .prepare(
          `UPDATE approval_delegations SET active = 0
           WHERE active = 1 AND ${ORG} = ? AND (delegator_id = ? OR delegate_to_id = ?)`,
        )
        .run(orgId, userId, userId).changes;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  result.total = Object.values(result).reduce((sum, n) => sum + n, 0);
  return { counts: result, taskIds, approvalIds: [...approvalIds], channelIds };
}
