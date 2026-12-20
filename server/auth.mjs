import crypto from 'node:crypto';
import { v4 as uuid } from 'uuid';

export const DEFAULT_ROLES = {
  admin: {
    label: 'Admin (Toàn quyền)',
    permissions: ['*'],
  },
  manager: {
    label: 'Manager (Trưởng nhóm)',
    permissions: [
      'chat:write',
      'channel:create',
      'cloud:read',
      'cloud:upload',
      'cloud:edit',
      'cloud:delete',
      'cloud:share',
      'task:write',
      'task:delete',
      'attendance:view_all',
      'approval:decide',
      'notes:write',
      'audit:read',
    ],
  },
  member: {
    label: 'Member (Nhân sự)',
    permissions: [
      'chat:write',
      'cloud:read',
      'cloud:upload',
      'cloud:edit',
      'task:write',
      'attendance:self',
      'notes:write',
    ],
  },
  guest: {
    label: 'Guest (CTV / KOC)',
    permissions: ['chat:write', 'cloud:read', 'cloud:upload'],
  },
};

export function parseCookies(headerStr = '') {
  const out = {};
  if (!headerStr) return out;
  for (const part of String(headerStr).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `ekoflow_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600`,
  );
}

export function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    'ekoflow_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
  );
}

export function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(plain, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(plain, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function getRolePermissions(db, roleKey, orgId = null) {
  if (orgId) {
    try {
      const orgRow = db
        .prepare('SELECT permissions_json FROM org_role_permissions WHERE org_id = ? AND role_key = ? LIMIT 1')
        .get(orgId, roleKey);
      if (orgRow) {
        return JSON.parse(orgRow.permissions_json);
      }
    } catch {
      // fall back to global role_permissions
    }
  }
  const row = db.prepare('SELECT permissions_json FROM role_permissions WHERE role_key = ?').get(roleKey);
  if (row) {
    try {
      return JSON.parse(row.permissions_json);
    } catch {
      return [];
    }
  }
  return DEFAULT_ROLES[roleKey]?.permissions || [];
}

export function hasPermission(db, user, perm) {
  if (!user || !user.active) return false;
  if (!user.active_org_id) return false;
  const orgId = user.active_org_id;
  const perms = getRolePermissions(db, user.role_key, orgId);
  if (perms.includes('*')) return true;
  return perms.includes(perm);
}

export const VALID_LOCALES = new Set(['vi', 'en', 'zh']);

export function resolveEffectiveUserLocale(db, user) {
  if (!user) return 'vi';
  const rawUserLoc = String(user.locale || '').trim().toLowerCase();
  if (Number(user.locale_explicit) === 1 && VALID_LOCALES.has(rawUserLoc)) {
    return rawUserLoc;
  }
  try {
    const orgId = user.active_org_id || 'org-ekotech';
    const orgRow = db.prepare('SELECT default_locale, policies_json FROM organizations WHERE id = ?').get(orgId);
    const rawOrgLoc = String(orgRow?.default_locale || '').trim().toLowerCase();
    if (VALID_LOCALES.has(rawOrgLoc)) return rawOrgLoc;
  } catch {
    // ignore if table/column not ready
  }
  return VALID_LOCALES.has(rawUserLoc) ? rawUserLoc : 'vi';
}

export function sanitizeUser(u, effectiveLocale = null) {
  if (!u) return null;
  const { password_hash, qr_token, totp_secret_enc, ...rest } = u;
  const rawLoc = String(effectiveLocale || rest.locale || 'vi').trim().toLowerCase();
  return {
    ...rest,
    locale: VALID_LOCALES.has(rawLoc) ? rawLoc : 'vi',
    locale_explicit: Boolean(rest.locale_explicit),
    email_verified: Boolean(rest.email_verified),
    has_password: rest.has_password === undefined ? true : Boolean(rest.has_password),
    active: Boolean(rest.active),
    must_change_password: Boolean(rest.must_change_password),
    is_platform_admin: Boolean(rest.is_platform_admin),
    totp_enabled: Boolean(rest.totp_enabled),
    show_last_seen: rest.show_last_seen === undefined ? true : Number(rest.show_last_seen) !== 0,
    last_seen_at: rest.show_last_seen !== undefined && Number(rest.show_last_seen) === 0 ? null : rest.last_seen_at ?? null,
  };
}

export function getUserOrgId(req) {
  return req?.user?.active_org_id || null;
}

export function hashSessionToken(rawToken) {
  return `sha256:${crypto.createHash('sha256').update(String(rawToken || '')).digest('hex')}`;
}

function computeAuditEntryHash({ prevHash, orgId, actorId, action, targetType, targetId, detailJson, createdAt }) {
  const input = `${prevHash}|${orgId}|${actorId}|${action}|${targetType}|${targetId ?? ''}|${detailJson}|${createdAt}`;
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function verifyAuditChain(db, orgId = 'org-ekotech') {
  const oid = orgId || 'org-ekotech';
  const totalRow = db
    .prepare("SELECT COUNT(*) as c FROM audit_logs WHERE COALESCE(org_id, 'org-ekotech') = ?")
    .get(oid);
  const rows = db
    .prepare(
      "SELECT id, org_id, actor_id, action, target_type, target_id, detail_json, created_at, prev_hash, entry_hash FROM audit_logs WHERE COALESCE(org_id, 'org-ekotech') = ? AND entry_hash IS NOT NULL ORDER BY rowid ASC",
    )
    .all(oid);

  let expectedPrev = null;
  for (const r of rows) {
    if (expectedPrev === null) {
      if (!r.prev_hash) {
        return { valid: false, checked: 0, total: totalRow?.c || 0, broken_id: r.id, reason: 'Thiếu prev_hash khởi đầu chuỗi' };
      }
    } else if (r.prev_hash !== expectedPrev) {
      return { valid: false, checked: rows.indexOf(r), total: totalRow?.c || 0, broken_id: r.id, reason: 'Liên kết prev_hash không khớp bản ghi trước' };
    }
    const calc = computeAuditEntryHash({
      prevHash: r.prev_hash,
      orgId: r.org_id || oid,
      actorId: r.actor_id,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      detailJson: r.detail_json || '{}',
      createdAt: r.created_at,
    });
    if (calc !== r.entry_hash) {
      return { valid: false, checked: rows.indexOf(r), total: totalRow?.c || 0, broken_id: r.id, reason: 'Dữ liệu nhật ký không khớp mã băm toàn vẹn' };
    }
    expectedPrev = r.entry_hash;
  }

  return {
    valid: true,
    checked: rows.length,
    total: totalRow?.c || 0,
    broken_id: null,
    reason: null,
  };
}

export function writeAudit(db, { actor_id, org_id = null, action, target_type, target_id = null, detail = {} }) {
  try {
    let resolvedOrgId = org_id;
    if (!resolvedOrgId && actor_id && actor_id !== 'system') {
      const actor = db.prepare('SELECT active_org_id FROM users WHERE id = ?').get(actor_id);
      resolvedOrgId = actor?.active_org_id || null;
    }
    const oid = resolvedOrgId || 'org-ekotech';
    const actor = actor_id || 'system';
    const detailJson = JSON.stringify(detail || {});
    const createdAt = new Date().toISOString();
    const last = db
      .prepare("SELECT entry_hash FROM audit_logs WHERE COALESCE(org_id, 'org-ekotech') = ? AND entry_hash IS NOT NULL ORDER BY rowid DESC LIMIT 1")
      .get(oid);
    const prevHash = last?.entry_hash || 'GENESIS';
    const entryHash = computeAuditEntryHash({
      prevHash,
      orgId: oid,
      actorId: actor,
      action,
      targetType: target_type,
      targetId: target_id,
      detailJson,
      createdAt,
    });

    db.prepare(
      'INSERT INTO audit_logs (id, org_id, actor_id, action, target_type, target_id, detail_json, created_at, prev_hash, entry_hash) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      `aud-${uuid().slice(0, 8)}`,
      oid,
      actor,
      action,
      target_type,
      target_id,
      detailJson,
      createdAt,
      prevHash,
      entryHash,
    );
  } catch {
    // non-fatal
  }
}

let sessionCreatedHook = null;

export function onSessionCreated(fn) {
  sessionCreatedHook = typeof fn === 'function' ? fn : null;
}

export function createSession(db, userId, meta = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const storedToken = hashSessionToken(token);
  const tokenPrefix = token.slice(0, 12);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + 14 * 24 * 3600 * 1000).toISOString();
  const deviceInfo = String(meta.deviceInfo || 'Web Browser').slice(0, 120);
  const ipAddress = String(meta.ipAddress || 'local').slice(0, 64);
  const authMethod = meta.authMethod ? String(meta.authMethod).slice(0, 32) : null;

  db.prepare(
    'INSERT INTO sessions (token, token_prefix, user_id, expires_at, created_at, device_info, ip_address, last_active_at, auth_method) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(storedToken, tokenPrefix, userId, expiresAt, nowIso, deviceInfo, ipAddress, nowIso, authMethod);
  if (sessionCreatedHook && !meta.silent) {
    try {
      sessionCreatedHook({ userId, deviceInfo, ipAddress, authMethod });
    } catch (err) {
      console.error('[auth] session hook failed', err?.message || err);
    }
  }
  return token;
}

function sessionOutlivedOrgLimit(db, sess, orgId) {
  try {
    const row = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId);
    const days = Math.trunc(Number(JSON.parse(row?.policies_json || '{}')?.session_ttl_days));
    if (!Number.isFinite(days) || days < 1) return false;
    const started = new Date(sess.created_at).getTime();
    return Number.isFinite(started) && Date.now() - started > Math.min(days, 90) * 24 * 3600 * 1000;
  } catch {
    return false;
  }
}

export function validateSessionToken(db, token) {
  if (!token || typeof token !== 'string') return null;
  const hashed = hashSessionToken(token);
  const sess = db.prepare('SELECT * FROM sessions WHERE token = ? OR token = ? LIMIT 1').get(hashed, token);
  if (!sess || new Date(sess.expires_at).getTime() <= Date.now()) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
  if (!user || !user.active) return null;
  let activeOrgId = user.active_org_id || null;
  let effectiveRoleKey = user.role_key || 'member';
  try {
    if (activeOrgId) {
      const mem = db
        .prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ? LIMIT 1')
        .get(activeOrgId, user.id);
      if (mem?.role_key) {
        effectiveRoleKey = mem.role_key;
      }
    } else {
      const firstMem = db
        .prepare('SELECT org_id, role_key FROM organization_members WHERE user_id = ? ORDER BY joined_at ASC LIMIT 1')
        .get(user.id);
      if (firstMem?.org_id) {
        activeOrgId = firstMem.org_id;
        effectiveRoleKey = firstMem.role_key || 'member';
        db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(activeOrgId, effectiveRoleKey, user.id);
      }
    }
  } catch {
    // ignore if table not ready
  }
  if (activeOrgId && sessionOutlivedOrgLimit(db, sess, activeOrgId)) return null;
  const hydratedUser = { ...user, active_org_id: activeOrgId, role_key: effectiveRoleKey };
  const effectiveLocale = resolveEffectiveUserLocale(db, hydratedUser);
  return {
    user: sanitizeUser(hydratedUser, effectiveLocale),
    permissions: activeOrgId ? getRolePermissions(db, effectiveRoleKey, activeOrgId) : [],
    session: sess,
  };
}

const QUERY_TOKEN_PATHS = [
  /^\/uploads\/[^/]+$/,
  /^\/api\/cloud\/files\/[^/]+\/(content|raw)$/,
  /^\/api\/mesh\/manifests\/[^/]+\/reconstruct$/,
  /^\/api\/huddles\/recordings\/[^/]+\/stream$/,
  /^\/api\/calendar\/export\.ics$/,
  /^\/api\/admin\/audit-logs\/export$/,
  /^\/api\/admin\/vault\/backups\/[^/]+\/download$/,
];

export function isQueryTokenAllowed(req) {
  const method = String(req?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const p = String(req?.originalUrl || req?.url || '').split('?')[0];
  return QUERY_TOKEN_PATHS.some((re) => re.test(p));
}

export function attachUser(db) {
  return (req, _res, next) => {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    // A token in the URL ends up in logs, history and caches, so it is only accepted for
    // plain GET/HEAD reads of resources that <img>/<a>/<video> tags must load directly.
    const queryToken =
      typeof req.query?.token === 'string' && isQueryTokenAllowed(req) ? req.query.token : null;
    const cookieToken = parseCookies(req.headers.cookie).ekoflow_session || null;
    const token = bearer || queryToken || cookieToken;

    req.authToken = token;
    req.user = null;
    req.userPermissions = [];
    req.session = null;
    req.activeOrgStatus = 'active';

    if (token) {
      const validated = validateSessionToken(db, token);
      if (validated) {
        req.user = validated.user;
        req.userPermissions = validated.permissions;
        req.session = validated.session;
        try {
          const orgRow = db
            .prepare('SELECT status FROM organizations WHERE id = ?')
            .get(validated.user.active_org_id || 'org-ekotech');
          req.activeOrgStatus = orgRow?.status || 'active';
        } catch {
          req.activeOrgStatus = 'active';
        }

        const lastMs = validated.session.last_active_at ? new Date(validated.session.last_active_at).getTime() : 0;
        if (Date.now() - lastMs > 60 * 1000) {
          try {
            db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(new Date().toISOString(), validated.session.token);
          } catch {
            // non-fatal
          }
        }
      }
    }
    next();
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục' });
  }
  const p = String(req.originalUrl || req.url || '');
  if (req.activeOrgStatus === 'suspended' && !req.user.is_platform_admin) {
    if (
      !p.startsWith('/api/auth') &&
      !p.startsWith('/api/orgs') &&
      !p.startsWith('/api/platform') &&
      !p.startsWith('/api/support') &&
      !p.startsWith('/api/bootstrap')
    ) {
      return res.status(403).json({
        error: 'Tổ chức đang tạm ngưng hoạt động — vui lòng liên hệ EkoTech Support',
      });
    }
  }
  if (req.user.must_change_password && !p.startsWith('/api/auth') && !p.startsWith('/api/bootstrap')) {
    return res.status(403).json({
      error: 'Bạn cần đổi mật khẩu tạm trước khi sử dụng hệ thống',
      code: 'MUST_CHANGE_PASSWORD',
      must_change_password: true,
    });
  }
  next();
}

export function requireNonGuest(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục' });
  }
  if (req.user.role_key === 'guest') {
    return res.status(403).json({ error: 'Tài khoản Khách không có quyền thực hiện thao tác ghi này' });
  }
  next();
}

export function requirePermission(db, perm) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục' });
    }
    if (!hasPermission(db, req.user, perm)) {
      return res.status(403).json({ error: `Không đủ quyền (${perm}) để thực hiện thao tác này` });
    }
    next();
  };
}

export function getPlatformOpsKey() {
  const configured = String(process.env.EKOFLOW_PLATFORM_OPS_KEY || '').trim();
  // No built-in fallback key: a public default would let any signed-in user act as a
  // platform operator on any server started without NODE_ENV=production (e.g. desktop).
  return configured;
}

export function hasPlatformOpsHeader(req) {
  const provided = String(req?.headers?.['x-platform-ops-key'] || '').trim();
  const expected = getPlatformOpsKey();
  if (!provided || !expected) return false;
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function isPlatformOperator(req) {
  return Boolean(hasPlatformOpsHeader(req) || req?.user?.is_platform_admin);
}

export function requirePlatformOperator(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục' });
  }
  if (!isPlatformOperator(req)) {
    return res.status(403).json({ error: 'Quyền vận hành hạ tầng nền tảng bị hạn chế' });
  }
  next();
}
