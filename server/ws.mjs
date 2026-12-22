import { WebSocketServer } from 'ws';
import { v4 as uuid } from 'uuid';
import * as Y from 'yjs';
import { parseCookies } from './auth.mjs';
import { canAccessHuddle } from './utils/guards.mjs';
import { getOfficeLimits } from './utils/officeLimits.mjs';
import { getClientIp } from './utils/clientIp.mjs';
import { isUserIpBlocked } from './utils/ipAllowlist.mjs';
import { twoFactorRequiredFor } from './utils/orgSecurityPolicy.mjs';

function safeParseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
import {
  buildDocRoomKey,
  ensureDocYjsMigrated,
  extractBlocksFromYdoc,
  populateYdocFromBlocks,
  projectYjsToDocRow,
} from './utils/docYjs.mjs';
import {
  buildSheetRoomKey,
  ensureSheetYjsMigrated,
  extractTabMetadata,
  extractTabsFromSheetYdoc,
  normalizeSheetLocale,
  populateSheetYdoc,
  projectYjsToSheetRow,
} from './utils/sheetYjs.mjs';
import { checkProtectedRangeEdits } from './utils/sheetXlsx.mjs';

let wss = null;
let wsDeps = {
  db: null,
  validateSessionToken: null,
  canAccessChannel: null,
  docAccessLevel: null,
  sheetAccessLevel: null,
  baseAccessLevel: null,
  canViewBase: null,
  maskEventForViewer: null,
  canViewTaskList: null,
  canViewAllAttendance: null,
  serializeDoc: null,
  serializeSpreadsheet: null,
  encryptField: null,
  docBroadcastMeta: null,
};

// In-memory WebRTC mesh signaling rooms: huddleId -> Set<WebSocket>
const rtcRooms = new Map();
const MAX_RTC_PEERS = 5;

// Tenant-isolated Yjs CRDT collab rooms: `${orgId}:${roomType}:${entityId}` -> { ydoc, roomType, entityId, peers: Map<WebSocket, peerMeta> }
const collabRooms = new Map();
const COLLAB_COLORS = ['#0052FF', '#0E9F6E', '#D97706', '#7C3AED', '#DB2777', '#0284C7'];

function buildCollabRoomKey(socket, roomType, entityId) {
  const orgId = socket?.user?.active_org_id || socket?.user?.org_id || 'org-ekotech';
  return `${orgId}:${String(roomType || 'doc')}:${String(entityId || '')}`;
}

function serializeCollabPeers(room) {
  return Array.from(room.peers.values());
}

function normalizeCollabRoomType(raw) {
  if (raw === 'sheet') return 'sheet';
  if (raw === 'base') return 'base';
  return 'doc';
}

function persistCollabRoom(roomKey, room) {
  if (!wsDeps.db || !room || !room.ydoc) return;
  try {
    const stateB64 = Buffer.from(Y.encodeStateAsUpdate(room.ydoc)).toString('base64');
    const now = new Date().toISOString();
    const epoch = Number(room.resetEpoch || 1);
    wsDeps.db
      .prepare(
        `INSERT INTO collab_yjs_states (room_key, org_id, room_type, entity_id, state_b64, reset_epoch, updated_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(room_key) DO UPDATE SET state_b64 = excluded.state_b64, reset_epoch = excluded.reset_epoch, updated_at = excluded.updated_at`,
      )
      .run(roomKey, room.orgId || 'org-ekotech', room.roomType, room.entityId, stateB64, epoch, now);

    let projected = null;
    if (room.roomType === 'doc' && wsDeps.serializeDoc) {
      projected = projectYjsToDocRow({
        db: wsDeps.db,
        room,
        serializeDoc: wsDeps.serializeDoc,
        encryptField: wsDeps.encryptField,
        broadcast,
        docBroadcastMeta: wsDeps.docBroadcastMeta,
      });
    } else if (room.roomType === 'sheet' && wsDeps.serializeSpreadsheet) {
      projected = projectYjsToSheetRow({
        db: wsDeps.db,
        room,
        serializeSpreadsheet: wsDeps.serializeSpreadsheet,
        broadcast,
      });
    }
    for (const peerSocket of room.peers.keys()) {
      sendJson(peerSocket, 'collab:saved', {
        roomType: room.roomType,
        entityId: room.entityId,
        savedAt: now,
        resetEpoch: epoch,
        current_version: projected?.current_version ?? null,
      });
    }
  } catch {}
}

function schedulePersistCollabRoom(roomKey, room) {
  if (!room) return;
  if (room.saveTimer) clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => {
    room.saveTimer = null;
    persistCollabRoom(roomKey, room);
  }, 2000);
  room.saveTimer.unref?.();
}

export function getLiveDocBlocks({ orgId, docId }) {
  const room = collabRooms.get(buildDocRoomKey(orgId, docId));
  if (!room || !room.ydoc) return null;
  return extractBlocksFromYdoc(room.ydoc);
}

export function getLiveSheetTabs({ orgId, sheetId, fallbackTabs = [] }) {
  const room = collabRooms.get(buildSheetRoomKey(orgId, sheetId));
  if (!room || !room.ydoc) return null;
  return extractTabsFromSheetYdoc(room.ydoc, fallbackTabs);
}

export function syncSheetMetaToLiveYjs({ db, orgId = 'org-ekotech', sheetId, tabs = [], title = null, locale = 'vi' }) {
  const roomKey = buildSheetRoomKey(orgId, sheetId);
  const liveRoom = collabRooms.get(roomKey);
  if (!liveRoom || !liveRoom.ydoc) return;
  const yCells = liveRoom.ydoc.getMap('cells');
  const yTabsMeta = liveRoom.ydoc.getMap('tabsMeta');
  const yMeta = liveRoom.ydoc.getMap('meta');

  const safeTabs = Array.isArray(tabs) ? tabs : [];
  const nextIds = new Set(safeTabs.map((t) => String(t.id)));

  liveRoom.ydoc.transact(() => {
    for (const key of Array.from(yTabsMeta.keys())) {
      if (!nextIds.has(String(key))) yTabsMeta.delete(key);
    }
    for (const key of Array.from(yCells.keys())) {
      const sep = String(key).indexOf(':');
      if (sep > 0 && !nextIds.has(String(key).slice(0, sep))) {
        yCells.delete(key);
      }
    }
    const orderIds = [];
    for (const tab of safeTabs) {
      const tid = String(tab.id);
      orderIds.push(tid);
      yTabsMeta.set(tid, JSON.stringify(extractTabMetadata({ ...tab, id: tid })));
    }
    yMeta.set('tabOrder', JSON.stringify(orderIds));
    if (typeof title === 'string') yMeta.set('title', title);
    yMeta.set('locale', normalizeSheetLocale(locale));
  }, 'server-seed');

  const dbRef = db || wsDeps.db;
  if (dbRef) {
    try {
      const stateB64 = Buffer.from(Y.encodeStateAsUpdate(liveRoom.ydoc)).toString('base64');
      dbRef
        .prepare(
          `INSERT INTO collab_yjs_states (room_key, org_id, room_type, entity_id, state_b64, reset_epoch, updated_at)
           VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(room_key) DO UPDATE SET state_b64 = excluded.state_b64, updated_at = excluded.updated_at`,
        )
        .run(roomKey, orgId || 'org-ekotech', 'sheet', sheetId, stateB64, Number(liveRoom.resetEpoch || 1), new Date().toISOString());
    } catch {}
  }
}

