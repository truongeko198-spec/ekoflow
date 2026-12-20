import express from 'express';
import { parseJson, serializeMessage } from '../db.mjs';
import { getUserOrgId, requirePermission, writeAudit } from '../auth.mjs';
import { csvRow, sendCsv } from '../utils/csvExport.mjs';

const MAX_EXPORT_MESSAGES = 50000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function exportableChannel(db, channelId, orgId) {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
  if (!ch || (ch.org_id || 'org-ekotech') !== orgId || ch.type === 'dm') return null;
  return ch;
}

function dayBounds(from, to) {
  const start = ISO_DAY.test(String(from || '')) ? `${from}T00:00:00.000Z` : null;
  const end = ISO_DAY.test(String(to || '')) ? `${to}T23:59:59.999Z` : null;
  return { start, end };
}

export function createAdminExportRouter({ db }) {
  const router = express.Router();
  const adminOnly = requirePermission(db, '*');

  router.get('/admin/export/members.csv', adminOnly, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare(
        `SELECT u.name, u.email, u.role AS title, u.department, om.role_key, u.active, om.joined_at
         FROM organization_members om JOIN users u ON u.id = om.user_id
         WHERE om.org_id = ? AND u.id != 'u-ekobot'
         ORDER BY u.name COLLATE NOCASE`,
      )
      .all(orgId);
    const lines = [csvRow(['Họ tên', 'Email', 'Chức danh', 'Phòng ban', 'Vai trò', 'Trạng thái', 'Ngày tham gia'])];
    for (const r of rows) {
      lines.push(csvRow([r.name, r.email, r.title, r.department, r.role_key, Number(r.active) === 1 ? 'Hoạt động' : 'Đã khóa', r.joined_at]));
    }
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.export_members', target_type: 'org', target_id: orgId, detail: { rows: rows.length } });
    sendCsv(res, 'ekoflow-nhan-su.csv', lines);
  });

  router.get('/admin/export/channels', adminOnly, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.type, c.visibility,
                (SELECT COUNT(*) FROM channel_members cm WHERE cm.channel_id = c.id) AS member_count,
                (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id) AS message_count
         FROM channels c
         WHERE COALESCE(c.org_id, 'org-ekotech') = ? AND c.type != 'dm'
         ORDER BY c.name COLLATE NOCASE`,
      )
      .all(orgId);
    res.json(rows);
  });

  router.get('/admin/export/channels/:id/messages.csv', adminOnly, (req, res) => {
    const orgId = getUserOrgId(req);
    const ch = exportableChannel(db, req.params.id, orgId);
    if (!ch) return res.status(404).json({ error: 'Không tìm thấy nhóm chat để xuất' });
    const { start, end } = dayBounds(req.query.from, req.query.to);
    if (start && end && start > end) return res.status(400).json({ error: 'Ngày bắt đầu phải trước ngày kết thúc' });

    const where = ['m.channel_id = ?'];
    const params = [ch.id];
    if (start) {
      where.push('m.created_at >= ?');
      params.push(start);
    }
    if (end) {
      where.push('m.created_at <= ?');
      params.push(end);
    }
    const total = db.prepare(`SELECT COUNT(*) AS c FROM messages m WHERE ${where.join(' AND ')}`).get(...params)?.c || 0;
    if (total > MAX_EXPORT_MESSAGES) {
      return res.status(413).json({
        error: `Khoảng thời gian có ${total} tin nhắn, vượt giới hạn ${MAX_EXPORT_MESSAGES}. Hãy chọn khoảng ngắn hơn.`,
        code: 'EXPORT_TOO_LARGE',
        total,
        max: MAX_EXPORT_MESSAGES,
      });
    }

    const names = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    const lines = [csvRow(['Thời gian (UTC)', 'Người gửi', 'Nội dung', 'Tệp đính kèm', 'Trả lời tin', 'Trạng thái'])];
    const rows = db
      .prepare(`SELECT m.* FROM messages m WHERE ${where.join(' AND ')} ORDER BY m.created_at ASC, m.rowid ASC`)
      .iterate(...params);
    for (const raw of rows) {
      const m = serializeMessage({ ...raw, org_id: ch.org_id || orgId });
      const files = parseJson(raw.attachments_json, [])
        .map((f) => f?.name || f?.original_name || '')
        .filter(Boolean)
        .join('; ');
      const state = m.recalled ? 'Đã thu hồi' : m.edited_at ? 'Đã sửa' : '';
      lines.push(csvRow([m.created_at, names.get(m.sender_id) || m.sender_id, m.recalled ? '' : m.content, files, m.thread_root_id || m.reply_to_id || '', state]));
    }
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'admin.export_messages',
      target_type: 'channel',
      target_id: ch.id,
      detail: { rows: total, from: start, to: end },
    });
    sendCsv(res, `ekoflow-chat-${ch.id}.csv`, lines);
  });

  return router;
}
