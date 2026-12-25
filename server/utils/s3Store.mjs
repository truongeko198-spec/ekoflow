// Minimal client for S3-compatible object storage (AWS S3, Cloudflare R2, Backblaze B2,
// Wasabi, MinIO), signed with AWS Signature V4 and path-style URLs.
import crypto from 'node:crypto';

const EMPTY_SHA256 = crypto.createHash('sha256').update('').digest('hex');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function rfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeKey(key) {
  return String(key).split('/').map(rfc3986).join('/');
}

export function s3ConfigFromEnv(env = process.env) {
  const endpoint = String(env.EKOFLOW_BACKUP_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = String(env.EKOFLOW_BACKUP_S3_BUCKET || '').trim();
  if (!endpoint || !bucket) return null;
  return {
    endpoint,
    bucket,
    region: String(env.EKOFLOW_BACKUP_S3_REGION || 'auto').trim() || 'auto',
    prefix: String(env.EKOFLOW_BACKUP_S3_PREFIX || 'ekoflow').trim().replace(/^\/+|\/+$/g, ''),
    accessKeyId: String(env.EKOFLOW_BACKUP_S3_ACCESS_KEY_ID || '').trim(),
    secretAccessKey: String(env.EKOFLOW_BACKUP_S3_SECRET_ACCESS_KEY || '').trim(),
  };
}

export function createS3Store(config, { fetchImpl = fetch } = {}) {
  const base = new URL(config.endpoint);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && process.env.EKOFLOW_BACKUP_S3_ALLOW_HTTP === '1')) {
    throw new Error('Địa chỉ kho sao lưu phải dùng https://');
  }
  const prefix = config.prefix ? `${config.prefix}/` : '';

  async function send(method, key, { query = {}, body = null, headers = {} } = {}) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const canonicalUri = `${base.pathname.replace(/\/$/, '')}/${rfc3986(config.bucket)}${key === null ? '/' : `/${encodeKey(key)}`}`;
    const canonicalQuery = Object.keys(query)
      .sort()
      .map((k) => `${rfc3986(k)}=${rfc3986(String(query[k]))}`)
      .join('&');
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    const allHeaders = { host: base.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...headers };
    const names = Object.keys(allHeaders).map((h) => h.toLowerCase()).sort();
    const lower = Object.fromEntries(Object.entries(allHeaders).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const canonicalHeaders = names.map((h) => `${h}:${lower[h]}\n`).join('');
    const signedHeaders = names.join(';');
    const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${dateStamp}/${config.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const kDate = hmac(`AWS4${config.secretAccessKey}`, dateStamp);
    const kSigning = hmac(hmac(hmac(kDate, config.region), 's3'), 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const url = `${base.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
    const reqHeaders = { ...allHeaders, authorization };
    delete reqHeaders.host;
    const res = await fetchImpl(url, { method, headers: reqHeaders, body: body || undefined, signal: AbortSignal.timeout(120_000) });
    return res;
  }

  async function expectOk(res, what) {
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] || res.status;
    throw new Error(`Kho sao lưu từ chối ${what} (${code})`);
  }

  return {
    describe: () => `s3://${config.bucket}/${config.prefix || ''}`,

    async put(key, body, contentType = 'application/octet-stream') {
      await expectOk(await send('PUT', prefix + key, { body, headers: { 'content-type': contentType } }), 'lệnh ghi');
    },

    async get(key) {
      const res = await send('GET', prefix + key);
      if (res.status === 404) return null;
      await expectOk(res, 'lệnh đọc');
      return Buffer.from(await res.arrayBuffer());
    },

    async exists(key) {
      const res = await send('HEAD', prefix + key);
      if (res.status === 404) return false;
      await expectOk(res, 'lệnh kiểm tra');
      return true;
    },

    async remove(key) {
      const res = await send('DELETE', prefix + key);
      if (res.status !== 404) await expectOk(res, 'lệnh xóa');
    },

    // Keys under `sub` (relative to the configured prefix).
    async list(sub) {
      const keys = [];
      let token = '';
      for (let page = 0; page < 1000; page++) {
        const query = { 'list-type': '2', prefix: prefix + sub, 'max-keys': '1000' };
        if (token) query['continuation-token'] = token;
        const res = await expectOk(await send('GET', null, { query }), 'lệnh liệt kê');
        const xml = await res.text();
        for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
          const full = m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
          keys.push(full.slice(prefix.length));
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] || '' : '';
        if (!token) break;
      }
      return keys;
    },
  };
}