export function resetSheetYjsRoom({ db, orgId = 'org-ekotech', sheetId, title = null, tabs = [], locale = 'vi', version = null }) {
  const roomKey = buildSheetRoomKey(orgId, sheetId);
  const liveRoom = collabRooms.get(roomKey);
  if (liveRoom?.saveTimer) {
    clearTimeout(liveRoom.saveTimer);
    liveRoom.saveTimer = null;
  }
  const dbRef = db || wsDeps.db;
  const savedRow = dbRef
    ? dbRef.prepare('SELECT reset_epoch FROM collab_yjs_states WHERE room_key = ?').get(roomKey)
    : null;
  const prevEpoch = Number(liveRoom?.resetEpoch || savedRow?.reset_epoch || 1);
  const nextEpoch = prevEpoch + 1;

  const freshYdoc = new Y.Doc();
  const safeLocale = normalizeSheetLocale(locale);
  populateSheetYdoc(freshYdoc, tabs, title, safeLocale);
  const stateB64 = Buffer.from(Y.encodeStateAsUpdate(freshYdoc)).toString('base64');
  const now = new Date().toISOString();

  if (dbRef) {
    dbRef
      .prepare(
        `INSERT INTO collab_yjs_states (room_key, org_id, room_type, entity_id, state_b64, reset_epoch, updated_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(room_key) DO UPDATE SET state_b64 = excluded.state_b64, reset_epoch = excluded.reset_epoch, updated_at = excluded.updated_at`,
      )
      .run(roomKey, orgId || 'org-ekotech', 'sheet', sheetId, stateB64, nextEpoch, now);
  }

  if (liveRoom) {
    try {
      liveRoom.ydoc.destroy();
    } catch {}
    liveRoom.ydoc = freshYdoc;
    liveRoom.resetEpoch = nextEpoch;
    const normalizedTabs = extractTabsFromSheetYdoc(freshYdoc, tabs) || tabs;
    for (const peerSocket of liveRoom.peers.keys()) {
      sendJson(peerSocket, 'collab:reset', {
        roomType: 'sheet',
        entityId: sheetId,
        title,
        tabs: normalizedTabs,
        locale: safeLocale,
        version,
        updateB64: stateB64,
        resetEpoch: nextEpoch,
      });
    }
  } else {
    try {
      freshYdoc.destroy();
    } catch {}
  }

  return { resetEpoch: nextEpoch, updateB64: stateB64 };
}

export function resetDocYjsRoom({ db, orgId = 'org-ekotech', docId, title = null, blocks = [] }) {
  const roomKey = buildDocRoomKey(orgId, docId);
  const liveRoom = collabRooms.get(roomKey);
  if (liveRoom?.saveTimer) {
    clearTimeout(liveRoom.saveTimer);
    liveRoom.saveTimer = null;
  }
  const dbRef = db || wsDeps.db;
  const savedRow = dbRef
    ? dbRef.prepare('SELECT reset_epoch FROM collab_yjs_states WHERE room_key = ?').get(roomKey)
    : null;
  const prevEpoch = Number(liveRoom?.resetEpoch || savedRow?.reset_epoch || 1);
  const nextEpoch = prevEpoch + 1;

  const freshYdoc = new Y.Doc();
  populateYdocFromBlocks(freshYdoc, blocks, title);
  const stateB64 = Buffer.from(Y.encodeStateAsUpdate(freshYdoc)).toString('base64');
  const now = new Date().toISOString();

  if (dbRef) {
    dbRef
      .prepare(
        `INSERT INTO collab_yjs_states (room_key, org_id, room_type, entity_id, state_b64, reset_epoch, updated_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(room_key) DO UPDATE SET state_b64 = excluded.state_b64, reset_epoch = excluded.reset_epoch, updated_at = excluded.updated_at`,
      )
      .run(roomKey, orgId || 'org-ekotech', 'doc', docId, stateB64, nextEpoch, now);
  }

  if (liveRoom) {
    try {
      liveRoom.ydoc.destroy();
    } catch {}
    liveRoom.ydoc = freshYdoc;
    liveRoom.resetEpoch = nextEpoch;
    const normalizedBlocks = extractBlocksFromYdoc(freshYdoc) || blocks;
    for (const peerSocket of liveRoom.peers.keys()) {
      sendJson(peerSocket, 'collab:reset', {
        roomType: 'doc',
        entityId: docId,
        title,
        blocks: normalizedBlocks,
        updateB64: stateB64,
        resetEpoch: nextEpoch,
      });
    }
  } else {
    try {
      freshYdoc.destroy();
    } catch {}
  }

  return { resetEpoch: nextEpoch, updateB64: stateB64 };
}

function notifyCollabJoin(kind, row, user, canWrite) {
  if (typeof wsDeps.onCollabJoin !== 'function') return;
  try {
    wsDeps.onCollabJoin({ kind, row, user, canWrite });
  } catch {
    // auditing must never block a join
  }
}

function authorizeCollabJoin(socket, roomType, entityId) {
  const user = socket.user;
  const orgId = user?.active_org_id || user?.org_id || 'org-ekotech';
  if (!wsDeps.db) return { allowed: true, canWrite: user?.role_key !== 'guest', orgId };

  if (roomType === 'doc') {
    const row = wsDeps.db.prepare('SELECT * FROM docs WHERE id = ?').get(entityId);
    if (!row || row.deleted_at) {
      return { allowed: false, error: 'Tài liệu không tồn tại hoặc đã bị xóa' };
    }
    if ((row.org_id || 'org-ekotech') !== orgId) {
      return { allowed: false, error: 'Tài liệu không thuộc tổ chức của bạn' };
    }
    if (wsDeps.docAccessLevel) {
      const level = wsDeps.docAccessLevel(row, user, wsDeps.db);
      if (!level) {
        return { allowed: false, error: 'Bạn không có quyền truy cập tài liệu này' };
      }
      const canWrite = level === 'edit' || level === 'owner';
      notifyCollabJoin('doc', row, user, canWrite);
      return { allowed: true, canWrite, orgId };
    }
  } else if (roomType === 'sheet') {
    const row = wsDeps.db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(entityId);
    if (!row || row.deleted_at) {
      return { allowed: false, error: 'Bảng tính không tồn tại' };
    }
    if ((row.org_id || 'org-ekotech') !== orgId) {
      return { allowed: false, error: 'Bảng tính không thuộc tổ chức của bạn' };
    }
    if (wsDeps.sheetAccessLevel) {
      const level = wsDeps.sheetAccessLevel(row, user, wsDeps.db);
      if (!level) {
        return { allowed: false, error: 'Bạn không có quyền truy cập bảng tính này' };
      }
      const canWrite = (level === 'edit' || level === 'owner') && user?.role_key !== 'guest';
      const isOwnerOrAdmin = level === 'owner' || user?.role_key === 'admin' || row.owner_id === user?.id;
      notifyCollabJoin('sheet', row, user, canWrite);
      return { allowed: true, canWrite, isOwnerOrAdmin, orgId };
    }
  } else if (roomType === 'base') {
    const row = wsDeps.db.prepare('SELECT * FROM base_tables WHERE id = ?').get(entityId);
    if (!row) {
      return { allowed: false, error: 'Bảng Base không tồn tại' };
    }
    if ((row.org_id || 'org-ekotech') !== orgId) {
      return { allowed: false, error: 'Bảng Base không thuộc tổ chức của bạn' };
    }
    if (wsDeps.baseAccessLevel) {
      const level = wsDeps.baseAccessLevel(wsDeps.db, row, user);
      if (!level) {
        return { allowed: false, error: 'Bạn không có quyền truy cập bảng Base này' };
      }
      const canWrite = (level === 'edit' || level === 'owner') && user?.role_key !== 'guest';
      return { allowed: true, canWrite, orgId };
    }
    return { allowed: false, error: 'Không thể xác minh quyền truy cập bảng Base' };
  }
  return { allowed: true, canWrite: user?.role_key !== 'guest', orgId };
}

