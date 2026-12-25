// Access tokens for a self-hosted LiveKit SFU: an HS256 JWT signed with the API secret.
import crypto from 'node:crypto';

function b64url(value) {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
}

export function createLivekitToken({ apiKey, apiSecret, identity, name = '', room, ttlSeconds = 6 * 3600, metadata = '', canPublish = true }) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: apiKey,
    sub: identity,
    name,
    nbf: now - 10,
    exp: now + Math.max(60, Math.floor(ttlSeconds)),
    jti: crypto.randomUUID(),
    metadata,
    video: { room, roomJoin: true, canPublish, canSubscribe: true, canPublishData: true },
  };
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const body = b64url(payload);
  const sig = crypto.createHmac('sha256', apiSecret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

// Client SDKs connect over WebSocket; accept https:// in settings and hand out wss://.
export function livekitClientUrl(raw) {
  const url = String(raw || '').trim();
  if (/^https:\/\//i.test(url)) return url.replace(/^https:/i, 'wss:');
  if (/^http:\/\//i.test(url)) return url.replace(/^http:/i, 'ws:');
  return url;
}
