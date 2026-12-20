import fs from 'node:fs';
import path from 'node:path';

// Chat files whose messages are gone (deleted, auto-deleted, recalled, or a send that was
// never finished) keep taking disk space and company quota. This removes them after a grace
// period. Only files sent into a chat (files.channel_id set) are considered: those can only be
// opened through a message, so once no message, scheduled message or draft points at them,
// nobody can reach them any more. Attendance photos, moments and other uploads without a
// channel are never touched. Set EKOFLOW_DISABLE_ORPHAN_FILE_SWEEP=1 to switch it off.

export const DEFAULT_ORPHAN_GRACE_MS = 7 * 86400_000;
const BATCH = 500;
const UPLOAD_REF = /\/uploads\/([A-Za-z0-9._-]+)/g;

export function orphanSweepDisabled() {
  return process.env.EKOFLOW_DISABLE_ORPHAN_FILE_SWEEP === '1';
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

// Every stored file name still referenced by a chat message (forwarded copies included), a
// scheduled message or a draft. One pass over the rows that mention /uploads/ at all.
function collectReferencedUploads(db) {
  const refs = new Set();
  const sources = [
    ['messages', 'attachments_json'],
    ['messages', 'content'],
    ['scheduled_messages', 'content'],
    ['message_drafts', 'content'],
  ];
  for (const [table, column] of sources) {
    if (!tableExists(db, table)) continue;
    let rows;
    try {
      rows = db.prepare(`SELECT ${column} AS v FROM ${table} WHERE instr(${column}, '/uploads/') > 0`).iterate();
    } catch {
      continue;
    }
    for (const row of rows) {
      const text = String(row.v || '');
      for (const m of text.matchAll(UPLOAD_REF)) refs.add(m[1]);
    }
  }
  return refs;
}

function removeUpload(uploadsDir, name) {
  if (!name || name !== path.basename(name)) return;
  try {
    fs.unlinkSync(path.join(uploadsDir, name));
  } catch {
    /* already gone */
  }
}

/**
 * Deletes chat files older than graceMs that no message points at any more: the file on disk,
 * its preview image, its channel grants and its row (so it stops counting against quota).
 * Returns { removed, freed_bytes }.
 */
export function sweepOrphanChatFiles(db, { uploadsDir, nowMs = Date.now(), graceMs = DEFAULT_ORPHAN_GRACE_MS } = {}) {
  if (!uploadsDir || !tableExists(db, 'files')) return { removed: 0, freed_bytes: 0 };
  const cutoff = new Date(nowMs - Math.max(0, graceMs)).toISOString();
  const candidates = db
    .prepare(
      `SELECT id, stored_name, thumb_name, size_bytes FROM files
       WHERE channel_id IS NOT NULL AND created_at < ?
       ORDER BY created_at ASC`,
    )
    .all(cutoff);
  if (!candidates.length) return { removed: 0, freed_bytes: 0 };
  const refs = collectReferencedUploads(db);
  const orphans = candidates.filter((f) => !refs.has(f.stored_name) && !(f.thumb_name && refs.has(f.thumb_name)));
  const hasGrants = tableExists(db, 'file_channel_grants');
  const delFile = db.prepare('DELETE FROM files WHERE id = ?');
  const delGrants = hasGrants ? db.prepare('DELETE FROM file_channel_grants WHERE stored_name = ?') : null;
  let removed = 0;
  let freed = 0;
  for (let i = 0; i < orphans.length; i += BATCH) {
    const batch = orphans.slice(i, i + BATCH);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const f of batch) {
        delFile.run(f.id);
        delGrants?.run(f.stored_name);
      }
      db.exec('COMMIT');
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {}
      continue;
    }
    // Files leave the disk only after their rows are gone, so a failed batch never leaves a
    // row pointing at a missing file.
    for (const f of batch) {
      removeUpload(uploadsDir, f.stored_name);
      removeUpload(uploadsDir, f.thumb_name);
      removed += 1;
      freed += Number(f.size_bytes) || 0;
    }
  }
  return { removed, freed_bytes: freed };
}

export function startOrphanChatFileSweep(db, { uploadsDir, everyMs, graceMs, firstDelayMs, log = console } = {}) {
  if (orphanSweepDisabled()) return null;
  const run = () => {
    try {
      const r = sweepOrphanChatFiles(db, { uploadsDir, graceMs });
      if (r.removed) log?.log?.(`[files] removed ${r.removed} orphan chat files (${r.freed_bytes} bytes)`);
    } catch (err) {
      log?.error?.('[files] orphan sweep failed', err?.message || err);
    }
  };
  const first = setTimeout(run, Math.max(0, firstDelayMs ?? 5 * 60_000));
  first.unref?.();
  const timer = setInterval(run, Math.max(1000, everyMs || 86400_000));
  timer.unref?.();
  return { first, timer };
}
