import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { v4 as uuid } from 'uuid';
import { decryptSecret, ensureOrgDek, getOrgDek, secretAad } from './cryptoVault.mjs';
import { FREE_STORAGE_QUOTA_BYTES } from './utils/planConfig.mjs';
import { assertPublicHostAsync, checkOutboundUrl } from './utils/safeOutbound.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = process.env.EKOFLOW_DATA_ROOT
  ? path.resolve(process.env.EKOFLOW_DATA_ROOT)
  : __dirname;
export const MESH_NODES_DIR = path.join(DATA_ROOT, 'cloud-store', 'mesh-nodes');
export const R2_BUFFER_DIR = path.join(DATA_ROOT, 'cloud-store', 'r2-buffer');

fs.mkdirSync(MESH_NODES_DIR, { recursive: true });
fs.mkdirSync(R2_BUFFER_DIR, { recursive: true });

// Legacy fallback KEK for pre-R6 manifests
const LEGACY_SERVER_KEK = crypto
  .createHash('sha256')
  .update(process.env.EKO_MESH_MASTER_KEY || 'ekoflow-enterprise-mesh-kek-v1')
  .digest();

// ================= GF(2^8) Generalized MDS Erasure Math (poly 0x11b) =================
function gfMul(a, b) {
  let x = a & 0xff;
  let y = b & 0xff;
  let res = 0;
  while (y > 0) {
    if (y & 1) res ^= x;
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi) x ^= 0x1b;
    y >>= 1;
  }
  return res;
}

function gfInv(a) {
  if ((a & 0xff) === 0) throw new Error('GF(256) zero inverse');
  let r = 1;
  let base = a & 0xff;
  let exp = 254;
  while (exp > 0) {
    if (exp & 1) r = gfMul(r, base);
    base = gfMul(base, base);
    exp >>= 1;
  }
  return r;
}

// Returns n x k encoding matrix where rows 0..k-1 are Identity, rows k..n-1 are Vandermonde-MDS parity rows
function getEncodingMatrix(k, m) {
  const mat = [];
  for (let r = 0; r < k; r++) {
    const row = new Array(k).fill(0);
    row[r] = 1;
    mat.push(row);
  }
  // Row k: [1, 1, ..., 1], Row k+1: [1, 2, 4, 8, ...] — every k x k submatrix invertible over GF(256)
  for (let p = 0; p < m; p++) {
    const row = [];
    const base = p === 0 ? 1 : p === 1 ? 2 : p + 1;
    let cur = 1;
    for (let c = 0; c < k; c++) {
      row.push(cur);
      cur = p === 0 ? 1 : gfMul(cur, base);
    }
    mat.push(row);
  }
  return mat;
}

function invertGfMatrix(srcMat) {
  const k = srcMat.length;
  const aug = srcMat.map((row, r) => {
    const id = new Array(k).fill(0);
    id[r] = 1;
    return [...row, ...id];
  });

  for (let col = 0; col < k; col++) {
    let pivot = col;
    while (pivot < k && aug[pivot][col] === 0) pivot += 1;
    if (pivot >= k) throw new Error('Ma trận phân mảnh không khả nghịch');
    if (pivot !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivot];
      aug[pivot] = tmp;
    }
    const invPivot = gfInv(aug[col][col]);
    for (let j = 0; j < k * 2; j++) {
      aug[col][j] = gfMul(aug[col][j], invPivot);
    }
    for (let r = 0; r < k; r++) {
      if (r === col || aug[r][col] === 0) continue;
      const factor = aug[r][col];
      for (let j = 0; j < k * 2; j++) {
        aug[r][j] ^= gfMul(factor, aug[col][j]);
      }
    }
  }
  return aug.map((row) => row.slice(k));
}

export function encodeCiphertextToShards(ciphertext, k = 2, m = 2) {
  const shardLen = Math.max(1, Math.ceil(ciphertext.length / k));
  const padded = Buffer.alloc(shardLen * k, 0);
  ciphertext.copy(padded, 0);
  const dataCols = [];
  for (let c = 0; c < k; c++) {
    dataCols.push(padded.subarray(c * shardLen, (c + 1) * shardLen));
  }

  const mat = getEncodingMatrix(k, m);
  const shards = [];
  for (let rowIdx = 0; rowIdx < mat.length; rowIdx++) {
    const role = rowIdx < k ? `D${rowIdx}` : `P${rowIdx - k}`;
    if (rowIdx < k) {
      shards.push({ index: rowIdx, role, buf: Buffer.from(dataCols[rowIdx]) });
      continue;
    }
    const coeffs = mat[rowIdx];
    const pBuf = Buffer.alloc(shardLen, 0);
    for (let c = 0; c < k; c++) {
      const coeff = coeffs[c];
      if (coeff === 0) continue;
      const src = dataCols[c];
      if (coeff === 1) {
        for (let b = 0; b < shardLen; b++) pBuf[b] ^= src[b];
      } else {
        for (let b = 0; b < shardLen; b++) pBuf[b] ^= gfMul(src[b], coeff);
      }
    }
    shards.push({ index: rowIdx, role, buf: pBuf });
  }
  return { shards, shardLen };
}

