import fs from 'node:fs';
import path from 'node:path';
import { toVnDateParts } from '../db.mjs';

const infraState = {
  startedAt: new Date().toISOString(),
  vapidReady: false,
  lastBackupPath: null,
  lastBackupAt: null,
  lastBackupBytes: 0,
  reminderTicks: 0,
  lastReminderRunAt: null,
  walMode: 'unknown',
  lastOptimizeAt: null,
  optimizeRuns: 0,
  optimizeError: null,
};

const OPTIMIZE_INTERVAL_MS = 6 * 3600 * 1000;

export function runSqliteOptimize(db, { full = false } = {}) {
  try {
    db.exec(full ? 'PRAGMA optimize=0x10002' : 'PRAGMA optimize');
    infraState.lastOptimizeAt = new Date().toISOString();
    infraState.optimizeRuns += 1;
    infraState.optimizeError = null;
    return true;
  } catch (err) {
    infraState.optimizeError = String(err?.message || err).slice(0, 200);
    return false;
  }
}

export function recordReminderWorkerTick(count = 0) {
  infraState.reminderTicks += 1;
  infraState.lastReminderRunAt = new Date().toISOString();
  infraState.lastReminderTriggered = count;
}

export function performRollingBackup({ db, dataDir, tag = 'auto' }) {
  const backupsDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const { workDate } = toVnDateParts(new Date().toISOString());
  const fileName =
    tag === 'manual'
      ? `manual-${workDate}-${Date.now().toString(36)}.db`
      : `auto-${workDate}.db`;
  const destPath = path.join(backupsDir, fileName);

  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  } catch {}

  try {
    if (fs.existsSync(destPath)) {
      // Avoid recreating daily auto-backup if already taken today
      if (tag === 'auto') {
        const stat = fs.statSync(destPath);
        infraState.lastBackupPath = destPath;
        infraState.lastBackupAt = stat.mtime.toISOString();
        infraState.lastBackupBytes = stat.size;
        return { path: destPath, fileName, bytes: stat.size, reused: true };
      }
      fs.unlinkSync(destPath);
    }
    const escaped = destPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } catch {
    // Safe file fallback if VACUUM INTO is unsupported on current filesystem
    try {
      const dbPathRow = db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main');
      if (dbPathRow?.file && fs.existsSync(dbPathRow.file)) {
        fs.copyFileSync(dbPathRow.file, destPath);
      }
    } catch {}
  }

  let bytes = 0;
  try {
    bytes = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
  } catch {}

  infraState.lastBackupPath = destPath;
  infraState.lastBackupAt = new Date().toISOString();
  infraState.lastBackupBytes = bytes;

  // Retain latest 7 daily auto backups + up to 5 manual snapshots
  try {
    const allAuto = fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith('auto-') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const stale of allAuto.slice(7)) {
      try {
        fs.unlinkSync(path.join(backupsDir, stale));
      } catch {}
    }
    const allManual = fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith('manual-') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const stale of allManual.slice(5)) {
      try {
        fs.unlinkSync(path.join(backupsDir, stale));
      } catch {}
    }
  } catch {}

  return { path: destPath, fileName, bytes, reused: false };
}

export function initReadyInfrastructure({ db, dataDir, ensureVapidKeys }) {
  infraState.startedAt = new Date().toISOString();

  // 1. Verify WAL & SQLite health
  try {
    const jm = db.prepare('PRAGMA journal_mode').get();
    infraState.walMode = jm?.journal_mode || 'wal';
  } catch {}

  // 2. Pre-warm VAPID Web Push keys immediately on boot
  try {
    const keys = ensureVapidKeys(db);
    infraState.vapidReady = Boolean(keys?.publicKey);
  } catch {
    infraState.vapidReady = false;
  }

  // 3. Ensure today's rolling SQLite backup exists (non-blocking)
  try {
    performRollingBackup({ db, dataDir, tag: 'auto' });
  } catch {}

  // 4. Daily rolling backup scheduler (every 6h check)
  const backupTimer = setInterval(() => {
    try {
      performRollingBackup({ db, dataDir, tag: 'auto' });
    } catch {}
  }, 6 * 3600 * 1000);
  if (typeof backupTimer.unref === 'function') backupTimer.unref();

  // Long-lived connection: full pass once at boot, then the cheap form periodically.
  runSqliteOptimize(db, { full: true });
  const optimizeTimer = setInterval(() => runSqliteOptimize(db), OPTIMIZE_INTERVAL_MS);
  if (typeof optimizeTimer.unref === 'function') optimizeTimer.unref();

  return { backupTimer, optimizeTimer };
}

