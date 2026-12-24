import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { v4 as uuid } from 'uuid';
import { decryptChunkBuffer, encryptChunkBuffer, isEncryptedChunkBuffer } from './cryptoVault.mjs';
import { FREE_STORAGE_QUOTA_BYTES, getPlanStorageQuotaBytes } from './utils/planConfig.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = process.env.EKOFLOW_DATA_ROOT
  ? path.resolve(process.env.EKOFLOW_DATA_ROOT)
  : __dirname;
export const CLOUD_STORE_DIR = path.join(DATA_ROOT, 'cloud-store');
export const CHUNKS_DIR = path.join(CLOUD_STORE_DIR, 'chunks');
export const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024; // 2MB

fs.mkdirSync(CHUNKS_DIR, { recursive: true });

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function getChunkPath(hash) {
  const safe = String(hash).replace(/[^a-f0-9]/gi, '').toLowerCase();
  const prefix = safe.slice(0, 2) || '00';
  return path.join(CHUNKS_DIR, prefix, `${safe}.chunk`);
}

export function chunkExists(hash) {
  return fs.existsSync(getChunkPath(hash));
}

export function storeChunk(db, buffer) {
  const hash = sha256(buffer);
  const target = getChunkPath(hash);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let deduplicated = false;
  if (fs.existsSync(target)) {
    deduplicated = true;
  } else {
    const encryptedBuf = encryptChunkBuffer(buffer);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, encryptedBuf);
    fs.renameSync(tmp, target);
  }

  const existing = db.prepare('SELECT hash, ref_count FROM cloud_chunks WHERE hash = ?').get(hash);
  if (!existing) {
    db.prepare('INSERT INTO cloud_chunks (hash, size_bytes, ref_count, created_at) VALUES (?,?,?,?)').run(
      hash,
      buffer.length,
      0,
      new Date().toISOString(),
    );
  }
  return { hash, size_bytes: buffer.length, deduplicated };
}

export function readChunkPlainBuffer(hash) {
  const raw = fs.readFileSync(getChunkPath(hash));
  const plain = decryptChunkBuffer(raw);
  // Khối CAS được đặt tên theo sha256 của nội dung gốc: kiểm lại để một tệp khối bị tráo
  // (kể cả khối mã hóa hợp lệ của tệp khác) không được trả về dưới tên khối này.
  if (sha256(plain) !== String(hash)) {
    throw new Error(`Cloud chunk ${String(hash).slice(0, 12)} failed integrity check`);
  }
  return plain;
}

export function encryptLegacyChunks(db) {
  const rows = db.prepare('SELECT hash FROM cloud_chunks').all();
  let encryptedNow = 0;
  let alreadyEncrypted = 0;
  let missing = 0;
  for (const r of rows) {
    const p = getChunkPath(r.hash);
    if (!fs.existsSync(p)) {
      missing++;
      continue;
    }
    const diskBuf = fs.readFileSync(p);
    if (isEncryptedChunkBuffer(diskBuf)) {
      alreadyEncrypted++;
      continue;
    }
    const encryptedBuf = encryptChunkBuffer(diskBuf);
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, encryptedBuf);
    fs.renameSync(tmp, p);
    encryptedNow++;
  }
  return { scanned: rows.length, encryptedNow, alreadyEncrypted, missing };
}

export function adjustChunkRefs(db, chunkHashes, delta) {
  const stmt = db.prepare('UPDATE cloud_chunks SET ref_count = MAX(0, ref_count + ?) WHERE hash = ?');
  for (const h of chunkHashes) {
    stmt.run(delta, h);
  }
}

