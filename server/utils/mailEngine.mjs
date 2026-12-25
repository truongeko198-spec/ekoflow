import { v4 as uuid } from 'uuid';
import { readVersionRangeBuffer } from '../cloud.mjs';
import { parseJson, serializeEmail } from '../db.mjs';
import { parseIcsToEvents, vnDayStartUtcMs } from './calendarEngine.mjs';

export function foldVi(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function tokenizeQuery(rawQuery) {
  const tokens = [];
  const src = String(rawQuery || '').trim();
  const re = /([a-zA-Z_]+:(?:"[^"]*"|'[^']*'|\S+)|"[^"]+"|'[^']+'|\S+)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    tokens.push(m[1]);
  }
  return tokens;
}

function stripQuotes(s) {
  const v = String(s || '').trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).trim();
  }
  return v;
}

export function parseMailSearchQuery(rawQuery) {
  const parsed = {
    from: [],
    to: [],
    subject: [],
    label: [],
    hasAttachment: false,
    beforeMs: null,
    afterMs: null,
    isStates: [],
    terms: [],
  };

  for (const rawTok of tokenizeQuery(rawQuery)) {
    const colonIdx = rawTok.indexOf(':');
    if (colonIdx > 0 && /^[a-zA-Z_]+$/.test(rawTok.slice(0, colonIdx))) {
      const op = rawTok.slice(0, colonIdx).toLowerCase();
      const val = stripQuotes(rawTok.slice(colonIdx + 1));
      if (!val) continue;
      if (op === 'from') {
        parsed.from.push(foldVi(val));
        continue;
      }
      if (op === 'to') {
        parsed.to.push(foldVi(val));
        continue;
      }
      if (op === 'subject') {
        parsed.subject.push(foldVi(val));
        continue;
      }
      if (op === 'label' || op === 'labels') {
        parsed.label.push(foldVi(val));
        continue;
      }
      if (op === 'has') {
        const lv = val.toLowerCase();
        if (lv === 'attachment' || lv === 'attachments' || lv === 'file') {
          parsed.hasAttachment = true;
        }
        continue;
      }
      if (op === 'is') {
        const lv = val.toLowerCase();
        if (['unread', 'read', 'starred', 'pinned', 'snoozed'].includes(lv)) {
          parsed.isStates.push(lv);
        }
        continue;
      }
      if (op === 'before') {
        const ms = /^\d{4}-\d{2}-\d{2}$/.test(val) ? vnDayStartUtcMs(val) : Date.parse(val);
        if (Number.isFinite(ms)) parsed.beforeMs = ms;
        continue;
      }
      if (op === 'after') {
        const ms = /^\d{4}-\d{2}-\d{2}$/.test(val) ? vnDayStartUtcMs(val) : Date.parse(val);
        if (Number.isFinite(ms)) parsed.afterMs = ms;
        continue;
      }
    }
    const cleanTerm = stripQuotes(rawTok);
    if (cleanTerm) parsed.terms.push(cleanTerm);
  }
  return parsed;
}

function buildFtsMatchExpr(terms) {
  const parts = [];
  for (const term of terms) {
    const folded = String(term || '')
      .replace(/[đĐ]/g, 'd')
      .trim();
    // Extract alphanumeric / Unicode letter-number runs for safe FTS5 MATCH prefix search
    const words = folded.match(/[\p{L}\p{N}_]+/gu);
    if (!words || words.length === 0) continue;
    for (const w of words) {
      parts.push(`"${w.replace(/"/g, '""')}"*`);
    }
  }
  return parts.join(' ');
}

