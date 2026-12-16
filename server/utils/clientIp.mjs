import net from 'node:net';

/**
 * Normalize an IP address string by trimming and stripping IPv4-mapped IPv6 prefix.
 */
export function normalizeIp(raw) {
  if (!raw) return '';
  let s = String(Array.isArray(raw) ? raw[0] : raw).trim();
  if (s.includes(',')) s = s.split(',')[0].trim();
  if (s.toLowerCase().startsWith('::ffff:')) {
    s = s.slice(7).trim();
  }
  return s;
}

/**
 * Check whether the underlying TCP peer address is loopback (127.0.0.0/8 or ::1).
 */
export function isLoopbackIp(raw) {
  const ip = normalizeIp(raw);
  if (!ip) return false;
  return ip === '::1' || ip === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip);
}

/**
 * Resolve true client IP address.
 * Only trusts CF-Connecting-IP when EKOFLOW_BEHIND_CLOUDFLARE=1 AND the direct TCP socket peer is loopback.
 */
export function getClientIp(req) {
  const socketPeer = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '');
  if (process.env.EKOFLOW_BEHIND_CLOUDFLARE === '1' && isLoopbackIp(socketPeer)) {
    const cfRaw = normalizeIp(req?.headers?.['cf-connecting-ip']);
    if (cfRaw && net.isIP(cfRaw) !== 0) {
      return cfRaw;
    }
  }
  const fallback = normalizeIp(req?.ip) || socketPeer;
  return fallback || 'local';
}
