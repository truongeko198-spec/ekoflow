import express from 'express';
import { baseAccessLevel } from '../utils/baseAccess.mjs';
import { v4 as uuid } from 'uuid';
import { canAccessChannel, canViewApproval, db as sharedDb, parseJson } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { adminPrivateLevel, isPrivateVisibility, recordAdminPrivateAccess } from '../utils/adminPrivateAccess.mjs';
import { isUserInOrg } from '../utils/guards.mjs';
import { getWikiSpace, wikiPageRestricted, wikiSpaceRole } from '../utils/wikiSpaces.mjs';
import { canViewTask, filterVisibleTasks } from '../utils/taskAccess.mjs';
import { cloudFileAccessLevel } from '../utils/cloudAcl.mjs';
import { maskEventForViewer } from '../utils/calendarEngine.mjs';
import { createNotification } from './enterprise.mjs';

const VISIBILITIES = ['org', 'restricted', 'private'];
const DOC_STATUSES = ['draft', 'in_review', 'published', 'archived'];
const ACCESS_LEVELS = ['view', 'comment', 'edit'];
const ENTITY_TYPES = ['doc', 'task', 'approval', 'message', 'base_record', 'sheet', 'event', 'file'];
const LEVEL_RANK = { view: 1, comment: 2, edit: 3, owner: 4 };

// Whether this user may see the item a link points to. Links and their titles are only
// shown, and only created, for items the viewer can open themselves.
export function canSeeLinkedEntity(db, type, id, user) {
  if (!user || !type || !id) return false;
  const orgId = user.active_org_id || 'org-ekotech';
  const inOrg = (row) => row && (row.org_id || 'org-ekotech') === orgId;
  switch (type) {
    case 'doc': {
      const d = db.prepare('SELECT * FROM docs WHERE id = ? AND deleted_at IS NULL').get(id);
      return inOrg(d) && Boolean(docAccessLevel(d, user, db));
    }
    case 'sheet': {
      const sh = db.prepare('SELECT * FROM spreadsheets WHERE id = ? AND deleted_at IS NULL').get(id);
      return inOrg(sh) && Boolean(sheetAccessLevel(sh, user, db));
    }
    case 'task': {
      const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      return inOrg(t) && canViewTask(db, user, t);
    }
    case 'approval': {
      const a = db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
      return inOrg(a) && canViewApproval(user, a);
    }
    case 'message': {
      const m = db.prepare('SELECT channel_id FROM messages WHERE id = ?').get(id);
      const ch = m ? db.prepare('SELECT * FROM channels WHERE id = ?').get(m.channel_id) : null;
      return inOrg(ch) && canAccessChannel(ch, user);
    }
    case 'file': {
      const f = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id);
      return inOrg(f) && Boolean(cloudFileAccessLevel(db, f, user, orgId));
    }
    case 'event': {
      const e = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
      if (!inOrg(e)) return false;
      const attendees = parseJson(e.attendees_json, []);
      const isParticipant = e.creator_id === user.id || (Array.isArray(attendees) && attendees.includes(user.id));
      if (user.role_key === 'guest' && !isParticipant) return false;
      return maskEventForViewer({ ...e, attendees }, user.id)?.title === e.title || isParticipant;
    }
    case 'base_record': {
      const bt = db
        .prepare('SELECT bt.* FROM base_records r JOIN base_tables bt ON bt.id = r.table_id WHERE r.id = ? AND r.deleted_at IS NULL')
        .get(id);
      return Boolean(bt && inOrg(bt) && baseAccessLevel(db, bt, user));
    }
    default:
      return false;
  }
}

export function resolveEntityForUser(db, type, id, user) {
  if (!canSeeLinkedEntity(db, type, id, user)) return null;
  return resolveEntityForOrg(db, type, id, user.active_org_id || 'org-ekotech');
}

