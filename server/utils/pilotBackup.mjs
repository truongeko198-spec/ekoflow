import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

function getVnDateStamp(now = new Date()) {
  const vnStr = now.toLocaleString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
  return vnStr.slice(0, 10);
}

function getVnDayOfWeek(now = new Date()) {
  const day = now.toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'short' });
  return day;
}

function copyTreeIncremental(srcDir, destDir) {
  let fileCount = 0;
  let totalBytes = 0;
  if (!srcDir || !fs.existsSync(srcDir)) {
    fs.mkdirSync(destDir, { recursive: true });
    return { fileCount, totalBytes };
  }
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      const sub = copyTreeIncremental(srcPath, dstPath);
      fileCount += sub.fileCount;
      totalBytes += sub.totalBytes;
    } else if (entry.isFile()) {
      const srcStat = fs.statSync(srcPath);
      let needCopy = true;
      if (fs.existsSync(dstPath)) {
        try {
          const dstStat = fs.statSync(dstPath);
          if (dstStat.size === srcStat.size && Math.floor(dstStat.mtimeMs) === Math.floor(srcStat.mtimeMs)) {
            needCopy = false;
          }
        } catch {}
      }
      if (needCopy) {
        fs.copyFileSync(srcPath, dstPath);
        try {
          fs.utimesSync(dstPath, srcStat.atime, srcStat.mtime);
        } catch {}
      }
      fileCount += 1;
      totalBytes += srcStat.size;
    }
  }
  return { fileCount, totalBytes };
}

function pruneSubdirs(dirPath, keepCount) {
  if (!fs.existsSync(dirPath)) return;
  const dirs = fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();
  for (const stale of dirs.slice(keepCount)) {
    fs.rmSync(path.join(dirPath, stale), { recursive: true, force: true });
  }
}

export function getDiskStatus(targetPath) {
  try {
    const checkPath = fs.existsSync(targetPath) ? targetPath : path.dirname(path.resolve(targetPath || '.'));
    if (typeof fs.statfsSync !== 'function') return null;
    const st = fs.statfsSync(checkPath);
    const bsize = Number(st.bsize || 0);
    const blocks = Number(st.blocks || 0);
    const bavail = Number(st.bavail ?? st.bfree ?? 0);
    if (!bsize || !blocks) return null;
    const totalBytes = blocks * bsize;
    const freeBytes = bavail * bsize;
    const freePct = Math.round((freeBytes / totalBytes) * 1000) / 10;
    return {
      total_bytes: totalBytes,
      free_bytes: freeBytes,
      free_pct: freePct,
    };
  } catch {
    return null;
  }
}

