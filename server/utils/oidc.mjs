// OpenID Connect client for company single sign-on: discovery, JWKS and id_token checks.
import crypto from 'node:crypto';
import { requestTextSafely } from './safeOutbound.mjs';

export const OIDC_PRIVATE_ENV = 'EKOFLOW_ALLOW_PRIVATE_OIDC';
const CACHE_TTL_MS = 60 * 60_000;
const CLOCK_SKEW_S = 120;
const SUPPORTED_ALGS = {
  RS256: { hash: 'SHA256' },
  RS384: { hash: 'SHA384' },
  RS512: { hash: 'SHA512' },
  ES256: { hash: 'SHA256', dsa: 'ieee-p1363' },
  ES384: { hash: 'SHA384', dsa: 'ieee-p1363' },
};

const discoveryCache = new Map();
const jwksCache = new Map();

function oidcError(message, status = 401, code = 'SSO_INVALID_TOKEN') {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

export function normalizeIssuer(raw) {
  const value = String(raw || '').trim().replace(/\/+$/, '');
  let u;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  const allowHttp = process.env[OIDC_PRIVATE_ENV] === '1';
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return value;
}

async function getJson(url) {
  const res = await requestTextSafely(url, { allowPrivateEnv: OIDC_PRIVATE_ENV });
  if (!res.ok) throw oidcError(res.error || `Máy chủ đăng nhập trả lỗi ${res.status}`, 502, 'SSO_PROVIDER_UNREACHABLE');
  try {
    return JSON.parse(res.text);
  } catch {
    throw oidcError('Máy chủ đăng nhập trả dữ liệu không hợp lệ', 502, 'SSO_PROVIDER_UNREACHABLE');
  }
}

export async function discoverOidc(issuer, { fresh = false } = {}) {
  const cached = discoveryCache.get(issuer);
  if (!fresh && cached && cached.expires > Date.now()) return cached.value;
  const doc = await getJson(`${issuer}/.well-known/openid-configuration`);
  if (String(doc.issuer || '').replace(/\/+$/, '') !== issuer) {
    throw oidcError('Issuer trong cấu hình OpenID không khớp địa chỉ đã nhập', 400, 'SSO_ISSUER_MISMATCH');
  }
  for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (!doc[key] || !normalizeEndpoint(doc[key])) {
      throw oidcError(`Cấu hình OpenID thiếu ${key}`, 400, 'SSO_DISCOVERY_INCOMPLETE');
    }
  }
  const value = {
    issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
    auth_method: tokenAuthMethod(doc.token_endpoint_auth_methods_supported),
  };
  discoveryCache.set(issuer, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}

// The spec default is client_secret_basic; use client_secret_post only when basic is not offered.
function tokenAuthMethod(supported) {
  if (!Array.isArray(supported) || supported.length === 0 || supported.includes('client_secret_basic')) return 'basic';
  return supported.includes('client_secret_post') ? 'post' : 'basic';
}

function normalizeEndpoint(raw) {
  try {
    const u = new URL(String(raw));
    const allowHttp = process.env[OIDC_PRIVATE_ENV] === '1';
    return u.protocol === 'https:' || (allowHttp && u.protocol === 'http:') ? u.toString() : null;
  } catch {
    return null;
  }
}

async function loadJwks(jwksUri, { fresh = false } = {}) {
  const cached = jwksCache.get(jwksUri);
  if (!fresh && cached && cached.expires > Date.now()) return cached.keys;
  const doc = await getJson(jwksUri);
  const keys = Array.isArray(doc?.keys) ? doc.keys : [];
  jwksCache.set(jwksUri, { keys, expires: Date.now() + CACHE_TTL_MS });
  return keys;
}

export function buildAuthorizeUrl(discovery, { clientId, redirectUri, state, nonce, codeChallenge, loginHint = '' }) {
  const u = new URL(discovery.authorization_endpoint);
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', nonce);
  u.searchParams.set('code_challenge', codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  if (loginHint) u.searchParams.set('login_hint', loginHint);
  return u.toString();
}

export async function exchangeOidcCode(discovery, { code, clientId, clientSecret, redirectUri, codeVerifier }) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (discovery.auth_method === 'post') {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  } else {
    headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
  }
  const res = await requestTextSafely(discovery.token_endpoint, {
    method: 'POST',
    body: form.toString(),
    headers,
    allowPrivateEnv: OIDC_PRIVATE_ENV,
  });
  if (!res.ok) throw oidcError('Máy chủ đăng nhập từ chối mã xác thực', 401, 'SSO_TOKEN_EXCHANGE_FAILED');
  let payload;
  try {
    payload = JSON.parse(res.text);
  } catch {
    throw oidcError('Máy chủ đăng nhập trả dữ liệu không hợp lệ', 502, 'SSO_TOKEN_EXCHANGE_FAILED');
  }
  if (!payload?.id_token) throw oidcError('Máy chủ đăng nhập không trả id_token', 401, 'SSO_TOKEN_EXCHANGE_FAILED');
  return payload;
}

function decodeSegment(seg) {
  return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
}

export async function verifyOidcIdToken(idToken, { discovery, clientId, nonce }) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw oidcError('id_token không đúng định dạng');
  let header;
  let claims;
  try {
    header = decodeSegment(parts[0]);
    claims = decodeSegment(parts[1]);
  } catch {
    throw oidcError('Không giải mã được id_token');
  }
  const alg = SUPPORTED_ALGS[header.alg];
  if (!alg) throw oidcError('Thuật toán ký id_token không được hỗ trợ');

  let keys = await loadJwks(discovery.jwks_uri);
  let jwk = keys.find((k) => k.kid === header.kid || (!header.kid && keys.length === 1));
  if (!jwk) {
    keys = await loadJwks(discovery.jwks_uri, { fresh: true });
    jwk = keys.find((k) => k.kid === header.kid || (!header.kid && keys.length === 1));
  }
  if (!jwk) throw oidcError('Không tìm thấy khóa công khai khớp id_token');
  let pubKey;
  try {
    pubKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw oidcError('Khóa công khai của máy chủ đăng nhập không hợp lệ');
  }
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], 'base64url');
  const keyArg = alg.dsa ? { key: pubKey, dsaEncoding: alg.dsa } : pubKey;
  if (!crypto.verify(alg.hash, signed, keyArg, signature)) throw oidcError('Chữ ký id_token không hợp lệ');

  const now = Math.floor(Date.now() / 1000);
  if (String(claims.iss || '').replace(/\/+$/, '') !== discovery.issuer) throw oidcError('id_token có issuer không hợp lệ');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) throw oidcError('id_token không dành cho ứng dụng này');
  if (aud.length > 1 && claims.azp && claims.azp !== clientId) throw oidcError('id_token không dành cho ứng dụng này');
  if (!claims.exp || Number(claims.exp) + CLOCK_SKEW_S < now) throw oidcError('id_token đã hết hạn');
  if (claims.iat && Number(claims.iat) - CLOCK_SKEW_S > now) throw oidcError('id_token có thời điểm phát hành không hợp lệ');
  if (!nonce || claims.nonce !== nonce) throw oidcError('id_token không khớp phiên đăng nhập');
  if (!claims.sub) throw oidcError('id_token thiếu định danh người dùng');
  return claims;
}

// Email to sign in with. Providers such as Microsoft Entra send it as preferred_username.
export function emailFromClaims(claims) {
  const candidates = [claims.email, claims.preferred_username, claims.upn];
  for (const c of candidates) {
    const v = String(c || '').trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      if (c === claims.email && (claims.email_verified === false || claims.email_verified === 'false')) continue;
      return v;
    }
  }
  return '';
}

export function clearOidcCaches() {
  discoveryCache.clear();
  jwksCache.clear();
}