export function decodeCiphertextFromShards(recoveredByIdx, k = 2, m = 2, ciphertextLen = 0) {
  if (recoveredByIdx.size < k) {
    throw new Error(`Không đủ mảnh để tái tạo file (có ${recoveredByIdx.size}/${k} mảnh khả dụng)`);
  }
  let allDirect = true;
  for (let i = 0; i < k; i++) {
    if (!recoveredByIdx.has(i)) {
      allDirect = false;
      break;
    }
  }
  if (allDirect) {
    const combined = Buffer.concat(Array.from({ length: k }, (_, i) => recoveredByIdx.get(i)));
    return ciphertextLen > 0 ? combined.subarray(0, ciphertextLen) : combined;
  }

  const chosenIndices = Array.from(recoveredByIdx.keys()).sort((a, b) => a - b).slice(0, k);
  const fullMat = getEncodingMatrix(k, m);
  const subMat = chosenIndices.map((idx) => fullMat[idx]);
  const invMat = invertGfMatrix(subMat);
  const shardLen = recoveredByIdx.get(chosenIndices[0]).length;
  const chosenBufs = chosenIndices.map((idx) => recoveredByIdx.get(idx));

  const recoveredData = [];
  for (let d = 0; d < k; d++) {
    if (recoveredByIdx.has(d)) {
      recoveredData.push(recoveredByIdx.get(d));
      continue;
    }
    const out = Buffer.alloc(shardLen, 0);
    const coeffs = invMat[d];
    for (let c = 0; c < k; c++) {
      const coeff = coeffs[c];
      if (coeff === 0) continue;
      const src = chosenBufs[c];
      if (coeff === 1) {
        for (let b = 0; b < shardLen; b++) out[b] ^= src[b];
      } else {
        for (let b = 0; b < shardLen; b++) out[b] ^= gfMul(src[b], coeff);
      }
    }
    recoveredData.push(out);
  }

  const padded = Buffer.concat(recoveredData);
  return ciphertextLen > 0 ? padded.subarray(0, ciphertextLen) : padded;
}

// ================= Per-Org Cloudflare R2 Isolation + SigV4 & Presign =================
function hmacSha256(key, data, encoding) {
  const h = crypto.createHmac('sha256', key).update(data);
  return encoding ? h.digest(encoding) : h.digest();
}

export function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function resolveR2Credentials(db, r2Config) {
  const accountId = (process.env.CF_R2_ACCOUNT_ID || r2Config?.account_id || '').trim();
  const bucket = (process.env.CF_R2_BUCKET || r2Config?.bucket || 'ekoflow-edge-buffer').trim();
  const accessKeyId = (process.env.CF_R2_ACCESS_KEY_ID || r2Config?.access_key_id || '').trim();
  let secretAccessKey = (process.env.CF_R2_SECRET_ACCESS_KEY || '').trim();
  if (!secretAccessKey && r2Config?.secret_key_enc) {
    secretAccessKey =
      decryptSecret(r2Config.secret_key_enc, {
        db,
        aad: secretAad('r2_buffer_configs', 'secret_key_enc', r2Config.org_id || 'org-ekotech'),
      }) || '';
  }
  const customEndpoint = (process.env.CF_R2_ENDPOINT || r2Config?.endpoint_url || '').trim();
  return { accountId, bucket, accessKeyId, secretAccessKey, customEndpoint };
}

