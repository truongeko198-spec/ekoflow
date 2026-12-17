import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v4 as uuid } from 'uuid';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = process.env.EKOFLOW_DATA_ROOT
  ? path.resolve(process.env.EKOFLOW_DATA_ROOT)
  : __dirname;
const KEYSTORE_PATH = path.join(DATA_ROOT, 'vault-master.key');

const CHUNK_MAGIC = Buffer.from('EKOV1', 'ascii');
const BLOCK_MAGIC = Buffer.from('EKOB1', 'ascii');
const BLOCK_HEADER_SIZE = 18; // 5B magic + 1B ver + 4B blockSize + 8B origSize
const DEFAULT_BLOCK_SIZE = 64 * 1024; // 64KB
const BLOCK_OVERHEAD = 12 + 16; // 12B IV + 16B GCM AuthTag

let cachedMaster = null;
const DEFAULT_DEK_CACHE_MAX_ENTRIES = 256;
const DEFAULT_DEK_CACHE_TTL_MS = 15 * 60 * 1000;
let dekCacheMaxEntries = Math.max(1, Number(process.env.EKOFLOW_DEK_CACHE_MAX_ENTRIES || DEFAULT_DEK_CACHE_MAX_ENTRIES));
let dekCacheTtlMs = Math.max(1000, Number(process.env.EKOFLOW_DEK_CACHE_TTL_MS || DEFAULT_DEK_CACHE_TTL_MS));
const dekUnwrapCache = new Map();

function pruneExpiredDekEntries(now = Date.now()) {
  for (const [k, entry] of dekUnwrapCache.entries()) {
    if (!entry || entry.expiresAt <= now) {
      dekUnwrapCache.delete(k);
    }
  }
}

function pruneAndEnforceDekCacheLimit(now = Date.now()) {
  pruneExpiredDekEntries(now);
  while (dekUnwrapCache.size > dekCacheMaxEntries) {
    const oldestKey = dekUnwrapCache.keys().next().value;
    if (oldestKey === undefined) break;
    dekUnwrapCache.delete(oldestKey);
  }
}

export function configureDekCache({ maxEntries, ttlMs } = {}) {
  if (maxEntries !== undefined) {
    dekCacheMaxEntries = Math.max(1, Math.trunc(Number(maxEntries) || DEFAULT_DEK_CACHE_MAX_ENTRIES));
  }
  if (ttlMs !== undefined) {
    dekCacheTtlMs = Math.max(1, Math.trunc(Number(ttlMs) || DEFAULT_DEK_CACHE_TTL_MS));
  }
  pruneAndEnforceDekCacheLimit();
}

export function clearDekCache() {
  dekUnwrapCache.clear();
}

export function getDekCacheStats() {
  pruneExpiredDekEntries();
  return {
    size: dekUnwrapCache.size,
    maxEntries: dekCacheMaxEntries,
    ttlMs: dekCacheTtlMs,
  };
}

