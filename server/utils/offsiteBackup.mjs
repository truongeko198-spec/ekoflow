// Off-server backup to any S3-compatible bucket. Everything leaves the server encrypted with
// EKOFLOW_BACKUP_ENCRYPTION_KEY (AES-256-GCM), so the storage provider only sees ciphertext.
//
// Bucket layout under the configured prefix:
//   snapshots/<daily|weekly>/<YYYY-MM-DD>/ekoflow.db.gz.enc   consistent SQLite copy
//   snapshots/<daily|weekly>/<YYYY-MM-DD>/manifest.json.enc
//   chunks/<aa>/<hash>.enc                                     EkoDrive chunks, uploaded once
//   uploads/<relative path>.enc                                files under the uploads folder
//   keys/<name>.enc                                            local key files (vault master key, OTP key)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createS3Store, s3ConfigFromEnv } from './s3Store.mjs';

const MAGIC = Buffer.from('EKB1', 'ascii');
const DAILY_KEEP = 7;
const WEEKLY_KEEP = 4;

export function backupKeyFromEnv(env = process.env) {
  const raw = String(env.EKOFLOW_BACKUP_ENCRYPTION_KEY || '').trim();
  if (!raw) return null;
  if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  const b64 = Buffer.from(raw, 'base64');
  if (b64.length === 32) return b64;
  return crypto.scryptSync(raw, 'ekoflow-offsite-backup-v1', 32);
}

export function sealBackupBlob(key, plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]);
}

export function openBackupBlob(key, blob) {
  if (!blob || blob.length < MAGIC.length + 28 || !blob.subarray(0, 4).equals(MAGIC)) {
    throw new Error('Tệp sao lưu không đúng định dạng');
  }
  const iv = blob.subarray(4, 16);
  const tag = blob.subarray(blob.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(blob.subarray(16, blob.length - 16)), decipher.final()]);
  } catch {
    throw new Error('Không giải mã được bản sao lưu: sai khóa hoặc dữ liệu bị hỏng');
  }
}

function vnDateStamp(now) {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
}

function isVnSunday(now) {
  return new Date(now.getTime() + 7 * 3600_000).getUTCDay() === 0;
}

function chunkFilePath(dataRoot, hash) {
  const safe = String(hash).replace(/[^a-f0-9]/gi, '').toLowerCase();
  return path.join(dataRoot, 'cloud-store', 'chunks', safe.slice(0, 2) || '00', `${safe}.chunk`);
}

function walkFiles(root) {
  const out = [];
  if (!root || !fs.existsSync(root)) return out;
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) stack.push(childRel);
      else if (ent.isFile() && !ent.name.endsWith('.tmp')) out.push(childRel);
    }
  }
  return out.sort();
}

function ensureIndexTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS offsite_backup_objects (
    object_key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    uploaded_at TEXT NOT NULL
  )`);
}

async function pruneSnapshots(store, kind, keep) {
  const keys = await store.list(`snapshots/${kind}/`);
  const dates = [...new Set(keys.map((k) => k.split('/')[2]).filter(Boolean))].sort();
  const drop = dates.slice(0, Math.max(0, dates.length - keep));
  for (const date of drop) {
    for (const k of keys.filter((x) => x.split('/')[2] === date)) await store.remove(k);
  }
  return drop;
}

/**
 * Uploads one snapshot plus every EkoDrive chunk and upload file the bucket does not have yet.
 * `db` is the live database handle; the index of uploaded objects lives in it, so the next run
 * only sends what changed.
 */
export async function runOffsiteBackup({ db, dataRoot, store, key, now = new Date(), keyFiles = [] } = {}) {
  if (!db || !store || !key) throw new Error('Thiếu cấu hình sao lưu ngoài máy chủ');
  ensureIndexTable(db);
  const startedAt = now.toISOString();
  const id = `obk-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const date = vnDateStamp(now);
  const stats = { chunks_uploaded: 0, chunks_total: 0, uploads_uploaded: 0, uploads_total: 0, bytes_sent: 0 };
  const record = db.prepare(
    `INSERT OR REPLACE INTO backup_runs (id, started_at, finished_at, status, size_bytes, file_count, destination, backup_type, message)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  );
  const remember = db.prepare(
    `INSERT INTO offsite_backup_objects (object_key, fingerprint, size_bytes, uploaded_at) VALUES (?,?,?,?)
     ON CONFLICT(object_key) DO UPDATE SET fingerprint = excluded.fingerprint, size_bytes = excluded.size_bytes, uploaded_at = excluded.uploaded_at`,
  );
  const knownStmt = db.prepare('SELECT fingerprint FROM offsite_backup_objects WHERE object_key = ?');
  // Index entries are scoped to the destination, so pointing at a new bucket uploads everything again.
  const dest = store.describe();
  const known = { get: (objectKey) => knownStmt.get(`${dest}|${objectKey}`) };
  const rememberUpload = (objectKey, fingerprint, size) => remember.run(`${dest}|${objectKey}`, fingerprint, size, new Date().toISOString());

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-offsite-'));
  try {
    const snapPath = path.join(tmpDir, 'ekoflow.db');
    try {
      db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch {}
    db.exec(`VACUUM INTO '${snapPath.replace(/'/g, "''")}'`);
    const raw = fs.readFileSync(snapPath);
    const dbSha256 = crypto.createHash('sha256').update(raw).digest('hex');
    const sealedDb = sealBackupBlob(key, zlib.gzipSync(raw, { level: 6 }));

    // Chunks are content-addressed, so a hash already in the bucket never needs sending again.
    const chunkRows = db.prepare('SELECT hash, size_bytes FROM cloud_chunks WHERE ref_count > 0').all();
    stats.chunks_total = chunkRows.length;
    for (const row of chunkRows) {
      const objectKey = `chunks/${row.hash.slice(0, 2)}/${row.hash}.enc`;
      if (known.get(objectKey)) continue;
      const file = chunkFilePath(dataRoot, row.hash);
      if (!fs.existsSync(file)) continue;
      const blob = sealBackupBlob(key, fs.readFileSync(file));
      await store.put(objectKey, blob);
      rememberUpload(objectKey, row.hash, blob.length);
      stats.chunks_uploaded += 1;
      stats.bytes_sent += blob.length;
    }

    const uploadsRoot = path.join(dataRoot, 'uploads');
    const uploadFiles = walkFiles(uploadsRoot);
    stats.uploads_total = uploadFiles.length;
    for (const rel of uploadFiles) {
      const st = fs.statSync(path.join(uploadsRoot, rel));
      const fingerprint = `${st.size}:${Math.floor(st.mtimeMs)}`;
      const objectKey = `uploads/${rel}.enc`;
      if (known.get(objectKey)?.fingerprint === fingerprint) continue;
      const blob = sealBackupBlob(key, fs.readFileSync(path.join(uploadsRoot, rel)));
      await store.put(objectKey, blob);
      rememberUpload(objectKey, fingerprint, blob.length);
      stats.uploads_uploaded += 1;
      stats.bytes_sent += blob.length;
    }

    const includedKeys = [];
    for (const file of keyFiles) {
      if (!file || !fs.existsSync(file)) continue;
      await store.put(`keys/${path.basename(file)}.enc`, sealBackupBlob(key, fs.readFileSync(file)));
      includedKeys.push(path.basename(file));
    }

    const manifest = {
      id,
      date,
      created_at: startedAt,
      db_sha256: dbSha256,
      db_bytes: raw.length,
      chunks: stats.chunks_total,
      uploads: uploadFiles,
      key_files: includedKeys,
    };
    const sealedManifest = sealBackupBlob(key, Buffer.from(JSON.stringify(manifest)));
    const kinds = isVnSunday(now) ? ['daily', 'weekly'] : ['daily'];
    for (const kind of kinds) {
      await store.put(`snapshots/${kind}/${date}/ekoflow.db.gz.enc`, sealedDb);
      await store.put(`snapshots/${kind}/${date}/manifest.json.enc`, sealedManifest);
      stats.bytes_sent += sealedDb.length + sealedManifest.length;
    }
    const pruned = [...(await pruneSnapshots(store, 'daily', DAILY_KEEP)), ...(await pruneSnapshots(store, 'weekly', WEEKLY_KEEP))];

    const result = { ok: true, id, date, destination: store.describe(), db_bytes: raw.length, db_sha256: dbSha256, pruned, ...stats };
    record.run(
      id,
      startedAt,
      new Date().toISOString(),
      'ok',
      stats.bytes_sent,
      stats.chunks_uploaded + stats.uploads_uploaded,
      store.describe(),
      'offsite',
      `Ngoài máy chủ ${date}: ${stats.chunks_uploaded} khối mới, ${stats.uploads_uploaded} tệp mới`,
    );
    return result;
  } catch (err) {
    try {
      record.run(id, startedAt, new Date().toISOString(), 'failed', 0, 0, store.describe(), 'offsite', String(err?.message || err));
    } catch {}
    throw err;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function listOffsiteSnapshots(store) {
  const keys = await store.list('snapshots/');
  const out = new Map();
  for (const k of keys) {
    const [, kind, date, file] = k.split('/');
    if (file === 'ekoflow.db.gz.enc') out.set(`${kind}/${date}`, { kind, date });
  }
  return [...out.values()].sort((a, b) => b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind));
}

