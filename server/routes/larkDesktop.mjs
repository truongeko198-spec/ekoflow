import express from 'express';
import { v4 as uuid } from 'uuid';
import { canAccessChannel, serializeEmail, toVnDateParts } from '../db.mjs';
import { getUserOrgId, requireAuth, requireNonGuest, sanitizeUser } from '../auth.mjs';

const VALID_TAB_TYPES = ['doc', 'sheet', 'base', 'link'];

export function maybeTriggerOooAutoReply(db, broadcast, { recipientUser, senderEmail, senderName, originalEmail, orgId }) {
  try {
    if (!recipientUser?.id || !senderEmail || !originalEmail) return null;
    if (String(originalEmail.subject || '').startsWith('[Tự động]')) return null;

    const fullRecipient =
      db.prepare('SELECT id, email, name, active_org_id FROM users WHERE id = ?').get(recipientUser.id) || recipientUser;

    const ooo = db.prepare('SELECT * FROM mail_ooo_settings WHERE user_id = ?').get(fullRecipient.id);
    if (!ooo || !ooo.enabled) return null;

    const today = toVnDateParts(new Date().toISOString()).workDate;
    if (ooo.start_date && today < ooo.start_date) return null;
    if (ooo.end_date && today > ooo.end_date) return null;

    const senderUser = db
      .prepare('SELECT * FROM users WHERE lower(email) = ? AND active = 1')
      .get(String(senderEmail).trim().toLowerCase());
    if (!senderUser || senderUser.id === fullRecipient.id) return null;

    const autoId = `mail-ooo-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const subject = `[Tự động] ${ooo.subject || 'Hiện tôi đang vắng mặt'}`;
    const bodyHtml =
      ooo.message_html ||
      `<p>Xin chào ${senderName || senderUser.name},</p><p>Hiện tại tôi đang vắng mặt và sẽ phản hồi ngay khi quay lại làm việc.</p>`;
    const bodyPlain = bodyHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const snippet = bodyPlain.slice(0, 140);
    const tid = originalEmail.thread_id || originalEmail.id;

    db.prepare(
      `INSERT INTO emails
       (id, org_id, thread_id, folder, separate_send, read_receipt, sender_account_id, from_email, from_name, to_emails_json, cc_emails_json, bcc_emails_json, subject, body, body_html, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, message_id, in_reply_to, references_header, direction, delivery_status, owner_user_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      autoId,
      orgId || fullRecipient.active_org_id || 'org-ekotech',
      tid,
      'inbox',
      0,
      0,
      null,
      fullRecipient.email,
      fullRecipient.name || fullRecipient.email,
      JSON.stringify([senderUser.email]),
      '[]',
      '[]',
      subject,
      bodyPlain,
      bodyHtml,
      snippet,
      JSON.stringify(['Tự động']),
      '[]',
      0,
      0,
      'normal',
      `<${autoId}@ekoflow.local>`,
      originalEmail.message_id || null,
      originalEmail.message_id || null,
      'internal',
      'delivered',
      senderUser.id,
      now,
    );

    const row = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(autoId));
    broadcast('mail:created', row, null, {
      orgId: row?.org_id || senderUser?.active_org_id || 'org-ekotech',
      userId: senderUser.id,
    });
    return row;
  } catch {
    return null;
  }
}

