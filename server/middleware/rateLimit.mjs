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

// Per-user send limit (sliding window), e.g. chat messages: at most `max` in `windowMs`.
// hit(key) records an attempt and returns null when allowed, or the seconds to wait.
// Applies to everyone, admins included; EKOFLOW_DISABLE_RATE_LIMIT=1 turns it off (tests).
export function createSendRateLimiter({ max = 20, windowMs = 10_000 } = {}) {
  const hits = new Map();
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, list] of hits) {
      if (!list.length || list[list.length - 1] <= cutoff) hits.delete(key);
    }
  }, Math.max(windowMs, 30_000));
  cleanup.unref?.();

  function hit(key, now = Date.now()) {
    if (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1' || !key) return null;
    const cutoff = now - windowMs;
    const list = (hits.get(key) || []).filter((t) => t > cutoff);
    if (list.length >= max) {
      hits.set(key, list);
      return Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
    }
    list.push(now);
    hits.set(key, list);
    return null;
  }

  return { hit };
}
