// Outbound HTTP calls to addresses that users type in (webhooks, automation actions).
//
// A webhook URL is chosen by a company admin or by anyone who can build an automation, so
// without a guard it can be pointed at the server's own network: 127.0.0.1, the router,
// another tenant's service, or a cloud metadata address. Every request here:
// - only goes to http(s), with no user:password in the URL,
// - resolves the host and refuses private, loopback, link-local and similar addresses,
//   and connects to exactly the address it checked (no DNS re-binding in between),
// - does not follow redirects, times out after a few seconds and reads at most 64 KB back.
//
// Self-hosted setups that really do post to an internal system can opt in with
// EKOFLOW_ALLOW_PRIVATE_WEBHOOKS=1 on the server.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { isPublicAddress } from './linkPreview.mjs';

const MAX_RESPONSE_BYTES = 64 * 1024;
export const PRIVATE_TARGET_ERROR = 'Địa chỉ nhận trỏ vào mạng nội bộ hoặc máy chủ EkoFlow, không thể gửi tới đó';

export function privateWebhooksAllowed() {
  return process.env.EKOFLOW_ALLOW_PRIVATE_WEBHOOKS === '1';
}

function stripBrackets(host) {
  return String(host || '').replace(/^\[|\]$/g, '');
}

function isInternalHostName(host) {
  const h = stripBrackets(host).toLowerCase();
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.lan') ||
    h === 'metadata.google.internal'
  );
}

/**
 * Validate a raw hostname or IP literal (e.g. SMTP/IMAP host).
 */
