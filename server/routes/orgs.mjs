import express from 'express';
import { v4 as uuid } from 'uuid';
import { getUserOrgId, requireAuth, VALID_LOCALES, writeAudit } from '../auth.mjs';
import { ensureOrgDek } from '../cryptoVault.mjs';
import { normalizePhoneNumber, parseJson, provisionStartupStarterKit } from '../db.mjs';
import { getPlanStorageQuotaBytes } from '../utils/planConfig.mjs';
import { isEmailVerified } from '../utils/orgMembership.mjs';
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

  const INVITE_ONLY_ERROR = 'Công ty này chỉ nhận người qua lời mời. Hãy nhờ quản trị gửi lời mời tới email hoặc số điện thoại của bạn.';

  const EMAIL_NOT_VERIFIED_BODY = {
    error: 'Lời mời này gửi tới email của bạn. Hãy xác minh email trước khi nhận lời mời.',
    code: 'EMAIL_NOT_VERIFIED',
  };

  // An invitation made out to one email or phone only works for that person.
  function inviteTargetError(inviteRow, user) {
    if (inviteRow.email && inviteRow.email.toLowerCase() !== String(user.email || '').toLowerCase()) {
      return 'Lời mời này chỉ dành cho một địa chỉ email cụ thể khác';
    }
    if (inviteRow.phone) {
      const mine = normalizePhoneNumber(user.phone_normalized || user.phone || '');
      if (!mine || mine !== inviteRow.phone) return 'Lời mời này dành cho một số điện thoại khác';
    }
    return null;
  }

  function seatLimitError(orgRow) {
    const currentUsers = countOrgActiveUsers(db, orgRow.id);
    const maxUsers = Number(orgRow.max_users || FREE_SEAT_LIMIT);
    if (currentUsers < maxUsers) return null;
    return {
      error: `Tổ chức đã đạt giới hạn tối đa ${maxUsers} thành viên theo gói hiện tại.`,
      code: 'SEAT_LIMIT_EXCEEDED',
      current_users: currentUsers,
      max_users: maxUsers,
    };
  }

  function createJoinRequest(orgRow, user, rawMessage) {
    const existing = db
      .prepare("SELECT * FROM org_join_requests WHERE org_id = ? AND user_id = ? AND status = 'pending'")
      .get(orgRow.id, user.id);
    if (existing) return existing;
    const id = `req-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO org_join_requests (id, org_id, user_id, email, name, message, status, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(id, orgRow.id, user.id, user.email, user.name, String(rawMessage || '').trim().slice(0, 300), 'pending', now);
    writeAudit(db, {
      actor_id: user.id,
      org_id: orgRow.id,
      action: 'org.join_request_create',
      target_type: 'org_join_request',
      target_id: id,
      detail: { email: user.email },
    });
    return db.prepare('SELECT * FROM org_join_requests WHERE id = ?').get(id);
  }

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
      const targetError = inviteTargetError(inviteRow, req.user);
      if (targetError) return res.status(403).json({ error: targetError });
      if (inviteRow.email && !isEmailVerified(req.user)) return res.status(403).json(EMAIL_NOT_VERIFIED_BODY);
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
    }

    // The company code alone no longer lets a stranger in: by default it asks an admin,
    // and a company can turn it off so only invitations work.
    if (!inviteRow && !existingMember) {
      const mode = orgRow.code_join_mode || 'approval';
      if (mode === 'invite_only') {
        return res.status(403).json({ error: INVITE_ONLY_ERROR, code: 'INVITE_ONLY' });
      }
      if (mode !== 'open') {
        const request = createJoinRequest(orgRow, req.user, String(req.body?.message || ''));
        return res.status(202).json({
          pending: true,
          request: { ...request, org_name: orgRow.name },
          organization: { id: orgRow.id, name: orgRow.name },
        });
      }
    }

    if (!existingMember) {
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
    if ((orgRow.code_join_mode || 'approval') === 'invite_only') {
      return res.status(403).json({ error: INVITE_ONLY_ERROR, code: 'INVITE_ONLY' });
    }
    const existingPending = db
      .prepare("SELECT * FROM org_join_requests WHERE org_id = ? AND user_id = ? AND status = 'pending'")
      .get(orgRow.id, req.user.id);
    if (existingPending) {
      return res.json({ request: { ...existingPending, org_name: orgRow.name, org_code: orgRow.org_code }, already_pending: true });
    }
    const created = createJoinRequest(orgRow, req.user, message);
    res.status(201).json({ request: { ...created, org_name: orgRow.name, org_code: orgRow.org_code } });
  });

  // Invitations sent to this person's email or phone, which they can accept from inside the app.
  const openInvitesFor = (user) => {
    // An account that has not proved it owns its email sees none: anyone can register with
    // another person's address, and must not pick up that person's invitations.
    if (!isEmailVerified(user)) return [];
    // Only invitations made out to the account's email show here. A phone number on a
    // profile is typed in by its owner and never checked, so a phone invitation still
    // needs its code, which the admin sends to that number themselves.
    const email = String(user.email || '').trim().toLowerCase();
    const nowIso = new Date().toISOString();
    return db
      .prepare(
        `SELECT i.*, o.name AS org_name, u.name AS invited_by_name
         FROM org_invites i
         JOIN organizations o ON o.id = i.org_id
         LEFT JOIN users u ON u.id = i.created_by
         WHERE i.revoked_at IS NULL AND i.expires_at > ? AND i.uses_count < i.max_uses
           AND i.email IS NOT NULL AND lower(i.email) = ?
           AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.org_id = i.org_id AND m.user_id = ?)
         ORDER BY i.created_at DESC LIMIT 20`,
      )
      .all(nowIso, email, user.id);
  };

  router.get('/invites/mine', requireAuth, (req, res) => {
    res.json(
      openInvitesFor(req.user).map((i) => ({
        id: i.id,
        org_id: i.org_id,
        org_name: i.org_name,
        role_key: i.role_key,
        invited_by_name: i.invited_by_name || null,
        expires_at: i.expires_at,
      })),
    );
  });

  router.post('/invites/:id/accept', requireAuth, (req, res) => {
    if (!isEmailVerified(req.user)) return res.status(403).json(EMAIL_NOT_VERIFIED_BODY);
    const invite = openInvitesFor(req.user).find((i) => i.id === req.params.id);
    if (!invite) return res.status(404).json({ error: 'Không tìm thấy lời mời, hoặc lời mời đã hết hạn' });
    const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(invite.org_id);
    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy công ty' });
    const seatError = seatLimitError(orgRow);
    if (seatError) return res.status(402).json(seatError);
    const now = new Date().toISOString();
    const roleKey = invite.role_key || 'member';
    db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(orgRow.id, req.user.id, roleKey, now);
    db.prepare('UPDATE org_invites SET uses_count = uses_count + 1 WHERE id = ?').run(invite.id);
    db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(orgRow.id, roleKey, req.user.id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgRow.id,
      action: 'org.invite_accept',
      target_type: 'org_invite',
      target_id: invite.id,
      detail: { role_key: roleKey },
    });
    const updatedUser = { ...req.user, active_org_id: orgRow.id, role_key: roleKey };
    res.json({ organization: serializeOrg(orgRow), organizations: listUserOrgs(updatedUser) });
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

  function removeMemberFromOrg(orgId, targetUserId) {
    db.prepare('DELETE FROM organization_members WHERE org_id = ? AND user_id = ?').run(orgId, targetUserId);
    db.prepare('DELETE FROM calendar_subscriptions WHERE org_id = ? AND user_id = ?').run(orgId, targetUserId);
    const nextOrg = db
      .prepare('SELECT org_id, role_key FROM organization_members WHERE user_id = ? ORDER BY joined_at ASC LIMIT 1')
      .get(targetUserId);
    const userRow = db.prepare('SELECT active_org_id FROM users WHERE id = ?').get(targetUserId);
    if (userRow && (userRow.active_org_id || 'org-ekotech') === orgId) {
      db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(
        nextOrg?.org_id || null,
        nextOrg?.role_key || 'member',
        targetUserId,
      );
    }
    return nextOrg || null;
  }

  router.post('/leave', requireAuth, (req, res) => {
    const orgId = String(req.body?.org_id || req.user.active_org_id || 'org-ekotech').trim();
    const membership = db
      .prepare('SELECT * FROM organization_members WHERE org_id = ? AND user_id = ?')
      .get(orgId, req.user.id);
    if (!membership) {
      return res.status(404).json({ error: 'Bạn không phải thành viên của tổ chức này' });
    }
    if (membership.role_key === 'admin') {
      const otherAdmins = db
        .prepare("SELECT COUNT(*) as c FROM organization_members WHERE org_id = ? AND role_key = 'admin' AND user_id != ?")
        .get(orgId, req.user.id)?.c || 0;
      if (otherAdmins === 0) {
        return res.status(400).json({ error: 'Không thể rời tổ chức khi bạn là quản trị viên cuối cùng' });
      }
    }
    const nextOrg = removeMemberFromOrg(orgId, req.user.id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'org.leave',
      target_type: 'organization',
      target_id: orgId,
    });
    res.json({ ok: true, left_org_id: orgId, active_org_id: nextOrg?.org_id || null });
  });

  router.delete('/members/:userId', requireAuth, (req, res) => {
    // Công ty luôn là công ty đang hoạt động của người gọi, không lấy từ query.
    const orgId = getUserOrgId(req);
    if (!orgId) return res.status(400).json({ error: 'Bạn chưa chọn tổ chức đang hoạt động' });
    const requestedOrgId = String(req.query?.org_id || '').trim();
    if (requestedOrgId && requestedOrgId !== orgId) {
      return res.status(403).json({ error: 'Chỉ được xóa thành viên trong tổ chức bạn đang hoạt động' });
    }
    const actorMembership = db
      .prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?')
      .get(orgId, req.user.id);
    const isOrgAdmin = actorMembership?.role_key === 'admin' || actorMembership?.role_key === 'owner';
    if (!isOrgAdmin) return res.status(403).json({ error: 'Chỉ quản trị viên mới có quyền xóa thành viên khỏi tổ chức' });

    const targetId = String(req.params.userId || '').trim();
    if (targetId === req.user.id) {
      return res.status(400).json({ error: 'Vui lòng dùng chức năng rời tổ chức nếu muốn tự rời' });
    }
    const orgRow = db.prepare('SELECT founder_user_id FROM organizations WHERE id = ?').get(orgId);
    const targetMem = db
      .prepare('SELECT * FROM organization_members WHERE org_id = ? AND user_id = ?')
      .get(orgId, targetId);
    if (!targetMem) return res.status(404).json({ error: 'Không tìm thấy thành viên trong tổ chức' });

    if (orgRow?.founder_user_id && orgRow.founder_user_id === targetId) {
      return res.status(400).json({ error: 'Không thể xóa chủ sở hữu của tổ chức' });
    }
    if (targetMem.role_key === 'admin' || targetMem.role_key === 'owner') {
      const otherAdmins = db
        .prepare("SELECT COUNT(*) as c FROM organization_members WHERE org_id = ? AND role_key IN ('admin', 'owner') AND user_id != ?")
        .get(orgId, targetId)?.c || 0;
      if (otherAdmins === 0) {
        return res.status(400).json({ error: 'Không thể xóa quản trị viên cuối cùng của tổ chức' });
      }
    }

    removeMemberFromOrg(orgId, targetId);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'org.member_removed',
      target_type: 'user',
      target_id: targetId,
    });
    res.json({ ok: true, removed_user_id: targetId });
  });

  return router;
}
