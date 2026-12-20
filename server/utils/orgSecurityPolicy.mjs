import { parseJson } from '../db.mjs';

export const DEFAULT_SESSION_TTL_DAYS = 14;
const TWO_FACTOR_MODES = new Set(['off', 'admins', 'all']);

export function normalizeSessionTtlDays(value) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_SESSION_TTL_DAYS;
  return Math.min(n, 90);
}

export function normalizeTwoFactorMode(value) {
  const mode = String(value || '').trim();
  return TWO_FACTOR_MODES.has(mode) ? mode : 'off';
}

export function getOrgSecurityPolicy(db, orgId) {
  const row = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId || 'org-ekotech');
  const p = parseJson(row?.policies_json, {}) || {};
  const twoFactor = p.require_2fa !== undefined ? normalizeTwoFactorMode(p.require_2fa) : p.require_2fa_admin ? 'admins' : 'off';
  return {
    twoFactor,
    sessionTtlDays: p.session_ttl_days === undefined ? DEFAULT_SESSION_TTL_DAYS : normalizeSessionTtlDays(p.session_ttl_days),
  };
}

export function twoFactorRequiredFor(db, user) {
  if (!user) return false;
  const { twoFactor } = getOrgSecurityPolicy(db, user.active_org_id || 'org-ekotech');
  if (twoFactor === 'all') return true;
  if (twoFactor === 'admins') return user.role_key === 'admin';
  return false;
}

const EXEMPT_PATHS = [/^\/api\/auth\//, /^\/api\/bootstrap$/, /^\/api\/orgs(\/switch)?$/, /^\/api\/health/];

export function enforceOrgTwoFactor(db) {
  return (req, res, next) => {
    if (!req.user || req.user.totp_enabled) return next();
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    if (!path.startsWith('/api/') || EXEMPT_PATHS.some((re) => re.test(path))) return next();
    if (!twoFactorRequiredFor(db, req.user)) return next();
    return res.status(403).json({
      error: 'Công ty yêu cầu bật xác thực hai lớp (2FA) trước khi tiếp tục.',
      code: 'TWO_FACTOR_REQUIRED',
    });
  };
}
