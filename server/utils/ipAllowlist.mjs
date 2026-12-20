import net from 'node:net';
import { parseJson } from '../db.mjs';

const MAX_RULES = 100;

function parseRule(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const [addr, prefixRaw] = text.split('/');
  const family = net.isIP(addr);
  if (!family) return null;
  if (prefixRaw === undefined) return { text: addr, addr, family, prefix: family === 4 ? 32 : 128 };
  if (!/^\d{1,3}$/.test(prefixRaw)) return null;
  const prefix = Number(prefixRaw);
  if (prefix < 0 || prefix > (family === 4 ? 32 : 128)) return null;
  return { text: `${addr}/${prefix}`, addr, family, prefix };
}

export function normalizeAllowlist(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\s,;]+/);
  const rules = [];
  const invalid = [];
  for (const raw of list) {
    if (!String(raw || '').trim()) continue;
    const rule = parseRule(raw);
    if (!rule) invalid.push(String(raw).trim());
    else if (!rules.includes(rule.text)) rules.push(rule.text);
  }
  return { rules: rules.slice(0, MAX_RULES), invalid, truncated: rules.length > MAX_RULES };
}

export function ipMatchesAllowlist(ip, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return true;
  const family = net.isIP(String(ip || ''));
  if (!family) return false;
  const list = new net.BlockList();
  for (const text of rules) {
    const rule = parseRule(text);
    if (!rule) continue;
    list.addSubnet(rule.addr, rule.prefix, rule.family === 4 ? 'ipv4' : 'ipv6');
  }
  return list.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

export function getOrgAllowlist(db, orgId) {
  const row = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId || 'org-ekotech');
  const p = parseJson(row?.policies_json, {}) || {};
  return Array.isArray(p.login_ip_allowlist) ? p.login_ip_allowlist : [];
}

export function isUserIpBlocked(db, user, ip) {
  if (!user || user.is_platform_admin) return false;
  return !ipMatchesAllowlist(ip, getOrgAllowlist(db, user.active_org_id || 'org-ekotech'));
}

const EXEMPT_PATHS = [/^\/api\/auth\/logout$/, /^\/api\/orgs(\/switch)?$/, /^\/api\/health/];

export function enforceOrgIpAllowlist(db, getClientIp) {
  return (req, res, next) => {
    if (!req.user) return next();
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    if (!path.startsWith('/api/') || EXEMPT_PATHS.some((re) => re.test(path))) return next();
    const ip = getClientIp(req);
    if (!isUserIpBlocked(db, req.user, ip)) return next();
    return res.status(403).json({
      error: `Công ty chỉ cho phép dùng EkoFlow từ mạng đã đăng ký. Địa chỉ hiện tại (${ip}) không nằm trong danh sách.`,
      code: 'IP_NOT_ALLOWED',
      ip,
    });
  };
}
