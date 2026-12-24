// SCIM 2.0 user provisioning (RFC 7643/7644) for a company's identity provider.
// A SCIM user is a member of the company the token belongs to.
import crypto from 'node:crypto';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { hashPassword, writeAudit } from '../auth.mjs';
import { countOrgActiveUsers, FREE_SEAT_LIMIT } from './billing.mjs';
import { otherCompanyIds, removeFromCompany } from '../utils/orgMembership.mjs';
import { emailDomain, isVerifiedSsoDomain } from '../utils/orgSso.mjs';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const ENTERPRISE_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PAGE = 200;

export function hashScimToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

class ScimError extends Error {
  constructor(status, detail, scimType) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  return String(v).trim().toLowerCase() === 'true';
}

function initialsOf(name) {
  return (
    String(name || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('') || 'EK'
  );
}

// Reads the attributes EkoFlow keeps from a SCIM user body into one flat change set.
export function readScimAttributes(body = {}) {
  const out = {};
  if (body.userName !== undefined) out.email = String(body.userName || '').trim().toLowerCase();
  if (body.externalId !== undefined) out.externalId = body.externalId == null ? null : String(body.externalId).slice(0, 256);
  const formatted = body.name?.formatted || [body.name?.givenName, body.name?.familyName].filter(Boolean).join(' ');
  if (body.displayName) out.name = String(body.displayName).trim();
  else if (formatted) out.name = String(formatted).trim();
  if (body.title !== undefined) out.title = String(body.title || '').trim();
  const dept = body[ENTERPRISE_SCHEMA]?.department;
  if (dept !== undefined) out.department = String(dept || '').trim();
  if (body.active !== undefined) out.active = toBool(body.active);
  if (!out.email && Array.isArray(body.emails)) {
    const primary = body.emails.find((e) => e?.primary) || body.emails[0];
    if (primary?.value) out.emailHint = String(primary.value).trim().toLowerCase();
  }
  return out;
}

// Turns PATCH operations into the same change set. Paths are matched case-insensitively,
// as identity providers differ in how they write them.
export function readScimPatch(body = {}) {
  const ops = Array.isArray(body.Operations) ? body.Operations : [];
  const changes = {};
  for (const op of ops) {
    const kind = String(op?.op || '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(kind)) throw new ScimError(400, 'Phép PATCH không hợp lệ', 'invalidSyntax');
    const path = String(op.path || '').trim();
    const value = kind === 'remove' ? '' : op.value;
    if (!path) {
      if (value && typeof value === 'object') Object.assign(changes, readScimAttributes(value));
      continue;
    }
    const p = path.toLowerCase();
    if (p === 'active') changes.active = toBool(value);
    else if (p === 'username') changes.email = String(value || '').trim().toLowerCase();
    else if (p === 'externalid') changes.externalId = value == null || value === '' ? null : String(value).slice(0, 256);
    else if (p === 'displayname' || p === 'name.formatted') changes.name = String(value || '').trim();
    else if (p === 'name.givenname') changes.givenName = String(value || '').trim();
    else if (p === 'name.familyname') changes.familyName = String(value || '').trim();
    else if (p === 'title') changes.title = String(value || '').trim();
    else if (p === `${ENTERPRISE_SCHEMA}:department`.toLowerCase()) changes.department = String(value || '').trim();
    else if (p.startsWith('emails')) {
      const v = Array.isArray(value) ? value[0]?.value : typeof value === 'object' ? value?.value : value;
      if (v) changes.emailHint = String(v).trim().toLowerCase();
    }
  }
  if (!changes.name && (changes.givenName || changes.familyName)) {
    changes.name = [changes.givenName, changes.familyName].filter(Boolean).join(' ');
  }
  return changes;
}

export function parseScimFilter(raw) {
  const filter = String(raw || '').trim();
  if (!filter) return null;
  const m = filter.match(/^(userName|externalId|emails\.value|emails\[type eq "work"\]\.value)\s+eq\s+"((?:[^"\\]|\\.)*)"$/i);
  if (!m) throw new ScimError(400, 'Bộ lọc chỉ hỗ trợ userName, externalId hoặc emails.value với eq', 'invalidFilter');
  const attr = m[1].toLowerCase().startsWith('emails') ? 'email' : m[1].toLowerCase() === 'username' ? 'email' : 'externalId';
  return { attr, value: m[2].replace(/\\(.)/g, '$1') };
}

