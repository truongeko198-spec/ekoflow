export type EkoRuntimePlatform = 'web' | 'desktop' | 'mobile';

export function detectRuntimePlatform(): EkoRuntimePlatform {
  if (typeof window === 'undefined') return 'web';
  const w = window as any;
  if (w.__TAURI__ || w.__TAURI_INTERNALS__ || w.ekoflowDesktop?.isElectron) return 'desktop';
  if (w.Capacitor?.isNativePlatform?.()) return 'mobile';
  return 'web';
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  return bytesToBase64(new Uint8Array(buf));
}

export async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  if (!crypto?.subtle) {
    throw new Error('WebCrypto SHA-256 yêu cầu môi trường bảo mật HTTPS hoặc localhost');
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256FileHex(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  if (!crypto?.subtle) return '';
  return sha256BytesHex(new Uint8Array(buf));
}

// ================= GF(2^8) RS(2,2) Erasure Coding + WebCrypto Zero-Knowledge Encryption =================

function gfMul(a: number, b: number): number {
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

function gfInv(a: number): number {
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

// Matrix rows for RS(2,2): [1,0], [0,1], [1,1], [1,2]
const RS22_ROWS: [number, number][] = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, 2],
];

function encodeRs22(ciphertext: Uint8Array): { index: number; role: string; bytes: Uint8Array }[] {
  const shardLen = Math.max(1, Math.ceil(ciphertext.length / 2));
  const d0 = new Uint8Array(shardLen);
  const d1 = new Uint8Array(shardLen);
  d0.set(ciphertext.subarray(0, Math.min(shardLen, ciphertext.length)), 0);
  if (ciphertext.length > shardLen) {
    d1.set(ciphertext.subarray(shardLen), 0);
  }
  const p0 = new Uint8Array(shardLen);
  const p1 = new Uint8Array(shardLen);
  for (let i = 0; i < shardLen; i += 1) {
    p0[i] = d0[i] ^ d1[i];
    p1[i] = d0[i] ^ gfMul(2, d1[i]);
  }
  return [
    { index: 0, role: 'D0', bytes: d0 },
    { index: 1, role: 'D1', bytes: d1 },
    { index: 2, role: 'P0', bytes: p0 },
    { index: 3, role: 'P1', bytes: p1 },
  ];
}

function decodeRs22(
  available: { index: number; bytes: Uint8Array }[],
  ciphertextLen: number,
): Uint8Array {
  if (available.length < 2) {
    throw new Error('Không đủ mảnh (tối thiểu 2/4) để giải mã tệp');
  }
  const sA = available[0];
  const sB = available[1];
  const [a0, a1] = RS22_ROWS[sA.index];
  const [b0, b1] = RS22_ROWS[sB.index];
  const det = gfMul(a0, b1) ^ gfMul(a1, b0);
  if (det === 0) throw new Error('Cặp mảnh RS(2,2) không khả nghịch');
  const invDet = gfInv(det);

  const shardLen = sA.bytes.length;
  const out = new Uint8Array(shardLen * 2);
  for (let i = 0; i < shardLen; i += 1) {
    const y0 = sA.bytes[i];
    const y1 = sB.bytes[i];
    const d0 = gfMul(invDet, gfMul(b1, y0) ^ gfMul(a1, y1));
    const d1 = gfMul(invDet, gfMul(b0, y0) ^ gfMul(a0, y1));
    out[i] = d0;
    out[shardLen + i] = d1;
  }
  return out.subarray(0, ciphertextLen);
}

export interface ClientWrapMeta {
  alg: 'PBKDF2-AES256GCM-RS22';
  salt_hex: string;
  file_iv_hex: string;
  wrap_iv_hex: string;
  wrapped_dek_b64: string;
  ciphertext_len: number;
}

export async function deriveVaultKey(passphrase: string, saltHex: string): Promise<CryptoKey> {
  if (!crypto?.subtle) {
    throw new Error('Mã hóa Zero-Knowledge trên trình duyệt yêu cầu HTTPS hoặc localhost');
  }
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex) as BufferSource,
      iterations: 100000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptAndShardFileClientSide(
  file: File,
  passphrase: string,
): Promise<{
  file_name: string;
  mime_type: string;
  original_size: number;
  original_sha256: string;
  client_wrap_meta: ClientWrapMeta;
  shards: { index: number; role: string; sha256: string; size_bytes: number; content_base64: string }[];
}> {
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Vui lòng nhập Mật khẩu Kho mật tối thiểu 6 ký tự (chỉ lưu trên thiết bị)');
  }
  const plainBuf = new Uint8Array(await file.arrayBuffer());
  const original_sha256 = await sha256BytesHex(plainBuf);

  const fileDekRaw = crypto.getRandomValues(new Uint8Array(32));
  const fileKey = await crypto.subtle.importKey('raw', fileDekRaw as BufferSource, 'AES-GCM', false, ['encrypt']);
  const fileIv = crypto.getRandomValues(new Uint8Array(12));
  const cipherAb = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: fileIv as BufferSource }, fileKey, plainBuf);
  const cipherBytes = new Uint8Array(cipherAb);

  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt_hex = bytesToHex(saltBytes);
  const vaultKey = await deriveVaultKey(passphrase, salt_hex);
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const wrappedAb = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: wrapIv as BufferSource },
    vaultKey,
    fileDekRaw,
  );
  // Scrub raw File_DEK from memory
  fileDekRaw.fill(0);

  const rawShards = encodeRs22(cipherBytes);
  const shards = await Promise.all(
    rawShards.map(async (s) => ({
      index: s.index,
      role: s.role,
      sha256: await sha256BytesHex(s.bytes),
      size_bytes: s.bytes.length,
      content_base64: bytesToBase64(s.bytes),
    })),
  );

  return {
    file_name: file.name,
    mime_type: file.type || 'application/octet-stream',
    original_size: plainBuf.length,
    original_sha256,
    client_wrap_meta: {
      alg: 'PBKDF2-AES256GCM-RS22',
      salt_hex,
      file_iv_hex: bytesToHex(fileIv),
      wrap_iv_hex: bytesToHex(wrapIv),
      wrapped_dek_b64: bytesToBase64(new Uint8Array(wrappedAb)),
      ciphertext_len: cipherBytes.length,
    },
    shards,
  };
}

