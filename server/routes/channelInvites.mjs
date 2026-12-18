// Invite links and join requests for group channels (Telegram/Discord style).
//
// A manager (group owner/admin, or company admin) makes a link with an optional
// expiry, use limit and "needs approval" flag. Anyone in the same company who
// opens it either joins at once or leaves a request that a manager approves.
// Links never reach outside the company: a channel only shows to people in its
// org, so joining from another company would give a membership nobody can use.
import express from 'express';
import crypto from 'node:crypto';
import { v4 as uuid } from 'uuid';
import { requireAuth, writeAudit } from '../auth.mjs';
import { createNotification } from './enterprise.mjs';

const MAX_ACTIVE_INVITES = 50;
const MAX_INVITE_DAYS = 365;

export function newInviteCode() {
  return crypto.randomBytes(9).toString('base64url');
}

export function inviteState(inv, now = Date.now()) {
  if (!inv) return 'missing';
  if (inv.revoked_at) return 'revoked';
  if (inv.expires_at && Date.parse(inv.expires_at) <= now) return 'expired';
  if (inv.max_uses != null && inv.use_count >= inv.max_uses) return 'used_up';
  return 'valid';
}

export function createChannelInvitesRouter({
  db,
  broadcast,
  insertSystemMessage,
  loadChannelInReach,
  channelRoleOf,
  isOrgAdminForChannel,
  isOrgMemberUser,
}) {
  const router = express.Router();

  const canManage = (req, ch) => isOrgAdminForChannel(req, ch) || ['owner', 'admin'].includes(channelRoleOf(ch.id, req.user.id));
  const isGroupChannel = (ch) => ch.type !== 'dm' && (ch.org_id || 'org-ekotech') !== 'personal';
  const managerIds = (ch) => {
    const ids = db.prepare("SELECT user_id FROM channel_members WHERE channel_id = ? AND member_role IN ('owner','admin')").all(ch.id).map((r) => r.user_id);
    return [...new Set(ids)];
  };
  const serializeInvite = (inv) => ({
    code: inv.code,
    channel_id: inv.channel_id,
    label: inv.label || '',
    requires_approval: Boolean(inv.requires_approval),
    max_uses: inv.max_uses,
    use_count: inv.use_count,
    expires_at: inv.expires_at,
    revoked_at: inv.revoked_at,
    created_by: inv.created_by,
    created_by_name: db.prepare('SELECT name FROM users WHERE id = ?').get(inv.created_by)?.name || '',
    created_at: inv.created_at,
    state: inviteState(inv),
  });
  const announce = (ch, event, extra = {}) => {
    broadcast(event, { id: ch.id, channel_id: ch.id, org_id: ch.org_id }, null, { orgId: ch.org_id, ...extra });
  };
  const addMember = (ch, userId) => {
    db.prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)')
      .run(ch.id, userId, 'member', 0, 0, new Date().toISOString());
  };
  // Who may hold a membership here: someone in the channel's company, and a
  // guest only for a guest channel (canAccessChannel hides other kinds from guests).
  const eligibility = (ch, user) => {
    if (!isOrgMemberUser(ch.org_id || 'org-ekotech', user.id)) return { ok: false, status: 403, code: 'INVITE_OTHER_ORG', error: 'Link mời này chỉ dành cho thành viên của công ty sở hữu nhóm' };
    if (user.role_key === 'guest' && ch.visibility !== 'guest') return { ok: false, status: 403, code: 'INVITE_GUEST', error: 'Tài khoản Guest chỉ vào được nhóm dành cho khách' };
    return { ok: true };
  };

  // ---- Manage links ----
  router.get('/channels/:id/invites', requireAuth, (req, res) => {
    const ch = loadChannelInReach(req, req.params.id);
    if (!ch || !isGroupChannel(ch)) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    if (!canManage(req, ch)) return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc quản trị mới xem được link mời' });
    const rows = db.prepare('SELECT * FROM channel_invites WHERE channel_id = ? ORDER BY created_at DESC LIMIT 200').all(ch.id);
    res.json(rows.map(serializeInvite));
  });

  router.post('/channels/:id/invites', requireAuth, (req, res) => {
    const ch = loadChannelInReach(req, req.params.id);
    if (!ch || !isGroupChannel(ch)) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    if (!canManage(req, ch)) return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc quản trị mới tạo được link mời' });
    const b = req.body || {};
    let expiresAt = null;
    if (b.expires_in_hours != null && b.expires_in_hours !== '') {
      const h = Number(b.expires_in_hours);
      if (!Number.isFinite(h) || h <= 0 || h > MAX_INVITE_DAYS * 24) return res.status(400).json({ error: `Hạn dùng phải từ 1 giờ đến ${MAX_INVITE_DAYS} ngày` });
      expiresAt = new Date(Date.now() + h * 3600 * 1000).toISOString();
    }
    let maxUses = null;
    if (b.max_uses != null && b.max_uses !== '') {
      const n = Number(b.max_uses);
      if (!Number.isInteger(n) || n < 1 || n > 10000) return res.status(400).json({ error: 'Số lượt dùng phải từ 1 đến 10000' });
      maxUses = n;
    }
    const label = String(b.label || '').trim().slice(0, 80);
    const active = db.prepare('SELECT * FROM channel_invites WHERE channel_id = ? AND revoked_at IS NULL').all(ch.id).filter((i) => inviteState(i) === 'valid').length;
    if (active >= MAX_ACTIVE_INVITES) return res.status(400).json({ error: `Nhóm đã có ${MAX_ACTIVE_INVITES} link mời đang dùng, hãy thu hồi bớt` });
    const code = newInviteCode();
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO channel_invites (code,channel_id,org_id,created_by,label,requires_approval,max_uses,use_count,expires_at,revoked_at,created_at) VALUES (?,?,?,?,?,?,?,0,?,NULL,?)',
    ).run(code, ch.id, ch.org_id || 'org-ekotech', req.user.id, label, b.requires_approval ? 1 : 0, maxUses, expiresAt, now);
    writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id, action: 'channel.invite_create', target_type: 'channel', target_id: ch.id, detail: { requires_approval: Boolean(b.requires_approval), max_uses: maxUses, expires_at: expiresAt } });
    res.status(201).json(serializeInvite(db.prepare('SELECT * FROM channel_invites WHERE code = ?').get(code)));
  });

  router.delete('/channels/:id/invites/:code', requireAuth, (req, res) => {
    const ch = loadChannelInReach(req, req.params.id);
    if (!ch || !isGroupChannel(ch)) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    if (!canManage(req, ch)) return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc quản trị mới thu hồi được link mời' });
    const inv = db.prepare('SELECT * FROM channel_invites WHERE code = ? AND channel_id = ?').get(req.params.code, ch.id);
    if (!inv) return res.status(404).json({ error: 'Không tìm thấy link mời' });
    if (!inv.revoked_at) {
      db.prepare('UPDATE channel_invites SET revoked_at = ? WHERE code = ?').run(new Date().toISOString(), inv.code);
      writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id, action: 'channel.invite_revoke', target_type: 'channel', target_id: ch.id, detail: { code: inv.code } });
    }
    res.json(serializeInvite(db.prepare('SELECT * FROM channel_invites WHERE code = ?').get(inv.code)));
  });

  // ---- Use a link ----
  const loadInvite = (code) => {
    const inv = db.prepare('SELECT * FROM channel_invites WHERE code = ?').get(String(code || ''));
    if (!inv) return { inv: null, ch: null };
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(inv.channel_id);
    return { inv, ch: ch && isGroupChannel(ch) ? ch : null };
  };

  router.get('/invites/:code', requireAuth, (req, res) => {
    const { inv, ch } = loadInvite(req.params.code);
    if (!inv || !ch) return res.status(404).json({ error: 'Link mời không tồn tại', code: 'INVITE_MISSING' });
    const elig = eligibility(ch, req.user);
    if (!elig.ok) return res.status(elig.status).json({ error: elig.error, code: elig.code });
    const state = inviteState(inv);
    const alreadyMember = Boolean(db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, req.user.id));
    const pending = db.prepare("SELECT id FROM channel_join_requests WHERE channel_id = ? AND user_id = ? AND status = 'pending'").get(ch.id, req.user.id);
    const org = db.prepare('SELECT id, name FROM organizations WHERE id = ?').get(ch.org_id || 'org-ekotech');
    res.json({
      state,
      requires_approval: Boolean(inv.requires_approval),
      already_member: alreadyMember,
      pending_request: Boolean(pending),
      needs_org_switch: (req.user.active_org_id || 'org-ekotech') !== (ch.org_id || 'org-ekotech'),
      org: org ? { id: org.id, name: org.name } : { id: ch.org_id, name: '' },
      channel: {
        id: ch.id,
        name: ch.name,
        description: state === 'valid' ? ch.description || '' : '',
        visibility: ch.visibility,
        member_count: db.prepare('SELECT COUNT(*) AS c FROM channel_members WHERE channel_id = ?').get(ch.id).c,
      },
    });
  });

  router.post('/invites/:code/join', requireAuth, (req, res) => {
    const { inv, ch } = loadInvite(req.params.code);
    if (!inv || !ch) return res.status(404).json({ error: 'Link mời không tồn tại', code: 'INVITE_MISSING' });
    const elig = eligibility(ch, req.user);
    if (!elig.ok) return res.status(elig.status).json({ error: elig.error, code: elig.code });
    const needsSwitch = (req.user.active_org_id || 'org-ekotech') !== (ch.org_id || 'org-ekotech');
    if (db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, req.user.id)) {
      return res.json({ status: 'member', channel_id: ch.id, needs_org_switch: needsSwitch });
    }
    const state = inviteState(inv);
    if (state !== 'valid') {
      const msg = { revoked: 'Link mời đã bị thu hồi', expired: 'Link mời đã hết hạn', used_up: 'Link mời đã hết lượt dùng' }[state];
      return res.status(410).json({ error: msg, code: `INVITE_${state.toUpperCase()}` });
    }
    const now = new Date().toISOString();
    if (inv.requires_approval) {
      const pending = db.prepare("SELECT id FROM channel_join_requests WHERE channel_id = ? AND user_id = ? AND status = 'pending'").get(ch.id, req.user.id);
      if (pending) return res.json({ status: 'pending', request_id: pending.id, channel_id: ch.id });
      const id = `jr-${uuid().slice(0, 8)}`;
      const note = String(req.body?.note || '').trim().slice(0, 300);
      db.prepare('INSERT INTO channel_join_requests (id,channel_id,user_id,invite_code,note,status,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, ch.id, req.user.id, inv.code, note, 'pending', now);
      for (const uid of managerIds(ch)) {
        createNotification(db, broadcast, {
          user_id: uid,
          org_id: ch.org_id,
          type: 'info',
          title: `${req.user.name} xin vào nhóm ${ch.name}`,
          body: note || 'Mở cài đặt nhóm để duyệt hoặc từ chối.',
          target_tab: 'chat',
          target_type: 'channel',
          target_id: ch.id,
        });
      }
      announce(ch, 'channel:join_requests_updated');
      return res.status(202).json({ status: 'pending', request_id: id, channel_id: ch.id });
    }
    // Claim one use atomically so two people can't both take the last one.
    const claimed = db.prepare(
      'UPDATE channel_invites SET use_count = use_count + 1 WHERE code = ? AND revoked_at IS NULL AND (max_uses IS NULL OR use_count < max_uses) AND (expires_at IS NULL OR expires_at > ?)',
    ).run(inv.code, now);
    if (!claimed.changes) return res.status(410).json({ error: 'Link mời vừa hết lượt dùng', code: 'INVITE_USED_UP' });
    addMember(ch, req.user.id);
    insertSystemMessage(ch.id, `${req.user.name} đã tham gia nhóm qua link mời`);
    writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id, action: 'channel.invite_join', target_type: 'channel', target_id: ch.id, detail: { code: inv.code } });
    announce(ch, 'channel:updated', { alsoUserIds: [req.user.id] });
    res.json({ status: 'joined', channel_id: ch.id, needs_org_switch: needsSwitch });
  });

  // ---- Join requests ----
  router.get('/channels/:id/join-requests', requireAuth, (req, res) => {
    const ch = loadChannelInReach(req, req.params.id);
    if (!ch || !isGroupChannel(ch)) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    if (!canManage(req, ch)) return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc quản trị mới xem được yêu cầu tham gia' });
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const rows = db.prepare(
      `SELECT jr.*, u.name, u.email, u.avatar_initials, u.avatar_color FROM channel_join_requests jr JOIN users u ON u.id = jr.user_id
       WHERE jr.channel_id = ? AND jr.status = ? ORDER BY jr.created_at DESC LIMIT 200`,
    ).all(ch.id, status);
    res.json(rows.map((r) => ({
      id: r.id, user_id: r.user_id, name: r.name, email: r.email, avatar_initials: r.avatar_initials, avatar_color: r.avatar_color,
      note: r.note, status: r.status, created_at: r.created_at, decided_at: r.decided_at,
    })));
  });

  router.post('/channels/:id/join-requests/:reqId/:action', requireAuth, (req, res) => {
    const action = req.params.action;
    if (!['approve', 'reject'].includes(action)) return res.status(404).json({ error: 'Không tìm thấy' });
    const ch = loadChannelInReach(req, req.params.id);
    if (!ch || !isGroupChannel(ch)) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
    if (!canManage(req, ch)) return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc quản trị mới duyệt được yêu cầu' });
    const jr = db.prepare('SELECT * FROM channel_join_requests WHERE id = ? AND channel_id = ?').get(req.params.reqId, ch.id);
    if (!jr) return res.status(404).json({ error: 'Không tìm thấy yêu cầu' });
    if (jr.status !== 'pending') return res.status(409).json({ error: 'Yêu cầu này đã được xử lý' });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(jr.user_id);
    const now = new Date().toISOString();
    if (action === 'approve') {
      // Re-check: they may have left the company since asking.
      const elig = user ? eligibility(ch, user) : { ok: false, status: 409, error: 'Người dùng không còn tồn tại' };
      if (!elig.ok) return res.status(409).json({ error: elig.error, code: elig.code });
      addMember(ch, user.id);
      if (jr.invite_code) db.prepare('UPDATE channel_invites SET use_count = use_count + 1 WHERE code = ?').run(jr.invite_code);
      insertSystemMessage(ch.id, `${req.user.name} đã duyệt ${user.name} vào nhóm`);
    }
    db.prepare('UPDATE channel_join_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?')
      .run(action === 'approve' ? 'approved' : 'rejected', req.user.id, now, jr.id);
    writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id, action: `channel.join_${action}`, target_type: 'channel', target_id: ch.id, detail: { user_id: jr.user_id } });
    if (user) {
      createNotification(db, broadcast, {
        user_id: user.id,
        org_id: ch.org_id,
        type: action === 'approve' ? 'success' : 'info',
        title: action === 'approve' ? `Bạn đã được duyệt vào nhóm ${ch.name}` : `Yêu cầu vào nhóm ${ch.name} chưa được duyệt`,
        body: '',
        target_tab: 'chat',
        target_type: 'channel',
        target_id: action === 'approve' ? ch.id : null,
      });
    }
    announce(ch, 'channel:join_requests_updated');
    if (action === 'approve') announce(ch, 'channel:updated', { alsoUserIds: [jr.user_id] });
    res.json({ ok: true, status: action === 'approve' ? 'approved' : 'rejected' });
  });

  // Let a requester take back their own pending request.
  router.delete('/channels/:id/join-requests/mine', requireAuth, (req, res) => {
    const r = db.prepare("UPDATE channel_join_requests SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE channel_id = ? AND user_id = ? AND status = 'pending'")
      .run(req.user.id, new Date().toISOString(), req.params.id, req.user.id);
    res.json({ ok: true, cancelled: r.changes });
  });

  return router;
}

