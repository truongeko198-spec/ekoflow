import express from 'express';
import { v4 as uuid } from 'uuid';
import { canAccessChannel, enrichMessageForUser, parseJson, serializeMessageForBroadcast } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { isChannelGroupAdmin, requireChannelAccess } from '../utils/guards.mjs';

const DING_WINDOW_MS = 60 * 60 * 1000;
const DING_MAX_PER_HOUR = 5;

function publicAuthor(db, userId, isAnon) {
  if (isAnon) {
    return {
      id: 'anon',
      name: 'Đồng nghiệp ẩn danh',
      avatar_initials: '?',
      avatar_color: '#64748B',
      role: 'Ẩn danh',
    };
  }
  const u = db.prepare('SELECT id, name, avatar_initials, avatar_color, role FROM users WHERE id = ?').get(userId);
  return u || { id: userId, name: userId, avatar_initials: 'EK', avatar_color: '#0052FF', role: '' };
}

export function createLarkPowerRouter({ db, broadcast, createNotification }) {
  const router = express.Router();
  const dingHistoryByUser = new Map();

  // ================= 1. EKOMOMENTS (Company Social Feed) =================
  router.get('/moments', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const cat = String(req.query?.category || '').trim();
    const q = String(req.query?.q || '').trim().toLowerCase();

    let rows = db
      .prepare('SELECT * FROM moments_posts WHERE org_id = ? ORDER BY is_pinned DESC, created_at DESC LIMIT 80')
      .all(orgId);

    if (cat && cat !== 'all') {
      rows = rows.filter((r) => r.category === cat);
    }
    if (q) {
      rows = rows.filter((r) => String(r.content || '').toLowerCase().includes(q));
    }

    const posts = rows.map((p) => {
      const comments = db
        .prepare('SELECT * FROM moments_comments WHERE post_id = ? ORDER BY created_at ASC')
        .all(p.id)
        .map((c) => ({
          id: c.id,
          post_id: c.post_id,
          content: c.content,
          is_anonymous: Boolean(c.is_anonymous),
          created_at: c.created_at,
          author: publicAuthor(db, c.author_id, Boolean(c.is_anonymous)),
          is_mine: c.author_id === req.user.id,
        }));

      return {
        id: p.id,
        org_id: p.org_id,
        category: p.category,
        content: p.content,
        image_url: p.image_url || null,
        is_anonymous: Boolean(p.is_anonymous),
        is_pinned: Boolean(p.is_pinned),
        reactions: parseJson(p.reactions_json, {}),
        created_at: p.created_at,
        author: publicAuthor(db, p.author_id, Boolean(p.is_anonymous)),
        is_mine: p.author_id === req.user.id,
        comments,
      };
    });

    res.json({ posts });
  });

  router.post('/moments', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const { category = 'culture', content, image_url = null, is_anonymous = false } = req.body || {};
    const cleanContent = String(content || '').trim();
    if (!cleanContent) return res.status(400).json({ error: 'Nội dung bài đăng không được trống' });

    const validCat = ['announcement', 'culture', 'praise', 'qa'].includes(category) ? category : 'culture';
    const id = `mom-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();

    db.prepare(
      'INSERT INTO moments_posts (id, org_id, author_id, category, content, image_url, is_anonymous, is_pinned, reactions_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, req.user.id, validCat, cleanContent.slice(0, 4000), image_url || null, is_anonymous ? 1 : 0, 0, '{}', now);

    broadcast('moments:updated', { org_id: orgId }, null, { orgId });
    const row = db.prepare('SELECT * FROM moments_posts WHERE id = ?').get(id);
    res.status(201).json({
      id: row.id,
      org_id: row.org_id,
      category: row.category,
      content: row.content,
      image_url: row.image_url || null,
      is_anonymous: Boolean(row.is_anonymous),
      is_pinned: Boolean(row.is_pinned),
      reactions: {},
      created_at: row.created_at,
      author: publicAuthor(db, row.author_id, Boolean(row.is_anonymous)),
      is_mine: true,
      comments: [],
    });
  });

  router.patch('/moments/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM moments_posts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    if (row.author_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Chỉ tác giả hoặc Quản trị viên mới được chỉnh sửa bài viết' });
    }
    const b = req.body || {};
    const nextContent = b.content !== undefined ? String(b.content || '').trim() : row.content;
    if (!nextContent) return res.status(400).json({ error: 'Nội dung bài viết không được trống' });
    const nextCat = ['announcement', 'culture', 'praise', 'qa'].includes(b.category) ? b.category : row.category;
    const nextImageUrl = b.image_url !== undefined ? (b.image_url ? String(b.image_url).trim() : null) : row.image_url;

    db.prepare('UPDATE moments_posts SET content = ?, category = ?, image_url = ? WHERE id = ?').run(
      nextContent.slice(0, 4000),
      nextCat,
      nextImageUrl,
      row.id,
    );
    const updated = db.prepare('SELECT * FROM moments_posts WHERE id = ?').get(row.id);
    const comments = db
      .prepare('SELECT * FROM moments_comments WHERE post_id = ? ORDER BY created_at ASC')
      .all(row.id)
      .map((c) => ({
        id: c.id,
        post_id: c.post_id,
        content: c.content,
        is_anonymous: Boolean(c.is_anonymous),
        created_at: c.created_at,
        author: publicAuthor(db, c.author_id, Boolean(c.is_anonymous)),
        is_mine: c.author_id === req.user.id,
      }));
    broadcast('moments:updated', { org_id: orgId }, null, { orgId });
    res.json({
      id: updated.id,
      org_id: updated.org_id,
      category: updated.category,
      content: updated.content,
      image_url: updated.image_url || null,
      is_anonymous: Boolean(updated.is_anonymous),
      is_pinned: Boolean(updated.is_pinned),
      reactions: parseJson(updated.reactions_json, {}),
      created_at: updated.created_at,
      author: publicAuthor(db, updated.author_id, Boolean(updated.is_anonymous)),
      is_mine: updated.author_id === req.user.id,
      comments,
    });
  });

  router.post('/moments/:id/react', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM moments_posts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    const emoji = String(req.body?.emoji || '👍').slice(0, 8);
    const reactions = parseJson(row.reactions_json, {});
    const list = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
    const idx = list.indexOf(req.user.id);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(req.user.id);

    if (list.length === 0) delete reactions[emoji];
    else reactions[emoji] = list;

    db.prepare('UPDATE moments_posts SET reactions_json = ? WHERE id = ?').run(JSON.stringify(reactions), row.id);
    broadcast('moments:updated', { org_id: orgId }, null, { orgId });
    res.json({ id: row.id, reactions });
  });

  router.post('/moments/:id/pin', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM moments_posts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const canPin = hasPermission(db, req.user, '*') || req.user.role_key === 'manager' || row.author_id === req.user.id;
    if (!canPin) return res.status(403).json({ error: 'Không đủ quyền ghim bài viết này' });

    const next = row.is_pinned ? 0 : 1;
    db.prepare('UPDATE moments_posts SET is_pinned = ? WHERE id = ?').run(next, row.id);
    broadcast('moments:updated', { org_id: orgId }, null, { orgId });
    res.json({ id: row.id, is_pinned: Boolean(next) });
  });

  router.post('/moments/:id/comments', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM moments_posts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Nội dung bình luận không được trống' });
    const isAnon = Boolean(req.body?.is_anonymous);
    const id = `mc-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();

    db.prepare('INSERT INTO moments_comments (id, post_id, author_id, content, is_anonymous, created_at) VALUES (?,?,?,?,?,?)').run(
      id,
      row.id,
      req.user.id,
      content.slice(0, 1500),
      isAnon ? 1 : 0,
      now,
    );
    broadcast('moments:updated', { org_id: orgId }, null, { orgId });
    res.status(201).json({
      id,
      post_id: row.id,
      content,
      is_anonymous: isAnon,
      created_at: now,
      author: publicAuthor(db, req.user.id, isAnon),
      is_mine: true,
    });
  });

  router.delete('/moments/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM moments_posts WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    if (row.author_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Chỉ tác giả hoặc Admin mới được xóa bài viết' });
    }
    db.prepare('DELETE FROM moments_comments WHERE post_id = ?').run(row.id);
    db.prepare('DELETE FROM moments_posts WHERE id = ?').run(row.id);
    broadcast('moments:updated', { org_id: orgId }, null, { orgId });
    res.json({ ok: true });
  });

  // ================= 2. EKOLINGO (Company Glossary & Live Chat Tooltip) =================
  router.get('/lingo', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const q = String(req.query?.q || '').trim().toLowerCase();
    let rows = db.prepare('SELECT * FROM lingo_terms WHERE org_id = ? ORDER BY lower(term) ASC').all(orgId);
    if (q) {
      rows = rows.filter(
        (r) =>
          r.term.toLowerCase().includes(q) ||
          r.definition.toLowerCase().includes(q) ||
          String(r.aliases_json || '').toLowerCase().includes(q),
      );
    }
    res.json({
      terms: rows.map((r) => ({
        ...r,
        aliases: parseJson(r.aliases_json, []),
      })),
    });
  });

  router.post('/lingo', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const { term, aliases = [], category = 'Vận hành', definition } = req.body || {};
    const cleanTerm = String(term || '').trim();
    const cleanDef = String(definition || '').trim();
    if (!cleanTerm || !cleanDef) return res.status(400).json({ error: 'Thuật ngữ và định nghĩa không được trống' });

    const aliasArr = Array.isArray(aliases)
      ? aliases.map((x) => String(x).trim()).filter(Boolean)
      : String(aliases || '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);

    const id = `lng-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO lingo_terms (id, org_id, term, aliases_json, category, definition, created_by, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(id, orgId, cleanTerm.slice(0, 60), JSON.stringify(aliasArr), String(category || 'Vận hành').slice(0, 40), cleanDef.slice(0, 1200), req.user.id, now);

    const created = db.prepare('SELECT * FROM lingo_terms WHERE id = ?').get(id);
    broadcast('lingo:updated', { org_id: orgId }, null, { orgId });
    res.status(201).json({ ...created, aliases: aliasArr });
  });

  router.patch('/lingo/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM lingo_terms WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thuật ngữ' });

    const { term, aliases, category, definition } = req.body || {};
    const nextTerm = term !== undefined ? String(term).trim() || existing.term : existing.term;
    const nextCat = category !== undefined ? String(category).trim() || existing.category : existing.category;
    const nextDef = definition !== undefined ? String(definition).trim() || existing.definition : existing.definition;
    const nextAliases =
      aliases !== undefined
        ? Array.isArray(aliases)
          ? aliases.map((x) => String(x).trim()).filter(Boolean)
          : String(aliases || '')
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
        : parseJson(existing.aliases_json, []);

    db.prepare('UPDATE lingo_terms SET term = ?, aliases_json = ?, category = ?, definition = ?, updated_at = ? WHERE id = ?').run(
      nextTerm,
      JSON.stringify(nextAliases),
      nextCat,
      nextDef,
      new Date().toISOString(),
      existing.id,
    );
    const updated = db.prepare('SELECT * FROM lingo_terms WHERE id = ?').get(existing.id);
    broadcast('lingo:updated', { org_id: orgId }, null, { orgId });
    res.json({ ...updated, aliases: nextAliases });
  });

  router.delete('/lingo/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM lingo_terms WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thuật ngữ' });
    db.prepare('DELETE FROM lingo_terms WHERE id = ?').run(existing.id);
    broadcast('lingo:updated', { org_id: orgId }, null, { orgId });
    res.json({ ok: true });
  });

  // ================= 3. CHAT DING, ANNOUNCEMENT & CUSTOM CHAT FOLDERS =================
  router.post('/messages/:id/ding', requireNonGuest, (req, res) => {
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
    if (!msgRow) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    const access = requireChannelAccess(db, req.user, msgRow.channel_id, canAccessChannel);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const ch = access.channel;
    if (msgRow.sender_id !== req.user.id) {
      return res.status(403).json({ error: 'Chỉ người gửi tin nhắn mới có quyền gửi DING khẩn cấp' });
    }
    const nowMs = Date.now();
    const recent = (dingHistoryByUser.get(req.user.id) || []).filter((ts) => nowMs - ts < DING_WINDOW_MS);
    if (recent.length >= DING_MAX_PER_HOUR) {
      dingHistoryByUser.set(req.user.id, recent);
      return res.status(429).json({ error: 'Bạn đã đạt giới hạn tối đa 5 lần DING trong 1 giờ' });
    }
    recent.push(nowMs);
    dingHistoryByUser.set(req.user.id, recent);

    const acks = new Set(parseJson(msgRow.ding_acks_json, []));
    acks.add(req.user.id);
    const nextAcks = [...acks];

    db.prepare('UPDATE messages SET is_ding = 1, is_urgent = 1, ding_acks_json = ? WHERE id = ?').run(
      JSON.stringify(nextAcks),
      msgRow.id,
    );

    const orgId = ch.org_id || getUserOrgId(req);
    let memberIds = [];
    if (ch.type === 'public') {
      memberIds = db
        .prepare("SELECT id FROM users WHERE active = 1 AND COALESCE(active_org_id, 'org-ekotech') = ?")
        .all(orgId)
        .map((u) => u.id);
    } else {
      memberIds = db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ?').all(ch.id).map((m) => m.user_id);
    }
    for (const uid of memberIds) {
      if (uid === req.user.id) continue;
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'mention',
        title: `DING khẩn cấp từ ${req.user.name}`,
        body: String(msgRow.content || 'Có thông báo quan trọng cần bạn xác nhận').slice(0, 140),
        target_tab: 'chat',
        target_id: ch.id,
        urgent: true,
      });
    }

    const rawMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgRow.id);
    const updated = enrichMessageForUser(rawMsg, req.user.id);
    broadcast('message:updated', serializeMessageForBroadcast(rawMsg), null, {
      orgId: ch.org_id || getUserOrgId(req),
    });
    res.json(updated);
  });

  router.post('/messages/:id/ding-ack', requireAuth, (req, res) => {
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
    if (!msgRow) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    const access = requireChannelAccess(db, req.user, msgRow.channel_id, canAccessChannel);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const ch = access.channel;

    const acks = new Set(parseJson(msgRow.ding_acks_json, []));
    acks.add(req.user.id);
    const nextAcks = [...acks];

    db.prepare('UPDATE messages SET ding_acks_json = ? WHERE id = ?').run(JSON.stringify(nextAcks), msgRow.id);
    const rawMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgRow.id);
    broadcast('message:updated', serializeMessageForBroadcast(rawMsg), null, {
      orgId: ch.org_id || getUserOrgId(req),
    });
    res.json({ id: msgRow.id, ding_acks: nextAcks, ack_count: nextAcks.length });
  });

  router.put('/channels/:id/announcement', requireNonGuest, (req, res) => {
    const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const ch = access.channel;
    if (!isChannelGroupAdmin(db, ch, req.user, hasPermission)) {
      return res.status(403).json({ error: 'Chỉ chủ nhóm hoặc Quản trị viên mới được chỉnh thông báo nhóm' });
    }
    const text = String(req.body?.announcement_text ?? req.body?.text ?? '').trim().slice(0, 600);
    const now = new Date().toISOString();

    db.prepare('UPDATE channels SET announcement_text = ?, announcement_by = ?, announcement_at = ? WHERE id = ?').run(
      text,
      text ? req.user.id : null,
      text ? now : null,
      ch.id,
    );
    const updated = db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id);
    broadcast('channel:updated', updated, null, { orgId: updated?.org_id || getUserOrgId(req) });
    res.json(updated);
  });

  router.get('/chat-folders', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare('SELECT * FROM chat_folders WHERE user_id = ? AND org_id = ? ORDER BY created_at ASC')
      .all(req.user.id, orgId)
      .map((r) => ({ ...r, channel_ids: cleanFolderChannelIds(req.user, parseJson(r.channel_ids_json, [])) }));
    res.json({ folders: rows });
  });

  const MAX_CHAT_FOLDERS = 20;
  const MAX_FOLDER_CHATS = 500;
  // Keep only chats the user can open (no duplicates), so a folder never holds ids of
  // channels they were never in or have left.
  const cleanFolderChannelIds = (user, ids) => {
    if (!Array.isArray(ids)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of ids.slice(0, MAX_FOLDER_CHATS * 2)) {
      const id = String(raw || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
      if (ch && canAccessChannel(ch, user)) out.push(id);
      if (out.length >= MAX_FOLDER_CHATS) break;
    }
    return out;
  };
  const folderOut = (row) => ({ ...row, channel_ids: parseJson(row.channel_ids_json, []) });

  router.post('/chat-folders', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 40) return res.status(400).json({ error: 'Tên thư mục nhóm từ 1 đến 40 ký tự' });
    const count = db.prepare('SELECT COUNT(*) AS c FROM chat_folders WHERE user_id = ? AND org_id = ?').get(req.user.id, orgId)?.c || 0;
    if (count >= MAX_CHAT_FOLDERS) return res.status(400).json({ error: `Tối đa ${MAX_CHAT_FOLDERS} thư mục chat` });
    const channelIds = cleanFolderChannelIds(req.user, req.body?.channel_ids);

    const id = `cfld-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO chat_folders (id, org_id, user_id, name, channel_ids_json, created_at) VALUES (?,?,?,?,?,?)').run(
      id,
      orgId,
      req.user.id,
      name,
      JSON.stringify(channelIds),
      now,
    );
    res.status(201).json(folderOut(db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(id)));
  });

  // Rename a folder, replace its chats, or add/remove one chat.
  router.patch('/chat-folders/:id', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM chat_folders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy thư mục Chat' });
    const b = req.body || {};
    let name = row.name;
    if (b.name !== undefined) {
      name = String(b.name || '').trim();
      if (!name || name.length > 40) return res.status(400).json({ error: 'Tên thư mục nhóm từ 1 đến 40 ký tự' });
    }
    let ids = parseJson(row.channel_ids_json, []);
    if (Array.isArray(b.channel_ids)) ids = b.channel_ids;
    if (b.add_channel_id) ids = [...ids, String(b.add_channel_id)];
    if (b.remove_channel_id) ids = ids.filter((x) => x !== String(b.remove_channel_id));
    const channelIds = cleanFolderChannelIds(req.user, ids);
    db.prepare('UPDATE chat_folders SET name = ?, channel_ids_json = ? WHERE id = ?').run(name, JSON.stringify(channelIds), row.id);
    res.json(folderOut(db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(row.id)));
  });

  router.delete('/chat-folders/:id', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM chat_folders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy thư mục Chat' });
    db.prepare('DELETE FROM chat_folders WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  // ================= 4. EKOMAIL ATTACHMENTS HUB =================
  router.get('/mail/attachments', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const q = String(req.query?.q || '').trim().toLowerCase();
    const rows = db
      .prepare(
        "SELECT id, subject, from_name, from_email, folder, cloud_files_json, created_at FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND (owner_user_id = ? OR owner_user_id = 'all') AND folder != 'trash' ORDER BY created_at DESC LIMIT 200",
      )
      .all(orgId, req.user.id);

    const attachments = [];
    for (const em of rows) {
      const files = parseJson(em.cloud_files_json, []);
      for (const cf of files) {
        if (!cf?.id && !cf?.name) continue;
        const item = {
          key: `${em.id}:${cf.id || cf.name}`,
          file_id: cf.id || null,
          name: cf.name || 'Tệp đính kèm',
          size: Number(cf.size || 0),
          mime_type: cf.mime_type || 'application/octet-stream',
          email_id: em.id,
          email_subject: em.subject || '(Không có tiêu đề)',
          from_name: em.from_name || '',
          from_email: em.from_email || '',
          folder: em.folder,
          created_at: em.created_at,
        };
        if (
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.email_subject.toLowerCase().includes(q) ||
          item.from_name.toLowerCase().includes(q)
        ) {
          attachments.push(item);
        }
      }
    }
    res.json({ attachments });
  });

  // Shared helper for creating private discussion channels (approvals & calendar)
  function createDiscussionChannel({ idPrefix, orgId, name, description, ownerId, memberIds, now }) {
    const chId = `${idPrefix}-${uuid().slice(0, 6)}`;
    db.prepare(
      'INSERT INTO channels (id, org_id, name, slug, type, folder, visibility, description, icon, unread_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(chId, orgId, name, chId, 'channel', 'projects', 'private', description, 'hash', 0, now);

    const insMem = db.prepare(
      'INSERT OR IGNORE INTO channel_members (channel_id, user_id, member_role, muted, pinned_chat, joined_at) VALUES (?,?,?,?,?,?)',
    );
    for (const uid of memberIds) {
      insMem.run(chId, uid, uid === ownerId ? 'owner' : 'member', 0, 0, now);
    }

    return {
      ...db.prepare('SELECT * FROM channels WHERE id = ?').get(chId),
      members: [...memberIds],
      member_count: memberIds.size,
      unread_count: 0,
    };
  }

  function filterOrgActiveUserIds(orgId, candidateIds) {
    const allowed = new Set();
    for (const rawId of candidateIds) {
      const uid = String(rawId || '').trim();
      if (!uid || uid === 'u-ekobot') continue;
      const u = db
        .prepare(
          `SELECT u.id FROM users u
           LEFT JOIN organization_members om ON om.user_id = u.id AND om.org_id = ?
           WHERE u.id = ? AND u.active = 1 AND (om.org_id = ? OR COALESCE(u.active_org_id, 'org-ekotech') = ?)
           LIMIT 1`,
        )
        .get(orgId, uid, orgId, orgId);
      if (u?.id) allowed.add(u.id);
    }
    return allowed;
  }

  // ================= 5. APPROVALS -> CREATE DISCUSSION CHAT GROUP =================
  router.post('/approvals/:id/create-chat', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const ap = db.prepare("SELECT * FROM approvals WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(req.params.id, orgId);
    if (!ap) return res.status(404).json({ error: 'Không tìm thấy đề xuất phê duyệt' });

    const ccIds = parseJson(ap.cc_user_ids_json, []);
    const assignedStep = db
      .prepare('SELECT 1 FROM approval_steps WHERE approval_id = ? AND (approver_id = ? OR approver_role = ?) LIMIT 1')
      .get(ap.id, req.user.id, req.user.role_key);
    const canTouchApproval =
      ap.requester_id === req.user.id ||
      ['admin', 'manager'].includes(req.user.role_key) ||
      Boolean(assignedStep) ||
      (Array.isArray(ccIds) && ccIds.includes(req.user.id));
    if (!canTouchApproval) {
      return res.status(403).json({
        error: 'Bạn không có quyền mở nhóm thảo luận cho đề xuất phê duyệt này',
        code: 'APPROVAL_ACCESS_DENIED',
      });
    }

    const chName = `Thảo luận: ${String(ap.title || 'Đề xuất').slice(0, 38)}`;
    const now = new Date().toISOString();
    const rawMemberIds = new Set([req.user.id, ap.requester_id].filter(Boolean));
    const approvers = db
      .prepare(
        `SELECT DISTINCT u.id FROM users u
         LEFT JOIN organization_members om ON om.user_id = u.id AND om.org_id = ?
         WHERE u.active = 1
           AND COALESCE(om.role_key, u.role_key) IN ('admin', 'manager')
           AND (om.org_id = ? OR COALESCE(u.active_org_id, 'org-ekotech') = ?)`,
      )
      .all(orgId, orgId, orgId);
    for (const u of approvers) rawMemberIds.add(u.id);
    const memberIds = filterOrgActiveUserIds(orgId, rawMemberIds);

    const createdChannel = createDiscussionChannel({
      idPrefix: 'ch-ap',
      orgId,
      name: chName,
      description: `Kênh trao đổi về phiếu phê duyệt: ${ap.title}`,
      ownerId: req.user.id,
      memberIds,
      now,
    });
    const chId = createdChannel.id;

    const msgId = `msg-${uuid().slice(0, 8)}`;
    db.prepare(
      'INSERT INTO messages (id, channel_id, sender_id, content, card_type, card_payload_json, attachments_json, cloud_files_json, mentions_json, reactions_json, is_pinned, is_urgent, msg_type, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      msgId,
      chId,
      req.user.id,
      `Đã mở nhóm thảo luận cho đề xuất: ${ap.title}`,
      'approval',
      JSON.stringify({ id: ap.id, title: ap.title, type: ap.type, status: ap.status, amount_vnd: ap.amount_vnd }),
      '[]',
      '[]',
      '[]',
      '{}',
      1,
      0,
      'user',
      now,
    );

    broadcast('channel:created', createdChannel, null, { orgId });
    broadcast('message:created', serializeMessageForBroadcast(db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId)), null, { orgId });
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'approval.create_chat', target_type: 'channel', target_id: chId });
    res.status(201).json({ channel: createdChannel });
  });

  // ================= 6. CALENDAR EVENT CHECK-IN & LINKED CHAT GROUP =================
  function canAccessCalendarEvent(ev, user) {
    if (!ev || !user) return false;
    const attendees = parseJson(ev.attendees_json, []);
    const isParticipant = ev.creator_id === user.id || (Array.isArray(attendees) && attendees.includes(user.id));
    if (user.role_key === 'guest') return isParticipant;
    if ((ev.visibility === 'private' || ev.visibility === 'busy_only') && !isParticipant) return false;
    return true;
  }

  router.get('/calendar/:id/checkins', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const ev = db.prepare("SELECT * FROM calendar_events WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(req.params.id, orgId);
    if (!ev || !canAccessCalendarEvent(ev, req.user)) return res.status(404).json({ error: 'Không tìm thấy sự kiện lịch' });
    const rows = db
      .prepare(
        `SELECT c.event_id, c.user_id, c.checked_in_at, u.name, u.avatar_initials, u.avatar_color
         FROM calendar_checkins c
         JOIN users u ON u.id = c.user_id
         WHERE c.event_id = ?
         ORDER BY c.checked_in_at ASC`,
      )
      .all(req.params.id);
    res.json({ checkins: rows });
  });

  router.post('/calendar/:id/checkin', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const ev = db.prepare("SELECT * FROM calendar_events WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(req.params.id, orgId);
    if (!ev || !canAccessCalendarEvent(ev, req.user)) return res.status(404).json({ error: 'Không tìm thấy sự kiện lịch' });

    const now = new Date().toISOString();
    db.prepare('INSERT OR IGNORE INTO calendar_checkins (event_id, user_id, checked_in_at) VALUES (?,?,?)').run(
      ev.id,
      req.user.id,
      now,
    );
    const checkins = db
      .prepare(
        `SELECT c.event_id, c.user_id, c.checked_in_at, u.name, u.avatar_initials, u.avatar_color
         FROM calendar_checkins c
         JOIN users u ON u.id = c.user_id
         WHERE c.event_id = ?
         ORDER BY c.checked_in_at ASC`,
      )
      .all(ev.id);
    res.json({ ok: true, checked_in: true, checkins });
  });

  router.post('/calendar/:id/create-chat', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const ev = db.prepare("SELECT * FROM calendar_events WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(req.params.id, orgId);
    if (!ev) return res.status(404).json({ error: 'Không tìm thấy sự kiện lịch' });

    const attendees = parseJson(ev.attendees_json, []);
    const canAccessEvent =
      ev.created_by === req.user.id ||
      ev.creator_id === req.user.id ||
      req.user.role_key === 'admin' ||
      ev.visibility === 'public' ||
      (Array.isArray(attendees) && attendees.includes(req.user.id));
    if (!canAccessEvent) {
      return res.status(403).json({ error: 'Bạn không có quyền mở nhóm thảo luận cho sự kiện này' });
    }

    if (ev.chat_channel_id) {
      const existingCh = db
        .prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(ev.chat_channel_id, orgId);
      if (existingCh) {
        if (!canAccessChannel(existingCh, req.user)) {
          return res.status(403).json({ error: 'Bạn không có quyền truy cập kênh thảo luận riêng tư của cuộc họp này' });
        }
        return res.json({ channel: existingCh, created: false });
      }
    }

    const chName = `Cuộc họp: ${String(ev.title || 'Sự kiện').slice(0, 38)}`;
    const now = new Date().toISOString();
    const rawMemberIds = new Set([req.user.id, ev.created_by, ev.creator_id, ...(Array.isArray(attendees) ? attendees : [])].filter(Boolean));
    const memberIds = filterOrgActiveUserIds(orgId, rawMemberIds);

    const createdChannel = createDiscussionChannel({
      idPrefix: 'ch-cal',
      orgId,
      name: chName,
      description: `Nhóm trao đổi cuộc họp ngày ${ev.event_date} (${ev.start_time}–${ev.end_time})`,
      ownerId: req.user.id,
      memberIds,
      now,
    });

    db.prepare('UPDATE calendar_events SET chat_channel_id = ? WHERE id = ?').run(createdChannel.id, ev.id);

    broadcast('channel:created', createdChannel, null, { orgId: createdChannel.org_id || getUserOrgId(req) });
    res.status(201).json({ channel: createdChannel, created: true });
  });

  return router;
}
