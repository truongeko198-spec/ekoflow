import crypto from 'node:crypto';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { canAccessChannel, parseJson, searchFtsIds } from '../db.mjs';
import { csvRow } from '../utils/csvExport.mjs';
import { pageAuditLogs } from '../utils/auditPaging.mjs';
import { getUserOrgId, hasPermission, requireAuth, requirePermission, writeAudit } from '../auth.mjs';
import { docAccessLevel } from './knowledgePro.mjs';
import { decryptSecret, encryptSecret, secretAad } from '../cryptoVault.mjs';
import { deliverSingleWebhook } from '../utils/webhooks.mjs';
import { checkOutboundUrl } from '../utils/safeOutbound.mjs';
import { runUnifiedGlobalSearch } from '../utils/searchEngine.mjs';

export const WEBHOOK_EVENTS = [
  '*',
  'approval.created',
  'approval.approved',
  'approval.rejected',
  'approval.returned',
  'task.created',
  'task.completed',
  'sprint.completed',
  'member.joined',
];

const ACTION_LABELS = {
  'approval.request': 'đã gửi đề xuất',
  'approval.approved': 'đã duyệt đề xuất',
  'approval.rejected': 'đã từ chối đề xuất',
  'approval.completed': 'đã hoàn tất phê duyệt',
  'approval.step.approved': 'đã duyệt một bước',
  'approval.step.rejected': 'đã từ chối ở một bước',
  'approval.step.returned': 'đã trả lại đề xuất để bổ sung',
  'task.dependency.add': 'đã thêm liên kết phụ thuộc',
  'sprint.complete': 'đã kết thúc Sprint',
  'leave.adjust': 'đã điều chỉnh quỹ phép',
  'shift.assign': 'đã phân ca làm việc',
  'workflow.create': 'đã tạo quy trình phê duyệt',
  'webhook.create': 'đã thêm kết nối tự động',
  'role.create': 'đã tạo vai trò mới',
  'admin.org_update': 'đã cập nhật chính sách công ty',
  'doc.permission': 'đã cập nhật quyền tài liệu',
  'doc.comment': 'đã bình luận tài liệu',
};

const PUBLIC_POLICY_KEYS = ['watermark_enabled', 'dlp_block_guest_download', 'dlp_require_share_password', 'dlp_external_share_disabled'];

function serializeHook(db, row, revealSecret = false) {
  if (!row) return null;
  const { secret, ...rest } = row;
  const plainSecret = decryptSecret(secret, {
    db,
    orgId: row.org_id || 'org-ekotech',
    aad: secretAad('enterprise_webhooks', 'secret', row.id),
  });
  return {
    ...rest,
    enabled: Boolean(row.enabled),
    events: parseJson(row.events_json, ['*']),
    secret_preview: plainSecret ? `${plainSecret.slice(0, 6)}…${plainSecret.slice(-4)}` : '',
    ...(revealSecret ? { secret: plainSecret } : {}),
  };
}

function validUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function createPlatformEnterpriseRouter({ db }) {
  const router = express.Router();
  const admin = requirePermission(db, '*');

  // ---------- Public org policies (for watermark etc.) ----------
  router.get('/org/policies', requireAuth, (req, res) => {
    const org = db.prepare('SELECT id, name, policies_json FROM organizations WHERE id = ?').get(getUserOrgId(req));
    const all = parseJson(org?.policies_json, {});
    const policies = Object.fromEntries(PUBLIC_POLICY_KEYS.map((k) => [k, Boolean(all[k])]));
    res.json({ org_id: org?.id || getUserOrgId(req), org_name: org?.name || '', policies });
  });

  // ---------- Webhooks ----------
  router.get('/admin/webhooks', admin, (req, res) => {
    const rows = db.prepare('SELECT * FROM enterprise_webhooks WHERE org_id = ? ORDER BY created_at DESC').all(getUserOrgId(req));
    res.json({ webhooks: rows.map((r) => serializeHook(db, r)), available_events: WEBHOOK_EVENTS });
  });

  router.post('/admin/webhooks', admin, (req, res) => {
    const { name, url, events = ['*'] } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Vui lòng đặt tên kết nối' });
    if (!validUrl(url)) return res.status(400).json({ error: 'Địa chỉ nhận phải bắt đầu bằng http:// hoặc https://' });
    const urlCheck = checkOutboundUrl(url);
    if (!urlCheck.ok) return res.status(400).json({ error: urlCheck.error });
    const evs = Array.isArray(events) && events.length ? events : ['*'];
    const bad = evs.find((e) => !WEBHOOK_EVENTS.includes(e));
    if (bad) return res.status(400).json({ error: `Sự kiện không hỗ trợ: ${bad}` });
    const id = `whk-${uuid().slice(0, 8)}`;
    const orgId = getUserOrgId(req);
    const rawSecret = `whsec_${crypto.randomBytes(18).toString('hex')}`;
    const storedSecret = encryptSecret(rawSecret, {
      db,
      orgId,
      aad: secretAad('enterprise_webhooks', 'secret', id),
    });
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO enterprise_webhooks (id, org_id, name, url, secret, events_json, enabled, last_status, last_triggered_at, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, String(name).trim(), String(url), storedSecret, JSON.stringify(evs), 1, null, null, req.user.id, now, now);
    writeAudit(db, { actor_id: req.user.id, org_id: getUserOrgId(req), action: 'webhook.create', target_type: 'webhook', target_id: id, detail: { name, url } });
    res.status(201).json(serializeHook(db, db.prepare('SELECT * FROM enterprise_webhooks WHERE id = ?').get(id), true));
  });

  router.patch('/admin/webhooks/:id', admin, (req, res) => {
    const orgId = getUserOrgId(req);
    const hook = db.prepare('SELECT * FROM enterprise_webhooks WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!hook) return res.status(404).json({ error: 'Không tìm thấy kết nối' });
    const { name, url, events, enabled, rotate_secret } = req.body || {};
    if (url !== undefined && !validUrl(url)) return res.status(400).json({ error: 'Địa chỉ nhận không hợp lệ' });
    if (url !== undefined) {
      const urlCheck = checkOutboundUrl(url);
      if (!urlCheck.ok) return res.status(400).json({ error: urlCheck.error });
    }
    if (events !== undefined && (!Array.isArray(events) || events.some((e) => !WEBHOOK_EVENTS.includes(e)))) {
      return res.status(400).json({ error: 'Danh sách sự kiện không hợp lệ' });
    }
    const secret = rotate_secret
      ? encryptSecret(`whsec_${crypto.randomBytes(18).toString('hex')}`, {
          db,
          orgId,
          aad: secretAad('enterprise_webhooks', 'secret', hook.id),
        })
      : hook.secret;
    db.prepare('UPDATE enterprise_webhooks SET name = ?, url = ?, events_json = ?, enabled = ?, secret = ?, updated_at = ? WHERE id = ?').run(
      name ? String(name).trim() : hook.name,
      url ?? hook.url,
      events ? JSON.stringify(events) : hook.events_json,
      enabled === undefined ? hook.enabled : enabled ? 1 : 0,
      secret,
      new Date().toISOString(),
      hook.id,
    );
    res.json(serializeHook(db, db.prepare('SELECT * FROM enterprise_webhooks WHERE id = ?').get(hook.id), Boolean(rotate_secret)));
  });

  router.delete('/admin/webhooks/:id', admin, (req, res) => {
    const info = db.prepare('DELETE FROM enterprise_webhooks WHERE id = ? AND org_id = ?').run(req.params.id, getUserOrgId(req));
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy kết nối' });
    db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  router.post('/admin/webhooks/:id/test', admin, async (req, res) => {
    const hook = db.prepare('SELECT * FROM enterprise_webhooks WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!hook) return res.status(404).json({ error: 'Không tìm thấy kết nối' });
    const delivery = await deliverSingleWebhook(db, hook, 'webhook.test', { message: 'Kiểm tra kết nối từ EkoFlow', by: req.user.name });
    res.json(delivery);
  });

  router.get('/admin/webhooks/:id/deliveries', admin, (req, res) => {
    const hook = db.prepare('SELECT id FROM enterprise_webhooks WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!hook) return res.status(404).json({ error: 'Không tìm thấy kết nối' });
    const rows = db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY delivered_at DESC LIMIT 50').all(hook.id);
    res.json(rows.map((r) => ({ ...r, success: Boolean(r.success) })));
  });

  // ---------- Custom roles ----------
  router.post('/admin/roles', admin, (req, res) => {
    const { role_key, label, permissions = [], clone_from = null } = req.body || {};
    const key = String(role_key || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{2,31}$/.test(key)) return res.status(400).json({ error: 'Mã vai trò chỉ gồm chữ thường, số, gạch nối (3–32 ký tự)' });
    if (!String(label || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập tên vai trò' });
    if (db.prepare('SELECT role_key FROM role_permissions WHERE role_key = ?').get(key)) return res.status(409).json({ error: 'Mã vai trò đã tồn tại' });
    let perms = Array.isArray(permissions) ? permissions.map(String) : [];
    if (clone_from) {
      const src = db.prepare('SELECT permissions_json FROM role_permissions WHERE role_key = ?').get(clone_from);
      if (!src) return res.status(400).json({ error: 'Vai trò mẫu không tồn tại' });
      perms = Array.from(new Set([...parseJson(src.permissions_json, []), ...perms]));
    }
    if (perms.includes('*')) return res.status(400).json({ error: 'Vai trò tùy chỉnh không được có toàn quyền' });
    db.prepare('INSERT INTO role_permissions (role_key, label, permissions_json, org_id, is_system) VALUES (?,?,?,?,0)').run(key, String(label).trim(), JSON.stringify(perms), getUserOrgId(req));
    writeAudit(db, { actor_id: req.user.id, org_id: getUserOrgId(req), action: 'role.create', target_type: 'role', target_id: key, detail: { label, perms } });
    res.status(201).json({ role_key: key, label: String(label).trim(), permissions: perms, is_system: false });
  });

  router.delete('/admin/roles/:roleKey', admin, (req, res) => {
    const orgId = getUserOrgId(req);
    const role = db.prepare('SELECT * FROM role_permissions WHERE role_key = ?').get(req.params.roleKey);
    if (!role || (role.org_id && role.org_id !== orgId && !role.is_system)) return res.status(404).json({ error: 'Không tìm thấy vai trò' });
    if (role.is_system || ['admin', 'manager', 'member', 'guest'].includes(role.role_key)) {
      return res.status(400).json({ error: 'Không thể xoá vai trò mặc định của hệ thống' });
    }
    if ((role.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy vai trò' });
    }
    const inUse = db.prepare('SELECT COUNT(*) as c FROM users WHERE role_key = ?').get(role.role_key)?.c || 0;
    if (inUse > 0) return res.status(409).json({ error: `Còn ${inUse} thành viên đang dùng vai trò này` });
    db.prepare('DELETE FROM role_permissions WHERE role_key = ?').run(role.role_key);
    res.json({ ok: true });
  });

  // ---------- Activity feed ----------
  router.get('/activity-feed', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const isAdmin = hasPermission(db, req.user, '*') || hasPermission(db, req.user, 'audit:read');
    const rows = isAdmin
      ? db.prepare('SELECT * FROM audit_logs WHERE org_id = ? ORDER BY created_at DESC LIMIT ?').all(orgId, limit)
      : db.prepare('SELECT * FROM audit_logs WHERE org_id = ? AND actor_id = ? ORDER BY created_at DESC LIMIT ?').all(orgId, req.user.id, limit);
    const names = new Map(db.prepare('SELECT id, name, avatar_color FROM users').all().map((u) => [u.id, u]));
    res.json(
      rows
        .filter((r) => !String(r.action).startsWith('auth.'))
        .map((r) => {
          const detail = parseJson(r.detail_json, {});
          const actor = names.get(r.actor_id);
          return {
            id: r.id,
            actor_id: r.actor_id,
            actor_name: actor?.name || 'Hệ thống',
            avatar_color: actor?.avatar_color || '#64748b',
            action: r.action,
            verb: ACTION_LABELS[r.action] || 'đã cập nhật',
            target_type: r.target_type,
            target_id: r.target_id,
            target_title: detail.title || detail.name || detail.label || '',
            created_at: r.created_at,
          };
        }),
    );
  });

  // ---------- Unified search with filters ----------
  function extractSnippet(text, query, maxLen = 110) {
    const clean = String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const idx = clean.toLowerCase().indexOf(query);
    if (idx === -1) return clean.slice(0, maxLen);
    const start = Math.max(0, idx - 32);
    const end = Math.min(clean.length, start + maxLen);
    return (start > 0 ? '...' : '') + clean.slice(start, end) + (end < clean.length ? '...' : '');
  }

  function extractDocBlocksText(blocksJson) {
    const blocks = parseJson(blocksJson, []);
    if (!Array.isArray(blocks)) return '';
    return blocks
      .map((b) => {
        if (!b || typeof b !== 'object') return '';
        const parts = [b.content, b.text, b.title, b.caption, b.code, b.url];
        if (Array.isArray(b.items)) parts.push(b.items.join(' '));
        if (Array.isArray(b.rows)) parts.push(b.rows.flat().join(' '));
        return parts.filter(Boolean).join(' ');
      })
      .join(' ');
  }

  router.get('/search/unified', requireAuth, (req, res) => {
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || 'all');
    if (q.length < 1) return res.json({ q: '', results: [] });
    const out = runUnifiedGlobalSearch(db, { req, qRaw: q, type });
    res.json({ q: out.q, results: out.results, ...(out.message_scan_capped ? { message_scan_capped: true } : {}) });
  });

  // ---------- Admin filtered audit logs & CSV export ----------
  const AUDIT_EXPORT_MAX_ROWS = 50000;

  function auditPageOpts(req, maxLimit) {
    return { limit: req.query.limit, before: req.query.before, q: req.query.q, action: req.query.action, maxLimit };
  }

  router.get('/admin/audit-logs', admin, (req, res) => {
    const page = pageAuditLogs(db, getUserOrgId(req), auditPageOpts(req, 500));
    if (page.next_cursor) res.setHeader('X-Next-Cursor', page.next_cursor);
    res.json(page.items);
  });

  router.get('/admin/audit-logs/page', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'audit:read')) {
      return res.status(403).json({ error: 'Cần quyền Manager hoặc Admin để xem nhật ký kiểm toán' });
    }
    res.json(pageAuditLogs(db, getUserOrgId(req), auditPageOpts(req, 200)));
  });

  router.get('/admin/audit-logs/export', admin, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = [];
    let before = null;
    do {
      const page = pageAuditLogs(db, orgId, { limit: 500, before, q: req.query.q, action: req.query.action, maxLimit: 500 });
      rows.push(...page.items);
      before = page.next_cursor;
    } while (before && rows.length < AUDIT_EXPORT_MAX_ROWS);
    const users = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    const lines = [csvRow(['Time', 'Actor', 'Action', 'TargetType', 'TargetId', 'Detail'])];
    for (const r of rows) {
      const actor = users.get(r.actor_id) || r.actor_id || '';
      lines.push(csvRow([r.created_at, actor, r.action, r.target_type, r.target_id, JSON.stringify(r.detail || {})]));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ekoflow-audit-logs.csv"');
    res.send(`\uFEFF${lines.join('\r\n')}`);
  });

  return router;
}
