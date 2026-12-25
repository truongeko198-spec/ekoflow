import { getPublicOrigin } from '../utils/requestOrigin.mjs';
import { describeDevice } from '../utils/deviceLabel.mjs';
import { twoFactorRequiredFor } from '../utils/orgSecurityPolicy.mjs';
import crypto from 'node:crypto';
import express from 'express';
import { v4 as uuid } from 'uuid';
import {
  clearSessionCookie,
  createSession,
  getRolePermissions,
  hashPassword,
  hashSessionToken,
  hasPermission,
  issueMediaTicket,
  requireAuth,
  resolveEffectiveUserLocale,
  sanitizeUser,
  setSessionCookie,
  VALID_LOCALES,
  verifyPassword,
  writeAudit,
} from '../auth.mjs';
import { createLoginRateLimiter } from '../middleware/rateLimit.mjs';
import { disconnectRevokedSessions } from '../ws.mjs';
import { decryptSecret, encryptSecret, ensureOrgDek, secretAad } from '../cryptoVault.mjs';
import { parseJson, provisionStartupStarterKit } from '../db.mjs';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '../utils/totp.mjs';
import { getPlanStorageQuotaBytes } from '../utils/planConfig.mjs';
import { getPilotMailDriverStatus, sendPilotOtpMail } from '../utils/pilotMailer.mjs';
import { getClientIp, isLoopbackIp } from '../utils/clientIp.mjs';
import { hashOtpCode } from '../utils/otpSecret.mjs';
import { isEmailVerified } from '../utils/orgMembership.mjs';
import { countOrgActiveUsers, FREE_SEAT_LIMIT } from './billing.mjs';
import { buildAuthorizeUrl, discoverOidc, emailFromClaims, exchangeOidcCode, verifyOidcIdToken } from '../utils/oidc.mjs';
import { belongsOnlyTo, emailDomain, findSsoOrgForEmail, isVerifiedSsoDomain, readClientSecret, ssoRequiredFor } from '../utils/orgSso.mjs';
import { ssoRedirectUri } from './orgSso.mjs';
import { getRequestLocale } from '../utils/i18n.mjs';