/**
 * Downloads a snapshot and checks it. With `apply`, writes the database, the EkoDrive chunks it
 * references and the upload files into `targetDbPath` / `targetDataRoot`, which should be empty.
 */
export async function restoreOffsiteBackup({ store, key, date = '', kind = 'daily', targetDbPath = '', targetDataRoot = '', apply = false } = {}) {
  const snapshots = await listOffsiteSnapshots(store);
  const chosen = date ? snapshots.find((s) => s.date === date && s.kind === kind) : snapshots.find((s) => s.kind === kind) || snapshots[0];
  if (!chosen) throw new Error('Không tìm thấy bản sao lưu nào trong kho');
  const base = `snapshots/${chosen.kind}/${chosen.date}`;
  const manifestBlob = await store.get(`${base}/manifest.json.enc`);
  const dbBlob = await store.get(`${base}/ekoflow.db.gz.enc`);
  if (!manifestBlob || !dbBlob) throw new Error('Bản sao lưu thiếu tệp');
  const manifest = JSON.parse(openBackupBlob(key, manifestBlob).toString('utf8'));
  const raw = zlib.gunzipSync(openBackupBlob(key, dbBlob));
  if (crypto.createHash('sha256').update(raw).digest('hex') !== manifest.db_sha256) throw new Error('Mã kiểm tra cơ sở dữ liệu không khớp');

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-offsite-restore-'));
  try {
    const staged = path.join(stageDir, 'ekoflow.db');
    fs.writeFileSync(staged, raw);
    const check = new DatabaseSync(staged, { readOnly: true });
    let chunkHashes = [];
    try {
      const ic = check.prepare('PRAGMA integrity_check').get();
      if (ic?.integrity_check !== 'ok') throw new Error(`PRAGMA integrity_check thất bại: ${ic?.integrity_check}`);
      chunkHashes = check.prepare('SELECT hash FROM cloud_chunks WHERE ref_count > 0').all().map((r) => r.hash);
    } finally {
      check.close();
    }
    const summary = { ok: true, date: chosen.date, kind: chosen.kind, db_bytes: raw.length, chunks: chunkHashes.length, uploads: manifest.uploads.length, applied: false };
    if (!apply) return summary;
    if (!targetDbPath || !targetDataRoot) throw new Error('Thiếu nơi khôi phục cơ sở dữ liệu hoặc thư mục dữ liệu');

    for (const hash of chunkHashes) {
      const blob = await store.get(`chunks/${hash.slice(0, 2)}/${hash}.enc`);
      if (!blob) throw new Error(`Thiếu khối dữ liệu ${hash.slice(0, 12)} trong kho`);
      const dest = chunkFilePath(targetDataRoot, hash);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, openBackupBlob(key, blob));
    }
    for (const rel of manifest.uploads) {
      const blob = await store.get(`uploads/${rel}.enc`);
      if (!blob) continue;
      const dest = path.join(targetDataRoot, 'uploads', rel);
      if (!dest.startsWith(path.join(targetDataRoot, 'uploads') + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, openBackupBlob(key, blob));
    }
    for (const name of manifest.key_files || []) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) continue;
      const blob = await store.get(`keys/${name}.enc`);
      if (blob) fs.writeFileSync(path.join(targetDataRoot, name), openBackupBlob(key, blob), { mode: 0o600 });
    }
    fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
    for (const suffix of ['-wal', '-shm']) fs.rmSync(targetDbPath + suffix, { force: true });
    const tmp = `${targetDbPath}.restore-${process.pid}.tmp`;
    fs.copyFileSync(staged, tmp);
    fs.renameSync(tmp, targetDbPath);
    return { ...summary, applied: true };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

