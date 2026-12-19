// Disappearing messages: a chat can delete its messages once they are a day, a week or a
// month old. Pinned messages stay, and so does a message whose thread is still active.

export const AUTO_DELETE_CHOICES = new Set([0, 86400, 7 * 86400, 30 * 86400]);
const PER_CHANNEL_BATCH = 500;

export function runAutoDeleteMessages({ db, broadcast, nowMs = Date.now() }) {
  const channels = db
    .prepare('SELECT id, org_id, auto_delete_seconds FROM channels WHERE COALESCE(auto_delete_seconds, 0) > 0')
    .all();
  let removed = 0;
  const cleanup = [
    db.prepare('DELETE FROM message_edit_history WHERE message_id = ?'),
    db.prepare('DELETE FROM saved_messages WHERE message_id = ?'),
    db.prepare('DELETE FROM message_reads WHERE message_id = ?'),
  ];
  const del = db.prepare('DELETE FROM messages WHERE id = ?');
  for (const ch of channels) {
    const cutoff = new Date(nowMs - Number(ch.auto_delete_seconds) * 1000).toISOString();
    const ids = db
      .prepare(
        `SELECT m.id FROM messages m
         WHERE m.channel_id = ? AND m.created_at < ? AND COALESCE(m.is_pinned, 0) = 0
           AND NOT EXISTS (
             SELECT 1 FROM messages r WHERE r.thread_root_id = m.id AND r.created_at >= ?
           )
         ORDER BY m.created_at ASC LIMIT ${PER_CHANNEL_BATCH}`,
      )
      .all(ch.id, cutoff, cutoff)
      .map((r) => r.id);
    if (!ids.length) continue;
    db.exec('BEGIN');
    try {
      for (const id of ids) {
        del.run(id);
        for (const stmt of cleanup) {
          try {
            stmt.run(id);
          } catch {
            /* table may be missing on old databases */
          }
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      continue;
    }
    removed += ids.length;
    broadcast?.('message:expired', { channel_id: ch.id, ids }, null, { orgId: ch.org_id || 'org-ekotech' });
  }
  return { removed };
}

export function describeAutoDelete(seconds) {
  const s = Number(seconds) || 0;
  if (!s) return 'tắt';
  if (s % 86400 === 0) return `${s / 86400} ngày`;
  return `${Math.round(s / 3600)} giờ`;
}
