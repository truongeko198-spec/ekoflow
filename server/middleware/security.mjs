import { v4 as uuid } from 'uuid';
import { getClientIp } from '../utils/clientIp.mjs';

const RATE_BUCKETS = new Map();

export function requestContext(req, res, next) {
  req.requestId = uuid().slice(0, 8);
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: https:",
  "frame-src 'self' blob: data: https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https:",
  "frame-ancestors 'self'",
].join('; ');

export function securityHeaders(_req, res, next) {
  if (process.env.EKOFLOW_CSP !== 'off') res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), microphone=(self), display-capture=(self), geolocation=(self), autoplay=(self)',
  );
  next();
}

export function apiRateLimit({ windowMs = 60_000, max = 1200, authMax = 120 } = {}) {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, b] of RATE_BUCKETS.entries()) {
      if (now - b.windowStart > windowMs * 2) RATE_BUCKETS.delete(key);
    }
  }, windowMs);
  timer.unref?.();

  return (req, res, next) => {
    if (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1') return next();
    const now = Date.now();
    const ip = getClientIp(req);
    const isAuthRoute = req.path.startsWith('/api/auth/login') || req.path.startsWith('/api/auth/register');
    const limit = isAuthRoute ? authMax : max;
    const key = `${ip}:${isAuthRoute ? 'auth' : 'api'}`;

    let bucket = RATE_BUCKETS.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { windowStart: now, count: 0 };
      RATE_BUCKETS.set(key, bucket);
    }
    bucket.count += 1;
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - bucket.count)));
    if (bucket.count > limit) {
      return res.status(429).json({
        error: 'Quá nhiều yêu cầu trong thời gian ngắn, vui lòng thử lại sau ít phút.',
        requestId: req.requestId || null,
      });
    }
    return next();
  };
}

export function errorHandler(err, req, res, _next) {
  const raw = Number(err?.status || err?.statusCode);
  const status = raw >= 400 && raw < 600 ? raw : 500;
  if (status >= 500) {
    console.error(`[EkoFlow Error][${req.requestId || '-'}]`, err?.message || err);
  }
  if (res.headersSent) return;
  res.status(status).json({
    error: err?.publicMessage || (status < 500 && err?.message) || 'Lỗi máy chủ nội bộ',
    requestId: req.requestId || null,
  });
}

const STRING_BODY_FIELDS = ['name', 'title', 'email', 'description'];

/** Rejects JSON bodies whose common text fields are not strings, before handlers call string methods on them. */
export function rejectInvalidFieldTypes(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return next();
  for (const field of STRING_BODY_FIELDS) {
    const value = body[field];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `Trường "${field}" không hợp lệ`, code: 'INVALID_FIELD_TYPE', field });
    }
  }
  return next();
}