export function resolveEntityForOrg(db, type, id, orgId) {
  if (!type || !id) return null;
  const oid = orgId || 'org-ekotech';
  switch (type) {
    case 'doc': {
      const d = db.prepare("SELECT id, title, emoji FROM docs WHERE id = ? AND deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ?").get(id, oid);
      return d ? { title: `${d.emoji || '📄'} ${d.title}`, tab: 'notes' } : null;
    }
    case 'task': {
      const t = db.prepare("SELECT id, title, status FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, oid);
      return t ? { title: t.title, tab: 'tasks', status: t.status } : null;
    }
    case 'approval': {
      const a = db.prepare("SELECT id, title, status FROM approvals WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, oid);
      return a ? { title: a.title, tab: 'approvals', status: a.status } : null;
    }
    case 'event': {
      const e = db.prepare("SELECT id, title, event_date FROM calendar_events WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, oid);
      return e ? { title: e.title, tab: 'calendar' } : null;
    }
    case 'sheet': {
      const s = db.prepare("SELECT id, title FROM spreadsheets WHERE id = ? AND deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ?").get(id, oid);
      return s ? { title: s.title, tab: 'sheets' } : null;
    }
    case 'file': {
      const f = db.prepare("SELECT id, name FROM cloud_files WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, oid);
      return f ? { title: f.name, tab: 'cloud' } : null;
    }
    case 'message': {
      const m = db
        .prepare("SELECT m.id, m.content FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ? AND COALESCE(c.org_id, 'org-ekotech') = ?")
        .get(id, oid);
      return m ? { title: String(m.content).slice(0, 80), tab: 'chat' } : null;
    }
    case 'base_record': {
      const br = db
        .prepare(
          `SELECT r.id, r.values_json, bt.name as table_name
           FROM base_records r
           JOIN base_tables bt ON bt.id = r.table_id
           WHERE r.id = ? AND r.deleted_at IS NULL AND COALESCE(bt.org_id, 'org-ekotech') = ?`,
        )
        .get(id, oid);
      if (!br) return null;
      let labelVal = '';
      try {
        const parsed = JSON.parse(br.values_json || '{}');
        labelVal = String(Object.values(parsed).find((v) => v !== '' && v !== null && v !== undefined) || '').slice(0, 60);
      } catch {}
      return {
        title: labelVal ? `${br.table_name}: ${labelVal}` : `${br.table_name} (#${String(br.id).slice(-4)})`,
        tab: 'base',
      };
    }
    default:
      return null;
  }
}

export function autoLinkEntities(db, { orgId, sourceType, sourceId, targetType, targetId, label = '', actorId = 'u-ekobot' }) {
  if (!orgId || !sourceType || !sourceId || !targetType || !targetId) return null;
  if (sourceType === targetType && sourceId === targetId) return null;
  const existing = db
    .prepare(
      `SELECT id FROM entity_links
       WHERE org_id = ? AND ((source_type = ? AND source_id = ? AND target_type = ? AND target_id = ?)
          OR (source_type = ? AND source_id = ? AND target_type = ? AND target_id = ?))`,
    )
    .get(orgId, sourceType, sourceId, targetType, targetId, targetType, targetId, sourceType, sourceId);
  if (existing) return existing.id;
  const id = `lnk-${uuid().slice(0, 8)}`;
  db.prepare(
    'INSERT INTO entity_links (id, org_id, source_type, source_id, target_type, target_id, label, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, orgId, sourceType, sourceId, targetType, targetId, String(label || '').slice(0, 120), actorId || 'u-ekobot', new Date().toISOString());
  return id;
}

/** Compact non-sensitive doc metadata for realtime broadcasts (never includes blocks). */
export function docBroadcastMeta(doc) {
  if (!doc) return null;
  return {
    id: doc.id,
    org_id: doc.org_id || 'org-ekotech',
    title: doc.title,
    emoji: doc.emoji || '📄',
    author_id: doc.author_id,
    visibility: doc.visibility || 'org',
    org_access: doc.org_access || 'view',
    updated_at: doc.updated_at,
    deleted_at: doc.deleted_at || null,
  };
}

/** Returns the effective access level for a user on a doc: 'owner' | 'edit' | 'comment' | 'view' | null. */
export function docAccessLevel(doc, user, db = sharedDb) {
  if (!doc || !user || doc.deleted_at) return null;
  if ((doc.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return null;
  if (doc.author_id === user.id) return 'owner';
  if (doc.wiki_space_id) return wikiPageAccessLevel(doc, user, db);
  const isAdmin = hasPermission(db, user, '*');
  // Admins keep edit on shared docs; on someone else's private / restricted doc
  // they get adminPrivateLevel() (read-only by default) unless granted more.
  if (isAdmin && !isPrivateVisibility(doc.visibility)) return 'edit';
  const perms = db.prepare('SELECT subject_type, subject_id, access_level FROM doc_permissions WHERE doc_id = ?').all(doc.id);
  const groupIds = db
    .prepare('SELECT group_id FROM user_group_members WHERE user_id = ?')
    .all(user.id)
    .map((g) => g.group_id);
  let best = null;
  for (const p of perms) {
    const match =
      (p.subject_type === 'user' && p.subject_id === user.id) ||
      (p.subject_type === 'department' && p.subject_id === user.department_id) ||
      (p.subject_type === 'group' && groupIds.includes(p.subject_id));
    if (match && (!best || LEVEL_RANK[p.access_level] > LEVEL_RANK[best])) best = p.access_level;
  }
  const visibility = doc.visibility || 'org';
  if (visibility === 'private' || visibility === 'restricted') {
    if (!isAdmin) return best;
    const adminLevel = adminPrivateLevel();
    return best && LEVEL_RANK[best] > LEVEL_RANK[adminLevel] ? best : adminLevel;
  }
  if (user.role_key === 'guest') return best;
  const orgDefault = doc.org_access === 'edit' ? 'edit' : 'view';
  if (best && LEVEL_RANK[best] > LEVEL_RANK[orgDefault]) return best;
  return best || orgDefault;
}

function docGrantLevel(doc, user, db) {
  const perms = db.prepare('SELECT subject_type, subject_id, access_level FROM doc_permissions WHERE doc_id = ?').all(doc.id);
  if (!perms.length) return null;
  const groupIds = db
    .prepare('SELECT group_id FROM user_group_members WHERE user_id = ?')
    .all(user.id)
    .map((g) => g.group_id);
  let best = null;
  for (const p of perms) {
    const match =
      (p.subject_type === 'user' && p.subject_id === user.id) ||
      (p.subject_type === 'department' && p.subject_id === user.department_id) ||
      (p.subject_type === 'group' && groupIds.includes(p.subject_id));
    if (match && (!best || LEVEL_RANK[p.access_level] > LEVEL_RANK[best])) best = p.access_level;
  }
  return best;
}

// A page in a wiki space: space admins edit everything; other members get their space role
// unless the page or an ancestor is restricted. Page grants can only add access.
function wikiPageAccessLevel(doc, user, db) {
  const role = wikiSpaceRole(db, getWikiSpace(db, doc.wiki_space_id), user);
  const granted = docGrantLevel(doc, user, db);
  if (role === 'admin') return 'edit';
  const fromSpace = role && !wikiPageRestricted(db, doc) ? (role === 'edit' ? 'edit' : 'view') : null;
  if (!fromSpace) return granted;
  if (!granted) return fromSpace;
  return LEVEL_RANK[granted] > LEVEL_RANK[fromSpace] ? granted : fromSpace;
}

/** Returns the effective access level for a user on a spreadsheet: 'owner' | 'edit' | 'view' | null. */
export function sheetAccessLevel(sheet, user, db = sharedDb) {
  if (!sheet || !user) return null;
  if ((sheet.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return null;
  if (sheet.owner_id === user.id) return 'owner';
  // Per-person / department / group grants (view or edit), like docs.
  let best = null;
  const perms = db.prepare('SELECT subject_type, subject_id, access_level FROM sheet_permissions WHERE sheet_id = ?').all(sheet.id);
  if (perms.length) {
    const groupIds = perms.some((p) => p.subject_type === 'group')
      ? db.prepare('SELECT group_id FROM user_group_members WHERE user_id = ?').all(user.id).map((g) => g.group_id)
      : [];
    for (const p of perms) {
      const match =
        (p.subject_type === 'user' && p.subject_id === user.id) ||
        (p.subject_type === 'department' && p.subject_id && p.subject_id === user.department_id) ||
        (p.subject_type === 'group' && groupIds.includes(p.subject_id));
      const lvl = p.access_level === 'edit' ? 'edit' : 'view';
      if (match && (!best || LEVEL_RANK[lvl] > LEVEL_RANK[best])) best = lvl;
    }
  }
  // Admins: edit on shared sheets, adminPrivateLevel() (read-only by default)
  // on someone else's private / restricted sheet, unless a grant gives more.
  if (hasPermission(db, user, '*')) {
    const adminLvl = isPrivateVisibility(sheet.visibility) ? adminPrivateLevel() : 'edit';
    if (!best) return adminLvl;
    if (adminLvl && LEVEL_RANK[adminLvl] > LEVEL_RANK[best]) return adminLvl;
    return best;
  }
  const visibility = sheet.visibility || 'org';
  if (visibility === 'private' || visibility === 'restricted') return best;
  if (user.role_key === 'guest') return best || 'view';
  const orgDefault = sheet.org_access === 'edit' ? 'edit' : 'view';
  if (best && LEVEL_RANK[best] > LEVEL_RANK[orgDefault]) return best;
  return orgDefault;
}

export function createKnowledgeProRouter({ db, broadcast }) {
  const router = express.Router();
  const getDoc = (id) => db.prepare('SELECT * FROM docs WHERE id = ?').get(id);
  const nameOf = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'Ai đó';

  function loadDocFor(req, res, minLevel = 'view') {
    const doc = getDoc(req.params.id);
    const level = docAccessLevel(doc, req.user, db);
    if (!doc || doc.deleted_at || !level) {
      res.status(404).json({ error: 'Không tìm thấy tài liệu hoặc bạn không có quyền xem' });
      return null;
    }
    if (LEVEL_RANK[level] < LEVEL_RANK[minLevel]) {
      res.status(403).json({ error: minLevel === 'comment' ? 'Bạn chỉ có quyền xem tài liệu này' : 'Bạn không có quyền chỉnh sửa tài liệu này' });
      return null;
    }
    return { doc, level };
  }

  // ---------- Access / permissions ----------
  router.get('/docs/:id/access', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res);
    if (!ctx) return;
    res.json({ doc_id: ctx.doc.id, level: ctx.level, visibility: ctx.doc.visibility || 'org', doc_status: ctx.doc.doc_status || 'published' });
  });

  router.get('/docs/:id/permissions', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res);
    if (!ctx) return;
    const rows = db.prepare('SELECT * FROM doc_permissions WHERE doc_id = ? ORDER BY created_at ASC').all(ctx.doc.id).map((p) => {
      let label = p.subject_id;
      if (p.subject_type === 'user') label = nameOf(p.subject_id);
      if (p.subject_type === 'department') label = db.prepare('SELECT name FROM departments WHERE id = ?').get(p.subject_id)?.name || p.subject_id;
      if (p.subject_type === 'group') label = db.prepare('SELECT name FROM user_groups WHERE id = ?').get(p.subject_id)?.name || p.subject_id;
      return { ...p, label };
    });
    res.json({ visibility: ctx.doc.visibility || 'org', doc_status: ctx.doc.doc_status || 'published', owner_id: ctx.doc.author_id, owner_name: nameOf(ctx.doc.author_id), my_level: ctx.level, entries: rows });
  });

  router.put('/docs/:id/permissions', requireNonGuest, (req, res) => {
    const doc = getDoc(req.params.id);
    const level = docAccessLevel(doc, req.user, db);
    if (!doc || !level) return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
    if (level !== 'owner' && !hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ chủ sở hữu mới được thay đổi quyền chia sẻ' });
    const { visibility, org_access, entries } = req.body || {};
    if (visibility !== undefined && !VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'Chế độ chia sẻ không hợp lệ' });
    if (org_access !== undefined && !['view', 'edit'].includes(org_access)) {
      return res.status(400).json({ error: 'Quyền mặc định tổ chức không hợp lệ' });
    }
    if (entries !== undefined) {
      if (!Array.isArray(entries) || entries.length > 100) return res.status(400).json({ error: 'Danh sách chia sẻ không hợp lệ' });
      for (const e of entries) {
        if (!['user', 'department', 'group'].includes(e?.subject_type) || !e?.subject_id) return res.status(400).json({ error: 'Đối tượng chia sẻ không hợp lệ' });
        if (!ACCESS_LEVELS.includes(e.access_level)) return res.status(400).json({ error: 'Mức quyền không hợp lệ' });
        if (e.subject_type === 'user' && !isUserInOrg(db, e.subject_id, doc.org_id || 'org-ekotech')) {
          return res.status(400).json({ error: 'Người được chia sẻ không thuộc tổ chức này' });
        }
      }
    }
    const now = new Date().toISOString();
    const orgId = doc.org_id || 'org-ekotech';
    // An admin re-sharing someone else's private doc (e.g. to give themselves edit)
    // is logged and the owner is told.
    recordAdminPrivateAccess(db, {
      kind: 'doc',
      row: doc,
      user: req.user,
      mode: 'share',
      via: 'permissions',
      notify: ({ user_id, org_id, title, body, id }) =>
        createNotification(db, broadcast, { user_id, org_id, type: 'warning', title, body, target_tab: 'notes', target_type: 'doc', target_id: id }),
    });
    if (visibility) db.prepare('UPDATE docs SET visibility = ? WHERE id = ?').run(visibility, doc.id);
    if (org_access) db.prepare('UPDATE docs SET org_access = ? WHERE id = ?').run(org_access, doc.id);
    if (Array.isArray(entries)) {
      const before = new Set(db.prepare("SELECT subject_id FROM doc_permissions WHERE doc_id = ? AND subject_type = 'user'").all(doc.id).map((r) => r.subject_id));
      db.prepare('DELETE FROM doc_permissions WHERE doc_id = ?').run(doc.id);
      const ins = db.prepare('INSERT OR REPLACE INTO doc_permissions (id, doc_id, subject_type, subject_id, access_level, created_at) VALUES (?,?,?,?,?,?)');
      for (const e of entries) {
        ins.run(`dperm-${uuid().slice(0, 8)}`, doc.id, e.subject_type, e.subject_id, e.access_level, now);
        if (e.subject_type === 'user' && !before.has(e.subject_id) && e.subject_id !== req.user.id) {
          createNotification(db, broadcast, {
            user_id: e.subject_id,
            org_id: orgId,
            type: 'doc',
            title: `Được chia sẻ tài liệu: ${doc.title}`,
            body: `${req.user.name} đã cấp quyền ${e.access_level === 'edit' ? 'chỉnh sửa' : e.access_level === 'comment' ? 'bình luận' : 'xem'} cho bạn.`,
            target_tab: 'notes',
            target_id: doc.id,
          });
        }
      }
    }
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'doc.permission', target_type: 'doc', target_id: doc.id, detail: { title: doc.title, visibility, org_access } });
    const fresh = getDoc(doc.id);
    broadcast('doc:access-updated', { doc_id: doc.id }, null, { orgId, docRow: fresh });
    req.params.id = doc.id;
    res.json({ visibility: fresh.visibility || 'org', org_access: fresh.org_access || 'view', entries: db.prepare('SELECT * FROM doc_permissions WHERE doc_id = ?').all(doc.id) });
  });

  router.patch('/docs/:id/status', requireNonGuest, (req, res) => {
    const ctx = loadDocFor(req, res, 'edit');
    if (!ctx) return;
    const { doc_status } = req.body || {};
    if (!DOC_STATUSES.includes(doc_status)) return res.status(400).json({ error: 'Trạng thái tài liệu không hợp lệ' });
    db.prepare('UPDATE docs SET doc_status = ?, updated_at = ? WHERE id = ?').run(doc_status, new Date().toISOString(), ctx.doc.id);
    broadcast('doc:access-updated', { doc_id: ctx.doc.id }, null, { orgId: ctx.doc.org_id || 'org-ekotech', docRow: ctx.doc });
    res.json({ doc_id: ctx.doc.id, doc_status });
  });

  // ---------- Inline comments & Mentions ----------
  function serializeDocComment(row) {
    return {
      ...row,
      anchor_text: row.anchor_text || null,
      anchor_start: row.anchor_start ?? null,
      anchor_end: row.anchor_end ?? null,
      parent_comment_id: row.parent_comment_id || null,
      mentions: parseJson(row.mentions_json, []),
      resolved: Boolean(row.resolved),
      user_name: nameOf(row.user_id),
      resolved_by_name: row.resolved_by ? nameOf(row.resolved_by) : null,
    };
  }

  router.get('/docs/:id/comments', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res);
    if (!ctx) return;
    const rows = db.prepare('SELECT * FROM doc_comments WHERE doc_id = ? ORDER BY created_at ASC').all(ctx.doc.id);
    res.json(rows.map(serializeDocComment));
  });

  router.post('/docs/:id/comments', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res, 'comment');
    if (!ctx) return;
    const content = String(req.body?.content || '').trim();
    const blockId = req.body?.block_id ? String(req.body.block_id).trim() : null;
    const anchorText = req.body?.anchor_text ? String(req.body.anchor_text).slice(0, 300) : null;
    const anchorStart = req.body?.anchor_start !== undefined && req.body?.anchor_start !== null ? Number(req.body.anchor_start) : null;
    const anchorEnd = req.body?.anchor_end !== undefined && req.body?.anchor_end !== null ? Number(req.body.anchor_end) : null;
    const parentCommentId = req.body?.parent_comment_id ? String(req.body.parent_comment_id).trim() : null;
    if (!content) return res.status(400).json({ error: 'Nội dung bình luận trống' });
    if (content.length > 2000) return res.status(400).json({ error: 'Bình luận tối đa 2000 ký tự' });
    const docOrgId = ctx.doc.org_id || 'org-ekotech';
    if (parentCommentId) {
      const parentCmt = db.prepare('SELECT id FROM doc_comments WHERE id = ? AND doc_id = ?').get(parentCommentId, ctx.doc.id);
      if (!parentCmt) return res.status(400).json({ error: 'Bình luận gốc không tồn tại trong tài liệu này' });
    }
    const rawMentions = Array.isArray(req.body?.mentions) ? req.body.mentions.map((m) => String(m).trim()).filter(Boolean) : [];
    const mentionIds = [];
    const seenMentions = new Set();
    for (const uid of rawMentions) {
      if (!seenMentions.has(uid) && isUserInOrg(db, uid, docOrgId)) {
        seenMentions.add(uid);
        mentionIds.push(uid);
      }
    }

    const id = `dcm-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO doc_comments (id, doc_id, block_id, anchor_text, anchor_start, anchor_end, parent_comment_id, mentions_json, user_id, content, resolved, resolved_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      ctx.doc.id,
      blockId,
      anchorText,
      Number.isFinite(anchorStart) ? anchorStart : null,
      Number.isFinite(anchorEnd) ? anchorEnd : null,
      parentCommentId,
      JSON.stringify(mentionIds),
      req.user.id,
      content,
      0,
      null,
      now,
    );

    const targetId = blockId ? `${ctx.doc.id}#${blockId}` : ctx.doc.id;
    const notified = new Set([req.user.id]);
    for (const uid of [ctx.doc.author_id, ...mentionIds]) {
      if (!uid || notified.has(uid)) continue;
      notified.add(uid);
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: docOrgId,
        type: mentionIds.includes(uid) ? 'mention' : 'comment',
        title: mentionIds.includes(uid)
          ? `${req.user.name} nhắc đến bạn trong “${ctx.doc.title || 'Tài liệu'}”`
          : `Bình luận mới trong “${ctx.doc.title || 'Tài liệu'}”`,
        body: anchorText ? `“${anchorText.slice(0, 60)}”: ${content.slice(0, 90)}` : content.slice(0, 100),
        target_tab: 'notes',
        target_id: targetId,
      });
    }
    writeAudit(db, { actor_id: req.user.id, org_id: docOrgId, action: 'doc.comment', target_type: 'doc', target_id: ctx.doc.id, detail: { title: ctx.doc.title, block_id: blockId } });
    const row = db.prepare('SELECT * FROM doc_comments WHERE id = ?').get(id);
    const payload = { ...serializeDocComment(row), action: 'created' };
    broadcast('doc:comment', payload, null, { orgId: docOrgId, docRow: ctx.doc });
    res.status(201).json(payload);
  });

  router.patch('/docs/:id/comments/:commentId', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res, 'comment');
    if (!ctx) return;
    const c = db.prepare('SELECT * FROM doc_comments WHERE id = ? AND doc_id = ?').get(req.params.commentId, ctx.doc.id);
    if (!c) return res.status(404).json({ error: 'Không tìm thấy bình luận' });
    const resolved = Boolean(req.body?.resolved);
    db.prepare('UPDATE doc_comments SET resolved = ?, resolved_by = ? WHERE id = ?').run(resolved ? 1 : 0, resolved ? req.user.id : null, c.id);
    const row = db.prepare('SELECT * FROM doc_comments WHERE id = ?').get(c.id);
    const payload = { ...serializeDocComment(row), action: 'updated' };
    broadcast('doc:comment', payload, null, { orgId: ctx.doc.org_id || 'org-ekotech', docRow: ctx.doc });
    res.json(payload);
  });

  router.delete('/docs/:id/comments/:commentId', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res);
    if (!ctx) return;
    const c = db.prepare('SELECT * FROM doc_comments WHERE id = ? AND doc_id = ?').get(req.params.commentId, ctx.doc.id);
    if (!c) return res.status(404).json({ error: 'Không tìm thấy bình luận' });
    if (c.user_id !== req.user.id && ctx.level !== 'owner' && !hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Bạn chỉ xoá được bình luận của mình' });
    db.prepare('DELETE FROM doc_comments WHERE parent_comment_id = ? AND doc_id = ?').run(c.id, ctx.doc.id);
    db.prepare('DELETE FROM doc_comments WHERE id = ?').run(c.id);
    broadcast('doc:comment-deleted', { id: c.id, doc_id: ctx.doc.id }, null, { orgId: ctx.doc.org_id || 'org-ekotech', docRow: ctx.doc });
    res.json({ ok: true });
  });

  router.post('/docs/:id/mention', requireAuth, (req, res) => {
    const ctx = loadDocFor(req, res, 'edit');
    if (!ctx) return;
    const docOrgId = ctx.doc.org_id || 'org-ekotech';
    const rawUsers = Array.isArray(req.body?.user_ids) ? req.body.user_ids.map((u) => String(u).trim()).filter(Boolean) : [];
    const blockId = req.body?.block_id ? String(req.body.block_id).trim() : null;
    const excerpt = String(req.body?.excerpt || '').trim().slice(0, 140);
    const targetId = blockId ? `${ctx.doc.id}#${blockId}` : ctx.doc.id;
    let notifiedCount = 0;
    const seen = new Set([req.user.id]);
    for (const uid of rawUsers) {
      if (seen.has(uid) || !isUserInOrg(db, uid, docOrgId)) continue;
      seen.add(uid);
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: docOrgId,
        type: 'mention',
        title: `${req.user.name} nhắc đến bạn trong “${ctx.doc.title || 'Tài liệu'}”`,
        body: excerpt || `Nhấp để mở đúng đoạn được nhắc trong tài liệu`,
        target_tab: 'notes',
        target_id: targetId,
      });
      notifiedCount += 1;
    }
    res.json({ ok: true, notified_count: notifiedCount });
  });

  // ---------- Cross-module links & backlinks ----------
  router.post('/links', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const { source_type, source_id, target_type, target_id, label = '' } = req.body || {};
    if (!ENTITY_TYPES.includes(source_type) || !ENTITY_TYPES.includes(target_type)) return res.status(400).json({ error: 'Loại liên kết không hợp lệ' });
    if (!source_id || !target_id) return res.status(400).json({ error: 'Thiếu đối tượng liên kết' });
    if (source_type === target_type && source_id === target_id) return res.status(400).json({ error: 'Không thể liên kết một mục với chính nó' });
    if (!resolveEntityForUser(db, source_type, source_id, req.user) || !resolveEntityForUser(db, target_type, target_id, req.user)) {
      return res.status(404).json({ error: 'Không tìm thấy mục cần liên kết trong tổ chức' });
    }
    const exists = db.prepare('SELECT id FROM entity_links WHERE org_id = ? AND source_type = ? AND source_id = ? AND target_type = ? AND target_id = ?').get(orgId, source_type, source_id, target_type, target_id);
    if (exists) return res.status(409).json({ error: 'Liên kết đã tồn tại' });
    const id = `lnk-${uuid().slice(0, 8)}`;
    db.prepare('INSERT INTO entity_links (id, org_id, source_type, source_id, target_type, target_id, label, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(
      id, orgId, source_type, source_id, target_type, target_id, String(label).slice(0, 120), req.user.id, new Date().toISOString(),
    );
    res.status(201).json(db.prepare('SELECT * FROM entity_links WHERE id = ?').get(id));
  });

  router.delete('/links/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM entity_links WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy liên kết' });
    const canDelete =
      existing.created_by === req.user.id ||
      hasPermission(db, req.user, '*') ||
      (canSeeLinkedEntity(db, existing.source_type, existing.source_id, req.user) &&
        canSeeLinkedEntity(db, existing.target_type, existing.target_id, req.user));
    if (!canDelete) return res.status(403).json({ error: 'Bạn không có quyền xóa liên kết này' });
    db.prepare('DELETE FROM entity_links WHERE id = ? AND org_id = ?').run(req.params.id, orgId);
    res.json({ ok: true });
  });

  /** Search linkable entities inside active org across 7 modules for 2-click linking */
  router.get('/links/search-targets', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const q = String(req.query.q || '').trim().toLowerCase();
    const excludeType = String(req.query.exclude_type || '');
    const excludeId = String(req.query.exclude_id || '');
    const results = [];

    const pushIf = (type, id, title, tab, subtitle = '') => {
      if (type === excludeType && id === excludeId) return;
      if (!canSeeLinkedEntity(db, type, id, req.user)) return;
      if (q && !String(title).toLowerCase().includes(q) && !String(subtitle).toLowerCase().includes(q)) return;
      results.push({ type, id, title, tab, subtitle });
    };

    for (const d of db.prepare("SELECT id, title, emoji, category FROM docs WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC LIMIT 20").all(orgId)) {
      pushIf('doc', d.id, `${d.emoji || '📄'} ${d.title}`, 'notes', d.category || 'Tài liệu');
    }
    for (const t of filterVisibleTasks(db, req.user, db.prepare("SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC LIMIT 60").all(orgId), orgId).slice(0, 20)) {
      pushIf('task', t.id, t.title, 'tasks', t.status === 'done' ? 'Hoàn thành' : 'Công việc');
    }
    for (const a of db.prepare("SELECT id, title, status FROM approvals WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC LIMIT 15").all(orgId)) {
      pushIf('approval', a.id, a.title, 'approvals', 'Phê duyệt');
    }
    for (const r of db
      .prepare("SELECT r.id, r.values_json, bt.name as table_name FROM base_records r JOIN base_tables bt ON bt.id = r.table_id WHERE r.deleted_at IS NULL AND COALESCE(bt.org_id, 'org-ekotech') = ? ORDER BY r.updated_at DESC LIMIT 15")
      .all(orgId)) {
      let val = '';
      try {
        val = String(Object.values(JSON.parse(r.values_json || '{}')).find((v) => v !== '' && v !== null) || '');
      } catch {}
      pushIf('base_record', r.id, val ? `${r.table_name}: ${val}` : r.table_name, 'base', 'EkoBase');
    }
    for (const e of db.prepare("SELECT id, title, event_date FROM calendar_events WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY event_date DESC LIMIT 10").all(orgId)) {
      pushIf('event', e.id, e.title, 'calendar', e.event_date);
    }
    for (const s of db.prepare("SELECT id, title FROM spreadsheets WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC LIMIT 10").all(orgId)) {
      pushIf('sheet', s.id, s.title, 'sheets', 'EkoSheet');
    }

    res.json({ targets: results.slice(0, 30) });
  });

  /** Live org-scoped Cross-Module Knowledge Graph for Home Pulse */
  router.get('/links/graph', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rawLinks = db.prepare('SELECT * FROM entity_links WHERE org_id = ? ORDER BY created_at DESC LIMIT 80').all(orgId);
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
      if (nodeMap.size >= 24) break;
    }

    res.json({ nodes: [...nodeMap.values()], edges });
  });

  /** All links touching an entity, in both directions (outgoing = links, incoming = backlinks). */
  router.get('/links/backlinks', requireAuth, (req, res) => {
    const type = String(req.query.type || '');
    const id = String(req.query.id || '');
    if (!ENTITY_TYPES.includes(type) || !id) return res.status(400).json({ error: 'Thiếu loại hoặc mã đối tượng' });
    const orgId = getUserOrgId(req);
    if (!canSeeLinkedEntity(db, type, id, req.user)) return res.json({ links: [], backlinks: [] });
    const outgoing = db.prepare('SELECT * FROM entity_links WHERE org_id = ? AND source_type = ? AND source_id = ? ORDER BY created_at DESC').all(orgId, type, id);
    const incoming = db.prepare('SELECT * FROM entity_links WHERE org_id = ? AND target_type = ? AND target_id = ? ORDER BY created_at DESC').all(orgId, type, id);
    const fmt = (l, dir) => {
      const otherType = dir === 'out' ? l.target_type : l.source_type;
      const otherId = dir === 'out' ? l.target_id : l.source_id;
      const info = resolveEntityForUser(db, otherType, otherId, req.user);
      return info ? { id: l.id, direction: dir, entity_type: otherType, entity_id: otherId, title: info.title, tab: info.tab, status: info.status || null, label: l.label } : null;
    };
    // Docs mentioning this doc by [[title]] also count as backlinks within same org.
    const mentions = [];
    if (type === 'doc') {
      const self = db.prepare("SELECT title FROM docs WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, orgId);
      if (self?.title) {
        const needle = `[[${self.title}]]`;
        for (const d of db.prepare("SELECT id, title, emoji, blocks_json FROM docs WHERE id != ? AND COALESCE(org_id, 'org-ekotech') = ?").all(id, orgId)) {
          if (String(d.blocks_json || '').includes(needle) && canSeeLinkedEntity(db, 'doc', d.id, req.user)) mentions.push({ id: `mention-${d.id}`, direction: 'in', entity_type: 'doc', entity_id: d.id, title: `${d.emoji || '📄'} ${d.title}`, tab: 'notes', status: null, label: 'Nhắc đến trang này' });
        }
      }
    }
    res.json({ links: outgoing.map((l) => fmt(l, 'out')).filter(Boolean), backlinks: [...incoming.map((l) => fmt(l, 'in')).filter(Boolean), ...mentions] });
  });

  // ---------- Spreadsheet sharing (per person / department / group) ----------
  const SHEET_LEVELS = ['view', 'edit'];
  // A sheet in the trash cannot be opened, so its sharing cannot be read or changed either.
  const getSheet = (id) => db.prepare('SELECT * FROM spreadsheets WHERE id = ? AND deleted_at IS NULL').get(id);
  const subjectLabel = (type, id) => {
    if (type === 'user') return nameOf(id);
    if (type === 'department') return db.prepare('SELECT name FROM departments WHERE id = ?').get(id)?.name || id;
    if (type === 'group') return db.prepare('SELECT name FROM user_groups WHERE id = ?').get(id)?.name || id;
    return id;
  };
  const sheetEntries = (sheetId) =>
    db
      .prepare('SELECT * FROM sheet_permissions WHERE sheet_id = ? ORDER BY created_at ASC')
      .all(sheetId)
      .map((p) => ({ ...p, label: subjectLabel(p.subject_type, p.subject_id) }));

  router.get('/sheets/:id/permissions', requireAuth, (req, res) => {
    const sheet = getSheet(req.params.id);
    const level = sheetAccessLevel(sheet, req.user, db);
    if (!sheet || !level) return res.status(404).json({ error: 'Không tìm thấy bảng tính hoặc bạn không có quyền xem' });
    res.json({
      visibility: sheet.visibility || 'org',
      org_access: sheet.org_access || 'view',
      owner_id: sheet.owner_id,
      owner_name: nameOf(sheet.owner_id),
      my_level: level,
      can_manage: level === 'owner' || hasPermission(db, req.user, '*'),
      entries: sheetEntries(sheet.id),
    });
  });

  router.put('/sheets/:id/permissions', requireNonGuest, (req, res) => {
    const sheet = getSheet(req.params.id);
    const level = sheetAccessLevel(sheet, req.user, db);
    if (!sheet || !level) return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
    if (level !== 'owner' && !hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ chủ bảng tính hoặc Quản trị viên mới được đổi quyền chia sẻ' });
    const { visibility, org_access, entries } = req.body || {};
    if (visibility !== undefined && !VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'Chế độ chia sẻ không hợp lệ' });
    if (org_access !== undefined && !SHEET_LEVELS.includes(org_access)) return res.status(400).json({ error: 'Quyền mặc định tổ chức không hợp lệ' });
    const orgId = sheet.org_id || 'org-ekotech';
    if (entries !== undefined) {
      if (!Array.isArray(entries) || entries.length > 100) return res.status(400).json({ error: 'Danh sách chia sẻ không hợp lệ' });
      for (const e of entries) {
        if (!['user', 'department', 'group'].includes(e?.subject_type) || !e?.subject_id) return res.status(400).json({ error: 'Đối tượng chia sẻ không hợp lệ' });
        if (!SHEET_LEVELS.includes(e.access_level)) return res.status(400).json({ error: 'Mức quyền không hợp lệ' });
        if (e.subject_type === 'user' && !isUserInOrg(db, String(e.subject_id), orgId)) {
          return res.status(400).json({ error: 'Người được chia sẻ không thuộc tổ chức' });
        }
      }
    }
    const now = new Date().toISOString();
    if (visibility) db.prepare('UPDATE spreadsheets SET visibility = ? WHERE id = ?').run(visibility, sheet.id);
    if (org_access) db.prepare('UPDATE spreadsheets SET org_access = ? WHERE id = ?').run(org_access, sheet.id);
    if (Array.isArray(entries)) {
      const before = new Set(
        db.prepare("SELECT subject_id FROM sheet_permissions WHERE sheet_id = ? AND subject_type = 'user'").all(sheet.id).map((r) => r.subject_id),
      );
      db.prepare('DELETE FROM sheet_permissions WHERE sheet_id = ?').run(sheet.id);
      const ins = db.prepare('INSERT OR REPLACE INTO sheet_permissions (id, sheet_id, subject_type, subject_id, access_level, created_at) VALUES (?,?,?,?,?,?)');
      for (const e of entries) {
        ins.run(`sperm-${uuid().slice(0, 8)}`, sheet.id, e.subject_type, String(e.subject_id), e.access_level, now);
        if (e.subject_type === 'user' && !before.has(e.subject_id) && e.subject_id !== req.user.id) {
          createNotification(db, broadcast, {
            user_id: e.subject_id,
            org_id: orgId,
            type: 'sheet',
            title: `Được chia sẻ bảng tính: ${sheet.title}`,
            body: `${req.user.name} đã cấp quyền ${e.access_level === 'edit' ? 'chỉnh sửa' : 'xem'} cho bạn.`,
            target_tab: 'sheets',
            target_id: sheet.id,
          });
        }
      }
    }
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'sheet.permission', target_type: 'spreadsheet', target_id: sheet.id, detail: { title: sheet.title, visibility, org_access, entries: Array.isArray(entries) ? entries.length : undefined } });
    const fresh = getSheet(sheet.id);
    broadcast('sheet:updated', { id: sheet.id }, null, { orgId, sheetRow: fresh });
    res.json({ visibility: fresh.visibility || 'org', org_access: fresh.org_access || 'view', entries: sheetEntries(sheet.id) });
  });

  return router;
}