function leaveCollabRoom(socket, roomKey) {
  const room = collabRooms.get(roomKey);
  if (!room) return;
  room.peers.delete(socket);
  socket.collabRooms?.delete(roomKey);
  const peers = serializeCollabPeers(room);
  for (const peerSocket of room.peers.keys()) {
    sendJson(peerSocket, 'collab:peers', {
      roomType: room.roomType,
      entityId: room.entityId,
      peers,
    });
  }
  if (room.peers.size === 0) {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    persistCollabRoom(roomKey, room);
    try {
      room.ydoc.destroy();
    } catch {}
    collabRooms.delete(roomKey);
  }
}

function leaveAllCollabRooms(socket) {
  if (!socket.collabRooms || socket.collabRooms.size === 0) return;
  for (const roomKey of Array.from(socket.collabRooms)) {
    leaveCollabRoom(socket, roomKey);
  }
}

// Browsers authenticate with the session cookie or a 'hello' frame; native clients may send a
// Bearer header. A token in the URL query is ignored so it never reaches proxy logs.
function extractWsToken(req) {
  const authHeader = String(req?.headers?.authorization || '');
  if (authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim() || null;
  const cookies = parseCookies(req?.headers?.cookie || '');
  return cookies.ekoflow_session || null;
}

function sendJson(socket, type, payload) {
  if (!socket || socket.readyState !== 1) return;
  socket.send(JSON.stringify({ type, payload, ts: Date.now() }));
}

function serializePeer(socket) {
  return {
    peerId: socket.peerId,
    userId: socket.userId,
    name: socket.user?.name || 'Thành viên',
  };
}

function leaveRtcRoom(socket) {
  const huddleId = socket.rtcHuddleId;
  if (!huddleId) return;
  const room = rtcRooms.get(huddleId);
  if (room) {
    room.delete(socket);
    for (const peer of room) {
      sendJson(peer, 'rtc:peer-left', {
        huddleId,
        peerId: socket.peerId,
        userId: socket.userId,
      });
    }
    if (room.size === 0) {
      rtcRooms.delete(huddleId);
    }
  }
  socket.rtcHuddleId = null;
}

export function getRoomPeers(huddleId) {
  const room = rtcRooms.get(huddleId);
  if (!room) return [];
  return Array.from(room)
    .filter((s) => s.readyState === 1 && s.authenticated)
    .map(serializePeer);
}

export function getRtcStats() {
  let connectedPeers = 0;
  for (const room of rtcRooms.values()) {
    connectedPeers += room.size;
  }
  return {
    activeRooms: rtcRooms.size,
    connectedPeers,
    wsClients: wss ? wss.clients.size : 0,
  };
}

// On shutdown: save every live Doc/Sheet/Base room that still has a pending save, so the
// last couple of seconds of typing are not lost when the server restarts.
export function flushAllCollabRooms() {
  let saved = 0;
  for (const [roomKey, room] of collabRooms) {
    if (!room?.saveTimer) continue;
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
    persistCollabRoom(roomKey, room);
    saved += 1;
  }
  return saved;
}

// Tell connected apps the server is restarting (1012), so they reconnect instead of hanging.
export function closeAllSockets(code = 1012, reason = 'server_restart') {
  if (!wss) return 0;
  let n = 0;
  for (const client of wss.clients) {
    try {
      client.close(code, reason);
      n += 1;
    } catch {}
  }
  setTimeout(() => {
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {}
    }
  }, 1500).unref?.();
  return n;
}

// Live presence: who has EkoFlow open right now. A short grace period keeps a page reload or
// a flaky connection from flashing someone offline and back.
const presenceCounts = new Map();
const presenceOfflineTimers = new Map();
const PRESENCE_GRACE_MS = Number(process.env.EKOFLOW_PRESENCE_GRACE_MS) || 8000;

export function isUserOnline(userId) {
  return (presenceCounts.get(userId) || 0) > 0 || presenceOfflineTimers.has(userId);
}

function presenceHidden(userId) {
  try {
    const row = wsDeps.db?.prepare('SELECT show_last_seen FROM users WHERE id = ?').get(userId);
    return row ? Number(row.show_last_seen ?? 1) === 0 : false;
  } catch {
    return false;
  }
}

function announcePresence(user, online, lastSeenAt = null) {
  if (!user?.id || presenceHidden(user.id)) return;
  broadcastCore('presence:update', { user_id: user.id, online, last_seen_at: online ? null : lastSeenAt }, null, {
    orgId: user.active_org_id || 'org-ekotech',
  });
}

function presenceJoin(socket) {
  if (socket.presenceCounted || !socket.userId) return;
  socket.presenceCounted = true;
  const id = socket.userId;
  const pending = presenceOfflineTimers.get(id);
  if (pending) {
    clearTimeout(pending);
    presenceOfflineTimers.delete(id);
  }
  const n = (presenceCounts.get(id) || 0) + 1;
  presenceCounts.set(id, n);
  if (n === 1) {
    // Written on connect too, so a crash still leaves a sensible "last seen".
    try {
      wsDeps.db?.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    } catch {
      /* column may not exist on very old databases */
    }
    if (!pending) announcePresence(socket.user, true);
  }
}

function presenceLeave(socket) {
  if (!socket.presenceCounted) return;
  socket.presenceCounted = false;
  const id = socket.userId;
  const n = Math.max(0, (presenceCounts.get(id) || 0) - 1);
  if (n > 0) {
    presenceCounts.set(id, n);
    return;
  }
  presenceCounts.delete(id);
  const user = socket.user;
  const timer = setTimeout(() => {
    presenceOfflineTimers.delete(id);
    if ((presenceCounts.get(id) || 0) > 0) return;
    const now = new Date().toISOString();
    try {
      wsDeps.db?.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, id);
    } catch {
      /* ignore */
    }
    announcePresence(user, false, now);
  }, PRESENCE_GRACE_MS);
  timer.unref?.();
  presenceOfflineTimers.set(id, timer);
}