export function createLarkDesktopRouter({ db, broadcast }) {
  const router = express.Router();

  // ================= 1. CHAT CUSTOM PINNED TABS =================
  router.get('/channels/:id/tabs', requireAuth, (req, res) => {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    if (!ch || !canAccessChannel(ch, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy kênh' });
    }
    const tabs = db
      .prepare('SELECT * FROM channel_tabs WHERE channel_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(ch.id);
    res.json({ tabs });
  });

  router.post('/channels/:id/tabs', requireNonGuest, (req, res) => {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    if (!ch || !canAccessChannel(ch, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy kênh' });
    }
    const { title, tab_type = 'link', target_id = null, url = '' } = req.body || {};
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle || cleanTitle.length > 60) {
      return res.status(400).json({ error: 'Tên tab phải từ 1 đến 60 ký tự' });
    }
    const cleanType = VALID_TAB_TYPES.includes(tab_type) ? tab_type : 'link';
    const cleanUrl = String(url || '').trim();
    if (cleanType === 'link' && cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      return res.status(400).json({ error: 'Liên kết tab phải bắt đầu bằng http:// hoặc https://' });
    }

    const id = `ctab-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const orgId = ch.org_id || getUserOrgId(req);
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM channel_tabs WHERE channel_id = ?').get(ch.id)?.m || 0;

    db.prepare(
      'INSERT INTO channel_tabs (id, org_id, channel_id, title, tab_type, target_id, url, created_by, sort_order, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, ch.id, cleanTitle, cleanType, target_id ? String(target_id) : null, cleanUrl || null, req.user.id, maxOrder + 1, now);

    const created = db.prepare('SELECT * FROM channel_tabs WHERE id = ?').get(id);
    broadcast('channel:tabs_updated', { channel_id: ch.id }, null, { orgId: ch.org_id || orgId });
    res.status(201).json(created);
  });

  router.delete('/channels/:id/tabs/:tabId', requireNonGuest, (req, res) => {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    if (!ch || !canAccessChannel(ch, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy kênh' });
    }
    const existing = db.prepare('SELECT * FROM channel_tabs WHERE id = ? AND channel_id = ?').get(req.params.tabId, ch.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tab đã ghim' });
    db.prepare('DELETE FROM channel_tabs WHERE id = ?').run(existing.id);
    broadcast('channel:tabs_updated', { channel_id: ch.id }, null, { orgId: ch.org_id || req.user?.active_org_id || 'org-ekotech' });
    res.json({ ok: true });
  });

  // ================= 2. UNIFIED FAVORITES / SAVED COLLECTION =================
  router.get('/favorites', requireAuth, (req, res) => {
    const typeFilter = String(req.query?.type || '').trim();
    const q = String(req.query?.q || '').trim().toLowerCase();

    let rows = db
      .prepare('SELECT * FROM user_favorites WHERE user_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(req.user.id);

    if (typeFilter && typeFilter !== 'all') {
      rows = rows.filter((r) => r.item_type === typeFilter);
    }
    if (q) {
      rows = rows.filter(
        (r) =>
          String(r.title || '').toLowerCase().includes(q) ||
          String(r.preview || '').toLowerCase().includes(q) ||
          String(r.source_label || '').toLowerCase().includes(q),
      );
    }
    res.json({ favorites: rows });
  });

  router.post('/favorites', requireAuth, (req, res) => {
    const {
      item_type = 'message',
      item_id,
      title,
      preview = '',
      source_label = '',
      target_tab = 'chat',
    } = req.body || {};

    const cleanItemId = String(item_id || '').trim();
    const cleanTitle = String(title || '').trim();
    if (!cleanItemId || !cleanTitle) {
      return res.status(400).json({ error: 'Thiếu item_id hoặc title để lưu mục yêu thích' });
    }

    const cleanType = ['message', 'email', 'doc', 'file'].includes(item_type) ? item_type : 'message';
    const existing = db
      .prepare('SELECT * FROM user_favorites WHERE user_id = ? AND item_type = ? AND item_id = ?')
      .get(req.user.id, cleanType, cleanItemId);
    if (existing) {
      return res.status(201).json(existing);
    }

    const id = `fav-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const orgId = getUserOrgId(req);

    db.prepare(
      `INSERT INTO user_favorites (id, org_id, user_id, item_type, item_id, title, preview, source_label, target_tab, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      req.user.id,
      cleanType,
      cleanItemId,
      cleanTitle.slice(0, 160),
      String(preview || '').slice(0, 400),
      String(source_label || '').slice(0, 80),
      String(target_tab || 'chat'),
      now,
    );

    const created = db.prepare('SELECT * FROM user_favorites WHERE id = ?').get(id);
    res.status(201).json(created);
  });

  router.delete('/favorites/:id', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM user_favorites WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mục đã lưu' });
    db.prepare('DELETE FROM user_favorites WHERE id = ? AND user_id = ?').run(row.id, req.user.id);
    res.json({ ok: true });
  });

  // ================= 3. MAIL OUT-OF-OFFICE AUTO-REPLY =================
  router.get('/mail/ooo', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM mail_ooo_settings WHERE user_id = ?').get(req.user.id);
    if (!row) {
      return res.json({
        user_id: req.user.id,
        enabled: false,
        start_date: '',
        end_date: '',
        subject: 'Phản hồi tự động: Hiện tôi đang vắng mặt',
        message_html: '<p>Cảm ơn bạn đã liên hệ. Hiện tại tôi đang vắng mặt và sẽ phản hồi ngay khi quay lại.</p>',
        updated_at: new Date().toISOString(),
      });
    }
    res.json({
      ...row,
      enabled: Boolean(row.enabled),
    });
  });

  router.put('/mail/ooo', requireAuth, (req, res) => {
    const {
      enabled = false,
      start_date = '',
      end_date = '',
      subject = 'Phản hồi tự động: Hiện tôi đang vắng mặt',
      message_html = '',
    } = req.body || {};
    const orgId = getUserOrgId(req);
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO mail_ooo_settings (user_id, org_id, enabled, start_date, end_date, subject, message_html, updated_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET
         org_id = excluded.org_id,
         enabled = excluded.enabled,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         subject = excluded.subject,
         message_html = excluded.message_html,
         updated_at = excluded.updated_at`,
    ).run(
      req.user.id,
      orgId,
      enabled ? 1 : 0,
      String(start_date || '').trim().slice(0, 20),
      String(end_date || '').trim().slice(0, 20),
      String(subject || 'Phản hồi tự động: Hiện tôi đang vắng mặt').trim().slice(0, 200),
      String(message_html || '').trim(),
      now,
    );

    const saved = db.prepare('SELECT * FROM mail_ooo_settings WHERE user_id = ?').get(req.user.id);
    res.json({ ...saved, enabled: Boolean(saved.enabled) });
  });

  // ================= 4. TIMED STATUS & DO NOT DISTURB =================
  router.patch('/presence', requireAuth, (req, res) => {
    const current = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!current) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

    const { status_emoji, status_text, status_duration_minutes, dnd_minutes, clear_dnd } = req.body || {};
    const nextEmoji = status_emoji !== undefined ? String(status_emoji).slice(0, 12) : current.vibe_emoji;
    const nextText = status_text !== undefined ? String(status_text).trim().slice(0, 80) : current.vibe_text;

    let nextStatusExpires = current.status_expires_at || null;
    if (status_duration_minutes !== undefined) {
      const mins = Number(status_duration_minutes);
      nextStatusExpires = mins > 0 ? new Date(Date.now() + mins * 60_000).toISOString() : null;
    }

    let nextDndUntil = current.dnd_until || null;
    if (clear_dnd) {
      nextDndUntil = null;
    } else if (dnd_minutes !== undefined) {
      const dMins = Number(dnd_minutes);
      nextDndUntil = dMins > 0 ? new Date(Date.now() + dMins * 60_000).toISOString() : null;
    }

    db.prepare('UPDATE users SET vibe_emoji = ?, vibe_text = ?, status_expires_at = ?, dnd_until = ? WHERE id = ?').run(
      nextEmoji,
      nextText,
      nextStatusExpires,
      nextDndUntil,
      req.user.id,
    );

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id));
    broadcast('user:updated', updated, null, { orgId: updated?.active_org_id || req.user?.active_org_id || 'org-ekotech' });
    res.json(updated);
  });

  // ================= 5. NETWORK & SYSTEM DIAGNOSTICS =================
  router.get('/diagnostics', requireAuth, (req, res) => {
    let dbOk = false;
    try {
      const ping = db.prepare('SELECT 1 as ok').get();
      dbOk = ping?.ok === 1;
    } catch {
      dbOk = false;
    }
    const pushCount = db.prepare('SELECT COUNT(*) as c FROM push_subscriptions WHERE user_id = ?').get(req.user.id)?.c || 0;
    const sessionCount = db.prepare('SELECT COUNT(*) as c FROM sessions WHERE user_id = ?').get(req.user.id)?.c || 0;
    const uRow = db.prepare('SELECT dnd_until FROM users WHERE id = ?').get(req.user.id);
    const timedDndActive = Boolean(uRow?.dnd_until && new Date(uRow.dnd_until).getTime() > Date.now());

    res.json({
      ok: dbOk,
      server_time: new Date().toISOString(),
      db_ok: dbOk,
      org_id: getUserOrgId(req),
      push_subscriptions: pushCount,
      active_sessions: sessionCount,
      dnd_active: timedDndActive,
      dnd_until: uRow?.dnd_until || null,
      tenant_isolated: true,
    });
  });

  return router;
}
