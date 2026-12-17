import crypto from 'node:crypto';
import { v4 as uuid } from 'uuid';
import { decryptSecret, encryptSecret, secretAad } from './cryptoVault.mjs';

const SUPPORTED_PROVIDERS = new Set(['google', 'microsoft']);

// Browser binding: the browser that pressed "Connect" gets a one-time cookie,
// and only that browser can finish the callback. Without it, someone could
// start a flow in their own EkoFlow account, send the Google/Microsoft consent
// link to a victim, and get the victim's mailbox linked into their account.
export const MAIL_OAUTH_BINDER_COOKIE_PREFIX = 'ekf_mo_';

export function mailOAuthBindingEnabled() {
  return String(process.env.EKOFLOW_MAIL_OAUTH_BROWSER_BINDING || '').toLowerCase() !== 'off';
}

export function mailOAuthBinderCookieName(state) {
  return `${MAIL_OAUTH_BINDER_COOKIE_PREFIX}${String(state || '').slice(0, 16)}`;
}

function hashBinder(binder) {
  return crypto.createHash('sha256').update(String(binder || '')).digest('hex');
}

function getProviderMeta(provider, tenantId = 'common') {
  const tid = String(tenantId || 'common').trim() || 'common';
  if (provider === 'google') {
    return {
      oauthProvider: 'google',
      mailProvider: 'gmail',
      label: 'Google / Gmail',
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: process.env.EKOFLOW_GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      userinfoUrl: process.env.EKOFLOW_GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
      scopes: ['openid', 'email', 'profile', 'https://mail.google.com/'],
      smtp_host: 'smtp.gmail.com',
      smtp_port: 465,
      smtp_secure: 1,
      imap_host: 'imap.gmail.com',
      imap_port: 993,
      imap_secure: 1,
    };
  }
  return {
    oauthProvider: 'microsoft',
    mailProvider: 'outlook',
    label: 'Microsoft / Outlook',
    authorizeUrl: `https://login.microsoftonline.com/${encodeURIComponent(tid)}/oauth2/v2.0/authorize`,
    tokenUrl:
      process.env.EKOFLOW_MICROSOFT_OAUTH_TOKEN_URL ||
      `https://login.microsoftonline.com/${encodeURIComponent(tid)}/oauth2/v2.0/token`,
    userinfoUrl: process.env.EKOFLOW_MICROSOFT_USERINFO_URL || 'https://graph.microsoft.com/oidc/userinfo',
    scopes: [
      'openid',
      'email',
      'profile',
      'offline_access',
      'https://outlook.office.com/IMAP.AccessAsUser.All',
      'https://outlook.office.com/SMTP.Send',
    ],
    smtp_host: 'smtp.office365.com',
    smtp_port: 587,
    smtp_secure: 0,
    imap_host: 'outlook.office365.com',
    imap_port: 993,
    imap_secure: 1,
  };
}

