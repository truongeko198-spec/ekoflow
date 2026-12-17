// Calendar invites to people outside the organization (iMIP, RFC 6047).
// - REQUEST: sent when an event with outside guests is created or changed.
// - CANCEL: sent when the event is deleted or a guest is removed.
// - REPLY: sent back to an outside organizer when someone here answers their invite,
//   and read when an outside guest answers one of ours.
import { v4 as uuid } from 'uuid';
import { parseJson, serializeCalendarEvent, serializeEmail } from '../db.mjs';
import { enqueueAndDispatchExternal, resolveMailAccount } from '../mailGateway.mjs';

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export const MAX_EXTERNAL_ATTENDEES = 50;
const PARTSTATS = new Set(['NEEDS-ACTION', 'ACCEPTED', 'DECLINED', 'TENTATIVE', 'DELEGATED']);

export function isValidEmailAddress(raw) {
  return EMAIL_RE.test(String(raw || '').trim());
}

/**
 * Cleans a list of outside guests: strings or { email, name }.
 * Addresses that belong to people in the organization come back in `internalUserIds`
 * so they are invited inside the app instead of by mail.
 */
export function normalizeExternalAttendees(db, orgId, input, previous = []) {
  const prevByEmail = new Map((Array.isArray(previous) ? previous : []).map((a) => [String(a.email).toLowerCase(), a]));
  const list = Array.isArray(input) ? input : [];
  const out = [];
  const internalUserIds = [];
  const invalid = [];
  const seen = new Set();
  for (const item of list) {
    const email = String(typeof item === 'string' ? item : item?.email || '').trim().replace(/^mailto:/i, '');
    const name = typeof item === 'object' && item ? String(item.name || '').trim().slice(0, 120) : '';
    if (!email) continue;
    if (!isValidEmailAddress(email)) {
      invalid.push(email);
      continue;
    }
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const local = db
      .prepare(
        `SELECT u.id FROM users u
         WHERE lower(u.email) = ? AND u.active = 1
           AND (COALESCE(u.active_org_id, 'org-ekotech') = ?
                OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id))
         LIMIT 1`,
      )
      .get(key, orgId, orgId);
    if (local) {
      internalUserIds.push(local.id);
      continue;
    }
    const prev = prevByEmail.get(key);
    out.push({
      email,
      name: name || prev?.name || '',
      status: prev?.status || 'needs-action',
      responded_at: prev?.responded_at || null,
    });
  }
  if (out.length > MAX_EXTERNAL_ATTENDEES) {
    return { error: `Tối đa ${MAX_EXTERNAL_ATTENDEES} khách mời bên ngoài cho một sự kiện`, code: 'EXTERNAL_ATTENDEES_LIMIT' };
  }
  if (invalid.length) {
    return { error: `Email khách mời không hợp lệ: ${invalid.slice(0, 3).join(', ')}`, code: 'EXTERNAL_ATTENDEE_INVALID' };
  }
  return { attendees: out, internalUserIds };
}