export function getMasterKeyInfo() {
  if (cachedMaster) return cachedMaster;
  const envVal = String(process.env.EKOFLOW_MASTER_KEY || '').trim();
  if (envVal) {
    const keyBuf = /^[a-f0-9]{64}$/i.test(envVal)
      ? Buffer.from(envVal, 'hex')
      : crypto.scryptSync(envVal, 'ekoflow-master-kek-v1', 32);
    cachedMaster = { key: keyBuf, source: 'env' };
    return cachedMaster;
  }

  if (fs.existsSync(KEYSTORE_PATH)) {
    const hex = fs.readFileSync(KEYSTORE_PATH, 'utf8').trim();
    if (/^[a-f0-9]{64}$/i.test(hex)) {
      cachedMaster = { key: Buffer.from(hex, 'hex'), source: 'keystore' };
      return cachedMaster;
    }
  }

  const keyBuf = crypto.randomBytes(32);
  const tmpPath = `${KEYSTORE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, keyBuf.toString('hex') + '\n', { mode: 0o600 });
  fs.renameSync(tmpPath, KEYSTORE_PATH);
  try {
    fs.chmodSync(KEYSTORE_PATH, 0o600);
  } catch {}
  cachedMaster = { key: keyBuf, source: 'keystore' };
  return cachedMaster;
}

export function deriveSubkey(context, keyMaterial = getMasterKeyInfo().key) {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      keyMaterial,
      Buffer.from('ekoflow-vault-v1', 'utf8'),
      Buffer.from(String(context), 'utf8'),
      32,
    ),
  );
}

function aesGcmEncrypt(plainBuf, keyBuf, aad = null) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) cipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(String(aad), 'utf8'));
  const enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, tag, enc };
}

function aesGcmDecrypt(encBuf, keyBuf, iv, tag, aad = null) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) decipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encBuf), decipher.final()]);
}

function buildBlockAad({ version, blockIndex, plainBlockLen, blockSize, origSize, context }) {
  const fixed = Buffer.allocUnsafe(21);
  fixed.writeUInt8(Number(version) & 0xff, 0);
  fixed.writeUInt32BE(Number(blockIndex) >>> 0, 1);
  fixed.writeUInt32BE(Number(plainBlockLen) >>> 0, 5);
  fixed.writeUInt32BE(Number(blockSize) >>> 0, 9);
  fixed.writeBigUInt64BE(BigInt(origSize), 13);
  return Buffer.concat([fixed, Buffer.from(String(context || 'vault:media'), 'utf8')]);
}

export function secretAad(table, column, id) {
  return `${String(table || '')}:${String(column || '')}:${String(id ?? '')}`;
}

function wrapDek(dekBuf) {
  const wrapKey = deriveSubkey('vault:org-wrap');
  const { iv, tag, enc } = aesGcmEncrypt(dekBuf, wrapKey);
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function unwrapDek(wrappedB64) {
  const now = Date.now();
  const cached = dekUnwrapCache.get(wrappedB64);
  if (cached) {
    if (cached.expiresAt > now) {
      // Touch for LRU ordering
      dekUnwrapCache.delete(wrappedB64);
      dekUnwrapCache.set(wrappedB64, cached);
      return Buffer.from(cached.dek);
    }
    dekUnwrapCache.delete(wrappedB64);
  }
  const wrapKey = deriveSubkey('vault:org-wrap');
  const raw = Buffer.from(wrappedB64, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const plain = aesGcmDecrypt(enc, wrapKey, iv, tag);
  if (dekUnwrapCache.size >= dekCacheMaxEntries) {
    pruneExpiredDekEntries(now);
  }
  while (dekUnwrapCache.size >= dekCacheMaxEntries) {
    const oldestKey = dekUnwrapCache.keys().next().value;
    if (oldestKey === undefined) break;
    dekUnwrapCache.delete(oldestKey);
  }
  dekUnwrapCache.set(wrappedB64, {
    dek: Buffer.from(plain),
    expiresAt: now + dekCacheTtlMs,
  });
  return plain;
}

export function ensureOrgDek(db, orgId = 'org-ekotech') {
  const oid = orgId || 'org-ekotech';
  const active = db
    .prepare('SELECT key_version, wrapped_dek FROM org_keys WHERE org_id = ? AND active = 1 ORDER BY key_version DESC LIMIT 1')
    .get(oid);
  if (active) {
    return {
      keyVersion: Number(active.key_version),
      dekBuffer: unwrapDek(active.wrapped_dek),
    };
  }
  const latest = db.prepare('SELECT MAX(key_version) as mv FROM org_keys WHERE org_id = ?').get(oid);
  const nextVer = Number(latest?.mv || 0) + 1;
  const dekBuffer = crypto.randomBytes(32);
  const wrapped = wrapDek(dekBuffer);
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO org_keys (id, org_id, key_version, wrapped_dek, active, created_at) VALUES (?,?,?,?,?,?)',
  ).run(`okey-${uuid().slice(0, 8)}`, oid, nextVer, wrapped, 1, now);
  return { keyVersion: nextVer, dekBuffer };
}

export function getOrgDek(db, orgId = 'org-ekotech', keyVersion = null) {
  const oid = orgId || 'org-ekotech';
  if (keyVersion !== null && keyVersion !== undefined) {
    const row = db
      .prepare('SELECT key_version, wrapped_dek FROM org_keys WHERE org_id = ? AND key_version = ? LIMIT 1')
      .get(oid, Number(keyVersion));
    if (row) {
      return {
        keyVersion: Number(row.key_version),
        dekBuffer: unwrapDek(row.wrapped_dek),
      };
    }
  }
  return ensureOrgDek(db, oid);
}

export function rotateOrgDek(db, orgId = 'org-ekotech') {
  const oid = orgId || 'org-ekotech';
  const latest = db.prepare('SELECT MAX(key_version) as mv FROM org_keys WHERE org_id = ?').get(oid);
  const nextVer = Number(latest?.mv || 0) + 1;
  const dekBuffer = crypto.randomBytes(32);
  const wrapped = wrapDek(dekBuffer);
  const now = new Date().toISOString();

  db.prepare('UPDATE org_keys SET active = 0 WHERE org_id = ?').run(oid);
  db.prepare(
    'INSERT INTO org_keys (id, org_id, key_version, wrapped_dek, active, created_at) VALUES (?,?,?,?,?,?)',
  ).run(`okey-${uuid().slice(0, 8)}`, oid, nextVer, wrapped, 1, now);

  return { keyVersion: nextVer, rotatedAt: now };
}

export function encryptSecret(plaintext, { db = null, orgId = 'org-ekotech', context = 'vault:secrets', aad = '' } = {}) {
  const str = String(plaintext ?? '');
  if (!str) return '';
  if (str.startsWith('ekov1:')) return str;

  let keyVersion = 0;
  let keyBuf;
  if (db) {
    const dek = ensureOrgDek(db, orgId);
    keyVersion = dek.keyVersion;
    keyBuf = deriveSubkey(context, dek.dekBuffer);
  } else {
    keyBuf = deriveSubkey(context);
  }

  const aadStr = String(aad ?? '');
  const aadBuf = aadStr ? Buffer.from(aadStr, 'utf8') : null;
  const { iv, tag, enc } = aesGcmEncrypt(Buffer.from(str, 'utf8'), keyBuf, aadBuf);
  const payload = Buffer.concat([iv, tag, enc]).toString('base64');
  return aadBuf ? `ekov1:${keyVersion}:aad:${payload}` : `ekov1:${keyVersion}:${payload}`;
}

export function decryptSecret(
  value,
  { db = null, orgId = 'org-ekotech', context = 'vault:secrets', aad = '', requireAad = false } = {},
) {
  const str = String(value ?? '');
  if (!str) return '';
  if (!str.startsWith('ekov1:')) return str;

  const parts = str.split(':');
  if (parts.length < 3) return str;
  const keyVersion = Number(parts[1]) || 0;
  const hasAadMarker = parts[2] === 'aad';
  if (!hasAadMarker && requireAad) {
    throw new Error('Secret ciphertext missing required AAD binding');
  }
  if (hasAadMarker && parts.length < 4) {
    throw new Error('Invalid AAD-bound secret ciphertext');
  }
  const b64Part = hasAadMarker ? parts.slice(3).join(':') : parts.slice(2).join(':');
  const raw = Buffer.from(b64Part, 'base64');
  if (raw.length < 28) return '';

  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);

  let keyBuf;
  if (db && keyVersion > 0) {
    const dek = getOrgDek(db, orgId, keyVersion);
    keyBuf = deriveSubkey(context, dek.dekBuffer);
  } else {
    keyBuf = deriveSubkey(context);
  }

  let aadBuf = null;
  if (hasAadMarker) {
    const aadStr = String(aad ?? '');
    if (!aadStr) {
      throw new Error('AAD is required to decrypt AAD-bound secret');
    }
    aadBuf = Buffer.from(aadStr, 'utf8');
  }

  return aesGcmDecrypt(enc, keyBuf, iv, tag, aadBuf).toString('utf8');
}

// Authenticated Field-Level Encryption with AAD (prevents cross-record / cross-org ciphertext swapping)
export function encryptField(plaintext, { db = null, orgId = 'org-ekotech', aad = '' } = {}) {
  const str = String(plaintext ?? '');
  if (!str) return '';
  if (str.startsWith('ekof1:')) return str;

  let keyVersion = 0;
  let keyBuf;
  if (db) {
    const dek = ensureOrgDek(db, orgId);
    keyVersion = dek.keyVersion;
    keyBuf = deriveSubkey(`vault:field:${orgId}`, dek.dekBuffer);
  } else {
    keyBuf = deriveSubkey(`vault:field:${orgId}`);
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const enc = Buffer.concat([cipher.update(Buffer.from(str, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `ekof1:${keyVersion}:${Buffer.concat([iv, tag, enc]).toString('base64')}`;
}

export function decryptField(value, { db = null, orgId = 'org-ekotech', aad = '' } = {}) {
  const str = String(value ?? '');
  if (!str) return '';
  if (!str.startsWith('ekof1:')) return str;

  const parts = str.split(':');
  if (parts.length < 3) throw new Error('Invalid field ciphertext format');
  const keyVersion = Number(parts[1]) || 0;
  const raw = Buffer.from(parts.slice(2).join(':'), 'base64');
  if (raw.length < 28) throw new Error('Corrupted field ciphertext');

  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);

  let keyBuf;
  if (db && keyVersion > 0) {
    const dek = getOrgDek(db, orgId, keyVersion);
    keyBuf = deriveSubkey(`vault:field:${orgId}`, dek.dekBuffer);
  } else {
    keyBuf = deriveSubkey(`vault:field:${orgId}`);
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function isEncryptedChunkBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= CHUNK_MAGIC.length + 28 && buf.subarray(0, 5).equals(CHUNK_MAGIC);
}

export function encryptChunkBuffer(plainBuf) {
  if (isEncryptedChunkBuffer(plainBuf)) return plainBuf;
  const keyBuf = deriveSubkey('vault:chunks');
  const { iv, tag, enc } = aesGcmEncrypt(plainBuf, keyBuf);
  return Buffer.concat([CHUNK_MAGIC, iv, tag, enc]);
}

export function decryptChunkBuffer(diskBuf) {
  if (!isEncryptedChunkBuffer(diskBuf)) return diskBuf;
  const keyBuf = deriveSubkey('vault:chunks');
  const iv = diskBuf.subarray(5, 17);
  const tag = diskBuf.subarray(17, 33);
  const enc = diskBuf.subarray(33);
  return aesGcmDecrypt(enc, keyBuf, iv, tag);
}

export function isEncryptedBlockFile(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (stat.size < BLOCK_HEADER_SIZE) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.allocUnsafe(BLOCK_MAGIC.length);
    fs.readSync(fd, head, 0, BLOCK_MAGIC.length, 0);
    return head.equals(BLOCK_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

export function getEncryptedFileMeta(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size < BLOCK_HEADER_SIZE) {
    return { isEncrypted: false, formatVersion: 0, origSize: stat.size, blockSize: DEFAULT_BLOCK_SIZE };
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.allocUnsafe(BLOCK_HEADER_SIZE);
    fs.readSync(fd, head, 0, BLOCK_HEADER_SIZE, 0);
    if (!head.subarray(0, 5).equals(BLOCK_MAGIC)) {
      return { isEncrypted: false, formatVersion: 0, origSize: stat.size, blockSize: DEFAULT_BLOCK_SIZE };
    }
    const formatVersion = head.readUInt8(5);
    const blockSize = head.readUInt32BE(6);
    const origSize = Number(head.readBigUInt64BE(10));
    if (formatVersion < 1 || formatVersion > 2 || blockSize === 0) {
      throw new Error(`Unsupported or invalid EKOB1 header (version=${formatVersion}, blockSize=${blockSize})`);
    }
    return { isEncrypted: true, formatVersion, origSize, blockSize };
  } finally {
    fs.closeSync(fd);
  }
}

export function encryptFileInPlace(filePath, context = 'vault:media') {
  if (isEncryptedBlockFile(filePath)) {
    const meta = getEncryptedFileMeta(filePath);
    return { encrypted: false, alreadyEncrypted: true, origSize: meta.origSize, encryptedSize: fs.statSync(filePath).size };
  }
  const plainBuf = fs.readFileSync(filePath);
  const origSize = plainBuf.length;
  const blockSize = DEFAULT_BLOCK_SIZE;
  const keyBuf = deriveSubkey(context);

  const header = Buffer.allocUnsafe(BLOCK_HEADER_SIZE);
  BLOCK_MAGIC.copy(header, 0);
  header.writeUInt8(2, 5);
  header.writeUInt32BE(blockSize, 6);
  header.writeBigUInt64BE(BigInt(origSize), 10);

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, header);
    let blockIndex = 0;
    for (let offset = 0; offset < origSize || (origSize === 0 && offset === 0); offset += blockSize) {
      const slice = plainBuf.subarray(offset, offset + blockSize);
      const aad = buildBlockAad({
        version: 2,
        blockIndex,
        plainBlockLen: slice.length,
        blockSize,
        origSize,
        context,
      });
      const { iv, tag, enc } = aesGcmEncrypt(slice, keyBuf, aad);
      const blockOut = Buffer.concat([iv, tag, enc]);
      fs.writeSync(fd, blockOut);
      blockIndex++;
      if (origSize === 0) break;
    }
  } finally {
    fs.closeSync(fd);
  }

  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
      fs.writeFileSync(filePath, fs.readFileSync(tmpPath));
      try { fs.unlinkSync(tmpPath); } catch {}
    } else {
      try { fs.unlinkSync(tmpPath); } catch {}
      throw err;
    }
  }
  return {
    encrypted: true,
    alreadyEncrypted: false,
    origSize,
    encryptedSize: fs.statSync(filePath).size,
  };
}

export function readEncryptedFileRange(filePath, start, end, context = 'vault:media') {
  const meta = getEncryptedFileMeta(filePath);
  if (!meta.isEncrypted) {
    const len = Math.max(0, end - start + 1);
    const out = Buffer.allocUnsafe(len);
    const fd = fs.openSync(filePath, 'r');
    try {
      const bytesRead = fs.readSync(fd, out, 0, len, start);
      return out.subarray(0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  }

  const { origSize, blockSize, formatVersion } = meta;
  if (origSize === 0 || start >= origSize || start > end) return Buffer.alloc(0);
  const clampedEnd = Math.min(origSize - 1, end);
  const firstBlock = Math.floor(start / blockSize);
  const lastBlock = Math.floor(clampedEnd / blockSize);
  const stride = blockSize + BLOCK_OVERHEAD;
  const keyBuf = deriveSubkey(context);

  const parts = [];
  const fd = fs.openSync(filePath, 'r');
  try {
    for (let b = firstBlock; b <= lastBlock; b++) {
      const plainBlockLen = b * blockSize + blockSize > origSize ? origSize - b * blockSize : blockSize;
      const diskOffset = BLOCK_HEADER_SIZE + b * stride;
      const diskLen = BLOCK_OVERHEAD + plainBlockLen;
      const buf = Buffer.allocUnsafe(diskLen);
      const got = fs.readSync(fd, buf, 0, diskLen, diskOffset);
      if (got !== diskLen) {
        throw new Error('Encrypted block truncated or size mismatch');
      }
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const enc = buf.subarray(28, got);
      const aad =
        formatVersion >= 2
          ? buildBlockAad({
              version: formatVersion,
              blockIndex: b,
              plainBlockLen,
              blockSize,
              origSize,
              context,
            })
          : null;
      const plainBlock = aesGcmDecrypt(enc, keyBuf, iv, tag, aad);

      const blockGlobalStart = b * blockSize;
      const localStart = Math.max(0, start - blockGlobalStart);
      const localEnd = Math.min(plainBlock.length - 1, clampedEnd - blockGlobalStart);
      parts.push(plainBlock.subarray(localStart, localEnd + 1));
    }
  } finally {
    fs.closeSync(fd);
  }
  return Buffer.concat(parts);
}

export function decryptFileToPath(srcPath, destPath, context = 'vault:backup') {
  const meta = getEncryptedFileMeta(srcPath);
  if (!meta.isEncrypted) {
    fs.copyFileSync(srcPath, destPath);
    return;
  }
  if (meta.origSize === 0 && meta.formatVersion >= 2) {
    const stat = fs.statSync(srcPath);
    if (stat.size !== BLOCK_HEADER_SIZE + BLOCK_OVERHEAD) {
      throw new Error('Encrypted empty file size mismatch');
    }
    const keyBuf = deriveSubkey(context);
    const fdRead = fs.openSync(srcPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(BLOCK_OVERHEAD);
      const got = fs.readSync(fdRead, buf, 0, BLOCK_OVERHEAD, BLOCK_HEADER_SIZE);
      if (got !== BLOCK_OVERHEAD) {
        throw new Error('Encrypted block truncated or size mismatch');
      }
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const enc = buf.subarray(28, got);
      const aad = buildBlockAad({
        version: meta.formatVersion,
        blockIndex: 0,
        plainBlockLen: 0,
        blockSize: meta.blockSize,
        origSize: 0,
        context,
      });
      aesGcmDecrypt(enc, keyBuf, iv, tag, aad);
    } finally {
      fs.closeSync(fdRead);
    }
  }
  const fd = fs.openSync(destPath, 'w');
  try {
    if (meta.origSize === 0) return;
    const chunk = 512 * 1024;
    for (let offset = 0; offset < meta.origSize; offset += chunk) {
      const end = Math.min(meta.origSize - 1, offset + chunk - 1);
      const buf = readEncryptedFileRange(srcPath, offset, end, context);
      fs.writeSync(fd, buf);
    }
  } finally {
    fs.closeSync(fd);
  }
}
