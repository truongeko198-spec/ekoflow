import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Shrinks what the server sends (JSON, app code, pages) with Brotli or gzip, using only
// Node's own zlib. A chat list of 50 messages drops from ~60 KB to ~8 KB, and the app's
// JavaScript from ~3 MB to well under 1 MB, which matters on phones and on the hosting bill.
// Set EKOFLOW_DISABLE_COMPRESSION=1 when a proxy in front (nginx, Cloudflare) already does it.

const COMPRESSIBLE_TYPE = /^(application\/(json|javascript|xml|manifest\+json|ld\+json)|text\/|image\/svg\+xml)/i;
const STATIC_EXTS = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt', '.map', '.xml']);
const STATIC_CACHE_LIMIT = 40 * 1024 * 1024;

export function compressionDisabled() {
  return process.env.EKOFLOW_DISABLE_COMPRESSION === '1';
}

/** Picks br, then gzip, from an Accept-Encoding header; null when neither is allowed. */
export function pickEncoding(header) {
  const offered = new Map();
  for (const part of String(header || '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q=([0-9.]+)\s*$/.exec(p);
      if (m) q = Number(m[1]);
    }
    offered.set(name, q);
  }
  const allowed = (name) => {
    const q = offered.has(name) ? offered.get(name) : offered.get('*');
    return typeof q === 'number' && q > 0;
  };
  if (allowed('br')) return 'br';
  if (allowed('gzip')) return 'gzip';
  return null;
}

function compressBuffer(buf, encoding, { fast = true } = {}) {
  if (encoding === 'br') {
    return zlib.brotliCompressSync(buf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: fast ? 4 : 11,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
      },
    });
  }
  return zlib.gzipSync(buf, { level: fast ? 6 : 9 });
}

function addVary(res) {
  const current = String(res.getHeader('Vary') || '');
  if (!/accept-encoding/i.test(current)) res.setHeader('Vary', current ? `${current}, Accept-Encoding` : 'Accept-Encoding');
}

/**
 * Compresses responses sent with res.send / res.json (API answers, small pages).
 * Streams and files sent with sendFile are left alone; static app files use staticCompressed().
 */
export function compressResponses({ threshold = 1024 } = {}) {
  return (req, res, next) => {
    if (compressionDisabled()) return next();
    const encoding = pickEncoding(req.headers['accept-encoding']);
    const originalSend = res.send;
    res.send = function sendCompressed(body) {
      // Objects come back here as a JSON string through res.json, so keep the hook for them.
      if (typeof body !== 'string' && !Buffer.isBuffer(body)) return originalSend.call(this, body);
      res.send = originalSend;
      let type = String(res.getHeader('Content-Type') || '');
      if (!type && typeof body === 'string') {
        type = 'text/html; charset=utf-8';
      }
      if (!COMPRESSIBLE_TYPE.test(type)) return originalSend.call(this, body);
      addVary(res);
      const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
      if (
        !encoding ||
        req.method === 'HEAD' ||
        buf.length < threshold ||
        res.getHeader('Content-Encoding') ||
        res.statusCode === 204 ||
        res.statusCode === 304
      ) {
        return originalSend.call(this, body);
      }
      let packed;
      try {
        packed = compressBuffer(buf, encoding);
      } catch {
        return originalSend.call(this, body);
      }
      if (packed.length >= buf.length) return originalSend.call(this, body);
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Encoding', encoding);
      res.removeHeader('Content-Length');
      return originalSend.call(this, packed);
    };
    next();
  };
}

/**
 * Serves the built web app's text files (JS, CSS, HTML, SVG) compressed, keeping the
 * compressed copy in memory. Hashed files under /assets are cached by browsers for a year;
 * pages are checked again each visit so a new release shows up at once.
 */
export function staticCompressed(rootDir, { immutablePrefix = '/assets/' } = {}) {
  const root = path.resolve(rootDir);
  const cache = new Map();
  let cacheBytes = 0;

  function cachedCopy(fullPath, stat, encoding) {
    const key = `${encoding}:${fullPath}`;
    const hit = cache.get(key);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.buf;
    const raw = fs.readFileSync(fullPath);
    const buf = encoding ? compressBuffer(raw, encoding, { fast: false }) : raw;
    if (hit) cacheBytes -= hit.buf.length;
    if (cacheBytes + buf.length > STATIC_CACHE_LIMIT) {
      cache.clear();
      cacheBytes = 0;
    }
    cache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, buf });
    cacheBytes += buf.length;
    return buf;
  }

  function serve(req, res, relPath, next) {
    let decoded;
    try {
      decoded = decodeURIComponent(relPath);
    } catch {
      return next();
    }
    const fullPath = path.resolve(root, `.${path.posix.normalize(`/${decoded}`)}`);
    if (!fullPath.startsWith(root + path.sep)) return next();
    const ext = path.extname(fullPath).toLowerCase();
    if (!STATIC_EXTS.has(ext)) return next();
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      return next();
    }
    if (!stat.isFile()) return next();
    const encoding = compressionDisabled() ? null : pickEncoding(req.headers['accept-encoding']);
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${encoding || 'id'}"`;
    res.type(ext);
    addVary(res);
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', stat.mtime.toUTCString());
    res.setHeader(
      'Cache-Control',
      relPath.startsWith(immutablePrefix) ? 'public, max-age=31536000, immutable' : 'no-cache',
    );
    const inm = String(req.headers['if-none-match'] || '');
    if (inm && inm.split(',').some((t) => t.trim() === etag)) {
      res.status(304);
      return res.end();
    }
    let buf;
    try {
      buf = cachedCopy(fullPath, stat, encoding);
    } catch {
      return next();
    }
    if (encoding) res.setHeader('Content-Encoding', encoding);
    res.setHeader('Content-Length', String(buf.length));
    if (req.method === 'HEAD') return res.end();
    return res.end(buf);
  }

  const middleware = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    return serve(req, res, req.path, next);
  };
  /** Sends a file from the root (the app shell for any page address). */
  middleware.sendFile = (req, res, next, relPath) => serve(req, res, relPath, next);
  return middleware;
}