export function searchEmailsWithOperators(db, { orgId = 'org-ekotech', userId, rawQuery, candidateRows }) {
  const parsed = parseMailSearchQuery(rawQuery);
  let rows = Array.isArray(candidateRows) ? candidateRows : [];

  if (parsed.terms.length > 0) {
    const matchExpr = buildFtsMatchExpr(parsed.terms);
    let ftsIdSet = null;
    if (matchExpr) {
      try {
        const hits = db
          .prepare(
            "SELECT id FROM emails_fts WHERE org_id = ? AND (owner_user_id = ? OR owner_user_id = 'all') AND emails_fts MATCH ? ORDER BY bm25(emails_fts) LIMIT 500",
          )
          .all(orgId || 'org-ekotech', userId, matchExpr);
        ftsIdSet = new Set(hits.map((h) => h.id));
      } catch {
        ftsIdSet = null;
      }
    }
    const foldedTerms = parsed.terms.map((t) => foldVi(t));
    rows = rows.filter((e) => {
      const ftsMatch = ftsIdSet ? ftsIdSet.has(e.id) : false;
      const blob = foldVi(
        `${e.subject || ''} ${e.from_name || ''} ${e.from_email || ''} ${e.body || ''} ${(e.to_emails || []).join(' ')} ${(e.cc_emails || []).join(' ')}`,
      );
      const substringMatch = foldedTerms.every((t) => blob.includes(t));
      return ftsMatch || substringMatch;
    });
  }

  if (parsed.from.length > 0) {
    rows = rows.filter((e) => {
      const src = foldVi(`${e.from_name || ''} ${e.from_email || ''}`);
      return parsed.from.every((needle) => src.includes(needle));
    });
  }

  if (parsed.to.length > 0) {
    rows = rows.filter((e) => {
      const dst = foldVi([...(e.to_emails || []), ...(e.cc_emails || []), ...(e.bcc_emails || [])].join(' '));
      return parsed.to.every((needle) => dst.includes(needle));
    });
  }

  if (parsed.subject.length > 0) {
    rows = rows.filter((e) => {
      const subj = foldVi(e.subject || '');
      return parsed.subject.every((needle) => subj.includes(needle));
    });
  }

  if (parsed.label.length > 0) {
    rows = rows.filter((e) => {
      const lbls = (Array.isArray(e.labels) ? e.labels : []).map((l) => foldVi(l));
      return parsed.label.every((needle) => lbls.some((l) => l === needle || l.includes(needle)));
    });
  }

  if (parsed.hasAttachment) {
    rows = rows.filter((e) => (e.cloud_files || []).length > 0 || Boolean(e.ics_raw));
  }

  for (const st of parsed.isStates) {
    if (st === 'unread') rows = rows.filter((e) => !e.is_read);
    else if (st === 'read') rows = rows.filter((e) => Boolean(e.is_read));
    else if (st === 'starred') rows = rows.filter((e) => Boolean(e.is_starred));
    else if (st === 'pinned') rows = rows.filter((e) => Boolean(e.is_pinned));
    else if (st === 'snoozed') rows = rows.filter((e) => Boolean(e.snoozed_until));
  }

  if (parsed.beforeMs !== null) {
    rows = rows.filter((e) => {
      const ms = Date.parse(e.created_at);
      return Number.isFinite(ms) && ms < parsed.beforeMs;
    });
  }

  if (parsed.afterMs !== null) {
    rows = rows.filter((e) => {
      const ms = Date.parse(e.created_at);
      return Number.isFinite(ms) && ms >= parsed.afterMs;
    });
  }

  return rows;
}

export const VALID_RULE_FIELDS = new Set(['subject', 'sender', 'to', 'body', 'has_attachment', 'attachment_name']);
export const VALID_RULE_OPERATORS = new Set(['contains', 'not_contains', 'equals', 'is']);
export const VALID_RULE_ACTIONS = new Set(['label', 'archive', 'star', 'mark_read', 'pin', 'spam', 'folder']);

export function normalizeMailRuleRow(r) {
  if (!r || typeof r !== 'object') return null;
  const matchMode = r.match_mode === 'any' ? 'any' : 'all';
  const rawConds = parseJson(r.conditions_json, []);
  const conditions = Array.isArray(rawConds) && rawConds.length > 0
    ? rawConds
        .filter((c) => c && VALID_RULE_FIELDS.has(c.field))
        .map((c) => ({
          field: c.field,
          operator: VALID_RULE_OPERATORS.has(c.operator) ? c.operator : (c.field === 'has_attachment' ? 'is' : 'contains'),
          value: String(c.value ?? '').trim(),
        }))
    : r.match_field && VALID_RULE_FIELDS.has(r.match_field) && String(r.match_value ?? '').trim() !== ''
      ? [{
          field: r.match_field,
          operator: r.match_field === 'has_attachment' ? 'is' : 'contains',
          value: String(r.match_value ?? '').trim(),
        }]
      : [];

  const rawActions = parseJson(r.actions_json, []);
  const actions = Array.isArray(rawActions) && rawActions.length > 0
    ? rawActions
        .filter((a) => a && VALID_RULE_ACTIONS.has(a.type))
        .map((a) => ({ type: a.type, value: String(a.value ?? '').trim() }))
    : r.action_type && VALID_RULE_ACTIONS.has(r.action_type)
      ? [{ type: r.action_type, value: String(r.action_value ?? '').trim() }]
      : [];

  return {
    ...r,
    match_mode: matchMode,
    conditions,
    actions,
    enabled: Boolean(r.enabled),
  };
}

