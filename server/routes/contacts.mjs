import express from 'express';
import { v4 as uuid } from 'uuid';
import { normalizePhoneNumber } from '../db.mjs';
import { requireAuth, writeAudit } from '../auth.mjs';

// Friend requests / contacts, inside and outside the company.
// People are found only by an exact email address or phone number, never by
// browsing. Lookups and requests are rate limited, and someone who turned off
// discovery, or who blocked the requester, looks exactly like "no match".

export const CONTACT_LIMITS = {
  lookupPerHour: 20,
  requestsPerDay: 30,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function shareAnyOrg(db, a, b) {
  if (!a || !b) return false;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM organization_members m1
         JOIN organization_members m2 ON m1.org_id = m2.org_id
         WHERE m1.user_id = ? AND m2.user_id = ? LIMIT 1`,
      )
      .get(a, b),
  );
}

export function areContacts(db, a, b) {
  return Boolean(db.prepare('SELECT 1 FROM user_contacts WHERE user_id = ? AND contact_user_id = ?').get(a, b));
}

export function isBlockedEither(db, a, b) {
  return Boolean(
    db
      .prepare(
        'SELECT 1 FROM user_blocks WHERE (user_id = ? AND blocked_user_id = ?) OR (user_id = ? AND blocked_user_id = ?) LIMIT 1',
      )
      .get(a, b, b, a),
  );
}

function hasBlocked(db, blocker, target) {
  return Boolean(db.prepare('SELECT 1 FROM user_blocks WHERE user_id = ? AND blocked_user_id = ?').get(blocker, target));
}

// A user whose every company membership is the guest role can only connect
// with people in the companies they were invited to.
export function isGuestOnly(db, userId) {
  const rows = db.prepare('SELECT role_key FROM organization_members WHERE user_id = ?').all(userId);
  if (rows.length === 0) {
    const u = db.prepare('SELECT role_key FROM users WHERE id = ?').get(userId);
    return u?.role_key === 'guest';
  }
  return rows.every((r) => r.role_key === 'guest');
}

function countRecent(db, userId, kind, sinceMs) {
  const since = new Date(Date.now() - sinceMs).toISOString();
  return Number(
    db.prepare('SELECT COUNT(*) AS c FROM contact_rate_events WHERE user_id = ? AND kind = ? AND created_at >= ?').get(userId, kind, since)
      ?.c || 0,
  );
}

function recordRate(db, userId, kind) {
  db.prepare('INSERT INTO contact_rate_events (user_id, kind, created_at) VALUES (?,?,?)').run(userId, kind, new Date().toISOString());
  // Keep the table small.
  db.prepare('DELETE FROM contact_rate_events WHERE created_at < ?').run(new Date(Date.now() - 3 * 86400_000).toISOString());
}

function publicCard(db, viewerId, u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    avatar_initials: u.avatar_initials,
    avatar_color: u.avatar_color,
    vibe_emoji: u.vibe_emoji,
    same_org: shareAnyOrg(db, viewerId, u.id),
    relationship: relationshipOf(db, viewerId, u.id),
  };
}

function relationshipOf(db, viewerId, otherId) {
  if (areContacts(db, viewerId, otherId)) return 'contact';
  if (hasBlocked(db, viewerId, otherId)) return 'blocked';
  const out = db
    .prepare("SELECT 1 FROM contact_requests WHERE from_user_id = ? AND to_user_id = ? AND status IN ('pending', 'declined')")
    .get(viewerId, otherId);
  if (out) return 'pending_out';
  const inc = db
    .prepare("SELECT 1 FROM contact_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' AND suppressed = 0")
    .get(otherId, viewerId);
  if (inc) return 'pending_in';
  return 'none';
}

export function parseContactQuery(raw) {
  const q = String(raw || '').trim();
  if (!q || q.length > 254) return null;
  if (q.includes('@')) {
    const email = q.toLowerCase();
    return EMAIL_RE.test(email) ? { kind: 'email', value: email } : null;
  }
  const phone = normalizePhoneNumber(q);
  return phone ? { kind: 'phone', value: phone } : null;
}

// Exact match only. Returns the user row, or null when there is no single,
// discoverable, active account for that address.
function findDiscoverable(db, viewerId, parsed) {
  if (!parsed) return null;
  let rows;
  if (parsed.kind === 'email') {
    rows = db
      .prepare("SELECT * FROM users WHERE lower(email) = ? AND COALESCE(active, 1) = 1 AND id != 'u-ekobot'")
      .all(parsed.value);
  } else {
    rows = db
      .prepare("SELECT * FROM users WHERE phone_normalized = ? AND COALESCE(active, 1) = 1 AND id != 'u-ekobot'")
      .all(parsed.value);
  }
  if (rows.length !== 1) return null;
  const u = rows[0];
  if (u.id === viewerId) return u;
  const flag = parsed.kind === 'email' ? u.discover_by_email : u.discover_by_phone;
  // Colleagues can always find each other; strangers only when discovery is on.
  if (!Number(flag ?? 1) && !shareAnyOrg(db, viewerId, u.id)) return null;
  if (hasBlocked(db, u.id, viewerId)) return null;
  return u;
}

function serializeRequest(db, viewerId, row) {
  const otherId = row.from_user_id === viewerId ? row.to_user_id : row.from_user_id;
  const other = db.prepare('SELECT * FROM users WHERE id = ?').get(otherId);
  return {
    id: row.id,
    direction: row.from_user_id === viewerId ? 'outgoing' : 'incoming',
    // A sender never learns that their request was declined.
    status: row.from_user_id === viewerId && row.status === 'declined' ? 'pending' : row.status,
    message: row.message || '',
    created_at: row.created_at,
    responded_at: row.responded_at || null,
    user: publicCard(db, viewerId, other),
  };
}

function addContactPair(db, a, b) {
  const now = new Date().toISOString();
  const ins = db.prepare('INSERT OR IGNORE INTO user_contacts (user_id, contact_user_id, created_at) VALUES (?,?,?)');
  ins.run(a, b, now);
  ins.run(b, a, now);
}

export function createContactsRouter({ db, broadcast, createNotification }) {
  const router = express.Router();

  function notifyUser(userId, payload) {
    try {
      broadcast('contacts:changed', { user_id: userId, ...payload }, null, { userId });
    } catch {
      /* realtime is best effort */
    }
  }

  router.get('/contacts', requireAuth, (req, res) => {
    const me = req.user.id;
    const contacts = db
      .prepare(
        `SELECT u.*, c.created_at AS connected_at FROM user_contacts c
         JOIN users u ON u.id = c.contact_user_id
         WHERE c.user_id = ? ORDER BY u.name COLLATE NOCASE ASC`,
      )
      .all(me)
      .map((u) => ({ ...publicCard(db, me, u), connected_at: u.connected_at }));
    const incoming = db
      .prepare("SELECT * FROM contact_requests WHERE to_user_id = ? AND status = 'pending' AND suppressed = 0 ORDER BY created_at DESC LIMIT 100")
      .all(me)
      .map((r) => serializeRequest(db, me, r));
    const outgoing = db
      .prepare("SELECT * FROM contact_requests WHERE from_user_id = ? AND status IN ('pending', 'declined') ORDER BY created_at DESC LIMIT 100")
      .all(me)
      .map((r) => serializeRequest(db, me, r));
    const blocked = db
      .prepare(
        `SELECT u.* FROM user_blocks b JOIN users u ON u.id = b.blocked_user_id
         WHERE b.user_id = ? ORDER BY b.created_at DESC LIMIT 200`,
      )
      .all(me)
      .map((u) => publicCard(db, me, u));
    const self = db.prepare('SELECT discover_by_email, discover_by_phone, phone FROM users WHERE id = ?').get(me) || {};
    res.json({
      contacts,
      incoming,
      outgoing,
      blocked,
      settings: {
        discover_by_email: Boolean(Number(self.discover_by_email ?? 1)),
        discover_by_phone: Boolean(Number(self.discover_by_phone ?? 1)),
        has_phone: Boolean(String(self.phone || '').trim()),
      },
      limits: CONTACT_LIMITS,
    });
  });

  router.patch('/contacts/settings', requireAuth, (req, res) => {
    const b = req.body || {};
    const cur = db.prepare('SELECT discover_by_email, discover_by_phone FROM users WHERE id = ?').get(req.user.id) || {};
    const byEmail = b.discover_by_email !== undefined ? (b.discover_by_email ? 1 : 0) : Number(cur.discover_by_email ?? 1);
    const byPhone = b.discover_by_phone !== undefined ? (b.discover_by_phone ? 1 : 0) : Number(cur.discover_by_phone ?? 1);
    db.prepare('UPDATE users SET discover_by_email = ?, discover_by_phone = ? WHERE id = ?').run(byEmail, byPhone, req.user.id);
    res.json({ discover_by_email: Boolean(byEmail), discover_by_phone: Boolean(byPhone) });
  });

  router.post('/contacts/lookup', requireAuth, (req, res) => {
    const me = req.user.id;
    const parsed = parseContactQuery(req.body?.query);
    if (!parsed) {
      return res.status(400).json({ error: 'Nhập đúng địa chỉ email hoặc số điện thoại', code: 'CONTACT_QUERY_INVALID' });
    }
    if (countRecent(db, me, 'lookup', 3600_000) >= CONTACT_LIMITS.lookupPerHour) {
      return res.status(429).json({ error: 'Bạn đã tìm quá nhiều lần, hãy thử lại sau ít phút', code: 'CONTACT_RATE_LIMITED' });
    }
    recordRate(db, me, 'lookup');
    const u = findDiscoverable(db, me, parsed);
    if (!u) return res.json({ match: null });
    if (u.id === me) return res.json({ match: null, self: true });
    if (isGuestOnly(db, me) && !shareAnyOrg(db, me, u.id)) return res.json({ match: null });
    res.json({ match: publicCard(db, me, u) });
  });

  router.post('/contacts/requests', requireAuth, (req, res) => {
    const me = req.user.id;
    const message = String(req.body?.message || '').trim().slice(0, 200);
    let target = null;
    if (req.body?.user_id) {
      // By id only for colleagues (or someone whose request is waiting for me):
      // strangers must be reached by exact email or phone.
      const candidate = db.prepare("SELECT * FROM users WHERE id = ? AND COALESCE(active, 1) = 1 AND id != 'u-ekobot'").get(String(req.body.user_id));
      const waitingForMe =
        candidate &&
        db
          .prepare("SELECT 1 FROM contact_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending'")
          .get(candidate.id, me);
      if (candidate && (shareAnyOrg(db, me, candidate.id) || waitingForMe)) target = candidate;
      if (!target) return res.status(404).json({ error: 'Không tìm thấy người này', code: 'CONTACT_NOT_FOUND' });
    } else {
      const parsed = parseContactQuery(req.body?.query);
      if (!parsed) {
        return res.status(400).json({ error: 'Nhập đúng địa chỉ email hoặc số điện thoại', code: 'CONTACT_QUERY_INVALID' });
      }
      if (countRecent(db, me, 'lookup', 3600_000) >= CONTACT_LIMITS.lookupPerHour) {
        return res.status(429).json({ error: 'Bạn đã tìm quá nhiều lần, hãy thử lại sau ít phút', code: 'CONTACT_RATE_LIMITED' });
      }
      recordRate(db, me, 'lookup');
      target = findDiscoverable(db, me, parsed);
      if (!target) return res.status(404).json({ error: 'Không tìm thấy người này', code: 'CONTACT_NOT_FOUND' });
    }
    if (target.id === me) return res.status(400).json({ error: 'Không thể kết bạn với chính mình', code: 'CONTACT_SELF' });
    if (isGuestOnly(db, me) && !shareAnyOrg(db, me, target.id)) {
      return res.status(403).json({ error: 'Tài khoản khách chỉ kết bạn được với người trong công ty đã mời mình', code: 'CONTACT_GUEST_LIMITED' });
    }
    if (areContacts(db, me, target.id)) {
      return res.status(409).json({ error: 'Hai bạn đã là bạn bè', code: 'CONTACT_ALREADY' });
    }
    if (hasBlocked(db, me, target.id)) {
      return res.status(409).json({ error: 'Bạn đang chặn người này, hãy bỏ chặn trước', code: 'CONTACT_YOU_BLOCKED' });
    }

    const now = new Date().toISOString();
    // They already asked me: accept straight away.
    const reverse = db
      .prepare("SELECT * FROM contact_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' AND suppressed = 0")
      .get(target.id, me);
    if (reverse) {
      db.prepare("UPDATE contact_requests SET status = 'accepted', responded_at = ? WHERE id = ?").run(now, reverse.id);
      addContactPair(db, me, target.id);
      notifyUser(target.id, { kind: 'accepted', request_id: reverse.id });
      createNotification?.(db, broadcast, {
        user_id: target.id,
        type: 'contact',
        title: `${req.user.name} đã đồng ý kết bạn`,
        target_tab: 'chat',
        target_type: 'contact',
        target_id: me,
      });
      return res.status(200).json({ status: 'accepted', request: serializeRequest(db, me, db.prepare('SELECT * FROM contact_requests WHERE id = ?').get(reverse.id)) });
    }

    const existing = db
      .prepare("SELECT * FROM contact_requests WHERE from_user_id = ? AND to_user_id = ? AND status IN ('pending', 'declined')")
      .get(me, target.id);
    if (existing) return res.status(200).json({ status: 'pending', request: serializeRequest(db, me, existing) });

    if (countRecent(db, me, 'request', 86400_000) >= CONTACT_LIMITS.requestsPerDay) {
      return res.status(429).json({ error: 'Hôm nay bạn đã gửi quá nhiều lời mời kết bạn', code: 'CONTACT_RATE_LIMITED' });
    }
    recordRate(db, me, 'request');

    // If they blocked me, keep the request on my side only so nothing reveals the block.
    const suppressed = hasBlocked(db, target.id, me) ? 1 : 0;
    const id = `creq-${uuid().slice(0, 10)}`;
    db.prepare(
      'INSERT INTO contact_requests (id, from_user_id, to_user_id, status, message, suppressed, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(id, me, target.id, 'pending', message, suppressed, now);
    writeAudit(db, {
      actor_id: me,
      org_id: null,
      action: 'contact.request',
      target_type: 'user',
      target_id: target.id,
      detail: { request_id: id },
    });
    if (!suppressed) {
      notifyUser(target.id, { kind: 'request', request_id: id });
      createNotification?.(db, broadcast, {
        user_id: target.id,
        type: 'contact',
        title: `${req.user.name} muốn kết bạn với bạn`,
        body: message,
        target_tab: 'chat',
        target_type: 'contact_request',
        target_id: id,
      });
    }
    res.status(201).json({ status: 'pending', request: serializeRequest(db, me, db.prepare('SELECT * FROM contact_requests WHERE id = ?').get(id)) });
  });

  function loadIncoming(req, res) {
    const row = db.prepare('SELECT * FROM contact_requests WHERE id = ?').get(req.params.id);
    if (!row || row.to_user_id !== req.user.id || row.suppressed) {
      res.status(404).json({ error: 'Không tìm thấy lời mời', code: 'CONTACT_REQUEST_NOT_FOUND' });
      return null;
    }
    if (row.status !== 'pending') {
      res.status(409).json({ error: 'Lời mời này đã được xử lý', code: 'CONTACT_REQUEST_CLOSED' });
      return null;
    }
    return row;
  }

  router.post('/contacts/requests/:id/accept', requireAuth, (req, res) => {
    const row = loadIncoming(req, res);
    if (!row) return;
    const now = new Date().toISOString();
    db.prepare("UPDATE contact_requests SET status = 'accepted', responded_at = ? WHERE id = ?").run(now, row.id);
    addContactPair(db, row.from_user_id, row.to_user_id);
    notifyUser(row.from_user_id, { kind: 'accepted', request_id: row.id });
    createNotification?.(db, broadcast, {
      user_id: row.from_user_id,
      type: 'contact',
      title: `${req.user.name} đã đồng ý kết bạn`,
      target_tab: 'chat',
      target_type: 'contact',
      target_id: req.user.id,
    });
    res.json({ status: 'accepted', request: serializeRequest(db, req.user.id, db.prepare('SELECT * FROM contact_requests WHERE id = ?').get(row.id)) });
  });

  router.post('/contacts/requests/:id/decline', requireAuth, (req, res) => {
    const row = loadIncoming(req, res);
    if (!row) return;
    // The sender isn't told: their request just stays unanswered on their side
    // until they cancel it.
    db.prepare("UPDATE contact_requests SET status = 'declined', responded_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    res.json({ status: 'declined' });
  });

  router.delete('/contacts/requests/:id', requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM contact_requests WHERE id = ?').get(req.params.id);
    if (!row || row.from_user_id !== req.user.id) {
      return res.status(404).json({ error: 'Không tìm thấy lời mời', code: 'CONTACT_REQUEST_NOT_FOUND' });
    }
    if (row.status === 'pending' || row.status === 'declined') {
      db.prepare("UPDATE contact_requests SET status = 'cancelled', responded_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
      if (!row.suppressed) notifyUser(row.to_user_id, { kind: 'cancelled', request_id: row.id });
    }
    res.json({ status: 'cancelled' });
  });

  router.delete('/contacts/:userId', requireAuth, (req, res) => {
    const other = String(req.params.userId);
    db.prepare('DELETE FROM user_contacts WHERE (user_id = ? AND contact_user_id = ?) OR (user_id = ? AND contact_user_id = ?)').run(
      req.user.id,
      other,
      other,
      req.user.id,
    );
    notifyUser(other, { kind: 'removed' });
    res.json({ ok: true });
  });

  router.post('/contacts/:userId/block', requireAuth, (req, res) => {
    const me = req.user.id;
    const other = String(req.params.userId);
    if (other === me) return res.status(400).json({ error: 'Không thể chặn chính mình', code: 'CONTACT_SELF' });
    // Only people I could already see: contacts, colleagues, or someone who asked me.
    const known =
      areContacts(db, me, other) ||
      shareAnyOrg(db, me, other) ||
      db.prepare('SELECT 1 FROM contact_requests WHERE from_user_id = ? AND to_user_id = ?').get(other, me);
    if (!known || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(other)) {
      return res.status(404).json({ error: 'Không tìm thấy người này', code: 'CONTACT_NOT_FOUND' });
    }
    const now = new Date().toISOString();
    db.prepare('INSERT OR IGNORE INTO user_blocks (user_id, blocked_user_id, created_at) VALUES (?,?,?)').run(me, other, now);
    db.prepare('DELETE FROM user_contacts WHERE (user_id = ? AND contact_user_id = ?) OR (user_id = ? AND contact_user_id = ?)').run(me, other, other, me);
    // My pending request to them is withdrawn; theirs to me is closed quietly.
    db.prepare("UPDATE contact_requests SET status = 'cancelled', responded_at = ? WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending'").run(now, me, other);
    db.prepare("UPDATE contact_requests SET status = 'declined', responded_at = ? WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending'").run(now, other, me);
    writeAudit(db, { actor_id: me, org_id: null, action: 'contact.block', target_type: 'user', target_id: other, detail: {} });
    res.json({ ok: true, blocked: true });
  });

  router.delete('/contacts/:userId/block', requireAuth, (req, res) => {
    db.prepare('DELETE FROM user_blocks WHERE user_id = ? AND blocked_user_id = ?').run(req.user.id, String(req.params.userId));
    res.json({ ok: true, blocked: false });
  });

  return router;
}