function escapeText(raw) {
  return String(raw ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function quoteParam(raw) {
  return `"${String(raw ?? '').replace(/["\r\n]/g, '')}"`;
}

// Lines longer than 75 octets are folded with CRLF + space (RFC 5545 3.1).
function foldLine(line) {
  const buf = Buffer.from(line, 'utf8');
  if (buf.length <= 75) return line;
  const parts = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const len = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length === 0 ? 75 : 74;
    if (size + len > limit) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += len;
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
}

function utcStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function wallParts(ms, tz) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return parts;
}

function localStamp(ms, tz) {
  const p = wallParts(ms, tz);
  return `${p.year}${p.month}${p.day}T${String(Number(p.hour) % 24).padStart(2, '0')}${p.minute}${p.second}`;
}

function offsetMinutes(ms, tz) {
  const p = wallParts(ms, tz);
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

function formatOffset(min) {
  const sign = min < 0 ? '-' : '+';
  const abs = Math.abs(min);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}${String(abs % 60).padStart(2, '0')}`;
}

function safeTz(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'Asia/Ho_Chi_Minh';
  }
}

function addDays(dateStr, n) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** Organizer's address: the event creator's mail account, else their login email. */
export function resolveOrganizer(db, orgId, creatorId) {
  const user = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(creatorId);
  const account = resolveMailAccount(db, orgId, creatorId);
  const email = String((account?.user_id === creatorId && account?.email_address) || user?.email || account?.email_address || '').trim();
  return { user, account, email, name: user?.name || account?.display_name || '' };
}

export function eventIcsUid(ev) {
  return ev.ics_uid || `${ev.id}@ekoflow`;
}

/**
 * Builds an iTIP calendar object for one event.
 * Single events use UTC times; repeating events keep their own zone so they follow
 * that zone's daylight saving changes.
 */
export function buildInviteIcs(ev, { method, organizer, attendees = [], sequence = 0, replyFrom = null }) {
  const now = Date.now();
  const tz = safeTz(ev.timezone || 'Asia/Ho_Chi_Minh');
  const startMs = Date.parse(ev.start_at);
  const endMs = Date.parse(ev.end_at);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//EkoTech//EkoFlow Calendar//VI', 'CALSCALE:GREGORIAN', `METHOD:${method}`];

  const repeating = Boolean(ev.rrule) && method !== 'REPLY';
  if (repeating && !ev.all_day) {
    const jan = offsetMinutes(Date.UTC(new Date(startMs).getUTCFullYear(), 0, 15), tz);
    const jul = offsetMinutes(Date.UTC(new Date(startMs).getUTCFullYear(), 6, 15), tz);
    if (jan === jul) {
      lines.push(
        'BEGIN:VTIMEZONE',
        `TZID:${tz}`,
        'BEGIN:STANDARD',
        'DTSTART:19700101T000000',
        `TZOFFSETFROM:${formatOffset(jan)}`,
        `TZOFFSETTO:${formatOffset(jan)}`,
        'END:STANDARD',
        'END:VTIMEZONE',
      );
    }
  }

  lines.push('BEGIN:VEVENT', `UID:${eventIcsUid(ev)}`, `DTSTAMP:${utcStamp(now)}`, `SEQUENCE:${Number(sequence) || 0}`);
  if (ev.all_day) {
    lines.push(
      `DTSTART;VALUE=DATE:${String(ev.event_date).replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${addDays(ev.end_date || ev.event_date, 1).replace(/-/g, '')}`,
    );
  } else if (repeating) {
    lines.push(`DTSTART;TZID=${tz}:${localStamp(startMs, tz)}`, `DTEND;TZID=${tz}:${localStamp(endMs, tz)}`);
  } else {
    lines.push(`DTSTART:${utcStamp(startMs)}`, `DTEND:${utcStamp(endMs)}`);
  }
  lines.push(`SUMMARY:${escapeText(ev.title)}`);
  if (method !== 'REPLY') {
    if (ev.description) lines.push(`DESCRIPTION:${escapeText(ev.description)}`);
    if (ev.room_or_link) lines.push(`LOCATION:${escapeText(ev.room_or_link)}`);
    if (repeating) lines.push(`RRULE:${ev.rrule}`);
  }
  if (organizer?.email) {
    lines.push(`ORGANIZER${organizer.name ? `;CN=${quoteParam(organizer.name)}` : ''}:mailto:${organizer.email}`);
  }
  if (method === 'REPLY' && replyFrom) {
    lines.push(
      `ATTENDEE;PARTSTAT=${replyFrom.partstat}${replyFrom.name ? `;CN=${quoteParam(replyFrom.name)}` : ''}:mailto:${replyFrom.email}`,
    );
  } else {
    for (const a of attendees) {
      const partstat = PARTSTATS.has(String(a.partstat || '').toUpperCase()) ? String(a.partstat).toUpperCase() : 'NEEDS-ACTION';
      const rsvp = method === 'REQUEST' && partstat === 'NEEDS-ACTION' ? ';RSVP=TRUE' : '';
      lines.push(
        `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=${partstat}${rsvp}${a.name ? `;CN=${quoteParam(a.name)}` : ''}:mailto:${a.email}`,
      );
    }
  }
  if (method === 'CANCEL') lines.push('STATUS:CANCELLED');
  else if (method === 'REQUEST') lines.push('STATUS:CONFIRMED');
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

function partstatFromStatus(status) {
  if (status === 'accepted') return 'ACCEPTED';
  if (status === 'declined') return 'DECLINED';
  if (status === 'tentative') return 'TENTATIVE';
  return 'NEEDS-ACTION';
}

function statusFromPartstat(partstat) {
  const p = String(partstat || '').toUpperCase();
  if (p === 'ACCEPTED') return 'accepted';
  if (p === 'DECLINED') return 'declined';
  if (p === 'TENTATIVE') return 'tentative';
  return 'needs-action';
}

/**
 * Saves a copy in the sender's Sent folder and hands the message to their mail account.
 * Returns once queued; delivery status lands on the saved email.
 */
export function sendCalendarMail(db, broadcast, { orgId, senderUser, account, fromEmail, fromName, to, subject, bodyText, method, icsText }) {
  const id = `mail-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const messageId = `<ics-${uuid()}@ekoflow>`;
  const domainSafeSubject = String(subject || 'Lời mời họp').slice(0, 300);
  db.prepare(
    `INSERT INTO emails
     (id, org_id, account_id, thread_id, folder, sender_account_id, from_email, from_name, to_emails_json, cc_emails_json, bcc_emails_json, subject, body, body_html, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, message_id, direction, delivery_status, owner_user_id, created_at, ics_raw)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    orgId,
    account?.id || null,
    `thr-${uuid().slice(0, 6)}`,
    'sent',
    account?.id || null,
    fromEmail,
    fromName || fromEmail,
    JSON.stringify(to),
    '[]',
    '[]',
    domainSafeSubject,
    bodyText,
    '',
    String(bodyText).replace(/\s+/g, ' ').trim().slice(0, 120),
    JSON.stringify(['Lịch']),
    '[]',
    1,
    0,
    'normal',
    messageId,
    'outbound_external',
    'queued',
    senderUser.id,
    now,
    icsText,
  );
  const emailRow = db.prepare('SELECT * FROM emails WHERE id = ?').get(id);
  broadcast('mail:created', serializeEmail(emailRow), null, { orgId, userId: senderUser.id });
  const done = enqueueAndDispatchExternal(db, broadcast, {
    orgId,
    senderUser,
    emailRow,
    externalTo: to,
    icsMethod: method,
    icsBody: icsText,
  }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
  return { email_id: id, done };
}

function describeWhen(ev) {
  const tz = safeTz(ev.timezone || 'Asia/Ho_Chi_Minh');
  if (ev.all_day) return `${ev.event_date}${ev.end_date && ev.end_date !== ev.event_date ? ` → ${ev.end_date}` : ''} (cả ngày)`;
  const s = wallParts(Date.parse(ev.start_at), tz);
  const e = wallParts(Date.parse(ev.end_at), tz);
  return `${s.year}-${s.month}-${s.day} ${String(Number(s.hour) % 24).padStart(2, '0')}:${s.minute}–${String(Number(e.hour) % 24).padStart(2, '0')}:${e.minute} (${tz})`;
}

/**
 * Sends REQUEST (or CANCEL) for an event to outside guests from the organizer's account.
 * `recipients` defaults to every outside guest on the event.
 */
export function sendEventInvites(db, broadcast, { orgId, event, method = 'REQUEST', recipients = null, isUpdate = false }) {
  const external = Array.isArray(event.external_attendees) ? event.external_attendees : [];
  const targets = (recipients || external).map((a) => (typeof a === 'string' ? { email: a } : a)).filter((a) => a?.email);
  if (targets.length === 0) return { sent: false, reason: 'NO_RECIPIENTS' };
  const org = resolveOrganizer(db, orgId, event.creator_id);
  if (!org.user) return { sent: false, reason: 'NO_ORGANIZER' };
  if (!org.account || !org.account.smtp_host) {
    return { sent: false, reason: 'NO_MAIL_ACCOUNT', error: 'Người tạo sự kiện chưa kết nối tài khoản email gửi đi, nên chưa gửi được thư mời ra ngoài' };
  }
  const internalIds = Array.isArray(event.attendees) ? event.attendees : [];
  const internalPeople = internalIds.length
    ? db
        .prepare(`SELECT id, name, email FROM users WHERE id IN (${internalIds.map(() => '?').join(',')})`)
        .all(...internalIds)
        .filter((u) => u.id !== event.creator_id && u.email)
    : [];
  const rsvps = db.prepare('SELECT user_id, status FROM calendar_rsvps WHERE event_id = ?').all(event.id);
  const rsvpBy = new Map(rsvps.map((r) => [r.user_id, r.status]));
  const attendeeLines = [
    ...internalPeople.map((u) => ({ email: u.email, name: u.name, partstat: partstatFromStatus(rsvpBy.get(u.id)) })),
    ...external.map((a) => ({ email: a.email, name: a.name, partstat: partstatFromStatus(a.status) })),
  ];
  const icsText = buildInviteIcs(event, {
    method,
    organizer: { email: org.email, name: org.name },
    attendees: method === 'CANCEL' ? targets.map((a) => ({ email: a.email, name: a.name })) : attendeeLines,
    sequence: event.ics_sequence || 0,
  });
  const when = describeWhen(event);
  const subject =
    method === 'CANCEL'
      ? `Đã hủy: ${event.title}`
      : isUpdate
      ? `Cập nhật lời mời: ${event.title} @ ${when}`
      : `Lời mời: ${event.title} @ ${when}`;
  const bodyText = [
    method === 'CANCEL' ? `${org.name} đã hủy sự kiện này.` : `${org.name} mời bạn tham gia:`,
    '',
    event.title,
    `Thời gian: ${when}`,
    event.room_or_link ? `Địa điểm: ${event.room_or_link}` : null,
    event.description ? `\n${event.description}` : null,
  ]
    .filter((l) => l !== null)
    .join('\n');
  const res = sendCalendarMail(db, broadcast, {
    orgId,
    senderUser: org.user,
    account: org.account,
    fromEmail: org.email,
    fromName: org.name,
    to: targets.map((a) => a.email),
    subject,
    bodyText,
    method,
    icsText,
  });
  return { sent: true, queued: targets.length, email_id: res.email_id, done: res.done };
}

/** Sends METHOD:REPLY to an outside organizer after someone here answers their invite. */
export function sendInviteReply(db, broadcast, { orgId, user, emailRow, invite, status }) {
  const organizer = String(invite?.organizer || '').trim().replace(/^mailto:/i, '');
  if (!invite?.uid || !isValidEmailAddress(organizer)) return { sent: false, reason: 'NO_ORGANIZER' };
  const local = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND active = 1').get(organizer.toLowerCase());
  if (local) return { sent: false, reason: 'INTERNAL_ORGANIZER' };
  const account =
    (emailRow?.account_id ? db.prepare('SELECT * FROM mail_accounts WHERE id = ? AND active = 1').get(emailRow.account_id) : null) ||
    resolveMailAccount(db, orgId, user.id);
  if (!account || !account.smtp_host) {
    return { sent: false, reason: 'NO_MAIL_ACCOUNT', error: 'Chưa kết nối tài khoản email gửi đi, nên chưa gửi được phản hồi cho người mời' };
  }
  // Answer as the address the invite was sent to, when it is one of ours.
  const mine = new Set(
    [account.email_address, user.email, ...parseJson(emailRow?.to_emails_json, []), ...parseJson(emailRow?.cc_emails_json, [])]
      .filter(Boolean)
      .map((x) => String(x).toLowerCase()),
  );
  const invited = (Array.isArray(invite.attendees) ? invite.attendees : []).find((a) => mine.has(String(a).toLowerCase()));
  const replyEmail = invited || account.email_address || user.email;
  const partstat = partstatFromStatus(status);
  const ev = {
    id: invite.uid,
    ics_uid: invite.uid,
    title: invite.title || emailRow?.subject || 'Lời mời họp',
    start_at: invite.start_at,
    end_at: invite.end_at,
    all_day: Boolean(invite.all_day),
    event_date: String(invite.start_at || '').slice(0, 10),
    end_date: String(invite.end_at || '').slice(0, 10),
    timezone: invite.timezone || 'Asia/Ho_Chi_Minh',
  };
  if (ev.all_day) {
    const tz = safeTz(ev.timezone);
    const s = wallParts(Date.parse(invite.start_at), tz);
    const e = wallParts(Date.parse(invite.end_at), tz);
    ev.event_date = `${s.year}-${s.month}-${s.day}`;
    ev.end_date = `${e.year}-${e.month}-${e.day}`;
  }
  const icsText = buildInviteIcs(ev, {
    method: 'REPLY',
    organizer: { email: organizer },
    sequence: invite.sequence || 0,
    replyFrom: { email: replyEmail, name: user.name || '', partstat },
  });
  const label = status === 'accepted' ? 'Đồng ý' : status === 'declined' ? 'Từ chối' : 'Có thể';
  const res = sendCalendarMail(db, broadcast, {
    orgId,
    senderUser: user,
    account,
    fromEmail: account.email_address || user.email,
    fromName: user.name,
    to: [organizer],
    subject: `${label}: ${ev.title}`,
    bodyText: `${user.name} đã trả lời "${label}" cho lời mời: ${ev.title}`,
    method: 'REPLY',
    icsText,
  });
  return { sent: true, to: organizer, email_id: res.email_id, done: res.done };
}

/**
 * Reads an incoming METHOD:REPLY for one of our events and records the guest's answer.
 * Only the guest's own address may change their answer.
 */
export function applyInboundInviteReply(db, broadcast, createNotification, { orgId, fromEmail, invite }) {
  if (!invite || String(invite.method || '').toUpperCase() !== 'REPLY' || !invite.uid) return null;
  const ev = db
    .prepare("SELECT * FROM calendar_events WHERE COALESCE(org_id, 'org-ekotech') = ? AND (ics_uid = ? OR ? = id || '@ekoflow') LIMIT 1")
    .get(orgId, invite.uid, invite.uid);
  if (!ev) return null;
  const sender = String(fromEmail || '').trim().toLowerCase();
  const answers = Array.isArray(invite.attendee_statuses) ? invite.attendee_statuses : [];
  const answer = answers.find((a) => String(a.email).toLowerCase() === sender);
  if (!answer) return null;
  const guests = parseJson(ev.external_attendees_json, []);
  const idx = guests.findIndex((g) => String(g.email).toLowerCase() === sender);
  if (idx < 0) return null;
  const status = statusFromPartstat(answer.partstat);
  const now = new Date().toISOString();
  guests[idx] = { ...guests[idx], status, responded_at: now };
  db.prepare('UPDATE calendar_events SET external_attendees_json = ? WHERE id = ?').run(JSON.stringify(guests), ev.id);
  const label = status === 'accepted' ? 'sẽ tham gia' : status === 'declined' ? 'từ chối' : status === 'tentative' ? 'có thể tham gia' : 'đã trả lời';
  if (createNotification && ev.creator_id) {
    createNotification(db, broadcast, {
      user_id: ev.creator_id,
      org_id: orgId,
      type: 'calendar',
      title: `${guests[idx].name || guests[idx].email} ${label}: ${ev.title}`,
      body: 'Phản hồi lời mời từ khách bên ngoài',
      target_tab: 'calendar',
      target_id: ev.id,
    });
  }
  broadcast('calendar:updated', serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(ev.id)), null, { orgId });
  return { event_id: ev.id, email: guests[idx].email, status };
}