export function attachWebSocket(server, deps = {}) {
  wsDeps = {
    db: deps.db || null,
    validateSessionToken: deps.validateSessionToken || null,
    canAccessChannel: deps.canAccessChannel || null,
    canViewTask: deps.canViewTask || null,
    canViewApproval: deps.canViewApproval || null,
    docAccessLevel: deps.docAccessLevel || null,
    onCollabJoin: deps.onCollabJoin || null,
    sheetAccessLevel: deps.sheetAccessLevel || null,
    baseAccessLevel: deps.baseAccessLevel || null,
    canViewBase: deps.canViewBase || null,
    maskEventForViewer: deps.maskEventForViewer || null,
    canViewTaskList: deps.canViewTaskList || null,
    canViewAllAttendance: deps.canViewAllAttendance || null,
    serializeDoc: deps.serializeDoc || null,
    serializeSpreadsheet: deps.serializeSpreadsheet || null,
    encryptField: deps.encryptField || null,
    docBroadcastMeta: deps.docBroadcastMeta || null,
    serializeTask: deps.serializeTask || null,
  };
  wss = new WebSocketServer({ server, path: '/ws', maxPayload: wsMaxPayloadBytes() });
  wss.on('error', (err) => console.error('[ws] server error', err?.message || err));

  const twoFactorPendingFor = (user) => Boolean(user && !user.totp_enabled && wsDeps.db && twoFactorRequiredFor(wsDeps.db, user));

  wss.on('connection', (socket, req) => {
    socket.isAlive = true;
    socket.authenticated = false;
    socket.user = null;
    socket.userId = null;
    socket.sessionKey = null;
    socket.peerId = uuid().slice(0, 10);
    socket.rtcHuddleId = null;

    const clientIp = getClientIp(req);
    const initialToken = extractWsToken(req);
    if (initialToken && wsDeps.db && wsDeps.validateSessionToken) {
      const validated = wsDeps.validateSessionToken(wsDeps.db, initialToken);
      if (validated && isUserIpBlocked(wsDeps.db, validated.user, clientIp)) {
        socket.close(4403, 'IP not allowed');
        return;
      }
      if (validated && twoFactorPendingFor(validated.user)) {
        socket.close(4428, 'Two-factor setup required');
        return;
      }
      if (validated) {
        socket.authenticated = true;
        socket.user = validated.user;
        socket.userId = validated.user.id;
        socket.sessionKey = validated.session?.token || null;
        presenceJoin(socket);
      }
    }

    let authTimer = null;
    if (!socket.authenticated) {
      authTimer = setTimeout(() => {
        if (!socket.authenticated && socket.readyState === 1) {
          socket.close(4401, 'Unauthorized');
        }
      }, 5000);
      authTimer.unref?.();
    }

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    // A frame that is too large or malformed (bad UTF-8, bad opcode) makes ws emit 'error' on
    // this socket and close it. Without a listener that error is thrown and takes the whole
    // server down, so any client could crash it. ws closes the socket itself (1009 / 1007).
    socket.on('error', () => {});

    socket.on('close', () => {
      presenceLeave(socket);
      leaveRtcRoom(socket);
      leaveAllCollabRooms(socket);
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
    });

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'hello') {
          if (msg.token && wsDeps.db && wsDeps.validateSessionToken) {
            const validated = wsDeps.validateSessionToken(wsDeps.db, msg.token);
            if (validated && isUserIpBlocked(wsDeps.db, validated.user, clientIp)) {
              socket.close(4403, 'IP not allowed');
              return;
            }
            if (validated && twoFactorPendingFor(validated.user)) {
              socket.close(4428, 'Two-factor setup required');
              return;
            }
            if (validated) {
              // The cookie may belong to another saved account; the hello token wins.
              if (socket.userId && socket.userId !== validated.user.id) presenceLeave(socket);
              socket.authenticated = true;
              socket.user = validated.user;
              socket.userId = validated.user.id;
              socket.sessionKey = validated.session?.token || null;
              presenceJoin(socket);
              if (authTimer) {
                clearTimeout(authTimer);
                authTimer = null;
              }
              return;
            }
          }
          if (!socket.authenticated) {
            socket.close(4401, 'Unauthorized');
          }
          return;
        }

        if (!socket.authenticated) {
          socket.close(4401, 'Unauthorized');
          return;
        }

        if (msg.type === 'typing:start' || msg.type === 'typing:stop') {
          // Accepts channel_id and channelId.
          const chId = shortId(msg.payload?.channel_id) || shortId(msg.payload?.channelId);
          if (!chId || !wsDeps.db || !wsDeps.canAccessChannel) return;
          const typingState = (socket.typingState ||= new Map());
          const last = typingState.get(chId);
          const nowMs = Date.now();
          if (msg.type === 'typing:start') {
            if (last?.active && nowMs - last.at < TYPING_MIN_INTERVAL_MS) return;
          } else if (!last?.active) {
            return; // nothing to stop
          }
          const chRow = wsDeps.db.prepare('SELECT * FROM channels WHERE id = ?').get(chId);
          if (!chRow || !wsDeps.canAccessChannel(chRow, socket.user)) return;
          typingState.set(chId, { active: msg.type === 'typing:start', at: nowMs });
          if (typingState.size > 200) typingState.delete(typingState.keys().next().value);
          broadcast(
            msg.type,
            {
              channel_id: chId,
              topic_id: shortId(msg.payload?.topic_id),
              thread_root_id: shortId(msg.payload?.thread_root_id),
              userId: socket.userId,
            },
            socket,
            { orgId: chRow.org_id || socket.user?.active_org_id || 'org-ekotech' },
          );
          return;
        }

        if (msg.type === 'rtc:join') {
          const huddleId = String(msg.payload?.huddleId || '').trim();
          if (!huddleId) return;
          if (wsDeps.db) {
            const hRow = wsDeps.db.prepare('SELECT org_id, active, expires_at, participants_json, max_duration_minutes FROM huddles WHERE id = ?').get(huddleId);
            const peerOrg = socket.user?.active_org_id || 'org-ekotech';
            if (!hRow || (hRow.org_id || 'org-ekotech') !== peerOrg) {
              sendJson(socket, 'rtc:room-full', {
                huddleId,
                maxParticipants: MAX_RTC_PEERS,
                error: !hRow ? 'Không tìm thấy phòng họp' : 'Không có quyền tham gia phòng họp của tổ chức khác',
              });
              return;
            }
            let participants = [];
            try {
              participants = JSON.parse(hRow.participants_json || '[]');
            } catch {
              participants = [];
            }
            if (!Array.isArray(participants) || !participants.includes(socket.userId)) {
              sendJson(socket, 'rtc:room-full', {
                huddleId,
                maxParticipants: MAX_RTC_PEERS,
                error: 'Bạn cần tham gia phòng họp trước khi kết nối WebRTC',
              });
              return;
            }
            if (!hRow.active || (hRow.expires_at && new Date(hRow.expires_at).getTime() <= Date.now())) {
              sendJson(socket, 'huddle:expired', {
                huddleId,
                reason: `Cuộc họp đã đạt giới hạn tối đa ${Number(hRow.max_duration_minutes || 45)} phút`,
              });
              return;
            }
          }
          if (socket.rtcHuddleId && socket.rtcHuddleId !== huddleId) {
            leaveRtcRoom(socket);
          }
          let room = rtcRooms.get(huddleId);
          if (!room) {
            room = new Set();
            rtcRooms.set(huddleId, room);
          }
          const activeSockets = Array.from(room).filter((p) => p !== socket && p.readyState === 1);
          const uniqueUserIds = new Set(activeSockets.map((p) => p.userId).filter(Boolean));
          if (!uniqueUserIds.has(socket.userId) && uniqueUserIds.size >= MAX_RTC_PEERS) {
            sendJson(socket, 'rtc:room-full', {
              huddleId,
              code: 'CALL_ROOM_FULL',
              maxParticipants: MAX_RTC_PEERS,
              error: `Phòng họp đã đạt giới hạn tối đa ${MAX_RTC_PEERS} người tham gia.`,
            });
            return;
          }
          const existingPeers = activeSockets.map(serializePeer);
          room.add(socket);
          socket.rtcHuddleId = huddleId;

          sendJson(socket, 'rtc:peers', {
            huddleId,
            selfPeerId: socket.peerId,
            peers: existingPeers,
          });

          for (const peer of room) {
            if (peer === socket || peer.readyState !== 1) continue;
            sendJson(peer, 'rtc:peer-joined', {
              huddleId,
              ...serializePeer(socket),
            });
          }
          return;
        }

        if (msg.type === 'rtc:leave') {
          leaveRtcRoom(socket);
          return;
        }

        if (msg.type === 'rtc:offer' || msg.type === 'rtc:answer' || msg.type === 'rtc:ice-candidate') {
          const huddleId = String(msg.payload?.huddleId || socket.rtcHuddleId || '').trim();
          const targetPeerId = msg.payload?.targetPeerId;
          const targetUserId = msg.payload?.targetUserId;
          const room = rtcRooms.get(huddleId);
          // Only a peer that joined this room (rtc:join checks the huddle's participants)
          // may signal into it. Otherwise anyone who learned a call id could send an offer,
          // get answered, and receive the participants' audio and video.
          if (!room || socket.rtcHuddleId !== huddleId || !room.has(socket)) return;
          for (const peer of room) {
            if (peer === socket || peer.readyState !== 1) continue;
            if (targetPeerId && peer.peerId !== targetPeerId) continue;
            if (!targetPeerId && targetUserId && peer.userId !== targetUserId) continue;
            sendJson(peer, msg.type, {
              ...msg.payload,
              huddleId,
              fromPeerId: socket.peerId,
              fromUserId: socket.userId,
              fromName: socket.user?.name || 'Thành viên',
            });
          }
          return;
        }

        if (msg.type === 'rtc:media-state') {
          const huddleId = String(msg.payload?.huddleId || socket.rtcHuddleId || '').trim();
          const room = rtcRooms.get(huddleId);
          if (!room || socket.rtcHuddleId !== huddleId || !room.has(socket)) return;
          for (const peer of room) {
            if (peer === socket || peer.readyState !== 1) continue;
            sendJson(peer, 'rtc:media-state', {
              ...msg.payload,
              huddleId,
              peerId: socket.peerId,
              userId: socket.userId,
            });
          }
          return;
        }

        if (msg.type === 'collab:join') {
          const roomType = normalizeCollabRoomType(msg.payload?.roomType);
          const entityId = String(msg.payload?.entityId || '').trim();
          if (!entityId) return;
          const access = authorizeCollabJoin(socket, roomType, entityId);
          if (!access.allowed) {
            sendJson(socket, 'collab:denied', { roomType, entityId, error: access.error || 'Không có quyền truy cập' });
            return;
          }
          const roomKey = buildCollabRoomKey(socket, roomType, entityId);
          let room = collabRooms.get(roomKey);
          if (!room) {
            const ydoc = new Y.Doc();
            let resetEpoch = 1;
            if (wsDeps.db) {
              try {
                let saved = wsDeps.db.prepare('SELECT state_b64, reset_epoch FROM collab_yjs_states WHERE room_key = ?').get(roomKey);
                if (!saved?.state_b64 && roomType === 'doc') {
                  const docRow = wsDeps.db.prepare('SELECT * FROM docs WHERE id = ? AND deleted_at IS NULL').get(entityId);
                  if (docRow) {
                    saved = ensureDocYjsMigrated({ db: wsDeps.db, docRow, serializeDoc: wsDeps.serializeDoc });
                  }
                } else if (!saved?.state_b64 && roomType === 'sheet') {
                  const sheetRow = wsDeps.db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(entityId);
                  if (sheetRow) {
                    saved = ensureSheetYjsMigrated({ db: wsDeps.db, sheetRow, serializeSpreadsheet: wsDeps.serializeSpreadsheet });
                  }
                }
                if (saved?.state_b64) {
                  Y.applyUpdate(ydoc, new Uint8Array(Buffer.from(saved.state_b64, 'base64')));
                }
                resetEpoch = Number(saved?.reset_epoch || 1);
              } catch {}
            }
            room = { ydoc, orgId: access.orgId, roomType, entityId, peers: new Map(), saveTimer: null, resetEpoch, lastEditorId: socket.userId };
            collabRooms.set(roomKey, room);
          }
          if (!socket.collabRooms) socket.collabRooms = new Set();
          socket.collabRooms.add(roomKey);
          const colorIdx = room.peers.size % COLLAB_COLORS.length;
          room.peers.set(socket, {
            peerId: socket.peerId,
            userId: socket.userId,
            name: socket.user?.name || 'Thành viên',
            color: COLLAB_COLORS[colorIdx],
            canWrite: access.canWrite,
            isOwnerOrAdmin: Boolean(access.isOwnerOrAdmin),
            activeId: null,
            activeLabel: null,
          });
          const stateBytes = Y.encodeStateAsUpdate(room.ydoc);
          sendJson(socket, 'collab:sync', {
            roomType,
            entityId,
            selfPeerId: socket.peerId,
            canWrite: access.canWrite,
            resetEpoch: Number(room.resetEpoch || 1),
            updateB64: Buffer.from(stateBytes).toString('base64'),
          });
          const peers = serializeCollabPeers(room);
          for (const peerSocket of room.peers.keys()) {
            sendJson(peerSocket, 'collab:peers', { roomType, entityId, peers });
          }
          return;
        }

        if (msg.type === 'collab:leave') {
          const roomType = normalizeCollabRoomType(msg.payload?.roomType);
          const entityId = String(msg.payload?.entityId || '').trim();
          if (!entityId) return;
          leaveCollabRoom(socket, buildCollabRoomKey(socket, roomType, entityId));
          return;
        }

        if (msg.type === 'collab:update') {
          const roomType = normalizeCollabRoomType(msg.payload?.roomType);
          const entityId = String(msg.payload?.entityId || '').trim();
          const updateB64 = String(msg.payload?.updateB64 || '');
          if (!entityId || !updateB64) return;
          const roomKey = buildCollabRoomKey(socket, roomType, entityId);
          const room = collabRooms.get(roomKey);
          if (!room) return;
          const peerMeta = room.peers.get(socket);
          if (!peerMeta || peerMeta.canWrite === false) {
            sendJson(socket, 'collab:denied', {
              roomType,
              entityId,
              error: 'Bạn chỉ có quyền xem, không thể chỉnh sửa tài liệu này',
            });
            return;
          }
          const currentEpoch = Number(room.resetEpoch || 1);
          if (msg.payload?.resetEpoch !== undefined && Number(msg.payload.resetEpoch) < currentEpoch) {
            const stateB64 = Buffer.from(Y.encodeStateAsUpdate(room.ydoc)).toString('base64');
            if (roomType === 'sheet') {
              sendJson(socket, 'collab:reset', {
                roomType: 'sheet',
                entityId,
                title: room.ydoc.getMap('meta')?.get('title') ?? null,
                tabs: extractTabsFromSheetYdoc(room.ydoc),
                locale: room.ydoc.getMap('meta')?.get('locale') ?? 'vi',
                updateB64: stateB64,
                resetEpoch: currentEpoch,
              });
            } else {
              sendJson(socket, 'collab:reset', {
                roomType,
                entityId,
                title: room.ydoc.getMap('meta')?.get('title') ?? null,
                blocks: extractBlocksFromYdoc(room.ydoc),
                updateB64: stateB64,
                resetEpoch: currentEpoch,
              });
            }
            return;
          }
          const bytes = Buffer.from(updateB64, 'base64');
          if (roomType === 'sheet' && !peerMeta.isOwnerOrAdmin) {
            const existingTabs = extractTabsFromSheetYdoc(room.ydoc) || [];
            const hasProtected = existingTabs.some(
              (t) => Array.isArray(t?.protectedRanges) && t.protectedRanges.length > 0,
            );
            if (hasProtected) {
              let guard = { ok: true };
              const cloneDoc = new Y.Doc();
              try {
                Y.applyUpdate(cloneDoc, Y.encodeStateAsUpdate(room.ydoc));
                Y.applyUpdate(cloneDoc, new Uint8Array(bytes));
                const nextTabs = extractTabsFromSheetYdoc(cloneDoc) || [];
                guard = checkProtectedRangeEdits({
                  existingTabs,
                  nextTabs,
                  userId: socket.userId,
                  isOwnerOrAdmin: false,
                });
              } finally {
                cloneDoc.destroy();
              }
              if (!guard.ok) {
                const stateB64 = Buffer.from(Y.encodeStateAsUpdate(room.ydoc)).toString('base64');
                sendJson(socket, 'collab:reset', {
                  roomType: 'sheet',
                  entityId,
                  title: room.ydoc.getMap('meta')?.get('title') ?? null,
                  tabs: existingTabs,
                  locale: room.ydoc.getMap('meta')?.get('locale') ?? 'vi',
                  updateB64: stateB64,
                  resetEpoch: currentEpoch,
                });
                sendJson(socket, 'collab:sync', {
                  roomType: 'sheet',
                  entityId,
                  selfPeerId: socket.peerId,
                  canWrite: peerMeta.canWrite,
                  resetEpoch: currentEpoch,
                  updateB64: stateB64,
                });
                sendJson(socket, 'collab:denied', {
                  roomType: 'sheet',
                  entityId,
                  reason: guard.reason || 'protected_range',
                  coord: guard.coord || null,
                  range: guard.range || null,
                  error:
                    guard.reason === 'cannot_remove_lock'
                      ? 'Không thể xóa hoặc sửa quy tắc khóa vùng của người khác'
                      : 'Vùng ô này đang được khóa, không thể chỉnh sửa',
                });
                return;
              }
            }
          }
          Y.applyUpdate(room.ydoc, new Uint8Array(bytes));
          room.lastEditorId = socket.userId;
          schedulePersistCollabRoom(roomKey, room);
          sendJson(socket, 'collab:ack', {
            roomType,
            entityId,
            resetEpoch: currentEpoch,
          });
          for (const peerSocket of room.peers.keys()) {
            if (peerSocket === socket || peerSocket.readyState !== 1) continue;
            sendJson(peerSocket, 'collab:update', {
              roomType,
              entityId,
              fromPeerId: socket.peerId,
              fromUserId: socket.userId,
              resetEpoch: currentEpoch,
              updateB64,
            });
          }
          return;
        }

        if (msg.type === 'collab:awareness') {
          const roomType = normalizeCollabRoomType(msg.payload?.roomType);
          const entityId = String(msg.payload?.entityId || '').trim();
          if (!entityId) return;
          const room = collabRooms.get(buildCollabRoomKey(socket, roomType, entityId));
          if (!room) return;
          const meta = room.peers.get(socket);
          if (meta) {
            meta.activeId = msg.payload?.activeId ?? null;
            meta.activeLabel = msg.payload?.activeLabel ?? null;
            const peers = serializeCollabPeers(room);
            for (const peerSocket of room.peers.keys()) {
              sendJson(peerSocket, 'collab:peers', { roomType, entityId, peers });
            }
          }
        }
      } catch {
        // Ignore malformed packets
      }
    });
  });

  const interval = setInterval(() => {
    if (!wss) return;
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
    // Backstop for any path that removes a session without calling disconnectRevokedSessions
    // (expiry, retention cleanup): a socket never outlives its session by more than one round.
    if (wsDeps.db) disconnectRevokedSessions(wsDeps.db, null, 'session_expired');
  }, Math.max(1000, Number(process.env.EKOFLOW_WS_PING_MS) || 30000));
  interval.unref?.();

  wss.on('close', () => clearInterval(interval));
  return wss;
}

