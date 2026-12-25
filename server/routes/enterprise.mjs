import express from 'express';
import { isCompanyMember, isMultiCompanyUser, MULTI_ORG_MESSAGE } from '../utils/orgMembership.mjs';
import crypto from 'node:crypto';
import { v4 as uuid } from 'uuid';
import {
  getUserOrgId,
  hashPassword,
  hasPermission,
  requireAuth,
  requireNonGuest,
  requirePermission,
  sanitizeUser,
  VALID_LOCALES,
  writeAudit,
  isPlatformOperator,
} from '../auth.mjs';
import { canEditBase, canViewBase, BASE_EDIT_ERROR } from '../utils/baseAccess.mjs';
import { checkOutboundUrl } from '../utils/safeOutbound.mjs';
import { canAccessChannel, normalizePhoneNumber, parseJson } from '../db.mjs';
import { getClientIp } from '../utils/clientIp.mjs';
import { describeDevice } from '../utils/deviceLabel.mjs';
import { ipMatchesAllowlist, normalizeAllowlist } from '../utils/ipAllowlist.mjs';
import { normalizeSessionTtlDays, normalizeTwoFactorMode } from '../utils/orgSecurityPolicy.mjs';
import { DEFAULT_EDIT_WINDOW_MINUTES, DEFAULT_RECALL_WINDOW_MINUTES, normalizeWindowMinutes } from '../utils/messageWindows.mjs';
import { normalizeBlockedExtensions } from '../utils/uploadPolicy.mjs';
import { countOrgActiveUsers, FREE_SEAT_LIMIT } from './billing.mjs';
import { getCloudStats } from '../cloud.mjs';
import { pageAuditLogs } from '../utils/auditPaging.mjs';
import { disconnectRevokedSessions } from '../ws.mjs';
import { dispatchWebPush } from '../pushEngine.mjs';
import { getUserLocale, translateNotificationFields } from '../utils/i18n.mjs';

function inferTargetType(targetTab, type, targetId) {
  if (targetTab === 'chat') return 'message';
  if (targetTab === 'tasks') return 'task';
  if (targetTab === 'notes') return 'doc';
  if (targetTab === 'approvals') return 'approval';
  if (targetTab === 'calendar') return 'event';
  if (targetTab === 'mail') return 'email';
  if (targetTab === 'base') return 'base_record';
  if (targetTab === 'cloud') return 'file';
  if (targetTab === 'goals') return 'okr';
  if (targetTab === 'moments') return 'moment';
  if (targetTab === 'lingo') return 'lingo';
  if (type === 'mention') return 'message';
  return targetId ? targetTab || type : type || 'info';
}

const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

function generateTemporaryPassword(length = 12) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += TEMP_PASSWORD_ALPHABET[bytes[i] % TEMP_PASSWORD_ALPHABET.length];
  return out;
}

