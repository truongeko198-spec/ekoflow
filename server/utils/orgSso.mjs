// Company single sign-on (OpenID Connect): configuration, verified email domains, and which
// accounts a company's identity provider may sign in.
import crypto from 'node:crypto';
import dns from 'node:dns';
import { decryptSecret, encryptSecret, secretAad } from '../cryptoVault.mjs';
import { otherCompanyIds } from './orgMembership.mjs';

export const SSO_TXT_PREFIX = 'ekoflow-verify=';
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeDomain(raw) {
  const d = String(raw || '').trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
  return DOMAIN_RE.test(d) ? d : null;
}

export function emailDomain(email) {
  return String(email || '').trim().toLowerCase().split('@')[1] || '';
}

export function getSsoConfigRow(db, orgId) {
  return db.prepare('SELECT * FROM org_sso_configs WHERE org_id = ?').get(orgId) || null;
}

export function listSsoDomains(db, orgId) {
  return db.prepare('SELECT domain, verify_token, verified_at, created_at FROM org_sso_domains WHERE org_id = ? ORDER BY domain').all(orgId);
}

export function readClientSecret(db, row) {
  if (!row?.client_secret_enc) return '';
  return decryptSecret(row.client_secret_enc, {
    db,
    orgId: row.org_id,
    aad: secretAad('org_sso_configs', 'client_secret_enc', row.org_id),
  });
}

export function sealClientSecret(db, orgId, secret) {
  return encryptSecret(secret, { db, orgId, aad: secretAad('org_sso_configs', 'client_secret_enc', orgId) });
}

export function newVerifyToken() {
  return crypto.randomBytes(18).toString('base64url');
}

// The company whose verified domain matches the email and whose sign-in is switched on.
export function findSsoOrgForEmail(db, email) {
  const domain = emailDomain(email);
  if (!domain) return null;
  return (
    db
      .prepare(
        `SELECT c.*, d.domain FROM org_sso_domains d
         JOIN org_sso_configs c ON c.org_id = d.org_id
         JOIN organizations o ON o.id = d.org_id
         WHERE d.domain = ? AND d.verified_at IS NOT NULL AND c.enabled = 1 AND COALESCE(o.status, 'active') = 'active'
         LIMIT 1`,
      )
      .get(domain) || null
  );
}

export function isVerifiedSsoDomain(db, orgId, domain) {
  return Boolean(
    db.prepare('SELECT 1 FROM org_sso_domains WHERE org_id = ? AND domain = ? AND verified_at IS NOT NULL').get(orgId, domain),
  );
}

// A company's identity provider controls an account only while the account belongs to that
// company alone; otherwise it could reach into the user's other companies.
export function belongsOnlyTo(db, userId, orgId) {
  return otherCompanyIds(db, userId, orgId).length === 0;
}

// Password and email-code sign-in are refused for accounts that must use the company's SSO.
// The company founder keeps password sign-in so a broken provider cannot lock everyone out.
export function ssoRequiredFor(db, user) {
  if (!user?.email) return null;
  const cfg = findSsoOrgForEmail(db, user.email);
  if (!cfg || Number(cfg.enforce) !== 1) return null;
  const org = db.prepare('SELECT name, founder_user_id FROM organizations WHERE id = ?').get(cfg.org_id);
  if (org?.founder_user_id && org.founder_user_id === user.id) return null;
  if (!belongsOnlyTo(db, user.id, cfg.org_id)) return null;
  return { org_id: cfg.org_id, org_name: org?.name || '' };
}

export async function checkDomainTxt(domain, token, { resolveTxt = dns.promises.resolveTxt, timeoutMs = 5000 } = {}) {
  const expected = `${SSO_TXT_PREFIX}${token}`;
  let timer;
  try {
    const records = await Promise.race([
      resolveTxt(domain),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
    return (records || []).some((chunks) => (Array.isArray(chunks) ? chunks.join('') : String(chunks)).trim() === expected);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
