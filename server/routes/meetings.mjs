import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { v4 as uuid } from 'uuid';
import { canAccessChannel, parseJson, serializeTask, UPLOADS_DIR, withTransaction } from '../db.mjs';
import { getUserOrgId, hasPermission, requirePermission, writeAudit } from '../auth.mjs';
import { decryptSecret, encryptFileInPlace, encryptSecret, getEncryptedFileMeta, readEncryptedFileRange, secretAad } from '../cryptoVault.mjs';
import { assertOrgStorageQuota } from '../cloud.mjs';
import { autoLinkEntities, docBroadcastMeta } from './knowledgePro.mjs';
import { canAccessHuddle, requireHuddleMember, requireOrgRow } from '../utils/guards.mjs';
import { getPlanCallLimits, vnMonthKey, vnMonthStartIso } from '../utils/planConfig.mjs';
import { createLivekitToken, livekitClientUrl } from '../utils/livekitToken.mjs';
import { getRequestLocale, t as tServer } from '../utils/i18n.mjs';
import {
  countUnseenMissedCalls,
  ensureCallInvitesTable,
  finalizeMissedCalls,
  listCallHistory,
  markCallAnswered,
  markCallDeclined,
  markMissedCallsSeen,
  recordCallInvite,
} from '../utils/callInvites.mjs';

const DEFAULT_WORKPLACE_FAVORITES = ['approvals', 'attendance', 'tasks', 'goals'];
const ALLOWED_REACTIONS = new Set(['👍', '👏', '❤️', '😂', '🎉', '🔥']);
// Peer-to-peer calls send every stream to every participant, so they stop at five people.
// Larger calls need the SFU.
export const MAX_MEETING_PARTICIPANTS = 5;
export const MAX_MEETING_DURATION_MINUTES = 45;

function genMeetingCode() {
  const n = () => String(Math.floor(100 + Math.random() * 900));
  return `${n()}-${n()}-${n()}`;
}

function buildBlock(type, text, extra = {}) {
  return { id: `blk-${uuid().slice(0, 8)}`, type, text, ...extra };
}

export function notesMdToBlocks(md = '') {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (line.startsWith('### ')) {
      blocks.push(buildBlock('h3', line.slice(4).trim()));
    } else if (line.startsWith('## ')) {
      blocks.push(buildBlock('h2', line.slice(3).trim()));
    } else if (line.startsWith('# ')) {
      blocks.push(buildBlock('h1', line.slice(2).trim()));
    } else if (/^- \[[xX]\] /.test(line)) {
      blocks.push(buildBlock('todo', line.slice(6).trim(), { checked: true }));
    } else if (/^- \[ \] /.test(line)) {
      blocks.push(buildBlock('todo', line.slice(6).trim(), { checked: false }));
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      blocks.push(buildBlock('bullet', line.slice(2).trim()));
    } else {
      blocks.push(buildBlock('p', line.trim()));
    }
  }
  if (blocks.length === 0) {
    blocks.push(buildBlock('p', 'Chưa có nội dung ghi chú.'));
  }
  return blocks;
}