// The ws default is 100 MB per message. The largest thing a client legitimately sends is a Yjs
// update carrying a whole document or sheet (up to docMaxBytes / sheetMaxBytes, 5 MB by
// default), base64-encoded inside JSON: about 4/3 of that plus a small envelope. Anything
// bigger is refused (the socket closes with 1009). EKOFLOW_WS_MAX_PAYLOAD overrides it.
export function wsMaxPayloadBytes() {
  const override = Number(process.env.EKOFLOW_WS_MAX_PAYLOAD);
  if (Number.isFinite(override) && override > 0) return Math.floor(override);
  const { docMaxBytes, sheetMaxBytes } = getOfficeLimits();
  return Math.ceil((Math.max(docMaxBytes, sheetMaxBytes) * 4) / 3) + 256 * 1024;
}

// "Typing" is relayed at most once per TYPING_MIN_INTERVAL_MS per socket and chat, and only
// with the fields peers need, so a client cannot fan arbitrary payloads out to a whole chat.
export const TYPING_MIN_INTERVAL_MS = 2000;
function shortId(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= 80 ? s : null;
}

const USER_SCOPED_EVENTS = new Set([
  'notification:created',
  'call:incoming',
  'call:declined',
  'call:dismissed',
  'call:missed',
  'mail:created',
  'mail:updated',
  'mail:deleted',
  'contacts:changed',
]);