export function evaluateMailRuleConditions(rule, row) {
  const conds = Array.isArray(rule?.conditions) ? rule.conditions : [];
  if (conds.length === 0) return false;

  const subjectFold = foldVi(row.subject || '');
  const senderFold = foldVi(`${row.from_name || ''} ${row.from_email || ''}`);
  const toFold = foldVi(`${row.to_emails_json || ''} ${row.cc_emails_json || ''}`);
  const bodyFold = foldVi(row.body || '');
  const attachments = parseJson(row.attachments_json, []);
  const cloudFiles = parseJson(row.cloud_files_json, []);
  const allAttachmentNames = [
    ...(Array.isArray(attachments) ? attachments : []).map((a) => String(a?.original_name || a?.filename || a?.name || '')),
    ...(Array.isArray(cloudFiles) ? cloudFiles : []).map((f) => String(f?.name || f?.original_name || '')),
  ].filter(Boolean);
  const hasAtt = allAttachmentNames.length > 0 || (Array.isArray(attachments) && attachments.length > 0) || (Array.isArray(cloudFiles) && cloudFiles.length > 0);
  const attNamesFold = foldVi(allAttachmentNames.join(' '));

  const checkOne = (c) => {
    const field = c.field;
    const op = c.operator || 'contains';
    const rawVal = String(c.value ?? '').trim();
    const needle = foldVi(rawVal);

    if (field === 'has_attachment') {
      const wantYes = !['false', '0', 'no', 'none'].includes(rawVal.toLowerCase());
      return op === 'not_contains' ? hasAtt !== wantYes : hasAtt === wantYes;
    }
    if (!needle) return false;

    let haystack = subjectFold;
    if (field === 'sender') haystack = senderFold;
    else if (field === 'to') haystack = toFold;
    else if (field === 'body') haystack = bodyFold;
    else if (field === 'attachment_name') haystack = attNamesFold;

    if (op === 'not_contains') return !haystack.includes(needle);
    if (op === 'equals') {
      if (field === 'sender') {
        return foldVi(row.from_email || '').trim() === needle || foldVi(row.from_name || '').trim() === needle || haystack.trim() === needle;
      }
      if (field === 'attachment_name') {
        return allAttachmentNames.some((n) => foldVi(n).trim() === needle);
      }
      return haystack.trim() === needle;
    }
    return haystack.includes(needle);
  };

  return rule.match_mode === 'any' ? conds.some(checkOne) : conds.every(checkOne);
}

export function applyMailRulesToEmail(db, { orgId = 'org-ekotech', userId, emailId }) {
  const oid = orgId || 'org-ekotech';
  if (!userId || !emailId) return { changed: false, email: null };

  const row = db
    .prepare("SELECT * FROM emails WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND owner_user_id = ?")
    .get(emailId, oid, userId);
  if (!row) return { changed: false, email: null };

  const rawRules = db
    .prepare(
      "SELECT * FROM email_rules WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ? AND enabled = 1 ORDER BY created_at ASC",
    )
    .all(oid, userId);
  if (rawRules.length === 0) return { changed: false, email: serializeEmail(row) };

  const labels = [...parseJson(row.labels_json, [])];
  let nextFolder = row.folder;
  let nextStarred = Number(row.is_starred || 0);
  let nextRead = Number(row.is_read || 0);
  let nextPinned = Number(row.is_pinned || 0);
  let nextCustomFolder = row.custom_folder_id || null;
  let changed = false;

  const now = new Date().toISOString();

  for (const rawRule of rawRules) {
    const rule = normalizeMailRuleRow(rawRule);
    if (!rule || !evaluateMailRuleConditions(rule, row)) continue;

    for (const act of rule.actions) {
      const actionType = act.type;
      const actionValue = String(act.value || '').trim();
      if (actionType === 'label' && actionValue) {
        if (!labels.some((l) => foldVi(l) === foldVi(actionValue))) {
          labels.push(actionValue);
          changed = true;
        }
        db.prepare(
          'INSERT OR IGNORE INTO mail_labels (id, org_id, user_id, name, color, created_at) VALUES (?,?,?,?,?,?)',
        ).run(`mlbl-${uuid().slice(0, 8)}`, oid, userId, actionValue.slice(0, 40), '#0052FF', now);
      } else if (actionType === 'archive' && nextFolder === 'inbox') {
        nextFolder = 'archive';
        changed = true;
      } else if (actionType === 'spam' && nextFolder === 'inbox') {
        nextFolder = 'spam';
        changed = true;
      } else if (actionType === 'star' && !nextStarred) {
        nextStarred = 1;
        changed = true;
      } else if (actionType === 'mark_read' && !nextRead) {
        nextRead = 1;
        changed = true;
      } else if (actionType === 'pin' && !nextPinned) {
        nextPinned = 1;
        changed = true;
      } else if (actionType === 'folder' && actionValue) {
        const fld = db
          .prepare("SELECT id FROM mail_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND user_id = ?")
          .get(actionValue, oid, userId);
        if (fld && nextCustomFolder !== fld.id) {
          nextCustomFolder = fld.id;
          changed = true;
        }
      }
    }
  }

  if (changed) {
    db.prepare(
      'UPDATE emails SET folder = ?, labels_json = ?, is_starred = ?, is_read = ?, is_pinned = ?, custom_folder_id = ? WHERE id = ?',
    ).run(nextFolder, JSON.stringify(labels), nextStarred, nextRead, nextPinned, nextCustomFolder, row.id);
  }

  const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(row.id));
  return { changed, email: updated };
}