export function getInfraReadinessReport({ db, dataDir }) {
  let journalMode = infraState.walMode;
  let sqliteOk = false;
  let ftsReady = false;
  try {
    journalMode = db.prepare('PRAGMA journal_mode').get()?.journal_mode || journalMode;
    const qc = db.prepare('PRAGMA quick_check').get();
    sqliteOk = qc?.quick_check === 'ok';
    const ftsCnt = db.prepare("SELECT COUNT(*) as c FROM sqlite_master WHERE type='table' AND name IN ('messages_fts', 'fts_docs', 'fts_tasks', 'fts_emails')").get()?.c || 0;
    ftsReady = ftsCnt >= 4;
  } catch {}

  const turnUrl =
    db.prepare("SELECT value FROM bot_settings WHERE key = 'platform-global:rtc_turn_url'").get()?.value ||
    process.env.EKOFLOW_TURN_URL ||
    '';
  const oauthRows = db
    .prepare("SELECT provider, enabled, client_id, client_secret_enc FROM mail_oauth_apps WHERE org_id IN ('platform-global', 'org-ekotech')")
    .all();
  const googleOAuthReady =
    oauthRows.some((r) => r.provider === 'google' && r.enabled && r.client_id && r.client_secret_enc) ||
    Boolean(process.env.GOOGLE_MAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID);
  const microsoftOAuthReady =
    oauthRows.some((r) => r.provider === 'microsoft' && r.enabled && r.client_id && r.client_secret_enc) ||
    Boolean(process.env.MICROSOFT_MAIL_CLIENT_ID);

  const backupsDir = path.join(dataDir, 'backups');
  let backupFiles = [];
  try {
    if (fs.existsSync(backupsDir)) {
      backupFiles = fs
        .readdirSync(backupsDir)
        .filter((f) => f.endsWith('.db'))
        .sort()
        .reverse()
        .map((f) => {
          const st = fs.statSync(path.join(backupsDir, f));
          return { name: f, bytes: st.size, updated_at: st.mtime.toISOString() };
        });
    }
  } catch {}

  const orgCount = db.prepare('SELECT COUNT(*) as c FROM organizations').get()?.c || 0;
  const linkCount = db.prepare('SELECT COUNT(*) as c FROM entity_links').get()?.c || 0;

  return {
    ok: sqliteOk && ftsReady,
    uptime_seconds: Math.round(process.uptime()),
    started_at: infraState.startedAt,
    checks: {
      sqlite_wal: { ready: sqliteOk && String(journalMode).toLowerCase() === 'wal', mode: journalMode },
      fts5_vietnamese_search: { ready: ftsReady },
      web_push_vapid: { ready: infraState.vapidReady },
      auto_backup_7d: {
        ready: backupFiles.length > 0 || Boolean(infraState.lastBackupAt),
        count: backupFiles.length,
        latest: backupFiles[0] || null,
      },
      sqlite_optimize: {
        ready: Boolean(infraState.lastOptimizeAt) && !infraState.optimizeError,
        runs: infraState.optimizeRuns,
        last_run_at: infraState.lastOptimizeAt,
        interval_hours: OPTIMIZE_INTERVAL_MS / 3600000,
        error: infraState.optimizeError,
      },
      reminder_scheduler: {
        ready: true,
        ticks: infraState.reminderTicks,
        last_run_at: infraState.lastReminderRunAt,
      },
      webrtc_calls: {
        ready: true,
        mode: turnUrl ? 'turn_plus_stun' : 'built_in_stun_ready',
        turn_configured: Boolean(turnUrl),
      },
      oauth_mail_1click: {
        google_ready: googleOAuthReady,
        microsoft_ready: microsoftOAuthReady,
      },
    },
    counts: {
      organizations: orgCount,
      entity_links: linkCount,
    },
    backups: backupFiles.slice(0, 7),
  };
}

export function registerGracefulShutdown({ server, opsServer = null, db, intervals = [], beforeClose = [], timeoutMs = 8000 }) {
  let shuttingDown = false;
  function finish(code) {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {}
    try {
      db.close();
    } catch {}
    process.exit(code);
  }
  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const t of intervals) {
      try {
        if (t) clearInterval(t);
      } catch {}
    }
    // Save live edits and tell connected apps first, while the database is still open.
    for (const fn of beforeClose) {
      try {
        fn();
      } catch {}
    }
    const hardStop = setTimeout(() => finish(0), timeoutMs);
    hardStop.unref?.();
    let pending = 0;
    const done = () => {
      pending -= 1;
      if (pending <= 0) {
        clearTimeout(hardStop);
        finish(0);
      }
    };
    for (const srv of [server, opsServer]) {
      if (!srv || typeof srv.close !== 'function') continue;
      pending += 1;
      try {
        srv.close(done);
        // Idle keep-alive connections would otherwise hold the server open.
        srv.closeIdleConnections?.();
      } catch {
        done();
      }
    }
    if (pending === 0) {
      clearTimeout(hardStop);
      finish(0);
    }
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
