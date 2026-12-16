import express from 'express';
import { v4 as uuid } from 'uuid';
import { requireAuth, VALID_LOCALES, writeAudit } from '../auth.mjs';
import { ensureOrgDek } from '../cryptoVault.mjs';
import { parseJson, provisionStartupStarterKit } from '../db.mjs';
import { getPlanStorageQuotaBytes } from '../utils/planConfig.mjs';
import { countOrgActiveUsers, FREE_SEAT_LIMIT, PRICE_ANNUAL_USD, PRICE_MONTHLY_USD } from './billing.mjs';

export function createOrgRouter({ db, broadcast }) {
  const router = express.Router();

  function serializeOrg(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      org_code: row.org_code,
      plan: row.plan,
      max_users: Number(row.max_users || FREE_SEAT_LIMIT),
      default_locale: row.default_locale || 'vi',
      allowed_domains: parseJson(row.allowed_domains_json, []),
      domain_join_mode: row.domain_join_mode || 'approval',
      storage_quota_bytes: row.storage_quota_bytes,
      api_quota_monthly: row.api_quota_monthly,
      api_usage_count: row.api_usage_count,
      policies: parseJson(row.policies_json, {}),
      updated_at: row.updated_at,
    };
  }

  function listUserOrgs(user) {
    const activeOrgId = user?.active_org_id || null;
    const rows = db
      .prepare(
        `SELECT o.*, om.role_key as my_role_key, om.joined_at
         FROM organization_members om
         JOIN organizations o ON o.id = om.org_id
         WHERE om.user_id = ?
         ORDER BY om.joined_at ASC`,
      )
      .all(user.id);

    if (rows.length === 0) {
      return [];
    }
    return rows.map((r) => ({
      ...serializeOrg(r),
      my_role_key: r.my_role_key,
      is_active: r.id === activeOrgId,
    }));
  }

  router.get('/', requireAuth, (req, res) => {
    const organizations = listUserOrgs(req.user);
    res.json({
      active_org_id: req.user.active_org_id || organizations[0]?.id || null,
      organizations,
    });
  });

  router.post('/', requireAuth, (req, res) => {
    const { name, plan = 'Startup Free' } = req.body || {};
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2) {
      return res.status(400).json({ error: 'Tên công ty phải có ít nhất 2 ký tự' });
    }
    if (!req.user.is_platform_admin) {
      const unpaidOwnedCount =
        db
          .prepare(
            `SELECT COUNT(*) as c FROM organizations
             WHERE founder_user_id = ?
               AND id NOT IN (SELECT org_id FROM org_subscriptions WHERE plan_code IN ('pro_monthly','pro_annual') AND status = 'active')`,
          )
          .get(req.user.id)?.c || 0;
      if (unpaidOwnedCount >= 2) {
        return res.status(402).json({
          error:
            'Mỗi tài khoản chỉ được tạo tối đa 2 không gian Startup miễn phí để chống spam hệ thống. Vui lòng nâng cấp gói Pro hoặc liên hệ EkoTech.',
          code: 'FREE_ORG_LIMIT_REACHED',
          pricing: { monthly_usd: PRICE_MONTHLY_USD, annual_usd: PRICE_ANNUAL_USD },
        });
      }
    }
    const id = `org-${uuid().slice(0, 8)}`;
    const codeSuffix = Math.floor(1000 + Math.random() * 9000);
    const orgCode = `EKO-${codeSuffix}-VN`;
    const now = new Date().toISOString();
    const policies = {
      allow_demo_switch: false,
      min_password_length: 6,
      session_ttl_days: 14,
      watermark_enabled: false,
      require_2fa_admin: false,
      dlp_block_guest_download: false,
      dlp_require_share_password: false,
      dlp_external_share_disabled: false,
    };

    const quotaBytes = getPlanStorageQuotaBytes(plan);
    db.prepare(
      `INSERT INTO organizations (id, name, org_code, plan, max_users, founder_user_id, storage_quota_bytes, api_quota_monthly, api_usage_count, policies_json, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, cleanName, orgCode, String(plan), FREE_SEAT_LIMIT, req.user.id, quotaBytes, 25000, 0, JSON.stringify(policies), now);

    db.prepare(
      'INSERT OR REPLACE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)',
    ).run(id, req.user.id, 'admin', now);

    db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(id, 'admin', req.user.id);

    // Ensure dedicated cryptographic DEK + ready-to-use Startup Starter Kit (#chung, shift, attendance, workflows, R2 Free 10GB)
    ensureOrgDek(db, id);
    provisionStartupStarterKit(db, { orgId: id, orgName: cleanName, founderUserId: req.user.id });

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: id,
      action: 'org.create',
      target_type: 'organization',
      target_id: id,
      detail: { name: cleanName, org_code: orgCode },
    });

    const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(id);
    const updatedUser = { ...req.user, active_org_id: id, role_key: 'admin' };
    const organizations = listUserOrgs(updatedUser);
    broadcast('org:updated', { orgId: id }, null, { orgId: id });
    res.status(201).json({
      organization: serializeOrg(orgRow),
      organizations,
    });
  });

  router.post('/join', requireAuth, (req, res) => {
    const rawCode = String(req.body?.org_code || req.body?.invite_code || '').trim();
    const code = rawCode.toUpperCase();
    if (!code) return res.status(400).json({ error: 'Vui lòng nhập mã mời công ty (VD: EKO-8842-VN)' });

    const now = new Date().toISOString();
    // Path (b): Check signed/limited org_invites table first (exact token match, case-insensitive)
    const inviteRow = db
      .prepare('SELECT * FROM org_invites WHERE upper(code) = ? LIMIT 1')
      .get(code);
    let orgRow = null;
    let assignedRoleKey = 'member';
    if (inviteRow) {
      if (inviteRow.revoked_at) {
        return res.status(400).json({ error: 'Lời mời này đã bị thu hồi' });
      }
      if (inviteRow.expires_at && new Date(inviteRow.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ error: 'Liên kết / mã mời đã hết hạn' });
      }
      if (Number(inviteRow.uses_count || 0) >= Number(inviteRow.max_uses || 1)) {
        return res.status(400).json({ error: 'Mã mời đã hết lượt sử dụng' });
      }
      if (inviteRow.email && inviteRow.email.toLowerCase() !== String(req.user.email || '').toLowerCase()) {
        return res.status(403).json({ error: 'Lời mời này chỉ dành cho một địa chỉ email cụ thể khác' });
      }
      orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(inviteRow.org_id);
      assignedRoleKey = inviteRow.role_key || 'member';
    } else {
      orgRow = db.prepare('SELECT * FROM organizations WHERE upper(org_code) = ?').get(code);
    }

    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy công ty với mã mời này' });

    const existingMember = db
      .prepare('SELECT * FROM organization_members WHERE org_id = ? AND user_id = ?')
      .get(orgRow.id, req.user.id);
    const roleKey = existingMember?.role_key || assignedRoleKey || 'member';

    if (!existingMember) {
      const currentUsers = countOrgActiveUsers(db, orgRow.id);
      const maxUsers = Number(orgRow.max_users || FREE_SEAT_LIMIT);
      if (currentUsers >= maxUsers) {
        return res.status(402).json({
          error: `Tổ chức đã đạt giới hạn tối đa ${maxUsers} thành viên theo gói hiện tại. Vui lòng nâng cấp gói Pro ($2.50/user/tháng hoặc $1.99/user/tháng khi mua năm) để thêm nhân sự.`,
          code: 'SEAT_LIMIT_EXCEEDED',
          current_users: currentUsers,
          max_users: maxUsers,
          pricing: { monthly_usd: PRICE_MONTHLY_USD, annual_usd: PRICE_ANNUAL_USD },
        });
      }
      db.prepare('INSERT INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
        orgRow.id,
        req.user.id,
        roleKey,
        now,
      );
      if (inviteRow) {
        db.prepare('UPDATE org_invites SET uses_count = uses_count + 1 WHERE id = ?').run(inviteRow.id);
      }
    }
    db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(orgRow.id, roleKey, req.user.id);

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgRow.id,
      action: 'org.join',
      target_type: 'organization',
      target_id: orgRow.id,
      detail: { org_code: code, via_invite: Boolean(inviteRow), role_key: roleKey },
    });

    const updatedUser = { ...req.user, active_org_id: orgRow.id, role_key: roleKey };
    res.json({
      organization: serializeOrg(orgRow),
      organizations: listUserOrgs(updatedUser),
    });
  });

  router.get('/join-requests/mine', requireAuth, (req, res) => {
    const rows = db
      .prepare(
        `SELECT jr.*, o.name as org_name, o.org_code
         FROM org_join_requests jr
         LEFT JOIN organizations o ON o.id = jr.org_id
         WHERE jr.user_id = ?
         ORDER BY jr.created_at DESC`,
      )
      .all(req.user.id);
    res.json(rows);
  });

  router.post('/join-requests', requireAuth, (req, res) => {
    const code = String(req.body?.org_code || '').trim().toUpperCase();
    const message = String(req.body?.message || '').trim().slice(0, 300);
    if (!code) return res.status(400).json({ error: 'Vui lòng nhập mã công ty (VD: EKO-8842-VN)' });
    const orgRow = db.prepare('SELECT * FROM organizations WHERE upper(org_code) = ?').get(code);
    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy công ty với mã này' });

    const existingMember = db
      .prepare('SELECT * FROM organization_members WHERE org_id = ? AND user_id = ?')
      .get(orgRow.id, req.user.id);
    if (existingMember) {
      return res.status(400).json({ error: 'Bạn đã là thành viên của công ty này' });
    }
    const existingPending = db
      .prepare("SELECT * FROM org_join_requests WHERE org_id = ? AND user_id = ? AND status = 'pending'")
      .get(orgRow.id, req.user.id);
    if (existingPending) {
      return res.json({ request: { ...existingPending, org_name: orgRow.name, org_code: orgRow.org_code }, already_pending: true });
    }
    const id = `req-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO org_join_requests (id, org_id, user_id, email, name, message, status, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(id, orgRow.id, req.user.id, req.user.email, req.user.name, message, 'pending', now);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgRow.id,
      action: 'org.join_request_create',
      target_type: 'org_join_request',
      target_id: id,
      detail: { email: req.user.email },
    });
    const created = db.prepare('SELECT * FROM org_join_requests WHERE id = ?').get(id);
    res.status(201).json({ request: { ...created, org_name: orgRow.name, org_code: orgRow.org_code } });
  });

  router.post('/switch', requireAuth, (req, res) => {
    const { org_id } = req.body || {};
    const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(org_id);
    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy công ty' });

    const membership = db
      .prepare('SELECT * FROM organization_members WHERE org_id = ? AND user_id = ?')
      .get(orgRow.id, req.user.id);
    if (!membership) {
      return res.status(403).json({ error: 'Bạn chưa là thành viên của công ty này' });
    }
    const roleKey = membership?.role_key || req.user.role_key || 'member';
    db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(orgRow.id, roleKey, req.user.id);

    const updatedUser = { ...req.user, active_org_id: orgRow.id, role_key: roleKey };
    res.json({
      organization: serializeOrg(orgRow),
      organizations: listUserOrgs(updatedUser),
    });
  });

  return router;
}