export function sendToUser(userId, type, payload) {
  if (!wss || !userId) return 0;
  const packet = JSON.stringify({ type, payload, ts: Date.now() });
  let delivered = 0;
  for (const client of wss.clients) {
    if (client.readyState === 1 && client.authenticated && client.userId === userId) {
      client.send(packet);
      delivered += 1;
    }
  }
  return delivered;
}

export const broadcastToUser = sendToUser;

// Close every live socket of a user (after a lock, membership removal or forced sign-out),
// so cached socket.user state can't keep receiving another company's events. The client
// reconnects and re-authenticates with fresh session data.
export function disconnectUserSockets(userId, reason = 'session_changed') {
  if (!wss || !userId) return 0;
  let closed = 0;
  for (const client of wss.clients) {
    if (client.userId === userId) {
      closeRevokedSocket(client, reason);
      closed += 1;
    }
  }
  return closed;
}

function closeRevokedSocket(client, reason) {
  try {
    client.send(JSON.stringify({ type: 'session:revoked', payload: { reason }, ts: Date.now() }));
  } catch {
    // ignore
  }
  try {
    client.close(4001, reason);
  } catch {
    client.terminate?.();
  }
}

// Close every authenticated socket whose own session row is gone or expired. Call it right
// after deleting sessions (sign-out, revoking a device, admin force sign-out, password change)
// so a revoked device stops receiving events at once instead of at its next reconnect.
// Pass userId to check only that user's sockets; null checks everyone.
export function disconnectRevokedSessions(db, userId = null, reason = 'session_revoked') {
  if (!wss || !db) return 0;
  const lookup = db.prepare('SELECT expires_at FROM sessions WHERE token = ?');
  const now = Date.now();
  let closed = 0;
  for (const client of wss.clients) {
    if (!client.authenticated || client.readyState !== 1) continue;
    if (userId && client.userId !== userId) continue;
    let alive = false;
    if (client.sessionKey) {
      try {
        const row = lookup.get(client.sessionKey);
        alive = Boolean(row) && new Date(row.expires_at).getTime() > now;
      } catch {
        alive = true; // a DB hiccup must not sign everyone out
      }
    }
    if (!alive) {
      closeRevokedSocket(client, reason);
      closed += 1;
    }
  }
  return closed;
}