export function createMeetingsRouter({
  db,
  requireAuth,
  broadcast,
  closeRtcRoom = () => {},
  serializeHuddle,
  serializeDoc,
  enrichMessageForUser,
  serializeMessageForBroadcast,
  getUserOrgId,
  createNotification,
  getRoomPeers = () => [],
}) {
  const router = express.Router();
  ensureCallInvitesTable(db);

  // Cuộc gọi không ai bắt máy thành cuộc gọi nhỡ: báo cho người được gọi và đóng màn hình chuông.
  const notifyMissedCalls = (rows) => {
    for (const r of rows) {
      const orgId = r.org_id || 'org-ekotech';
      const caller = db.prepare('SELECT name FROM users WHERE id = ?').get(r.caller_id);
      const callerName = caller?.name || 'Đồng nghiệp';
      try {
        if (createNotification) {
          createNotification(db, broadcast, {
            user_id: r.callee_id,
            org_id: orgId,
            type: 'call',
            title_key: 'notifications.missedCallTitle',
            title_params: { caller: callerName },
            body_key: 'notifications.missedCallBody',
            body_params: { title: r.title || 'EkoFlow Call' },
            target_tab: 'meetings',
            target_id: r.huddle_id,
            urgent: false,
          });
        }
      } catch (err) {
        console.warn('[calls] missed-call notification failed:', err?.message || err);
      }
      broadcast('call:dismissed', { user_id: r.callee_id, huddle_id: r.huddle_id }, null, { orgId });
      broadcast('call:missed', {
        user_id: r.callee_id,
        huddle_id: r.huddle_id,
        caller_id: r.caller_id,
        caller_name: callerName,
        title: r.title,
        missed_count: countUnseenMissedCalls(db, r.callee_id, orgId),
      }, null, { orgId });
    }
  };
  const finishRinging = (huddleId) => {
    try {
      notifyMissedCalls(finalizeMissedCalls(db, { huddleId }));
    } catch {}
  };
  const missedTimer = setInterval(() => {
    try {
      notifyMissedCalls(finalizeMissedCalls(db));
    } catch {}
  }, 5000);
  missedTimer.unref?.();

  const resolveOrgId = (req) => (getUserOrgId ? getUserOrgId(req) : req?.user?.active_org_id || 'org-ekotech');
  const getOrgHuddle = (req, huddleId) => {
    const row = db.prepare('SELECT * FROM huddles WHERE id = ?').get(huddleId);
    if (!row) return null;
    if ((row.org_id || 'org-ekotech') !== resolveOrgId(req)) return null;
    return row;
  };
  const getOrgCallLimits = (orgId) => {
    const org = db.prepare('SELECT plan FROM organizations WHERE id = ?').get(orgId);
    return { plan: org?.plan || '', ...getPlanCallLimits(org?.plan) };
  };
  // Call minutes this month for one company: wall-clock length of each call, capped at its limit.
  const monthlyCallMinutesUsed = (orgId, nowMs = Date.now()) => {
    const since = vnMonthStartIso(nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(MAX(0, MIN(
            (julianday(COALESCE(ended_at, ?)) - julianday(started_at)) * 1440,
            COALESCE(max_duration_minutes, ?)
          ))), 0) AS m
         FROM huddles WHERE COALESCE(org_id, 'org-ekotech') = ? AND started_at >= ?`,
      )
      .get(nowIso, MAX_MEETING_DURATION_MINUTES, orgId, since);
    return Math.ceil(Number(row?.m || 0));
  };
  const getOrgRelayUsage = (orgId, nowMs = Date.now()) => {
    const limits = getOrgCallLimits(orgId);
    const monthKey = vnMonthKey(nowMs);
    const row = db
      .prepare('SELECT COALESCE(SUM(total_bytes), 0) AS total FROM rtc_relay_usage WHERE org_id = ? AND month_key = ?')
      .get(orgId, monthKey);
    const usedBytes = Math.max(0, Number(row?.total || 0));
    const quotaBytes = limits.relayQuotaBytes;
    const exceeded = quotaBytes != null && usedBytes >= quotaBytes;
    return {
      month_key: monthKey,
      used_bytes: usedBytes,
      quota_bytes: quotaBytes,
      remaining_bytes: quotaBytes == null ? null : Math.max(0, quotaBytes - usedBytes),
      exceeded,
    };
  };
  const callUsageFor = (orgId) => {
    const limits = getOrgCallLimits(orgId);
    const used = monthlyCallMinutesUsed(orgId);
    const relay = getOrgRelayUsage(orgId);
    return {
      plan: limits.plan,
      tier: limits.tier,
      max_participants: effectiveCallCap(orgId, limits.maxParticipants),
      plan_max_participants: limits.maxParticipants,
      max_duration_minutes: limits.maxMinutes,
      monthly_minutes: limits.monthlyMinutes,
      used_minutes: used,
      remaining_minutes: limits.monthlyMinutes == null ? null : Math.max(0, limits.monthlyMinutes - used),
      period_start: vnMonthStartIso(),
      relay_used_bytes: relay.used_bytes,
      relay_quota_bytes: relay.quota_bytes,
      relay_exceeded: relay.exceeded,
    };
  };
  const expiredMessage = (row, locale = 'vi') =>
    tServer(locale, 'meetings.expiredLimit', {
      maxMinutes: Number(row?.max_duration_minutes || MAX_MEETING_DURATION_MINUTES),
    });

  const isHuddleExpired = (row) => {
    if (!row) return false;
    const expMs = row.expires_at
      ? new Date(row.expires_at).getTime()
      : new Date(row.started_at || Date.now()).getTime() + Number(row.max_duration_minutes || MAX_MEETING_DURATION_MINUTES) * 60 * 1000;
    return Number.isFinite(expMs) && expMs <= Date.now();
  };
  const closeExpiredHuddle = (row, reason = null) => {
    if (!row) return;
    const maxMinutes = Number(row.max_duration_minutes || MAX_MEETING_DURATION_MINUTES);
    reason = reason || tServer('vi', 'meetings.reachedLimit', { maxMinutes });
    const nowIso = new Date().toISOString();
    const orgId = row.org_id || 'org-ekotech';
    db.prepare('UPDATE huddles SET active = 0, ended_at = COALESCE(ended_at, ?) WHERE id = ?').run(nowIso, row.id);
    closeRtcRoom(row.id, reason);
    broadcast('huddle:expired', { huddle_id: row.id, org_id: orgId, reason }, null, { orgId });
    broadcast('huddle:updated', { id: row.id, channel_id: row.channel_id, active: false, ended: true }, null, { orgId });
    broadcast('call:dismissed', { huddle_id: row.id }, null, { orgId });
    finishRinging(row.id);
  };

  // Background 15s sweeper to automatically end meetings that exceed 60 minutes
  const expiryTimer = setInterval(() => {
    try {
      const nowIso = new Date().toISOString();
      const activeRows = db.prepare('SELECT * FROM huddles WHERE active = 1').all();
      for (const row of activeRows) {
        const expIso =
          row.expires_at ||
          new Date(
            new Date(row.started_at || nowIso).getTime() +
              Number(row.max_duration_minutes || MAX_MEETING_DURATION_MINUTES) * 60 * 1000,
          ).toISOString();
        if (expIso <= nowIso) {
          closeExpiredHuddle(row);
        }
      }
    } catch {}
  }, 15000);
  expiryTimer.unref?.();

  const recordingsDir = path.join(UPLOADS_DIR, 'recordings');
  fs.mkdirSync(recordingsDir, { recursive: true });

  const uploadRecording = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, recordingsDir),
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || '').slice(0, 12) || '.webm';
        cb(null, `rec-${Date.now()}-${uuid().slice(0, 8)}${ext}`);
      },
    }),
    limits: { fileSize: 200 * 1024 * 1024, files: 1 },
  });

  const enrichHuddle = (row) => {
    if (!row) return null;
    const base = serializeHuddle(row);
    const cntRow = db.prepare('SELECT COUNT(*) as c FROM huddle_messages WHERE huddle_id = ?').get(row.id);
    return {
      ...base,
      message_count: Number(cntRow?.c || 0),
    };
  };

  // Lịch sử cuộc gọi của người dùng: gọi đi, gọi đến, nhỡ, từ chối.
  router.get('/api/calls/history', requireAuth, (req, res) => {
    const orgId = resolveOrgId(req);
    const items = listCallHistory(db, req.user.id, {
      orgId,
      limit: req.query.limit,
      before: req.query.before ? String(req.query.before) : null,
    });
    res.json({ items, missed_unseen: countUnseenMissedCalls(db, req.user.id, orgId) });
  });

  router.get('/api/calls/usage', requireAuth, (req, res) => {
    res.json(callUsageFor(resolveOrgId(req)));
  });

  router.get('/api/calls/missed-count', requireAuth, (req, res) => {
    res.json({ missed_unseen: countUnseenMissedCalls(db, req.user.id, resolveOrgId(req)) });
  });

  router.post('/api/calls/missed/seen', requireAuth, (req, res) => {
    const changed = markMissedCallsSeen(db, req.user.id);
    res.json({ ok: true, marked: changed, missed_unseen: 0 });
  });

  // List active and past calls for the current organization (ACL-filtered)
  router.get('/api/huddles', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db
      .prepare("SELECT * FROM huddles WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY started_at DESC LIMIT 60")
      .all(orgId)
      .filter((row) => canAccessHuddle(db, row, req.user, canAccessChannel, parseJson).ok);
    const enriched = rows.map(enrichHuddle);
    res.json({
      active: enriched.filter((h) => h.active),
      history: enriched.filter((h) => !h.active),
    });
  });

  // Get detailed huddle info + chat transcript (org-isolated + ACL)
  router.get('/api/huddles/:id', requireAuth, (req, res) => {
    const row = getOrgHuddle(req, req.params.id);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, row, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const messages = db
      .prepare('SELECT id, huddle_id, user_id, content, kind, created_at FROM huddle_messages WHERE huddle_id = ? ORDER BY created_at ASC')
      .all(row.id);
    res.json({
      huddle: enrichHuddle(row),
      messages,
    });
  });

  // Posts only into a channel of the call's company that the caller can read.
  const postableHuddleChannel = (huddle, user) => {
    const ch = requireOrgRow(db, 'channels', huddle.channel_id, huddle.org_id || 'org-ekotech');
    return ch && canAccessChannel(ch, user) ? ch : null;
  };

  // Start an instant or calendar-linked video call + auto-create linked EkoDocs note (max 5 users, 60 min)
  router.post('/api/huddles/start', requireAuth, (req, res) => {
    const orgId = resolveOrgId(req);
    const {
      channel_id = '',
      title = 'Cuộc họp nhanh',
      calendar_event_id = null,
      participant_ids = [],
    } = req.body || {};

    let resolvedChannelId = String(channel_id || '').trim();
    const channelPicked = Boolean(resolvedChannelId) && !(resolvedChannelId === 'ch-general' && orgId !== 'org-ekotech');
    if (!resolvedChannelId || (resolvedChannelId === 'ch-general' && orgId !== 'org-ekotech')) {
      const defCh = db
        .prepare("SELECT id FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? AND visibility = 'public' ORDER BY created_at ASC LIMIT 1")
        .get(orgId);
      resolvedChannelId = defCh?.id || '';
    }

    if (calendar_event_id) {
      const ev = requireOrgRow(db, 'calendar_events', calendar_event_id, orgId);
      if (!ev) return res.status(404).json({ error: 'Không tìm thấy sự kiện lịch liên kết' });
      const evAtts = parseJson(ev.attendees_json, []);
      if (ev.creator_id !== req.user.id && (!Array.isArray(evAtts) || !evAtts.includes(req.user.id))) {
        return res.status(403).json({ error: 'Bạn không có trong danh sách tham dự sự kiện này' });
      }
    }
    // The call's channel is where its summary and action list get posted, so it must be a
    // channel of this company that the caller can read, with or without a calendar event.
    if (resolvedChannelId) {
      const chRow = requireOrgRow(db, 'channels', resolvedChannelId, orgId);
      const reachable = Boolean(chRow) && canAccessChannel(chRow, req.user);
      if (!reachable && (channelPicked || !calendar_event_id)) {
        if (!chRow) return res.status(404).json({ error: 'Không tìm thấy kênh cho cuộc họp này' });
        return res.status(403).json({ error: 'Bạn không có quyền mở cuộc họp trong kênh này' });
      }
      // A calendar call with no channel chosen simply has none if the default one is out of reach.
      if (!reachable) resolvedChannelId = '';
    }

    const callLimits = getOrgCallLimits(orgId);
    if (callLimits.monthlyMinutes != null) {
      const usedMinutes = monthlyCallMinutesUsed(orgId);
      if (usedMinutes >= callLimits.monthlyMinutes) {
        return res.status(429).json({
          code: 'CALL_MINUTES_EXHAUSTED',
          error: `Công ty đã dùng hết ${callLimits.monthlyMinutes} phút gọi của tháng này theo gói ${callLimits.plan || 'hiện tại'}. Hãy nâng gói hoặc chờ sang tháng sau.`,
          used_minutes: usedMinutes,
          monthly_minutes: callLimits.monthlyMinutes,
        });
      }
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + callLimits.maxMinutes * 60 * 1000).toISOString();
    // Only remove caller from their own previous active huddles so other org huddles stay running concurrently
    const priorActive = db
      .prepare("SELECT * FROM huddles WHERE active = 1 AND COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    for (const prev of priorActive) {
      const prevParts = parseJson(prev.participants_json, []);
      if (!prevParts.includes(req.user.id)) continue;
      const remaining = prevParts.filter((uid) => uid !== req.user.id);
      const prevStates = parseJson(prev.status_json, {});
      delete prevStates[req.user.id];
      if (remaining.length === 0) {
        db.prepare('UPDATE huddles SET participants_json = ?, status_json = ?, active = 0, ended_at = COALESCE(ended_at, ?) WHERE id = ?')
          .run('[]', JSON.stringify(prevStates), now, prev.id);
        closeRtcRoom(prev.id, 'Phòng họp đã kết thúc');
        broadcast('huddle:updated', { id: prev.id, channel_id: prev.channel_id, active: false, ended: true }, null, { orgId });
        broadcast('call:dismissed', { huddle_id: prev.id }, null, { orgId });
        finishRinging(prev.id);
      } else {
        db.prepare('UPDATE huddles SET participants_json = ?, status_json = ? WHERE id = ?')
          .run(JSON.stringify(remaining), JSON.stringify(prevStates), prev.id);
        broadcast('huddle:updated', enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(prev.id)), null, { orgId });
      }
    }

    const id = `hud-${uuid().slice(0, 8)}`;
    const meetingCode = genMeetingCode();
    const docId = `doc-call-${uuid().slice(0, 8)}`;
    const cleanTitle = String(title || 'Cuộc họp nhanh').trim();
    const dateLabel = new Date(now).toLocaleDateString('vi-VN');
    const initialNotes = [
      `# Biên bản: ${cleanTitle}`,
      '',
      '## Nội dung trao đổi',
      '- ',
      '',
      '## Việc cần làm',
      '- [ ] ',
    ].join('\n');
    const blocks = notesMdToBlocks(initialNotes);

    db.prepare(
      'INSERT INTO docs (id, title, emoji, category, blocks_json, author_id, updated_at, created_at, org_id, doc_type, folder, visibility, doc_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      docId,
      `Biên bản: ${cleanTitle} (${dateLabel})`,
      '📝',
      'Biên bản họp',
      JSON.stringify(blocks),
      req.user.id,
      now,
      now,
      orgId,
      'note',
      'Biên bản họp',
      'org',
      'published',
    );

    const initialParticipants = [req.user.id];
    const initialStates = {
      [req.user.id]: { muted: false, camOn: false, screenOn: false, handRaised: false },
    };

    db.prepare(
      `INSERT INTO huddles (id, org_id, channel_id, title, host_id, participants_json, active, started_at, expires_at, max_participants, max_duration_minutes, meeting_code, status_json, notes_md, notes_doc_id, calendar_event_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      resolvedChannelId,
      cleanTitle,
      req.user.id,
      JSON.stringify(initialParticipants),
      1,
      now,
      expiresAt,
      effectiveCallCap(orgId, callLimits.maxParticipants),
      callLimits.maxMinutes,
      meetingCode,
      JSON.stringify(initialStates),
      initialNotes,
      docId,
      calendar_event_id || null,
    );

    const createdDoc = serializeDoc(db.prepare('SELECT * FROM docs WHERE id = ?').get(docId));
    const createdHuddle = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(id));

    const invitees = new Set(Array.isArray(participant_ids) ? participant_ids.filter(Boolean) : []);
    if (invitees.size === 0 && resolvedChannelId) {
      const ch = db.prepare('SELECT id, type FROM channels WHERE id = ?').get(resolvedChannelId);
      if (ch?.type === 'dm') {
        const members = db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ?').all(resolvedChannelId);
        for (const m of members) {
          if (m?.user_id) invitees.add(m.user_id);
        }
      }
    }

    for (const uid of invitees) {
      if (!uid || uid === req.user.id || uid === 'u-ekobot') continue;
      if (createNotification) {
        createNotification(db, broadcast, {
          user_id: uid,
          org_id: orgId,
          type: 'call',
          title: `Cuộc gọi đến: ${cleanTitle}`,
          body: `${req.user.name} đang gọi bạn vào phòng họp (Mã: ${meetingCode}).`,
          target_tab: 'meetings',
          target_id: id,
          urgent: true,
        });
      }
      broadcast('call:incoming', {
        user_id: uid,
        huddle_id: id,
        title: cleanTitle,
        meeting_code: meetingCode,
        channel_id: resolvedChannelId,
        caller_id: req.user.id,
        caller_name: req.user.name,
        caller_initials: req.user.avatar_initials || 'ET',
        caller_color: req.user.avatar_color || '#0052FF',
        started_at: now,
      }, null, { orgId });
      recordCallInvite(db, { orgId, huddleId: id, channelId: resolvedChannelId, title: cleanTitle, callerId: req.user.id, calleeId: uid, now });
    }

    if (createdDoc) {
      const rawCreatedDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(createdDoc.id);
      broadcast('doc:created', docBroadcastMeta(createdDoc), null, { orgId, docRow: rawCreatedDoc || createdDoc });
    }
    broadcast('huddle:updated', createdHuddle, null, { orgId });
    res.status(201).json(createdHuddle);
  });

  // Join an active call by 9-digit meeting code (enforces max 5 participants & 60 min cap)
  router.post('/api/huddles/join-code', requireAuth, (req, res) => {
    const orgId = resolveOrgId(req);
    const digits = String(req.body?.code || '').replace(/\D/g, '');
    if (!digits) {
      return res.status(400).json({ error: 'Vui lòng nhập mã cuộc họp' });
    }
    const activeRows = db
      .prepare("SELECT * FROM huddles WHERE active = 1 AND COALESCE(org_id, 'org-ekotech') = ?")
      .all(orgId);
    const match = activeRows.find((r) => String(r.meeting_code || '').replace(/\D/g, '') === digits);
    if (!match) {
      return res.status(404).json({ error: 'Không tìm thấy phòng họp đang diễn ra với mã này' });
    }
    const access = canAccessHuddle(db, match, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    if (isHuddleExpired(match)) {
      closeExpiredHuddle(match);
      const maxMinutes = Number(match.max_duration_minutes || MAX_MEETING_DURATION_MINUTES);
      return res.status(410).json({ error: expiredMessage(match, getRequestLocale(req, db)), code: 'CALL_EXPIRED', params: { maxMinutes } });
    }

    const participants = parseJson(match.participants_json, []);
    const maxCap = Number(match.max_participants || MAX_MEETING_PARTICIPANTS);
    if (!participants.includes(req.user.id)) {
      if (participants.length >= maxCap) {
        return res.status(403).json({
          code: 'CALL_ROOM_FULL',
          max_participants: maxCap,
          params: { limit: maxCap },
          error: `Phòng họp đã đạt giới hạn tối đa ${maxCap}/${maxCap} người tham gia.`,
        });
      }
      participants.push(req.user.id);
    }
    const states = parseJson(match.status_json, {});
    if (!states[req.user.id]) {
      states[req.user.id] = { muted: false, camOn: false, screenOn: false, handRaised: false };
    }
    db.prepare('UPDATE huddles SET participants_json = ?, status_json = ? WHERE id = ?').run(
      JSON.stringify(participants),
      JSON.stringify(states),
      match.id,
    );
    markCallAnswered(db, match.id, req.user.id);
    const updated = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(match.id));
    broadcast('huddle:updated', updated, null, { orgId });
    res.json(updated);
  });

  // Token for the SFU room of a call the user has already joined.
  router.post('/api/huddles/:id/sfu-token', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    if (!existing.active || isHuddleExpired(existing)) return res.status(410).json({ error: expiredMessage(existing) });
    const participants = parseJson(existing.participants_json, []);
    if (!participants.includes(req.user.id)) return res.status(403).json({ error: 'Bạn cần vào phòng họp trước', code: 'NOT_IN_CALL' });
    const orgId = existing.org_id || 'org-ekotech';
    const sfu = resolveSfuConfig(orgId);
    if (!sfu) return res.status(409).json({ error: 'Công ty chưa cấu hình máy chủ họp nhiều người', code: 'SFU_NOT_CONFIGURED' });
    const remainingSec = existing.expires_at ? Math.floor((new Date(existing.expires_at).getTime() - Date.now()) / 1000) : 6 * 3600;
    const room = `${orgId}--${existing.id}`;
    const token = createLivekitToken({
      apiKey: sfu.apiKey,
      apiSecret: sfu.apiSecret,
      identity: req.user.id,
      name: req.user.name || req.user.email || req.user.id,
      room,
      ttlSeconds: Math.min(12 * 3600, Math.max(60, remainingSec + 60)),
      metadata: JSON.stringify({ user_id: req.user.id }),
    });
    res.json({ url: sfu.url, token, room });
  });

  // Join call by ID (org-isolated, ACL checked, max 5 participants & 60 min cap)
  router.post('/api/huddles/:id/join', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    if (!existing.active || isHuddleExpired(existing)) {
      if (existing.active) closeExpiredHuddle(existing);
      const maxMinutes = Number(existing.max_duration_minutes || MAX_MEETING_DURATION_MINUTES);
      return res.status(410).json({ error: expiredMessage(existing, getRequestLocale(req, db)), code: 'CALL_EXPIRED', params: { maxMinutes } });
    }
    const orgId = existing.org_id || 'org-ekotech';
    const participants = parseJson(existing.participants_json, []);
    const maxCap = Number(existing.max_participants || MAX_MEETING_PARTICIPANTS);
    if (!participants.includes(req.user.id)) {
      if (participants.length >= maxCap) {
        return res.status(403).json({
          code: 'CALL_ROOM_FULL',
          max_participants: maxCap,
          params: { limit: maxCap },
          error: `Phòng họp đã đạt giới hạn tối đa ${maxCap}/${maxCap} người tham gia.`,
        });
      }
      participants.push(req.user.id);
    }
    const states = parseJson(existing.status_json, {});
    if (!states[req.user.id]) {
      states[req.user.id] = { muted: false, camOn: false, screenOn: false, handRaised: false };
    }
    db.prepare('UPDATE huddles SET participants_json = ?, status_json = ? WHERE id = ?').run(
      JSON.stringify(participants),
      JSON.stringify(states),
      req.params.id,
    );
    markCallAnswered(db, req.params.id, req.user.id);
    const updated = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(req.params.id));
    broadcast('call:dismissed', { user_id: req.user.id, huddle_id: req.params.id }, null, { orgId });
    broadcast('huddle:updated', updated, null, { orgId });
    res.json(updated);
  });

  // Leave call (closes call if last participant leaves)
  router.post('/api/huddles/:id/leave', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const rawParticipants = parseJson(existing.participants_json, []);
    if (!rawParticipants.includes(req.user.id)) {
      return res.status(403).json({ error: 'Bạn không ở trong phòng họp này' });
    }
    const orgId = existing.org_id || 'org-ekotech';
    const participants = rawParticipants.filter((uid) => uid !== req.user.id);
    const states = parseJson(existing.status_json, {});
    delete states[req.user.id];

    if (participants.length === 0) {
      const now = new Date().toISOString();
      db.prepare('UPDATE huddles SET participants_json = ?, status_json = ?, active = 0, ended_at = COALESCE(ended_at, ?) WHERE id = ?').run(
        '[]',
        JSON.stringify(states),
        now,
        req.params.id,
      );
      closeRtcRoom(req.params.id, 'Phòng họp đã kết thúc');
      broadcast('huddle:updated', { id: existing.id, channel_id: existing.channel_id, active: false, ended: true }, null, { orgId });
      broadcast('call:dismissed', { huddle_id: req.params.id }, null, { orgId });
      finishRinging(req.params.id);
      const updated = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(req.params.id));
      return res.json({ ok: true, huddle: updated });
    }

    db.prepare('UPDATE huddles SET participants_json = ?, status_json = ? WHERE id = ?').run(
      JSON.stringify(participants),
      JSON.stringify(states),
      req.params.id,
    );
    const updated = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(req.params.id));
    broadcast('huddle:updated', updated, null, { orgId });
    res.json({ ok: true, huddle: updated });
  });

  // Update local mic/camera/screen/hand-raise state
  router.patch('/api/huddles/:id/state', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const mem = requireHuddleMember(db, existing, req.user, parseJson);
    if (!mem.ok) return res.status(mem.status).json({ error: mem.error });
    const orgId = existing.org_id || 'org-ekotech';
    const states = parseJson(existing.status_json, {});
    const prev = states[req.user.id] || { muted: false, camOn: false, screenOn: false, handRaised: false };
    const { muted, camOn, screenOn, handRaised } = req.body || {};
    states[req.user.id] = {
      muted: muted !== undefined ? Boolean(muted) : prev.muted,
      camOn: camOn !== undefined ? Boolean(camOn) : prev.camOn,
      screenOn: screenOn !== undefined ? Boolean(screenOn) : prev.screenOn,
      handRaised: handRaised !== undefined ? Boolean(handRaised) : prev.handRaised,
    };
    db.prepare('UPDATE huddles SET status_json = ? WHERE id = ?').run(JSON.stringify(states), req.params.id);
    const updated = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(req.params.id));
    broadcast('huddle:updated', updated, null, { orgId });
    res.json(updated);
  });

  // Send live emoji reaction inside call
  router.post('/api/huddles/:id/reaction', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const mem = requireHuddleMember(db, existing, req.user, parseJson);
    if (!mem.ok) return res.status(mem.status).json({ error: mem.error });
    const orgId = existing.org_id || 'org-ekotech';
    const emoji = String(req.body?.emoji || '👍');
    if (!ALLOWED_REACTIONS.has(emoji)) {
      return res.status(400).json({ error: 'Biểu tượng cảm xúc không hợp lệ' });
    }
    broadcast('huddle:reaction', {
      huddle_id: req.params.id,
      user_id: req.user.id,
      emoji,
      ts: Date.now(),
    }, null, { orgId });
    res.json({ ok: true });
  });

  // Get in-call chat messages
  router.get('/api/huddles/:id/messages', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const rows = db
      .prepare('SELECT id, huddle_id, user_id, content, kind, created_at FROM huddle_messages WHERE huddle_id = ? ORDER BY created_at ASC')
      .all(req.params.id);
    res.json(rows);
  });

  // Send in-call chat message
  router.post('/api/huddles/:id/messages', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const orgId = existing.org_id || 'org-ekotech';
    const content = String(req.body?.content || '').trim();
    const kind = String(req.body?.kind || 'text');
    if (!content) return res.status(400).json({ error: 'Nội dung tin nhắn trống' });

    const msg = {
      id: `hm-${uuid().slice(0, 8)}`,
      huddle_id: req.params.id,
      user_id: req.user.id,
      content,
      kind,
      created_at: new Date().toISOString(),
    };
    db.prepare('INSERT INTO huddle_messages (id, huddle_id, user_id, content, kind, created_at) VALUES (?,?,?,?,?,?)').run(
      msg.id,
      msg.huddle_id,
      msg.user_id,
      msg.content,
      msg.kind,
      msg.created_at,
    );
    broadcast('huddle:message', { huddle_id: req.params.id, message: msg }, null, { orgId });
    res.status(201).json(msg);
  });

  // Save collaborative call notes & sync immediately to linked EkoDocs document
  router.put('/api/huddles/:id/notes', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const orgId = existing.org_id || 'org-ekotech';
    const notesMd = String(req.body?.notes_md ?? '');
    const now = new Date().toISOString();

    db.prepare('UPDATE huddles SET notes_md = ? WHERE id = ?').run(notesMd, req.params.id);

    if (existing.notes_doc_id) {
      const linkedDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(existing.notes_doc_id);
      if (linkedDoc) {
        const blocks = notesMdToBlocks(notesMd);
        db.prepare('UPDATE docs SET blocks_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(blocks),
          now,
          existing.notes_doc_id,
        );
        const rawUpdatedDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(existing.notes_doc_id);
        const updatedDoc = serializeDoc(rawUpdatedDoc);
        if (updatedDoc) broadcast('doc:updated', docBroadcastMeta(updatedDoc), null, { orgId, docRow: rawUpdatedDoc || updatedDoc });
      }
    }

    broadcast('huddle:notes', {
      huddle_id: req.params.id,
      notes_md: notesMd,
      notes_doc_id: existing.notes_doc_id || null,
      updated_by: req.user.id,
    }, null, { orgId });
    res.json({ ok: true, notes_md: notesMd, notes_doc_id: existing.notes_doc_id || null });
  });

  // Invite teammates into active call via notifications
  router.post('/api/huddles/:id/invite', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const userIds = Array.isArray(req.body?.user_ids) ? req.body.user_ids : [];
    const orgId = existing.org_id || getUserOrgId(req);
    let invited = 0;

    for (const uid of userIds) {
      if (!uid || uid === req.user.id || uid === 'u-ekobot') continue;
      const targetUser = db.prepare('SELECT id FROM users WHERE id = ?').get(uid);
      if (!targetUser) continue;
      if (!db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, uid)) continue;
      if (createNotification) {
        createNotification(db, broadcast, {
          user_id: uid,
          org_id: orgId,
          type: 'call',
          title: `Mời tham gia họp: ${existing.title}`,
          body: `${req.user.name} mời bạn vào phòng họp (Mã: ${existing.meeting_code || existing.id}).`,
          target_tab: 'meetings',
          target_id: existing.id,
          urgent: true,
        });
      }
      broadcast('call:incoming', {
        user_id: uid,
        huddle_id: existing.id,
        title: existing.title,
        meeting_code: existing.meeting_code || existing.id,
        channel_id: existing.channel_id || 'ch-general',
        caller_id: req.user.id,
        caller_name: req.user.name,
        caller_initials: req.user.avatar_initials || 'ET',
        caller_color: req.user.avatar_color || '#0052FF',
        started_at: existing.started_at,
      }, null, { orgId });
      recordCallInvite(db, {
        orgId,
        huddleId: existing.id,
        channelId: existing.channel_id,
        title: existing.title,
        callerId: req.user.id,
        calleeId: uid,
      });
      invited++;
    }
    res.json({ ok: true, invited });
  });

  router.post('/api/huddles/:id/decline', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const orgId = existing.org_id || getUserOrgId(req);
    markCallDeclined(db, existing.id, req.user.id);
    if (existing.host_id && existing.host_id !== req.user.id) {
      broadcast('call:declined', {
        user_id: existing.host_id,
        huddle_id: existing.id,
        title: existing.title,
        declined_by: req.user.id,
        declined_by_name: req.user.name,
      }, null, { orgId });
    }
    broadcast('call:dismissed', { user_id: req.user.id, huddle_id: existing.id }, null, { orgId });
    res.json({ ok: true });
  });

  // End call and optionally post summary card/message into channel + keep linked EkoDocs
  router.post('/api/huddles/:id/end', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const orgId = existing.org_id || 'org-ekotech';
    const { post_summary = false, duration_text = '' } = req.body || {};
    const now = new Date().toISOString();

    db.prepare('UPDATE huddles SET active = 0, ended_at = ?, duration_text = ? WHERE id = ?').run(
      now,
      String(duration_text || existing.duration_text || ''),
      req.params.id,
    );
    closeRtcRoom(req.params.id, 'Cuộc họp đã kết thúc');

    if (post_summary && existing.channel_id) {
      const ch = postableHuddleChannel(existing, req.user);
      if (ch) {
        const participants = parseJson(existing.participants_json, []);
        const previewLines = String(existing.notes_md || '')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#') && l !== '-' && l !== '- [ ]')
          .slice(0, 3);
        const notesLine = previewLines.length > 0 ? `\nTóm tắt: ${previewLines.join(' · ')}` : '';
        const summaryText = `Đã kết thúc cuộc họp "${existing.title}" (${duration_text || '00:00'} · ${participants.length} thành viên). Biên bản đã lưu tại EkoDocs.${notesLine}`;
        const msgId = `msg-${uuid().slice(0, 8)}`;
        db.prepare(
          `INSERT INTO messages (id,channel_id,sender_id,content,reply_to_id,thread_root_id,is_urgent,recalled,msg_type,card_type,card_payload_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,created_at,topic_id,is_silent)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          msgId,
          existing.channel_id,
          req.user.id,
          summaryText,
          null,
          null,
          0,
          0,
          'user',
          null,
          null,
          '[]',
          '[]',
          '[]',
          '{}',
          0,
          now,
          null,
          0,
        );
        const createdMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
        if (createdMsg) {
          const neutral = serializeMessageForBroadcast
            ? serializeMessageForBroadcast(createdMsg)
            : enrichMessageForUser
            ? enrichMessageForUser(createdMsg, null)
            : createdMsg;
          broadcast('message:created', neutral, null, { orgId });
        }
      }
    }

    const updated = enrichHuddle(db.prepare('SELECT * FROM huddles WHERE id = ?').get(req.params.id));
    broadcast('huddle:updated', { id: existing.id, channel_id: existing.channel_id, active: false, ended: true }, null, { orgId });
    broadcast('call:dismissed', { huddle_id: req.params.id }, null, { orgId });
    finishRinging(req.params.id);
    res.json({ ok: true, huddle: updated });
  });

  // Hero Feature: Extract Meeting Notes / Chat -> Linked Tasks + Minutes Doc + Summary Message
  router.post('/api/huddles/:id/extract-actions', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy cuộc họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const orgId = existing.org_id || 'org-ekotech';
    const { items = [], post_to_channel = true } = req.body || {};

    const extracted = [];
    if (Array.isArray(items) && items.length > 0) {
      for (const it of items) {
        if (String(it?.title || '').trim()) extracted.push(it);
      }
    } else {
      const lines = String(existing.notes_md || '').replace(/\r\n/g, '\n').split('\n');
      for (const raw of lines) {
        const trimmed = raw.trim();
        const m =
          trimmed.match(/^-\s*\[\s*\]\s+(.+)$/i) ||
          trimmed.match(/^(?:TODO|Việc|Action)\s*:\s*(.+)$/i);
        if (m && m[1]?.trim()) {
          extracted.push({ title: m[1].trim(), priority: 'high' });
        }
      }
      if (extracted.length === 0) {
        const recentMsgs = db
          .prepare('SELECT content FROM huddle_messages WHERE huddle_id = ? ORDER BY created_at DESC LIMIT 12')
          .all(existing.id);
        for (const msg of recentMsgs) {
          const text = String(msg.content || '').trim();
          if (/^(todo|việc|action|chốt)\b/i.test(text)) {
            extracted.push({ title: text.replace(/^(todo|việc|action|chốt)\s*:?\s*/i, '').trim() || text, priority: 'medium' });
          }
        }
      }
      if (extracted.length === 0) {
        extracted.push({ title: `Theo dõi kết quả họp: ${existing.title}`, priority: 'medium' });
      }
    }

    const now = new Date().toISOString();
    const defaultDue = new Date(Date.now() + 7 * 3600 * 1000 + 2 * 86400 * 1000).toISOString().slice(0, 10);
    const defaultProj =
      db.prepare("SELECT id FROM task_projects WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC LIMIT 1").get(orgId)?.id ||
      'proj-ekotech';

    const result = withTransaction(db, () => {
      // Ensure linked minutes doc exists
      let minutesDocId = existing.notes_doc_id || null;
      if (!minutesDocId || !db.prepare('SELECT id FROM docs WHERE id = ?').get(minutesDocId)) {
        minutesDocId = `doc-mtg-${uuid().slice(0, 6)}`;
        db.prepare(
          'INSERT INTO docs (id, org_id, title, emoji, category, doc_type, location_space, folder, blocks_json, author_id, visibility, doc_status, updated_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          minutesDocId,
          orgId,
          `Biên bản họp: ${existing.title}`,
          '📝',
          'Họp & Quyết định',
          'note',
          'drive',
          'Cuộc họp',
          JSON.stringify(notesMdToBlocks(existing.notes_md || `# ${existing.title}`)),
          req.user.id,
          'org',
          'published',
          now,
          now,
        );
        db.prepare('UPDATE huddles SET notes_doc_id = ? WHERE id = ?').run(minutesDocId, existing.id);
      }

      const validOrgUsers = new Set(
        db
          .prepare(
            `SELECT u.id FROM users u
             WHERE u.active = 1 AND (
               COALESCE(u.active_org_id, 'org-ekotech') = ?
               OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id)
             )`,
          )
          .all(orgId, orgId)
          .map((u) => u.id),
      );
      const createdTasks = [];
      let linksCreated = 0;

      for (const item of extracted.slice(0, 10)) {
        const taskId = `tsk-${uuid().slice(0, 8)}`;
        const title = String(item.title || '').trim().slice(0, 180);
        if (!title) continue;
        const requestedAssignee = item.assignee_id ? String(item.assignee_id) : '';
        const assigneeId = requestedAssignee && validOrgUsers.has(requestedAssignee) ? requestedAssignee : req.user.id;
        const dueDate = item.due_date || defaultDue;
        const priority = ['low', 'medium', 'high', 'urgent'].includes(item.priority) ? item.priority : 'medium';

        db.prepare(
          'INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,due_date,tags_json,subtasks_json,cloud_files_json,project_id,source_channel_id,estimate_hours,actual_minutes,position,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          taskId,
          orgId,
          title,
          `Trích xuất từ cuộc họp "${existing.title}"`,
          'todo',
          priority,
          assigneeId,
          dueDate,
          JSON.stringify(['họp', 'action-item']),
          '[]',
          '[]',
          defaultProj,
          existing.channel_id || null,
          2,
          0,
          0,
          now,
        );

        const taskRow = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));
        createdTasks.push(taskRow);

        const lnk1 = autoLinkEntities(db, {
          orgId,
          sourceType: 'doc',
          sourceId: minutesDocId,
          targetType: 'task',
          targetId: taskId,
          label: 'Action item từ biên bản họp',
          actorId: req.user.id,
        });
        if (lnk1) linksCreated += 1;

        if (existing.calendar_event_id) {
          const lnk2 = autoLinkEntities(db, {
            orgId,
            sourceType: 'event',
            sourceId: existing.calendar_event_id,
            targetType: 'task',
            targetId: taskId,
            label: 'Đầu việc từ lịch họp',
            actorId: req.user.id,
          });
          if (lnk2) linksCreated += 1;
        }
      }

      if (post_to_channel && existing.channel_id && createdTasks.length > 0) {
        const ch = postableHuddleChannel(existing, req.user);
        if (ch) {
          const msgId = `msg-${uuid().slice(0, 8)}`;
          const bullets = createdTasks.map((t, i) => `${i + 1}. ${t.title}`).join('\n');
          const content = `📌 Đã chuyển ${createdTasks.length} kết luận cuộc họp "${existing.title}" thành Công việc & gắn liên kết Biên bản:\n${bullets}`;
          db.prepare(
            'INSERT INTO messages (id,channel_id,sender_id,content,msg_type,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          ).run(msgId, ch.id, req.user.id, content, 'user', '[]', '{}', 0, now);
          const createdMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
          if (createdMsg) {
            const neutral = serializeMessageForBroadcast
              ? serializeMessageForBroadcast(createdMsg)
              : enrichMessageForUser
              ? enrichMessageForUser(createdMsg, null)
              : createdMsg;
            broadcast('message:created', neutral, null, { orgId });
          }
        }
      }

      return { created_tasks: createdTasks, minutes_doc_id: minutesDocId, links_created: linksCreated };
    });

    for (const t of result.created_tasks) {
      broadcast('task:created', t, null, { orgId });
      if (t.assignee_id && t.assignee_id !== req.user.id && typeof createNotification === 'function') {
        createNotification(db, broadcast, {
          user_id: t.assignee_id,
          org_id: orgId,
          type: 'task',
          title: `Việc mới từ cuộc họp: ${t.title}`,
          body: `${req.user.name} vừa giao việc từ cuộc họp "${existing.title}".`,
          target_tab: 'tasks',
          target_id: t.id,
        });
      }
    }

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'huddle.extract_actions',
      target_type: 'huddle',
      target_id: existing.id,
      detail: { task_count: result.created_tasks.length, minutes_doc_id: result.minutes_doc_id },
    });

    res.status(201).json(result);
  });

  // Workplace Favorites
  router.get('/api/workplace/favorites', requireAuth, (req, res) => {
    const rows = db
      .prepare('SELECT app_key FROM workplace_favorites WHERE user_id = ? ORDER BY pinned_at ASC')
      .all(req.user.id);
    if (rows.length === 0) {
      return res.json({ favorites: DEFAULT_WORKPLACE_FAVORITES, is_default: true });
    }
    res.json({ favorites: rows.map((r) => r.app_key), is_default: false });
  });

  router.post('/api/workplace/favorites/toggle', requireAuth, (req, res) => {
    const appKey = String(req.body?.app_key || '').trim();
    if (!appKey) return res.status(400).json({ error: 'Thiếu mã ứng dụng' });

    const existingRows = db
      .prepare('SELECT app_key FROM workplace_favorites WHERE user_id = ?')
      .all(req.user.id);
    const now = new Date().toISOString();
    if (existingRows.length === 0) {
      const ins = db.prepare('INSERT OR IGNORE INTO workplace_favorites (user_id, app_key, pinned_at) VALUES (?,?,?)');
      for (const defKey of DEFAULT_WORKPLACE_FAVORITES) {
        ins.run(req.user.id, defKey, now);
      }
    }

    const hit = db
      .prepare('SELECT 1 FROM workplace_favorites WHERE user_id = ? AND app_key = ?')
      .get(req.user.id, appKey);
    if (hit) {
      db.prepare('DELETE FROM workplace_favorites WHERE user_id = ? AND app_key = ?').run(req.user.id, appKey);
    } else {
      db.prepare('INSERT OR IGNORE INTO workplace_favorites (user_id, app_key, pinned_at) VALUES (?,?,?)').run(
        req.user.id,
        appKey,
        now,
      );
    }

    const updated = db
      .prepare('SELECT app_key FROM workplace_favorites WHERE user_id = ? ORDER BY pinned_at ASC')
      .all(req.user.id)
      .map((r) => r.app_key);
    res.json({ favorites: updated });
  });

  const rtcSettingKey = (orgId, field) => `${orgId || 'org-ekotech'}:${field}`;
  const readRtcSettingEntry = (orgId, field) => {
    const scopedKey = rtcSettingKey(orgId, field);
    const scoped = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(scopedKey);
    if (scoped?.value) return { key: scopedKey, value: String(scoped.value) };
    if (!orgId || orgId === 'org-ekotech') {
      const legacy = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(field);
      if (legacy?.value) return { key: field, value: String(legacy.value) };
    }
    return { key: scopedKey, value: '' };
  };
  const readRtcSetting = (orgId, field) => readRtcSettingEntry(orgId, field).value;
  const upsertRtcSetting = (orgId, field, value, nowIso) => {
    const key = rtcSettingKey(orgId, field);
    if (!value) {
      db.prepare('DELETE FROM bot_settings WHERE key = ?').run(key);
      if (!orgId || orgId === 'org-ekotech') {
        db.prepare('DELETE FROM bot_settings WHERE key = ?').run(field);
      }
      return;
    }
    db.prepare(
      'INSERT INTO bot_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    ).run(key, String(value), nowIso);
  };
  const loadSavedRtcConfig = (orgId) => {
    const turnUrl = readRtcSetting(orgId, 'rtc_turn_url').trim();
    const turnUser = readRtcSetting(orgId, 'rtc_turn_user').trim();
    const encPassEntry = readRtcSettingEntry(orgId, 'rtc_turn_pass');
    const encPass = encPassEntry.value;
    const turnPass = encPass
      ? decryptSecret(encPass, {
          db,
          orgId: orgId || 'org-ekotech',
          context: 'vault:rtc-turn',
          aad: secretAad('bot_settings', 'value', encPassEntry.key),
        })
      : '';
    const livekitUrl = readRtcSetting(orgId, 'rtc_livekit_url').trim();
    const livekitKey = readRtcSetting(orgId, 'rtc_livekit_api_key').trim();
    const encSecretEntry = readRtcSettingEntry(orgId, 'rtc_livekit_api_secret');
    let livekitSecret = '';
    if (encSecretEntry.value) {
      try {
        livekitSecret = decryptSecret(encSecretEntry.value, {
          db,
          orgId: orgId || 'org-ekotech',
          context: 'vault:rtc-livekit',
          aad: secretAad('bot_settings', 'value', encSecretEntry.key),
        });
      } catch {
        livekitSecret = '';
      }
    }
    return {
      turn_url: turnUrl,
      turn_user: turnUser,
      turn_pass: turnPass,
      has_turn_pass: Boolean(encPass),
      livekit_url: livekitUrl,
      livekit_api_key: livekitKey,
      livekit_api_secret: livekitSecret,
      has_livekit_api_secret: Boolean(encSecretEntry.value),
    };
  };

  // The SFU a company's calls use: its own LiveKit settings, else the platform's, else the
  // server environment. Without a URL, key and secret, calls stay peer-to-peer.
  const resolveSfuConfig = (orgId) => {
    for (const saved of [loadSavedRtcConfig(orgId), loadSavedRtcConfig('platform-global')]) {
      if (saved.livekit_url && saved.livekit_api_key && saved.livekit_api_secret) {
        return { url: livekitClientUrl(saved.livekit_url), apiKey: saved.livekit_api_key, apiSecret: saved.livekit_api_secret };
      }
    }
    const url = String(process.env.EKOFLOW_LIVEKIT_URL || '').trim();
    const apiKey = String(process.env.EKOFLOW_LIVEKIT_API_KEY || '').trim();
    const apiSecret = String(process.env.EKOFLOW_LIVEKIT_API_SECRET || '').trim();
    return url && apiKey && apiSecret ? { url: livekitClientUrl(url), apiKey, apiSecret } : null;
  };
  const configuredSfuUrl = (orgId) => {
    const raw = loadSavedRtcConfig(orgId).livekit_url || loadSavedRtcConfig('platform-global').livekit_url || String(process.env.EKOFLOW_LIVEKIT_URL || '').trim();
    return raw ? livekitClientUrl(raw) : '';
  };
  // The plan's participant limit applies only when calls go through an SFU.
  const effectiveCallCap = (orgId, planMax) => (resolveSfuConfig(orgId) ? planMax : Math.min(planMax, MAX_MEETING_PARTICIPANTS));

  // Cloudflare Realtime TURN (free tier): short-lived per-user credentials minted server-side.
  // The key never reaches the client. Without CF_TURN_KEY_ID / CF_TURN_API_TOKEN we stay on STUN.
  const CF_TURN_TTL_SECONDS = 6 * 3600;
  const cfTurnCache = new Map(); // userId -> { iceServers, expiresAt }
  const fetchCloudflareTurn = async (userId, orgId) => {
    const keyId = String(process.env.CF_TURN_KEY_ID || '').trim();
    const token = String(process.env.CF_TURN_API_TOKEN || '').trim();
    if (!keyId || !token || typeof fetch !== 'function') return null;
    const cached = cfTurnCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) return cached.iceServers;
    const base = String(process.env.CF_TURN_API_BASE || 'https://rtc.live.cloudflare.com').replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const resp = await fetch(`${base}/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: CF_TURN_TTL_SECONDS, customIdentifier: String(orgId || 'org-ekotech').slice(0, 32) }),
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      const raw = Array.isArray(data?.iceServers) ? data.iceServers : data?.iceServers ? [data.iceServers] : [];
      const turnOnly = raw.filter((s) => s && s.username && s.credential && s.urls);
      if (!turnOnly.length) return null;
      // Refresh well before expiry so a call that starts late in the window keeps working.
      cfTurnCache.set(userId, { iceServers: turnOnly, expiresAt: Date.now() + (CF_TURN_TTL_SECONDS - 3600) * 1000 });
      if (cfTurnCache.size > 5000) cfTurnCache.delete(cfTurnCache.keys().next().value);
      return turnOnly;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  // WebRTC ICE Server Configuration & Recommended Media Constraints
  router.get('/api/rtc/config', requireAuth, async (req, res) => {
    const orgId = getUserOrgId(req);
    const orgSaved = loadSavedRtcConfig(orgId);
    const globalSaved = loadSavedRtcConfig('platform-global');
    const saved = orgSaved.turn_url || orgSaved.livekit_url ? orgSaved : globalSaved;
    let iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ];
    if (process.env.EKOFLOW_ICE_SERVERS_JSON) {
      try {
        const parsed = JSON.parse(process.env.EKOFLOW_ICE_SERVERS_JSON);
        if (Array.isArray(parsed) && parsed.length > 0) iceServers = parsed;
      } catch {}
    } else if (saved.turn_url) {
      iceServers.push({
        urls: saved.turn_url,
        username: saved.turn_user || '',
        credential: saved.turn_pass || '',
      });
    } else if (process.env.EKOFLOW_TURN_URL) {
      iceServers.push({
        urls: process.env.EKOFLOW_TURN_URL,
        username: process.env.EKOFLOW_TURN_USER || '',
        credential: process.env.EKOFLOW_TURN_PASS || '',
      });
    }
    let turnSource = iceServers.some((s) => s && s.username) ? 'custom' : 'none';
    const relayUsage = getOrgRelayUsage(orgId);
    const hasCustomOrgTurn = Boolean(orgSaved.turn_url);
    const relayQuotaBlocked = Boolean(relayUsage.exceeded && !hasCustomOrgTurn && !process.env.EKOFLOW_ICE_SERVERS_JSON);

    if (relayQuotaBlocked) {
      // Exceeded monthly relay quota: fall back to direct STUN connections only.
      iceServers = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },
      ];
      turnSource = 'quota_exceeded';
    } else if (!process.env.EKOFLOW_ICE_SERVERS_JSON) {
      const cfServers = await fetchCloudflareTurn(req.user.id, orgId);
      if (cfServers) {
        iceServers = [...iceServers, ...cfServers];
        if (turnSource === 'none') turnSource = 'cloudflare';
      }
    }
    res.json({
      iceServers,
      turn_source: turnSource,
      relay_quota_exceeded: relayQuotaBlocked,
      relay_notice: relayQuotaBlocked
        ? 'Công ty đã dùng hết hạn mức lưu lượng gọi qua máy chủ trung gian (TURN) tháng này; cuộc gọi chuyển sang kết nối trực tiếp (STUN).'
        : null,
      relay_usage: relayUsage,
      sfu_url: configuredSfuUrl(orgId),
      sfu_enabled: Boolean(resolveSfuConfig(orgId)),
      constraints: {
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      },
    });
  });

  // Record WebRTC TURN relay traffic delta reported by client getStats()
  router.post('/api/rtc/relay-usage', requireAuth, (req, res) => {
    const orgId = resolveOrgId(req);
    const rawSent = Number(req.body?.bytes_sent ?? 0);
    const rawRecv = Number(req.body?.bytes_received ?? 0);
    const maxReportBytes = 256 * 1024 * 1024; // 256 MB per report
    if (!Number.isFinite(rawSent) || !Number.isFinite(rawRecv) || rawSent < 0 || rawRecv < 0) {
      return res.status(400).json({ error: 'Số byte relay không hợp lệ', code: 'INVALID_RELAY_BYTES' });
    }
    const huddleId = req.body?.huddle_id ? String(req.body.huddle_id).trim() : null;
    if (!huddleId) {
      return res.status(400).json({ error: 'Thiếu mã phòng họp', code: 'HUDDLE_REQUIRED' });
    }
    const hud = db.prepare("SELECT * FROM huddles WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(huddleId, orgId);
    if (!hud) {
      return res.status(404).json({ error: 'Không tìm thấy phòng họp', code: 'HUDDLE_NOT_FOUND' });
    }
    const hudParticipants = parseJson(hud.participants_json, []);
    const isMember = hud.host_id === req.user.id || (Array.isArray(hudParticipants) && hudParticipants.includes(req.user.id));
    if (!isMember) {
      return res.status(403).json({ error: 'Bạn không thuộc phòng họp này', code: 'FORBIDDEN' });
    }
    if (rawSent > maxReportBytes || rawRecv > maxReportBytes) {
      return res.status(400).json({ error: 'Số byte relay vượt giới hạn cho phép mỗi lần báo cáo (256 MB)', code: 'RELAY_BYTES_TOO_LARGE' });
    }
    const bytesSent = Math.round(rawSent);
    const bytesReceived = Math.round(rawRecv);
    const totalBytes = bytesSent + bytesReceived;

    const nowMs = Date.now();
    const monthKey = vnMonthKey(nowMs);
    if (totalBytes > 0) {
      db.prepare(
        `INSERT INTO rtc_relay_usage (id, org_id, user_id, huddle_id, month_key, bytes_sent, bytes_received, total_bytes, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      ).run(`rlu-${uuid().slice(0, 10)}`, orgId, req.user.id, huddleId, monthKey, bytesSent, bytesReceived, totalBytes, new Date(nowMs).toISOString());
    }

    res.json({ ok: true, ...getOrgRelayUsage(orgId, nowMs) });
  });

  // Admin TURN / LiveKit SFU configuration (turn_pass encrypted at rest via vault:rtc-turn)
  router.get('/api/admin/rtc-config', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const saved = loadSavedRtcConfig(orgId);
    res.json({
      turn_url: saved.turn_url,
      turn_user: saved.turn_user,
      has_turn_pass: saved.has_turn_pass,
      livekit_url: saved.livekit_url,
      livekit_api_key: saved.livekit_api_key,
      has_livekit_api_secret: saved.has_livekit_api_secret,
    });
  });

  router.put('/api/admin/rtc-config', requirePermission(db, '*'), (req, res) => {
    const orgId = getUserOrgId(req);
    const nowIso = new Date().toISOString();
    const turnUrl = String(req.body?.turn_url ?? '').trim();
    const turnUser = String(req.body?.turn_user ?? '').trim();
    const turnPassRaw = req.body?.turn_pass;
    const livekitUrl = String(req.body?.livekit_url ?? '').trim();

    if (turnUrl && !/^(turns?|stuns?):/i.test(turnUrl)) {
      return res.status(400).json({ error: 'TURN URL phải bắt đầu bằng turn:, turns:, stun: hoặc stuns:' });
    }
    if (livekitUrl && !/^(wss?|https?):\/\//i.test(livekitUrl)) {
      return res.status(400).json({ error: 'LiveKit SFU URL phải bắt đầu bằng wss://, ws://, https:// hoặc http://' });
    }

    upsertRtcSetting(orgId, 'rtc_turn_url', turnUrl, nowIso);
    upsertRtcSetting(orgId, 'rtc_turn_user', turnUser, nowIso);
    upsertRtcSetting(orgId, 'rtc_livekit_url', livekitUrl, nowIso);
    const livekitKey = String(req.body?.livekit_api_key ?? '').trim().slice(0, 200);
    const livekitSecretRaw = req.body?.livekit_api_secret;
    upsertRtcSetting(orgId, 'rtc_livekit_api_key', livekitUrl ? livekitKey : '', nowIso);
    if (!livekitUrl) {
      upsertRtcSetting(orgId, 'rtc_livekit_api_secret', '', nowIso);
    } else if (typeof livekitSecretRaw === 'string' && livekitSecretRaw.trim()) {
      upsertRtcSetting(
        orgId,
        'rtc_livekit_api_secret',
        encryptSecret(livekitSecretRaw.trim(), {
          db,
          orgId,
          context: 'vault:rtc-livekit',
          aad: secretAad('bot_settings', 'value', rtcSettingKey(orgId, 'rtc_livekit_api_secret')),
        }),
        nowIso,
      );
    }

    if (!turnUrl) {
      upsertRtcSetting(orgId, 'rtc_turn_pass', '', nowIso);
    } else if (typeof turnPassRaw === 'string' && turnPassRaw.trim()) {
      const encryptedPass = encryptSecret(turnPassRaw.trim(), {
        db,
        orgId,
        context: 'vault:rtc-turn',
        aad: secretAad('bot_settings', 'value', rtcSettingKey(orgId, 'rtc_turn_pass')),
      });
      upsertRtcSetting(orgId, 'rtc_turn_pass', encryptedPass, nowIso);
    }

    const updated = loadSavedRtcConfig(orgId);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'admin.rtc_config_update',
      target_type: 'organization',
      target_id: orgId,
      detail: {
        has_turn_url: Boolean(updated.turn_url),
        has_turn_pass: updated.has_turn_pass,
        has_livekit_url: Boolean(updated.livekit_url),
        has_livekit_api_secret: updated.has_livekit_api_secret,
      },
    });
    res.json({
      ok: true,
      turn_url: updated.turn_url,
      turn_user: updated.turn_user,
      has_turn_pass: updated.has_turn_pass,
      livekit_url: updated.livekit_url,
      livekit_api_key: updated.livekit_api_key,
      has_livekit_api_secret: updated.has_livekit_api_secret,
    });
  });

  // Live signaling peer status in a huddle room
  router.get('/api/huddles/:id/rtc-status', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const access = canAccessHuddle(db, existing, req.user, canAccessChannel, parseJson);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const activePeers = getRoomPeers(req.params.id);
    res.json({
      huddle_id: req.params.id,
      active_peers: activePeers,
      peer_count: activePeers.length,
      max_participants: Number(existing.max_participants || MAX_MEETING_PARTICIPANTS),
    });
  });

  // Upload call recording
  router.post('/api/huddles/:id/recording', requireAuth, uploadRecording.single('file'), (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    const mem = existing ? requireHuddleMember(db, existing, req.user, parseJson) : { ok: false, status: 404, error: 'Không tìm thấy phòng họp' };
    if (!existing || !mem.ok) {
      if (req.file?.path) {
        try { fs.unlinkSync(req.file.path); } catch {}
      }
      return res.status(mem.status).json({ error: mem.error });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Thiếu tệp ghi hình cuộc họp' });
    }
    const id = `hrec-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const durationSec = Math.max(0, Number(req.body?.duration_sec || 0) || 0);
    const orgId = existing.org_id || resolveOrgId(req);
    const fileName = path.basename(req.file.filename);
    const mimeType = req.file.mimetype || 'video/webm';
    const origSize = req.file.size || fs.statSync(req.file.path).size || 0;
    try {
      assertOrgStorageQuota(db, orgId, origSize);
    } catch (qErr) {
      if (req.file?.path) {
        try { fs.unlinkSync(req.file.path); } catch {}
      }
      return res.status(qErr?.status || 413).json({
        error: qErr?.message || 'Đã vượt hạn mức lưu trữ của công ty',
        code: qErr?.code || 'STORAGE_QUOTA_EXCEEDED',
        quota_bytes: qErr?.quota_bytes,
        used_bytes: qErr?.used_bytes,
      });
    }
    try {
      encryptFileInPlace(req.file.path, 'vault:media');
    } catch (err) {
      console.error('[vault] recording encrypt failed:', err);
    }
    db.prepare(
      `INSERT INTO huddle_recordings (id, huddle_id, org_id, uploader_id, file_name, mime_type, size_bytes, storage_path, duration_sec, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, existing.id, orgId, req.user.id, fileName, mimeType, origSize, req.file.path, durationSec, now);

    const rec = db.prepare('SELECT * FROM huddle_recordings WHERE id = ?').get(id);
    res.status(201).json({ recording: rec });
  });

  // List recordings for a call
  router.get('/api/huddles/:id/recordings', requireAuth, (req, res) => {
    const existing = getOrgHuddle(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
    const mem = requireHuddleMember(db, existing, req.user, parseJson, { allowHostOrAdmin: true, hasPermission });
    if (!mem.ok) return res.status(mem.status).json({ error: mem.error });
    const rows = db
      .prepare('SELECT id, huddle_id, org_id, uploader_id, file_name, mime_type, size_bytes, duration_sec, created_at FROM huddle_recordings WHERE huddle_id = ? ORDER BY created_at DESC')
      .all(req.params.id);
    res.json(rows);
  });

  // Auth comes from attachUser (Bearer, cookie or media ticket); supports HTTP Range.
  router.get('/api/huddles/recordings/:recId/stream', (req, res) => {
    const authedUser = req.user || null;
    if (!authedUser) return res.status(401).json({ error: 'Chưa đăng nhập' });

    const rec = db.prepare('SELECT * FROM huddle_recordings WHERE id = ?').get(req.params.recId);
    if (!rec || !rec.storage_path || !fs.existsSync(rec.storage_path)) {
      return res.status(404).json({ error: 'Không tìm thấy bản ghi cuộc họp' });
    }
    if ((rec.org_id || 'org-ekotech') !== (authedUser.active_org_id || 'org-ekotech')) {
      return res.status(404).json({ error: 'Không tìm thấy bản ghi cuộc họp' });
    }
    if (rec.huddle_id) {
      const hud = db.prepare('SELECT * FROM huddles WHERE id = ?').get(rec.huddle_id);
      if (hud) {
        const mem = requireHuddleMember(db, hud, authedUser, parseJson, { allowHostOrAdmin: true, hasPermission });
        if (!mem.ok) return res.status(mem.status).json({ error: mem.error });
      }
    }

    const meta = getEncryptedFileMeta(rec.storage_path);
    const total = meta.origSize;
    const range = req.headers.range;
    res.setHeader('Content-Type', rec.mime_type || 'video/webm');
    res.setHeader('Accept-Ranges', 'bytes');

    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        if (start >= total || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`);
          return res.end();
        }
        const chunk = readEncryptedFileRange(rec.storage_path, start, end, 'vault:media');
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunk.length));
        return res.end(chunk);
      }
    }

    res.setHeader('Content-Length', String(total));
    const slice = 512 * 1024;
    for (let offset = 0; offset < total; offset += slice) {
      const end = Math.min(total - 1, offset + slice - 1);
      res.write(readEncryptedFileRange(rec.storage_path, offset, end, 'vault:media'));
    }
    return res.end();
  });

  return router;
}
