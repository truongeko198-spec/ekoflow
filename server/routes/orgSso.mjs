import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import { requirePermission, writeAudit } from '../auth.mjs';
import { discoverOidc, normalizeIssuer } from '../utils/oidc.mjs';
import {
  checkDomainTxt,
  getSsoConfigRow,
  listSsoDomains,
  newVerifyToken,
  normalizeDomain,
  sealClientSecret,
  SSO_TXT_PREFIX,
} from '../utils/orgSso.mjs';
import { getPublicOrigin } from '../utils/requestOrigin.mjs';
import { hashScimToken } from './scim.mjs';

const SSO_ROLES = new Set(['member', 'guest']);
const MAX_DOMAINS = 20;

export function ssoRedirectUri(req) {
  return String(process.env.EKOFLOW_SSO_REDIRECT_URI || '').trim() || `${getPublicOrigin(req)}/api/auth/sso/callback`;
}

// Operators running a closed test setup can answer TXT lookups from a JSON file.
function txtResolver() {
  const file = String(process.env.EKOFLOW_SSO_DNS_OVERRIDE_FILE || '').trim();
  if (!file) return undefined;
  return async (domain) => {
    const map = JSON.parse(fs.readFileSync(file, 'utf8'));
    const records = map[domain];
    if (!records) throw new Error('ENOTFOUND');
    return records.map((r) => [String(r)]);
  };
}