export function sendToUsers(userIds, type, payload) {
  if (!wss || !Array.isArray(userIds) || userIds.length === 0) return 0;
  const targets = new Set(userIds.filter(Boolean));
  if (targets.size === 0) return 0;
  const packet = JSON.stringify({ type, payload, ts: Date.now() });
  let delivered = 0;
  for (const client of wss.clients) {
    if (client.readyState === 1 && client.authenticated && targets.has(client.userId)) {
      client.send(packet);
      delivered += 1;
    }
  }
  return delivered;
}

export function closeRtcRoom(huddleId, reason = 'Cuộc họp đã đạt giới hạn thời lượng') {
  if (!huddleId) return;
  const room = rtcRooms.get(huddleId);
  if (!room) return;
  for (const peer of Array.from(room)) {
    sendJson(peer, 'huddle:expired', { huddleId, reason });
    peer.rtcHuddleId = null;
  }
  room.clear();
  rtcRooms.delete(huddleId);
}

function sheetBroadcastMeta(sheet) {
  return {
    id: sheet?.id || null,
    org_id: sheet?.org_id || 'org-ekotech',
    title: sheet?.title ?? null,
    owner_id: sheet?.owner_id ?? null,
    visibility: sheet?.visibility || 'org',
    org_access: sheet?.org_access || 'view',
    version: Number(sheet?.version || 1),
    updated_at: sheet?.updated_at ?? null,
  };
}

const TASK_ROLLUP_EVENTS = new Set(['task:created', 'task:updated', 'task:deleted']);

export function broadcast(type, payload, excludeSocket = null, options = {}) {
  broadcastCore(type, payload, excludeSocket, options);
  // A child task changing moves its parent's progress: send the parent too, one level up.
  if (!wss || options?.rollup === false || !TASK_ROLLUP_EVENTS.has(type)) return;
  const parentId = payload?.parent_task_id;
  if (!parentId || parentId === payload?.id || !wsDeps.db || !wsDeps.serializeTask) return;
  const parent = wsDeps.db.prepare('SELECT * FROM tasks WHERE id = ?').get(parentId);
  if (!parent) return;
  broadcastCore('task:updated', wsDeps.serializeTask(parent), null, { ...options, rollup: false });
}

