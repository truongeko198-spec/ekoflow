import express from 'express';
import { v4 as uuid } from 'uuid';
import { canAccessChannel, enrichMessageForUser, parseJson, serializeCalendarEvent } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, requireNonGuest, writeAudit } from '../auth.mjs';
import { isUserInOrg, requireOrgRow } from '../utils/guards.mjs';
import { expandEventsInRange, maskEventForViewer, vnDayEndUtcMs, vnDayStartUtcMs } from '../utils/calendarEngine.mjs';
import {
  VALID_RULE_ACTIONS,
  VALID_RULE_FIELDS,
  VALID_RULE_OPERATORS,
  applyMailRulesToEmail,
  normalizeMailRuleRow,
} from '../utils/mailEngine.mjs';
import { normalizeTimeZone, resolveUserTimeZone } from '../utils/timezones.mjs';
import { createNotification } from './enterprise.mjs';

const CHANNEL_MODES = ['standard', 'announcement', 'forum'];
const RSVP_STATUSES = ['accepted', 'declined', 'tentative'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};
const toHhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Find common free slots for attendees on a date inside working hours. busy = [{start,end}] in minutes. */
export function findFreeSlots(busyByUser, { dayStart = 8 * 60 + 30, dayEnd = 17 * 60 + 30, duration = 60, step = 30 } = {}) {
  const allBusy = Object.values(busyByUser).flat();
  const slots = [];
  for (let s = dayStart; s + duration <= dayEnd; s += step) {
    const e = s + duration;
    const clash = allBusy.some((b) => s < b.end && e > b.start);
    if (!clash) slots.push({ start: toHhmm(s), end: toHhmm(e) });
  }
  return slots;
}

