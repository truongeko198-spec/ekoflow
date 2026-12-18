// Removes data that has no further use, so the database (and the server's disk) does not keep
// growing: expired sign-ins and one-time codes, old read notifications, delivery logs.
// Messages, files, tasks, documents and the audit log are never touched here.
// Set EKOFLOW_DISABLE_DATA_RETENTION=1 to switch it off.

const DAY_MS = 86400_000;
const BATCH = 2000;

export const RETENTION_RULES = [
  // Sign-ins that have expired cannot be used again.
  { table: 'sessions', where: 'expires_at < ?', days: 1 },
  { table: 'qr_login_challenges', where: 'expires_at < ?', days: 1 },
  { table: 'email_otps', where: 'expires_at < ?', days: 1 },
  // Read notifications after 90 days; anything after a year.
  { table: 'notifications', where: 'is_read = 1 AND created_at < ?', days: 90 },
  { table: 'notifications', where: 'created_at < ?', days: 365 },
  // Delivery and run logs only help with recent problems.
  { table: 'webhook_deliveries', where: 'delivered_at < ?', days: 30 },
  { table: 'base_automation_logs', where: 'created_at < ?', days: 90 },
  { table: 'mesh_repair_logs', where: 'created_at < ?', days: 90 },
  { table: 'mail_outbox', where: "status = 'sent' AND updated_at < ?", days: 30 },
];

export function retentionDisabled() {
  return process.env.EKOFLOW_DISABLE_DATA_RETENTION === '1';
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

/**
 * Runs every rule once, in small batches so chat writes are never blocked for long.
 * Returns { removed: { table: count }, total }.
 */
export function runDataRetention(db, { nowMs = Date.now(), log = null } = {}) {
  const removed = {};
  let total = 0;
  for (const rule of RETENTION_RULES) {
    if (!tableExists(db, rule.table)) continue;
    const cutoff = new Date(nowMs - rule.days * DAY_MS).toISOString();
    const stmt = db.prepare(
      `DELETE FROM ${rule.table} WHERE rowid IN (SELECT rowid FROM ${rule.table} WHERE ${rule.where} LIMIT ${BATCH})`,
    );
    let count = 0;
    for (let i = 0; i < 500; i++) {
      let changes = 0;
      try {
        changes = Number(stmt.run(cutoff).changes || 0);
      } catch (err) {
        log?.(`[retention] ${rule.table}: ${err?.message || err}`);
        break;
      }
      count += changes;
      if (changes < BATCH) break;
    }
    if (count) {
      removed[rule.table] = (removed[rule.table] || 0) + count;
      total += count;
    }
  }
  try {
    db.exec('PRAGMA optimize');
    if (total > 0) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {}
  if (total && log) log(`[retention] removed ${total} old rows: ${JSON.stringify(removed)}`);
  return { removed, total };
}

/** Runs shortly after start, then every six hours. */
export function startDataRetention(db, { log = console.log, firstDelayMs = 60_000, everyMs = 6 * 3600_000 } = {}) {
  if (retentionDisabled()) return () => {};
  const run = () => {
    try {
      runDataRetention(db, { log });
    } catch (err) {
      log?.(`[retention] failed: ${err?.message || err}`);
    }
  };
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
