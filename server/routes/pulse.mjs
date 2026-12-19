import express from 'express';
import { canViewBase } from '../utils/baseAccess.mjs';
import { v4 as uuid } from 'uuid';
import {
  canViewApproval,
  parseJson,
  serializeBaseRecord,
  serializeBaseTable,
  serializeDoc,
  serializeTask,
  toVnDateParts,
  withTransaction,
} from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { FREE_STORAGE_QUOTA_BYTES } from '../utils/planConfig.mjs';
import { filterVisibleTasks } from '../utils/taskAccess.mjs';
import { evaluateBaseRecordConditions, isDateReminderDue } from '../utils/baseAutomationEngine.mjs';
import { autoLinkEntities, docBroadcastMeta, resolveEntityForUser } from './knowledgePro.mjs';

export function createPulseRouter({ db, broadcast, createNotification }) {
  const router = express.Router();

  router.get('/command-center', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const nowIso = new Date().toISOString();
    const { workDate: todayVnIso } = toVnDateParts(nowIso);
    const cutoff24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const weekAgoIso = new Date(Date.now() - 7 * 86400 * 1000).toISOString();

    const usersMap = new Map(
      db
        .prepare("SELECT id, name, avatar_initials, avatar_color FROM users WHERE COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?)")
        .all(orgId, orgId)
        .map((u) => [u.id, u]),
    );

    const overdueTasks = filterVisibleTasks(
      db,
      req.user,
      db
        .prepare(
          `SELECT *
           FROM tasks
           WHERE COALESCE(org_id, 'org-ekotech') = ? AND status != 'done' AND due_date IS NOT NULL AND due_date != '' AND due_date < ?
           ORDER BY due_date ASC
           LIMIT 200`,
        )
        .all(orgId, todayVnIso),
      orgId,
    )
      .slice(0, 8)
      .map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        assignee_id: t.assignee_id,
        due_date: t.due_date,
        assignee_name: usersMap.get(t.assignee_id)?.name || 'Chưa phân công',
      }));

    const pendingApprovals = db
      .prepare(
        `SELECT *
         FROM approvals
         WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = 'pending'
         ORDER BY created_at ASC`,
      )
      .all(orgId)
      .filter((ap) => canViewApproval(req.user, ap))
      .slice(0, 12)
      .map(({ id, title, type, amount_vnd, requester_id, current_step, total_steps, created_at }) => ({
        id, title, type, amount_vnd, requester_id, current_step, total_steps, created_at,
      }))
      .map((ap) => {
        const ageHours = Math.max(0, Math.round((Date.now() - new Date(ap.created_at).getTime()) / 3600000));
        const curStep = db
          .prepare("SELECT step_name, approver_id, approver_role FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending' LIMIT 1")
          .get(ap.id, ap.current_step || 1);
        return {
          ...ap,
          age_hours: ageHours,
          is_stalled: ap.created_at < cutoff24h,
          requester_name: usersMap.get(ap.requester_id)?.name || 'Nhân sự',
          current_step_name: curStep?.step_name || 'Chờ phê duyệt',
          waiting_for: curStep?.approver_id
            ? usersMap.get(curStep.approver_id)?.name || 'Người duyệt'
            : curStep?.approver_role === 'admin'
            ? 'Ban giám đốc'
            : 'Quản lý',
        };
      });

    // Scan EkoBase date reminders due today or overdue
    const dueBaseReminders = [];
    const reminderRules = db
      .prepare(
        `SELECT ba.*, bt.name as table_name, bt.fields_json
         FROM base_automations ba
         JOIN base_tables bt ON bt.id = ba.table_id
         WHERE COALESCE(bt.org_id, 'org-ekotech') = ? AND ba.enabled = 1`,
      )
      .all(orgId);
    for (const rule of reminderRules) {
      const trig = parseJson(rule.trigger_json, {});
      if (trig.event !== 'date_reminder') continue;
      const ruleTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(rule.table_id);
      if (!ruleTable || !canViewBase(db, ruleTable, req.user)) continue;
      const fields = parseJson(rule.fields_json, []);
      const recs = db
        .prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL LIMIT 40')
        .all(rule.table_id)
        .map(serializeBaseRecord);
      for (const r of recs) {
        if (!isDateReminderDue(trig, r, todayVnIso)) continue;
        if (!evaluateBaseRecordConditions(trig, r)) continue;
        const firstVal = String(Object.values(r.values || {}).find((v) => v !== '' && v !== null) || r.id);
        dueBaseReminders.push({
          rule_id: rule.id,
          rule_name: rule.name,
          table_id: rule.table_id,
          table_name: rule.table_name,
          record_id: r.id,
          summary: firstVal,
          due_date: r.values?.[trig.date_field_id] || todayVnIso,
        });
        if (dueBaseReminders.length >= 8) break;
      }
      if (dueBaseReminders.length >= 8) break;
    }

    const openTasks = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND status != 'done'").get(orgId)?.c || 0;
    const doneThisWeek =
      db.prepare("SELECT COUNT(*) as c FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = 'done' AND created_at >= ?").get(orgId, weekAgoIso)?.c || 0;
    const totalPendingApprovals =
      db.prepare("SELECT COUNT(*) as c FROM approvals WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = 'pending'").get(orgId)?.c || 0;
    const activeWorkflows =
      db.prepare("SELECT COUNT(*) as c FROM approval_workflows WHERE COALESCE(org_id, 'org-ekotech') = ? AND active = 1").get(orgId)?.c || 0;
    const totalLinks = db.prepare('SELECT COUNT(*) as c FROM entity_links WHERE org_id = ?').get(orgId)?.c || 0;

    const orgRow = db.prepare('SELECT storage_quota_bytes FROM organizations WHERE id = ?').get(orgId);
    const storageUsed =
      db
        .prepare("SELECT COALESCE(SUM(size_bytes), 0) as s FROM cloud_files WHERE COALESCE(org_id, 'org-ekotech') = ? AND trashed = 0")
        .get(orgId)?.s || 0;

    // Health score 0..100 based on overdue tasks & stalled approvals
    const rawHealth = 100 - overdueTasks.length * 8 - pendingApprovals.filter((a) => a.is_stalled).length * 10 - dueBaseReminders.length * 4;
    const healthScore = Math.max(35, Math.min(100, rawHealth));

    // Knowledge Graph snapshot
    const rawLinks = db.prepare('SELECT * FROM entity_links WHERE org_id = ? ORDER BY created_at DESC LIMIT 60').all(orgId);
    const nodeMap = new Map();
    const edges = [];
    for (const l of rawLinks) {
      const sKey = `${l.source_type}:${l.source_id}`;
      const tKey = `${l.target_type}:${l.target_id}`;
      const sInfo = nodeMap.get(sKey) || resolveEntityForUser(db, l.source_type, l.source_id, req.user);
      const tInfo = nodeMap.get(tKey) || resolveEntityForUser(db, l.target_type, l.target_id, req.user);
      if (!sInfo || !tInfo) continue;
      if (!nodeMap.has(sKey)) nodeMap.set(sKey, { key: sKey, type: l.source_type, id: l.source_id, ...sInfo });
      if (!nodeMap.has(tKey)) nodeMap.set(tKey, { key: tKey, type: l.target_type, id: l.target_id, ...tInfo });
      edges.push({ id: l.id, source: sKey, target: tKey, label: l.label || '' });
      if (nodeMap.size >= 18) break;
    }

    res.json({
      date_vn: todayVnIso,
      bottlenecks: {
        overdue_tasks: overdueTasks,
        stalled_approvals: pendingApprovals,
        due_base_reminders: dueBaseReminders,
      },
      metrics: {
        open_tasks: openTasks,
        done_this_week: doneThisWeek,
        pending_approvals: totalPendingApprovals,
        active_workflows: activeWorkflows,
        total_entity_links: totalLinks,
        storage_used_bytes: storageUsed,
        storage_quota_bytes: Number(orgRow?.storage_quota_bytes || FREE_STORAGE_QUOTA_BYTES),
        health_score: healthScore,
      },
      graph: {
        nodes: [...nodeMap.values()],
        edges,
      },
    });
  });

  // Hero Action: Launch 5-in-1 Interconnected Project Bundle
  router.post('/launch-project-bundle', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    const memberIds = Array.isArray(req.body?.member_ids) ? req.body.member_ids.filter(Boolean) : [];
    if (!name) return res.status(400).json({ error: 'Vui lòng nhập tên dự án hoặc sáng kiến' });

    const now = new Date().toISOString();
    const suffix = uuid().slice(0, 6);
    const slug =
      name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28) || `du-an-${suffix}`;

    const chId = `ch-prj-${suffix}`;
    const projId = `proj-${suffix}`;
    const tableId = `base-${suffix}`;
    const recId = `rec-${suffix}`;
    const autoId = `bauto-${suffix}`;
    const docId = `doc-${suffix}`;
    const taskId = `tsk-${suffix}`;
    const dueIso = new Date(Date.now() + 7 * 3600 * 1000 + 3 * 86400 * 1000).toISOString().slice(0, 10);

    const baseFields = [
      { id: 'f_milestone', name: 'Hạng mục', type: 'text', width: 220 },
      { id: 'f_status', name: 'Trạng thái', type: 'single_select', width: 150, options: ['Đang triển khai', 'Chờ duyệt', 'Hoàn thành'] },
      { id: 'f_due', name: 'Hạn chót', type: 'date', width: 140 },
    ];

    const created = withTransaction(db, () => {
      // 1. Channel + members
      db.prepare(
        'INSERT INTO channels (id, org_id, name, slug, type, folder, visibility, description, icon, unread_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      ).run(chId, orgId, name.slice(0, 48), `${slug}-${suffix}`, 'channel', 'projects', 'public', description || `Kênh điều phối ${name}`, 'hash', 0, now);

      const validOrgUsers = new Set(
        db
          .prepare(
            `SELECT u.id FROM users u
             WHERE u.active = 1 AND (
               COALESCE(u.active_org_id, 'org-ekotech') = ?
               OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id)
             )`,
          )
          .all(orgId, orgId)
          .map((u) => u.id),
      );
      const safeMemberIds = memberIds.filter((uid) => validOrgUsers.has(uid));
      const membersSet = new Set([req.user.id, ...safeMemberIds]);
      const insMem = db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, member_role, muted, pinned_chat, joined_at) VALUES (?,?,?,?,?,?)');
      for (const uid of membersSet) {
        insMem.run(chId, uid, uid === req.user.id ? 'owner' : 'member', 0, 0, now);
      }

      // 2. Task Project
      const code = slug.replace(/-/g, '').toUpperCase().slice(0, 4) || 'PRJ';
      db.prepare(
        'INSERT INTO task_projects (id, org_id, name, code, color, owner_id, description, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(projId, orgId, name, code, '#0052FF', req.user.id, description || `Dự án ${name}`, now);

      // 3. EkoBase Tracker + Milestone + Auto Deadline Reminder
      db.prepare(
        'INSERT INTO base_tables (id, org_id, name, icon, description, fields_json, owner_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(tableId, orgId, `Theo dõi · ${name}`, 'table', `Bảng tiến độ tự động nhắc hạn cho ${name}`, JSON.stringify(baseFields), req.user.id, now);

      db.prepare(
        'INSERT INTO base_records (id, table_id, values_json, position, created_by, updated_at, created_at) VALUES (?,?,?,?,?,?,?)',
      ).run(recId, tableId, JSON.stringify({ f_milestone: `Khởi động & Chốt phạm vi: ${name}`, f_status: 'Đang triển khai', f_due: dueIso }), 0, req.user.id, now, now);

      db.prepare(
        'INSERT INTO base_automations (id, table_id, name, enabled, trigger_json, action_json, created_at) VALUES (?,?,?,?,?,?,?)',
      ).run(
        autoId,
        tableId,
        `Nhắc hạn dự án ${name} trước 1 ngày`,
        1,
        JSON.stringify({ event: 'date_reminder', date_field_id: 'f_due', offset_days: 1, include_overdue: true }),
        JSON.stringify({
          type: 'remind_notify',
          actions: [
            { type: 'remind_notify', template: `Sắp đến hạn mốc "{{Hạng mục}}" (${name})` },
            { type: 'chat_message', channel_id: chId, template: `Nhắc hạn tiến độ: {{Hạng mục}} ({{Hạn chót}})` },
          ],
        }),
        now,
      );

      // 4. Wiki Kickoff Doc
      db.prepare(
        'INSERT INTO docs (id, org_id, title, emoji, category, doc_type, location_space, folder, blocks_json, author_id, visibility, doc_status, updated_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        docId,
        orgId,
        `Kế hoạch & SOP — ${name}`,
        '🚀',
        'Dự án',
        'wiki',
        'wiki',
        'Dự án',
        JSON.stringify([
          { id: `b1-${suffix}`, type: 'h1', text: `Khởi động Dự án: ${name}` },
          { id: `b2-${suffix}`, type: 'p', text: description || 'Tài liệu trung tâm kết nối đồng bộ giữa EkoChat, EkoTask và EkoBase.' },
        ]),
        req.user.id,
        'org',
        'published',
        now,
        now,
      );

      // 5. Kickoff Task
      db.prepare(
        'INSERT INTO tasks (id, org_id, title, description, status, priority, assignee_id, due_date, tags_json, subtasks_json, cloud_files_json, project_id, source_channel_id, estimate_hours, actual_minutes, position, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        taskId,
        orgId,
        `[Khởi động] Phân rã đầu việc cho "${name}"`,
        description || `Tạo tự động trong gói dự án liên kết ${name}`,
        'todo',
        'high',
        req.user.id,
        dueIso,
        JSON.stringify([code, '5-in-1']),
        '[]',
        '[]',
        projId,
        chId,
        2,
        0,
        0,
        now,
      );

      // 6. Bidirectional Knowledge Graph links
      const link1 = autoLinkEntities(db, {
        orgId,
        sourceType: 'doc',
        sourceId: docId,
        targetType: 'task',
        targetId: taskId,
        label: 'Tài liệu khởi động & Task đầu tiên',
        actorId: req.user.id,
      });
      const link2 = autoLinkEntities(db, {
        orgId,
        sourceType: 'doc',
        sourceId: docId,
        targetType: 'base_record',
        targetId: recId,
        label: 'Theo dõi tiến độ trên EkoBase',
        actorId: req.user.id,
      });
      const link3 = autoLinkEntities(db, {
        orgId,
        sourceType: 'base_record',
        sourceId: recId,
        targetType: 'task',
        targetId: taskId,
        label: 'Mốc tiến độ liên kết việc',
        actorId: req.user.id,
      });

      // Post welcome message into project channel
      db.prepare(
        'INSERT INTO messages (id,channel_id,sender_id,content,msg_type,created_at) VALUES (?,?,?,?,?,?)',
      ).run(
        `msg-${suffix}`,
        chId,
        req.user.id,
        `🚀 Đã khởi tạo không gian dự án 5-trong-1 "${name}": Kênh thảo luận, Tài liệu SOP, Bảng EkoBase (đã bật nhắc hạn trước 1 ngày) và Công việc khởi động đều đã liên kết sẵn.`,
        'user',
        now,
      );

      return {
        channel: db.prepare('SELECT * FROM channels WHERE id = ?').get(chId),
        project: db.prepare('SELECT * FROM task_projects WHERE id = ?').get(projId),
        base_table: serializeBaseTable(db.prepare('SELECT * FROM base_tables WHERE id = ?').get(tableId)),
        base_record: serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(recId)),
        doc: serializeDoc(db.prepare('SELECT * FROM docs WHERE id = ?').get(docId)),
        task: serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)),
        links_created: [link1, link2, link3].filter(Boolean).length,
      };
    });

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'pulse.launch_bundle',
      target_type: 'task_project',
      target_id: projId,
      detail: { name, links_created: created.links_created },
    });

    broadcast('channel:created', created.channel, null, { orgId });
    broadcast('task:created', created.task, null, { orgId });
    const rawDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(created.doc?.id);
    broadcast('doc:created', docBroadcastMeta(created.doc), null, { orgId, docRow: rawDoc || created.doc });
    broadcast('base:updated', { tableId }, null, { orgId });

    res.status(201).json(created);
  });

  // Hero Action: One-Click Nudge Bottlenecks (12h anti-spam deduplicated)
  router.post('/nudge-bottlenecks', requireNonGuest, (req, res) => {
    const canNudge =
      hasPermission(db, req.user, '*') ||
      hasPermission(db, req.user, 'approval:decide') ||
      req.user.role_key === 'admin' ||
      req.user.role_key === 'manager';
    if (!canNudge) {
      return res.status(403).json({ error: 'Chỉ Quản lý hoặc Quản trị viên mới được nhắc tiến độ toàn tổ chức' });
    }
    const orgId = getUserOrgId(req);
    const { workDate: todayVnIso } = toVnDateParts(new Date().toISOString());
    const recent12h = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
    const recentNudges = new Set(
      db
        .prepare("SELECT target_id FROM audit_logs WHERE org_id = ? AND action = 'pulse.nudge' AND created_at >= ?")
        .all(orgId, recent12h)
        .map((r) => r.target_id),
    );

    const targets = [];

    const overdueTasks = filterVisibleTasks(
      db,
      req.user,
      db
        .prepare(
          "SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND status != 'done' AND due_date IS NOT NULL AND due_date != '' AND due_date < ? LIMIT 10",
        )
        .all(orgId, todayVnIso),
    );

    for (const t of overdueTasks) {
      if (!t.assignee_id || recentNudges.has(t.id)) continue;
      createNotification(db, broadcast, {
        user_id: t.assignee_id,
        org_id: orgId,
        type: 'task',
        title: `Nhắc tiến độ quá hạn: ${t.title}`,
        body: `${req.user.name} nhắc bạn cập nhật công việc đã quá hạn (${t.due_date}).`,
        target_tab: 'tasks',
        target_id: t.id,
      });
      writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'pulse.nudge', target_type: 'task', target_id: t.id, detail: { title: t.title } });
      targets.push({ type: 'task', id: t.id, user_id: t.assignee_id });
    }

    const validOrgUserIds = new Set(
      db
        .prepare(
          `SELECT u.id FROM users u
           WHERE u.active = 1 AND (
             COALESCE(u.active_org_id, 'org-ekotech') = ?
             OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id)
           )`,
        )
        .all(orgId, orgId)
        .map((u) => u.id),
    );

    const pendingApprovals = db
      .prepare(
        "SELECT * FROM approvals WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = 'pending' LIMIT 10",
      )
      .all(orgId)
      .filter((ap) => canViewApproval(req.user, ap));
    for (const ap of pendingApprovals) {
      if (recentNudges.has(ap.id)) continue;
      const st = db
        .prepare("SELECT approver_id, approver_role FROM approval_steps WHERE approval_id = ? AND step_order = ? AND status = 'pending' LIMIT 1")
        .get(ap.id, ap.current_step || 1);
      const notifyIds = st?.approver_id
        ? (validOrgUserIds.has(st.approver_id) ? [st.approver_id] : [])
        : db
            .prepare(
              `SELECT u.id FROM users u
               WHERE u.role_key = ? AND u.active = 1 AND (
                 COALESCE(u.active_org_id, 'org-ekotech') = ?
                 OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id)
               )`,
            )
            .all(st?.approver_role || 'admin', orgId, orgId)
            .map((u) => u.id);
      for (const uid of notifyIds) {
        createNotification(db, broadcast, {
          user_id: uid,
          org_id: orgId,
          type: 'approval',
          title: `Nhắc duyệt phiếu đang chờ: ${ap.title}`,
          body: `${req.user.name} gửi nhắc xử lý phiếu đề xuất đang chờ duyệt.`,
          target_tab: 'approvals',
          target_id: ap.id,
        });
      }
      writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'pulse.nudge', target_type: 'approval', target_id: ap.id, detail: { title: ap.title } });
      targets.push({ type: 'approval', id: ap.id, notify_count: notifyIds.length });
    }

    res.json({ ok: true, nudged_count: targets.length, targets });
  });

  return router;
}