export function createAuthRouter({ db }) {
  const router = express.Router();
  const loginLimiter = createLoginRateLimiter({ windowMs: 10 * 60 * 1000, maxFailures: 8 });

  function getOrgPolicies(orgId = 'org-ekotech') {
    const org = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId || 'org-ekotech');
    return parseJson(org?.policies_json, {});
  }

  const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

  router.post('/login', loginLimiter.check, (req, res) => {
    const { email = '', password = '', totp_code = '' } = req.body || {};
    const user = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(String(email).trim());
    // Always run the password hash, even for unknown emails, so response time does not reveal
    // which emails have an account.
    const passwordOk = verifyPassword(String(password), user?.password_hash || DUMMY_PASSWORD_HASH);
    if (!user || !user.active || !passwordOk) {
      loginLimiter.recordFailure(req);
      return res.status(401).json({ error: 'Email hoặc mật khẩu không chính xác', code: 'AUTH_INVALID_CREDENTIALS' });
    }
    const ssoRule = ssoRequiredFor(db, user);
    if (ssoRule) {
      return res.status(403).json({ error: ssoRequiredMessage(ssoRule), code: 'SSO_REQUIRED' });
    }
    if (Number(user.totp_enabled) === 1 && user.totp_secret_enc) {
      const secret = decryptSecret(user.totp_secret_enc, {
        db,
        aad: secretAad('users', 'totp_secret_enc', user.id),
      });
      const code = String(totp_code || '').trim();
      if (!code) {
        return res.status(401).json({ error: 'Vui lòng nhập mã xác thực 2FA (6 chữ số)', code: 'AUTH_2FA_REQUIRED', requires_2fa: true });
      }
      if (!secret || !verifyTotpCode(secret, code)) {
        loginLimiter.recordFailure(req);
        return res.status(401).json({ error: 'Mã xác thực 2FA không hợp lệ', code: 'AUTH_2FA_INVALID', requires_2fa: true });
      }
    }
    loginLimiter.clearFailures(req);
    const token = createSession(db, user.id, {
      deviceInfo: req.headers['user-agent'] || 'Web Browser',
      ipAddress: getClientIp(req),
    });
    setSessionCookie(res, token);
    const safe = sanitizeUser(user, resolveEffectiveUserLocale(db, user));
    const permissions = getRolePermissions(db, user.role_key);
    writeAudit(db, {
      actor_id: user.id,
      org_id: user.active_org_id || 'org-ekotech',
      action: 'auth.login',
      target_type: 'user',
      target_id: user.id,
      detail: { ip_address: getClientIp(req) },
    });
    res.json({ token, user: safe, permissions });
  });

  function isLoopbackRequest(req) {
    if (!isLoopbackIp(req.socket?.remoteAddress || req.ip)) return false;
    const xff = req.headers?.['x-forwarded-for'];
    if (xff) {
      const first = String(Array.isArray(xff) ? xff[0] : xff).split(',')[0].trim();
      if (!isLoopbackIp(first)) return false;
    }
    return true;
  }

  router.post('/demo-switch', (req, res) => {
    if (process.env.EKOFLOW_DEMO !== '1' || process.env.DISABLE_DEMO_SWITCH === '1' || !isLoopbackRequest(req)) {
      return res.status(403).json({ error: 'Chuyển nhanh tài khoản demo đã bị tắt theo chính sách bảo mật' });
    }
    const { user_id } = req.body || {};
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(user_id);
    if (!user || !user.active) return res.status(404).json({ error: 'Không tìm thấy tài khoản' });
    if (user.role_key === 'admin' || Number(user.is_platform_admin) === 1 || hasPermission(db, user, '*')) {
      return res.status(403).json({ error: 'Không được phép chuyển nhanh sang tài khoản quản trị viên' });
    }
    const token = createSession(db, user.id, {
      deviceInfo: req.headers['user-agent'] || 'Demo Switch',
      ipAddress: getClientIp(req),
      silent: true,
    });
    setSessionCookie(res, token);
    const safe = sanitizeUser(user, resolveEffectiveUserLocale(db, user));
    const permissions = getRolePermissions(db, user.role_key);
    writeAudit(db, {
      actor_id: user.id,
      org_id: user.active_org_id || 'org-ekotech',
      action: 'auth.demo_switch',
      target_type: 'user',
      target_id: user.id,
      detail: { ip_address: getClientIp(req) },
    });
    res.json({ token, user: safe, permissions });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user, permissions: req.userPermissions });
  });

  router.post('/logout', (req, res) => {
    if (req.authToken) {
      db.prepare('DELETE FROM sessions WHERE token = ? OR token = ?').run(hashSessionToken(req.authToken), req.authToken);
      disconnectRevokedSessions(db, req.user?.id || null, 'logout');
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Phiên đăng nhập bằng OTP email với mục đích quên mật khẩu được đặt mật khẩu mới
  // mà không cần mật khẩu cũ, chỉ trong 30 phút đầu.
  const OTP_RESET_WINDOW_MS = 30 * 60 * 1000;
  function isRecentOtpResetSession(session) {
    if (!session || session.auth_method !== 'otp_reset') return false;
    const created = new Date(session.created_at).getTime();
    return Number.isFinite(created) && Date.now() - created <= OTP_RESET_WINDOW_MS;
  }

  router.post('/change-password', requireAuth, (req, res) => {
    const { current_password = '', new_password = '' } = req.body || {};
    const policies = getOrgPolicies(req.user?.active_org_id || 'org-ekotech');
    const minLen = Number(policies.min_password_length || 6);
    if (String(new_password).length < minLen) {
      return res.status(400).json({ error: `Mật khẩu mới phải có ít nhất ${minLen} ký tự`, code: 'AUTH_PASSWORD_TOO_SHORT', params: { minLen } });
    }
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!userRow) return res.status(404).json({ error: 'Không tìm thấy tài khoản' });
    const hasPw = userRow.has_password === undefined ? true : Boolean(userRow.has_password);
    const resetViaOtp = isRecentOtpResetSession(req.session);
    if (hasPw && !resetViaOtp && !verifyPassword(String(current_password), userRow.password_hash)) {
      return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng', code: 'AUTH_CURRENT_PASSWORD_INVALID' });
    }
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, has_password = 1 WHERE id = ?').run(
      hashPassword(String(new_password)),
      req.user.id,
    );
    // Đổi mật khẩu thì thu hồi mọi phiên khác; phiên hiện tại không còn là phiên đặt lại mật khẩu.
    let revoked = 0;
    const currentToken = req.session?.token || null;
    if (currentToken) {
      revoked = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(req.user.id, currentToken).changes;
      db.prepare("UPDATE sessions SET auth_method = 'otp' WHERE token = ? AND auth_method = 'otp_reset'").run(currentToken);
      if (revoked > 0) disconnectRevokedSessions(db, req.user.id, 'password_changed');
    }
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: req.user?.active_org_id || null,
      action: resetViaOtp ? 'auth.reset_password_otp' : 'auth.change_password',
      target_type: 'user',
      target_id: req.user.id,
      detail: { revoked_sessions: revoked },
    });
    res.json({ ok: true, revoked_sessions: revoked });
  });

  // Short-lived ticket for media/download URLs, so the session token never goes into a URL.
  router.post('/media-ticket', requireAuth, (req, res) => {
    if (!req.user.totp_enabled && twoFactorRequiredFor(db, req.user)) {
      return res.status(403).json({ error: 'Công ty yêu cầu bật xác thực hai lớp (2FA) trước khi tiếp tục.', code: 'TWO_FACTOR_REQUIRED' });
    }
    const issued = issueMediaTicket(db, req);
    if (!issued) return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục' });
    res.set('Cache-Control', 'no-store');
    res.json(issued);
  });

  router.get('/sessions', requireAuth, (req, res) => {
    const nowIso = new Date().toISOString();
    const rows = db
      .prepare('SELECT token, token_prefix, device_info, ip_address, created_at, last_active_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC')
      .all(req.user.id, nowIso);
    res.json(
      rows.map((s) => ({
        token_prefix: s.token_prefix || s.token.slice(0, 12),
        device_info: s.device_info,
        device_label: describeDevice(s.device_info).label,
        ip_address: s.ip_address,
        created_at: s.created_at,
        last_active_at: s.last_active_at || s.created_at,
        expires_at: s.expires_at,
        is_current: s.token === req.session?.token || s.token === req.authToken,
      })),
    );
  });

  router.delete('/sessions', requireAuth, (req, res) => {
    const currentToken = req.session?.token || '';
    const result = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, currentToken);
    if (result.changes > 0) {
      disconnectRevokedSessions(db, req.user.id, 'session_revoked');
      writeAudit(db, { actor_id: req.user.id, action: 'auth.session_revoke_others', target_type: 'user', target_id: req.user.id, detail: { deleted: result.changes } });
    }
    res.json({ ok: true, deleted: result.changes });
  });

  router.delete('/sessions/:prefix', requireAuth, (req, res) => {
    const prefix = String(req.params.prefix || '').trim();
    if (prefix.length < 6) return res.status(400).json({ error: 'Mã phiên không hợp lệ' });
    const result = db
      .prepare("DELETE FROM sessions WHERE user_id = ? AND (substr(COALESCE(token_prefix, ''), 1, ?) = ? OR substr(token, 1, ?) = ?)")
      .run(req.user.id, prefix.length, prefix, prefix.length, prefix);
    if (result.changes > 0) {
      disconnectRevokedSessions(db, req.user.id, 'session_revoked');
      writeAudit(db, { actor_id: req.user.id, action: 'auth.session_revoke', target_type: 'session', target_id: prefix });
    }
    res.json({ ok: true, deleted: result.changes });
  });

  router.post('/2fa/setup', requireAuth, (req, res) => {
    const secret = generateTotpSecret(20);
    const enc = encryptSecret(secret, {
      db,
      aad: secretAad('users', 'totp_secret_enc', req.user.id),
    });
    db.prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = 0 WHERE id = ?').run(enc, req.user.id);
    const otpauth_uri = buildOtpAuthUri({
      secret,
      email: req.user.email,
      issuer: req.user.is_platform_admin ? 'EkoTech Platform Ops' : 'EkoFlow Workspace',
    });
    res.json({ secret, otpauth_uri });
  });

  router.post('/2fa/verify', requireAuth, (req, res) => {
    const code = String(req.body?.code || '').trim();
    const row = db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(req.user.id);
    if (!row?.totp_secret_enc) {
      return res.status(400).json({ error: 'Chưa khởi tạo khóa 2FA. Hãy bấm Tạo mã bí mật trước.' });
    }
    const secret = decryptSecret(row.totp_secret_enc, {
      db,
      aad: secretAad('users', 'totp_secret_enc', req.user.id),
    });
    if (!secret || !verifyTotpCode(secret, code)) {
      return res.status(400).json({ error: 'Mã 6 chữ số không đúng hoặc đã hết hạn' });
    }
    db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(req.user.id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: req.user.active_org_id || 'org-ekotech',
      action: 'auth.2fa_enabled',
      target_type: 'user',
      target_id: req.user.id,
    });
    res.json({ ok: true, totp_enabled: true });
  });

  router.post('/2fa/disable', requireAuth, (req, res) => {
    const code = String(req.body?.code || '').trim();
    const row = db.prepare('SELECT totp_secret_enc, totp_enabled FROM users WHERE id = ?').get(req.user.id);
    if (!row || Number(row.totp_enabled) !== 1 || !row.totp_secret_enc) {
      return res.status(400).json({ error: 'Tài khoản chưa kích hoạt 2FA' });
    }
    const secret = decryptSecret(row.totp_secret_enc, {
      db,
      aad: secretAad('users', 'totp_secret_enc', req.user.id),
    });
    if (!secret || !verifyTotpCode(secret, code)) {
      return res.status(400).json({ error: 'Mã 2FA không chính xác, không thể tắt bảo vệ' });
    }
    if (twoFactorRequiredFor(db, req.user)) {
      return res.status(403).json({ error: 'Công ty bắt buộc xác thực hai lớp, không thể tắt.', code: 'TWO_FACTOR_REQUIRED_BY_ORG' });
    }
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret_enc = '' WHERE id = ?").run(req.user.id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: req.user.active_org_id || 'org-ekotech',
      action: 'auth.2fa_disabled',
      target_type: 'user',
      target_id: req.user.id,
    });
    res.json({ ok: true, totp_enabled: false });
  });

  router.post('/qr-init', (_req, res) => {
    const id = `qr-${uuid().slice(0, 12)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3 * 60 * 1000).toISOString();
    db.prepare('INSERT INTO qr_login_challenges (id,status,user_id,session_token,expires_at,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'pending', null, null, expiresAt, now.toISOString());
    res.status(201).json({ challenge_id: id, expires_at: expiresAt });
  });

  router.get('/qr-status/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM qr_login_challenges WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mã QR' });
    if (row.status === 'pending' && new Date(row.expires_at).getTime() <= Date.now()) {
      db.prepare("UPDATE qr_login_challenges SET status = 'expired' WHERE id = ?").run(row.id);
      return res.json({ status: 'expired' });
    }
    if (row.status === 'confirmed' && row.session_token && row.user_id) {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
      if (user && user.active) {
        setSessionCookie(res, row.session_token);
        db.prepare("UPDATE qr_login_challenges SET status = 'consumed', session_token = NULL WHERE id = ?").run(row.id);
        return res.json({
          status: 'confirmed',
          token: row.session_token,
          user: sanitizeUser(user, resolveEffectiveUserLocale(db, user)),
          permissions: getRolePermissions(db, user.role_key),
        });
      }
    }
    return res.json({ status: row.status });
  });

  router.post('/qr-confirm/:id', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM qr_login_challenges WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy mã QR' });
    if (row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'Mã QR đã hết hạn hoặc đã được sử dụng' });
    }
    const token = createSession(db, req.user.id, {
      deviceInfo: req.headers['user-agent'] || 'QR Login Client',
      ipAddress: getClientIp(req),
    });
    db.prepare("UPDATE qr_login_challenges SET status = 'confirmed', user_id = ?, session_token = ? WHERE id = ?")
      .run(req.user.id, token, row.id);
    writeAudit(db, {
      actor_id: req.user.id,
      action: 'auth.qr_confirm',
      target_type: 'user',
      target_id: req.user.id,
      detail: { ip_address: getClientIp(req) },
    });
    res.json({ ok: true });
  });

  const BLOCKED_DISPOSABLE_DOMAINS = new Set([
    'mailinator.com',
    'tempmail.com',
    'guerrillamail.com',
    '10minutemail.com',
    'yopmail.com',
    'sharklasers.com',
    'trashmail.com',
  ]);

  const OAUTH_STATE_COOKIE = 'ekoflow_oauth_state';

  function readCookie(req, name) {
    const header = String(req?.headers?.cookie || '');
    if (!header) return '';
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      if (k === name) {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          return part.slice(idx + 1).trim();
        }
      }
    }
    return '';
  }

  function isHttpsRequest(req) {
    const pubBase = String(process.env.PUBLIC_BASE_URL || '').trim().toLowerCase();
    if (pubBase.startsWith('https://')) return true;
    if (req?.secure) return true;
    const xfp = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return xfp === 'https';
  }

  function appendSetCookieHeader(res, cookieStr) {
    const prev = res.getHeader('Set-Cookie');
    if (!prev) {
      res.setHeader('Set-Cookie', [cookieStr]);
    } else if (Array.isArray(prev)) {
      res.setHeader('Set-Cookie', [...prev, cookieStr]);
    } else {
      res.setHeader('Set-Cookie', [String(prev), cookieStr]);
    }
  }

  function setOAuthStateCookie(req, res, stateVal, cookiePath = '/api/auth/google') {
    const parts = [
      `${OAUTH_STATE_COOKIE}=${encodeURIComponent(stateVal)}`,
      'HttpOnly',
      'SameSite=Lax',
      `Path=${cookiePath}`,
      'Max-Age=600',
    ];
    if (isHttpsRequest(req)) parts.push('Secure');
    appendSetCookieHeader(res, parts.join('; '));
  }

  function clearOAuthStateCookie(req, res, cookiePath = '/api/auth/google') {
    const parts = [
      `${OAUTH_STATE_COOKIE}=`,
      'HttpOnly',
      'SameSite=Lax',
      `Path=${cookiePath}`,
      'Max-Age=0',
    ];
    if (isHttpsRequest(req)) parts.push('Secure');
    appendSetCookieHeader(res, parts.join('; '));
  }

  function hashOpaqueToken(raw) {
    return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
  }

  function resolveRelativeReturnUrl(raw) {
    const val = String(raw || '/').trim();
    if (!val.startsWith('/') || val.startsWith('//') || val.startsWith('/\\')) {
      return '/';
    }
    return val;
  }

  function resolveGoogleRedirectUri(req) {
    const explicit = String(process.env.GOOGLE_REDIRECT_URI || '').trim();
    if (explicit) return explicit;
    return `${getPublicOrigin(req)}/api/auth/google/callback`;
  }

  async function verifyGoogleIdToken(idToken, googleClientId) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) {
      const e = new Error('Google id_token không đúng định dạng JWT');
      e.status = 401;
      throw e;
    }
    let header;
    let payload;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      const e = new Error('Không giải mã được Google id_token');
      e.status = 401;
      throw e;
    }

    if (payload.aud !== googleClientId) {
      const e = new Error('Google token không khớp Client ID ứng dụng');
      e.status = 401;
      throw e;
    }
    if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
      const e = new Error('Google token có issuer không hợp lệ');
      e.status = 401;
      throw e;
    }
    if (!payload.exp || Number(payload.exp) <= Math.floor(Date.now() / 1000)) {
      const e = new Error('Google id_token đã hết hạn');
      e.status = 401;
      throw e;
    }
    if (payload.email_verified !== true && payload.email_verified !== 'true') {
      const e = new Error('Email tài khoản Google chưa được xác minh');
      e.status = 401;
      throw e;
    }

    const jwksUrl = String(process.env.GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs').trim();
    const jwksResp = await fetch(jwksUrl, { signal: AbortSignal.timeout(8000) });
    if (!jwksResp.ok) {
      const e = new Error('Không tải được Google JWKS công khai');
      e.status = 502;
      throw e;
    }
    const jwks = await jwksResp.json();
    const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
    const matchingKey = keys.find((k) => (!header.kid || k.kid === header.kid) && k.kty);
    if (!matchingKey) {
      const e = new Error('Không tìm thấy khoá công khai khớp Google token');
      e.status = 401;
      throw e;
    }
    const pubKey = crypto.createPublicKey({ key: matchingKey, format: 'jwk' });
    const alg = header.alg === 'ES256' ? 'SHA256' : 'RSA-SHA256';
    const sigOk = crypto.verify(alg, Buffer.from(`${parts[0]}.${parts[1]}`), pubKey, Buffer.from(parts[2], 'base64url'));
    if (!sigOk) {
      const e = new Error('Chữ ký Google id_token không hợp lệ');
      e.status = 401;
      throw e;
    }
    return payload;
  }

  function createProvisionedOrgForUser({ companyName, founderUserId, plan = 'Startup Free', locale = 'vi' }) {
    const orgId = `org-${uuid().slice(0, 8)}`;
    const orgCode = `EKO-${Math.floor(1000 + Math.random() * 9000)}-VN`;
    const now = new Date().toISOString();
    const quotaBytes = getPlanStorageQuotaBytes(plan);
    const cleanLocale = VALID_LOCALES.has(locale) ? locale : 'vi';
    db.prepare(
      `INSERT INTO organizations (id, name, org_code, plan, max_users, founder_user_id, storage_quota_bytes, api_quota_monthly, api_usage_count, default_locale, policies_json, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      orgId,
      companyName,
      orgCode,
      String(plan),
      FREE_SEAT_LIMIT,
      founderUserId,
      quotaBytes,
      25000,
      0,
      cleanLocale,
      JSON.stringify({
        allow_demo_switch: false,
        min_password_length: 6,
        session_ttl_days: 14,
        watermark_enabled: false,
        dlp_block_guest_download: false,
        dlp_require_share_password: false,
        dlp_external_share_disabled: false,
        default_locale: cleanLocale,
      }),
      now,
    );
    db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
      orgId,
      founderUserId,
      'admin',
      now,
    );
    ensureOrgDek(db, orgId);
    provisionStartupStarterKit(db, { orgId, orgName: companyName, founderUserId });
    return { orgId, roleKey: 'admin' };
  }

  function resolveVerifiedUserOrganization({ user, companyName = '', inviteCode = '' }) {
    const now = new Date().toISOString();
    const cleanEmail = String(user.email || '').trim().toLowerCase();
    const emailDomain = cleanEmail.split('@')[1] || '';
    const emailVerified = isEmailVerified(user);
    // Set when an invitation or a company domain matches the email but the account has not
    // proved it owns that email yet: the person is asked to verify it first.
    let needsVerification = false;

    // Path (a): User provides a company name to create a new Free org
    const cleanCompany = String(companyName || '').trim();
    if (cleanCompany.length >= 2) {
      const created = createProvisionedOrgForUser({
        companyName: cleanCompany,
        founderUserId: user.id,
        plan: 'Startup Free',
        locale: user.locale || 'vi',
      });
      db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(created.orgId, created.roleKey, user.id);
      return { orgId: created.orgId, roleKey: created.roleKey, onboardingState: 'ready' };
    }

    // Path (b): Explicit invite link/code OR email-targeted org_invite
    const cleanCode = String(inviteCode || '').trim().toUpperCase();
    let inviteRow = cleanCode
      ? db.prepare('SELECT * FROM org_invites WHERE upper(code) = ? LIMIT 1').get(cleanCode)
      : null;
    if (!inviteRow && cleanEmail) {
      inviteRow = db
        .prepare("SELECT * FROM org_invites WHERE lower(email) = ? AND revoked_at IS NULL AND uses_count < max_uses ORDER BY created_at DESC LIMIT 1")
        .get(cleanEmail);
    }
    if (inviteRow) {
      const notRevoked = !inviteRow.revoked_at;
      const notExpired = !inviteRow.expires_at || new Date(inviteRow.expires_at).getTime() > Date.now();
      const hasUses = Number(inviteRow.uses_count || 0) < Number(inviteRow.max_uses || 1);
      const emailOk = !inviteRow.email || inviteRow.email.toLowerCase() === cleanEmail;
      const ownsEmail = !inviteRow.email || emailVerified;
      if (notRevoked && notExpired && hasUses && emailOk && !ownsEmail) needsVerification = true;
      if (notRevoked && notExpired && hasUses && emailOk && ownsEmail) {
        const existingMem = db
          .prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?')
          .get(inviteRow.org_id, user.id);
        const roleKey = existingMem?.role_key || inviteRow.role_key || 'member';
        if (!existingMem) {
          db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
            inviteRow.org_id,
            user.id,
            roleKey,
            now,
          );
          db.prepare('UPDATE org_invites SET uses_count = uses_count + 1 WHERE id = ?').run(inviteRow.id);
        }
        db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(inviteRow.org_id, roleKey, user.id);
        return { orgId: inviteRow.org_id, roleKey, onboardingState: 'ready' };
      }
    }

    // Path (c): Admin pre-added user / existing organization membership
    if (user.active_org_id) {
      const activeMem = db
        .prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ? LIMIT 1')
        .get(user.active_org_id, user.id);
      if (activeMem) {
        return { orgId: user.active_org_id, roleKey: activeMem.role_key || user.role_key || 'member', onboardingState: 'ready' };
      }
    }
    const existingMems = db
      .prepare('SELECT org_id, role_key FROM organization_members WHERE user_id = ? ORDER BY joined_at ASC LIMIT 1')
      .all(user.id);
    if (existingMems.length > 0) {
      const first = existingMems[0];
      db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(first.org_id, first.role_key || 'member', user.id);
      return { orgId: first.org_id, roleKey: first.role_key || 'member', onboardingState: 'ready' };
    }

    // Path (d): Allowed corporate email domain matching any organization
    if (emailDomain) {
      const allOrgs = db.prepare("SELECT id, allowed_domains_json, domain_join_mode, max_users FROM organizations WHERE COALESCE(status, 'active') = 'active'").all();
      for (const o of allOrgs) {
        const domains = parseJson(o.allowed_domains_json, []).map((d) => String(d || '').toLowerCase());
        if (!domains.includes(emailDomain)) continue;
        // Neither joining nor asking to join on the strength of an unproven address.
        if (!emailVerified) {
          needsVerification = true;
          break;
        }
        if (o.domain_join_mode === 'auto') {
          const curUsers = countOrgActiveUsers(db, o.id);
          if (curUsers < Number(o.max_users || FREE_SEAT_LIMIT)) {
            db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
              o.id,
              user.id,
              'member',
              now,
            );
            db.prepare('UPDATE users SET active_org_id = ?, role_key = ? WHERE id = ?').run(o.id, 'member', user.id);
            return { orgId: o.id, roleKey: 'member', onboardingState: 'ready' };
          }
        }
        // domain_join_mode === 'approval' -> queue join request idempotently
        const pending = db
          .prepare("SELECT id FROM org_join_requests WHERE org_id = ? AND user_id = ? AND status = 'pending'")
          .get(o.id, user.id);
        if (!pending) {
          db.prepare(
            `INSERT INTO org_join_requests (id, org_id, user_id, email, name, message, status, created_at)
             VALUES (?,?,?,?,?,?,?,?)`,
          ).run(`req-${uuid().slice(0, 8)}`, o.id, user.id, cleanEmail, user.name || cleanEmail, `Domain auto-match (@${emailDomain})`, 'pending', now);
        }
        return { orgId: null, roleKey: 'member', onboardingState: 'pending_approval' };
      }
    }

    const pendingAny = db
      .prepare("SELECT id FROM org_join_requests WHERE user_id = ? AND status = 'pending' LIMIT 1")
      .get(user.id);
    return {
      orgId: null,
      roleKey: 'member',
      onboardingState: pendingAny ? 'pending_approval' : needsVerification ? 'verify_email' : 'uninvited',
    };
  }

  function ssoRequiredMessage(rule) {
    return rule?.org_name
      ? `${rule.org_name} yêu cầu đăng nhập bằng tài khoản công ty (SSO)`
      : 'Công ty của bạn yêu cầu đăng nhập bằng tài khoản công ty (SSO)';
  }

  function newEmailSsoRule(email) {
    const cfg = findSsoOrgForEmail(db, email);
    if (!cfg || Number(cfg.enforce) !== 1) return null;
    const org = db.prepare('SELECT name FROM organizations WHERE id = ?').get(cfg.org_id);
    return { org_id: cfg.org_id, org_name: org?.name || '' };
  }

  function completeVerifiedEmailLogin({ email, name = '', provider = 'otp', inviteCode = '', companyName = '', locale = 'vi' }) {
    const resolvedEmail = String(email || '').trim().toLowerCase();
    const resolvedName = String(name || resolvedEmail.split('@')[0] || 'User').trim();
    const now = new Date().toISOString();
    let user = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(resolvedEmail);

    if (user && !user.active) {
      const e = new Error('Tài khoản đã bị khóa bởi quản trị viên');
      e.status = 403;
      throw e;
    }
    const ssoRule = user ? ssoRequiredFor(db, user) : newEmailSsoRule(resolvedEmail);
    if (ssoRule) {
      const e = new Error(ssoRequiredMessage(ssoRule));
      e.status = 403;
      e.code = 'SSO_REQUIRED';
      throw e;
    }

    if (!user) {
      const id = `u-${provider === 'google' ? 'gg' : 'otp'}-${uuid().slice(0, 8)}`;
      const initials =
        resolvedName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() || '')
          .join('') || 'EK';
      const cleanLocale = VALID_LOCALES.has(locale) ? locale : 'vi';
      db.prepare(
        `INSERT INTO users (id, email, password_hash, role_key, name, role, department, avatar_initials, avatar_color, vibe_emoji, vibe_text, status, xp, active, active_org_id, auth_provider, email_verified, has_password, locale)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        resolvedEmail,
        hashPassword(uuid()),
        'member',
        resolvedName,
        'Thành viên',
        'Chưa phân phòng',
        initials,
        '#3370FF',
        provider === 'google' ? '⚡' : '✉️',
        provider === 'google' ? 'Đăng nhập qua Google' : 'Đăng nhập qua OTP Email',
        'online',
        100,
        1,
        null,
        provider,
        1,
        0,
        cleanLocale,
      );
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    } else {
      db.prepare('UPDATE users SET email_verified = 1, auth_provider = ? WHERE id = ?').run(provider, user.id);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }

    const resolvedOrg = resolveVerifiedUserOrganization({ user, companyName, inviteCode });
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    const hydrated = { ...user, active_org_id: resolvedOrg.orgId, role_key: resolvedOrg.roleKey };
    const safe = sanitizeUser(hydrated, resolveEffectiveUserLocale(db, hydrated));
    const permissions = resolvedOrg.orgId ? getRolePermissions(db, resolvedOrg.roleKey, resolvedOrg.orgId) : [];

    return {
      user: safe,
      permissions,
      needs_onboarding: !resolvedOrg.orgId,
      onboarding_state: resolvedOrg.onboardingState,
    };
  }

  router.get('/providers', (_req, res) => {
    const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const mailStatus = getPilotMailDriverStatus();
    res.json({
      google_configured: Boolean(googleClientId && googleClientSecret),
      google_client_id: googleClientId || null,
      otp_configured: mailStatus.configured,
      otp_driver: mailStatus.driver,
      default_server_url: process.env.PUBLIC_BASE_URL || null,
      local_google_sandbox: false,
      clean_mode: process.env.EKOFLOW_CLEAN_START === '1',
      demo: process.env.EKOFLOW_DEMO === '1' && process.env.DISABLE_DEMO_SWITCH !== '1',
    });
  });

  // Send a 6-digit code to an email, with the resend cooldown and per-email / per-IP limits.
  // Returns null once sent, or { status, body } when a limit refuses it.
  async function issueEmailOtp({ req, cleanEmail, locale, purpose }) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const ip = getClientIp(req);

    // 60-second resend cooldown per email
    const latestForEmail = db
      .prepare('SELECT created_at FROM email_otps WHERE email = ? ORDER BY created_at DESC LIMIT 1')
      .get(cleanEmail);
    if (latestForEmail && nowMs - new Date(latestForEmail.created_at).getTime() < 60_000) {
      return { status: 429, body: { error: 'Vui lòng đợi 60 giây trước khi yêu cầu gửi lại mã mới', code: 'OTP_COOLDOWN' } };
    }

    // Hourly per-email limit & 10-min per-IP limit
    const maxPerHour = Math.max(1, Number(process.env.EKOFLOW_OTP_EMAIL_LIMIT || 6));
    const maxPerIp = Math.max(1, Number(process.env.EKOFLOW_OTP_IP_LIMIT || 10));
    const oneHourAgo = new Date(nowMs - 3600_000).toISOString();
    const tenMinAgo = new Date(nowMs - 600_000).toISOString();
    const emailCount =
      db.prepare('SELECT COUNT(*) as c FROM email_otps WHERE email = ? AND created_at > ?').get(cleanEmail, oneHourAgo)?.c || 0;
    if (emailCount >= maxPerHour) {
      return { status: 429, body: { error: 'Bạn đã gửi quá nhiều yêu cầu OTP. Vui lòng thử lại sau.', code: 'OTP_RATE_LIMITED' } };
    }
    const ipCount =
      db.prepare('SELECT COUNT(*) as c FROM email_otps WHERE ip_address = ? AND created_at > ?').get(ip, tenMinAgo)?.c || 0;
    if (ipCount >= maxPerIp) {
      return { status: 429, body: { error: 'Quá nhiều yêu cầu từ địa chỉ mạng này. Vui lòng thử lại sau.', code: 'OTP_RATE_LIMITED' } };
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const id = `otp-${uuid().slice(0, 10)}`;
    const expiresAt = new Date(nowMs + 10 * 60_000).toISOString();

    // Invalidate previous active OTPs for this email
    db.prepare('UPDATE email_otps SET used_at = ? WHERE email = ? AND used_at IS NULL').run(nowIso, cleanEmail);
    db.prepare(
      `INSERT INTO email_otps (id, email, code_hash, purpose, locale, attempts, max_attempts, expires_at, ip_address, created_at)
       VALUES (?,?,?,?,?,0,5,?,?,?)`,
    ).run(id, cleanEmail, hashOtpCode(cleanEmail, code), purpose, locale, expiresAt, ip, nowIso);

    await sendPilotOtpMail({ to: cleanEmail, code, locale });
    return null;
  }

  // Check a code against the newest one sent to this email, counting wrong tries.
  // Returns { ok: true, otpRow, nowIso } (the caller marks it used) or { ok: false, status, body }.
  function checkEmailOtpCode(cleanEmail, rawCode) {
    const otpRow = db
      .prepare('SELECT * FROM email_otps WHERE email = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(cleanEmail);
    if (!otpRow || otpRow.used_at) {
      return { ok: false, status: 400, body: { error: 'Mã OTP không hợp lệ hoặc đã được sử dụng', code: 'OTP_INVALID' } };
    }
    if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
      return { ok: false, status: 400, body: { error: 'Mã OTP đã hết hạn', code: 'OTP_EXPIRED' } };
    }
    if (Number(otpRow.attempts || 0) >= Number(otpRow.max_attempts || 5)) {
      return { ok: false, status: 400, body: { error: 'Đã nhập sai quá 5 lần. Vui lòng yêu cầu mã mới.', code: 'OTP_MAX_ATTEMPTS' } };
    }

    const expectedHash = Buffer.from(otpRow.code_hash, 'hex');
    const actualHash = Buffer.from(hashOtpCode(cleanEmail, rawCode), 'hex');
    const matched = expectedHash.length === actualHash.length && crypto.timingSafeEqual(expectedHash, actualHash);

    const nowIso = new Date().toISOString();
    if (!matched) {
      const nextAttempts = Number(otpRow.attempts || 0) + 1;
      if (nextAttempts >= Number(otpRow.max_attempts || 5)) {
        db.prepare('UPDATE email_otps SET attempts = ?, used_at = ? WHERE id = ?').run(nextAttempts, nowIso, otpRow.id);
        return { ok: false, status: 400, body: { error: 'Sai mã OTP 5 lần, mã đã bị huỷ. Vui lòng yêu cầu mã mới.', code: 'OTP_MAX_ATTEMPTS' } };
      }
      db.prepare('UPDATE email_otps SET attempts = ? WHERE id = ?').run(nextAttempts, otpRow.id);
      return { ok: false, status: 400, body: { error: 'Mã OTP không chính xác', code: 'OTP_INVALID' } };
    }
    return { ok: true, otpRow, nowIso };
  }

  // ================= A2: EMAIL OTP AUTHENTICATION =================
  router.post('/otp/request', async (req, res) => {
    try {
      const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
      const rawBodyLocale = String(req.body?.locale || '').trim().toLowerCase();
      const locale = rawBodyLocale.startsWith('zh')
        ? 'zh'
        : rawBodyLocale.startsWith('en')
          ? 'en'
          : rawBodyLocale.startsWith('vi')
            ? 'vi'
            : getRequestLocale(req, db);

      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Địa chỉ email không hợp lệ', code: 'INVALID_EMAIL' });
      }
      const emailDomain = cleanEmail.split('@')[1] || '';
      if (BLOCKED_DISPOSABLE_DOMAINS.has(emailDomain)) {
        return res.status(400).json({ error: 'Không chấp nhận email dùng một lần', code: 'DISPOSABLE_EMAIL' });
      }
      if (!getPilotMailDriverStatus().configured) {
        return res.status(503).json({ error: 'Chưa cấu hình gửi mail', code: 'MAIL_NOT_CONFIGURED' });
      }

      const limited = await issueEmailOtp({ req, cleanEmail, locale, purpose: 'auth' });
      if (limited) return res.status(limited.status).json(limited.body);

      // Always return the exact same neutral message so email existence cannot be enumerated
      return res.json({
        ok: true,
        cooldown_sec: 60,
        expires_in_sec: 600,
        message: 'Nếu địa chỉ email hợp lệ, mã xác nhận 6 chữ số đã được gửi.',
      });
    } catch (err) {
      return res.status(err?.status || 500).json({
        error: err?.message || 'Không thể gửi mã OTP lúc này',
        code: err?.code || 'OTP_REQUEST_FAILED',
      });
    }
  });

  router.post('/otp/verify', (req, res) => {
    try {
      const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
      const rawCode = String(req.body?.code || '').trim();
      const { name = '', company_name = '', invite_code = '', locale = 'vi' } = req.body || {};
      const isPasswordReset = req.body?.purpose === 'reset_password';

      if (!cleanEmail || !/^\d{6}$/.test(rawCode)) {
        return res.status(400).json({ error: 'Vui lòng nhập email và mã OTP gồm 6 chữ số', code: 'OTP_INVALID_INPUT' });
      }

      const checked = checkEmailOtpCode(cleanEmail, rawCode);
      if (!checked.ok) return res.status(checked.status).json(checked.body);
      const { otpRow, nowIso } = checked;

      // Tài khoản đã bật 2FA thì mã email thôi chưa đủ: phải nhập thêm mã TOTP, như đăng nhập bằng mật khẩu.
      // Thiếu mã TOTP thì giữ nguyên mã email để người dùng gửi lại kèm TOTP; sai mã TOTP thì tính là một lần thử sai.
      const twoFactorUser = db
        .prepare('SELECT id, totp_enabled, totp_secret_enc FROM users WHERE lower(email) = lower(?)')
        .get(cleanEmail);
      if (twoFactorUser && Number(twoFactorUser.totp_enabled) === 1 && twoFactorUser.totp_secret_enc) {
        const totpCode = String(req.body?.totp_code || '').trim();
        if (!totpCode) {
          return res.status(400).json({ error: 'Vui lòng nhập mã xác thực 2FA (6 chữ số)', requires_2fa: true, code: 'TOTP_REQUIRED' });
        }
        const totpSecret = decryptSecret(twoFactorUser.totp_secret_enc, {
          db,
          aad: secretAad('users', 'totp_secret_enc', twoFactorUser.id),
        });
        if (!totpSecret || !verifyTotpCode(totpSecret, totpCode)) {
          const nextAttempts = Number(otpRow.attempts || 0) + 1;
          const burned = nextAttempts >= Number(otpRow.max_attempts || 5);
          db.prepare('UPDATE email_otps SET attempts = ?, used_at = ? WHERE id = ?').run(nextAttempts, burned ? nowIso : null, otpRow.id);
          writeAudit(db, {
            actor_id: twoFactorUser.id,
            action: 'auth.otp_2fa_failed',
            target_type: 'user',
            target_id: twoFactorUser.id,
            detail: { ip_address: getClientIp(req), burned },
          });
          return res.status(400).json({
            error: burned ? 'Sai quá 5 lần, mã email đã bị huỷ. Vui lòng yêu cầu mã mới.' : 'Mã xác thực 2FA không hợp lệ',
            requires_2fa: !burned,
            code: burned ? 'OTP_MAX_ATTEMPTS' : 'TOTP_INVALID',
          });
        }
      }

      db.prepare('UPDATE email_otps SET used_at = ? WHERE id = ?').run(nowIso, otpRow.id);

      const authResult = completeVerifiedEmailLogin({
        email: cleanEmail,
        name,
        provider: 'otp',
        inviteCode: invite_code,
        companyName: company_name,
        locale: VALID_LOCALES.has(locale) ? locale : otpRow.locale || 'vi',
      });

      // Quên mật khẩu: chỉ áp dụng cho tài khoản đã có mật khẩu. Bắt đặt mật khẩu mới ngay sau khi vào.
      const resetApplies = isPasswordReset && authResult.user?.has_password !== false;
      if (resetApplies) {
        db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(authResult.user.id);
        authResult.user = { ...authResult.user, must_change_password: true };
      }
      const token = createSession(db, authResult.user.id, {
        deviceInfo: req.headers['user-agent'] || 'Email OTP Client',
        ipAddress: getClientIp(req),
        authMethod: resetApplies ? 'otp_reset' : 'otp',
      });
      setSessionCookie(res, token);
      writeAudit(db, {
        actor_id: authResult.user.id,
        org_id: authResult.user.active_org_id || null,
        action: resetApplies ? 'auth.otp_password_reset_login' : 'auth.otp_login',
        target_type: 'user',
        target_id: authResult.user.id,
        detail: { email: cleanEmail, onboarding_state: authResult.onboarding_state, ip_address: getClientIp(req) },
      });

      return res.json({ token, ...authResult, password_reset_via_otp: resetApplies });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || 'Lỗi xác thực OTP', ...(err?.code ? { code: err.code } : {}) });
    }
  });

  // Ends a browser sign-in through an outside provider: issues the one-time code the app trades
  // for a session, or opens the session directly on the web unless 2FA still has to be entered.
  function finishProviderLogin(req, res, { authResult, stateRow, deviceLabel }) {
    const twoFactorRow = db.prepare('SELECT totp_enabled, totp_secret_enc FROM users WHERE id = ?').get(authResult.user.id);
    const needsTotp = Boolean(twoFactorRow && Number(twoFactorRow.totp_enabled) === 1 && twoFactorRow.totp_secret_enc);
    const oneTimeCode = crypto.randomBytes(24).toString('base64url');
    const now = new Date();
    const codeExpires = new Date(now.getTime() + (needsTotp ? 5 * 60_000 : 60_000)).toISOString();
    db.prepare(
      `INSERT INTO auth_exchange_codes (code_hash, user_id, needs_onboarding, onboarding_state, app_challenge, expires_at, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(
      hashOpaqueToken(oneTimeCode),
      authResult.user.id,
      authResult.needs_onboarding ? 1 : 0,
      authResult.onboarding_state || 'ready',
      stateRow.app_challenge || null,
      codeExpires,
      now.toISOString(),
    );

    if (stateRow.platform === 'desktop' || stateRow.platform === 'android') {
      return res.redirect(302, `ekoflow://auth?code=${encodeURIComponent(oneTimeCode)}`);
    }
    if (!needsTotp) {
      const sessionToken = createSession(db, authResult.user.id, {
        deviceInfo: req.headers['user-agent'] || deviceLabel,
        ipAddress: getClientIp(req),
      });
      setSessionCookie(res, sessionToken);
    }
    const returnPath = resolveRelativeReturnUrl(stateRow.return_to);
    return res.redirect(302, `${returnPath}#auth_code=${encodeURIComponent(oneTimeCode)}`);
  }

  // ================= Company SSO (OpenID Connect) =================
  const SSO_COOKIE_PATH = '/api/auth/sso';
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function ssoError(message, status, code) {
    const e = new Error(message);
    e.status = status;
    e.code = code;
    return e;
  }

  router.get('/sso/lookup', loginLimiter.check, (req, res) => {
    const email = String(req.query?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Email không hợp lệ', code: 'SSO_EMAIL_INVALID' });
    const cfg = findSsoOrgForEmail(db, email);
    if (!cfg) return res.json({ sso: false });
    const org = db.prepare('SELECT name FROM organizations WHERE id = ?').get(cfg.org_id);
    return res.json({ sso: true, org_name: org?.name || '', enforce: Number(cfg.enforce) === 1 });
  });

  router.get('/sso/start', async (req, res) => {
    try {
      const email = String(req.query?.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw ssoError('Email không hợp lệ', 400, 'SSO_EMAIL_INVALID');
      const cfg = findSsoOrgForEmail(db, email);
      if (!cfg) throw ssoError('Tên miền email này chưa bật đăng nhập SSO', 404, 'SSO_NOT_CONFIGURED');
      const rawPlatform = String(req.query?.platform || 'web').trim().toLowerCase();
      const platform = ['web', 'desktop', 'android'].includes(rawPlatform) ? rawPlatform : 'web';
      const appChallenge = String(req.query?.app_challenge || '').trim();
      if (platform !== 'web' && !/^[A-Za-z0-9_-]{32,128}$/.test(appChallenge)) {
        throw ssoError('Thiếu app_challenge hợp lệ cho deep link', 400, 'OAUTH_MISSING_APP_CHALLENGE');
      }
      const locale = VALID_LOCALES.has(String(req.query?.locale || '')) ? String(req.query.locale) : 'vi';
      const discovery = await discoverOidc(cfg.issuer);
      const redirectUri = ssoRedirectUri(req);
      const state = crypto.randomBytes(24).toString('base64url');
      const nonce = crypto.randomBytes(18).toString('base64url');
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      const now = new Date();
      db.prepare(
        `INSERT INTO oauth_states (state, code_verifier, platform, return_to, redirect_uri, invite_code, locale, app_challenge, sso_org_id, nonce, expires_at, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        state,
        codeVerifier,
        platform,
        resolveRelativeReturnUrl(req.query?.return),
        redirectUri,
        null,
        locale,
        appChallenge || null,
        cfg.org_id,
        nonce,
        new Date(now.getTime() + 10 * 60_000).toISOString(),
        now.toISOString(),
      );
      if (platform === 'web') setOAuthStateCookie(req, res, state, SSO_COOKIE_PATH);
      return res.redirect(
        302,
        buildAuthorizeUrl(discovery, { clientId: cfg.client_id, redirectUri, state, nonce, codeChallenge, loginHint: email }),
      );
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || 'Không bắt đầu được đăng nhập SSO', code: err?.code || 'SSO_FAILED' });
    }
  });

  function createSsoUser(email, name, locale) {
    const id = `u-sso-${uuid().slice(0, 8)}`;
    const displayName = String(name || email.split('@')[0] || 'User').trim().slice(0, 120);
    const initials =
      displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || '')
        .join('') || 'EK';
    db.prepare(
      `INSERT INTO users (id, email, password_hash, role_key, name, role, department, avatar_initials, avatar_color, vibe_emoji, vibe_text, status, xp, active, active_org_id, auth_provider, email_verified, has_password, locale)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      email,
      hashPassword(uuid()),
      'member',
      displayName,
      'Thành viên',
      'Chưa phân phòng',
      initials,
      '#3370FF',
      '🔐',
      'Đăng nhập qua SSO công ty',
      'online',
      100,
      1,
      null,
      'sso',
      1,
      0,
      VALID_LOCALES.has(locale) ? locale : 'vi',
    );
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }

  // Signs in the account a company's identity provider vouches for. The provider may only
  // speak for emails on the company's verified domains, and only for accounts that belong to
  // that company alone.
  function resolveSsoAccount({ cfg, claims, locale }) {
    const orgId = cfg.org_id;
    const issuer = String(claims.iss).replace(/\/+$/, '');
    const subject = String(claims.sub);
    const email = emailFromClaims(claims);
    if (!email) throw ssoError('Tài khoản công ty không có email hợp lệ', 400, 'SSO_EMAIL_MISSING');
    if (!isVerifiedSsoDomain(db, orgId, emailDomain(email))) {
      throw ssoError('Email này không thuộc tên miền đã xác minh của công ty', 403, 'SSO_EMAIL_DOMAIN_MISMATCH');
    }

    const identity = db.prepare('SELECT * FROM user_sso_identities WHERE issuer = ? AND subject = ?').get(issuer, subject);
    let user = identity ? db.prepare('SELECT * FROM users WHERE id = ?').get(identity.user_id) : null;
    if (identity && (!user || identity.org_id !== orgId)) {
      db.prepare('DELETE FROM user_sso_identities WHERE issuer = ? AND subject = ?').run(issuer, subject);
      user = null;
    }
    if (!user) user = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(email) || null;
    if (user && !user.active) throw ssoError('Tài khoản đã bị khóa bởi quản trị viên', 403, 'SSO_ACCOUNT_LOCKED');
    if (user && !belongsOnlyTo(db, user.id, orgId)) {
      throw ssoError(
        'Tài khoản này còn thuộc công ty khác nên không đăng nhập bằng SSO được. Vui lòng đăng nhập bằng mật khẩu hoặc mã email.',
        409,
        'SSO_ACCOUNT_IN_OTHER_ORG',
      );
    }

    const now = new Date().toISOString();
    let created = false;
    let member = user ? db.prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, user.id) : null;
    if (!member) {
      const org = db.prepare('SELECT max_users FROM organizations WHERE id = ?').get(orgId);
      if (countOrgActiveUsers(db, orgId) >= Number(org?.max_users || FREE_SEAT_LIMIT)) {
        throw ssoError('Công ty đã dùng hết số chỗ, vui lòng liên hệ quản trị viên', 403, 'SSO_SEATS_FULL');
      }
      if (!user) {
        user = createSsoUser(email, claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' '), locale);
        created = true;
      }
      db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
        orgId,
        user.id,
        cfg.default_role || 'member',
        now,
      );
      member = { role_key: cfg.default_role || 'member' };
    }
    db.prepare('UPDATE users SET active_org_id = ?, role_key = ?, email_verified = 1 WHERE id = ?').run(orgId, member.role_key, user.id);
    db.prepare(
      `INSERT INTO user_sso_identities (issuer, subject, org_id, user_id, created_at, last_login_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(issuer, subject) DO UPDATE SET last_login_at = excluded.last_login_at`,
    ).run(issuer, subject, orgId, user.id, now, now);
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    return { user: fresh, email, created };
  }

  router.get('/sso/callback', async (req, res) => {
    const state = String(req.query?.state || '').trim();
    const stateRow = state ? db.prepare('SELECT * FROM oauth_states WHERE state = ? AND sso_org_id IS NOT NULL').get(state) : null;
    if (stateRow) db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
    const cookieState = readCookie(req, OAUTH_STATE_COOKIE);
    clearOAuthStateCookie(req, res, SSO_COOKIE_PATH);

    const fail = (err) => {
      const code = err?.code || 'SSO_FAILED';
      if (stateRow?.platform === 'web') {
        return res.redirect(302, `${resolveRelativeReturnUrl(stateRow.return_to)}#auth_error=${encodeURIComponent(code)}`);
      }
      if (stateRow) return res.redirect(302, `ekoflow://auth?error=${encodeURIComponent(code)}`);
      return res.status(err?.status || 400).json({ error: err?.message || 'Đăng nhập SSO thất bại', code });
    };

    try {
      if (!stateRow || new Date(stateRow.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ error: 'Phiên đăng nhập SSO đã hết hạn hoặc không hợp lệ', code: 'OAUTH_INVALID_STATE' });
      }
      if (stateRow.platform === 'web') {
        const expectedBuf = Buffer.from(state);
        const cookieBuf = Buffer.from(cookieState);
        if (!cookieState || cookieBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(cookieBuf, expectedBuf)) {
          return res.status(400).json({ error: 'Phiên đăng nhập SSO không hợp lệ, vui lòng thử lại', code: 'OAUTH_INVALID_STATE' });
        }
      }
      if (req.query?.error) throw ssoError('Đăng nhập tại máy chủ công ty đã bị hủy hoặc bị từ chối', 401, 'SSO_PROVIDER_DENIED');
      const authCode = String(req.query?.code || '').trim();
      if (!authCode) throw ssoError('Thiếu mã xác thực từ máy chủ công ty', 400, 'OAUTH_INVALID_CALLBACK');

      const cfg = db.prepare('SELECT * FROM org_sso_configs WHERE org_id = ? AND enabled = 1').get(stateRow.sso_org_id);
      if (!cfg) throw ssoError('Công ty đã tắt đăng nhập SSO', 403, 'SSO_NOT_CONFIGURED');
      const discovery = await discoverOidc(cfg.issuer);
      const tokens = await exchangeOidcCode(discovery, {
        code: authCode,
        clientId: cfg.client_id,
        clientSecret: readClientSecret(db, cfg),
        redirectUri: stateRow.redirect_uri,
        codeVerifier: stateRow.code_verifier,
      });
      const claims = await verifyOidcIdToken(tokens.id_token, { discovery, clientId: cfg.client_id, nonce: stateRow.nonce });
      const { user, email, created } = resolveSsoAccount({ cfg, claims, locale: stateRow.locale || 'vi' });

      writeAudit(db, {
        actor_id: user.id,
        org_id: cfg.org_id,
        action: 'auth.sso_login',
        target_type: 'user',
        target_id: user.id,
        detail: { email, platform: stateRow.platform, created, ip_address: getClientIp(req) },
      });
      const authResult = { user: { id: user.id }, needs_onboarding: false, onboarding_state: 'ready' };
      return finishProviderLogin(req, res, { authResult, stateRow, deviceLabel: 'SSO Web' });
    } catch (err) {
      return fail(err);
    }
  });

  // ================= A3: GOOGLE OAUTH 2.0 CODE + PKCE =================
  router.get('/google/start', (req, res) => {
    const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    if (!googleClientId || !googleClientSecret) {
      return res.status(503).json({ error: 'Chưa cấu hình đăng nhập bằng Google', code: 'GOOGLE_NOT_CONFIGURED' });
    }
    const rawPlatform = String(req.query?.platform || 'web').trim().toLowerCase();
    const platform = ['web', 'desktop', 'android'].includes(rawPlatform) ? rawPlatform : 'web';
    const returnTo = resolveRelativeReturnUrl(req.query?.return);
    const inviteCode = String(req.query?.invite || '').trim();
    const locale = VALID_LOCALES.has(String(req.query?.locale || '')) ? String(req.query.locale) : 'vi';
    const appChallenge = String(req.query?.app_challenge || '').trim();
    if (platform === 'desktop' || platform === 'android') {
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(appChallenge)) {
        return res.status(400).json({ error: 'Thiếu app_challenge hợp lệ cho deep link', code: 'OAUTH_MISSING_APP_CHALLENGE' });
      }
    }
    const redirectUri = resolveGoogleRedirectUri(req);

    const state = crypto.randomBytes(24).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();

    db.prepare(
      `INSERT INTO oauth_states (state, code_verifier, platform, return_to, redirect_uri, invite_code, locale, app_challenge, expires_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(state, codeVerifier, platform, returnTo, redirectUri, inviteCode || null, locale, appChallenge || null, expiresAt, now.toISOString());

    if (platform === 'web') {
      setOAuthStateCookie(req, res, state);
    }

    const authBase = String(process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth').trim();
    const params = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      access_type: 'online',
      prompt: 'select_account',
    });
    return res.redirect(302, `${authBase}?${params.toString()}`);
  });

  router.get('/google/callback', async (req, res) => {
    try {
      const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
      const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
      if (!googleClientId || !googleClientSecret) {
        return res.status(503).json({ error: 'Chưa cấu hình đăng nhập bằng Google', code: 'GOOGLE_NOT_CONFIGURED' });
      }
      const state = String(req.query?.state || '').trim();
      const authCode = String(req.query?.code || '').trim();
      if (!state || !authCode) {
        clearOAuthStateCookie(req, res);
        return res.status(400).json({ error: 'Thiếu tham số state hoặc code từ Google', code: 'OAUTH_INVALID_CALLBACK' });
      }

      const stateRow = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state);
      if (stateRow) db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
      const cookieState = readCookie(req, OAUTH_STATE_COOKIE);
      clearOAuthStateCookie(req, res);

      if (!stateRow || new Date(stateRow.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ error: 'Phiên đăng nhập Google đã hết hạn hoặc không hợp lệ', code: 'OAUTH_INVALID_STATE' });
      }

      if (stateRow.platform === 'web') {
        const expectedBuf = Buffer.from(state);
        const cookieBuf = Buffer.from(cookieState);
        if (!cookieState || cookieBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(cookieBuf, expectedBuf)) {
          return res.status(400).json({ error: 'Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn, vui lòng thử lại', code: 'OAUTH_INVALID_STATE' });
        }
      }

      const tokenEndpoint = String(process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token').trim();
      const tokenResp = await fetch(tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          client_id: googleClientId,
          client_secret: googleClientSecret,
          redirect_uri: stateRow.redirect_uri || resolveGoogleRedirectUri(req),
          code_verifier: stateRow.code_verifier,
        }).toString(),
        signal: AbortSignal.timeout(10000),
      });
      if (!tokenResp.ok) {
        return res.status(401).json({ error: 'Không đăng nhập được bằng Google, vui lòng thử lại', code: 'OAUTH_TOKEN_EXCHANGE_FAILED' });
      }
      const tokenPayload = await tokenResp.json();
      const claims = await verifyGoogleIdToken(tokenPayload?.id_token, googleClientId);
      const resolvedEmail = String(claims.email || '').trim().toLowerCase();
      if (!resolvedEmail || !resolvedEmail.includes('@')) {
        return res.status(400).json({ error: 'Thiếu địa chỉ email Google hợp lệ' });
      }

      const authResult = completeVerifiedEmailLogin({
        email: resolvedEmail,
        name: String(claims.name || '').trim(),
        provider: 'google',
        inviteCode: stateRow.invite_code || '',
        locale: stateRow.locale || 'vi',
      });

      writeAudit(db, {
        actor_id: authResult.user.id,
        org_id: authResult.user.active_org_id || null,
        action: 'auth.google_login',
        target_type: 'user',
        target_id: authResult.user.id,
        detail: {
          email: resolvedEmail,
          platform: stateRow.platform,
          onboarding_state: authResult.onboarding_state,
          ip_address: getClientIp(req),
        },
      });

      return finishProviderLogin(req, res, { authResult, stateRow, deviceLabel: 'Google OAuth Web' });
    } catch (err) {
      return res.status(err?.status || 500).json({
        error: err?.message || 'Lỗi xác thực Google',
        code: err?.code || 'OAUTH_FAILED',
      });
    }
  });

  router.post('/exchange-code', (req, res) => {
    const rawCode = String(req.body?.code || '').trim();
    const appVerifier = String(req.body?.app_verifier || '').trim();
    if (!rawCode) {
      return res.status(400).json({ error: 'Thiếu mã đăng nhập một lần', code: 'MISSING_EXCHANGE_CODE' });
    }
    const hashed = hashOpaqueToken(rawCode);
    const row = db.prepare('SELECT * FROM auth_exchange_codes WHERE code_hash = ?').get(hashed);
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(401).json({ error: 'Mã đăng nhập không hợp lệ hoặc đã hết hạn', code: 'INVALID_EXCHANGE_CODE' });
    }

    if (row.app_challenge) {
      const computed = appVerifier ? crypto.createHash('sha256').update(appVerifier).digest('base64url') : '';
      const expBuf = Buffer.from(String(row.app_challenge));
      const gotBuf = Buffer.from(computed);
      if (!appVerifier || expBuf.length !== gotBuf.length || !crypto.timingSafeEqual(gotBuf, expBuf)) {
        return res.status(401).json({ error: 'Mã xác thực ứng dụng không hợp lệ', code: 'INVALID_APP_VERIFIER' });
      }
    }

    const nowIso = new Date().toISOString();

    // Đăng nhập Google cho tài khoản đã bật 2FA: phải kèm mã TOTP. Thiếu mã thì giữ nguyên mã một lần
    // để gửi lại; sai 5 lần thì huỷ mã một lần.
    const twoFactorUser = db.prepare('SELECT id, totp_enabled, totp_secret_enc FROM users WHERE id = ?').get(row.user_id);
    if (twoFactorUser && Number(twoFactorUser.totp_enabled) === 1 && twoFactorUser.totp_secret_enc) {
      const totpCode = String(req.body?.totp_code || '').trim();
      if (!totpCode) {
        return res.status(400).json({ error: 'Vui lòng nhập mã xác thực 2FA (6 chữ số)', requires_2fa: true, code: 'TOTP_REQUIRED' });
      }
      const totpSecret = decryptSecret(twoFactorUser.totp_secret_enc, {
        db,
        aad: secretAad('users', 'totp_secret_enc', twoFactorUser.id),
      });
      if (!totpSecret || !verifyTotpCode(totpSecret, totpCode)) {
        const nextAttempts = Number(row.totp_attempts || 0) + 1;
        const burned = nextAttempts >= 5;
        db.prepare('UPDATE auth_exchange_codes SET totp_attempts = ?, used_at = ? WHERE code_hash = ?').run(
          nextAttempts,
          burned ? nowIso : null,
          hashed,
        );
        writeAudit(db, {
          actor_id: twoFactorUser.id,
          action: 'auth.oauth_2fa_failed',
          target_type: 'user',
          target_id: twoFactorUser.id,
          detail: { ip_address: getClientIp(req), burned },
        });
        return res.status(burned ? 401 : 400).json({
          error: burned ? 'Sai quá 5 lần. Vui lòng đăng nhập Google lại.' : 'Mã xác thực 2FA không hợp lệ',
          requires_2fa: !burned,
          code: burned ? 'INVALID_EXCHANGE_CODE' : 'TOTP_INVALID',
        });
      }
    }

    const claim = db
      .prepare('UPDATE auth_exchange_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
      .run(nowIso, hashed);
    if (!claim.changes) {
      return res.status(401).json({ error: 'Mã đăng nhập đã được sử dụng', code: 'INVALID_EXCHANGE_CODE' });
    }

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
    if (!userRow || !userRow.active) {
      return res.status(403).json({ error: 'Tài khoản không khả dụng hoặc đã bị khóa' });
    }
    const token = createSession(db, userRow.id, {
      deviceInfo: req.headers['user-agent'] || 'OAuth Deep Link Client',
      ipAddress: getClientIp(req),
    });
    setSessionCookie(res, token);

    const activeOrgId = userRow.active_org_id || null;
    let effectiveRoleKey = userRow.role_key || 'member';
    if (activeOrgId) {
      const mem = db
        .prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?')
        .get(activeOrgId, userRow.id);
      if (mem?.role_key) effectiveRoleKey = mem.role_key;
    }
    const hydrated = { ...userRow, active_org_id: activeOrgId, role_key: effectiveRoleKey };
    const safe = sanitizeUser(hydrated, resolveEffectiveUserLocale(db, hydrated));
    const permissions = activeOrgId ? getRolePermissions(db, effectiveRoleKey, activeOrgId) : [];
    return res.json({
      token,
      user: safe,
      permissions,
      needs_onboarding: !activeOrgId,
      onboarding_state: row.onboarding_state || (!activeOrgId ? 'uninvited' : 'ready'),
    });
  });

  // Legacy POST /api/auth/google disabled in favor of OAuth Code + PKCE flow
  router.post('/google', (_req, res) => {
    return res.status(400).json({
      error: 'Vui lòng đăng nhập bằng nút Google',
      code: 'GOOGLE_USE_OAUTH_CODE_FLOW',
    });
  });

  // Prove a signed-in account owns its email: a code is sent there and typed back.
  router.post('/verify-email/request', requireAuth, async (req, res) => {
    try {
      const row = db.prepare('SELECT email, email_verified, locale FROM users WHERE id = ?').get(req.user.id);
      if (!row) return res.status(404).json({ error: 'Không tìm thấy tài khoản' });
      if (isEmailVerified(row)) return res.json({ ok: true, already_verified: true });
      const cleanEmail = String(row.email || '').trim().toLowerCase();
      if (!getPilotMailDriverStatus().configured) {
        return res.status(503).json({
          error: 'Máy chủ chưa cấu hình gửi mail nên chưa xác minh email được. Hãy nhờ quản trị gửi mã mời không gắn email.',
          code: 'MAIL_NOT_CONFIGURED',
        });
      }
      const locale = VALID_LOCALES.has(row.locale) ? row.locale : 'vi';
      const limited = await issueEmailOtp({ req, cleanEmail, locale, purpose: 'verify_email' });
      if (limited) return res.status(limited.status).json(limited.body);
      return res.json({ ok: true, cooldown_sec: 60, expires_in_sec: 600 });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || 'Không thể gửi mã lúc này', code: err?.code || 'OTP_REQUEST_FAILED' });
    }
  });

  router.post('/verify-email/confirm', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy tài khoản' });
    if (!isEmailVerified(row)) {
      const rawCode = String(req.body?.code || '').trim();
      if (!/^\d{6}$/.test(rawCode)) return res.status(400).json({ error: 'Vui lòng nhập mã gồm 6 chữ số', code: 'OTP_INVALID_INPUT' });
      const checked = checkEmailOtpCode(String(row.email || '').trim().toLowerCase(), rawCode);
      if (!checked.ok) return res.status(checked.status).json(checked.body);
      db.prepare('UPDATE email_otps SET used_at = ? WHERE id = ?').run(checked.nowIso, checked.otpRow.id);
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(row.id);
      writeAudit(db, {
        actor_id: row.id,
        org_id: row.active_org_id || null,
        action: 'auth.email_verified',
        target_type: 'user',
        target_id: row.id,
        detail: { ip_address: getClientIp(req) },
      });
    }
    let user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
    // Someone not in any company yet goes straight into the one that invited this email (or
    // that takes this email's domain), as an email-code sign-in would.
    const hasCompany = db.prepare('SELECT 1 FROM organization_members WHERE user_id = ? LIMIT 1').get(user.id);
    let resolved = null;
    if (!hasCompany) {
      resolved = resolveVerifiedUserOrganization({ user });
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }
    const orgId = resolved ? resolved.orgId : user.active_org_id || null;
    const roleKey = resolved ? resolved.roleKey : user.role_key;
    const safe = sanitizeUser({ ...user, active_org_id: orgId, role_key: roleKey }, resolveEffectiveUserLocale(db, user));
    res.json({
      ok: true,
      user: safe,
      permissions: orgId ? getRolePermissions(db, roleKey, orgId) : [],
      needs_onboarding: !orgId,
      onboarding_state: resolved ? resolved.onboardingState : orgId ? 'ready' : 'uninvited',
    });
  });

  router.post('/register', (req, res) => {
    const {
      name = '',
      email = '',
      password = '',
      company_name = '',
      org_name = '',
      invite_code = '',
    } = req.body || {};
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanName = String(name).trim();
    if (!cleanName || !cleanEmail.includes('@') || String(password).length < 6) {
      return res.status(400).json({ error: 'Vui lòng nhập họ tên, email hợp lệ và mật khẩu từ 6 ký tự' });
    }
    const emailDomain = cleanEmail.split('@')[1] || '';
    if (BLOCKED_DISPOSABLE_DOMAINS.has(emailDomain)) {
      return res.status(400).json({ error: 'Hệ thống không chấp nhận email dùng một lần (disposable email) để chống spam' });
    }
    const exists = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(cleanEmail);
    if (exists) {
      return res.status(409).json({ error: 'Email này đã được đăng ký' });
    }

    const userId = `u-${uuid().slice(0, 8)}`;
    const initials = cleanName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('') || 'EK';

    db.prepare(
      `INSERT INTO users (id, email, password_hash, role_key, name, role, department, avatar_initials, avatar_color, vibe_emoji, vibe_text, status, xp, active, active_org_id, auth_provider, email_verified, has_password)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      userId,
      cleanEmail,
      hashPassword(String(password)),
      'member',
      cleanName,
      'Thành viên',
      'Chưa phân phòng',
      initials,
      '#3370FF',
      '🚀',
      'Thành viên mới',
      'online',
      100,
      1,
      null,
      'local',
      0,
      1,
    );

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const cleanCompany = String(company_name || org_name || '').trim();
    const resolvedOrg = resolveVerifiedUserOrganization({
      user: userRow,
      companyName: cleanCompany,
      inviteCode: invite_code,
    });
    if (resolvedOrg.roleKey === 'admin') {
      db.prepare("UPDATE users SET role = 'Founder / Admin', department = 'Ban Điều hành' WHERE id = ?").run(userId);
    }

    const token = createSession(db, userId, {
      deviceInfo: req.headers['user-agent'] || 'Self Signup',
      ipAddress: getClientIp(req),
    });
    setSessionCookie(res, token);
    const regRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const createdUser = sanitizeUser(regRow, resolveEffectiveUserLocale(db, regRow));
    const permissions = resolvedOrg.orgId ? getRolePermissions(db, resolvedOrg.roleKey, resolvedOrg.orgId) : [];
    writeAudit(db, {
      actor_id: userId,
      org_id: resolvedOrg.orgId || null,
      action: 'auth.register',
      target_type: 'user',
      target_id: userId,
      detail: { company_name: cleanCompany || null, onboarding_state: resolvedOrg.onboardingState, ip_address: getClientIp(req) },
    });
    res.status(201).json({
      token,
      user: createdUser,
      permissions,
      needs_onboarding: !resolvedOrg.orgId,
      onboarding_state: resolvedOrg.onboardingState,
    });
  });

  return router;
}