export function checkOutboundHost(rawHost, { allowPrivateEnv = 'EKOFLOW_ALLOW_PRIVATE_WEBHOOKS' } = {}) {
  const host = stripBrackets(String(rawHost || '').trim()).toLowerCase();
  if (!host) return { ok: false, error: 'Địa chỉ máy chủ không hợp lệ' };
  if (host.length > 253 || /[\s/\\?#@]/.test(host)) {
    return { ok: false, error: 'Địa chỉ máy chủ không hợp lệ' };
  }
  const allowPrivate = process.env[allowPrivateEnv] === '1';
  if (!allowPrivate) {
    if (isInternalHostName(host) || (net.isIP(host) && !isPublicAddress(host))) {
      return { ok: false, error: PRIVATE_TARGET_ERROR };
    }
  }
  return { ok: true, host };
}

/**
 * Resolve hostname via DNS and reject any private/loopback/link-local address.
 *
 * On success the result also says where to connect: `connectHost` is the address that was
 * checked and `servername` the name to give TLS (SNI and certificate). Connect to `connectHost`,
 * not to the name again: a second lookup can answer with a different, internal address
 * (DNS rebinding). `servername` is undefined for an IP literal, which has no SNI.
 */
export async function assertPublicHostAsync(rawHost, { allowPrivateEnv = 'EKOFLOW_ALLOW_PRIVATE_WEBHOOKS' } = {}) {
  const checked = checkOutboundHost(rawHost, { allowPrivateEnv });
  if (!checked.ok) return checked;
  const literal = Boolean(net.isIP(checked.host));
  // Private targets allowed by the operator: nothing to pin, connect by name.
  if (process.env[allowPrivateEnv] === '1') {
    return { ...checked, connectHost: checked.host, servername: literal ? undefined : checked.host };
  }
  if (literal) {
    return isPublicAddress(checked.host)
      ? { ...checked, connectHost: checked.host, servername: undefined }
      : { ok: false, error: PRIVATE_TARGET_ERROR };
  }
  try {
    const list = await dns.promises.lookup(checked.host, { all: true, verbatim: true });
    if (!Array.isArray(list) || !list.length) {
      return { ok: false, error: 'Không phân giải được tên miền máy chủ' };
    }
    if (list.some((a) => !isPublicAddress(a.address))) {
      return { ok: false, error: PRIVATE_TARGET_ERROR };
    }
    return { ok: true, host: checked.host, addresses: list, connectHost: list[0].address, servername: checked.host };
  } catch {
    return { ok: false, error: 'Không phân giải được tên miền máy chủ' };
  }
}

// Quick check when a URL is saved. The real guard runs again at send time after DNS.
export function checkOutboundUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return { ok: false, error: 'Địa chỉ nhận không hợp lệ' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Địa chỉ nhận phải bắt đầu bằng http:// hoặc https://' };
  if (u.username || u.password) return { ok: false, error: 'Địa chỉ nhận không được chứa tên đăng nhập hay mật khẩu' };
  if (String(raw).length > 2048) return { ok: false, error: 'Địa chỉ nhận quá dài' };
  if (!privateWebhooksAllowed()) {
    const host = stripBrackets(u.hostname).toLowerCase();
    const looksInternal =
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.lan') ||
      host === 'metadata.google.internal';
    if (looksInternal || (net.isIP(host) && !isPublicAddress(host))) return { ok: false, error: PRIVATE_TARGET_ERROR };
  }
  return { ok: true, url: u.toString() };
}

function makeGuardedLookup(allowPrivate) {
  return (hostname, options, callback) => guardedLookupWith(allowPrivate, hostname, options, callback);
}

function guardedLookup(hostname, options, callback) {
  guardedLookupWith(privateWebhooksAllowed(), hostname, options, callback);
}

function guardedLookupWith(allowPrivate, hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options?.family || 4 }];
    if (!list.length) return callback(new Error('NO_ADDRESS'));
    if (!allowPrivate && list.some((a) => !isPublicAddress(a.address))) {
      const e = new Error(PRIVATE_TARGET_ERROR);
      e.code = 'BLOCKED_ADDRESS';
      return callback(e);
    }
    if (options?.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

/**
 * POST a JSON body to a user-supplied URL with the guards above.
 * Resolves to { status, ok, text, error } and never throws.
 */
export function postJsonSafely(rawUrl, { body, headers = {}, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const checked = checkOutboundUrl(rawUrl);
    if (!checked.ok) return resolve({ status: 0, ok: false, text: '', error: checked.error });
    const u = new URL(checked.url);
    const host = stripBrackets(u.hostname);
    if (net.isIP(host) && !privateWebhooksAllowed() && !isPublicAddress(host)) {
      return resolve({ status: 0, ok: false, text: '', error: PRIVATE_TARGET_ERROR });
    }
    const payload = typeof body === 'string' ? body : JSON.stringify(body ?? {});
    const lib = u.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      resolve(out);
    };
    const req = lib.request(
      u,
      {
        method: 'POST',
        lookup: guardedLookup,
        agent: false,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'EkoFlow-Webhook/1.0',
          ...headers,
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        let size = 0;
        const chunks = [];
        res.on('data', (chunk) => {
          if (size >= MAX_RESPONSE_BYTES) return;
          size += chunk.length;
          chunks.push(size > MAX_RESPONSE_BYTES ? chunk.subarray(0, chunk.length - (size - MAX_RESPONSE_BYTES)) : chunk);
          if (size >= MAX_RESPONSE_BYTES) res.destroy();
        });
        const done = () => finish({ status, ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString('utf8') });
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Hết thời gian chờ phản hồi')));
    req.on('error', (err) => finish({ status: 0, ok: false, text: '', error: String(err?.message || 'Lỗi kết nối webhook') }));
    req.end(payload);
  });
}

/**
 * GET or POST to a URL set by a company admin (for example an identity provider), with the
 * same address guards as webhooks. https only unless `allowPrivateEnv` is set to 1, which
 * also allows private addresses for self-hosted setups.
 * Resolves to { status, ok, text, error } and never throws.
 */
export function requestTextSafely(
  rawUrl,
  { method = 'GET', body = null, headers = {}, timeoutMs = 8000, maxBytes = 256 * 1024, allowPrivateEnv = 'EKOFLOW_ALLOW_PRIVATE_WEBHOOKS' } = {},
) {
  return new Promise((resolve) => {
    const allowPrivate = process.env[allowPrivateEnv] === '1';
    let u;
    try {
      u = new URL(String(rawUrl || '').trim());
    } catch {
      return resolve({ status: 0, ok: false, text: '', error: 'Địa chỉ không hợp lệ' });
    }
    if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) {
      return resolve({ status: 0, ok: false, text: '', error: 'Địa chỉ phải dùng https://' });
    }
    if (u.username || u.password) return resolve({ status: 0, ok: false, text: '', error: 'Địa chỉ không được chứa mật khẩu' });
    const host = stripBrackets(u.hostname).toLowerCase();
    if (!allowPrivate && (isInternalHostName(host) || (net.isIP(host) && !isPublicAddress(host)))) {
      return resolve({ status: 0, ok: false, text: '', error: PRIVATE_TARGET_ERROR });
    }
    const payload = body == null ? null : String(body);
    const lib = u.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      resolve(out);
    };
    const req = lib.request(
      u,
      {
        method,
        lookup: makeGuardedLookup(allowPrivate),
        agent: false,
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'EkoFlow/1.0',
          Accept: 'application/json',
          ...headers,
          ...(payload != null ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        let size = 0;
        const chunks = [];
        let tooLarge = false;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            tooLarge = true;
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        const done = () =>
          finish(
            tooLarge
              ? { status, ok: false, text: '', error: 'Phản hồi quá lớn' }
              : { status, ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString('utf8') },
          );
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Hết thời gian chờ phản hồi')));
    req.on('error', (err) => finish({ status: 0, ok: false, text: '', error: String(err?.message || 'Lỗi kết nối') }));
    req.end(payload ?? undefined);
  });
}