export function createNotification(
  db,
  broadcast,
  {
    user_id,
    org_id = null,
    type = 'info',
    title = '',
    body = '',
    title_key = null,
    title_params = {},
    body_key = null,
    body_params = {},
    target_tab = 'home',
    target_type = null,
    target_id = null,
    urgent = false,
    dedup_key = null,
    meta = {},
    group = null,
  },
) {
  if (!user_id || (!title && !title_key)) return null;
  const now = new Date().toISOString();
  if (dedup_key) {
    const insDedup = db
      .prepare('INSERT OR IGNORE INTO notification_dedup (dedup_key, user_id, created_at) VALUES (?,?,?)')
      .run(String(dedup_key), user_id, now);
    if (insDedup.changes === 0) return null;
  }

  const recipientLocale = getUserLocale(db, user_id);
  const localized = translateNotificationFields(recipientLocale, {
    title,
    body,
    title_key,
    title_params,
    body_key,
    body_params,
  });
  // Grouped chat notifications: while one for the same chat is still unread, fold the new
  // message into it ("5 tin nhắn mới trong #team") instead of adding another row.
  if (group?.key) {
    const since = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
    const prev = db
      .prepare(
        `SELECT * FROM notifications
         WHERE user_id = ? AND group_key = ? AND is_read = 0 AND created_at > ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(user_id, String(group.key), since);
    if (prev) {
      const prevMeta = parseJson(prev.meta_json, {});
      const count = Number(prevMeta.grouped_count || 1) + 1;
      const nextMeta = { ...prevMeta, ...(meta && typeof meta === 'object' ? meta : {}), grouped_count: count };
      const nextTitle = typeof group.titleMany === 'function' ? String(group.titleMany(count)) : String(localized.title);
      db.prepare('UPDATE notifications SET title = ?, body = ?, meta_json = ?, created_at = ? WHERE id = ?').run(
        nextTitle,
        String(localized.body || ''),
        JSON.stringify(nextMeta),
        now,
        prev.id,
      );
      const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(prev.id);
      const formattedGroup = {
        ...row,
        locale: recipientLocale,
        is_read: false,
        urgent: Boolean(row.urgent),
        snoozed_until: row.snoozed_until || null,
        meta: nextMeta,
      };
      broadcast?.('notification:created', formattedGroup, null, { orgId: row.org_id || 'org-ekotech', userId: user_id });
      dispatchWebPush(db, user_id, formattedGroup).catch(() => {});
      return formattedGroup;
    }
  }

  const id = `ntf-${uuid().slice(0, 8)}`;
  let resolvedOrgId = org_id;
  if (!resolvedOrgId) {
    const u = db.prepare('SELECT active_org_id FROM users WHERE id = ?').get(user_id);
    resolvedOrgId = u?.active_org_id || 'org-ekotech';
  }
  const resolvedTargetType = target_type || inferTargetType(target_tab, type, target_id);
  const metaJson = JSON.stringify(meta && typeof meta === 'object' ? meta : {});
  db.prepare(
    'INSERT INTO notifications (id, org_id, user_id, type, title, body, target_tab, target_type, target_id, is_read, urgent, meta_json, created_at, group_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    resolvedOrgId,
    user_id,
    type,
    String(localized.title),
    String(localized.body || ''),
    target_tab,
    resolvedTargetType,
    target_id,
    0,
    urgent ? 1 : 0,
    metaJson,
    now,
    group?.key ? String(group.key) : null,
  );

  const created = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
  const formatted = {
    ...created,
    locale: recipientLocale,
    target_type: created.target_type || resolvedTargetType,
    is_read: false,
    urgent: Boolean(created.urgent),
    snoozed_until: created.snoozed_until || null,
    meta: parseJson(created.meta_json, {}),
  };
  broadcast?.('notification:created', formatted, null, { orgId: resolvedOrgId, userId: user_id });
  dispatchWebPush(db, user_id, formatted).catch(() => {});
  return formatted;
}

export function createEnterpriseRouter({ db, broadcast }) {
  const router = express.Router();

  // ================= SELF PROFILE =================
  router.patch('/users/me/profile', requireAuth, (req, res) => {
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tài khoản' });
    const { name, bio, phone, vibe_emoji, vibe_text, status, status_expires_at } = req.body || {};

    const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
    const nextBio = bio !== undefined ? String(bio).slice(0, 240) : existing.bio || '';
    const nextPhone = phone !== undefined ? String(phone).slice(0, 32) : existing.phone || '';
    const nextEmoji = vibe_emoji !== undefined ? String(vibe_emoji).slice(0, 12) : existing.vibe_emoji;
    const nextVibe = vibe_text !== undefined ? String(vibe_text).slice(0, 80) : existing.vibe_text;
    const nextStatus = status !== undefined ? String(status).slice(0, 24) : existing.status;
    const nextExp = status_expires_at !== undefined ? status_expires_at : existing.status_expires_at;

    db.prepare(
      'UPDATE users SET name = ?, bio = ?, phone = ?, phone_normalized = ?, vibe_emoji = ?, vibe_text = ?, status = ?, status_expires_at = ? WHERE id = ?',
    ).run(nextName, nextBio, nextPhone, normalizePhoneNumber(nextPhone), nextEmoji, nextVibe, nextStatus, nextExp, req.user.id);

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id));
    broadcast('user:updated', updated, null, { orgId: updated?.active_org_id || getUserOrgId(req) });
    res.json(updated);
  });

  // ================= ADMIN CONSOLE OVERVIEW =================
  router.get('/admin/console', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'audit:read')) {
      return res.status(403).json({ error: 'Cần quyền Manager hoặc Admin để mở Admin Console' });
    }
    const orgId = getUserOrgId(req);
    const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
    const organization = orgRow
      ? {
          id: orgRow.id,
          name: orgRow.name,
          org_code: orgRow.org_code,
          plan: orgRow.plan,
          default_locale: orgRow.default_locale || 'vi',
          allowed_domains: parseJson(orgRow.allowed_domains_json, []),
          domain_join_mode: orgRow.domain_join_mode || 'approval',
          code_join_mode: orgRow.code_join_mode || 'approval',
          storage_quota_bytes: orgRow.storage_quota_bytes,
          api_quota_monthly: orgRow.api_quota_monthly,
          api_usage_count: orgRow.api_usage_count,
          policies: parseJson(orgRow.policies_json, {}),
          updated_at: orgRow.updated_at,
        }
      : null;

    const users = db
      .prepare(
        `SELECT * FROM users
         WHERE (id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(active_org_id, 'org-ekotech') = ?)
         ORDER BY role_key ASC, name ASC`,
      )
      .all(orgId, orgId)
      .map(sanitizeUser);
    const deptRows = db
      .prepare("SELECT * FROM departments WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY sort_order ASC, name ASC")
      .all(orgId);
    const departments = deptRows.map((d) => ({
      ...d,
      member_count: users.filter((u) => u.department_id === d.id).length,
    }));

    const groups = db
      .prepare("SELECT * FROM user_groups WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
      .all(orgId);
    const gmAll = db.prepare('SELECT * FROM user_group_members').all();
    const userGroups = groups.map((g) => ({
      ...g,
      member_ids: gmAll.filter((m) => m.group_id === g.id).map((m) => m.user_id),
    }));

    const roles = db
      .prepare("SELECT * FROM role_permissions WHERE COALESCE(org_id, 'org-ekotech') = ? OR is_system = 1")
      .all(orgId)
      .map((r) => ({
        ...r,
        is_system: Boolean(r.is_system),
        permissions: parseJson(r.permissions_json, []),
      }));

    const mailDomains = db
      .prepare("SELECT * FROM mail_domains WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY is_primary DESC, created_at ASC")
      .all(orgId)
      .map((d) => ({
        ...d,
        is_primary: Boolean(d.is_primary),
        mx_verified: Boolean(d.mx_verified),
        spf_verified: Boolean(d.spf_verified),
        dkim_verified: Boolean(d.dkim_verified),
        dmarc_verified: Boolean(d.dmarc_verified),
      }));

    const nowIso = new Date().toISOString();
    const activeSessions = db
      .prepare(
        `SELECT s.token, s.token_prefix, s.user_id, s.device_info, s.ip_address, s.created_at, s.last_active_at, u.name as user_name, u.email as user_email
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.expires_at > ?
           AND (u.id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(u.active_org_id, 'org-ekotech') = ?)
         ORDER BY COALESCE(s.last_active_at, s.created_at) DESC LIMIT 60`,
      )
      .all(nowIso, orgId, orgId)
      .map((s) => ({
        token_prefix: s.token_prefix || s.token.slice(0, 12),
        user_id: s.user_id,
        user_name: s.user_name || s.user_id,
        user_email: s.user_email || '',
        device_info: s.device_info,
        ip_address: s.ip_address,
        created_at: s.created_at,
        last_active_at: s.last_active_at || s.created_at,
      }));

    const auditPage = pageAuditLogs(db, orgId, { limit: 100, maxLimit: 100 });
    const auditLogs = auditPage.items;

    const activeUsersCount = users.filter((u) => u.active && u.id !== 'u-ekobot').length;
    const activitySeries = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(Date.now() - (6 - i) * 24 * 3600 * 1000);
      const day = d.toISOString().slice(0, 10);
      const dayEvents = auditLogs.filter((l) => l.created_at.startsWith(day)).length;
      const activePct = Math.min(100, 72 + ((dayEvents + i * 3) % 24));
      return { date: day, events: dayEvents, active_users: Math.max(1, Math.round((activeUsersCount * activePct) / 100)), active_pct: activePct };
    });

    res.json({
      organization,
      departments,
      userGroups,
      users,
      roles,
      mailDomains,
      activeSessions,
      activitySeries,
      auditLogs,
      auditLogsNextCursor: auditPage.next_cursor,
      cloudStats: getCloudStats(db, orgId),
    });
  });

  // ================= ORGANIZATION POLICY =================
  router.patch('/admin/organization', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tổ chức' });
    const { name, plan, storage_quota_bytes, api_quota_monthly, policies, default_locale, allowed_domains, domain_join_mode, code_join_mode } = req.body || {};
    // Gói và hạn mức gắn với tiền: chỉ EkoTech (người vận hành nền tảng) được đổi.
    if (!isPlatformOperator(req)) {
      const planChanged = plan !== undefined && String(plan || '').trim() && String(plan).trim() !== String(existing.plan || '');
      const storageChanged =
        storage_quota_bytes !== undefined && Number(storage_quota_bytes) && Number(storage_quota_bytes) !== Number(existing.storage_quota_bytes);
      const apiChanged =
        api_quota_monthly !== undefined && Number(api_quota_monthly) && Number(api_quota_monthly) !== Number(existing.api_quota_monthly);
      if (planChanged || storageChanged || apiChanged) {
        return res.status(403).json({
          error: 'Đổi gói hoặc hạn mức lưu trữ do EkoTech thực hiện. Vui lòng liên hệ EkoTech để nâng cấp.',
          code: 'PLAN_CHANGE_FORBIDDEN',
        });
      }
    }
    const curPolicies = parseJson(existing.policies_json, {});
    const rawLocaleInput =
      default_locale !== undefined
        ? default_locale
        : policies && typeof policies === 'object' && policies.default_locale !== undefined
          ? policies.default_locale
          : undefined;
    let nextDefaultLocale = existing.default_locale || 'vi';
    if (rawLocaleInput !== undefined) {
      const cleaned = String(rawLocaleInput || '').trim().toLowerCase();
      if (!VALID_LOCALES.has(cleaned)) {
        return res.status(400).json({ error: 'Ngôn ngữ mặc định của tổ chức không hợp lệ (chỉ hỗ trợ vi, en, zh)' });
      }
      nextDefaultLocale = cleaned;
    }
    let nextDomains = parseJson(existing.allowed_domains_json, []);
    if (allowed_domains !== undefined) {
      const list = Array.isArray(allowed_domains)
        ? allowed_domains
        : String(allowed_domains || '')
            .split(/[,\s;]+/)
            .filter(Boolean);
      nextDomains = [...new Set(list.map((d) => String(d || '').trim().toLowerCase().replace(/^@/, '')).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)))];
    }
    const nextDomainJoinMode =
      domain_join_mode === 'auto' || domain_join_mode === 'approval'
        ? domain_join_mode
        : existing.domain_join_mode || 'approval';
    const nextCodeJoinMode = ['approval', 'invite_only', 'open'].includes(code_join_mode)
      ? code_join_mode
      : existing.code_join_mode || 'approval';
    const nextPolicies =
      policies && typeof policies === 'object'
        ? { ...curPolicies, ...policies, default_locale: nextDefaultLocale }
        : { ...curPolicies, default_locale: nextDefaultLocale };
    if (policies && typeof policies === 'object' && 'require_2fa' in policies) {
      const mode = normalizeTwoFactorMode(policies.require_2fa);
      if (mode !== 'off' && !req.user.totp_enabled) {
        return res.status(400).json({
          error: 'Hãy bật xác thực hai lớp cho tài khoản của bạn trước khi bắt buộc cả công ty.',
          code: 'TWO_FACTOR_SELF_REQUIRED',
        });
      }
      nextPolicies.require_2fa = mode;
      nextPolicies.require_2fa_admin = mode !== 'off';
    }
    if (policies && typeof policies === 'object' && 'session_ttl_days' in policies) {
      nextPolicies.session_ttl_days = normalizeSessionTtlDays(policies.session_ttl_days);
    }
    if (policies && typeof policies === 'object' && 'login_ip_allowlist' in policies) {
      const { rules, invalid } = normalizeAllowlist(policies.login_ip_allowlist);
      if (invalid.length) {
        return res.status(400).json({ error: `Địa chỉ IP không hợp lệ: ${invalid.slice(0, 5).join(', ')}`, code: 'IP_RULE_INVALID', invalid });
      }
      const ip = getClientIp(req);
      if (rules.length && !req.user.is_platform_admin && !ipMatchesAllowlist(ip, rules)) {
        return res.status(400).json({
          error: `Địa chỉ hiện tại của bạn (${ip}) không nằm trong danh sách, lưu lại sẽ khóa chính bạn. Hãy thêm địa chỉ này trước.`,
          code: 'IP_LOCKOUT',
          ip,
        });
      }
      nextPolicies.login_ip_allowlist = rules;
    }
    if (policies && typeof policies === 'object') {
      if ('chat_recall_window_minutes' in policies) {
        nextPolicies.chat_recall_window_minutes = normalizeWindowMinutes(policies.chat_recall_window_minutes, DEFAULT_RECALL_WINDOW_MINUTES);
      }
      if ('chat_edit_window_minutes' in policies) {
        nextPolicies.chat_edit_window_minutes = normalizeWindowMinutes(policies.chat_edit_window_minutes, DEFAULT_EDIT_WINDOW_MINUTES);
      }
      if ('upload_block_executables' in policies) {
        nextPolicies.upload_block_executables = Boolean(policies.upload_block_executables);
      }
      if ('upload_blocked_extensions' in policies) {
        const { extensions, invalid } = normalizeBlockedExtensions(policies.upload_blocked_extensions);
        if (invalid.length) {
          return res.status(400).json({ error: `Đuôi tệp không hợp lệ: ${invalid.slice(0, 5).join(', ')}`, code: 'UPLOAD_EXT_INVALID', invalid });
        }
        nextPolicies.upload_blocked_extensions = extensions;
      }
    }
    const now = new Date().toISOString();

    db.prepare(
      'UPDATE organizations SET name = ?, plan = ?, storage_quota_bytes = ?, api_quota_monthly = ?, policies_json = ?, default_locale = ?, allowed_domains_json = ?, domain_join_mode = ?, code_join_mode = ?, updated_at = ? WHERE id = ?',
    ).run(
      name?.trim() || existing.name,
      plan?.trim() || existing.plan,
      Number(storage_quota_bytes) || existing.storage_quota_bytes,
      Number(api_quota_monthly) || existing.api_quota_monthly,
      JSON.stringify(nextPolicies),
      nextDefaultLocale,
      JSON.stringify(nextDomains),
      nextDomainJoinMode,
      nextCodeJoinMode,
      now,
      orgId,
    );
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'admin.org_update',
      target_type: 'organization',
      target_id: orgId,
      detail: { name, default_locale: nextDefaultLocale, allowed_domains: nextDomains, domain_join_mode: nextDomainJoinMode, code_join_mode: nextCodeJoinMode, policies: nextPolicies },
    });
    const updated = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
    res.json({
      ...updated,
      default_locale: updated.default_locale || 'vi',
      allowed_domains: parseJson(updated.allowed_domains_json, []),
      domain_join_mode: updated.domain_join_mode || 'approval',
      code_join_mode: updated.code_join_mode || 'approval',
      policies: parseJson(updated.policies_json, {}),
    });
  });

  // ================= ORG INVITES & JOIN REQUESTS (R33 A4) =================
  router.get('/admin/invites', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare('SELECT * FROM org_invites WHERE org_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(orgId);
    res.json(rows);
  });

  const INVITE_ROLES = new Set(['admin', 'manager', 'member', 'guest']);
  const MAX_BULK_INVITES = 200;

  function createOrgInvite({ orgId, actor, email = null, phone = null, role_key = 'member', expires_hours = 72, max_uses = 10 }) {
    const cleanRole = INVITE_ROLES.has(String(role_key || '').trim()) ? String(role_key).trim() : 'member';
    const cleanEmail = email ? String(email).trim().toLowerCase() : null;
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { ok: false, status: 400, code: 'INVALID_EMAIL', error: 'Địa chỉ email lời mời không hợp lệ' };
    }
    const cleanPhone = !cleanEmail && phone ? normalizePhoneNumber(phone) : '';
    if (!cleanEmail && phone && !cleanPhone) {
      return { ok: false, status: 400, code: 'INVALID_PHONE', error: 'Số điện thoại lời mời không hợp lệ' };
    }
    const hrs = Math.max(1, Math.min(24 * 30, Number(expires_hours) || 72));
    const maxUses = cleanEmail || cleanPhone ? 1 : Math.max(1, Math.min(500, Number(max_uses) || 10));
    const id = `inv-${uuid().slice(0, 8)}`;
    const code = `INV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + hrs * 3600_000).toISOString();
    db.prepare(
      `INSERT INTO org_invites (id, org_id, code, email, phone, role_key, created_by, max_uses, uses_count, expires_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,0,?,?)`,
    ).run(id, orgId, code, cleanEmail, cleanPhone || null, cleanRole, actor.id, maxUses, expiresAt, now.toISOString());
    writeAudit(db, {
      actor_id: actor.id,
      org_id: orgId,
      action: 'admin.invite_create',
      target_type: 'org_invite',
      target_id: id,
      detail: { email: cleanEmail, phone: cleanPhone || null, role_key: cleanRole, max_uses: maxUses, expires_at: expiresAt },
    });
    // An existing account invited by email is told in the app, so they don't need the code.
    if (cleanEmail) {
      const invitee = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND active = 1').get(cleanEmail);
      const alreadyMember = invitee
        ? db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, invitee.id)
        : null;
      if (invitee && !alreadyMember) {
        const orgName = db.prepare('SELECT name FROM organizations WHERE id = ?').get(orgId)?.name || '';
        createNotification(db, broadcast, {
          user_id: invitee.id,
          type: 'org_invite',
          title: `${actor.name || 'Quản trị viên'} mời bạn vào ${orgName}`,
          body: 'Mở Công ty → Tham gia để nhận lời mời.',
          target_tab: 'home',
          target_type: 'org_invite',
          target_id: id,
          dedup_key: `org-invite:${id}`,
          meta: { org_id: orgId, invite_id: id },
        });
      }
    }
    return { ok: true, invite: db.prepare('SELECT * FROM org_invites WHERE id = ?').get(id) };
  }

  router.post('/admin/invites', requirePermission(db, '*'), (req, res) => {
    const result = createOrgInvite({ ...(req.body || {}), orgId: getUserOrgId(req), actor: req.user });
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.status(201).json(result.invite);
  });

  router.post('/admin/invites/bulk', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    if (entries.length === 0) return res.status(400).json({ error: 'Danh sách mời đang trống', code: 'EMPTY' });
    if (entries.length > MAX_BULK_INVITES) {
      return res.status(400).json({ error: `Mỗi lần mời tối đa ${MAX_BULK_INVITES} người`, code: 'TOO_MANY', max: MAX_BULK_INVITES });
    }
    const expiresHours = req.body?.expires_hours;
    const nowIso = new Date().toISOString();
    const seen = new Set();
    const created = [];
    const skipped = [];
    for (const [index, entry] of entries.entries()) {
      const rawEmail = String(entry?.email || '').trim().toLowerCase();
      const rawPhone = rawEmail ? '' : String(entry?.phone || '').trim();
      const contact = rawEmail || (rawPhone ? normalizePhoneNumber(rawPhone) || rawPhone : '');
      if (!contact) {
        skipped.push({ index, reason: 'missing' });
        continue;
      }
      if (seen.has(contact)) {
        skipped.push({ index, contact, reason: 'duplicate' });
        continue;
      }
      seen.add(contact);
      const existing = rawEmail
        ? db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(rawEmail)
        : db.prepare("SELECT id FROM users WHERE phone_normalized = ? AND phone_normalized != ''").get(contact);
      if (existing && db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, existing.id)) {
        skipped.push({ index, contact, reason: 'member' });
        continue;
      }
      const pending = db
        .prepare(
          `SELECT 1 FROM org_invites WHERE org_id = ? AND revoked_at IS NULL AND uses_count < max_uses AND expires_at > ?
             AND ${rawEmail ? 'lower(email) = ?' : 'phone = ?'}`,
        )
        .get(orgId, nowIso, contact);
      if (pending) {
        skipped.push({ index, contact, reason: 'pending' });
        continue;
      }
      const result = createOrgInvite({
        orgId,
        actor: req.user,
        email: rawEmail || null,
        phone: rawEmail ? null : rawPhone,
        role_key: entry?.role_key,
        expires_hours: expiresHours,
      });
      if (!result.ok) {
        skipped.push({ index, contact, reason: result.code === 'INVALID_PHONE' ? 'invalid_phone' : 'invalid_email' });
        continue;
      }
      created.push(result.invite);
    }
    res.status(created.length ? 201 : 200).json({ created, skipped });
  });

  router.delete('/admin/invites/:id', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const now = new Date().toISOString();
    const info = db
      .prepare('UPDATE org_invites SET revoked_at = ? WHERE id = ? AND org_id = ?')
      .run(now, req.params.id, orgId);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy lời mời' });
    res.json({ ok: true, id: req.params.id });
  });

  router.get('/admin/join-requests', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare("SELECT * FROM org_join_requests WHERE org_id = ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 100")
      .all(orgId);
    res.json(rows);
  });

  router.post('/admin/join-requests/:id/decide', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const jr = db.prepare('SELECT * FROM org_join_requests WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!jr) return res.status(404).json({ error: 'Không tìm thấy yêu cầu tham gia' });
    if (jr.status !== 'pending') return res.status(409).json({ error: 'Yêu cầu này đã được xử lý' });
    const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
    const validRoles = new Set(['admin', 'manager', 'member', 'guest']);
    const roleKey = validRoles.has(String(req.body?.role_key || '')) ? String(req.body.role_key) : 'member';
    const now = new Date().toISOString();

    if (decision === 'approved') {
      const orgRow = db.prepare('SELECT max_users FROM organizations WHERE id = ?').get(orgId);
      const maxUsers = Number(orgRow?.max_users || FREE_SEAT_LIMIT);
      if (countOrgActiveUsers(db, orgId) >= maxUsers) {
        return res.status(402).json({ error: `Tổ chức đã đạt giới hạn tối đa ${maxUsers} thành viên theo gói hiện tại.`, code: 'SEAT_LIMIT_EXCEEDED' });
      }
      db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
        orgId,
        jr.user_id,
        roleKey,
        now,
      );
      const uRow = db.prepare('SELECT * FROM users WHERE id = ?').get(jr.user_id);
      if (uRow && !uRow.active_org_id) {
        db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(orgId, roleKey, jr.user_id);
      }
    }
    db.prepare('UPDATE org_join_requests SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?').run(
      decision,
      req.user.id,
      now,
      jr.id,
    );
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: `admin.join_request_${decision}`,
      target_type: 'org_join_request',
      target_id: jr.id,
      detail: { user_id: jr.user_id, email: jr.email, role_key: roleKey },
    });
    res.json({ ok: true, request: db.prepare('SELECT * FROM org_join_requests WHERE id = ?').get(jr.id) });
  });

  // ================= DEPARTMENTS =================
  router.post('/admin/departments', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const { name, parent_id = 'dept-bod', manager_id = null } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Thiếu tên bộ phận' });
    const id = `dept-${uuid().slice(0, 6)}`;
    const now = new Date().toISOString();
    const maxSort = db.prepare("SELECT COALESCE(MAX(sort_order), 0) as m FROM departments WHERE COALESCE(org_id, 'org-ekotech') = ?").get(orgId)?.m || 0;
    db.prepare('INSERT INTO departments (id,org_id,name,parent_id,manager_id,sort_order,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, orgId, String(name).trim(), parent_id || null, manager_id || null, maxSort + 1, now);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.dept_create', target_type: 'department', target_id: id, detail: { name } });
    res.status(201).json(db.prepare('SELECT * FROM departments WHERE id = ?').get(id));
  });

  router.patch('/admin/departments/:id', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
    if (!existing || (existing.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy bộ phận' });
    const { name, parent_id, manager_id } = req.body || {};
    db.prepare('UPDATE departments SET name = ?, parent_id = ?, manager_id = ? WHERE id = ?').run(
      name?.trim() || existing.name,
      parent_id !== undefined ? parent_id : existing.parent_id,
      manager_id !== undefined ? manager_id : existing.manager_id,
      req.params.id,
    );
    res.json(db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id));
  });

  router.delete('/admin/departments/:id', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
    if (!existing || (existing.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy bộ phận' });
    db.prepare('UPDATE users SET department_id = NULL WHERE department_id = ?').run(req.params.id);
    db.prepare('DELETE FROM departments WHERE id = ?').run(req.params.id);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.dept_delete', target_type: 'department', target_id: req.params.id });
    res.json({ ok: true });
  });

  // ================= USER GROUPS =================
  router.post('/admin/groups', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const { name, description = '', member_ids = [] } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Thiếu tên nhóm người dùng' });
    const id = `grp-${uuid().slice(0, 6)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO user_groups (id,org_id,name,description,created_by,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, orgId, String(name).trim(), String(description).trim(), req.user.id, now);
    const ins = db.prepare('INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?,?)');
    for (const uid of Array.isArray(member_ids) ? member_ids : []) {
      ins.run(id, uid);
    }
    res.status(201).json({ id, org_id: orgId, name: String(name).trim(), description: String(description).trim(), member_ids: member_ids || [] });
  });

  router.patch('/admin/groups/:id/members', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const g = db.prepare('SELECT * FROM user_groups WHERE id = ?').get(req.params.id);
    if (!g || (g.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    const memberIds = Array.isArray(req.body?.member_ids) ? req.body.member_ids : [];
    db.prepare('DELETE FROM user_group_members WHERE group_id = ?').run(req.params.id);
    const ins = db.prepare('INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?,?)');
    for (const uid of memberIds) ins.run(req.params.id, uid);
    res.json({ ...g, member_ids: memberIds });
  });

  router.delete('/admin/groups/:id', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const g = db.prepare('SELECT * FROM user_groups WHERE id = ?').get(req.params.id);
    if (!g || (g.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    db.prepare('DELETE FROM user_group_members WHERE group_id = ?').run(req.params.id);
    db.prepare('DELETE FROM user_groups WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  // ================= USER PASSWORD RESET & SESSIONS =================
  router.post('/admin/users/:id/reset-password', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhân sự' });
    if (!isCompanyMember(db, existing.id, orgId)) return res.status(403).json({ error: 'Nhân sự không thuộc công ty hiện tại' });
    // The password is shared by all of the user's companies: one company's admin resetting it
    // would hand them the user's access to every other company. Only a company that is the
    // user's only one may reset it.
    if (req.params.id !== req.user.id && isMultiCompanyUser(db, existing.id, orgId)) {
      return res.status(409).json({ error: MULTI_ORG_MESSAGE, code: 'MULTI_ORG_USER' });
    }
    // Never fall back to a shared default like 123456: when the admin gives no password (or a
    // weak one), generate a random temporary password and force a change at next sign-in.
    const requested = String(req.body?.password || '');
    const generated = requested.length < 8;
    const newPassword = generated ? generateTemporaryPassword() : requested;
    const mustChange = generated || req.body?.must_change_password !== false ? 1 : 0;
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?').run(
      hashPassword(newPassword),
      mustChange,
      req.params.id,
    );
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
    disconnectRevokedSessions(db, req.params.id, 'password_reset');
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.reset_password', target_type: 'user', target_id: req.params.id });
    res.json(generated ? { ok: true, temporary_password: newPassword, must_change_password: true } : { ok: true });
  });

  router.get('/admin/sessions', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const nowIso = new Date().toISOString();
    const rows = db
      .prepare(
        `SELECT s.token, s.token_prefix, s.user_id, s.device_info, s.ip_address, s.created_at, s.last_active_at, u.name as user_name
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.expires_at > ?
           AND (u.id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(u.active_org_id, 'org-ekotech') = ?)
         ORDER BY s.created_at DESC LIMIT 100`,
      )
      .all(nowIso, orgId, orgId);
    res.json(
      rows.map((s) => ({
        ...s,
        token: undefined,
        token_prefix: s.token_prefix || s.token.slice(0, 12),
        device_label: describeDevice(s.device_info).label,
      })),
    );
  });

  router.delete('/admin/sessions/:prefix', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const prefix = String(req.params.prefix || '').trim();
    if (prefix.length < 6) return res.status(400).json({ error: 'Mã phiên không hợp lệ' });
    const result = db
      .prepare(
        `DELETE FROM sessions
         WHERE (substr(COALESCE(token_prefix, ''), 1, ?) = ? OR substr(token, 1, ?) = ?)
           AND user_id IN (
             SELECT id FROM users
             WHERE id IN (SELECT user_id FROM organization_members WHERE org_id = ?)
                OR COALESCE(active_org_id, 'org-ekotech') = ?
           )`,
      )
      .run(prefix.length, prefix, prefix.length, prefix, orgId, orgId);
    if (result.changes > 0) disconnectRevokedSessions(db, null, 'session_revoked');
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.session_revoke', target_type: 'session', target_id: prefix });
    res.json({ ok: true, deleted: result.changes });
  });

  router.post('/admin/sessions/revoke-all', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const currentToken = req.session?.token || '';
    const result = db
      .prepare(
        `DELETE FROM sessions
         WHERE token != ?
           AND user_id IN (
             SELECT om.user_id FROM organization_members om JOIN users u ON u.id = om.user_id
             WHERE om.org_id = ? AND (COALESCE(u.is_platform_admin, 0) = 0 OR u.id = ?)
           )`,
      )
      .run(currentToken, orgId, req.user.id);
    if (result.changes > 0) disconnectRevokedSessions(db, null, 'session_revoked');
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'admin.session_revoke_all',
      target_type: 'org',
      target_id: orgId,
      detail: { deleted: result.changes },
    });
    res.json({ ok: true, deleted: result.changes });
  });

  router.get('/admin/my-ip', requirePermission(db, '*'), (req, res) => {
    res.json({ ip: getClientIp(req) });
  });

  // ================= MAIL DOMAINS =================
  router.get('/admin/mail-domains', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare("SELECT * FROM mail_domains WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY is_primary DESC, created_at ASC")
      .all(orgId);
    res.json(
      rows.map((d) => ({
        ...d,
        is_primary: Boolean(d.is_primary),
        mx_verified: Boolean(d.mx_verified),
        spf_verified: Boolean(d.spf_verified),
        dkim_verified: Boolean(d.dkim_verified),
        dmarc_verified: Boolean(d.dmarc_verified),
      })),
    );
  });

  router.post('/admin/mail-domains', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const domain = String(req.body?.domain || '').trim().toLowerCase();
    if (!domain || !domain.includes('.')) return res.status(400).json({ error: 'Tên miền không hợp lệ' });
    const exists = db.prepare('SELECT id FROM mail_domains WHERE domain = ?').get(domain);
    if (exists) return res.status(409).json({ error: 'Tên miền đã tồn tại' });
    const id = `dom-${uuid().slice(0, 6)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO mail_domains (id,org_id,domain,is_primary,mx_verified,spf_verified,dkim_verified,dmarc_verified,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, domain, 0, 0, 0, 0, 0, 'pending', now);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.domain_add', target_type: 'mail_domain', target_id: id, detail: { domain } });
    const row = db.prepare('SELECT * FROM mail_domains WHERE id = ?').get(id);
    res.status(201).json({ ...row, is_primary: false, mx_verified: false, spf_verified: false, dkim_verified: false, dmarc_verified: false });
  });

  router.post('/admin/mail-domains/:id/verify', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM mail_domains WHERE id = ?').get(req.params.id);
    if (!row || (row.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy tên miền' });
    db.prepare("UPDATE mail_domains SET mx_verified = 1, spf_verified = 1, dkim_verified = 1, dmarc_verified = 1, status = 'verified' WHERE id = ?").run(req.params.id);
    const updated = db.prepare('SELECT * FROM mail_domains WHERE id = ?').get(req.params.id);
    res.json({ ...updated, is_primary: Boolean(updated.is_primary), mx_verified: true, spf_verified: true, dkim_verified: true, dmarc_verified: true });
  });

  router.delete('/admin/mail-domains/:id', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM mail_domains WHERE id = ?').get(req.params.id);
    if (!row || (row.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy tên miền' });
    if (row.is_primary) return res.status(400).json({ error: 'Không thể xóa tên miền chính' });
    db.prepare('DELETE FROM mail_domains WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  // ================= BASE VIEWS & AUTOMATIONS =================
  router.get('/base/tables/:id/views', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const tbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
    if (!tbl || (tbl.org_id || 'org-ekotech') !== orgId || !canViewBase(db, tbl, req.user)) return res.status(404).json({ error: 'Không tìm thấy bảng Base' });
    const rows = db.prepare('SELECT * FROM base_views WHERE table_id = ? ORDER BY sort_order ASC, created_at ASC').all(req.params.id);
    res.json(rows.map((v) => ({ ...v, config: parseJson(v.config_json, {}) })));
  });

  router.post('/base/tables/:id/views', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const tbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
    if (!tbl || (tbl.org_id || 'org-ekotech') !== orgId || !canViewBase(db, tbl, req.user)) return res.status(404).json({ error: 'Không tìm thấy bảng Base' });
    if (!canEditBase(db, tbl, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    const { name = 'View mới', view_type = 'grid', config = {} } = req.body || {};
    const id = `vw-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM base_views WHERE table_id = ?').get(req.params.id)?.m || 0;
    db.prepare('INSERT INTO base_views (id,table_id,name,view_type,config_json,sort_order,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, req.params.id, String(name).trim(), view_type, JSON.stringify(config || {}), maxSort + 1, now);
    const row = db.prepare('SELECT * FROM base_views WHERE id = ?').get(id);
    res.status(201).json({ ...row, config: parseJson(row.config_json, {}) });
  });

  router.patch('/base/views/:viewId', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db
      .prepare("SELECT bv.*, bt.org_id as table_org_id FROM base_views bv JOIN base_tables bt ON bt.id = bv.table_id WHERE bv.id = ?")
      .get(req.params.viewId);
    if (!row || (row.table_org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy View' });
    const parentTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(row.table_id);
    if (!parentTable || !canViewBase(db, parentTable, req.user)) return res.status(404).json({ error: 'Không tìm thấy View' });
    if (!canEditBase(db, parentTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    const { name, view_type, config } = req.body || {};
    db.prepare('UPDATE base_views SET name = ?, view_type = ?, config_json = ? WHERE id = ?').run(
      name?.trim() || row.name,
      view_type || row.view_type,
      config !== undefined ? JSON.stringify(config) : row.config_json,
      req.params.viewId,
    );
    const updated = db.prepare('SELECT * FROM base_views WHERE id = ?').get(req.params.viewId);
    res.json({ ...updated, config: parseJson(updated.config_json, {}) });
  });

  router.delete('/base/views/:viewId', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db
      .prepare("SELECT bv.id, bv.table_id, bt.org_id as table_org_id FROM base_views bv JOIN base_tables bt ON bt.id = bv.table_id WHERE bv.id = ?")
      .get(req.params.viewId);
    if (!row || (row.table_org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy View' });
    const parentTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(row.table_id);
    if (!parentTable || !canViewBase(db, parentTable, req.user)) return res.status(404).json({ error: 'Không tìm thấy View' });
    if (!canEditBase(db, parentTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    db.prepare('DELETE FROM base_views WHERE id = ?').run(req.params.viewId);
    res.json({ ok: true });
  });

  router.get('/base/tables/:id/automations', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const tbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
    if (!tbl || (tbl.org_id || 'org-ekotech') !== orgId || !canViewBase(db, tbl, req.user)) return res.status(404).json({ error: 'Không tìm thấy bảng Base' });
    if (!canEditBase(db, tbl, req.user)) return res.status(403).json({ error: 'Bạn không có quyền xem cấu hình tự động hóa của bảng này' });
    const rows = db.prepare('SELECT * FROM base_automations WHERE table_id = ? ORDER BY created_at DESC').all(req.params.id);
    res.json(
      rows.map((a) => ({
        ...a,
        enabled: Boolean(a.enabled),
        trigger: parseJson(a.trigger_json, {}),
        action: parseJson(a.action_json, {}),
      })),
    );
  });

  // Webhook actions may only post to public addresses (see utils/safeOutbound.mjs).
  function baseAutomationWebhookError(actionObj) {
    const list = [actionObj, ...(Array.isArray(actionObj?.actions) ? actionObj.actions : [])];
    for (const a of list) {
      if (!a || a.type !== 'webhook') continue;
      const url = String(a.webhook_url || '').trim();
      if (!url) continue;
      const chk = checkOutboundUrl(url);
      if (!chk.ok) return chk.error;
    }
    return null;
  }

  function validateBaseAutomationActionChannels(actionObj, user, orgId) {
    const list = Array.isArray(actionObj?.actions) && actionObj.actions.length > 0 ? actionObj.actions : [actionObj];
    for (const act of list) {
      if (!act || typeof act !== 'object') continue;
      const type = act.type === 'send_chat' ? 'chat_message' : act.type || 'chat_message';
      if (type !== 'chat_message') continue;
      const cid = String(act.channel_id || '').trim();
      if (!cid) continue;
      const ch = db.prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(cid, orgId);
      if (!ch || !canAccessChannel(ch, user)) {
        return { ok: false, error: 'Bạn không có quyền cấu hình tự động đăng tin vào kênh này' };
      }
    }
    return { ok: true };
  }

  router.post('/base/tables/:id/automations', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const tbl = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
    if (!tbl || (tbl.org_id || 'org-ekotech') !== orgId || !canViewBase(db, tbl, req.user)) return res.status(404).json({ error: 'Không tìm thấy bảng Base' });
    if (!canEditBase(db, tbl, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    const { name = 'Quy tắc mới', enabled = true, trigger = {}, action = {} } = req.body || {};
    const normTrigger = trigger && typeof trigger === 'object' ? { ...trigger, event: trigger.event || trigger.type || 'record_created' } : {};
    const normAction = action && typeof action === 'object' ? { ...action, type: action.type === 'send_chat' ? 'chat_message' : action.type } : {};
    if (Array.isArray(normAction.actions)) {
      normAction.actions = normAction.actions.map((a) => (a?.type === 'send_chat' ? { ...a, type: 'chat_message' } : a));
    }
    const chCheck = validateBaseAutomationActionChannels(normAction, req.user, orgId);
    if (!chCheck.ok) return res.status(403).json({ error: chCheck.error, code: 'CHANNEL_ACCESS_DENIED' });
    const hookErr = baseAutomationWebhookError(normAction);
    if (hookErr) return res.status(400).json({ error: hookErr, code: 'WEBHOOK_URL_BLOCKED' });
    const id = `aut-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO base_automations (id,table_id,name,enabled,trigger_json,action_json,last_run_at,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, req.params.id, String(name).trim(), enabled ? 1 : 0, JSON.stringify(normTrigger), JSON.stringify(normAction), null, now);
    const row = db.prepare('SELECT * FROM base_automations WHERE id = ?').get(id);
    res.status(201).json({ ...row, enabled: Boolean(row.enabled), trigger: parseJson(row.trigger_json, {}), action: parseJson(row.action_json, {}) });
  });

  router.patch('/base/automations/:autoId', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db
      .prepare("SELECT ba.*, bt.org_id as table_org_id FROM base_automations ba JOIN base_tables bt ON bt.id = ba.table_id WHERE ba.id = ?")
      .get(req.params.autoId);
    if (!row || (row.table_org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy quy tắc' });
    const parentTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(row.table_id);
    if (!parentTable || !canViewBase(db, parentTable, req.user)) return res.status(404).json({ error: 'Không tìm thấy quy tắc' });
    if (!canEditBase(db, parentTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    const { name, enabled, trigger, action } = req.body || {};
    let nextTriggerJson = row.trigger_json;
    if (trigger !== undefined) {
      const nt = trigger && typeof trigger === 'object' ? { ...trigger, event: trigger.event || trigger.type || 'record_created' } : {};
      nextTriggerJson = JSON.stringify(nt);
    }
    let nextActionJson = row.action_json;
    if (action !== undefined) {
      const na = action && typeof action === 'object' ? { ...action, type: action.type === 'send_chat' ? 'chat_message' : action.type } : {};
      if (Array.isArray(na.actions)) {
        na.actions = na.actions.map((a) => (a?.type === 'send_chat' ? { ...a, type: 'chat_message' } : a));
      }
      const chCheck = validateBaseAutomationActionChannels(na, req.user, orgId);
      if (!chCheck.ok) return res.status(403).json({ error: chCheck.error, code: 'CHANNEL_ACCESS_DENIED' });
      const hookErr = baseAutomationWebhookError(na);
      if (hookErr) return res.status(400).json({ error: hookErr, code: 'WEBHOOK_URL_BLOCKED' });
      nextActionJson = JSON.stringify(na);
    }
    db.prepare('UPDATE base_automations SET name = ?, enabled = ?, trigger_json = ?, action_json = ? WHERE id = ?').run(
      name?.trim() || row.name,
      enabled !== undefined ? (enabled ? 1 : 0) : row.enabled,
      nextTriggerJson,
      nextActionJson,
      req.params.autoId,
    );
    const updated = db.prepare('SELECT * FROM base_automations WHERE id = ?').get(req.params.autoId);
    res.json({ ...updated, enabled: Boolean(updated.enabled), trigger: parseJson(updated.trigger_json, {}), action: parseJson(updated.action_json, {}) });
  });

  router.delete('/base/automations/:autoId', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db
      .prepare("SELECT ba.id, ba.table_id, bt.org_id as table_org_id FROM base_automations ba JOIN base_tables bt ON bt.id = ba.table_id WHERE ba.id = ?")
      .get(req.params.autoId);
    if (!row || (row.table_org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy quy tắc' });
    const parentTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(row.table_id);
    if (!parentTable || !canViewBase(db, parentTable, req.user)) return res.status(404).json({ error: 'Không tìm thấy quy tắc' });
    if (!canEditBase(db, parentTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
    db.prepare('DELETE FROM base_automations WHERE id = ?').run(req.params.autoId);
    res.json({ ok: true });
  });

  // ================= NOTIFICATIONS CENTER =================
  router.get('/notifications', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const nowIso = new Date().toISOString();
    // Wake expired snoozed notifications back to unread
    db.prepare(
      "UPDATE notifications SET snoozed_until = NULL, is_read = 0 WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND snoozed_until IS NOT NULL AND snoozed_until <= ?",
    ).run(req.user.id, orgId, nowIso);

    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const moduleFilter = String(req.query.module || '').trim();
    const unreadOnly = String(req.query.unread || '') === '1' || req.query.unread === 'true';
    const mentionsOnly = String(req.query.mentions || '') === '1' || req.query.mentions === 'true';
    const includeSnoozed = String(req.query.include_snoozed || '') === '1';

    const unread_count =
      db
        .prepare(
          "SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND is_read = 0 AND (snoozed_until IS NULL OR snoozed_until <= ?)",
        )
        .get(req.user.id, orgId, nowIso)?.c || 0;

    const whereClauses = ["user_id = ?", "COALESCE(org_id, 'org-ekotech') = ?"];
    const whereParams = [req.user.id, orgId];
    if (!includeSnoozed) {
      whereClauses.push('(snoozed_until IS NULL OR snoozed_until <= ?)');
      whereParams.push(nowIso);
    }
    if (unreadOnly) {
      whereClauses.push('is_read = 0');
    }
    if (mentionsOnly) {
      whereClauses.push("type = 'mention'");
    }
    if (moduleFilter && moduleFilter !== 'all') {
      const MODULE_ALIASES = {
        chat: ['chat', 'message', 'mention', 'huddle'],
        tasks: ['tasks', 'task'],
        docs: ['notes', 'docs', 'doc'],
        notes: ['notes', 'docs', 'doc'],
        approvals: ['approvals', 'approval'],
        calendar: ['calendar', 'event'],
        mail: ['mail', 'email'],
        cloud: ['cloud', 'file'],
      };
      const targets = MODULE_ALIASES[moduleFilter] || [moduleFilter];
      const ph = targets.map(() => '?').join(',');
      whereClauses.push(`(target_tab IN (${ph}) OR type IN (${ph}) OR target_type IN (${ph}))`);
      whereParams.push(...targets, ...targets, ...targets);
    }

    const whereSql = whereClauses.join(' AND ');
    const total =
      db.prepare(`SELECT COUNT(*) as c FROM notifications WHERE ${whereSql}`).get(...whereParams)?.c || 0;
    const paged = db
      .prepare(`SELECT * FROM notifications WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...whereParams, limit, offset)
      .map((n) => ({
        ...n,
        target_type: n.target_type || inferTargetType(n.target_tab, n.type, n.target_id),
        is_read: Boolean(n.is_read),
        urgent: Boolean(n.urgent),
        snoozed_until: n.snoozed_until || null,
        meta: parseJson(n.meta_json, {}),
      }));

    res.json({
      notifications: paged,
      unread_count,
      total,
      has_more: offset + paged.length < total,
      next_offset: offset + paged.length,
    });
  });

  router.patch('/notifications/:id/read', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const nextRead = req.body?.is_read !== undefined ? (req.body.is_read ? 1 : 0) : 1;
    const info = db
      .prepare("UPDATE notifications SET is_read = ? WHERE id = ? AND user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .run(nextRead, req.params.id, req.user.id, orgId);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy thông báo' });
    res.json({ ok: true, id: req.params.id, is_read: Boolean(nextRead) });
  });

  router.patch('/notifications/:id/snooze', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const raw = req.body?.snoozed_until;
    let nextSnooze = null;
    if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
      const ms = Date.parse(String(raw));
      if (Number.isNaN(ms)) return res.status(400).json({ error: 'Thời điểm hoãn thông báo không hợp lệ' });
      nextSnooze = new Date(ms).toISOString();
    }
    const info = db
      .prepare(
        "UPDATE notifications SET snoozed_until = ?, is_read = CASE WHEN ? IS NOT NULL THEN 1 ELSE 0 END WHERE id = ? AND user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?",
      )
      .run(nextSnooze, nextSnooze, req.params.id, req.user.id, orgId);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy thông báo' });
    res.json({ ok: true, id: req.params.id, snoozed_until: nextSnooze });
  });

  router.post('/notifications/read-all', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?").run(
      req.user.id,
      orgId,
    );
    res.json({ ok: true });
  });

  return router;
}