export function getLatestBackupRun(db) {
  if (!db) return null;
  try {
    const row = db
      .prepare(
        `SELECT id, started_at, finished_at, status, size_bytes, file_count, destination, backup_type, message
         FROM backup_runs
         ORDER BY started_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get();
    return row || null;
  } catch {
    return null;
  }
}

export function recordBackupRun(db, run) {
  db.prepare(
    `INSERT OR REPLACE INTO backup_runs (id, started_at, finished_at, status, size_bytes, file_count, destination, backup_type, message)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    run.id,
    run.started_at,
    run.finished_at || new Date().toISOString(),
    run.status || 'ok',
    Number(run.size_bytes || 0),
    Number(run.file_count || 0),
    String(run.destination || ''),
    String(run.backup_type || 'daily'),
    String(run.message || ''),
  );
}

/**
 * Run a consistent SQLite backup + uploads incremental snapshot with 7 daily / 4 weekly retention.
 */
export function runPilotBackup({
  dbPath,
  uploadsDir = '',
  destRoot,
  backupType = 'daily',
  destinationLabel = '',
  dbInstance = null,
  now = new Date(),
  dailyKeep = 7,
  weeklyKeep = 4,
} = {}) {
  const startedAt = now.toISOString();
  const id = `bkp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const dateStamp = getVnDateStamp(now);
  const dailyRoot = path.join(destRoot, 'daily');
  const weeklyRoot = path.join(destRoot, 'weekly');
  const snapDir = path.join(backupType === 'weekly' ? weeklyRoot : dailyRoot, dateStamp);
  fs.mkdirSync(snapDir, { recursive: true });

  const ownDb = !dbInstance;
  const db = dbInstance || new DatabaseSync(dbPath);

  try {
    try {
      db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch {}

    const dbDest = path.join(snapDir, 'ekoflow.db');
    if (fs.existsSync(dbDest)) fs.unlinkSync(dbDest);
    const escaped = dbDest.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);

    const dbBytes = fs.statSync(dbDest).size;
    const dbSha256 = sha256File(dbDest);

    const uploadsDest = path.join(snapDir, 'uploads');
    const uploadsStats = copyTreeIncremental(uploadsDir, uploadsDest);

    // Also maintain an incremental uploads mirror folder for rclone sync efficiency
    if (uploadsDir && fs.existsSync(uploadsDir)) {
      copyTreeIncremental(uploadsDir, path.join(destRoot, 'uploads-latest'));
    }

    // EkoDrive chunks are content-addressed and never change, so one mirror is enough.
    const cloudStoreDir = path.join(path.dirname(uploadsDir || ''), 'cloud-store');
    const cloudStats = uploadsDir && fs.existsSync(cloudStoreDir)
      ? copyTreeIncremental(cloudStoreDir, path.join(destRoot, 'cloud-store-latest'))
      : { fileCount: 0, totalBytes: 0 };

    const totalSize = dbBytes + uploadsStats.totalBytes;
    const manifest = {
      id,
      date: dateStamp,
      backup_type: backupType,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      db_bytes: dbBytes,
      db_sha256: dbSha256,
      upload_files: uploadsStats.fileCount,
      upload_bytes: uploadsStats.totalBytes,
      cloud_store_files: cloudStats.fileCount,
      total_bytes: totalSize,
    };
    fs.writeFileSync(path.join(snapDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // On Sunday VN time (or explicit weekly), also store a weekly copy
    if (backupType === 'daily' && getVnDayOfWeek(now) === 'Sun') {
      const wkDir = path.join(weeklyRoot, dateStamp);
      fs.mkdirSync(wkDir, { recursive: true });
      fs.copyFileSync(dbDest, path.join(wkDir, 'ekoflow.db'));
      copyTreeIncremental(uploadsDest, path.join(wkDir, 'uploads'));
      fs.writeFileSync(path.join(wkDir, 'manifest.json'), `${JSON.stringify({ ...manifest, backup_type: 'weekly' }, null, 2)}\n`, 'utf8');
    }

    pruneSubdirs(dailyRoot, dailyKeep);
    pruneSubdirs(weeklyRoot, weeklyKeep);

    const finishedAt = new Date().toISOString();
    try {
      recordBackupRun(db, {
        id,
        started_at: startedAt,
        finished_at: finishedAt,
        status: 'ok',
        size_bytes: totalSize,
        file_count: uploadsStats.fileCount,
        destination: destinationLabel || snapDir,
        backup_type: backupType,
        message: `Snapshot ${dateStamp} OK`,
      });
    } catch {}

    return {
      ok: true,
      id,
      date: dateStamp,
      snapDir,
      dbPath: dbDest,
      uploadsDir: uploadsDest,
      db_bytes: dbBytes,
      db_sha256: dbSha256,
      upload_files: uploadsStats.fileCount,
      upload_bytes: uploadsStats.totalBytes,
      total_bytes: totalSize,
      started_at: startedAt,
      finished_at: finishedAt,
    };
  } catch (err) {
    try {
      recordBackupRun(db, {
        id,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        status: 'failed',
        size_bytes: 0,
        file_count: 0,
        destination: destinationLabel || snapDir,
        backup_type: backupType,
        message: err?.message || String(err),
      });
    } catch {}
    throw err;
  } finally {
    if (ownDb) {
      try {
        db.close();
      } catch {}
    }
  }
}

/**
 * Verify a backed-up snapshot in a temp staging dir (PRAGMA integrity_check + counts) and optionally restore.
 */
export function verifyAndRestoreBackup({
  backupDir,
  dbTarget = '',
  uploadsTarget = '',
  dryRun = true,
  confirm = false,
} = {}) {
  const srcDb = path.join(backupDir, 'ekoflow.db');
  const srcUploads = path.join(backupDir, 'uploads');
  if (!fs.existsSync(srcDb)) {
    throw new Error(`Không tìm thấy tệp DB trong backup: ${srcDb}`);
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-restore-verify-'));
  try {
    const stagedDb = path.join(stageDir, 'ekoflow.db');
    fs.copyFileSync(srcDb, stagedDb);

    const checkDb = new DatabaseSync(stagedDb, { readOnly: true });
    let integrity = 'error';
    let tablesCount = 0;
    let totalRows = 0;
    try {
      const ic = checkDb.prepare('PRAGMA integrity_check').get();
      integrity = ic?.integrity_check || 'error';
      if (integrity !== 'ok') {
        throw new Error(`PRAGMA integrity_check thất bại: ${integrity}`);
      }
      const tables = checkDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((r) => r.name);
      tablesCount = tables.length;
      for (const tbl of tables) {
        const quoted = `"${String(tbl).replace(/"/g, '""')}"`;
        const row = checkDb.prepare(`SELECT COUNT(*) as c FROM ${quoted}`).get();
        totalRows += Number(row?.c || 0);
      }
    } finally {
      checkDb.close();
    }

    let uploadFiles = 0;
    let uploadBytes = 0;
    if (fs.existsSync(srcUploads)) {
      const walk = (d) => {
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, ent.name);
          if (ent.isDirectory()) walk(p);
          else if (ent.isFile()) {
            uploadFiles += 1;
            uploadBytes += fs.statSync(p).size;
          }
        }
      };
      walk(srcUploads);
    }

    const shouldApply = Boolean(confirm) && !Boolean(dryRun);
    if (shouldApply) {
      if (!dbTarget) throw new Error('Thiếu dbTarget khi khôi phục');
      fs.mkdirSync(path.dirname(dbTarget), { recursive: true });
      for (const suffix of ['-wal', '-shm']) {
        try {
          if (fs.existsSync(dbTarget + suffix)) fs.unlinkSync(dbTarget + suffix);
        } catch {}
      }
      const dbTmp = `${dbTarget}.restore-${process.pid}.tmp`;
      fs.copyFileSync(stagedDb, dbTmp);
      fs.renameSync(dbTmp, dbTarget);

      if (uploadsTarget && fs.existsSync(srcUploads)) {
        copyTreeIncremental(srcUploads, uploadsTarget);
      }
    }

    return {
      ok: true,
      integrity_check: integrity,
      tables_count: tablesCount,
      total_rows: totalRows,
      upload_files: uploadFiles,
      upload_bytes: uploadBytes,
      dry_run: !shouldApply,
      applied: shouldApply,
    };
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {}
  }
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const cur = argv[i];
    if (cur.startsWith('--')) {
      const k = cur.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        out[k] = true;
      } else {
        out[k] = next;
        i += 1;
      }
    }
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const cmd = process.argv[2];
  const args = parseCliArgs(process.argv.slice(3));
  if (cmd === 'backup') {
    const res = runPilotBackup({
      dbPath: args.db || process.env.EKOFLOW_DB_PATH,
      uploadsDir: args.uploads || path.join(process.env.EKOFLOW_DATA_ROOT || '.', 'uploads'),
      destRoot: args.dest || process.env.BACKUP_LOCAL_STAGING,
      backupType: args.type || 'daily',
      destinationLabel: args['dest-label'] || '',
    });
    console.log(JSON.stringify(res));
  } else if (cmd === 'restore') {
    const dryRun = Boolean(args['dry-run']) || !Boolean(args.confirm);
    const res = verifyAndRestoreBackup({
      backupDir: args.source,
      dbTarget: args['db-target'] || process.env.EKOFLOW_DB_PATH || '',
      uploadsTarget: args['uploads-target'] || (process.env.EKOFLOW_DATA_ROOT ? path.join(process.env.EKOFLOW_DATA_ROOT, 'uploads') : ''),
      dryRun,
      confirm: Boolean(args.confirm),
    });
    console.log(JSON.stringify(res));
  } else {
    console.error('Usage: node server/utils/pilotBackup.mjs <backup|restore> ...');
    process.exit(1);
  }
}