export function ingestBufferAsFile(
  db,
  {
    name,
    folder_id = 'fld-root',
    mime_type = 'application/octet-stream',
    buffer,
    owner_id = 'u-minhanh',
    org_id = 'org-ekotech',
    file_id = null,
    change_note = 'Tạo mới',
    chunk_size = DEFAULT_CHUNK_SIZE,
    visibility = 'team',
  },
) {
  const now = new Date().toISOString();
  const chunkHashes = [];
  for (let offset = 0; offset < buffer.length || (buffer.length === 0 && offset === 0); offset += chunk_size) {
    const slice = buffer.subarray(offset, offset + chunk_size);
    const { hash } = storeChunk(db, slice);
    chunkHashes.push(hash);
    if (buffer.length === 0) break;
  }

  const fullHash = sha256(buffer);
  let targetFileId = file_id;
  let nextVersionNum = 1;

  if (targetFileId) {
    const existing = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(targetFileId);
    if (existing) {
      const maxVer = db.prepare('SELECT MAX(version_num) as mv FROM cloud_file_versions WHERE file_id = ?').get(targetFileId);
      nextVersionNum = (maxVer?.mv || 0) + 1;
    } else {
      targetFileId = null;
    }
  }

  if (!targetFileId) {
    targetFileId = `cf-${uuid().slice(0, 8)}`;
    db.prepare(
      `INSERT INTO cloud_files (id, org_id, folder_id, name, mime_type, size_bytes, current_version_id, current_version_num, full_hash, owner_id, starred, trashed, visibility, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(targetFileId, org_id || 'org-ekotech', folder_id, name, mime_type, buffer.length, '', 1, fullHash, owner_id, 0, 0, visibility, now, now);
  }

  const versionId = `cfv-${uuid().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO cloud_file_versions (id, file_id, version_num, size_bytes, chunk_size, chunk_hashes_json, full_hash, editor_id, change_note, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    versionId,
    targetFileId,
    nextVersionNum,
    buffer.length,
    chunk_size,
    JSON.stringify(chunkHashes),
    fullHash,
    owner_id,
    change_note,
    now,
  );

  adjustChunkRefs(db, chunkHashes, 1);

  db.prepare(
    `UPDATE cloud_files SET size_bytes = ?, current_version_id = ?, current_version_num = ?, full_hash = ?, mime_type = ?, updated_at = ? WHERE id = ?`,
  ).run(buffer.length, versionId, nextVersionNum, fullHash, mime_type, now, targetFileId);

  return {
    file: db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(targetFileId),
    version: db.prepare('SELECT * FROM cloud_file_versions WHERE id = ?').get(versionId),
  };
}

export function readVersionRangeBuffer(version, start, end) {
  const chunkHashes = JSON.parse(version.chunk_hashes_json || '[]');
  const chunkSize = version.chunk_size || DEFAULT_CHUNK_SIZE;
  const totalLen = end - start + 1;
  const out = Buffer.allocUnsafe(totalLen);
  let writePos = 0;

  const firstIdx = Math.floor(start / chunkSize);
  const lastIdx = Math.floor(end / chunkSize);

  for (let i = firstIdx; i <= lastIdx; i++) {
    const hash = chunkHashes[i];
    if (!hash) break;
    const chunkBuf = readChunkPlainBuffer(hash);
    const chunkStartGlobal = i * chunkSize;
    const localStart = Math.max(0, start - chunkStartGlobal);
    const localEnd = Math.min(chunkBuf.length - 1, end - chunkStartGlobal);
    const sliceLen = localEnd - localStart + 1;
    chunkBuf.copy(out, writePos, localStart, localEnd + 1);
    writePos += sliceLen;
  }

  return out.subarray(0, writePos);
}

// Plain bytes of a version as a stream, read one chunk at a time.
export function versionReadable(version) {
  const chunkHashes = JSON.parse(version.chunk_hashes_json || '[]');
  return Readable.from(
    (function* chunks() {
      for (const h of chunkHashes) yield readChunkPlainBuffer(h);
    })(),
    { objectMode: false },
  );
}

export function streamVersionWithRange(version, mimeType, req, res, { downloadName = null } = {}) {
  const totalSize = version.size_bytes;
  const effectiveMime = String(mimeType || 'application/octet-stream').trim();
  const inlineSafe = /^(image\/(png|jpe?g|gif|webp|avif|bmp)|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/pdf|text\/plain)$/i.test(effectiveMime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', effectiveMime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('ETag', `"${version.full_hash}"`);

  if (downloadName || !inlineSafe) {
    const safeDownloadName = downloadName || 'file';
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeDownloadName)}`);
  }
  if (!inlineSafe) {
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  }

  if (totalSize === 0) {
    res.setHeader('Content-Length', '0');
    return res.status(200).end();
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    const parts = rangeHeader.replace('bytes=', '').split('-');
    const start = parts[0] ? Number(parts[0]) : 0;
    const end = parts[1] ? Math.min(totalSize - 1, Number(parts[1])) : totalSize - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      res.setHeader('Content-Range', `bytes */${totalSize}`);
      return res.status(416).end();
    }
    const buf = readVersionRangeBuffer(version, start, end);
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(buf.length));
    return res.end(buf);
  }

  // Full stream chunk by chunk
  res.status(200);
  res.setHeader('Content-Length', String(totalSize));
  const chunkHashes = JSON.parse(version.chunk_hashes_json || '[]');
  for (const h of chunkHashes) {
    const chunkBuf = readChunkPlainBuffer(h);
    res.write(chunkBuf);
  }
  return res.end();
}

export function runGarbageCollect(db) {
  const deadChunks = db.prepare('SELECT hash, size_bytes FROM cloud_chunks WHERE ref_count <= 0').all();
  let freedBytes = 0;
  let removedChunks = 0;
  for (const ch of deadChunks) {
    const p = getChunkPath(ch.hash);
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {}
    }
    db.prepare('DELETE FROM cloud_chunks WHERE hash = ?').run(ch.hash);
    freedBytes += ch.size_bytes || 0;
    removedChunks += 1;
  }
  return { removedChunks, freedBytes };
}

export function getCloudStats(db, orgId = null) {
  if (!orgId) {
    const logical = db.prepare('SELECT COALESCE(SUM(size_bytes), 0) as s, COUNT(*) as c FROM cloud_file_versions').get();
    const physical = db.prepare('SELECT COALESCE(SUM(size_bytes), 0) as s, COUNT(*) as c FROM cloud_chunks WHERE ref_count > 0').get();
    const files = db.prepare('SELECT COUNT(*) as c FROM cloud_files WHERE trashed = 0').get();

    const logicalBytes = logical?.s || 0;
    const physicalBytes = physical?.s || 0;
    const savedBytes = Math.max(0, logicalBytes - physicalBytes);
    const dedupRatioPct = logicalBytes > 0 ? Math.round((savedBytes / logicalBytes) * 100) : 0;

    return {
      logical_bytes: logicalBytes,
      physical_bytes: physicalBytes,
      saved_bytes: savedBytes,
      dedup_ratio_pct: dedupRatioPct,
      chunk_count: physical?.c || 0,
      file_count: files?.c || 0,
      version_count: logical?.c || 0,
    };
  }

  const logical = db
    .prepare(
      `SELECT COALESCE(SUM(v.size_bytes), 0) as s, COUNT(*) as c
       FROM cloud_file_versions v
       JOIN cloud_files f ON f.id = v.file_id
       WHERE COALESCE(f.org_id, 'org-ekotech') = ?`,
    )
    .get(orgId);
  const files = db
    .prepare("SELECT COUNT(*) as c FROM cloud_files WHERE trashed = 0 AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(orgId);
  const vers = db
    .prepare(
      `SELECT v.chunk_hashes_json
       FROM cloud_file_versions v
       JOIN cloud_files f ON f.id = v.file_id
       WHERE COALESCE(f.org_id, 'org-ekotech') = ?`,
    )
    .all(orgId);

  const uniqueHashes = new Set();
  for (const row of vers) {
    try {
      const arr = JSON.parse(row.chunk_hashes_json || '[]');
      if (Array.isArray(arr)) {
        for (const h of arr) uniqueHashes.add(h);
      }
    } catch {}
  }

  let physicalBytes = 0;
  let chunkCount = 0;
  if (uniqueHashes.size > 0) {
    const hashesArr = [...uniqueHashes];
    const BATCH_SIZE = 400;
    for (let i = 0; i < hashesArr.length; i += BATCH_SIZE) {
      const batch = hashesArr.slice(i, i + BATCH_SIZE);
      const placeholders = batch.map(() => '?').join(',');
      const physRow = db
        .prepare(`SELECT COALESCE(SUM(size_bytes), 0) as s, COUNT(*) as c FROM cloud_chunks WHERE hash IN (${placeholders}) AND ref_count > 0`)
        .get(...batch);
      physicalBytes += physRow?.s || 0;
      chunkCount += physRow?.c || 0;
    }
  }

  const recBytes =
    db
      .prepare("SELECT COALESCE(SUM(size_bytes), 0) as s FROM huddle_recordings WHERE COALESCE(org_id, 'org-ekotech') = ?")
      .get(orgId)?.s || 0;
  // Chat files that were not copied into Cloud (private groups, DMs, files sent
  // outside a chat) still take disk space and count against the company quota.
  let chatBytes = 0;
  try {
    chatBytes =
      db.prepare("SELECT COALESCE(SUM(size_bytes), 0) as s FROM files WHERE COALESCE(org_id, 'org-ekotech') = ? AND in_cloud = 0").get(orgId)?.s || 0;
  } catch {}
  const officeBytes = getOrgOfficeBytes(db, orgId);
  const orgRow = db.prepare('SELECT plan, storage_quota_bytes FROM organizations WHERE id = ?').get(orgId);
  const quotaBytes = Number(orgRow?.storage_quota_bytes || getPlanStorageQuotaBytes(orgRow?.plan));
  const logicalBytes = logical?.s || 0;
  const totalUsedBytes = logicalBytes + recBytes + chatBytes + officeBytes;
  const savedBytes = Math.max(0, logicalBytes - physicalBytes);
  const dedupRatioPct = logicalBytes > 0 ? Math.round((savedBytes / logicalBytes) * 100) : 0;

  return {
    logical_bytes: logicalBytes,
    recordings_bytes: recBytes,
    chat_files_bytes: chatBytes,
    office_bytes: officeBytes,
    total_used_bytes: totalUsedBytes,
    quota_bytes: quotaBytes,
    physical_bytes: physicalBytes,
    saved_bytes: savedBytes,
    dedup_ratio_pct: dedupRatioPct,
    chunk_count: chunkCount,
    file_count: files?.c || 0,
    version_count: logical?.c || 0,
  };
}

export const DEFAULT_STARTUP_QUOTA_BYTES = FREE_STORAGE_QUOTA_BYTES;

// Bytes that EkoSheet and EkoDocs content takes in SQLite for one org. It counts
// toward the same storage quota as Cloud files, so a company cannot grow its
// database without limit by pasting huge sheets or docs.
export function getOrgOfficeBytes(db, orgId) {
  if (!db || !orgId) return 0;
  let total = 0;
  try {
    total += Number(
      db
        .prepare("SELECT COALESCE(SUM(length(CAST(tabs_json AS BLOB))), 0) AS s FROM spreadsheets WHERE COALESCE(org_id, 'org-ekotech') = ?")
        .get(orgId)?.s || 0,
    );
  } catch {}
  try {
    total += Number(
      db
        .prepare("SELECT COALESCE(SUM(length(CAST(blocks_json AS BLOB))), 0) AS s FROM docs WHERE COALESCE(org_id, 'org-ekotech') = ?")
        .get(orgId)?.s || 0,
    );
  } catch {}
  return total;
}

export function assertOrgStorageQuota(db, orgId, incomingBytes = 0) {
  if (!orgId) {
    const err = new Error('Bạn chưa tham gia công ty nào để sử dụng dung lượng lưu trữ.');
    err.status = 403;
    err.code = 'ORG_REQUIRED';
    throw err;
  }
  const cleanOrgId = orgId;
  const orgRow = db.prepare('SELECT plan, storage_quota_bytes FROM organizations WHERE id = ?').get(cleanOrgId);
  const quotaBytes = Number(orgRow?.storage_quota_bytes || getPlanStorageQuotaBytes(orgRow?.plan));
  const stats = getCloudStats(db, cleanOrgId);
  const officeBytes = Number(stats?.office_bytes ?? getOrgOfficeBytes(db, cleanOrgId));
  const usedBytes = Number(stats?.total_used_bytes ?? (stats?.logical_bytes || 0) + officeBytes);
  const addBytes = Math.max(0, Number(incomingBytes) || 0);
  const nextBytes = usedBytes + addBytes;
  if (nextBytes > quotaBytes) {
    const usedGb = (usedBytes / (1024 * 1024 * 1024)).toFixed(2);
    const quotaGb = (quotaBytes / (1024 * 1024 * 1024)).toFixed(0);
    const err = new Error(
      `Đã vượt hạn mức lưu trữ (${usedGb} / ${quotaGb} GB) của công ty. Vui lòng dọn bớt tệp cũ hoặc nâng cấp gói.`,
    );
    err.status = 413;
    err.code = 'STORAGE_QUOTA_EXCEEDED';
    err.quota_bytes = quotaBytes;
    err.used_bytes = usedBytes;
    err.incoming_bytes = addBytes;
    throw err;
  }
  return { quota_bytes: quotaBytes, used_bytes: usedBytes, office_bytes: officeBytes };
}

// Programmatic valid PNG generator for seeded raster banner (no external binary deps)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function generateEkoTechBannerPng(width = 640, height = 360) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter none
    const ty = y / height;
    for (let x = 0; x < width; x++) {
      const tx = x / width;
      const idx = rowStart + 1 + x * 4;
      // Clean EkoTech Navy -> Electric Blue gradient with geometric grid lines
      let r = Math.round(11 + (0 - 11) * tx);
      let g = Math.round(31 + (82 - 31) * tx);
      let b = Math.round(92 + (255 - 92) * tx);

      // Subtle diagonal EkoTech accent bar
      if (Math.abs(tx * 1.15 - ty - 0.1) < 0.035) {
        r = 41;
        g = 211;
        b = 183;
      } else if (x % 64 === 0 || y % 64 === 0) {
        r = Math.min(255, r + 18);
        g = Math.min(255, g + 22);
        b = Math.min(255, b + 28);
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