// Keys kept as files in the data folder; without them a restored database cannot decrypt
// secrets or verify OTP codes. Keys given through the environment stay with the operator.
export function localKeyFiles(dataRoot, env = process.env) {
  const files = [];
  if (!env.EKOFLOW_MASTER_KEY) files.push(path.join(dataRoot, 'vault-master.key'));
  if (!env.EKOFLOW_OTP_SECRET) files.push(path.join(dataRoot, 'otp-hmac.key'));
  return files;
}

export function offsiteBackupStatus(db, env = process.env) {
  const config = s3ConfigFromEnv(env);
  let last = null;
  try {
    last = db
      .prepare("SELECT id, started_at, finished_at, status, size_bytes, file_count, message FROM backup_runs WHERE backup_type = 'offsite' ORDER BY started_at DESC LIMIT 1")
      .get() || null;
  } catch {}
  return {
    configured: Boolean(config),
    encryption_key_set: Boolean(backupKeyFromEnv(env)),
    destination: config ? `s3://${config.bucket}/${config.prefix || ''}` : null,
    schedule_hour_vn: /^\d{1,2}$/.test(String(env.EKOFLOW_BACKUP_OFFSITE_HOUR || '')) ? Number(env.EKOFLOW_BACKUP_OFFSITE_HOUR) : null,
    last_run: last,
  };
}

/**
 * For setups without the nightly cron: runs the off-server backup once a day at
 * EKOFLOW_BACKUP_OFFSITE_HOUR (Vietnam time) inside the server process.
 */
export function startOffsiteBackupScheduler({ db, dataDir, env = process.env, log = console }) {
  const hour = Number(env.EKOFLOW_BACKUP_OFFSITE_HOUR);
  const config = s3ConfigFromEnv(env);
  const key = backupKeyFromEnv(env);
  if (!config || !key || !Number.isInteger(hour) || hour < 0 || hour > 23 || String(env.EKOFLOW_BACKUP_OFFSITE_HOUR || '').trim() === '') return null;
  const store = createS3Store(config);
  let running = false;
  const tick = async () => {
    const now = new Date();
    const vn = new Date(now.getTime() + 7 * 3600_000);
    if (running || vn.getUTCHours() !== hour) return;
    const today = vn.toISOString().slice(0, 10);
    const done = db
      .prepare("SELECT 1 FROM backup_runs WHERE backup_type = 'offsite' AND status = 'ok' AND started_at >= ? LIMIT 1")
      .get(new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 3600_000).toISOString());
    if (done) return;
    running = true;
    try {
      await runOffsiteBackup({ db, dataRoot: dataDir, store, key, now, keyFiles: localKeyFiles(dataDir, env) });
    } catch (err) {
      log.error?.(`[offsite-backup] ${err?.message || err}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 10 * 60_000);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const next = argv[i + 1];
    out[argv[i].slice(2)] = !next || next.startsWith('--') ? true : (i++, next);
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const [cmd] = process.argv.slice(2);
  const args = parseArgs(process.argv.slice(3));
  const config = s3ConfigFromEnv();
  const key = backupKeyFromEnv();
  const fail = (msg) => {
    console.error(msg);
    process.exit(1);
  };
  if (!config) fail('Chưa cấu hình EKOFLOW_BACKUP_S3_ENDPOINT và EKOFLOW_BACKUP_S3_BUCKET');
  if (!key) fail('Chưa đặt EKOFLOW_BACKUP_ENCRYPTION_KEY');
  const store = createS3Store(config);
  const dataRoot = path.resolve(args['data-root'] || process.env.EKOFLOW_DATA_ROOT || '.');
  const run = async () => {
    if (cmd === 'backup') {
      const db = new DatabaseSync(args.db || process.env.EKOFLOW_DB_PATH);
      try {
        return await runOffsiteBackup({ db, dataRoot, store, key, keyFiles: localKeyFiles(dataRoot) });
      } finally {
        db.close();
      }
    }
    if (cmd === 'list') return listOffsiteSnapshots(store);
    if (cmd === 'restore') {
      return restoreOffsiteBackup({
        store,
        key,
        date: args.date || '',
        kind: args.kind || 'daily',
        targetDbPath: args['db-target'] || '',
        targetDataRoot: args['data-target'] || '',
        apply: Boolean(args.confirm),
      });
    }
    fail('Cách dùng: node server/utils/offsiteBackup.mjs <backup|list|restore> [--date YYYY-MM-DD] [--db-target ...] [--data-target ...] [--confirm]');
  };
  run()
    .then((res) => console.log(JSON.stringify(res)))
    .catch((err) => fail(err?.message || String(err)));
}
