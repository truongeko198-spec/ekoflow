import { getClientIp } from '../utils/clientIp.mjs';

export function createLoginRateLimiter({ windowMs = 10 * 60 * 1000, maxFailures = 8 } = {}) {
  const buckets = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (now - entry.firstAt > windowMs) {
        buckets.delete(key);
      }
    }
  }, Math.min(windowMs, 60 * 1000));
  cleanup.unref?.();

  function keyFor(req) {
    const ip = getClientIp(req);
    const email = String(req.body?.email || '').trim().toLowerCase();
    return `${ip}|${email}`;
  }

  function check(req, res, next) {
    const key = keyFor(req);
    const entry = buckets.get(key);
    if (!entry) return next();
    const now = Date.now();
    if (now - entry.firstAt > windowMs) {
      buckets.delete(key);
      return next();
    }
    if (entry.count >= maxFailures) {
      const retrySec = Math.max(1, Math.ceil((windowMs - (now - entry.firstAt)) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({
        error: 'Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau ít phút.',
        retry_after_seconds: retrySec,
      });
    }
    return next();
  }

  function recordFailure(req) {
    const key = keyFor(req);
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || now - entry.firstAt > windowMs) {
      buckets.set(key, { count: 1, firstAt: now });
      return 1;
    }
    entry.count += 1;
    return entry.count;
  }

  function clearFailures(req) {
    buckets.delete(keyFor(req));
  }

  return { check, recordFailure, clearFailures };
}
