import { getPublicOrigin } from '../utils/requestOrigin.mjs';
import crypto from 'node:crypto';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { getUserOrgId, hasPermission, parseCookies, requireAuth, requirePermission, writeAudit } from '../auth.mjs';
import { encryptSecret, secretAad } from '../cryptoVault.mjs';
import { checkOutboundHost } from '../utils/safeOutbound.mjs';
import { parseJson } from '../db.mjs';
import {
  MAIL_PROVIDER_PRESETS,
  ingestExternalEmail,
  processOutboxItem,
  serializeMailAccount,
  syncImapAccount,
  verifyImapAccount,
  verifyInboundSignature,
  verifySmtpAccount,
} from '../mailGateway.mjs';
import {
  mailOAuthBinderCookieName,
  mailOAuthBindingEnabled,
  createOAuthAuthorizationUrl,
  exchangeOAuthCallback,
  getPublicOAuthStatus,
  upsertOrgOAuthApp,
} from '../mailOAuth.mjs';

export function createMailGatewayRouter({ db, broadcast, createNotification }) {
  const router = express.Router();

  function getRequestOrigin(req) {
    return getPublicOrigin(req);
  }

  function binderCookie(req, name, value, maxAgeSec) {
    const secure = getRequestOrigin(req).startsWith('https:');
    // SameSite=None lets desktop / mobile builds (API on another origin) keep it;
    // browsers only allow that on https. Plain http (local dev) uses Lax.
    const sameSite = secure ? 'SameSite=None; Secure' : 'SameSite=Lax';
    return `${name}=${encodeURIComponent(value)}; Path=/api/mail/oauth; Max-Age=${maxAgeSec}; HttpOnly; ${sameSite}`;
  }

  function appendSetCookie(res, cookieStr) {
    const prev = res.getHeader('Set-Cookie');
    if (!prev) res.setHeader('Set-Cookie', [cookieStr]);
    else res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : [String(prev)]), cookieStr]);
  }

  function getPreset(providerId) {
    return MAIL_PROVIDER_PRESETS.find((p) => p.id === providerId) || null;
  }

  function resolveServerSettings(b = {}, fallback = {}) {
    const provider = String(b.provider || fallback.provider || 'custom').trim();
    const preset = getPreset(provider);
    const emailAddr = String(b.email_address ?? fallback.email_address ?? '').trim();
    const smtpHost =
      b.smtp_host !== undefined ? String(b.smtp_host).trim() : String(fallback.smtp_host || preset?.smtp_host || '').trim();
    const smtpPort =
      b.smtp_port !== undefined ? Number(b.smtp_port) : Number(fallback.smtp_port || preset?.smtp_port || 587);
    const smtpSecure =
      b.smtp_secure !== undefined
        ? Boolean(b.smtp_secure)
        : fallback.smtp_secure !== undefined
          ? Boolean(fallback.smtp_secure)
          : Boolean(preset?.smtp_secure);
    const imapHost =
      b.imap_host !== undefined ? String(b.imap_host).trim() : String(fallback.imap_host || preset?.imap_host || '').trim();
    const imapPort =
      b.imap_port !== undefined ? Number(b.imap_port) : Number(fallback.imap_port || preset?.imap_port || 993);
    const imapSecure =
      b.imap_secure !== undefined
        ? Boolean(b.imap_secure)
        : fallback.imap_secure !== undefined
          ? Boolean(fallback.imap_secure)
          : preset?.imap_secure !== undefined
            ? Boolean(preset.imap_secure)
            : true;
    const smtpUser =
      b.smtp_user !== undefined ? String(b.smtp_user).trim() : String(fallback.smtp_user || emailAddr).trim();
    const imapUser =
      b.imap_user !== undefined ? String(b.imap_user).trim() : String(fallback.imap_user || emailAddr).trim();

    return {
      provider,
      email_address: emailAddr,
      smtp_host: smtpHost,
      smtp_port: smtpPort || 587,
      smtp_secure: smtpSecure ? 1 : 0,
      smtp_user: smtpUser,
      imap_host: imapHost,
      imap_port: imapPort || 993,
      imap_secure: imapSecure ? 1 : 0,
      imap_user: imapUser,
    };
  }

  async function verifyConnectivity(acc) {
    const smtp = acc.smtp_host ? await verifySmtpAccount(db, acc) : { ok: false, skipped: true };
    const imap = acc.imap_host ? await verifyImapAccount(db, acc) : { ok: false, skipped: true };
    return {
      ok: Boolean(smtp.ok || imap.ok),
      smtp,
      imap,
    };
  }

  function loadAccessibleAccount(accId, orgId, userId) {
    const row = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(accId, orgId);
    if (!row) return { errorStatus: 404, error: 'Không tìm thấy tài khoản Email' };
    const isPersonalOther = Boolean(row.user_id) && row.user_id !== userId;
    if (isPersonalOther) {
      return { errorStatus: 403, error: 'Bạn không có quyền truy cập hộp thư cá nhân của người khác' };
    }
    return { row };
  }

  // ==================== USER-SCOPED MULTI-ACCOUNT MAIL (OUTLOOK-STYLE) ====================
  router.get('/mail/providers', requireAuth, (_req, res) => {
    res.json({ providers: MAIL_PROVIDER_PRESETS });
  });

  router.get('/mail/accounts', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const unreadRows = db
      .prepare(
        "SELECT COALESCE(account_id, sender_account_id) as acc_id, COUNT(*) as c FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND (owner_user_id = ? OR owner_user_id = 'all') AND folder = 'inbox' AND is_read = 0 AND COALESCE(account_id, sender_account_id) IS NOT NULL GROUP BY COALESCE(account_id, sender_account_id)",
      )
      .all(orgId, req.user.id);
    const unreadMap = new Map(unreadRows.map((r) => [r.acc_id, Number(r.c || 0)]));

    const rows = db
      .prepare(
        "SELECT * FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? AND active = 1 AND (user_id = ? OR user_id IS NULL OR user_id = '') ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, is_default DESC, created_at DESC",
      )
      .all(orgId, req.user.id, req.user.id)
      .map((r) => ({
        ...serializeMailAccount(r),
        can_edit: r.user_id === req.user.id,
        unread_count: unreadMap.get(r.id) || 0,
      }));
    res.json({ accounts: rows });
  });

  router.post('/mail/accounts', requireAuth, async (req, res) => {
    if (req.user.role_key === 'guest') {
      return res.status(403).json({ error: 'Tài khoản khách không có quyền liên kết hộp thư cá nhân' });
    }
    const orgId = getUserOrgId(req);
    const b = req.body || {};
    const cfg = resolveServerSettings(b);
    if (!cfg.email_address || !cfg.email_address.includes('@')) {
      return res.status(400).json({ error: 'Địa chỉ Email không hợp lệ' });
    }
    if (cfg.smtp_host) {
      const c = checkOutboundHost(cfg.smtp_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }
    if (cfg.imap_host) {
      const c = checkOutboundHost(cfg.imap_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }

    const id = `macc-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();

    const rawAppPass = b.app_password !== undefined ? String(b.app_password) : '';
    const rawSmtpPass = b.smtp_pass !== undefined ? String(b.smtp_pass) : rawAppPass;
    const rawImapPass = b.imap_pass !== undefined ? String(b.imap_pass) : rawAppPass;

    const smtpPassEnc = rawSmtpPass
      ? encryptSecret(rawSmtpPass, { db, orgId, aad: secretAad('mail_accounts', 'smtp_pass_enc', id) })
      : '';
    const imapPassEnc = rawImapPass
      ? encryptSecret(rawImapPass, { db, orgId, aad: secretAad('mail_accounts', 'imap_pass_enc', id) })
      : '';
    const webhookSecret = `whmail_${crypto.randomBytes(18).toString('hex')}`;
    const webhookSecretEnc = encryptSecret(webhookSecret, {
      db,
      orgId,
      aad: secretAad('mail_accounts', 'inbound_webhook_secret_enc', id),
    });

    const isDefault = b.is_default ? 1 : 0;
    if (isDefault) {
      db.prepare("UPDATE mail_accounts SET is_default = 0 WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?").run(
        req.user.id,
        orgId,
      );
    }

    const displayName = String(b.display_name || req.user.name || cfg.email_address.split('@')[0]).trim();
    const color = String(b.color || '#0052FF').trim() || '#0052FF';

    db.prepare(
      `INSERT INTO mail_accounts
       (id, org_id, user_id, email_address, display_name, provider, color, scope, is_default, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, imap_host, imap_port, imap_secure, imap_user, imap_pass_enc, inbound_webhook_secret_enc, dkim_selector, dkim_private_key_enc, active, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      req.user.id,
      cfg.email_address,
      displayName,
      cfg.provider,
      color,
      'personal',
      isDefault,
      cfg.smtp_host,
      cfg.smtp_port,
      cfg.smtp_secure,
      cfg.smtp_user,
      smtpPassEnc,
      cfg.imap_host,
      cfg.imap_port,
      cfg.imap_secure,
      cfg.imap_user,
      imapPassEnc,
      webhookSecretEnc,
      '',
      '',
      1,
      'configured',
      now,
      now,
    );

    if (b.tls_allow_self_signed !== undefined) {
      db.prepare('UPDATE mail_accounts SET tls_allow_self_signed = ? WHERE id = ?').run(b.tls_allow_self_signed ? 1 : 0, id);
    }
    let row = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(id);
    let verification = null;
    if (b.verify_now) {
      verification = await verifyConnectivity(row);
      row = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(id);
    }

    res.status(201).json({
      account: {
        ...serializeMailAccount(row),
        can_edit: true,
        unread_count: 0,
      },
      verification,
    });
  });

  router.patch('/mail/accounts/:id', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tài khoản Email' });
    if (existing.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu tài khoản cá nhân mới có quyền chỉnh sửa' });
    }

    const b = req.body || {};
    const cfg = resolveServerSettings(b, existing);
    if (cfg.smtp_host) {
      const c = checkOutboundHost(cfg.smtp_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }
    if (cfg.imap_host) {
      const c = checkOutboundHost(cfg.imap_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }
    const rawAppPass = b.app_password ? String(b.app_password) : '';
    const smtpPassEnc =
      b.smtp_pass !== undefined
        ? b.smtp_pass
          ? encryptSecret(String(b.smtp_pass), { db, orgId, aad: secretAad('mail_accounts', 'smtp_pass_enc', existing.id) })
          : existing.smtp_pass_enc
        : rawAppPass
          ? encryptSecret(rawAppPass, { db, orgId, aad: secretAad('mail_accounts', 'smtp_pass_enc', existing.id) })
          : existing.smtp_pass_enc;
    const imapPassEnc =
      b.imap_pass !== undefined
        ? b.imap_pass
          ? encryptSecret(String(b.imap_pass), { db, orgId, aad: secretAad('mail_accounts', 'imap_pass_enc', existing.id) })
          : existing.imap_pass_enc
        : rawAppPass
          ? encryptSecret(rawAppPass, { db, orgId, aad: secretAad('mail_accounts', 'imap_pass_enc', existing.id) })
          : existing.imap_pass_enc;

    const isDefault = b.is_default !== undefined ? (b.is_default ? 1 : 0) : existing.is_default;
    if (isDefault) {
      db.prepare("UPDATE mail_accounts SET is_default = 0 WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND id != ?").run(
        req.user.id,
        orgId,
        existing.id,
      );
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE mail_accounts
       SET email_address=?, display_name=?, provider=?, color=?, is_default=?, smtp_host=?, smtp_port=?, smtp_secure=?, smtp_user=?, smtp_pass_enc=?,
           imap_host=?, imap_port=?, imap_secure=?, imap_user=?, imap_pass_enc=?, active=?, updated_at=?
       WHERE id=?`,
    ).run(
      cfg.email_address,
      b.display_name !== undefined ? String(b.display_name).trim() : existing.display_name,
      cfg.provider,
      b.color !== undefined ? String(b.color).trim() || '#0052FF' : existing.color || '#0052FF',
      isDefault,
      cfg.smtp_host,
      cfg.smtp_port,
      cfg.smtp_secure,
      cfg.smtp_user,
      smtpPassEnc,
      cfg.imap_host,
      cfg.imap_port,
      cfg.imap_secure,
      cfg.imap_user,
      imapPassEnc,
      b.active !== undefined ? (b.active ? 1 : 0) : existing.active,
      now,
      existing.id,
    );
    if (b.tls_allow_self_signed !== undefined) {
      db.prepare('UPDATE mail_accounts SET tls_allow_self_signed = ? WHERE id = ?').run(b.tls_allow_self_signed ? 1 : 0, existing.id);
    }

    const updated = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(existing.id);
    res.json({
      account: {
        ...serializeMailAccount(updated),
        can_edit: true,
      },
    });
  });

  router.delete('/mail/accounts/:id', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tài khoản Email' });
    if (existing.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu tài khoản cá nhân mới có quyền ngắt kết nối' });
    }
    db.prepare('DELETE FROM mail_accounts WHERE id = ?').run(existing.id);
    res.json({ ok: true });
  });

  router.post('/mail/accounts/:id/test', requireAuth, async (req, res) => {
    const orgId = getUserOrgId(req);
    const { row, errorStatus, error } = loadAccessibleAccount(req.params.id, orgId, req.user.id);
    if (!row) return res.status(errorStatus).json({ error });

    const verification = await verifyConnectivity(row);
    const updated = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(row.id);
    res.status(verification.ok ? 200 : 400).json({
      ...verification,
      account: {
        ...serializeMailAccount(updated),
        can_edit: row.user_id === req.user.id,
      },
    });
  });

  router.post('/mail/accounts/:id/sync', requireAuth, async (req, res) => {
    const orgId = getUserOrgId(req);
    const { row, errorStatus, error } = loadAccessibleAccount(req.params.id, orgId, req.user.id);
    if (!row) return res.status(errorStatus).json({ error });

    const result = await syncImapAccount(db, broadcast, createNotification, row);
    const updated = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(row.id);
    res.status(result.ok ? 200 : 400).json({
      ...result,
      account: {
        ...serializeMailAccount(updated),
        can_edit: row.user_id === req.user.id,
      },
    });
  });

  // ==================== OAUTH2 1-CLICK MAIL CONNECT (GOOGLE / MICROSOFT) ====================
  router.get('/mail/oauth/status', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const origin = getRequestOrigin(req);
    res.json({ providers: getPublicOAuthStatus(db, orgId, origin) });
  });

  router.post('/mail/oauth/start', requireAuth, (req, res) => {
    if (req.user.role_key === 'guest') {
      return res.status(403).json({ error: 'Tài khoản khách không có quyền liên kết hộp thư cá nhân' });
    }
    const orgId = getUserOrgId(req);
    const origin = getRequestOrigin(req);
    const { provider, color = '#0052FF', is_default = false } = req.body || {};
    try {
      const started = createOAuthAuthorizationUrl(db, {
        orgId,
        userId: req.user.id,
        provider: String(provider || '').trim(),
        requestOrigin: origin,
        color,
        isDefault: Boolean(is_default),
      });
      const { binder, ...publicStart } = started;
      if (mailOAuthBindingEnabled()) {
        appendSetCookie(res, binderCookie(req, mailOAuthBinderCookieName(started.state), binder, 600));
      }
      res.json(publicStart);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Không thể khởi tạo phiên OAuth2' });
    }
  });

  router.get('/mail/oauth/callback', async (req, res) => {
    const origin = getRequestOrigin(req);
    const q = req.query || {};
    let resultPayload = { type: 'ekoflow:mail-oauth-complete', ok: false, error: '' };
    let statusCode = 200;

    if (q.error) {
      statusCode = 400;
      resultPayload.error = String(q.error_description || q.error || 'Người dùng đã hủy xác thực OAuth2');
    } else {
      const cookieName = mailOAuthBinderCookieName(String(q.state || ''));
      const binder = parseCookies(req.headers.cookie || '')[cookieName] || '';
      appendSetCookie(res, binderCookie(req, cookieName, '', 0));
      try {
        const { account } = await exchangeOAuthCallback(db, {
          state: String(q.state || ''),
          code: String(q.code || ''),
          requestOrigin: origin,
          binder,
        });
        resultPayload = {
          type: 'ekoflow:mail-oauth-complete',
          ok: true,
          account: { ...serializeMailAccount(account), can_edit: true },
        };
      } catch (err) {
        statusCode = err?.statusCode || 400;
        resultPayload.error = err?.message || 'Liên kết tài khoản Email thất bại';
      }
    }

    const esc = (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(resultPayload).replace(/</g, '\\u003c');
    const headline = resultPayload.ok ? 'Kết nối tài khoản Email thành công!' : 'Không thể kết nối Email';
    const sub = resultPayload.ok
      ? `${esc(resultPayload.account?.email_address || '')} đã sẵn sàng trên EkoMail.`
      : esc(resultPayload.error);

    res.status(statusCode).type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="vi">
<head><meta charset="utf-8" /><title>EkoMail OAuth2</title>
<style>
  body{font-family:Inter,system-ui,sans-serif;background:#F5F8FE;color:#0B1F5C;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}
  .card{background:#fff;border:1px solid #DBE7FF;border-radius:12px;padding:28px;max-width:420px;text-align:center;box-shadow:0 12px 32px rgba(11,31,92,.08)}
  h1{font-size:18px;margin:0 0 8px} p{font-size:13px;color:#5B6785;margin:0 0 18px}
  a{display:inline-block;padding:8px 16px;background:#0052FF;color:#fff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600}
</style></head>
<body>
  <div class="card">
    <h1>${headline}</h1>
    <p>${sub}</p>
    <a href="/">Quay lại EkoFlow</a>
  </div>
  <script>
    try {
      var payload = ${safeJson};
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(payload, window.location.origin);
        setTimeout(function(){ window.close(); }, 350);
      }
    } catch (e) {}
  </script>
</body></html>`);
  });

  router.get('/admin/mail/oauth-apps', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'mail:admin')) {
      return res.status(403).json({ error: 'Không đủ quyền xem cấu hình email' });
    }
    const orgId = getUserOrgId(req);
    const origin = getRequestOrigin(req);
    res.json({ apps: getPublicOAuthStatus(db, orgId, origin) });
  });

  router.put('/admin/mail/oauth-apps/:provider', requireAuth, requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const origin = getRequestOrigin(req);
    const provider = String(req.params.provider || '').trim();
    try {
      const saved = upsertOrgOAuthApp(db, orgId, provider, req.body || {});
      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'mail_oauth_app.updated',
        target_type: 'mail_oauth_app',
        target_id: provider,
        detail: { client_id: saved.client_id, enabled: saved.enabled },
      });
      res.json({ app: saved, apps: getPublicOAuthStatus(db, orgId, origin) });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Không thể lưu ứng dụng OAuth2' });
    }
  });

  router.get('/admin/mail/accounts', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'mail:admin')) {
      return res.status(403).json({ error: 'Không đủ quyền quản lý cổng Email' });
    }
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare("SELECT * FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC")
      .all(orgId)
      .map(serializeMailAccount);
    res.json({ accounts: rows });
  });

  router.post('/admin/mail/accounts', requireAuth, requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const b = req.body || {};
    const emailAddress = String(b.email_address || '').trim();
    if (!emailAddress || !emailAddress.includes('@')) {
      return res.status(400).json({ error: 'Địa chỉ Email cổng gửi/nhận không hợp lệ' });
    }
    if (String(b.smtp_host || '').trim()) {
      const c = checkOutboundHost(String(b.smtp_host).trim(), { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }
    if (String(b.imap_host || '').trim()) {
      const c = checkOutboundHost(String(b.imap_host).trim(), { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }

    const id = `macc-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const webhookSecret = `whmail_${crypto.randomBytes(18).toString('hex')}`;

    const smtpPassEnc = b.smtp_pass
      ? encryptSecret(String(b.smtp_pass), { db, orgId, aad: secretAad('mail_accounts', 'smtp_pass_enc', id) })
      : '';
    const imapPassEnc = b.imap_pass
      ? encryptSecret(String(b.imap_pass), { db, orgId, aad: secretAad('mail_accounts', 'imap_pass_enc', id) })
      : '';
    const dkimKeyEnc = b.dkim_private_key
      ? encryptSecret(String(b.dkim_private_key), { db, orgId, aad: secretAad('mail_accounts', 'dkim_private_key_enc', id) })
      : '';
    const webhookSecretEnc = encryptSecret(webhookSecret, {
      db,
      orgId,
      aad: secretAad('mail_accounts', 'inbound_webhook_secret_enc', id),
    });

    db.prepare(
      `INSERT INTO mail_accounts
       (id, org_id, user_id, email_address, display_name, provider, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, imap_host, imap_port, imap_secure, imap_user, imap_pass_enc, inbound_webhook_secret_enc, dkim_selector, dkim_private_key_enc, active, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      b.user_id || null,
      emailAddress,
      String(b.display_name || 'EkoMail Gateway').trim(),
      String(b.provider || 'smtp_imap'),
      String(b.smtp_host || '').trim(),
      Number(b.smtp_port) || 587,
      b.smtp_secure ? 1 : 0,
      String(b.smtp_user || '').trim(),
      smtpPassEnc,
      String(b.imap_host || '').trim(),
      Number(b.imap_port) || 993,
      b.imap_secure !== undefined ? (b.imap_secure ? 1 : 0) : 1,
      String(b.imap_user || '').trim(),
      imapPassEnc,
      webhookSecretEnc,
      String(b.dkim_selector || '').trim(),
      dkimKeyEnc,
      b.active !== undefined ? (b.active ? 1 : 0) : 1,
      'configured',
      now,
      now,
    );

    const row = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mail_gateway.created',
      target_type: 'mail_account',
      target_id: id,
      detail: { email_address: emailAddress, smtp_host: b.smtp_host || '' },
    });

    res.status(201).json({
      account: serializeMailAccount(row),
      inbound_webhook_secret: webhookSecret,
    });
  });

  router.patch('/admin/mail/accounts/:id', requireAuth, requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy cấu hình cổng Email' });

    const b = req.body || {};
    const nextSmtpHost = b.smtp_host ?? existing.smtp_host;
    const nextImapHost = b.imap_host ?? existing.imap_host;
    if (String(nextSmtpHost || '').trim()) {
      const c = checkOutboundHost(String(nextSmtpHost).trim(), { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }
    if (String(nextImapHost || '').trim()) {
      const c = checkOutboundHost(String(nextImapHost).trim(), { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
      if (!c.ok) return res.status(400).json({ error: c.error, code: 'MAIL_HOST_BLOCKED' });
    }
    const now = new Date().toISOString();
    const smtpPassEnc =
      b.smtp_pass !== undefined
        ? b.smtp_pass
          ? encryptSecret(String(b.smtp_pass), { db, orgId, aad: secretAad('mail_accounts', 'smtp_pass_enc', existing.id) })
          : ''
        : existing.smtp_pass_enc;
    const imapPassEnc =
      b.imap_pass !== undefined
        ? b.imap_pass
          ? encryptSecret(String(b.imap_pass), { db, orgId, aad: secretAad('mail_accounts', 'imap_pass_enc', existing.id) })
          : ''
        : existing.imap_pass_enc;
    const dkimKeyEnc =
      b.dkim_private_key !== undefined
        ? b.dkim_private_key
          ? encryptSecret(String(b.dkim_private_key), { db, orgId, aad: secretAad('mail_accounts', 'dkim_private_key_enc', existing.id) })
          : ''
        : existing.dkim_private_key_enc;

    db.prepare(
      `UPDATE mail_accounts
       SET email_address=?, display_name=?, smtp_host=?, smtp_port=?, smtp_secure=?, smtp_user=?, smtp_pass_enc=?,
           imap_host=?, imap_port=?, imap_secure=?, imap_user=?, imap_pass_enc=?, dkim_selector=?, dkim_private_key_enc=?,
           active=?, updated_at=?
       WHERE id=?`,
    ).run(
      b.email_address ?? existing.email_address,
      b.display_name ?? existing.display_name,
      b.smtp_host ?? existing.smtp_host,
      b.smtp_port !== undefined ? Number(b.smtp_port) : existing.smtp_port,
      b.smtp_secure !== undefined ? (b.smtp_secure ? 1 : 0) : existing.smtp_secure,
      b.smtp_user ?? existing.smtp_user,
      smtpPassEnc,
      b.imap_host ?? existing.imap_host,
      b.imap_port !== undefined ? Number(b.imap_port) : existing.imap_port,
      b.imap_secure !== undefined ? (b.imap_secure ? 1 : 0) : existing.imap_secure,
      b.imap_user ?? existing.imap_user,
      imapPassEnc,
      b.dkim_selector ?? existing.dkim_selector,
      dkimKeyEnc,
      b.active !== undefined ? (b.active ? 1 : 0) : existing.active,
      now,
      existing.id,
    );

    const updated = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(existing.id);
    res.json({ account: serializeMailAccount(updated) });
  });

  router.delete('/admin/mail/accounts/:id', requireAuth, requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy cấu hình cổng Email' });
    db.prepare('DELETE FROM mail_accounts WHERE id = ?').run(existing.id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mail_gateway.deleted',
      target_type: 'mail_account',
      target_id: existing.id,
    });
    res.json({ ok: true });
  });

  router.post('/admin/mail/accounts/:id/test-smtp', requireAuth, requirePermission(db, '*'), async (req, res) => {
    const orgId = getUserOrgId(req);
    const acc = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!acc) return res.status(404).json({ error: 'Không tìm thấy cấu hình cổng Email' });
    const result = await verifySmtpAccount(db, acc);
    const updated = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(acc.id);
    res.status(result.ok ? 200 : 400).json({ ...result, account: serializeMailAccount(updated) });
  });

  router.post('/admin/mail/accounts/:id/sync-imap', requireAuth, async (req, res) => {
    const orgId = getUserOrgId(req);
    const acc = db
      .prepare("SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!acc) return res.status(404).json({ error: 'Không tìm thấy cấu hình cổng Email' });
    const result = await syncImapAccount(db, broadcast, createNotification, acc);
    res.status(result.ok ? 200 : 400).json(result);
  });

  router.get('/mail/outbox', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare("SELECT * FROM mail_outbox WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC LIMIT 80")
      .all(orgId)
      .map((r) => ({
        ...r,
        to_emails: parseJson(r.to_emails_json, []),
        cc_emails: parseJson(r.cc_emails_json, []),
        bcc_emails: parseJson(r.bcc_emails_json, []),
      }));
    res.json({ outbox: rows });
  });

  router.post('/mail/outbox/:id/retry', requireAuth, async (req, res) => {
    const orgId = getUserOrgId(req);
    const item = db
      .prepare("SELECT * FROM mail_outbox WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!item) return res.status(404).json({ error: 'Không tìm thấy tác vụ hàng đợi gửi thư' });
    const result = await processOutboxItem(db, broadcast, item.id);
    res.status(result.ok ? 200 : 400).json(result);
  });

  router.post('/mail/inbound/webhook', (req, res) => {
    const sig = req.headers['x-ekomail-signature'] || '';
    const candidates = [];
    if (req.rawBody && Buffer.isBuffer(req.rawBody)) candidates.push(req.rawBody);
    candidates.push(JSON.stringify(req.body || {}));

    let verified = { ok: false, account: null };
    for (const payloadBufOrStr of candidates) {
      verified = verifyInboundSignature(db, payloadBufOrStr, sig);
      if (verified.ok) break;
    }
    if (!verified.ok) {
      return res.status(401).json({ error: 'Chữ ký X-EkoMail-Signature không hợp lệ' });
    }

    const b = req.body || {};
    if (!b.from_email) {
      return res.status(400).json({ error: 'Thiếu trường from_email trong thư đến' });
    }

    const result = ingestExternalEmail(db, broadcast, createNotification, {
      orgId: verified.account?.org_id || 'org-ekotech',
      account_id: verified.account?.id || null,
      owner_user_id: verified.account?.user_id || null,
      from_email: b.from_email,
      from_name: b.from_name || '',
      to_emails: b.to_emails || [verified.account?.email_address].filter(Boolean),
      cc_emails: b.cc_emails || [],
      subject: b.subject || '(Không có tiêu đề)',
      body_text: b.body_text || b.body || '',
      body_html: b.body_html || '',
      message_id: b.message_id || null,
      in_reply_to: b.in_reply_to || null,
      references_header: b.references_header || b.references || null,
      ics_raw: b.ics_raw || null,
    });

    res.status(result.deduplicated ? 200 : 201).json(result);
  });

  return router;
}