export function resolveOAuthAppConfig(db, orgId = 'org-ekotech', provider, requestOrigin = 'http://localhost:3840') {
  if (!SUPPORTED_PROVIDERS.has(provider)) {
    throw Object.assign(new Error('Nhà cung cấp OAuth2 không được hỗ trợ'), { statusCode: 400 });
  }
  const oid = orgId || 'org-ekotech';
  const defaultRedirect = `${String(requestOrigin || 'http://localhost:3840').replace(/\/$/, '')}/api/mail/oauth/callback`;
  const row =
    db.prepare('SELECT * FROM mail_oauth_apps WHERE org_id = ? AND provider = ? LIMIT 1').get(oid, provider) ||
    db.prepare("SELECT * FROM mail_oauth_apps WHERE org_id = 'platform-global' AND provider = ? LIMIT 1").get(provider);

  if (row && row.enabled && row.client_id && row.client_secret_enc) {
    const scopeOrg = row.org_id || oid;
    const clientSecret = decryptSecret(row.client_secret_enc, {
      db,
      orgId: scopeOrg,
      context: 'vault:secrets',
      aad: secretAad('mail_oauth_apps', 'client_secret_enc', row.id),
    });
    return {
      configured: Boolean(row.client_id && clientSecret),
      provider,
      client_id: row.client_id,
      client_secret: clientSecret,
      tenant_id: row.tenant_id || 'common',
      redirect_uri: row.redirect_uri || defaultRedirect,
      enabled: Boolean(row.enabled),
      source: scopeOrg === 'platform-global' ? 'platform_global' : 'org_db',
    };
  }

  const envClientId =
    provider === 'google'
      ? (process.env.GOOGLE_MAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim()
      : (process.env.MICROSOFT_MAIL_CLIENT_ID || '').trim();
  const envClientSecret =
    provider === 'google'
      ? (process.env.GOOGLE_MAIL_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim()
      : (process.env.MICROSOFT_MAIL_CLIENT_SECRET || '').trim();
  const envTenantId = provider === 'microsoft' ? (process.env.MICROSOFT_MAIL_TENANT_ID || 'common').trim() : 'common';

  if (envClientId && envClientSecret) {
    return {
      configured: true,
      provider,
      client_id: envClientId,
      client_secret: envClientSecret,
      tenant_id: envTenantId,
      redirect_uri: defaultRedirect,
      enabled: true,
      source: 'env',
    };
  }

  return {
    configured: false,
    provider,
    client_id: row?.client_id || '',
    client_secret: '',
    tenant_id: row?.tenant_id || envTenantId || 'common',
    redirect_uri: row?.redirect_uri || defaultRedirect,
    enabled: row ? Boolean(row.enabled) : true,
    source: 'unconfigured',
  };
}

export function getPublicOAuthStatus(db, orgId = 'org-ekotech', requestOrigin = 'http://localhost:3840') {
  const result = {};
  for (const p of ['google', 'microsoft']) {
    const cfg = resolveOAuthAppConfig(db, orgId, p, requestOrigin);
    result[p] = {
      provider: cfg.provider,
      configured: cfg.configured,
      client_id: cfg.client_id,
      tenant_id: cfg.tenant_id,
      redirect_uri: cfg.redirect_uri,
      enabled: cfg.enabled,
      source: cfg.source,
    };
  }
  return result;
}

export function upsertOrgOAuthApp(
  db,
  orgId = 'org-ekotech',
  provider,
  { client_id = '', client_secret = '', tenant_id = 'common', redirect_uri = '', enabled = true } = {},
) {
  if (!SUPPORTED_PROVIDERS.has(provider)) {
    throw Object.assign(new Error('Nhà cung cấp OAuth2 không hợp lệ'), { statusCode: 400 });
  }
  const oid = orgId || 'org-ekotech';
  const existing = db
    .prepare('SELECT * FROM mail_oauth_apps WHERE org_id = ? AND provider = ? LIMIT 1')
    .get(oid, provider);

  const cleanClientId = String(client_id || '').trim();
  if (!cleanClientId) {
    throw Object.assign(new Error('Client ID không được để trống'), { statusCode: 400 });
  }
  const now = new Date().toISOString();
  const id = existing?.id || `moauth-${uuid().slice(0, 8)}`;
  const cleanSecret = String(client_secret || '').trim();
  const secretEnc = cleanSecret
    ? encryptSecret(cleanSecret, {
        db,
        orgId: oid,
        context: 'vault:secrets',
        aad: secretAad('mail_oauth_apps', 'client_secret_enc', id),
      })
    : existing?.client_secret_enc || '';
  if (!secretEnc) {
    throw Object.assign(new Error('Vui lòng nhập Client Secret cho ứng dụng OAuth2'), { statusCode: 400 });
  }
  const cleanTenant = String(tenant_id || existing?.tenant_id || 'common').trim() || 'common';
  const cleanRedirect = String(redirect_uri || '').trim();
  const enabledInt = enabled ? 1 : 0;

  db.prepare(
    `INSERT INTO mail_oauth_apps (id, org_id, provider, client_id, client_secret_enc, tenant_id, redirect_uri, enabled, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(org_id, provider) DO UPDATE SET
       client_id = excluded.client_id,
       client_secret_enc = excluded.client_secret_enc,
       tenant_id = excluded.tenant_id,
       redirect_uri = excluded.redirect_uri,
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`,
  ).run(id, oid, provider, cleanClientId, secretEnc, cleanTenant, cleanRedirect, enabledInt, now);

  return getPublicOAuthStatus(db, oid)[provider];
}

export function createOAuthAuthorizationUrl(
  db,
  { orgId = 'org-ekotech', userId, provider, requestOrigin = 'http://localhost:3840', color = '#0052FF', isDefault = false },
) {
  const oid = orgId || 'org-ekotech';
  const cfg = resolveOAuthAppConfig(db, oid, provider, requestOrigin);
  if (!cfg.configured) {
    throw Object.assign(
      new Error(`Chưa cấu hình ứng dụng OAuth2 cho ${provider === 'google' ? 'Google / Gmail' : 'Microsoft / Outlook'}`),
      { statusCode: 400 },
    );
  }

  const meta = getProviderMeta(provider, cfg.tenant_id);
  const state = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const binder = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + 10 * 60_000).toISOString();

  db.prepare('DELETE FROM mail_oauth_states WHERE expires_at < ?').run(createdAt);
  db.prepare(
    `INSERT INTO mail_oauth_states (state, org_id, user_id, provider, redirect_uri, code_verifier, color, is_default, expires_at, created_at, binder_hash)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    state,
    oid,
    userId,
    provider,
    cfg.redirect_uri,
    codeVerifier,
    String(color || '#0052FF'),
    isDefault ? 1 : 0,
    expiresAt,
    createdAt,
    hashBinder(binder),
  );

  const params = new URLSearchParams({
    client_id: cfg.client_id,
    redirect_uri: cfg.redirect_uri,
    response_type: 'code',
    scope: meta.scopes.join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  if (provider === 'google') {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
  } else {
    params.set('response_mode', 'query');
    params.set('prompt', 'select_account');
  }

  return {
    auth_url: `${meta.authorizeUrl}?${params.toString()}`,
    state,
    redirect_uri: cfg.redirect_uri,
    provider,
    binder,
  };
}

function decodeJwtPayload(idToken) {
  try {
    const parts = String(idToken || '').split('.');
    if (parts.length < 2) return null;
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export async function exchangeOAuthCallback(db, { state, code, requestOrigin = 'http://localhost:3840', binder = '' }) {
  const cleanState = String(state || '').trim();
  const cleanCode = String(code || '').trim();
  if (!cleanState || !cleanCode) {
    throw Object.assign(new Error('Thiếu mã xác thực OAuth2 (state hoặc code)'), { statusCode: 400 });
  }

  const stRow = db.prepare('SELECT * FROM mail_oauth_states WHERE state = ? LIMIT 1').get(cleanState);
  if (!stRow) {
    throw Object.assign(new Error('Phiên xác thực OAuth2 không tồn tại hoặc đã được sử dụng'), { statusCode: 400 });
  }
  // Delete immediately to guarantee single-use anti-replay
  db.prepare('DELETE FROM mail_oauth_states WHERE state = ?').run(cleanState);

  if (Date.parse(stRow.expires_at) <= Date.now()) {
    throw Object.assign(new Error('Phiên xác thực OAuth2 đã hết hạn, vui lòng thử lại'), { statusCode: 400 });
  }

  if (mailOAuthBindingEnabled()) {
    const expected = Buffer.from(String(stRow.binder_hash || ''), 'utf8');
    const got = Buffer.from(binder ? hashBinder(binder) : '', 'utf8');
    if (!expected.length || expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
      throw Object.assign(
        new Error('Phiên kết nối Email phải được hoàn tất trên chính trình duyệt đã bấm "Kết nối". Vui lòng thử lại từ EkoFlow.'),
        { statusCode: 400, code: 'MAIL_OAUTH_BROWSER_MISMATCH' },
      );
    }
  }

  const cfg = resolveOAuthAppConfig(db, stRow.org_id, stRow.provider, requestOrigin);
  if (!cfg.configured) {
    throw Object.assign(new Error('Cấu hình ứng dụng OAuth2 đã bị gỡ hoặc vô hiệu hóa'), { statusCode: 400 });
  }
  const meta = getProviderMeta(stRow.provider, cfg.tenant_id);

  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: cleanCode,
    redirect_uri: stRow.redirect_uri || cfg.redirect_uri,
    client_id: cfg.client_id,
    client_secret: cfg.client_secret,
    code_verifier: stRow.code_verifier,
  });

  const tokResp = await fetch(meta.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: tokenBody.toString(),
  });
  const tokData = await tokResp.json().catch(() => ({}));
  if (!tokResp.ok || !tokData.access_token) {
    throw Object.assign(
      new Error(tokData.error_description || tokData.error || 'Không đổi được OAuth2 token'),
      { statusCode: 400 },
    );
  }

  let profile = {};
  try {
    const uResp = await fetch(meta.userinfoUrl, {
      headers: { Authorization: `Bearer ${tokData.access_token}`, Accept: 'application/json' },
    });
    if (uResp.ok) profile = await uResp.json().catch(() => ({}));
  } catch {}

  const idPayload = decodeJwtPayload(tokData.id_token);
  const resolvedEmail = String(
    profile.email ||
      profile.mail ||
      profile.preferred_username ||
      profile.userPrincipalName ||
      idPayload?.email ||
      idPayload?.preferred_username ||
      '',
  ).trim();

  if (!resolvedEmail || !resolvedEmail.includes('@')) {
    throw Object.assign(new Error('Không lấy được địa chỉ Email từ nhà cung cấp OAuth2'), { statusCode: 400 });
  }
  const existing = db
    .prepare(
      "SELECT * FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ? AND lower(email_address) = lower(?) LIMIT 1",
    )
    .get(stRow.org_id, stRow.user_id, resolvedEmail);

  const accountId = existing?.id || `macc-${uuid().slice(0, 8)}`;
  const resolvedName = String(profile.name || idPayload?.name || resolvedEmail.split('@')[0]).trim();
  const expiresSec = Math.max(60, Number(tokData.expires_in || 3600));
  const expiresAt = new Date(Date.now() + expiresSec * 1000).toISOString();
  const accessEnc = encryptSecret(String(tokData.access_token), {
    db,
    orgId: stRow.org_id,
    context: 'vault:secrets',
    aad: secretAad('mail_accounts', 'oauth_access_token_enc', accountId),
  });
  const refreshEnc = tokData.refresh_token
    ? encryptSecret(String(tokData.refresh_token), {
        db,
        orgId: stRow.org_id,
        context: 'vault:secrets',
        aad: secretAad('mail_accounts', 'oauth_refresh_token_enc', accountId),
      })
    : '';
  const grantedScope = String(tokData.scope || meta.scopes.join(' '));
  const now = new Date().toISOString();

  if (stRow.is_default) {
    db.prepare("UPDATE mail_accounts SET is_default = 0 WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?").run(
      stRow.user_id,
      stRow.org_id,
    );
  }

  if (existing) {
    const finalRefreshEnc = refreshEnc || existing.oauth_refresh_token_enc || '';
    db.prepare(
      `UPDATE mail_accounts
       SET display_name=?, provider=?, auth_type='oauth2', oauth_provider=?, oauth_access_token_enc=?, oauth_refresh_token_enc=?,
           oauth_expires_at=?, oauth_scope=?, color=?, is_default=?, smtp_host=?, smtp_port=?, smtp_secure=?, smtp_user=?,
           imap_host=?, imap_port=?, imap_secure=?, imap_user=?, active=1, status='verified', last_error=NULL, updated_at=?
       WHERE id=?`,
    ).run(
      resolvedName,
      meta.mailProvider,
      stRow.provider,
      accessEnc,
      finalRefreshEnc,
      expiresAt,
      grantedScope,
      stRow.color || existing.color || '#0052FF',
      stRow.is_default ? 1 : existing.is_default,
      existing.smtp_host || meta.smtp_host,
      existing.smtp_port || meta.smtp_port,
      existing.smtp_host ? existing.smtp_secure : meta.smtp_secure,
      resolvedEmail,
      existing.imap_host || meta.imap_host,
      existing.imap_port || meta.imap_port,
      existing.imap_host ? existing.imap_secure : meta.imap_secure,
      resolvedEmail,
      now,
      existing.id,
    );
  } else {
    const whSecretEnc = encryptSecret(`whmail_${crypto.randomBytes(18).toString('hex')}`, {
      db,
      orgId: stRow.org_id,
      context: 'vault:secrets',
      aad: secretAad('mail_accounts', 'inbound_webhook_secret_enc', accountId),
    });
    db.prepare(
      `INSERT INTO mail_accounts
       (id, org_id, user_id, email_address, display_name, provider, color, scope, is_default,
        auth_type, oauth_provider, oauth_access_token_enc, oauth_refresh_token_enc, oauth_expires_at, oauth_scope,
        smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc,
        imap_host, imap_port, imap_secure, imap_user, imap_pass_enc,
        inbound_webhook_secret_enc, dkim_selector, dkim_private_key_enc, active, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      accountId,
      stRow.org_id,
      stRow.user_id,
      resolvedEmail,
      resolvedName,
      meta.mailProvider,
      stRow.color || '#0052FF',
      'personal',
      stRow.is_default ? 1 : 0,
      'oauth2',
      stRow.provider,
      accessEnc,
      refreshEnc,
      expiresAt,
      grantedScope,
      meta.smtp_host,
      meta.smtp_port,
      meta.smtp_secure,
      resolvedEmail,
      '',
      meta.imap_host,
      meta.imap_port,
      meta.imap_secure,
      resolvedEmail,
      '',
      whSecretEnc,
      '',
      '',
      1,
      'verified',
      now,
      now,
    );
  }

  const saved = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(accountId);
  return { account: saved, orgId: stRow.org_id, userId: stRow.user_id };
}

export async function ensureFreshOAuthAccessToken(db, account) {
  if (!account || account.auth_type !== 'oauth2') return { accessToken: null, refreshed: false };
  const orgId = account.org_id || 'org-ekotech';
  const currentAccess = account.oauth_access_token_enc
    ? decryptSecret(account.oauth_access_token_enc, {
        db,
        orgId,
        context: 'vault:secrets',
        aad: secretAad('mail_accounts', 'oauth_access_token_enc', account.id),
      })
    : '';
  const expMs = account.oauth_expires_at ? Date.parse(account.oauth_expires_at) : 0;

  if (currentAccess && expMs > Date.now() + 60_000) {
    return { accessToken: currentAccess, refreshed: false };
  }

  const refreshTok = account.oauth_refresh_token_enc
    ? decryptSecret(account.oauth_refresh_token_enc, {
        db,
        orgId,
        context: 'vault:secrets',
        aad: secretAad('mail_accounts', 'oauth_refresh_token_enc', account.id),
      })
    : '';
  const provider = account.oauth_provider || (account.provider === 'gmail' ? 'google' : 'microsoft');
  const cfg = resolveOAuthAppConfig(db, orgId, provider);
  const meta = getProviderMeta(provider, cfg.tenant_id);

  if (!refreshTok || !cfg.configured) {
    const errMsg = 'Phiên OAuth2 đã hết hạn, vui lòng kết nối lại tài khoản Email';
    db.prepare("UPDATE mail_accounts SET status = 'reauth_required', last_error = ?, updated_at = ? WHERE id = ?").run(
      errMsg,
      new Date().toISOString(),
      account.id,
    );
    throw new Error(errMsg);
  }

  try {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshTok,
      client_id: cfg.client_id,
      client_secret: cfg.client_secret,
    });
    if (account.oauth_scope) body.set('scope', account.oauth_scope);

    const resp = await fetch(meta.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) {
      throw new Error(data.error_description || data.error || 'Làm mới token OAuth2 thất bại');
    }

    const nextAccess = String(data.access_token);
    const nextAccessEnc = encryptSecret(nextAccess, {
      db,
      orgId,
      context: 'vault:secrets',
      aad: secretAad('mail_accounts', 'oauth_access_token_enc', account.id),
    });
    const nextRefreshEnc = data.refresh_token
      ? encryptSecret(String(data.refresh_token), {
          db,
          orgId,
          context: 'vault:secrets',
          aad: secretAad('mail_accounts', 'oauth_refresh_token_enc', account.id),
        })
      : account.oauth_refresh_token_enc || '';
    const nextExpiresAt = new Date(Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000).toISOString();

    db.prepare(
      "UPDATE mail_accounts SET oauth_access_token_enc = ?, oauth_refresh_token_enc = ?, oauth_expires_at = ?, status = 'verified', last_error = NULL, updated_at = ? WHERE id = ?",
    ).run(nextAccessEnc, nextRefreshEnc, nextExpiresAt, new Date().toISOString(), account.id);

    return { accessToken: nextAccess, refreshed: true };
  } catch (err) {
    const msg = err?.message || 'Không thể gia hạn phiên OAuth2, vui lòng kết nối lại';
    db.prepare("UPDATE mail_accounts SET status = 'reauth_required', last_error = ?, updated_at = ? WHERE id = ?").run(
      msg,
      new Date().toISOString(),
      account.id,
    );
    throw err;
  }
}
