import { v4 as uuid } from 'uuid';

/**
 * Call invitations, so a call that nobody picked up becomes a missed call with a history entry.
 * status: ringing -> answered | declined | missed
 */
export const CALL_RING_MS = 45_000;

export function ensureCallInvitesTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS call_invites (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL DEFAULT 'org-ekotech',
      huddle_id TEXT NOT NULL,
      channel_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      caller_id TEXT NOT NULL,
      callee_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ringing',
      created_at TEXT NOT NULL,
      responded_at TEXT,
      seen_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_call_invites_callee ON call_invites(callee_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_call_invites_caller ON call_invites(caller_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_call_invites_huddle ON call_invites(huddle_id, status);
  `);
}

/** One ringing invite per callee and call; ringing again refreshes the time. */
export function recordCallInvite(db, { orgId, huddleId, channelId, title, callerId, calleeId, now = new Date().toISOString() }) {
  const existing = db
    .prepare("SELECT id FROM call_invites WHERE huddle_id = ? AND callee_id = ? AND status = 'ringing'")
    .get(huddleId, calleeId);
  if (existing) {
    db.prepare('UPDATE call_invites SET created_at = ?, caller_id = ? WHERE id = ?').run(now, callerId, existing.id);
    return existing.id;
  }
  const id = `cin-${uuid().slice(0, 12)}`;
  db.prepare(
    `INSERT INTO call_invites (id, org_id, huddle_id, channel_id, title, caller_id, callee_id, status, created_at)
     VALUES (?,?,?,?,?,?,?, 'ringing', ?)`,
  ).run(id, orgId || 'org-ekotech', huddleId, channelId || null, String(title || ''), callerId, calleeId, now);
  return id;
}

function respond(db, huddleId, userId, status, now) {
  return db
    .prepare("UPDATE call_invites SET status = ?, responded_at = ? WHERE huddle_id = ? AND callee_id = ? AND status = 'ringing'")
    .run(status, now, huddleId, userId).changes;
}

export function markCallAnswered(db, huddleId, userId, now = new Date().toISOString()) {
  return respond(db, huddleId, userId, 'answered', now);
}

export function markCallDeclined(db, huddleId, userId, now = new Date().toISOString()) {
  return respond(db, huddleId, userId, 'declined', now);
}

/**
 * Turn ringing invites into missed calls: those of a finished call (huddleId given, or the
 * call is no longer active) and those that rang longer than ringMs. Returns the rows changed.
 */
export function finalizeMissedCalls(db, { huddleId = null, nowMs = Date.now(), ringMs = CALL_RING_MS } = {}) {
  const cutoff = new Date(nowMs - ringMs).toISOString();
  const rows = huddleId
    ? db.prepare("SELECT * FROM call_invites WHERE status = 'ringing' AND huddle_id = ?").all(huddleId)
    : db
        .prepare(
          `SELECT ci.* FROM call_invites ci LEFT JOIN huddles h ON h.id = ci.huddle_id
           WHERE ci.status = 'ringing' AND (ci.created_at <= ? OR h.id IS NULL OR h.active = 0)`,
        )
        .all(cutoff);
  if (!rows.length) return [];
  const nowIso = new Date(nowMs).toISOString();
  const upd = db.prepare("UPDATE call_invites SET status = 'missed', responded_at = ? WHERE id = ? AND status = 'ringing'");
  const changed = [];
  for (const r of rows) {
    if (upd.run(nowIso, r.id).changes) changed.push({ ...r, status: 'missed', responded_at: nowIso });
  }
  return changed;
}

/**
 * History for one user: every call they placed (one row per call, with how each person answered)
 * and every call they were rung for.
 */
export function listCallHistory(db, userId, { orgId = null, limit = 50, before = null } = {}) {
  const lim = Math.max(1, Math.min(200, Number(limit) || 50));
  const params = [userId, userId];
  let where = '(ci.callee_id = ? OR ci.caller_id = ?)';
  if (orgId) {
    where += " AND COALESCE(ci.org_id, 'org-ekotech') = ?";
    params.push(orgId);
  }
  if (before) {
    where += ' AND ci.created_at < ?';
    params.push(String(before));
  }
  const rows = db
    .prepare(
      `SELECT ci.*, h.started_at AS call_started_at, h.ended_at AS call_ended_at, h.duration_text, h.active AS call_active
       FROM call_invites ci LEFT JOIN huddles h ON h.id = ci.huddle_id
       WHERE ${where}
       ORDER BY ci.created_at DESC LIMIT ?`,
    )
    .all(...params, lim * 6);

  const userCache = new Map();
  const userInfo = (id) => {
    if (!userCache.has(id)) {
      const u = db.prepare('SELECT id, name, avatar_initials, avatar_color FROM users WHERE id = ?').get(id);
      userCache.set(id, u ? { id: u.id, name: u.name, avatar_initials: u.avatar_initials, avatar_color: u.avatar_color } : { id, name: id });
    }
    return userCache.get(id);
  };

  const items = [];
  const outgoing = new Map();
  for (const r of rows) {
    const base = {
      huddle_id: r.huddle_id,
      channel_id: r.channel_id,
      title: r.title,
      created_at: r.created_at,
      started_at: r.call_started_at || r.created_at,
      ended_at: r.call_ended_at || null,
      duration_text: r.duration_text || '',
      call_active: Boolean(r.call_active),
    };
    if (r.callee_id === userId) {
      items.push({
        ...base,
        id: r.id,
        direction: 'incoming',
        status: r.status,
        peer: userInfo(r.caller_id),
        seen: Boolean(r.seen_at),
      });
    } else {
      let item = outgoing.get(r.huddle_id);
      if (!item) {
        item = { ...base, id: `out-${r.huddle_id}`, direction: 'outgoing', status: 'missed', peers: [] };
        outgoing.set(r.huddle_id, item);
        items.push(item);
      }
      item.peers.push({ ...userInfo(r.callee_id), status: r.status });
      if (r.created_at < item.created_at) item.created_at = r.created_at;
    }
  }
  for (const item of outgoing.values()) {
    const statuses = item.peers.map((p) => p.status);
    if (statuses.includes('answered')) item.status = 'answered';
    else if (statuses.includes('ringing')) item.status = 'ringing';
    else if (statuses.every((s) => s === 'declined')) item.status = 'declined';
    else item.status = 'missed';
    item.peer = item.peers[0] || null;
  }
  items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return items.slice(0, lim);
}

export function countUnseenMissedCalls(db, userId, orgId = null) {
  const row = orgId
    ? db
        .prepare(
          "SELECT COUNT(*) AS c FROM call_invites WHERE callee_id = ? AND status = 'missed' AND seen_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ?",
        )
        .get(userId, orgId)
    : db.prepare("SELECT COUNT(*) AS c FROM call_invites WHERE callee_id = ? AND status = 'missed' AND seen_at IS NULL").get(userId);
  return Number(row?.c || 0);
}

export function markMissedCallsSeen(db, userId, now = new Date().toISOString()) {
  return db
    .prepare("UPDATE call_invites SET seen_at = ? WHERE callee_id = ? AND status = 'missed' AND seen_at IS NULL")
    .run(now, userId).changes;
}