export function createOrgSsoRouter({ db }) {
  const router = express.Router();
  const adminOnly = requirePermission(db, '*');
  const orgOf = (req) => req.user?.active_org_id || 'org-ekotech';

  function view(req) {
    const orgId = orgOf(req);
    const row = getSsoConfigRow(db, orgId);
    return {
      config: row
        ? {
            issuer: row.issuer,
            client_id: row.client_id,
            has_secret: Boolean(row.client_secret_enc),
            enabled: Number(row.enabled) === 1,
            enforce: Number(row.enforce) === 1,
            default_role: row.default_role,
            updated_at: row.updated_at,
          }
        : null,
      domains: listSsoDomains(db, orgId).map((d) => ({
        domain: d.domain,
        verified: Boolean(d.verified_at),
        verified_at: d.verified_at,
        txt_name: d.domain,
        txt_value: `${SSO_TXT_PREFIX}${d.verify_token}`,
      })),
      redirect_uri: ssoRedirectUri(req),
    };
  }

  function audit(req, action, detail) {
    const orgId = orgOf(req);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action, target_type: 'org', target_id: orgId, detail });
  }

  router.get('/admin/sso', adminOnly, (req, res) => {
    res.json(view(req));
  });

  router.put('/admin/sso', adminOnly, async (req, res) => {
    const orgId = orgOf(req);
    const body = req.body || {};
    const current = getSsoConfigRow(db, orgId);
    const issuer = normalizeIssuer(body.issuer ?? current?.issuer);
    if (!issuer) return res.status(400).json({ error: 'Issuer phải là địa chỉ https hợp lệ', code: 'SSO_ISSUER_INVALID' });
    const clientId = String(body.client_id ?? current?.client_id ?? '').trim();
    if (!clientId || clientId.length > 256) return res.status(400).json({ error: 'Client ID không hợp lệ', code: 'SSO_CLIENT_ID_INVALID' });
    const newSecret = body.client_secret === undefined ? null : String(body.client_secret || '').trim();
    if (newSecret !== null && (newSecret.length < 1 || newSecret.length > 1024)) {
      return res.status(400).json({ error: 'Client secret không hợp lệ', code: 'SSO_SECRET_INVALID' });
    }
    const enabled = body.enabled === undefined ? Number(current?.enabled) === 1 : Boolean(body.enabled);
    const enforce = enabled && (body.enforce === undefined ? Number(current?.enforce) === 1 : Boolean(body.enforce));
    const defaultRole = String(body.default_role ?? current?.default_role ?? 'member');
    if (!SSO_ROLES.has(defaultRole)) return res.status(400).json({ error: 'Vai trò mặc định không hợp lệ', code: 'SSO_ROLE_INVALID' });

    const hasSecret = Boolean(newSecret || current?.client_secret_enc);
    if (enabled) {
      if (!hasSecret) return res.status(400).json({ error: 'Cần nhập client secret trước khi bật', code: 'SSO_SECRET_REQUIRED' });
      const verified = listSsoDomains(db, orgId).some((d) => d.verified_at);
      if (!verified) {
        return res.status(400).json({ error: 'Cần xác minh ít nhất một tên miền trước khi bật', code: 'SSO_DOMAIN_REQUIRED' });
      }
    }
    if (enabled || issuer !== current?.issuer) {
      try {
        await discoverOidc(issuer, { fresh: true });
      } catch (err) {
        return res.status(400).json({ error: err?.message || 'Không đọc được cấu hình OpenID', code: err?.code || 'SSO_DISCOVERY_FAILED' });
      }
    }

    const now = new Date().toISOString();
    const secretEnc = newSecret ? sealClientSecret(db, orgId, newSecret) : current?.client_secret_enc || null;
    db.prepare(
      `INSERT INTO org_sso_configs (org_id, issuer, client_id, client_secret_enc, enabled, enforce, default_role, updated_by, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(org_id) DO UPDATE SET issuer = excluded.issuer, client_id = excluded.client_id,
         client_secret_enc = excluded.client_secret_enc, enabled = excluded.enabled, enforce = excluded.enforce,
         default_role = excluded.default_role, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).run(orgId, issuer, clientId, secretEnc, enabled ? 1 : 0, enforce ? 1 : 0, defaultRole, req.user.id, now);
    audit(req, 'org.sso_update', { issuer, client_id: clientId, enabled, enforce, default_role: defaultRole, secret: newSecret ? 'set' : 'kept' });
    res.json(view(req));
  });

  router.delete('/admin/sso', adminOnly, (req, res) => {
    const orgId = orgOf(req);
    db.prepare('DELETE FROM org_sso_configs WHERE org_id = ?').run(orgId);
    db.prepare('DELETE FROM org_sso_domains WHERE org_id = ?').run(orgId);
    audit(req, 'org.sso_remove', {});
    res.json(view(req));
  });

  router.post('/admin/sso/domains', adminOnly, (req, res) => {
    const orgId = orgOf(req);
    const domain = normalizeDomain(req.body?.domain);
    if (!domain) return res.status(400).json({ error: 'Tên miền không hợp lệ', code: 'SSO_DOMAIN_INVALID' });
    const count = db.prepare('SELECT COUNT(*) AS n FROM org_sso_domains WHERE org_id = ?').get(orgId).n;
    if (Number(count) >= MAX_DOMAINS) return res.status(400).json({ error: `Tối đa ${MAX_DOMAINS} tên miền`, code: 'SSO_DOMAIN_LIMIT' });
    const taken = db
      .prepare('SELECT 1 FROM org_sso_domains WHERE domain = ? AND org_id != ? AND verified_at IS NOT NULL')
      .get(domain, orgId);
    if (taken) return res.status(409).json({ error: 'Tên miền này đã được một công ty khác xác minh', code: 'SSO_DOMAIN_TAKEN' });
    db.prepare(
      'INSERT OR IGNORE INTO org_sso_domains (org_id, domain, verify_token, verified_at, created_at) VALUES (?,?,?,NULL,?)',
    ).run(orgId, domain, newVerifyToken(), new Date().toISOString());
    audit(req, 'org.sso_domain_add', { domain });
    res.status(201).json(view(req));
  });

  router.post('/admin/sso/domains/:domain/verify', adminOnly, async (req, res) => {
    const orgId = orgOf(req);
    const domain = normalizeDomain(req.params.domain);
    const row = domain && db.prepare('SELECT * FROM org_sso_domains WHERE org_id = ? AND domain = ?').get(orgId, domain);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy tên miền', code: 'SSO_DOMAIN_NOT_FOUND' });
    if (row.verified_at) return res.json(view(req));
    const taken = db
      .prepare('SELECT 1 FROM org_sso_domains WHERE domain = ? AND org_id != ? AND verified_at IS NOT NULL')
      .get(domain, orgId);
    if (taken) return res.status(409).json({ error: 'Tên miền này đã được một công ty khác xác minh', code: 'SSO_DOMAIN_TAKEN' });
    const ok = await checkDomainTxt(domain, row.verify_token, { resolveTxt: txtResolver() });
    if (!ok) {
      return res.status(400).json({ error: 'Chưa thấy bản ghi TXT đúng trên tên miền. DNS có thể mất vài phút để cập nhật.', code: 'SSO_DOMAIN_TXT_MISSING' });
    }
    db.prepare('UPDATE org_sso_domains SET verified_at = ? WHERE org_id = ? AND domain = ?').run(new Date().toISOString(), orgId, domain);
    audit(req, 'org.sso_domain_verify', { domain });
    res.json(view(req));
  });

  router.delete('/admin/sso/domains/:domain', adminOnly, (req, res) => {
    const orgId = orgOf(req);
    const domain = normalizeDomain(req.params.domain);
    if (!domain) return res.status(404).json({ error: 'Không tìm thấy tên miền', code: 'SSO_DOMAIN_NOT_FOUND' });
    db.prepare('DELETE FROM org_sso_domains WHERE org_id = ? AND domain = ?').run(orgId, domain);
    const anyVerified = db.prepare('SELECT 1 FROM org_sso_domains WHERE org_id = ? AND verified_at IS NOT NULL').get(orgId);
    if (!anyVerified) db.prepare('UPDATE org_sso_configs SET enabled = 0, enforce = 0 WHERE org_id = ?').run(orgId);
    audit(req, 'org.sso_domain_remove', { domain });
    res.json(view(req));
  });

  function scimView(req) {
    const row = db.prepare('SELECT created_at, last_used_at FROM org_scim_tokens WHERE org_id = ?').get(orgOf(req));
    return {
      enabled: Boolean(row),
      created_at: row?.created_at || null,
      last_used_at: row?.last_used_at || null,
      base_url: `${getPublicOrigin(req)}/scim/v2`,
    };
  }

  router.get('/admin/scim', adminOnly, (req, res) => {
    res.json(scimView(req));
  });

  // Creating a token replaces the previous one. The token is shown once and only its hash is kept.
  router.post('/admin/scim/token', adminOnly, (req, res) => {
    const orgId = orgOf(req);
    const token = `scim_${crypto.randomBytes(32).toString('base64url')}`;
    db.prepare(
      `INSERT INTO org_scim_tokens (org_id, token_hash, created_by, created_at, last_used_at) VALUES (?,?,?,?,NULL)
       ON CONFLICT(org_id) DO UPDATE SET token_hash = excluded.token_hash, created_by = excluded.created_by,
         created_at = excluded.created_at, last_used_at = NULL`,
    ).run(orgId, hashScimToken(token), req.user.id, new Date().toISOString());
    audit(req, 'org.scim_token_create', {});
    res.status(201).json({ ...scimView(req), token });
  });

  router.delete('/admin/scim/token', adminOnly, (req, res) => {
    db.prepare('DELETE FROM org_scim_tokens WHERE org_id = ?').run(orgOf(req));
    audit(req, 'org.scim_token_revoke', {});
    res.json(scimView(req));
  });

  return router;
}