export function createCommsProRouter({ db, broadcast }) {
  const router = express.Router();
  const nameOf = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || id;

  db.exec(`
    CREATE TABLE IF NOT EXISTS email_rules (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      match_field TEXT NOT NULL DEFAULT 'subject',
      match_value TEXT NOT NULL,
      action_type TEXT NOT NULL DEFAULT 'label',
      action_value TEXT NOT NULL,
      match_mode TEXT NOT NULL DEFAULT 'all',
      conditions_json TEXT NOT NULL DEFAULT '[]',
      actions_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS email_signatures (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      content TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  const ruleCols = db.prepare('PRAGMA table_info(email_rules)').all().map((c) => c.name);
  if (!ruleCols.includes('match_mode')) db.exec("ALTER TABLE email_rules ADD COLUMN match_mode TEXT NOT NULL DEFAULT 'all'");
  if (!ruleCols.includes('conditions_json')) db.exec("ALTER TABLE email_rules ADD COLUMN conditions_json TEXT NOT NULL DEFAULT '[]'");
  if (!ruleCols.includes('actions_json')) db.exec("ALTER TABLE email_rules ADD COLUMN actions_json TEXT NOT NULL DEFAULT '[]'");

  function channelFor(req, res) {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    if (!ch || !canAccessChannel(ch, req.user)) {
      res.status(404).json({ error: 'Không tìm thấy kênh' });
      return null;
    }
    return ch;
  }

  function isChannelAdmin(ch, user) {
    if (hasPermission(db, user, '*')) return true;
    const role = db.prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, user.id)?.member_role;
    return ['owner', 'admin'].includes(role);
  }

  function serializeTopic(t) {
    const stats = db.prepare('SELECT COUNT(*) as c, MAX(created_at) as last_at FROM messages WHERE topic_id = ?').get(t.id);
    return { ...t, is_closed: Boolean(t.is_closed), is_pinned: Boolean(t.is_pinned), message_count: stats?.c || 0, last_message_at: stats?.last_at || null };
  }

  // ---------- Channel mode & forum topics ----------
  router.patch('/channels/:id/mode', requireNonGuest, (req, res) => {
    const ch = channelFor(req, res);
    if (!ch) return;
    if (!isChannelAdmin(ch, req.user)) return res.status(403).json({ error: 'Chỉ quản trị kênh mới đổi được chế độ kênh' });
    const { channel_mode } = req.body || {};
    if (!CHANNEL_MODES.includes(channel_mode)) return res.status(400).json({ error: 'Chế độ kênh không hợp lệ' });
    db.prepare('UPDATE channels SET channel_mode = ? WHERE id = ?').run(channel_mode, ch.id);
    const updated = { ...db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id) };
    broadcast('channel:updated', updated, null, { orgId: updated.org_id || getUserOrgId(req) });
    res.json(updated);
  });

  router.get('/channels/:id/topics', requireAuth, (req, res) => {
    const ch = channelFor(req, res);
    if (!ch) return;
    const rows = db.prepare('SELECT * FROM channel_topics WHERE channel_id = ? ORDER BY is_pinned DESC, created_at DESC').all(ch.id);
    res.json(rows.map(serializeTopic));
  });

  router.post('/channels/:id/topics', requireNonGuest, (req, res) => {
    const ch = channelFor(req, res);
    if (!ch) return;
    const { title, icon = '💬', color = '#0052FF' } = req.body || {};
    const t = String(title || '').trim();
    if (!t) return res.status(400).json({ error: 'Vui lòng nhập tên chủ đề' });
    if (t.length > 80) return res.status(400).json({ error: 'Tên chủ đề tối đa 80 ký tự' });
    if (db.prepare('SELECT COUNT(*) as c FROM channel_topics WHERE channel_id = ?').get(ch.id).c >= 50) return res.status(400).json({ error: 'Mỗi kênh tối đa 50 chủ đề' });
    const id = `top-${uuid().slice(0, 8)}`;
    db.prepare('INSERT INTO channel_topics (id, org_id, channel_id, title, icon, color, is_closed, is_pinned, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(
      id, getUserOrgId(req), ch.id, t, String(icon).slice(0, 4), /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#0052FF', 0, 0, req.user.id, new Date().toISOString(),
    );
    if ((ch.channel_mode || 'standard') === 'standard') db.prepare("UPDATE channels SET channel_mode = 'forum' WHERE id = ?").run(ch.id);
    const topic = serializeTopic(db.prepare('SELECT * FROM channel_topics WHERE id = ?').get(id));
    broadcast('topic:updated', topic, null, { orgId: topic.org_id || getUserOrgId(req) });
    res.status(201).json(topic);
  });

  router.patch('/channels/:id/topics/:topicId', requireNonGuest, (req, res) => {
    const ch = channelFor(req, res);
    if (!ch) return;
    const topic = db.prepare('SELECT * FROM channel_topics WHERE id = ? AND channel_id = ?').get(req.params.topicId, ch.id);
    if (!topic) return res.status(404).json({ error: 'Không tìm thấy chủ đề' });
    if (topic.created_by !== req.user.id && !isChannelAdmin(ch, req.user)) return res.status(403).json({ error: 'Chỉ người tạo hoặc quản trị kênh mới sửa được chủ đề' });
    const { title, is_closed, is_pinned } = req.body || {};
    db.prepare('UPDATE channel_topics SET title = ?, is_closed = ?, is_pinned = ? WHERE id = ?').run(
      title ? String(title).trim().slice(0, 80) : topic.title,
      is_closed === undefined ? topic.is_closed : is_closed ? 1 : 0,
      is_pinned === undefined ? topic.is_pinned : is_pinned ? 1 : 0,
      topic.id,
    );
    const updated = serializeTopic(db.prepare('SELECT * FROM channel_topics WHERE id = ?').get(topic.id));
    broadcast('topic:updated', updated, null, { orgId: updated.org_id || getUserOrgId(req) });
    res.json(updated);
  });

  router.get('/channels/:id/topics/:topicId/messages', requireAuth, (req, res) => {
    const ch = channelFor(req, res);
    if (!ch) return;
    const rows = db.prepare('SELECT * FROM messages WHERE channel_id = ? AND topic_id = ? AND thread_root_id IS NULL ORDER BY created_at ASC').all(ch.id, req.params.topicId);
    res.json(rows.map((r) => enrichMessageForUser(r, req.user.id)));
  });

  // ---------- Jump to message ----------
  router.get('/messages/:id/context', requireAuth, (req, res) => {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
    if (!msg) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(msg.channel_id);
    if (!canAccessChannel(ch, req.user)) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    const radius = Math.min(50, Math.max(1, Number(req.query.radius) || 10));
    const anchorRootId = msg.thread_root_id || msg.id;
    const anchor = db.prepare('SELECT * FROM messages WHERE id = ?').get(anchorRootId) || msg;
    const before = db.prepare('SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL AND created_at < ? ORDER BY created_at DESC LIMIT ?').all(ch.id, anchor.created_at, radius).reverse();
    const after = db.prepare('SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL AND created_at > ? ORDER BY created_at ASC LIMIT ?').all(ch.id, anchor.created_at, radius);
    res.json({
      channel_id: ch.id,
      channel_name: ch.name,
      topic_id: msg.topic_id || null,
      thread_root_id: msg.thread_root_id || null,
      target_id: msg.id,
      messages: [...before, anchor, ...after].map((r) => enrichMessageForUser(r, req.user.id)),
    });
  });

  // ---------- Calendar: availability, RSVP, meeting minutes ----------
  function busyFor(userId, date, viewerUserId, orgId = 'org-ekotech', tz = null) {
    const dayStartMs = vnDayStartUtcMs(date, tz);
    const dayEndMs = vnDayEndUtcMs(date, tz);
    if (!Number.isFinite(dayStartMs) || !Number.isFinite(dayEndMs)) return [];
    const occurrences = expandEventsInRange(db, {
      orgId,
      rangeStartMs: dayStartMs,
      rangeEndMs: dayEndMs,
    });
    return occurrences
      .filter((e) => e.creator_id === userId || (Array.isArray(e.attendees) && e.attendees.includes(userId)))
      .filter((e) => {
        const r = db.prepare('SELECT status FROM calendar_rsvps WHERE event_id = ? AND user_id = ?').get(e.master_id || e.id, userId);
        return r?.status !== 'declined';
      })
      .map((rawEv) => {
        const masked = viewerUserId ? maskEventForViewer(rawEv, viewerUserId) : rawEv;
        const sMs = Math.max(dayStartMs, Date.parse(masked.start_at));
        const eMs = Math.min(dayEndMs, Date.parse(masked.end_at));
        const startMin = Math.max(0, Math.floor((sMs - dayStartMs) / 60_000));
        const endMin = Math.min(24 * 60, Math.max(startMin + 15, Math.ceil((eMs - dayStartMs) / 60_000)));
        return {
          start: startMin,
          end: endMin,
          title: masked.title,
          event_id: masked.id,
          visibility: masked.visibility || 'public',
          masked: Boolean(masked.masked),
        };
      });
  }

  router.get('/calendar/availability', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const date = String(req.query.date || '');
    if (!ISO_DATE.test(date)) return res.status(400).json({ error: 'Ngày không hợp lệ' });
    const ids = String(req.query.users || '').split(',').map((s) => s.trim()).filter(Boolean);
    const userIds = Array.from(new Set([req.user.id, ...ids])).slice(0, 30);
    const duration = Math.min(480, Math.max(15, Number(req.query.duration) || 60));
    const roomId = String(req.query.room_id || '').trim() || null;
    const viewerTz = normalizeTimeZone(req.query.tz) || resolveUserTimeZone(req.user);
    const busyByUser = {};
    const people = [];
    for (const uid of userIds) {
      if (!isUserInOrg(db, uid, orgId)) continue;
      const u = db.prepare('SELECT id, name, avatar_color FROM users WHERE id = ? AND active = 1').get(uid);
      if (!u) continue;
      const busy = busyFor(uid, date, req.user.id, orgId, viewerTz);
      const onLeave = db
        .prepare("SELECT 1 FROM approvals WHERE requester_id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND type = 'leave' AND status = 'approved' AND date_range LIKE ?")
        .get(uid, orgId, `%${date}%`);
      if (onLeave) busy.push({ start: 0, end: 24 * 60, title: 'Nghỉ phép', event_id: null });
      busyByUser[uid] = busy;
      people.push({
        user_id: u.id,
        name: u.name,
        avatar_color: u.avatar_color,
        on_leave: Boolean(onLeave),
        busy: busy.map((b) => ({
          start: toHhmm(Math.min(b.start, 1439)),
          end: toHhmm(Math.min(b.end, 1439)),
          title: b.title,
          masked: Boolean(b.masked),
        })),
      });
    }
    if (roomId) {
      const dayStartMs = vnDayStartUtcMs(date, viewerTz);
      const dayEndMs = vnDayEndUtcMs(date, viewerTz);
      const roomBookings = expandEventsInRange(db, { orgId, rangeStartMs: dayStartMs, rangeEndMs: dayEndMs, roomId });
      busyByUser.__room__ = roomBookings.map((e) => ({
        start: Math.max(0, Math.floor((Math.max(dayStartMs, Date.parse(e.start_at)) - dayStartMs) / 60_000)),
        end: Math.min(24 * 60, Math.ceil((Math.min(dayEndMs, Date.parse(e.end_at)) - dayStartMs) / 60_000)),
      }));
    }
    res.json({ date, timezone: viewerTz, duration, people, free_slots: findFreeSlots(busyByUser, { duration }) });
  });

  function canViewCalendarEventDetails(ev, user) {
    if (!ev || !user) return false;
    const attendees = parseJson(ev.attendees_json, []);
    const isParticipant = ev.creator_id === user.id || (Array.isArray(attendees) && attendees.includes(user.id));
    if (user.role_key === 'guest') return isParticipant;
    if ((ev.visibility === 'private' || ev.visibility === 'busy_only') && !isParticipant) return false;
    return true;
  }

  router.get('/calendar/:id/rsvps', requireAuth, (req, res) => {
    const ev = requireOrgRow(db, 'calendar_events', req.params.id, getUserOrgId(req));
    if (!ev || !canViewCalendarEventDetails(ev, req.user)) return res.status(404).json({ error: 'Không tìm thấy sự kiện' });
    const attendees = parseJson(ev.attendees_json, []);
    const rsvps = db.prepare('SELECT * FROM calendar_rsvps WHERE event_id = ?').all(ev.id);
    res.json(attendees.map((uid) => {
      const r = rsvps.find((x) => x.user_id === uid);
      return { user_id: uid, name: nameOf(uid), status: r?.status || 'pending', note: r?.note || '' };
    }));
  });

  router.post('/calendar/:id/rsvp', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const ev = requireOrgRow(db, 'calendar_events', req.params.id, orgId);
    if (!ev) return res.status(404).json({ error: 'Không tìm thấy sự kiện' });
    const attendees = parseJson(ev.attendees_json, []);
    if (!attendees.includes(req.user.id) && ev.creator_id !== req.user.id) return res.status(403).json({ error: 'Bạn không có trong danh sách khách mời' });
    const { status, note = '' } = req.body || {};
    if (!RSVP_STATUSES.includes(status)) return res.status(400).json({ error: 'Phản hồi không hợp lệ' });
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO calendar_rsvps (id, event_id, user_id, status, note, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at',
    ).run(`rsvp-${uuid().slice(0, 8)}`, ev.id, req.user.id, status, String(note).slice(0, 300), now);
    if (ev.creator_id !== req.user.id) {
      const label = status === 'accepted' ? 'sẽ tham gia' : status === 'declined' ? 'không tham gia' : 'có thể tham gia';
      createNotification(db, broadcast, { user_id: ev.creator_id, org_id: orgId, type: 'calendar', title: `${req.user.name} ${label}: ${ev.title}`, body: note ? String(note).slice(0, 100) : '', target_tab: 'calendar', target_id: ev.id });
    }
    const rsvps = db.prepare('SELECT user_id, status FROM calendar_rsvps WHERE event_id = ?').all(ev.id);
    const accepted = rsvps.filter((r) => r.status === 'accepted').length;
    const tentative = rsvps.filter((r) => r.status === 'tentative').length;
    const declined = rsvps.filter((r) => r.status === 'declined').length;
    const summary = {
      accepted,
      tentative,
      declined,
      pending: Math.max(0, attendees.length - (accepted + tentative + declined)),
    };
    broadcast('calendar:rsvp', { event_id: ev.id, user_id: req.user.id, status, summary }, null, { orgId });
    res.json({ event_id: ev.id, user_id: req.user.id, status, note, summary });
  });

  router.post('/calendar/:id/meeting-minutes', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const ev = requireOrgRow(db, 'calendar_events', req.params.id, orgId);
    if (!ev || !canViewCalendarEventDetails(ev, req.user)) return res.status(404).json({ error: 'Không tìm thấy sự kiện' });
    if (ev.minutes_doc_id && db.prepare('SELECT id FROM docs WHERE id = ?').get(ev.minutes_doc_id)) {
      return res.json({ doc_id: ev.minutes_doc_id, created: false, event: serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(ev.id)) });
    }
    const attendees = parseJson(ev.attendees_json, []);
    const now = new Date().toISOString();
    const docId = `doc-mm-${uuid().slice(0, 8)}`;
    const dateVn = ev.event_date.split('-').reverse().join('/');
    const b = (type, text, extra = {}) => ({ id: `blk-${uuid().slice(0, 8)}`, type, text, ...extra });
    const blocks = [
      b('h1', `Biên bản họp: ${ev.title}`),
      b('callout', `🗓️ ${dateVn} · ${ev.start_time}–${ev.end_time}${ev.room_or_link ? ` · ${ev.room_or_link}` : ''}`),
      b('h2', 'Thành phần tham dự'),
      ...attendees.map((uid) => b('bullet', nameOf(uid))),
      b('h2', 'Nội dung chính'),
      b('bullet', ev.description || 'Ghi lại các ý chính được thảo luận…'),
      b('h2', 'Quyết định'),
      b('bullet', ''),
      b('h2', 'Việc cần làm'),
      b('todo', 'Giao việc cho … – hạn …', { checked: false }),
    ];
    db.prepare(
      "INSERT INTO docs (id, title, emoji, category, blocks_json, author_id, updated_at, created_at, org_id, doc_type, folder, visibility, doc_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(docId, `Biên bản họp – ${ev.title} (${dateVn})`, '📝', 'Biên bản', JSON.stringify(blocks), req.user.id, now, now, getUserOrgId(req), 'meeting', 'Biên bản họp', 'restricted', 'draft');
    const insPerm = db.prepare('INSERT OR IGNORE INTO doc_permissions (id, doc_id, subject_type, subject_id, access_level, created_at) VALUES (?,?,?,?,?,?)');
    for (const uid of attendees) if (uid !== req.user.id) insPerm.run(`dperm-${uuid().slice(0, 8)}`, docId, 'user', uid, 'edit', now);
    db.prepare('UPDATE calendar_events SET minutes_doc_id = ? WHERE id = ?').run(docId, ev.id);
    db.prepare('INSERT OR IGNORE INTO entity_links (id, org_id, source_type, source_id, target_type, target_id, label, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(
      `lnk-${uuid().slice(0, 8)}`, getUserOrgId(req), 'event', ev.id, 'doc', docId, 'Biên bản họp', req.user.id, now,
    );
    for (const uid of attendees) {
      if (uid === req.user.id) continue;
      createNotification(db, broadcast, { user_id: uid, org_id: orgId, type: 'doc', title: `Biên bản họp đã sẵn sàng: ${ev.title}`, body: `${req.user.name} đã tạo biên bản, bạn có thể cùng chỉnh sửa.`, target_tab: 'notes', target_id: docId });
    }
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'meeting.minutes', target_type: 'event', target_id: ev.id, detail: { title: ev.title } });
    const event = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(ev.id));
    broadcast('calendar:updated', event, null, { orgId: event.org_id || getUserOrgId(req) });
    res.status(201).json({ doc_id: docId, created: true, event });
  });

  // ---------- Mail templates ----------
  router.get('/mail/templates', requireAuth, (req, res) => {
    res.json(db.prepare('SELECT * FROM email_templates WHERE org_id = ? ORDER BY category, name').all(getUserOrgId(req)));
  });

  router.post('/mail/templates', requireNonGuest, (req, res) => {
    const { name, category = 'Chung', subject, body = '' } = req.body || {};
    if (!String(name || '').trim() || !String(subject || '').trim()) return res.status(400).json({ error: 'Mẫu thư cần có tên và tiêu đề' });
    if (String(body).length > 20000) return res.status(400).json({ error: 'Nội dung mẫu quá dài' });
    const id = `etpl-${uuid().slice(0, 8)}`;
    db.prepare('INSERT INTO email_templates (id, org_id, name, category, subject, body, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      id, getUserOrgId(req), String(name).trim(), String(category).trim() || 'Chung', String(subject).trim(), String(body), req.user.id, new Date().toISOString(),
    );
    res.status(201).json(db.prepare('SELECT * FROM email_templates WHERE id = ?').get(id));
  });

  router.delete('/mail/templates/:id', requireNonGuest, (req, res) => {
    const tpl = db.prepare('SELECT * FROM email_templates WHERE id = ? AND org_id = ?').get(req.params.id, getUserOrgId(req));
    if (!tpl) return res.status(404).json({ error: 'Không tìm thấy mẫu thư' });
    if (tpl.created_by !== req.user.id && !hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Bạn chỉ xoá được mẫu do mình tạo' });
    db.prepare('DELETE FROM email_templates WHERE id = ?').run(tpl.id);
    res.json({ ok: true });
  });

  // ---------- Mail rules ----------
  function parseIncomingRuleSpec(body = {}, existing = null) {
    const matchMode = body.match_mode !== undefined
      ? (body.match_mode === 'any' ? 'any' : body.match_mode === 'all' ? 'all' : null)
      : (existing?.match_mode === 'any' ? 'any' : 'all');
    if (!matchMode) return { error: 'Chế độ kết hợp điều kiện phải là AND (all) hoặc OR (any)' };

    let conditions;
    if (Array.isArray(body.conditions)) {
      conditions = [];
      for (const c of body.conditions.slice(0, 10)) {
        const field = String(c?.field || '').trim();
        if (!VALID_RULE_FIELDS.has(field)) return { error: 'Trường lọc không hợp lệ' };
        const operator = String(c?.operator || (field === 'has_attachment' ? 'is' : 'contains')).trim();
        if (!VALID_RULE_OPERATORS.has(operator)) return { error: 'Toán tử điều kiện không hợp lệ' };
        const val = field === 'has_attachment' ? (String(c?.value ?? 'true').trim() || 'true') : String(c?.value ?? '').trim();
        if (!val) return { error: 'Điều kiện lọc thiếu giá trị khớp' };
        conditions.push({ field, operator, value: val });
      }
      if (conditions.length === 0) return { error: 'Quy tắc cần ít nhất một điều kiện lọc' };
    } else if (body.match_field !== undefined || body.match_value !== undefined) {
      const f = String(body.match_field || existing?.match_field || 'subject').trim();
      if (!VALID_RULE_FIELDS.has(f)) return { error: 'Trường lọc không hợp lệ' };
      const v = String(body.match_value !== undefined ? body.match_value : (existing?.match_value || '')).trim();
      if (!v) return { error: 'Quy tắc cần có tên và từ khóa khớp' };
      conditions = [{ field: f, operator: f === 'has_attachment' ? 'is' : 'contains', value: v }];
    } else if (existing) {
      const norm = normalizeMailRuleRow(existing);
      conditions = norm?.conditions || [];
    } else {
      return { error: 'Quy tắc cần có điều kiện lọc' };
    }

    let actions;
    if (Array.isArray(body.actions)) {
      actions = [];
      for (const a of body.actions.slice(0, 10)) {
        const type = String(a?.type || '').trim();
        if (!VALID_RULE_ACTIONS.has(type)) return { error: 'Hành động không hợp lệ' };
        actions.push({ type, value: String(a?.value ?? '').trim() });
      }
      if (actions.length === 0) return { error: 'Quy tắc cần ít nhất một hành động' };
    } else if (body.action_type !== undefined || body.action_value !== undefined) {
      const at = String(body.action_type || existing?.action_type || 'label').trim();
      if (!VALID_RULE_ACTIONS.has(at)) return { error: 'Hành động không hợp lệ' };
      const av = String(body.action_value !== undefined ? body.action_value : (existing?.action_value || '')).trim();
      actions = [{ type: at, value: av }];
    } else if (existing) {
      const norm = normalizeMailRuleRow(existing);
      actions = norm?.actions || [];
    } else {
      actions = [{ type: 'label', value: '' }];
    }

    return {
      matchMode,
      conditions,
      actions,
      primaryField: conditions[0]?.field || 'subject',
      primaryValue: conditions[0]?.value || '',
      primaryActionType: actions[0]?.type || 'label',
      primaryActionValue: actions[0]?.value || '',
    };
  }

  router.get('/mail/rules', requireAuth, (req, res) => {
    const rows = db
      .prepare('SELECT * FROM email_rules WHERE org_id = ? AND user_id = ? ORDER BY created_at DESC')
      .all(getUserOrgId(req), req.user.id)
      .map(normalizeMailRuleRow);
    res.json(rows);
  });

  router.post('/mail/rules', requireNonGuest, (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Quy tắc cần có tên và điều kiện khớp' });
    const spec = parseIncomingRuleSpec(req.body || {});
    if (spec.error) return res.status(400).json({ error: spec.error });

    const id = `erul-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO email_rules (id, org_id, user_id, name, match_field, match_value, action_type, action_value, match_mode, conditions_json, actions_json, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?)',
    ).run(
      id,
      getUserOrgId(req),
      req.user.id,
      name,
      spec.primaryField,
      spec.primaryValue,
      spec.primaryActionType,
      spec.primaryActionValue,
      spec.matchMode,
      JSON.stringify(spec.conditions),
      JSON.stringify(spec.actions),
      now,
    );
    const created = db.prepare('SELECT * FROM email_rules WHERE id = ?').get(id);
    res.status(201).json(normalizeMailRuleRow(created));
  });

  router.patch('/mail/rules/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare('SELECT * FROM email_rules WHERE id = ? AND org_id = ? AND user_id = ?')
      .get(req.params.id, orgId, req.user.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy quy tắc lọc' });
    const b = req.body || {};
    const spec = parseIncomingRuleSpec(b, existing);
    if (spec.error) return res.status(400).json({ error: spec.error });

    db.prepare(
      'UPDATE email_rules SET name=?, match_field=?, match_value=?, action_type=?, action_value=?, match_mode=?, conditions_json=?, actions_json=?, enabled=? WHERE id=?',
    ).run(
      b.name !== undefined ? String(b.name).trim() || existing.name : existing.name,
      spec.primaryField,
      spec.primaryValue,
      spec.primaryActionType,
      spec.primaryActionValue,
      spec.matchMode,
      JSON.stringify(spec.conditions),
      JSON.stringify(spec.actions),
      b.enabled !== undefined ? (b.enabled ? 1 : 0) : existing.enabled,
      existing.id,
    );
    const updated = db.prepare('SELECT * FROM email_rules WHERE id = ?').get(existing.id);
    res.json(normalizeMailRuleRow(updated));
  });

  router.post('/mail/rules/apply', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare(
        "SELECT id FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND owner_user_id = ? AND folder IN ('inbox', 'archive')",
      )
      .all(orgId, req.user.id);
    let updatedCount = 0;
    for (const r of rows) {
      const result = applyMailRulesToEmail(db, { orgId, userId: req.user.id, emailId: r.id });
      if (result.changed && result.email) {
        updatedCount += 1;
        broadcast('mail:updated', { ...result.email, owner_user_id: req.user.id }, null, {
          orgId,
          userId: req.user.id,
        });
      }
    }
    res.json({ ok: true, scanned: rows.length, updated: updatedCount });
  });

  router.delete('/mail/rules/:id', requireNonGuest, (req, res) => {
    const info = db
      .prepare('DELETE FROM email_rules WHERE id = ? AND org_id = ? AND user_id = ?')
      .run(req.params.id, getUserOrgId(req), req.user.id);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy quy tắc lọc' });
    res.json({ ok: true });
  });

  // ---------- Mail signatures ----------
  router.get('/mail/signatures', requireAuth, (req, res) => {
    const rows = db
      .prepare('SELECT * FROM email_signatures WHERE org_id = ? AND user_id = ? ORDER BY is_default DESC, created_at DESC')
      .all(getUserOrgId(req), req.user.id)
      .map((s) => ({
        ...s,
        account_id: s.account_id || null,
        is_default: Boolean(s.is_default),
        apply_on_reply: s.apply_on_reply !== 0,
        apply_on_forward: s.apply_on_forward !== 0,
      }));
    res.json(rows);
  });

  router.post('/mail/signatures', requireNonGuest, (req, res) => {
    const {
      name,
      content = '',
      is_default = false,
      account_id = null,
      apply_on_reply = true,
      apply_on_forward = true,
    } = req.body || {};
    if (!String(name || '').trim() || !String(content || '').trim()) {
      return res.status(400).json({ error: 'Chữ ký cần có tên và nội dung' });
    }
    const orgId = getUserOrgId(req);
    const normAccId = account_id && account_id !== 'self' ? String(account_id).trim() : null;
    const now = new Date().toISOString();
    if (is_default) {
      db.prepare("UPDATE email_signatures SET is_default = 0 WHERE org_id = ? AND user_id = ? AND COALESCE(account_id, '') = ?").run(
        orgId,
        req.user.id,
        normAccId || '',
      );
    }
    const id = `esig-${uuid().slice(0, 8)}`;
    db.prepare(
      'INSERT INTO email_signatures (id, org_id, user_id, name, content, is_default, account_id, apply_on_reply, apply_on_forward, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      orgId,
      req.user.id,
      String(name).trim(),
      String(content),
      is_default ? 1 : 0,
      normAccId,
      apply_on_reply === false ? 0 : 1,
      apply_on_forward === false ? 0 : 1,
      now,
    );
    const created = db.prepare('SELECT * FROM email_signatures WHERE id = ?').get(id);
    res.status(201).json({
      ...created,
      account_id: created.account_id || null,
      is_default: Boolean(created.is_default),
      apply_on_reply: created.apply_on_reply !== 0,
      apply_on_forward: created.apply_on_forward !== 0,
    });
  });

  router.patch('/mail/signatures/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare('SELECT * FROM email_signatures WHERE id = ? AND org_id = ? AND user_id = ?')
      .get(req.params.id, orgId, req.user.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy chữ ký' });
    const b = req.body || {};
    const nextAccId =
      b.account_id !== undefined ? (b.account_id && b.account_id !== 'self' ? String(b.account_id).trim() : null) : existing.account_id || null;
    const nextDefault = b.is_default !== undefined ? Boolean(b.is_default) : Boolean(existing.is_default);
    if (nextDefault) {
      db.prepare("UPDATE email_signatures SET is_default = 0 WHERE org_id = ? AND user_id = ? AND COALESCE(account_id, '') = ?").run(
        orgId,
        req.user.id,
        nextAccId || '',
      );
    }
    db.prepare(
      'UPDATE email_signatures SET name=?, content=?, is_default=?, account_id=?, apply_on_reply=?, apply_on_forward=? WHERE id=?',
    ).run(
      b.name !== undefined ? String(b.name).trim() || existing.name : existing.name,
      b.content !== undefined ? String(b.content) : existing.content,
      nextDefault ? 1 : 0,
      nextAccId,
      b.apply_on_reply !== undefined ? (b.apply_on_reply ? 1 : 0) : existing.apply_on_reply,
      b.apply_on_forward !== undefined ? (b.apply_on_forward ? 1 : 0) : existing.apply_on_forward,
      existing.id,
    );
    const updated = db.prepare('SELECT * FROM email_signatures WHERE id = ?').get(existing.id);
    res.json({
      ...updated,
      account_id: updated.account_id || null,
      is_default: Boolean(updated.is_default),
      apply_on_reply: updated.apply_on_reply !== 0,
      apply_on_forward: updated.apply_on_forward !== 0,
    });
  });

  router.delete('/mail/signatures/:id', requireNonGuest, (req, res) => {
    const info = db
      .prepare('DELETE FROM email_signatures WHERE id = ? AND org_id = ? AND user_id = ?')
      .run(req.params.id, getUserOrgId(req), req.user.id);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy chữ ký' });
    res.json({ ok: true });
  });

  return router;
}