function broadcastCore(type, payload, excludeSocket = null, options = {}) {
  if (!wss) return;
  let packet = JSON.stringify({ type, payload, ts: Date.now() });

  // Call events (state, in-call chat, notes, reactions) only reach people who may open the
  // call: its participants, host, invitees, or members of its channel. They used to go to the
  // whole company, so in-call chat of a private DM call reached everyone.
  const isHuddleEvent = type.startsWith('huddle:') || (type === 'call:dismissed' && !payload?.user_id);
  if (isHuddleEvent) {
    const huddleId = type === 'huddle:updated' ? payload?.id || payload?.huddle_id : payload?.huddle_id || payload?.id;
    const huddle = huddleId && wsDeps.db ? wsDeps.db.prepare('SELECT * FROM huddles WHERE id = ?').get(huddleId) : null;
    if (!huddle || !wsDeps.canAccessChannel) return; // fail closed
    for (const client of wss.clients) {
      if (client === excludeSocket || client.readyState !== 1 || !client.authenticated) continue;
      if (!canAccessHuddle(wsDeps.db, huddle, client.user, wsDeps.canAccessChannel, safeParseJson).ok) continue;
      client.send(packet);
    }
    return;
  }

  if (USER_SCOPED_EVENTS.has(type)) {
    const targetUserId = options?.userId || payload?.user_id || payload?.owner_user_id || null;
    if (!targetUserId) return;
    for (const client of wss.clients) {
      if (client === excludeSocket || client.readyState !== 1 || !client.authenticated) continue;
      if (client.userId === targetUserId) {
        if (options?.orgId && (client.user?.active_org_id || 'org-ekotech') !== options.orgId) continue;
        client.send(packet);
      }
    }
    return;
  }

  let scopedChannel = null;
  if (
    (type.startsWith('message:') || type.startsWith('typing:') || type.startsWith('file:') || type.startsWith('topic:')) &&
    payload?.channel_id &&
    wsDeps.db &&
    wsDeps.canAccessChannel
  ) {
    scopedChannel = wsDeps.db.prepare('SELECT * FROM channels WHERE id = ?').get(payload.channel_id) || null;
  }

  // Channel events (created/updated/tabs) only reach people who can open the
  // channel, plus anyone just removed from it (so their list drops it). The
  // payload is cut to the id: clients refetch their own channel list, and the
  // enriched row carries the actor's unread counts and the last message text.
  let channelExtraUserIds = null;
  // Read updates say who read which chat: only the chat's own members hear them. With no
  // chat named (mark everything read) they only go to the reader's other devices.
  if (type === 'channel:reads_updated') {
    const chId = payload?.channel_id || null;
    if (!chId) {
      const readerId = payload?.user_id;
      if (!readerId) return;
      for (const client of wss.clients) {
        if (client === excludeSocket || client.readyState !== 1 || !client.authenticated) continue;
        if (client.userId === readerId) client.send(packet);
      }
      return;
    }
    const row = wsDeps.db ? wsDeps.db.prepare('SELECT * FROM channels WHERE id = ?').get(chId) : null;
    if (!row || !wsDeps.canAccessChannel) return; // fail closed
    scopedChannel = row;
  }
  if (type.startsWith('channel:') && type !== 'channel:reads_updated') {
    const chId = payload?.channel_id || payload?.id || null;
    const row = chId && wsDeps.db ? wsDeps.db.prepare('SELECT * FROM channels WHERE id = ?').get(chId) : null;
    if (!row || !wsDeps.canAccessChannel) return; // fail closed
    scopedChannel = row;
    channelExtraUserIds = new Set(Array.isArray(options?.alsoUserIds) ? options.alsoUserIds : []);
    payload = { id: row.id, channel_id: row.id, org_id: row.org_id || 'org-ekotech' };
    packet = JSON.stringify({ type, payload, ts: Date.now() });
  }

  let scopedDoc = options?.docRow || null;
  if (!scopedDoc && type.startsWith('doc:') && wsDeps.db && wsDeps.docAccessLevel) {
    const docId = payload?.id || payload?.doc_id || null;
    if (docId) scopedDoc = wsDeps.db.prepare('SELECT * FROM docs WHERE id = ?').get(docId) || null;
  }

  // Sheet events: only people who can open the sheet hear about it, and the
  // payload carries list metadata only (clients refetch the sheet themselves).
  let scopedSheet = options?.sheetRow || null;
  if (!scopedSheet && type.startsWith('sheet:') && wsDeps.db && wsDeps.sheetAccessLevel) {
    const sheetId = payload?.id || payload?.sheet_id || null;
    if (sheetId) scopedSheet = wsDeps.db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(sheetId) || null;
  }
  if (type.startsWith('sheet:')) {
    const src = scopedSheet || payload || {};
    payload = sheetBroadcastMeta(src);
    packet = JSON.stringify({ type, payload, ts: Date.now() });
  }
  // Task events only reach people who may see the task. Someone who could see a
  // task before an update but no longer can (it went private) gets a delete.
  let scopedTask = null;
  if (type.startsWith('task:') && type !== 'task:deleted' && wsDeps.db && wsDeps.canViewTask) {
    const taskId = type === 'task:created' || type === 'task:updated' ? payload?.id : payload?.task_id;
    if (taskId) scopedTask = wsDeps.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) || null;
  }
  const hiddenTaskPacket =
    scopedTask && type === 'task:updated'
      ? JSON.stringify({ type: 'task:deleted', payload: { id: scopedTask.id, reason: 'hidden' }, ts: Date.now() })
      : null;

  // Approval events carry the request's details: only people who may see that approval get them.
  const isApprovalEvent = type.startsWith('approval:');
  let scopedApproval = null;
  if (isApprovalEvent && wsDeps.db) {
    const approvalId = payload?.id || payload?.approval_id;
    if (approvalId) scopedApproval = wsDeps.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId) || null;
  }

  const isBaseEvent = type.startsWith('base:');
  let scopedBase = options?.baseRow || null;
  if (isBaseEvent && !scopedBase && wsDeps.db) {
    const baseId = payload?.tableId || payload?.table_id || payload?.id;
    if (baseId) scopedBase = wsDeps.db.prepare('SELECT * FROM base_tables WHERE id = ?').get(baseId) || null;
  }

  const isCalendarEvent = type.startsWith('calendar:');
  let scopedCalendar = options?.eventRow || null;
  if (isCalendarEvent && !scopedCalendar && wsDeps.db) {
    const eventId = payload?.id || payload?.event_id;
    if (eventId) scopedCalendar = wsDeps.db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId) || null;
  }

  const isCheckinEvent = type === 'checkin:updated';

  const isTaskListEvent = type.startsWith('task_list:');
  let scopedTaskList = options?.taskListRow || null;
  if (isTaskListEvent && type !== 'task_list:deleted' && !scopedTaskList && wsDeps.db) {
    const listId = payload?.id || payload?.list_id;
    if (listId) scopedTaskList = wsDeps.db.prepare('SELECT * FROM task_lists WHERE id = ?').get(listId) || null;
  }

  // Chat events follow their chat's company. Callers sometimes pass the sender's open company,
  // which for a personal DM (not tied to a company) kept the other person from getting it live.
  const chatScopedEvent = Boolean(scopedChannel) && /^(message|typing|file|topic):/.test(type);
  const targetOrgId =
    (chatScopedEvent ? scopedChannel.org_id || 'org-ekotech' : null) ||
    options?.orgId ||
    payload?.org_id ||
    payload?.active_org_id ||
    scopedChannel?.org_id ||
    scopedDoc?.org_id ||
    scopedSheet?.org_id ||
    scopedBase?.org_id ||
    scopedCalendar?.org_id ||
    scopedTaskList?.org_id ||
    null;

  // Personal DMs (contacts outside a shared company) are not tied to an org:
  // deliver only to the channel's members, whatever org they have open.
  let personalChannel = null;
  if (targetOrgId === 'personal') {
    personalChannel =
      scopedChannel ||
      (wsDeps.db ? wsDeps.db.prepare('SELECT * FROM channels WHERE id = ?').get(payload?.channel_id || payload?.id || '') : null);
    if (!personalChannel || personalChannel.org_id !== 'personal' || !wsDeps.canAccessChannel) return;
  }

  for (const client of wss.clients) {
    if (client === excludeSocket || client.readyState !== 1 || !client.authenticated) continue;
    if (personalChannel) {
      if (!wsDeps.canAccessChannel(personalChannel, client.user)) continue;
      client.send(packet);
      continue;
    }
    if (targetOrgId) {
      const clientOrgId = client.user?.active_org_id || 'org-ekotech';
      if (clientOrgId !== targetOrgId) continue;
    }
    if (scopedChannel && wsDeps.canAccessChannel && !wsDeps.canAccessChannel(scopedChannel, client.user)) {
      if (channelExtraUserIds && channelExtraUserIds.has(client.userId)) client.send(packet);
      continue;
    }
    if (scopedDoc && wsDeps.docAccessLevel && !wsDeps.docAccessLevel(scopedDoc, client.user, wsDeps.db)) {
      continue;
    }
    if (type.startsWith('sheet:')) {
      // Fail closed: without the row or the access check we can't tell who may see it.
      if (!scopedSheet || !wsDeps.sheetAccessLevel) continue;
      if (!wsDeps.sheetAccessLevel(scopedSheet, client.user, wsDeps.db)) continue;
    }
    if (isApprovalEvent) {
      // Fail closed: without the row or the check we can't tell who may see it.
      if (!scopedApproval || !wsDeps.canViewApproval) continue;
      if (!wsDeps.canViewApproval(client.user, scopedApproval)) continue;
    }
    if (isBaseEvent) {
      if (!scopedBase || !wsDeps.canViewBase) continue;
      if (!wsDeps.canViewBase(wsDeps.db, scopedBase, client.user)) continue;
    }
    if (isCalendarEvent) {
      if (scopedCalendar) {
        const attendees = safeParseJson(scopedCalendar.attendees_json, []);
        const isParticipant =
          scopedCalendar.creator_id === client.userId ||
          (Array.isArray(attendees) && attendees.includes(client.userId));
        if (client.user?.role_key === 'guest' && !isParticipant) continue;
        if (scopedCalendar.visibility === 'private' && !isParticipant) continue;
        if (scopedCalendar.visibility === 'busy_only' && !isParticipant) {
          if (wsDeps.maskEventForViewer) {
            const masked = wsDeps.maskEventForViewer({ ...payload, attendees }, client.userId);
            client.send(JSON.stringify({ type, payload: masked, ts: Date.now() }));
          }
          continue;
        }
      } else if (client.user?.role_key === 'guest') {
        continue;
      }
    }
    if (isCheckinEvent) {
      const checkinUserId = payload?.user_id;
      const isSelf = checkinUserId && client.userId === checkinUserId;
      const canViewAll =
        client.user?.role_key !== 'guest' &&
        wsDeps.canViewAllAttendance &&
        wsDeps.canViewAllAttendance(client.user, targetOrgId || client.user?.active_org_id || 'org-ekotech');
      if (!isSelf && !canViewAll) continue;
    }
    if (isTaskListEvent) {
      if (type === 'task_list:deleted') {
        if (client.user?.role_key === 'guest') continue;
        client.send(JSON.stringify({ type, payload: { id: payload?.id || payload?.list_id }, ts: Date.now() }));
        continue;
      }
      if (!scopedTaskList || !wsDeps.canViewTaskList) continue;
      if (!wsDeps.canViewTaskList(wsDeps.db, client.user, scopedTaskList)) continue;
    }
    if (type.startsWith('topic:') && scopedChannel && wsDeps.canAccessChannel && !wsDeps.canAccessChannel(scopedChannel, client.user)) {
      continue;
    }
    if (scopedTask && !wsDeps.canViewTask(wsDeps.db, client.user, scopedTask)) {
      if (hiddenTaskPacket) client.send(hiddenTaskPacket);
      continue;
    }
    client.send(packet);
  }
}
