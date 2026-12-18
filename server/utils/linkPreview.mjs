// Link previews (title, description, image) for URLs posted in chat.
//
// The server fetches the page on the user's behalf, so every request is guarded against
// reaching internal machines: only http/https on ports 80/443, every DNS answer is
// checked (and the connection is pinned to the checked address, so DNS rebinding can't
// swap in a private IP), redirects are re-checked hop by hop, and the body is capped.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 24 * 3600 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const BLOCKED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0]);

export function isPublicAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) {
    const n = ipv4ToInt(ip);
    return !BLOCKED_V4.some(([base, mask]) => ((n & mask) >>> 0) === base);
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped / translated forms: judge the embedded IPv4 address.
    const mapped = lower.match(/^(?:::ffff:|::ffff:0:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    if (lower === '::' || lower === '::1') return false;
    const first = parseInt(lower.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
    if ((first & 0xff00) === 0xff00) return false; // multicast
    if (first === 0x2001 && lower.startsWith('2001:db8')) return false; // documentation
    if (lower.startsWith('::ffff:') || lower.startsWith('64:ff9b:')) return false; // hex-mapped forms
    return true;
  }
  return false;
}

function allowPrivateForTests() {
  return process.env.EKOFLOW_LINK_PREVIEW_ALLOW_PRIVATE === '1' && process.env.NODE_ENV !== 'production';
}

export function normalizePreviewUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port && !['80', '443'].includes(u.port) && !allowPrivateForTests()) return null;
  u.hash = '';
  const s = u.toString();
  return s.length <= 2048 ? s : null;
}

// dns.lookup replacement that refuses any non-public answer; used for the actual socket,
// so the address we connect to is the one we checked.
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options?.family || 4 }];
    if (!list.length) return callback(new Error('NO_ADDRESS'));
    if (!allowPrivateForTests() && list.some((a) => !isPublicAddress(a.address))) {
      const e = new Error('BLOCKED_ADDRESS');
      e.code = 'BLOCKED_ADDRESS';
      return callback(e);
    }
    if (options?.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

function fetchOnce(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && !allowPrivateForTests() && !isPublicAddress(u.hostname.replace(/^\[|\]$/g, ''))) {
      const e = new Error('BLOCKED_ADDRESS');
      e.code = 'BLOCKED_ADDRESS';
      return reject(e);
    }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        lookup: guardedLookup,
        agent: false,
        timeout: TIMEOUT_MS,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; EkoFlowLinkPreview/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'Accept-Language': 'vi,en;q=0.8',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ redirect: new URL(res.headers.location, u).toString() });
        }
        const type = String(res.headers['content-type'] || '').toLowerCase();
        if (status < 200 || status >= 300 || !(type.includes('text/html') || type.includes('application/xhtml'))) {
          res.resume();
          return resolve({ status, html: '' });
        }
        let size = 0;
        const chunks = [];
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            chunks.push(chunk.subarray(0, Math.max(0, chunk.length - (size - MAX_BYTES))));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        const done = () => resolve({ status, html: Buffer.concat(chunks).toString('utf8'), finalUrl: url });
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      },
    );
    req.on('timeout', () => req.destroy(new Error('TIMEOUT')));
    req.on('error', reject);
    req.end();
  });
}

const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITY_MAP[name.toLowerCase()] ?? m);
}
function safeChar(code) {
  try {
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  } catch {
    return '';
  }
}
function clean(s, max) {
  const out = decodeEntities(s).replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

export function parsePreviewHtml(html, pageUrl) {
  const head = String(html || '').slice(0, MAX_BYTES);
  const metas = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const content = (tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
    if (key && content !== undefined && !(key.toLowerCase() in metas)) metas[key.toLowerCase()] = content;
  }
  const titleTag = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const title = clean(metas['og:title'] || metas['twitter:title'] || titleTag || '', 200);
  const description = clean(metas['og:description'] || metas['twitter:description'] || metas.description || '', 300);
  const siteName = clean(metas['og:site_name'] || '', 80);
  let image = metas['og:image:secure_url'] || metas['og:image'] || metas['twitter:image'] || '';
  try {
    image = image ? new URL(decodeEntities(image), pageUrl).toString() : '';
  } catch {
    image = '';
  }
  // Only https images are shown; anything else is dropped rather than loaded insecurely.
  if (image && !image.startsWith('https://')) image = '';
  if (image.length > 1024) image = '';
  return { title, description, site_name: siteName, image };
}

export async function fetchLinkPreview(rawUrl) {
  let url = normalizePreviewUrl(rawUrl);
  if (!url) return { ok: false, error: 'INVALID_URL' };
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let r;
    try {
      r = await fetchOnce(url);
    } catch (err) {
      return { ok: false, error: err?.code === 'BLOCKED_ADDRESS' || err?.message === 'BLOCKED_ADDRESS' ? 'BLOCKED' : 'FETCH_FAILED' };
    }
    if (r.redirect) {
      const next = normalizePreviewUrl(r.redirect);
      if (!next) return { ok: false, error: 'INVALID_URL' };
      url = next;
      continue;
    }
    if (!r.html) return { ok: false, error: 'NOT_HTML' };
    const meta = parsePreviewHtml(r.html, url);
    if (!meta.title && !meta.description) return { ok: false, error: 'NO_METADATA' };
    return { ok: true, url, ...meta };
  }
  return { ok: false, error: 'TOO_MANY_REDIRECTS' };
}

export function ensureLinkPreviewTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS link_previews (
    url TEXT PRIMARY KEY,
    ok INTEGER NOT NULL DEFAULT 0,
    data_json TEXT NOT NULL DEFAULT '{}',
    fetched_at TEXT NOT NULL
  )`);
}

const inflight = new Map();

export async function getLinkPreviewCached(db, rawUrl) {
  const url = normalizePreviewUrl(rawUrl);
  if (!url) return { ok: false, error: 'INVALID_URL' };
  const row = db.prepare('SELECT * FROM link_previews WHERE url = ?').get(url);
  if (row) {
    const age = Date.now() - Date.parse(row.fetched_at);
    if (age < (row.ok ? CACHE_TTL_MS : FAIL_TTL_MS)) {
      try {
        return JSON.parse(row.data_json);
      } catch {}
    }
  }
  if (inflight.has(url)) return inflight.get(url);
  const p = fetchLinkPreview(url)
    .then((result) => {
      db.prepare(
        `INSERT INTO link_previews (url, ok, data_json, fetched_at) VALUES (?,?,?,?)
         ON CONFLICT(url) DO UPDATE SET ok = excluded.ok, data_json = excluded.data_json, fetched_at = excluded.fetched_at`,
      ).run(url, result.ok ? 1 : 0, JSON.stringify(result), new Date().toISOString());
      // Keep the cache bounded.
      db.prepare("DELETE FROM link_previews WHERE fetched_at < ?").run(new Date(Date.now() - 7 * CACHE_TTL_MS).toISOString());
      return result;
    })
    .finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}