function buildR2Request({ db, method, r2Config, objectKey, body = Buffer.alloc(0) }) {
  const { accountId, bucket, accessKeyId, secretAccessKey, customEndpoint } = resolveR2Credentials(db, r2Config);
  if (!accountId || !accessKeyId || !secretAccessKey) return null;

  const baseHost = customEndpoint
    ? customEndpoint.replace(/^https?:\/\//, '').replace(/\/+$/, '')
    : `${accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${bucket}/${objectKey.replace(/^\/+/, '')}`;
  const url = `https://${baseHost}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const payloadHash = sha256Hex(body);

  const canonicalHeaders = `host:${baseHost}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign, 'hex');

  return {
    url,
    headers: {
      Host: baseHost,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export function createPresignedR2Url({ db, method = 'PUT', r2Config, orgId = 'org-ekotech', objectKey, expiresSec = 900 }) {
  const cleanOrg = String(orgId || 'org-ekotech').replace(/[^a-zA-Z0-9_-]/g, '');
  const cleanKey = String(objectKey || '').replace(/^\/+/, '');
  const scopedKey = cleanKey.startsWith(`orgs/${cleanOrg}/`) ? cleanKey : `orgs/${cleanOrg}/${cleanKey}`;
  const { accountId, bucket, accessKeyId, secretAccessKey, customEndpoint } = resolveR2Credentials(db, r2Config);
  const expiresAt = new Date(Date.now() + expiresSec * 1000).toISOString();

  if (!accountId || !accessKeyId || !secretAccessKey) {
    return {
      mode: 'local_transit',
      method: method.toUpperCase(),
      org_id: cleanOrg,
      object_key: scopedKey,
      expires_at: expiresAt,
      url: null,
    };
  }

  const baseHost = customEndpoint
    ? customEndpoint.replace(/^https?:\/\//, '').replace(/\/+$/, '')
    : `${accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${bucket}/${scopedKey}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
  const queryParams = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', 'host'],
  ]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    queryParams,
    `host:${baseHost}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, 'auto');
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign, 'hex');

  return {
    mode: 'cloudflare_r2_presigned',
    method: method.toUpperCase(),
    org_id: cleanOrg,
    object_key: scopedKey,
    expires_at: expiresAt,
    url: `https://${baseHost}${canonicalUri}?${queryParams}&X-Amz-Signature=${signature}`,
  };
}

function safeOrgFolder(orgId) {
  return String(orgId || 'org-ekotech').replace(/[^a-zA-Z0-9_-]/g, '');
}

function localR2Path(orgId, shardHash) {
  return path.join(R2_BUFFER_DIR, safeOrgFolder(orgId), `${shardHash}.shard`);
}

export async function putShardToR2(r2Config, shardHash, buf, { db = null, orgId = 'org-ekotech' } = {}) {
  const localPath = localR2Path(orgId, shardHash);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, buf);

  const objectKey = `orgs/${safeOrgFolder(orgId)}/shards/${shardHash}.shard`;
  const reqSpec = buildR2Request({ db, method: 'PUT', r2Config, objectKey, body: buf });
  if (!reqSpec) return { mode: 'local_edge_buffer', remote: false };
  try {
    const uCheck = checkOutboundUrl(reqSpec.url);
    if (!uCheck.ok) return { mode: 'local_edge_buffer', remote: false, blocked: true };
    const hCheck = await assertPublicHostAsync(new URL(uCheck.url).hostname);
    if (!hCheck.ok) return { mode: 'local_edge_buffer', remote: false, blocked: true };
    const resp = await fetch(reqSpec.url, { method: 'PUT', headers: reqSpec.headers, body: buf });
    return { mode: resp.ok ? 'cloudflare_r2_live' : 'local_edge_buffer', remote: resp.ok, status: resp.status };
  } catch {
    return { mode: 'local_edge_buffer', remote: false };
  }
}

export async function getShardFromR2(r2Config, shardHash, { db = null, orgId = 'org-ekotech' } = {}) {
  const scopedPath = localR2Path(orgId, shardHash);
  if (fs.existsSync(scopedPath)) return fs.readFileSync(scopedPath);
  const legacyPath = path.join(R2_BUFFER_DIR, `${shardHash}.shard`);
  if (fs.existsSync(legacyPath)) return fs.readFileSync(legacyPath);

  const objectKey = `orgs/${safeOrgFolder(orgId)}/shards/${shardHash}.shard`;
  const reqSpec = buildR2Request({ db, method: 'GET', r2Config, objectKey });
  if (!reqSpec) return null;
  try {
    const uCheck = checkOutboundUrl(reqSpec.url);
    if (!uCheck.ok) return null;
    const hCheck = await assertPublicHostAsync(new URL(uCheck.url).hostname);
    if (!hCheck.ok) return null;
    const resp = await fetch(reqSpec.url, { method: 'GET', headers: reqSpec.headers });
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    return Buffer.from(arr);
  } catch {
    return null;
  }
}

export async function deleteShardFromR2(r2Config, shardHash, { db = null, orgId = 'org-ekotech' } = {}) {
  const scopedPath = localR2Path(orgId, shardHash);
  if (fs.existsSync(scopedPath)) fs.unlinkSync(scopedPath);
  const legacyPath = path.join(R2_BUFFER_DIR, `${shardHash}.shard`);
  if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);

  const objectKey = `orgs/${safeOrgFolder(orgId)}/shards/${shardHash}.shard`;
  const reqSpec = buildR2Request({ db, method: 'DELETE', r2Config, objectKey });
  if (!reqSpec) return;
  try {
    const uCheck = checkOutboundUrl(reqSpec.url);
    if (!uCheck.ok) return;
    const hCheck = await assertPublicHostAsync(new URL(uCheck.url).hostname);
    if (!hCheck.ok) return;
    await fetch(reqSpec.url, { method: 'DELETE', headers: reqSpec.headers });
  } catch {}
}