export function createScimRouter({ db, broadcast = () => {}, disconnectUserSockets = () => {} }) {
  const router = express.Router();
  router.use(express.json({ type: ['application/json', 'application/scim+json'], limit: '256kb' }));

  router.use((req, res, next) => {
    const header = String(req.headers.authorization || '');
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const row = token ? db.prepare('SELECT * FROM org_scim_tokens WHERE token_hash = ?').get(hashScimToken(token)) : null;
    const org = row ? db.prepare("SELECT id, max_users, founder_user_id FROM organizations WHERE id = ? AND COALESCE(status, 'active') = 'active'").get(row.org_id) : null;
    if (!row || !org) return sendError(res, new ScimError(401, 'Thiếu hoặc sai mã SCIM'));
    db.prepare('UPDATE org_scim_tokens SET last_used_at = ? WHERE org_id = ?').run(new Date().toISOString(), row.org_id);
    req.scim = { orgId: row.org_id, actorId: row.created_by, org };
    next();
  });

  function send(res, status, body) {
    res.status(status).type('application/scim+json').send(JSON.stringify(body));
  }

  function sendError(res, err) {
    const status = err instanceof ScimError ? err.status : 500;
    send(res, status, {
      schemas: [ERROR_SCHEMA],
      status: String(status),
      ...(err?.scimType ? { scimType: err.scimType } : {}),
      detail: status === 500 ? 'Lỗi máy chủ' : err.message,
    });
  }

  const wrap = (fn) => (req, res) => {
    try {
      fn(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

  function baseUrl(req) {
    return `${req.protocol}://${req.get('host')}${req.baseUrl}`;
  }

  function loadMember(orgId, userId) {
    const row = db
      .prepare(
        `SELECT u.*, om.role_key AS member_role, om.joined_at, om.scim_external_id
         FROM organization_members om JOIN users u ON u.id = om.user_id
         WHERE om.org_id = ? AND om.user_id = ?`,
      )
      .get(orgId, String(userId));
    if (!row) throw new ScimError(404, 'Không tìm thấy người dùng');
    return row;
  }

  function toScim(req, u) {
    return {
      schemas: [USER_SCHEMA, ENTERPRISE_SCHEMA],
      id: u.id,
      ...(u.scim_external_id ? { externalId: u.scim_external_id } : {}),
      userName: u.email,
      name: { formatted: u.name },
      displayName: u.name,
      ...(u.role ? { title: u.role } : {}),
      emails: [{ value: u.email, type: 'work', primary: true }],
      active: Number(u.active) === 1,
      [ENTERPRISE_SCHEMA]: { department: u.department || '' },
      meta: {
        resourceType: 'User',
        created: u.joined_at || u.created_at || null,
        location: `${baseUrl(req)}/Users/${u.id}`,
      },
    };
  }

  function audit(req, action, userId, detail) {
    writeAudit(db, {
      actor_id: req.scim.actorId,
      org_id: req.scim.orgId,
      action,
      target_type: 'user',
      target_id: userId,
      detail: { via: 'scim', ...detail },
    });
  }

  function assertSeat(orgId, org) {
    if (countOrgActiveUsers(db, orgId) >= Number(org.max_users || FREE_SEAT_LIMIT)) {
      throw new ScimError(403, 'Công ty đã dùng hết số chỗ');
    }
  }

  function isLastAdmin(orgId, user) {
    if (user.member_role !== 'admin') return false;
    const n = db
      .prepare(
        `SELECT COUNT(*) AS c FROM organization_members om JOIN users u ON u.id = om.user_id
         WHERE om.org_id = ? AND om.role_key = 'admin' AND u.active = 1`,
      )
      .get(orgId).c;
    return Number(n) <= 1;
  }

  // Ends the person's access to this company. An account that belongs to other companies
  // too is only taken out of this one; an account that belongs here alone is locked.
  function revokeAccess(req, user) {
    const { orgId, org } = req.scim;
    if (org.founder_user_id === user.id) throw new ScimError(409, 'Không thể khóa người lập công ty qua SCIM', 'mutability');
    if (isLastAdmin(orgId, user)) throw new ScimError(409, 'Không thể khóa quản trị viên cuối cùng', 'mutability');
    if (otherCompanyIds(db, user.id, orgId).length > 0) {
      removeFromCompany(db, { userId: user.id, orgId });
      disconnectUserSockets(user.id, 'removed_from_org');
      broadcast('user:removed', { id: user.id, org_id: orgId }, null, { orgId });
      audit(req, 'scim.member_remove', user.id, {});
      return 'removed';
    }
    if (Number(user.active) === 1) {
      db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      disconnectUserSockets(user.id, 'account_locked');
      audit(req, 'scim.user_deactivate', user.id, {});
    }
    return 'locked';
  }

  function applyChanges(req, user, changes) {
    const { orgId, org } = req.scim;
    if (changes.externalId !== undefined) {
      db.prepare('UPDATE organization_members SET scim_external_id = ? WHERE org_id = ? AND user_id = ?').run(changes.externalId, orgId, user.id);
    }
    // Profile fields live on the shared account, so only a company that owns it alone edits them.
    const soleCompany = otherCompanyIds(db, user.id, orgId).length === 0;
    if (soleCompany) {
      const fields = {};
      if (changes.name) fields.name = changes.name.slice(0, 120);
      if (changes.title !== undefined) fields.role = changes.title.slice(0, 120) || 'Thành viên';
      if (changes.department !== undefined) fields.department = changes.department.slice(0, 120) || 'Chưa phân phòng';
      if (changes.email && changes.email !== String(user.email).toLowerCase()) {
        if (!EMAIL_RE.test(changes.email) || !isVerifiedSsoDomain(db, orgId, emailDomain(changes.email))) {
          throw new ScimError(400, 'Email mới phải thuộc tên miền đã xác minh của công ty', 'invalidValue');
        }
        if (db.prepare('SELECT 1 FROM users WHERE lower(email) = ? AND id != ?').get(changes.email, user.id)) {
          throw new ScimError(409, 'Email đã được dùng cho tài khoản khác', 'uniqueness');
        }
        fields.email = changes.email;
        fields.email_verified = 0;
      }
      if (fields.name) fields.avatar_initials = initialsOf(fields.name);
      const keys = Object.keys(fields);
      if (keys.length) {
        db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), user.id);
        audit(req, 'scim.user_update', user.id, { fields: keys });
      }
    }
    if (changes.active === false) return revokeAccess(req, user);
    if (changes.active === true && Number(user.active) !== 1) {
      if (!soleCompany) throw new ScimError(409, 'Tài khoản thuộc nhiều công ty, không mở khóa qua SCIM được', 'mutability');
      assertSeat(orgId, org);
      db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(user.id);
      audit(req, 'scim.user_activate', user.id, {});
    }
    return 'kept';
  }

  function respondWithMember(req, res, status, userId) {
    try {
      send(res, status, toScim(req, loadMember(req.scim.orgId, userId)));
    } catch (err) {
      if (err instanceof ScimError && err.status === 404) {
        const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
        send(res, status, { ...toScim(req, { ...u, active: 0 }) });
        return;
      }
      throw err;
    }
  }

  router.get('/ServiceProviderConfig', (_req, res) => {
    send(res, 200, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: MAX_PAGE },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'Mã SCIM của công ty', primary: true }],
    });
  });

  router.get('/ResourceTypes', (req, res) => {
    send(res, 200, {
      schemas: [LIST_SCHEMA],
      totalResults: 1,
      Resources: [
        {
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
          id: 'User',
          name: 'User',
          endpoint: '/Users',
          schema: USER_SCHEMA,
          schemaExtensions: [{ schema: ENTERPRISE_SCHEMA, required: false }],
          meta: { resourceType: 'ResourceType', location: `${baseUrl(req)}/ResourceTypes/User` },
        },
      ],
    });
  });

  router.get(
    '/Users',
    wrap((req, res) => {
      const { orgId } = req.scim;
      const filter = parseScimFilter(req.query.filter);
      const startIndex = Math.max(1, Math.floor(Number(req.query.startIndex)) || 1);
      const count = Math.min(MAX_PAGE, Math.max(0, Math.floor(Number(req.query.count ?? 100)) || 0));
      let where = 'om.org_id = ?';
      const args = [orgId];
      if (filter?.attr === 'email') {
        where += ' AND lower(u.email) = lower(?)';
        args.push(filter.value);
      } else if (filter?.attr === 'externalId') {
        where += ' AND om.scim_external_id = ?';
        args.push(filter.value);
      }
      const total = db.prepare(`SELECT COUNT(*) AS n FROM organization_members om JOIN users u ON u.id = om.user_id WHERE ${where}`).get(...args).n;
      const rows = db
        .prepare(
          `SELECT u.*, om.role_key AS member_role, om.joined_at, om.scim_external_id
           FROM organization_members om JOIN users u ON u.id = om.user_id
           WHERE ${where} ORDER BY om.joined_at ASC, u.id ASC LIMIT ? OFFSET ?`,
        )
        .all(...args, count, startIndex - 1);
      send(res, 200, {
        schemas: [LIST_SCHEMA],
        totalResults: Number(total),
        startIndex,
        itemsPerPage: rows.length,
        Resources: rows.map((u) => toScim(req, u)),
      });
    }),
  );

  router.get(
    '/Users/:id',
    wrap((req, res) => {
      send(res, 200, toScim(req, loadMember(req.scim.orgId, req.params.id)));
    }),
  );

  router.post(
    '/Users',
    wrap((req, res) => {
      const { orgId, org } = req.scim;
      const attrs = readScimAttributes(req.body || {});
      const email = attrs.email || attrs.emailHint || '';
      if (!EMAIL_RE.test(email)) throw new ScimError(400, 'userName phải là email', 'invalidValue');
      if (!isVerifiedSsoDomain(db, orgId, emailDomain(email))) {
        throw new ScimError(400, 'Email phải thuộc tên miền đã xác minh của công ty', 'invalidValue');
      }
      const active = attrs.active !== false;
      let user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
      if (user && db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, user.id)) {
        throw new ScimError(409, 'Người dùng đã có trong công ty', 'uniqueness');
      }
      if (active) assertSeat(orgId, org);
      const now = new Date().toISOString();
      if (!user) {
        const id = `u-scim-${uuid().slice(0, 8)}`;
        const name = (attrs.name || email.split('@')[0]).slice(0, 120);
        db.prepare(
          `INSERT INTO users (id, email, password_hash, role_key, name, role, department, avatar_initials, avatar_color, vibe_emoji, vibe_text, status, xp, active, active_org_id, auth_provider, email_verified, has_password, locale)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          id,
          email,
          hashPassword(uuid()),
          'member',
          name,
          attrs.title || 'Thành viên',
          attrs.department || 'Chưa phân phòng',
          initialsOf(name),
          '#3370FF',
          '🔐',
          '',
          'offline',
          0,
          active ? 1 : 0,
          orgId,
          'scim',
          0,
          0,
          'vi',
        );
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      }
      db.prepare(
        'INSERT INTO organization_members (org_id, user_id, role_key, joined_at, scim_external_id) VALUES (?,?,?,?,?)',
      ).run(orgId, user.id, 'member', now, attrs.externalId ?? null);
      if (!user.active_org_id) db.prepare('UPDATE users SET active_org_id = ? WHERE id = ?').run(orgId, user.id);
      audit(req, 'scim.user_create', user.id, { email, existing_account: user.auth_provider !== 'scim' });
      send(res, 201, toScim(req, loadMember(orgId, user.id)));
    }),
  );

  router.put(
    '/Users/:id',
    wrap((req, res) => {
      const user = loadMember(req.scim.orgId, req.params.id);
      applyChanges(req, user, readScimAttributes(req.body || {}));
      respondWithMember(req, res, 200, user.id);
    }),
  );

  router.patch(
    '/Users/:id',
    wrap((req, res) => {
      const schemas = Array.isArray(req.body?.schemas) ? req.body.schemas : [];
      if (!schemas.includes(PATCH_SCHEMA)) throw new ScimError(400, 'Thiếu schema PatchOp', 'invalidSyntax');
      const user = loadMember(req.scim.orgId, req.params.id);
      applyChanges(req, user, readScimPatch(req.body));
      respondWithMember(req, res, 200, user.id);
    }),
  );

  router.delete(
    '/Users/:id',
    wrap((req, res) => {
      const user = loadMember(req.scim.orgId, req.params.id);
      revokeAccess(req, user);
      res.status(204).end();
    }),
  );

  router.use((req, res) => sendError(res, new ScimError(404, 'Không hỗ trợ tài nguyên này')));
  return router;
}