function unfoldIcsLines(rawText) {
  return String(rawText || '')
    .replace(/\r\n[ \t]/g, '')
    .replace(/\n[ \t]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function parseRawIcsMetadata(rawText) {
  const lines = unfoldIcsLines(rawText).split('\n');
  let uid = '';
  let method = 'REQUEST';
  let organizer = '';
  let sequence = 0;
  const attendees = [];
  const attendeeStatuses = [];
  let inEvent = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const upper = trimmed.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true;
      continue;
    }
    if (upper === 'END:VEVENT') break;
    if (!inEvent && upper.startsWith('METHOD:')) {
      method = trimmed.slice(7).trim().toUpperCase();
      continue;
    }
    if (!inEvent) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    const head = trimmed.slice(0, colon);
    const key = head.split(';')[0].toUpperCase();
    const val = trimmed.slice(colon + 1).trim();
    if (key === 'UID' && !uid) uid = val;
    else if (key === 'SEQUENCE') sequence = Number.parseInt(val, 10) || 0;
    else if (key === 'ORGANIZER' && !organizer) organizer = val.replace(/^mailto:/i, '').trim();
    else if (key === 'ATTENDEE') {
      const addr = val.replace(/^mailto:/i, '').trim();
      if (addr && !attendees.includes(addr)) attendees.push(addr);
      const ps = head.match(/;PARTSTAT=([A-Za-z-]+)/i);
      if (addr) attendeeStatuses.push({ email: addr, partstat: ps ? ps[1].toUpperCase() : 'NEEDS-ACTION' });
    }
  }
  return { uid, method, organizer, attendees, attendeeStatuses, sequence };
}

export function extractIcsInvite(db, { ics_raw = null, body_text = '', cloud_files = [], attachments = [] } = {}) {
  let raw = typeof ics_raw === 'string' && ics_raw.includes('BEGIN:VCALENDAR') ? ics_raw : null;

  if (!raw && Array.isArray(attachments)) {
    for (const att of attachments) {
      const fname = String(att?.filename || '').toLowerCase();
      const ctype = String(att?.contentType || '').toLowerCase();
      if (ctype.includes('text/calendar') || fname.endsWith('.ics')) {
        const txt = Buffer.isBuffer(att.content) ? att.content.toString('utf8') : String(att.content || '');
        if (txt.includes('BEGIN:VCALENDAR')) {
          raw = txt;
          break;
        }
      }
    }
  }

  if (!raw && Array.isArray(cloud_files) && db) {
    for (const cf of cloud_files) {
      const fname = String(cf?.name || '').toLowerCase();
      const ctype = String(cf?.mime_type || '').toLowerCase();
      if (!cf?.id || (!fname.endsWith('.ics') && !ctype.includes('text/calendar'))) continue;
      try {
        const ver = db
          .prepare(
            `SELECT cfv.* FROM cloud_files c
             JOIN cloud_file_versions cfv ON cfv.file_id = c.id AND cfv.version_num = c.current_version_num
             WHERE c.id = ? LIMIT 1`,
          )
          .get(cf.id);
        if (ver && Number(ver.size_bytes || 0) > 0 && Number(ver.size_bytes) <= 512_000) {
          const txt = readVersionRangeBuffer(ver, 0, Number(ver.size_bytes) - 1).toString('utf8');
          if (txt.includes('BEGIN:VCALENDAR')) {
            raw = txt;
            break;
          }
        }
      } catch {}
    }
  }

  if (!raw && typeof body_text === 'string') {
    const m = body_text.match(/BEGIN:VCALENDAR[\s\S]*?END:VCALENDAR/i);
    if (m) raw = m[0];
  }

  if (!raw) return null;

  const parsedEvents = parseIcsToEvents(raw);
  if (!parsedEvents || parsedEvents.length === 0) return null;

  const first = parsedEvents[0];
  const meta = parseRawIcsMetadata(raw);

  return {
    ics_raw: raw,
    ics_event: {
      uid: meta.uid || null,
      method: meta.method || 'REQUEST',
      title: first.title || 'Lời mời họp',
      description: first.description || '',
      start_at: first.start_at,
      end_at: first.end_at,
      all_day: Boolean(first.all_day),
      timezone: first.timezone || 'Asia/Ho_Chi_Minh',
      rrule: first.rrule || null,
      room_or_link: first.room_or_link || '',
      organizer: meta.organizer || '',
      attendees: meta.attendees || [],
      attendee_statuses: meta.attendeeStatuses || [],
      sequence: meta.sequence || 0,
      rsvp_status: 'pending',
    },
  };
}