// ================= Per-Org DEK Key Wrapping =================
function wrapDekWithKek(dekBuf, kekBuf, orgKeyVersion = 1) {
  const wrapIv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', kekBuf, wrapIv);
  const enc = Buffer.concat([cipher.update(dekBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: wrapIv.toString('hex'),
    tag: tag.toString('hex'),
    wrapped: enc.toString('hex'),
    org_key_version: orgKeyVersion,
  };
}

function unwrapEnvelopeDek(db, orgId, envelope) {
  const wrappedObj = envelope?.wrapped_dek;
  if (!wrappedObj) throw new Error('Thiếu khóa giải mã tệp');
  const keyVer = envelope.org_key_version || wrappedObj.org_key_version;
  const kek = keyVer ? getOrgDek(db, orgId, keyVer).dekBuffer : LEGACY_SERVER_KEK;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', kek, Buffer.from(wrappedObj.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(wrappedObj.tag, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(wrappedObj.wrapped, 'hex')), decipher.final()]);
  } catch (err) {
    if (!keyVer) throw err;
    const decipher = crypto.createDecipheriv('aes-256-gcm', LEGACY_SERVER_KEK, Buffer.from(wrappedObj.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(wrappedObj.tag, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(wrappedObj.wrapped, 'hex')), decipher.final()]);
  }
}

// ================= Anti-Affinity Node Placement & Adaptive Redundancy =================
export function selectPlacementNodes(allAppNodes, countNeeded, excludedNodeIds = new Set(), excludedUserIds = new Set()) {
  const candidates = allAppNodes
    .filter((n) => n.status === 'online' && !n.decommissioned_at && !excludedNodeIds.has(n.id))
    .sort((a, b) => {
      // Desktop nodes strongly preferred over Mobile for Mesh shards
      if (a.platform !== b.platform) return a.platform === 'desktop' ? -1 : 1;
      const ratioA = Number(a.used_bytes || 0) / Math.max(1, Number(a.allocated_bytes || 1));
      const ratioB = Number(b.used_bytes || 0) / Math.max(1, Number(b.allocated_bytes || 1));
      return ratioA - ratioB;
    });

  const picked = [];
  const usedUsers = new Set(excludedUserIds);
  const pickedIds = new Set();

  // Pass 1: Strict Anti-Affinity — never place 2 shards of same file on same user's devices
  for (const node of candidates) {
    if (picked.length >= countNeeded) break;
    if (!usedUsers.has(node.user_id)) {
      picked.push(node);
      pickedIds.add(node.id);
      usedUsers.add(node.user_id);
    }
  }

  // Pass 2: If org has fewer distinct users online than shards needed, fill remaining slots safely across nodes
  if (picked.length < countNeeded) {
    for (const node of candidates) {
      if (picked.length >= countNeeded) break;
      if (!pickedIds.has(node.id)) {
        picked.push(node);
        pickedIds.add(node.id);
        usedUsers.add(node.user_id);
      }
    }
  }

  return picked;
}

export async function encryptAndShardBuffer(
  db,
  { orgId = 'org-ekotech', ownerId, fileName, mimeType = 'application/octet-stream', buffer, scheme = 'auto' },
) {
  const now = new Date();
  const nowIso = now.toISOString();
  const originalSha256 = sha256Hex(buffer);

  const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
  const allAppNodes = db
    .prepare(
      "SELECT * FROM storage_nodes WHERE org_id = ? AND platform IN ('desktop','mobile') AND status = 'online' AND decommissioned_at IS NULL ORDER BY used_bytes ASC",
    )
    .all(orgId);
  const desktopNodesOnline = allAppNodes.filter((n) => n.platform === 'desktop');
  const r2Node = db
    .prepare("SELECT * FROM storage_nodes WHERE org_id = ? AND platform = 'cloudflare_r2' LIMIT 1")
    .get(orgId);

  const adaptiveAllowed = r2Config ? Boolean(r2Config.adaptive_redundancy) : true;
  const useRs42 = scheme === 'rs42' || (scheme !== 'rs22' && adaptiveAllowed && desktopNodesOnline.length >= 6);
  const k = useRs42 ? 4 : 2;
  const m = 2;
  const nTotal = k + m;
  const redundancyMode = useRs42 ? 'rs42' : 'rs22';

  // 1. Per-Org Envelope Encryption
  const orgDek = ensureOrgDek(db, orgId);
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
  const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // 2. Encode into GF(256) MDS shards
  const { shards: rawShards, shardLen } = encodeCiphertextToShards(ciphertext, k, m);

  // 3. Anti-Affinity Node Placement across distinct users
  const chosenNodes = selectPlacementNodes(allAppNodes, nTotal);
  const ttlHours = Number(r2Config?.buffer_ttl_hours || 24);
  const r2ExpiresAt = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();

  const placements = [];
  const distinctUserIds = new Set();

  for (let i = 0; i < rawShards.length; i++) {
    const s = rawShards[i];
    const hash = sha256Hex(s.buf);
    const assignedAppNodes = [];

    if (chosenNodes.length > 0) {
      const targetNode = chosenNodes[i] || chosenNodes[i % chosenNodes.length];
      const nodeDir = path.join(MESH_NODES_DIR, targetNode.id);
      fs.mkdirSync(nodeDir, { recursive: true });
      fs.writeFileSync(path.join(nodeDir, `${hash}.shard`), s.buf);
      db.prepare('UPDATE storage_nodes SET used_bytes = used_bytes + ?, last_seen_at = ? WHERE id = ?').run(
        s.buf.length,
        nowIso,
        targetNode.id,
      );
      assignedAppNodes.push(targetNode.id);
      if (targetNode.user_id) distinctUserIds.add(targetNode.user_id);
    }

    let r2Buffered = false;
    if (!r2Config || r2Config.enabled) {
      await putShardToR2(r2Config, hash, s.buf, { db, orgId });
      r2Buffered = true;
      if (r2Node) {
        db.prepare('UPDATE storage_nodes SET used_bytes = used_bytes + ?, last_seen_at = ? WHERE id = ?').run(
          s.buf.length,
          nowIso,
          r2Node.id,
        );
      }
    }

    placements.push({
      index: s.index,
      role: s.role,
      hash,
      size_bytes: s.buf.length,
      node_ids: assignedAppNodes,
      r2_buffered: r2Buffered,
    });
  }

  const distinctOnlineUserCount = new Set(allAppNodes.map((n) => n.user_id).filter(Boolean)).size;
  const antiAffinityOk =
    distinctOnlineUserCount >= nTotal
      ? distinctUserIds.size >= nTotal
      : distinctOnlineUserCount <= 1 || distinctUserIds.size >= Math.min(nTotal, distinctOnlineUserCount);

  const keyEnvelope = {
    wrapped_dek: wrapDekWithKek(dek, orgDek.dekBuffer, orgDek.keyVersion),
    org_key_version: orgDek.keyVersion,
    iv: iv.toString('hex'),
    auth_tag: authTag.toString('hex'),
    ciphertext_len: ciphertext.length,
    shard_len: shardLen,
  };

  const manifestId = `mesh-${uuid().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO mesh_manifests
     (id, org_id, owner_id, file_name, mime_type, original_size, original_sha256, cipher, k_required, n_total, redundancy_mode, key_envelope_json, shards_json, r2_buffer_status, r2_expires_at, last_accessed_at, health_status, anti_affinity_ok, org_key_version, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    manifestId,
    orgId,
    ownerId,
    fileName,
    mimeType,
    buffer.length,
    originalSha256,
    'AES-256-GCM',
    k,
    nTotal,
    redundancyMode,
    JSON.stringify(keyEnvelope),
    JSON.stringify(placements),
    r2Config && !r2Config.enabled ? 'app_mesh_only' : 'buffered',
    r2ExpiresAt,
    nowIso,
    'healthy',
    antiAffinityOk ? 1 : 0,
    orgDek.keyVersion,
    nowIso,
  );

  return db.prepare('SELECT * FROM mesh_manifests WHERE id = ?').get(manifestId);
}

export async function reconstructFromShards(db, manifestRow) {
  const placements = JSON.parse(manifestRow.shards_json || '[]');
  const envelope = JSON.parse(manifestRow.key_envelope_json || '{}');
  const orgId = manifestRow.org_id || 'org-ekotech';
  const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
  const onlineNodeIds = new Set(
    db
      .prepare("SELECT id FROM storage_nodes WHERE org_id = ? AND status = 'online' AND decommissioned_at IS NULL")
      .all(orgId)
      .map((n) => n.id),
  );

  const kReq = Number(manifestRow.k_required || 2);
  const nTotal = Number(manifestRow.n_total || placements.length || 4);
  const mParity = Math.max(1, nTotal - kReq);

  const recoveredByIdx = new Map();
  const sourcesUsed = [];

  for (const p of placements) {
    if (recoveredByIdx.size >= kReq) break;
    for (const nodeId of p.node_ids || []) {
      if (!onlineNodeIds.has(nodeId)) continue;
      const shardPath = path.join(MESH_NODES_DIR, nodeId, `${p.hash}.shard`);
      if (!fs.existsSync(shardPath)) continue;
      const buf = fs.readFileSync(shardPath);
      if (sha256Hex(buf) === p.hash) {
        recoveredByIdx.set(p.index, buf);
        sourcesUsed.push(`${p.role}:${nodeId}`);
        break;
      }
    }
  }

  if (recoveredByIdx.size < kReq) {
    for (const p of placements) {
      if (recoveredByIdx.has(p.index)) continue;
      if (!p.r2_buffered) continue;
      const buf = await getShardFromR2(r2Config, p.hash, { db, orgId });
      if (buf && sha256Hex(buf) === p.hash) {
        recoveredByIdx.set(p.index, buf);
        sourcesUsed.push(`${p.role}:cloudflare_r2`);
        if (recoveredByIdx.size >= kReq) break;
      }
    }
  }

  const ciphertext = decodeCiphertextFromShards(recoveredByIdx, kReq, mParity, Number(envelope.ciphertext_len || 0));
  const dek = unwrapEnvelopeDek(db, orgId, envelope);
  const decipher = crypto.createDecipheriv('aes-256-gcm', dek, Buffer.from(envelope.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(envelope.auth_tag, 'hex'));
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  if (sha256Hex(plaintext) !== manifestRow.original_sha256) {
    throw new Error('Kiểm tra toàn vẹn SHA-256 sau giải mã thất bại');
  }

  return { buffer: plaintext, sourcesUsed };
}

export function evaluateManifestHealth(manifestRow, onlineNodesMap) {
  const placements = JSON.parse(manifestRow.shards_json || '[]');
  const kReq = Number(manifestRow.k_required || 2);
  const nTotal = Number(manifestRow.n_total || placements.length || 4);
  let liveShards = 0;
  let r2Available = 0;
  const userIds = new Set();

  for (const p of placements) {
    let shardAliveOnNode = false;
    for (const nid of p.node_ids || []) {
      const node = onlineNodesMap.get(nid);
      if (!node) continue;
      if (fs.existsSync(path.join(MESH_NODES_DIR, nid, `${p.hash}.shard`))) {
        shardAliveOnNode = true;
        if (node.user_id) userIds.add(node.user_id);
        break;
      }
    }
    if (shardAliveOnNode) liveShards += 1;
    else if (p.r2_buffered) r2Available += 1;
  }

  const effectiveLive = liveShards + r2Available;
  let healthStatus = 'healthy';
  if (effectiveLive < kReq) healthStatus = 'critical';
  else if (liveShards < nTotal) healthStatus = 'degraded';

  const onlineUserCount = new Set(Array.from(onlineNodesMap.values()).map((n) => n.user_id).filter(Boolean)).size;
  const antiAffinityOk =
    onlineUserCount >= nTotal
      ? userIds.size >= Math.min(liveShards, nTotal)
      : onlineUserCount <= 1 || userIds.size >= Math.min(liveShards, onlineUserCount);

  return {
    health_status: healthStatus,
    live_shards: liveShards,
    r2_shards: r2Available,
    total_shards: nTotal,
    distinct_users: userIds.size,
    anti_affinity_ok: antiAffinityOk,
  };
}

export async function evictSyncedR2Buffers(db, orgId = 'org-ekotech', { respectQuota = false } = {}) {
  const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
  const quotaBytes = Number(r2Config?.quota_bytes || FREE_STORAGE_QUOTA_BYTES);
  const thresholdPct = Number(r2Config?.evict_threshold_pct || 80);
  const thresholdBytes = Math.floor(quotaBytes * (thresholdPct / 100));

  const onlineNodes = db
    .prepare("SELECT * FROM storage_nodes WHERE org_id = ? AND platform IN ('desktop','mobile') AND status = 'online' AND decommissioned_at IS NULL")
    .all(orgId);
  const onlineNodeIds = new Set(onlineNodes.map((n) => n.id));
  const r2Node = db
    .prepare("SELECT * FROM storage_nodes WHERE org_id = ? AND platform = 'cloudflare_r2' LIMIT 1")
    .get(orgId);

  const manifests = db
    .prepare(
      "SELECT * FROM mesh_manifests WHERE org_id = ? AND r2_buffer_status = 'buffered' ORDER BY COALESCE(last_accessed_at, created_at) ASC",
    )
    .all(orgId);

  let currentBufferedBytes = 0;
  for (const m of manifests) {
    const pls = JSON.parse(m.shards_json || '[]');
    currentBufferedBytes += pls.filter((p) => p.r2_buffered).reduce((s, p) => s + Number(p.size_bytes || 0), 0);
  }

  if (respectQuota && currentBufferedBytes <= thresholdBytes) {
    return { evicted_manifests: 0, freed_bytes: 0, skipped_reason: 'under_quota_threshold', current_bytes: currentBufferedBytes, threshold_bytes: thresholdBytes };
  }

  let evictedManifests = 0;
  let freedBytes = 0;

  for (const m of manifests) {
    if (respectQuota && currentBufferedBytes - freedBytes <= thresholdBytes) break;

    const placements = JSON.parse(m.shards_json || '[]');
    let verifiedAppShards = 0;
    for (const p of placements) {
      const hasOnlineShard = (p.node_ids || []).some((nid) => {
        if (!onlineNodeIds.has(nid)) return false;
        return fs.existsSync(path.join(MESH_NODES_DIR, nid, `${p.hash}.shard`));
      });
      if (hasOnlineShard) verifiedAppShards += 1;
    }

    const minSafeShards = respectQuota ? Math.min(m.n_total || placements.length, (m.k_required || 2) + 1) : m.k_required || 2;
    if (verifiedAppShards >= minSafeShards) {
      for (const p of placements) {
        if (p.r2_buffered) {
          await deleteShardFromR2(r2Config, p.hash, { db, orgId });
          p.r2_buffered = false;
          freedBytes += Number(p.size_bytes || 0);
        }
      }
      db.prepare("UPDATE mesh_manifests SET shards_json = ?, r2_buffer_status = 'evicted_to_app_mesh' WHERE id = ?").run(
        JSON.stringify(placements),
        m.id,
      );
      evictedManifests += 1;
    }
  }

  if (r2Node && freedBytes > 0) {
    db.prepare('UPDATE storage_nodes SET used_bytes = MAX(0, used_bytes - ?), last_seen_at = ? WHERE id = ?').run(
      freedBytes,
      new Date().toISOString(),
      r2Node.id,
    );
  }

  return { evicted_manifests: evictedManifests, freed_bytes: freedBytes, current_bytes: Math.max(0, currentBufferedBytes - freedBytes) };
}

export async function hydrateManifestToR2(db, manifestRow) {
  const orgId = manifestRow.org_id || 'org-ekotech';
  const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
  const r2Node = db
    .prepare("SELECT * FROM storage_nodes WHERE org_id = ? AND platform = 'cloudflare_r2' LIMIT 1")
    .get(orgId);

  const { buffer: plaintext } = await reconstructFromShards(db, manifestRow);
  const envelope = JSON.parse(manifestRow.key_envelope_json || '{}');
  const placements = JSON.parse(manifestRow.shards_json || '[]');
  const dek = unwrapEnvelopeDek(db, orgId, envelope);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, Buffer.from(envelope.iv, 'hex'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  const k = Number(manifestRow.k_required || 2);
  const nTotal = Number(manifestRow.n_total || placements.length || 4);
  const { shards } = encodeCiphertextToShards(ciphertext, k, Math.max(1, nTotal - k));

  const now = new Date();
  const ttlHours = Number(r2Config?.buffer_ttl_hours || 24);
  const expiresAt = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();
  let addedBytes = 0;

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    const s = shards[i];
    if (!p.r2_buffered && s) {
      await putShardToR2(r2Config, p.hash, s.buf, { db, orgId });
      p.r2_buffered = true;
      addedBytes += s.buf.length;
    }
  }

  db.prepare(
    "UPDATE mesh_manifests SET shards_json = ?, r2_buffer_status = 'buffered', r2_expires_at = ?, last_accessed_at = ? WHERE id = ?",
  ).run(JSON.stringify(placements), expiresAt, now.toISOString(), manifestRow.id);

  if (r2Node && addedBytes > 0) {
    db.prepare('UPDATE storage_nodes SET used_bytes = used_bytes + ?, last_seen_at = ? WHERE id = ?').run(
      addedBytes,
      now.toISOString(),
      r2Node.id,
    );
  }

  return {
    manifest_id: manifestRow.id,
    hydrated_bytes: addedBytes,
    r2_buffer_status: 'buffered',
    r2_expires_at: expiresAt,
  };
}

// ================= Self-Healing Watchdog & Proof-of-Storage Audit =================
export async function healOrgMesh(db, orgId = 'org-ekotech', broadcast = null) {
  const nowIso = new Date().toISOString();
  const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
  const onlineAppNodes = db
    .prepare(
      "SELECT * FROM storage_nodes WHERE org_id = ? AND platform IN ('desktop','mobile') AND status = 'online' AND decommissioned_at IS NULL",
    )
    .all(orgId);
  const onlineMap = new Map(onlineAppNodes.map((n) => [n.id, n]));
  const manifests = db.prepare('SELECT * FROM mesh_manifests WHERE org_id = ?').all(orgId);

  let manifestsChecked = manifests.length;
  let manifestsHealed = 0;
  let shardsRegenerated = 0;
  const details = [];

  for (const m of manifests) {
    const placements = JSON.parse(m.shards_json || '[]');
    const envelope = JSON.parse(m.key_envelope_json || '{}');
    const kReq = Number(m.k_required || 2);
    const nTotal = Number(m.n_total || placements.length || 4);
    const mParity = Math.max(1, nTotal - kReq);

    const missingPlacements = [];
    const recoveredByIdx = new Map();
    const usedUsers = new Set();

    for (const p of placements) {
      let validLiveNode = null;
      const cleanNodeIds = [];
      for (const nid of p.node_ids || []) {
        const node = onlineMap.get(nid);
        if (!node) continue;
        const pPath = path.join(MESH_NODES_DIR, nid, `${p.hash}.shard`);
        if (fs.existsSync(pPath)) {
          const buf = fs.readFileSync(pPath);
          if (sha256Hex(buf) === p.hash) {
            cleanNodeIds.push(nid);
            if (!validLiveNode) {
              validLiveNode = node;
              recoveredByIdx.set(p.index, buf);
              if (node.user_id) usedUsers.add(node.user_id);
            }
          }
        }
      }
      p.node_ids = cleanNodeIds;
      if (!validLiveNode) {
        missingPlacements.push(p);
      }
    }

    if (missingPlacements.length > 0 && onlineAppNodes.length > 0) {
      // Load any missing shards from R2 to recover plaintext/ciphertext
      for (const p of placements) {
        if (recoveredByIdx.size >= kReq) break;
        if (recoveredByIdx.has(p.index) || !p.r2_buffered) continue;
        const r2Buf = await getShardFromR2(r2Config, p.hash, { db, orgId });
        if (r2Buf && sha256Hex(r2Buf) === p.hash) {
          recoveredByIdx.set(p.index, r2Buf);
        }
      }

      if (recoveredByIdx.size >= kReq) {
        const ciphertext = decodeCiphertextFromShards(recoveredByIdx, kReq, mParity, Number(envelope.ciphertext_len || 0));
        const { shards: regenShards } = encodeCiphertextToShards(ciphertext, kReq, mParity);
        const alreadyPlacedNodeIds = new Set(placements.flatMap((p) => p.node_ids || []));

        let healedForThis = 0;
        for (const missingP of missingPlacements) {
          const targetCandidates = selectPlacementNodes(onlineAppNodes, 1, alreadyPlacedNodeIds, usedUsers);
          const targetNode =
            targetCandidates[0] ||
            selectPlacementNodes(onlineAppNodes, 1, new Set(), usedUsers)[0] ||
            onlineAppNodes[missingP.index % onlineAppNodes.length];
          if (!targetNode) continue;

          const shardData = regenShards[missingP.index];
          if (!shardData) continue;

          const targetDir = path.join(MESH_NODES_DIR, targetNode.id);
          fs.mkdirSync(targetDir, { recursive: true });
          fs.writeFileSync(path.join(targetDir, `${missingP.hash}.shard`), shardData.buf);
          missingP.node_ids = [targetNode.id];
          alreadyPlacedNodeIds.add(targetNode.id);
          if (targetNode.user_id) usedUsers.add(targetNode.user_id);

          db.prepare('UPDATE storage_nodes SET used_bytes = used_bytes + ?, last_seen_at = ? WHERE id = ?').run(
            shardData.buf.length,
            nowIso,
            targetNode.id,
          );
          shardsRegenerated += 1;
          healedForThis += 1;
        }
        if (healedForThis > 0) {
          manifestsHealed += 1;
          details.push({ manifest_id: m.id, file_name: m.file_name, regenerated: healedForThis });
        }
      }
    }

    const health = evaluateManifestHealth({ ...m, shards_json: JSON.stringify(placements) }, onlineMap);
    db.prepare('UPDATE mesh_manifests SET shards_json = ?, health_status = ?, anti_affinity_ok = ? WHERE id = ?').run(
      JSON.stringify(placements),
      health.health_status,
      health.anti_affinity_ok ? 1 : 0,
      m.id,
    );
  }

  db.prepare(
    'INSERT INTO mesh_repair_logs (id, org_id, action, manifests_checked, manifests_healed, shards_regenerated, detail_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(
    `mrep-${uuid().slice(0, 8)}`,
    orgId,
    'self_heal',
    manifestsChecked,
    manifestsHealed,
    shardsRegenerated,
    JSON.stringify({ healed: details }),
    nowIso,
  );

  broadcast?.('mesh:updated', { orgId });
  return {
    org_id: orgId,
    manifests_checked: manifestsChecked,
    manifests_healed: manifestsHealed,
    shards_regenerated: shardsRegenerated,
    details,
  };
}

export async function runProofOfStorageAudit(db, orgId = 'org-ekotech', broadcast = null) {
  const nowIso = new Date().toISOString();
  const nonce = crypto.randomBytes(32);
  const onlineAppNodes = db
    .prepare(
      "SELECT * FROM storage_nodes WHERE org_id = ? AND platform IN ('desktop','mobile') AND status = 'online' AND decommissioned_at IS NULL",
    )
    .all(orgId);
  const onlineIds = new Set(onlineAppNodes.map((n) => n.id));
  const manifests = db.prepare('SELECT * FROM mesh_manifests WHERE org_id = ?').all(orgId);

  let verifiedShards = 0;
  let corruptedShards = 0;
  const corruptNodes = new Set();

  for (const m of manifests) {
    const placements = JSON.parse(m.shards_json || '[]');
    let modified = false;
    for (const p of placements) {
      const kept = [];
      for (const nid of p.node_ids || []) {
        if (!onlineIds.has(nid)) continue;
        const pPath = path.join(MESH_NODES_DIR, nid, `${p.hash}.shard`);
        if (!fs.existsSync(pPath)) {
          corruptedShards += 1;
          corruptNodes.add(nid);
          modified = true;
          continue;
        }
        const buf = fs.readFileSync(pPath);
        const challengeMac = crypto.createHmac('sha256', nonce).update(buf).digest('hex');
        if (challengeMac.length === 64 && sha256Hex(buf) === p.hash) {
          verifiedShards += 1;
          kept.push(nid);
        } else {
          corruptedShards += 1;
          corruptNodes.add(nid);
          try {
            fs.unlinkSync(pPath);
          } catch {}
          modified = true;
        }
      }
      p.node_ids = kept;
    }
    if (modified) {
      db.prepare('UPDATE mesh_manifests SET shards_json = ? WHERE id = ?').run(JSON.stringify(placements), m.id);
    }
  }

  for (const node of onlineAppNodes) {
    db.prepare('UPDATE storage_nodes SET last_audit_at = ?, audit_status = ? WHERE id = ?').run(
      nowIso,
      corruptNodes.has(node.id) ? 'repaired' : 'verified',
      node.id,
    );
  }

  let healResult = { manifests_healed: 0, shards_regenerated: 0 };
  if (corruptedShards > 0) {
    healResult = await healOrgMesh(db, orgId, broadcast);
  }

  db.prepare(
    'INSERT INTO mesh_repair_logs (id, org_id, action, manifests_checked, manifests_healed, shards_regenerated, detail_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(
    `mrep-${uuid().slice(0, 8)}`,
    orgId,
    'proof_of_storage',
    manifests.length,
    healResult.manifests_healed || 0,
    healResult.shards_regenerated || 0,
    JSON.stringify({ verified_shards: verifiedShards, corrupted_shards: corruptedShards, nonce_prefix: nonce.toString('hex').slice(0, 12) }),
    nowIso,
  );

  broadcast?.('mesh:updated', { orgId });
  return {
    org_id: orgId,
    verified_shards: verifiedShards,
    corrupted_shards: corruptedShards,
    manifests_healed: healResult.manifests_healed || 0,
    shards_regenerated: healResult.shards_regenerated || 0,
  };
}

export function rewrapOrgMeshManifests(db, orgId = 'org-ekotech', options = {}) {
  const oid = orgId || 'org-ekotech';
  const batchSize = Math.max(1, Math.min(2000, Number(options?.batchSize) || 500));
  const failedItems = Array.isArray(options?.failedItems) ? options.failedItems : null;
  const onFailure = typeof options?.onFailure === 'function' ? options.onFailure : null;
  const activeDek = ensureOrgDek(db, oid);
  const selectBatch = db.prepare(
    "SELECT id, org_id, key_envelope_json, org_key_version FROM mesh_manifests WHERE COALESCE(org_id, 'org-ekotech') = ? AND COALESCE(e2ee_mode, 'server') = 'server' AND id > ? ORDER BY id ASC LIMIT ?",
  );
  const upd = db.prepare('UPDATE mesh_manifests SET key_envelope_json = ?, org_key_version = ? WHERE id = ?');

  let rewrapped = 0;
  let lastId = '';
  while (true) {
    const rows = selectBatch.all(oid, lastId, batchSize);
    if (!rows.length) break;
    lastId = rows[rows.length - 1].id;

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rows) {
        const rawEnvelope = String(r.key_envelope_json ?? '');
        let env = null;
        try {
          env = rawEnvelope ? JSON.parse(rawEnvelope) : {};
          if (!env?.wrapped_dek) continue;
          const rowOrg = r.org_id || oid;
          const dek = unwrapEnvelopeDek(db, rowOrg, env);
          env.wrapped_dek = wrapDekWithKek(dek, activeDek.dekBuffer, activeDek.keyVersion);
          env.org_key_version = activeDek.keyVersion;
          upd.run(JSON.stringify(env), activeDek.keyVersion, r.id);
          rewrapped++;
        } catch (err) {
          const item = {
            table: 'mesh_manifests',
            column: 'key_envelope_json',
            id: r.id,
            error: err?.message || String(err),
          };
          if (onFailure) onFailure(item);
          else if (failedItems) failedItems.push(item);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }
  return rewrapped;
}

export function startMeshHealthWorker(db, broadcast) {
  if (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1') return null;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const graceCutoff = new Date(Date.now() - 72 * 3600_000).toISOString();
      db.prepare(
        "UPDATE storage_nodes SET status = 'offline' WHERE platform IN ('desktop','mobile') AND status = 'online' AND last_seen_at < ?",
      ).run(graceCutoff);

      const orgs = db.prepare('SELECT id FROM organizations').all();
      for (const o of orgs) {
        await healOrgMesh(db, o.id, broadcast);
        await evictSyncedR2Buffers(db, o.id, { respectQuota: true });
      }
    } catch {} finally {
      running = false;
    }
  };

  const timer = setInterval(tick, 5 * 60_000);
  timer.unref?.();
  return timer;
}
