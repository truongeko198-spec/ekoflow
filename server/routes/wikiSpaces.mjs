import express from 'express';
import { v4 as uuid } from 'uuid';
import { getUserOrgId, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { encryptField } from '../cryptoVault.mjs';
import { docAccessLevel, docBroadcastMeta } from './knowledgePro.mjs';
import { serializeDoc } from '../db.mjs';
import { resetDocYjsRoom } from '../ws.mjs';
import { getWikiSpace, SPACE_ROLES, wikiParentError, wikiSpaceRole } from '../utils/wikiSpaces.mjs';

const SUBJECT_TYPES = new Set(['user', 'department', 'group']);
const MAX_PAGES = 5000;

export function createWikiSpacesRouter({ db, broadcast = () => {} }) {
  const router = express.Router();

  function loadSpace(req, res, need = 'view') {
    const space = getWikiSpace(db, req.params.id);
    const role = wikiSpaceRole(db, space, req.user);
    if (!space || !role) {
      res.status(404).json({ error: 'Không tìm thấy không gian' });
      return null;
    }
    const rank = { view: 1, edit: 2, admin: 3 };
    if (rank[role] < rank[need]) {
      res.status(403).json({ error: need === 'admin' ? 'Chỉ quản trị không gian mới làm được việc này' : 'Bạn chỉ có quyền xem không gian này' });
      return null;
    }
    return { space, role };
  }

  function serialize(space, role) {
    const pageCount = db.prepare('SELECT COUNT(*) AS n FROM docs WHERE wiki_space_id = ? AND deleted_at IS NULL').get(space.id).n;
    return {
      id: space.id,
      name: space.name,
      icon: space.icon,
      description: space.description,
      visibility: space.visibility,
      default_access: space.default_access,
      home_page_id: space.home_page_id,
      created_by: space.created_by,
      created_at: space.created_at,
      updated_at: space.updated_at,
      page_count: Number(pageCount),
      my_role: role,
    };
  }

  function readSpaceFields(body, current = {}) {
    const name = String(body.name ?? current.name ?? '').trim().slice(0, 80);
    if (!name) return { error: 'Tên không gian không được trống' };
    const visibility = (body.visibility ?? current.visibility ?? 'org') === 'private' ? 'private' : 'org';
    const defaultAccess = (body.default_access ?? current.default_access ?? 'view') === 'edit' ? 'edit' : 'view';
    return {
      name,
      icon: String(body.icon ?? current.icon ?? '📚').slice(0, 8) || '📚',
      description: String(body.description ?? current.description ?? '').slice(0, 500),
      visibility,
      default_access: defaultAccess,
    };
  }

  function adminCount(spaceId) {
    return db.prepare("SELECT COUNT(*) AS n FROM wiki_space_members WHERE space_id = ? AND role = 'admin'").get(spaceId).n;
  }

  function subjectExists(orgId, type, id) {
    if (type === 'user') {
      return Boolean(
        db
          .prepare(
            "SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1 AND (u.id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(u.active_org_id, 'org-ekotech') = ?)",
          )
          .get(id, orgId, orgId),
      );
    }
    if (type === 'department') {
      return Boolean(db.prepare("SELECT 1 FROM departments WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, orgId));
    }
    return Boolean(db.prepare("SELECT 1 FROM user_groups WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, orgId));
  }

  router.get('/wiki/spaces', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const spaces = db.prepare('SELECT * FROM wiki_spaces WHERE org_id = ? ORDER BY name COLLATE NOCASE').all(orgId);
    res.json({
      spaces: spaces
        .map((s) => ({ s, role: wikiSpaceRole(db, s, req.user) }))
        .filter((x) => x.role)
        .map((x) => serialize(x.s, x.role)),
    });
  });

  router.post('/wiki/spaces', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const fields = readSpaceFields(req.body || {});
    if (fields.error) return res.status(400).json({ error: fields.error });
    const id = `wsp-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO wiki_spaces (id, org_id, name, icon, description, visibility, default_access, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, orgId, fields.name, fields.icon, fields.description, fields.visibility, fields.default_access, req.user.id, now, now);
    db.prepare("INSERT INTO wiki_space_members (space_id, subject_type, subject_id, role, created_at) VALUES (?, 'user', ?, 'admin', ?)").run(
      id,
      req.user.id,
      now,
    );
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'wiki.space_create', target_type: 'wiki_space', target_id: id, detail: { name: fields.name, visibility: fields.visibility } });
    const space = getWikiSpace(db, id);
    res.status(201).json(serialize(space, wikiSpaceRole(db, space, req.user)));
  });

  router.get('/wiki/spaces/:id', requireAuth, (req, res) => {
    const loaded = loadSpace(req, res);
    if (!loaded) return;
    res.json(serialize(loaded.space, loaded.role));
  });

  router.patch('/wiki/spaces/:id', requireNonGuest, (req, res) => {
    const loaded = loadSpace(req, res, 'admin');
    if (!loaded) return;
    const fields = readSpaceFields(req.body || {}, loaded.space);
    if (fields.error) return res.status(400).json({ error: fields.error });
    let homePageId = loaded.space.home_page_id;
    if (req.body?.home_page_id !== undefined) {
      homePageId = req.body.home_page_id ? String(req.body.home_page_id) : null;
      if (homePageId && !db.prepare('SELECT 1 FROM docs WHERE id = ? AND wiki_space_id = ? AND deleted_at IS NULL').get(homePageId, loaded.space.id)) {
        return res.status(400).json({ error: 'Trang chủ phải thuộc không gian này' });
      }
    }
    db.prepare(
      'UPDATE wiki_spaces SET name = ?, icon = ?, description = ?, visibility = ?, default_access = ?, home_page_id = ?, updated_at = ? WHERE id = ?',
    ).run(fields.name, fields.icon, fields.description, fields.visibility, fields.default_access, homePageId, new Date().toISOString(), loaded.space.id);
    writeAudit(db, { actor_id: req.user.id, org_id: loaded.space.org_id, action: 'wiki.space_update', target_type: 'wiki_space', target_id: loaded.space.id, detail: fields });
    const space = getWikiSpace(db, loaded.space.id);
    res.json(serialize(space, wikiSpaceRole(db, space, req.user)));
  });

  router.delete('/wiki/spaces/:id', requireNonGuest, (req, res) => {
    const loaded = loadSpace(req, res, 'admin');
    if (!loaded) return;
    const pages = db.prepare('SELECT COUNT(*) AS n FROM docs WHERE wiki_space_id = ? AND deleted_at IS NULL').get(loaded.space.id).n;
    if (Number(pages) > 0) return res.status(409).json({ error: 'Hãy chuyển hoặc xóa hết trang trước khi xóa không gian', code: 'WIKI_SPACE_NOT_EMPTY' });
    db.prepare('DELETE FROM wiki_space_members WHERE space_id = ?').run(loaded.space.id);
    db.prepare('DELETE FROM wiki_spaces WHERE id = ?').run(loaded.space.id);
    writeAudit(db, { actor_id: req.user.id, org_id: loaded.space.org_id, action: 'wiki.space_delete', target_type: 'wiki_space', target_id: loaded.space.id, detail: { name: loaded.space.name } });
    res.json({ ok: true });
  });

  router.get('/wiki/spaces/:id/members', requireAuth, (req, res) => {
    const loaded = loadSpace(req, res);
    if (!loaded) return;
    const rows = db
      .prepare(
        `SELECT m.subject_type, m.subject_id, m.role, m.created_at,
           CASE m.subject_type WHEN 'user' THEN (SELECT name FROM users WHERE id = m.subject_id)
             WHEN 'department' THEN (SELECT name FROM departments WHERE id = m.subject_id)
             ELSE (SELECT name FROM user_groups WHERE id = m.subject_id) END AS label
         FROM wiki_space_members m WHERE m.space_id = ? ORDER BY m.role DESC, label COLLATE NOCASE`,
      )
      .all(loaded.space.id);
    res.json({ members: rows });
  });

  router.put('/wiki/spaces/:id/members', requireNonGuest, (req, res) => {
    const loaded = loadSpace(req, res, 'admin');
    if (!loaded) return;
    const type = String(req.body?.subject_type || '');
    const subjectId = String(req.body?.subject_id || '');
    const role = String(req.body?.role || 'view');
    if (!SUBJECT_TYPES.has(type) || !subjectId || !SPACE_ROLES.includes(role)) return res.status(400).json({ error: 'Thành viên hoặc vai trò không hợp lệ' });
    if (!subjectExists(loaded.space.org_id, type, subjectId)) return res.status(404).json({ error: 'Không tìm thấy người, phòng ban hoặc nhóm này trong công ty' });
    const current = db.prepare('SELECT role FROM wiki_space_members WHERE space_id = ? AND subject_type = ? AND subject_id = ?').get(loaded.space.id, type, subjectId);
    if (current?.role === 'admin' && role !== 'admin' && Number(adminCount(loaded.space.id)) <= 1) {
      return res.status(400).json({ error: 'Không gian cần ít nhất một quản trị', code: 'WIKI_LAST_ADMIN' });
    }
    db.prepare(
      `INSERT INTO wiki_space_members (space_id, subject_type, subject_id, role, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(space_id, subject_type, subject_id) DO UPDATE SET role = excluded.role`,
    ).run(loaded.space.id, type, subjectId, role, new Date().toISOString());
    writeAudit(db, { actor_id: req.user.id, org_id: loaded.space.org_id, action: 'wiki.member_set', target_type: 'wiki_space', target_id: loaded.space.id, detail: { subject_type: type, subject_id: subjectId, role } });
    broadcast('wiki:space_updated', { id: loaded.space.id }, null, { orgId: loaded.space.org_id });
    res.json({ ok: true });
  });

  router.delete('/wiki/spaces/:id/members/:type/:subjectId', requireNonGuest, (req, res) => {
    const loaded = loadSpace(req, res, 'admin');
    if (!loaded) return;
    const current = db
      .prepare('SELECT role FROM wiki_space_members WHERE space_id = ? AND subject_type = ? AND subject_id = ?')
      .get(loaded.space.id, req.params.type, req.params.subjectId);
    if (!current) return res.status(404).json({ error: 'Không tìm thấy thành viên' });
    if (current.role === 'admin' && Number(adminCount(loaded.space.id)) <= 1) {
      return res.status(400).json({ error: 'Không gian cần ít nhất một quản trị', code: 'WIKI_LAST_ADMIN' });
    }
    db.prepare('DELETE FROM wiki_space_members WHERE space_id = ? AND subject_type = ? AND subject_id = ?').run(loaded.space.id, req.params.type, req.params.subjectId);
    writeAudit(db, { actor_id: req.user.id, org_id: loaded.space.org_id, action: 'wiki.member_remove', target_type: 'wiki_space', target_id: loaded.space.id, detail: { subject_type: req.params.type, subject_id: req.params.subjectId } });
    res.json({ ok: true });
  });

  // Page tree of the space. A page the user cannot open is left out together with its subtree.
  router.get('/wiki/spaces/:id/pages', requireAuth, (req, res) => {
    const loaded = loadSpace(req, res);
    if (!loaded) return;
    const rows = db
      .prepare('SELECT * FROM docs WHERE wiki_space_id = ? AND deleted_at IS NULL ORDER BY title COLLATE NOCASE LIMIT ?')
      .all(loaded.space.id, MAX_PAGES);
    const visible = new Map();
    for (const d of rows) {
      const level = docAccessLevel(d, req.user, db);
      if (level) visible.set(d.id, { d, level });
    }
    const byId = new Map(rows.map((d) => [d.id, d]));
    const reachable = (d) => {
      let cur = d;
      for (let i = 0; cur?.parent_id && i < 32; i++) {
        if (!visible.has(cur.parent_id)) return !byId.has(cur.parent_id);
        cur = byId.get(cur.parent_id);
      }
      return true;
    };
    const pages = [...visible.values()]
      .filter(({ d }) => reachable(d))
      .map(({ d, level }) => ({
        id: d.id,
        title: d.title,
        emoji: d.emoji,
        parent_id: d.parent_id && byId.has(d.parent_id) ? d.parent_id : null,
        visibility: d.visibility,
        author_id: d.author_id,
        updated_at: d.updated_at,
        my_access: level,
      }));
    res.json({ space: serialize(loaded.space, loaded.role), pages });
  });

  router.post('/wiki/spaces/:id/pages', requireNonGuest, (req, res) => {
    const loaded = loadSpace(req, res, 'edit');
    if (!loaded) return;
    const title = String(req.body?.title || '').trim().slice(0, 200) || 'Trang mới';
    const parentId = req.body?.parent_id ? String(req.body.parent_id) : null;
    const id = `doc-${uuid().slice(0, 8)}`;
    const draft = { id, org_id: loaded.space.org_id, wiki_space_id: loaded.space.id };
    const parentErr = wikiParentError(db, draft, parentId);
    if (parentErr) return res.status(400).json({ error: parentErr });
    if (parentId) {
      const parent = db.prepare('SELECT * FROM docs WHERE id = ?').get(parentId);
      const level = docAccessLevel(parent, req.user, db);
      if (level !== 'edit' && level !== 'owner') return res.status(403).json({ error: 'Bạn không có quyền thêm trang con ở đây' });
    }
    const now = new Date().toISOString();
    const blocks = JSON.stringify([]);
    const stored = process.env.EKOFLOW_FIELD_ENCRYPTION === '1' ? encryptField(blocks, { db, orgId: loaded.space.org_id, aad: `doc:${id}` }) : blocks;
    db.prepare(
      `INSERT INTO docs (id,org_id,title,emoji,category,cover_gradient,blocks_json,author_id,visibility,org_access,updated_at,created_at,doc_type,folder,tags_json,pinned,cloud_files_json,current_version,parent_id,full_width,show_cover,location_space,starred,last_opened_at,wiki_space_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      loaded.space.org_id,
      title,
      String(req.body?.emoji || '📄').slice(0, 8),
      loaded.space.name,
      'linear-gradient(135deg,#0B1F5C 0%,#0052FF 100%)',
      stored,
      req.user.id,
      'org',
      'view',
      now,
      now,
      'wiki',
      loaded.space.name,
      '[]',
      0,
      '[]',
      1,
      parentId,
      0,
      0,
      'wiki',
      0,
      now,
      loaded.space.id,
    );
    db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      `rev-${uuid().slice(0, 8)}`,
      id,
      1,
      title,
      blocks,
      req.user.id,
      'Khởi tạo tài liệu',
      now,
    );
    resetDocYjsRoom({ db, orgId: loaded.space.org_id, docId: id, title, blocks: [] });
    if (!loaded.space.home_page_id) db.prepare('UPDATE wiki_spaces SET home_page_id = ? WHERE id = ?').run(id, loaded.space.id);
    writeAudit(db, { actor_id: req.user.id, org_id: loaded.space.org_id, action: 'wiki.page_create', target_type: 'doc', target_id: id, detail: { space_id: loaded.space.id, parent_id: parentId } });
    const rawDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(id);
    broadcast('doc:created', docBroadcastMeta(serializeDoc(rawDoc)), null, { orgId: loaded.space.org_id, docRow: rawDoc });
    res.status(201).json({ id, title, parent_id: parentId, wiki_space_id: loaded.space.id });
  });

  // Moves a page, with its subtree, to another parent or another space.
  router.post('/wiki/pages/:id/move', requireNonGuest, (req, res) => {
    const doc = db.prepare('SELECT * FROM docs WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    const level = doc ? docAccessLevel(doc, req.user, db) : null;
    if (!doc || !level) return res.status(404).json({ error: 'Không tìm thấy trang' });
    if (level !== 'edit' && level !== 'owner') return res.status(403).json({ error: 'Bạn không có quyền chuyển trang này' });
    const targetSpaceId = req.body?.space_id === undefined ? doc.wiki_space_id : req.body.space_id ? String(req.body.space_id) : null;
    if (targetSpaceId) {
      const role = wikiSpaceRole(db, getWikiSpace(db, targetSpaceId), req.user);
      if (role !== 'edit' && role !== 'admin') return res.status(403).json({ error: 'Bạn không có quyền sửa không gian đích' });
    }
    const parentId = req.body?.parent_id ? String(req.body.parent_id) : null;
    const moved = { ...doc, wiki_space_id: targetSpaceId };
    const parentErr = wikiParentError(db, moved, parentId);
    if (parentErr) return res.status(400).json({ error: parentErr });

    const subtree = [doc.id];
    for (let i = 0; i < subtree.length && subtree.length < MAX_PAGES; i++) {
      for (const c of db.prepare('SELECT id FROM docs WHERE parent_id = ? AND deleted_at IS NULL').all(subtree[i])) subtree.push(c.id);
    }
    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE docs SET parent_id = ?, updated_at = ? WHERE id = ?').run(parentId, now, doc.id);
      const setSpace = db.prepare('UPDATE docs SET wiki_space_id = ?, location_space = ? WHERE id = ?');
      for (const id of subtree) setSpace.run(targetSpaceId, targetSpaceId ? 'wiki' : 'drive', id);
      if (doc.wiki_space_id && doc.wiki_space_id !== targetSpaceId) {
        db.prepare(`UPDATE wiki_spaces SET home_page_id = NULL WHERE id = ? AND home_page_id IN (${subtree.map(() => '?').join(',')})`).run(doc.wiki_space_id, ...subtree);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    writeAudit(db, { actor_id: req.user.id, org_id: doc.org_id, action: 'wiki.page_move', target_type: 'doc', target_id: doc.id, detail: { from_space: doc.wiki_space_id, to_space: targetSpaceId, parent_id: parentId, pages: subtree.length } });
    res.json({ ok: true, moved: subtree.length });
  });

  return router;
}
