import crypto from 'node:crypto';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { enrichMessageForUser, parseJson, serializeBaseRecord, serializeBaseTable, serializeTask } from '../db.mjs';
import { getUserOrgId, requireAuth, requireNonGuest } from '../auth.mjs';
import { getClientIp } from '../utils/clientIp.mjs';
import { hydrateComputedRecords } from '../utils/baseCompute.mjs';
import {
  applyBaseRecordQuery,
  baseQueryIsPlain,
  baseQueryNeedsHydration,
  parseBaseRecordQuery,
} from '../utils/baseRecordQuery.mjs';
import { baseAccessLevel, canEditBase, canViewBase, BASE_EDIT_ERROR } from '../utils/baseAccess.mjs';
import {
  evaluateBaseRecordConditions,
  executeBaseRuleActions,
  nextBaseAutoNumber,
  recordBaseHistory,
  runBaseAutomationsForTable,
} from '../utils/baseAutomationEngine.mjs';

const SYSTEM_READONLY_TYPES = new Set([
  'lookup',
  'rollup',
  'formula',
  'auto_number',
  'created_by',
  'updated_by',
  'created_at',
  'updated_at',
]);

export function createBaseProRouter({ db, broadcast, createNotification = null }) {
  const router = express.Router();
  const publicFormHits = new Map();

  function checkPublicFormRateLimit(req, token) {
    const maxHits = Math.max(1, Number(process.env.EKOFLOW_PUBLIC_FORM_RATE_LIMIT || 10));
    const windowMs = 60_000;
    const ip = getClientIp(req);
    const key = `${ip}:${token}`;
    const nowMs = Date.now();
    const hits = (publicFormHits.get(key) || []).filter((ts) => nowMs - ts < windowMs);
    if (hits.length >= maxHits) {
      publicFormHits.set(key, hits);
      return false;
    }
    hits.push(nowMs);
    publicFormHits.set(key, hits);
    return true;
  }

  // need: 'view' (read) or 'edit' (change rows, forms, automations).
  function loadTable(req, res, need = 'view') {
    const row = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
    const level = baseAccessLevel(db, row, req.user);
    if (!row || !level) {
      res.status(404).json({ error: 'Không tìm thấy bảng dữ liệu' });
      return null;
    }
    if (need === 'edit' && level !== 'edit' && level !== 'owner') {
      res.status(403).json({ error: BASE_EDIT_ERROR });
      return null;
    }
    return {
      ...serializeBaseTable(row),
      org_id: row.org_id || 'org-ekotech',
      my_access: level,
      visibility: row.visibility || 'org',
      org_access: row.org_access || 'edit',
    };
  }

  // Lookup/rollup fields read rows of another table. Only follow links to tables in the
  // same company that the viewer may open, so a field can't pull in hidden data.
  function linkedRecordsReader(table, user) {
    const orgId = table.org_id || 'org-ekotech';
    return (targetTableId) => {
      const target = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(String(targetTableId || ''));
      if (!target || (target.org_id || 'org-ekotech') !== orgId) return [];
      if (user && !canViewBase(db, target, user)) return [];
      return db
        .prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL')
        .all(target.id)
        .map(serializeBaseRecord);
    };
  }

  function loadHydratedRecords(table, includeTrashed = false, user = null) {
    const sql = includeTrashed
      ? 'SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC'
      : 'SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC';
    const raw = db.prepare(sql).all(table.id).map(serializeBaseRecord);
    return hydrateComputedRecords(table, raw, linkedRecordsReader(table, user));
  }

  function queryRecordsPage(table, query, user) {
    const opts = parseBaseRecordQuery(query, table.fields);
    if (opts.error) return { error: opts.error };
    const reader = linkedRecordsReader(table, user);
    if (baseQueryIsPlain(opts)) {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM base_records WHERE table_id = ? AND deleted_at IS NULL').get(table.id);
      const rows = db
        .prepare(
          'SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC, id ASC LIMIT ? OFFSET ?',
        )
        .all(table.id, opts.limit, opts.offset)
        .map(serializeBaseRecord);
      return { records: hydrateComputedRecords(table, rows, reader), total: Number(n), opts };
    }
    const raw = db
      .prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC, id ASC')
      .all(table.id)
      .map(serializeBaseRecord);
    const hydrateFirst = baseQueryNeedsHydration(opts, table.fields);
    const matched = applyBaseRecordQuery(hydrateFirst ? hydrateComputedRecords(table, raw, reader) : raw, opts);
    const page = matched.slice(opts.offset, opts.offset + opts.limit);
    return { records: hydrateFirst ? page : hydrateComputedRecords(table, page, reader), total: matched.length, opts };
  }

  // Without `limit` the whole table is returned, as older clients expect.
  router.get('/base/tables/:id/records', requireAuth, (req, res) => {
    const table = loadTable(req, res);
    if (!table) return;
    if (req.query.limit === undefined) {
      res.json({ table, records: loadHydratedRecords(table, false, req.user) });
      return;
    }
    const result = queryRecordsPage(table, req.query, req.user);
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }
    const { records, total, opts } = result;
    res.json({
      table,
      records,
      total,
      offset: opts.offset,
      limit: opts.limit,
      has_more: opts.offset + records.length < total,
    });
  });

  // Record Change History
  router.get('/base/records/:id/history', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rec = db.prepare('SELECT id, table_id FROM base_records WHERE id = ?').get(req.params.id);
    if (!rec) return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
    const tbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(rec.table_id);
    if (!tbl || (tbl.org_id || 'org-ekotech') !== orgId || !canViewBase(db, tbl, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
    }
    const usersMap = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    const rows = db
      .prepare('SELECT * FROM base_record_history WHERE record_id = ? ORDER BY created_at DESC LIMIT 80')
      .all(req.params.id)
      .map((r) => ({
        ...r,
        actor_name: r.actor_id === 'public_form' ? 'Biểu mẫu công khai' : usersMap.get(r.actor_id) || r.actor_id || 'Hệ thống',
        before: parseJson(r.before_json, {}),
        after: parseJson(r.after_json, {}),
      }));
    res.json({ history: rows });
  });

  // Soft-Deleted Records Trash
  router.get('/base/tables/:id/trash', requireAuth, (req, res) => {
    const table = loadTable(req, res);
    if (!table) return;
    res.json({ table, records: loadHydratedRecords(table, true, req.user) });
  });

  router.post('/base/records/:id/restore', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const rec = db.prepare('SELECT * FROM base_records WHERE id = ?').get(req.params.id);
    if (!rec) return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
    const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(rec.table_id);
    if (!table || (table.org_id || 'org-ekotech') !== orgId || !canViewBase(db, table, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
    }
    if (!canEditBase(db, table, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    const now = new Date().toISOString();
    db.prepare('UPDATE base_records SET deleted_at = NULL, deleted_by = NULL, updated_by = ?, updated_at = ? WHERE id = ?').run(
      req.user.id,
      now,
      rec.id,
    );
    recordBaseHistory(db, {
      orgId,
      tableId: rec.table_id,
      recordId: rec.id,
      actorId: req.user.id,
      action: 'restore',
      beforeValues: {},
      afterValues: parseJson(rec.values_json, {}),
    });
    const restored = serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(rec.id));
    broadcast('base:updated', { tableId: rec.table_id }, null, { orgId });
    res.json({ ok: true, record: restored });
  });

  router.delete('/base/tables/:id/trash', requireNonGuest, (req, res) => {
    const table = loadTable(req, res, 'edit');
    if (!table) return;
    const trashedIds = db
      .prepare('SELECT id FROM base_records WHERE table_id = ? AND deleted_at IS NOT NULL')
      .all(table.id)
      .map((r) => r.id);
    for (const rid of trashedIds) {
      db.prepare('DELETE FROM base_record_history WHERE record_id = ?').run(rid);
      db.prepare('DELETE FROM base_records WHERE id = ?').run(rid);
    }
    broadcast('base:updated', { tableId: table.id }, null, { orgId: getUserOrgId(req) });
    res.json({ ok: true, deleted_count: trashedIds.length });
  });

  // Public Form Management (Authenticated)
  router.get('/base/tables/:id/public-forms', requireAuth, (req, res) => {
    const table = loadTable(req, res, 'edit');
    if (!table) return;
    const rows = db
      .prepare('SELECT * FROM base_public_forms WHERE table_id = ? ORDER BY created_at DESC')
      .all(table.id)
      .map((r) => ({ ...r, enabled: Boolean(r.enabled), field_ids: parseJson(r.field_ids_json, []) }));
    res.json({ forms: rows });
  });

  router.post('/base/tables/:id/public-forms', requireNonGuest, (req, res) => {
    const table = loadTable(req, res, 'edit');
    if (!table) return;
    const orgId = getUserOrgId(req);
    const { title, description = '', view_id = null, field_ids } = req.body || {};
    const defaultFieldIds = (table.fields || [])
      .filter((f) => !SYSTEM_READONLY_TYPES.has(f.type))
      .map((f) => f.id);
    const cleanFieldIds = Array.isArray(field_ids) && field_ids.length > 0 ? field_ids : defaultFieldIds;
    const token = `bfm-${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO base_public_forms (token, org_id, table_id, view_id, title, description, enabled, field_ids_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      token,
      orgId,
      table.id,
      view_id,
      String(title || `Biểu mẫu · ${table.name}`).trim().slice(0, 140),
      String(description || '').trim().slice(0, 500),
      1,
      JSON.stringify(cleanFieldIds),
      req.user.id,
      now,
    );
    const created = db.prepare('SELECT * FROM base_public_forms WHERE token = ?').get(token);
    res.status(201).json({
      ...created,
      enabled: Boolean(created.enabled),
      field_ids: parseJson(created.field_ids_json, []),
    });
  });

  router.patch('/base/public-forms/:token', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM base_public_forms WHERE token = ?').get(req.params.token);
    if (!row || (row.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy biểu mẫu công khai' });
    }
    const formTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(row.table_id);
    if (!formTable || !canViewBase(db, formTable, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy biểu mẫu công khai' });
    }
    if (!canEditBase(db, formTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    const b = req.body || {};
    const nextEnabled = b.enabled !== undefined ? (b.enabled ? 1 : 0) : row.enabled;
    const nextTitle = b.title !== undefined ? String(b.title || '').trim() || row.title : row.title;
    const nextDesc = b.description !== undefined ? String(b.description || '') : row.description;
    const nextFields = Array.isArray(b.field_ids) ? JSON.stringify(b.field_ids) : row.field_ids_json;
    db.prepare('UPDATE base_public_forms SET enabled = ?, title = ?, description = ?, field_ids_json = ? WHERE token = ?')
      .run(nextEnabled, nextTitle, nextDesc, nextFields, row.token);
    const updated = db.prepare('SELECT * FROM base_public_forms WHERE token = ?').get(row.token);
    res.json({ ...updated, enabled: Boolean(updated.enabled), field_ids: parseJson(updated.field_ids_json, []) });
  });

  router.delete('/base/public-forms/:token', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM base_public_forms WHERE token = ?').get(req.params.token);
    if (!row || (row.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy biểu mẫu công khai' });
    }
    const formTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(row.table_id);
    if (!formTable || !canViewBase(db, formTable, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy biểu mẫu công khai' });
    }
    if (!canEditBase(db, formTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    db.prepare('DELETE FROM base_public_forms WHERE token = ?').run(row.token);
    res.json({ ok: true });
  });

  // Unauthenticated Public Form Endpoints (no login required, IP anti-spam + honeypot)
  router.get('/public/base-forms/:token', (req, res) => {
    const form = db.prepare('SELECT * FROM base_public_forms WHERE token = ? AND enabled = 1').get(req.params.token);
    if (!form) return res.status(404).json({ error: 'Biểu mẫu không tồn tại hoặc đã tắt' });
    const rawTbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(form.table_id);
    if (!rawTbl) return res.status(404).json({ error: 'Không tìm thấy bảng dữ liệu' });
    const table = serializeBaseTable(rawTbl);
    const allowedIds = new Set(parseJson(form.field_ids_json, []));
    const publicFields = (table.fields || [])
      .filter((f) => !SYSTEM_READONLY_TYPES.has(f.type) && (allowedIds.size === 0 || allowedIds.has(f.id)))
      .map((f) => ({ id: f.id, name: f.name, type: f.type, options: f.options || [], description: f.description || '' }));
    res.json({
      token: form.token,
      title: form.title || table.name,
      description: form.description || '',
      table_name: table.name,
      fields: publicFields,
    });
  });

  router.post('/public/base-forms/:token/submit', (req, res) => {
    const form = db.prepare('SELECT * FROM base_public_forms WHERE token = ? AND enabled = 1').get(req.params.token);
    if (!form) return res.status(404).json({ error: 'Biểu mẫu không tồn tại hoặc đã ngừng nhận phản hồi' });
    if (String(req.body?._hp || req.body?.website_hp || '').trim() !== '') {
      return res.status(400).json({ error: 'Yêu cầu không hợp lệ' });
    }
    if (!checkPublicFormRateLimit(req, form.token)) {
      return res.status(429).json({ error: 'Bạn gửi quá nhanh, vui lòng thử lại sau ít phút' });
    }
    const rawTbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(form.table_id);
    if (!rawTbl) return res.status(404).json({ error: 'Không tìm thấy bảng dữ liệu' });
    const table = serializeBaseTable(rawTbl);
    const allowedIds = new Set(parseJson(form.field_ids_json, []));
    const editableFields = (table.fields || []).filter(
      (f) => !SYSTEM_READONLY_TYPES.has(f.type) && (allowedIds.size === 0 || allowedIds.has(f.id)),
    );
    const incoming = req.body?.values && typeof req.body.values === 'object' ? req.body.values : {};
    const sanitizedValues = {};
    for (const f of editableFields) {
      if (Object.prototype.hasOwnProperty.call(incoming, f.id)) {
        sanitizedValues[f.id] = incoming[f.id];
      }
    }
    if (Object.keys(sanitizedValues).length === 0) {
      return res.status(400).json({ error: 'Vui lòng điền ít nhất một thông tin trong biểu mẫu' });
    }

    const id = `rec-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const maxPos = db.prepare('SELECT MAX(position) as m FROM base_records WHERE table_id = ?').get(table.id)?.m ?? -1;
    const autoNum = nextBaseAutoNumber(db, table.id);
    const orgId = rawTbl.org_id || form.org_id || 'org-ekotech';

    db.prepare(
      'INSERT INTO base_records (id, table_id, values_json, position, auto_number, created_by, updated_by, updated_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(id, table.id, JSON.stringify(sanitizedValues), maxPos + 1, autoNum, 'public_form', 'public_form', now, now);

    recordBaseHistory(db, {
      orgId,
      tableId: table.id,
      recordId: id,
      actorId: 'public_form',
      action: 'public_form_submit',
      beforeValues: {},
      afterValues: sanitizedValues,
    });

    const record = serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(id));
    broadcast('base:updated', { tableId: table.id }, null, { orgId });
    runBaseAutomationsForTable({
      db,
      broadcast,
      createNotification,
      enrichMessageForUser,
      serializeTask,
      tableRow: rawTbl,
      record,
      eventType: 'record_created',
      actorUser: null,
      prevValues: null,
    });
    res.status(201).json({ ok: true, id: record.id, auto_number: autoNum, record });
  });

  // Analytics summary for Dashboard view (group distribution + numeric sums/averages)
  router.get('/base/tables/:id/analytics', requireAuth, (req, res) => {
    const table = loadTable(req, res);
    if (!table) return;
    const records = loadHydratedRecords(table, false, req.user);
    const groupField =
      table.fields.find((f) => f.id === req.query.group_by) ||
      table.fields.find((f) => ['single_select', 'status', 'person'].includes(f.type)) ||
      table.fields[0];
    const metricField =
      table.fields.find((f) => f.id === req.query.metric) ||
      table.fields.find((f) => ['currency_vnd', 'number', 'percent', 'progress', 'formula', 'rollup'].includes(f.type));

    const buckets = new Map();
    let totalMetric = 0;
    for (const r of records) {
      const key = String((groupField && r.values?.[groupField.id]) || 'Chưa phân loại');
      const val = metricField ? Number(String(r.values?.[metricField.id] ?? 0).replace(/[,\s₫%]/g, '')) || 0 : 1;
      totalMetric += val;
      const cur = buckets.get(key) || { label: key, count: 0, sum: 0 };
      cur.count += 1;
      cur.sum = Math.round((cur.sum + val) * 100) / 100;
      buckets.set(key, cur);
    }

    res.json({
      table_id: table.id,
      total_records: records.length,
      group_field: groupField ? { id: groupField.id, name: groupField.name } : null,
      metric_field: metricField ? { id: metricField.id, name: metricField.name } : null,
      total_metric: Math.round(totalMetric * 100) / 100,
      avg_metric: records.length ? Math.round((totalMetric / records.length) * 100) / 100 : 0,
      series: Array.from(buckets.values()),
    });
  });

  // Automation execution logs
  router.get('/base/tables/:id/automation-logs', requireAuth, (req, res) => {
    const table = loadTable(req, res);
    if (!table) return;
    const rows = db
      .prepare('SELECT * FROM base_automation_logs WHERE table_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(table.id)
      .map((r) => ({ ...r, detail: parseJson(r.detail_json, {}) }));
    res.json(rows);
  });

  // Manually trigger automations on a table or specific record
  router.post('/base/tables/:id/automations/run', requireNonGuest, (req, res) => {
    const table = loadTable(req, res, 'edit');
    if (!table) return;
    const { automation_id = null, record_id = null } = req.body || {};
    const rules = db
      .prepare(`SELECT * FROM base_automations WHERE table_id = ? AND enabled = 1 ${automation_id ? 'AND id = ?' : ''}`)
      .all(...(automation_id ? [table.id, automation_id] : [table.id]));
    const records = loadHydratedRecords(table, false, req.user);
    const candidateRecords = record_id
      ? records.filter((r) => r.id === record_id)
      : records.length > 0
      ? records
      : [{ id: null, values: {} }];
    const rawTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(table.id);
    const logs = [];

    for (const rule of rules) {
      const trigger = parseJson(rule.trigger_json, {});
      let executedForRule = false;
      for (const rec of candidateRecords) {
        if (!evaluateBaseRecordConditions(trigger, rec)) continue;
        const log = executeBaseRuleActions({
          db,
          broadcast,
          createNotification,
          enrichMessageForUser,
          serializeTask,
          tableRow: rawTable,
          record: rec,
          rule,
          actorUser: req.user,
          eventType: trigger.event || 'manual',
        });
        logs.push(log);
        executedForRule = true;
        // Single-run per manual click unless explicitly evaluating date reminders over multiple rows
        if (trigger.event !== 'date_reminder') break;
      }
      if (!executedForRule && records.length === 0) {
        const log = executeBaseRuleActions({
          db,
          broadcast,
          createNotification,
          enrichMessageForUser,
          serializeTask,
          tableRow: rawTable,
          record: { id: null, values: {} },
          rule,
          actorUser: req.user,
          eventType: trigger.event || 'manual',
        });
        logs.push(log);
      }
    }

    res.json({ executed: logs.length, logs });
  });

  return router;
}