export async function reconstructAndDecryptClientSide(
  shards: { index: number; content_base64: string; sha256?: string }[],
  meta: ClientWrapMeta,
  passphrase: string,
  expectedOriginalSha256?: string,
): Promise<Uint8Array> {
  const verified: { index: number; bytes: Uint8Array }[] = [];
  for (const s of shards) {
    const bytes = base64ToBytes(s.content_base64);
    if (s.sha256) {
      const actual = await sha256BytesHex(bytes);
      if (actual.toLowerCase() !== s.sha256.toLowerCase()) continue;
    }
    verified.push({ index: s.index, bytes });
  }
  const cipherBytes = decodeRs22(verified, meta.ciphertext_len);
  const vaultKey = await deriveVaultKey(passphrase, meta.salt_hex);

  let fileDekRaw: Uint8Array;
  try {
    const unwrappedAb = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: hexToBytes(meta.wrap_iv_hex) as BufferSource },
      vaultKey,
      base64ToBytes(meta.wrapped_dek_b64) as BufferSource,
    );
    fileDekRaw = new Uint8Array(unwrappedAb);
  } catch {
    throw new Error('Sai Mật khẩu Kho mật — không thể mở khóa tệp E2EE');
  }

  const fileKey = await crypto.subtle.importKey('raw', fileDekRaw as BufferSource, 'AES-GCM', false, ['decrypt']);
  fileDekRaw.fill(0);
  const plainAb = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: hexToBytes(meta.file_iv_hex) as BufferSource },
    fileKey,
    cipherBytes as BufferSource,
  );
  const plainBytes = new Uint8Array(plainAb);
  if (expectedOriginalSha256) {
    const actualOrig = await sha256BytesHex(plainBytes);
    if (actualOrig.toLowerCase() !== expectedOriginalSha256.toLowerCase()) {
      throw new Error('Kiểm chứng toàn vẹn SHA-256 tệp sau giải mã thất bại');
    }
  }
  return plainBytes;
}
