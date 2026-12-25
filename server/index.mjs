import fs from 'node:fs';
import { createSendRateLimiter } from './middleware/rateLimit.mjs';
import { pageAuditLogs } from './utils/auditPaging.mjs';
import { startDataRetention } from './utils/dataRetention.mjs';
import { startOrphanChatFileSweep } from './utils/chatFileSweep.mjs';
import { runDueChatReminders } from './utils/chatReminders.mjs';
import { AUTO_DELETE_CHOICES, describeAutoDelete, runAutoDeleteMessages } from './utils/chatAutoDelete.mjs';
import { compressResponses, staticCompressed } from './utils/httpCompression.mjs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { v4 as uuid } from 'uuid';
import {
  db,
  DATA_DIR,
  UPLOADS_DIR,
  seedIfEmpty,
  ensurePhase2Seed,
  ensurePhase3Seed,
  ensureV3Seed,
  ensureWave2Seed,
  ensureEnterpriseSeed,
  ensureEnterpriseV2Seed,
  seedCleanProduction,
  computeShiftMetrics,
  toVnDateParts,
  addVnCalendarDays,
  getBootstrapData,
  decorateApprovalsForUser,
  loadDoneTasksPage,
  loadClosedApprovalsPage,
  parseJson,
  canAccessChannel,
  PERSONAL_CHANNEL_ORG,
  listChannelRowsForUser,
  enrichChannelForUser,
  enrichMessageForUser,
  buildFtsMatchQuery,
  foldVietnameseText,
  searchFtsIds,
  serializeMessage,
  serializeMessageForBroadcast,
  serializeTask,
  recordTaskActivity,
  serializeDoc,
  serializeApproval,
  serializePoll,
  canViewApproval,
  anonymizePollPayload,
  serializeOkr,
  serializeSkill,
  serializeHuddle,
  serializeEmail,
  serializeSpreadsheet,
  serializeBaseTable,
  serializeBaseRecord,
  serializeCalendarEvent,
  ensureOrgMeetingRooms,
  migrateLegacyCalendarEvents,
} from './db.mjs';
import { handleBotReply, shouldTriggerBot } from './bot.mjs';
import { decryptField, encryptField } from './cryptoVault.mjs';
import { CHANNEL_SCAN_CAP, fieldEncryptionOn, filterRowsByDecryptedText } from './utils/encryptedMessageSearch.mjs';
import {
  attachUser,
  onSessionCreated,
  DEFAULT_ROLES,
  getRolePermissions,
  getUserOrgId,
  hashPassword,
  hasPermission,
  isPlatformOperator,
  parseCookies,
  requireAuth,
  requireNonGuest,
  requirePermission,
  requirePlatformOperator,
  sanitizeUser,
  VALID_LOCALES,
  validateSessionToken,
  verifyPassword,
  writeAudit,
} from './auth.mjs';
import { apiRateLimit, errorHandler, rejectInvalidFieldTypes, requestContext, securityHeaders } from './middleware/security.mjs';
import { installAsyncErrorForwarding, installProcessErrorLogging } from './middleware/asyncErrors.mjs';
import { corsOptionsFor } from './utils/corsPolicy.mjs';
import { createAuthRouter } from './routes/auth.mjs';
import { baseAccessLevel, canViewBase, canEditBase, canManageBase, BASE_VIEW_ERROR, BASE_EDIT_ERROR } from './utils/baseAccess.mjs';
import { hydrateComputedRecords } from './utils/baseCompute.mjs';
import { createEnterpriseRouter, createNotification } from './routes/enterprise.mjs';
import { recordAdminPrivateAccess, recordAdminPrivateListing } from './utils/adminPrivateAccess.mjs';
import { createOrgRouter } from './routes/orgs.mjs';
import { createMeshRouter } from './routes/mesh.mjs';
import { createWorkflowsRouter } from './routes/workflows.mjs';
import {
  createAttendanceGroupsRouter,
  evaluateCheckinPolicy,
  findUserAttendanceGroup,
  getVietnamPublicHolidays,
  resolveShiftForDate,
} from './routes/attendanceGroups.mjs';
import { createBaseProRouter } from './routes/basePro.mjs';
import { createWorkProRouter } from './routes/workPro.mjs';
import { createTaskTemplatesRouter } from './routes/taskTemplates.mjs';
import { createTaskListsRouter, canEditTaskList, getTaskListRole } from './routes/taskLists.mjs';
import { createAdminExportRouter } from './routes/adminExport.mjs';
import { csvCell, csvRow } from './utils/csvExport.mjs';
import { resolveCloudFileRefs, sendCloudRefError } from './utils/cloudFileRefs.mjs';
import { blockedUploadExtension, readUploadPolicy, uploadBlockedResponse } from './utils/uploadPolicy.mjs';
import { createTaskStatusesRouter, resolveStatusForTask, normalizeStatusCategory } from './routes/taskStatuses.mjs';
import {
  TASK_HIDDEN_ERROR,
  TASK_READONLY_ERROR,
  TASK_VISIBILITIES,
  buildTaskAccessContext,
  canChangeTaskVisibility,
  canEditTaskWith,
  canViewTask,
  canViewTaskWith,
  filterVisibleTasks,
} from './utils/taskAccess.mjs';
import { areContacts, createContactsRouter, isBlockedEither } from './routes/contacts.mjs';
import { createCommsProRouter } from './routes/commsPro.mjs';
import { createChannelInvitesRouter } from './routes/channelInvites.mjs';
import { createKnowledgeProRouter, docAccessLevel, docBroadcastMeta, sheetAccessLevel, autoLinkEntities } from './routes/knowledgePro.mjs';
import { createPlatformEnterpriseRouter } from './routes/platformEnterprise.mjs';
import { getDiskStatus, getLatestBackupRun } from './utils/pilotBackup.mjs';
import { startOffsiteBackupScheduler } from './utils/offsiteBackup.mjs';
import { getRuntimeMetrics, startEventLoopMonitor } from './utils/runtimeMetrics.mjs';
import { createMeetingsRouter } from './routes/meetings.mjs';
import { createSystemDiagnosticsRouter } from './routes/systemDiagnostics.mjs';
import { createOrgConfigRouter } from './routes/orgConfig.mjs';
import { createOrgSsoRouter } from './routes/orgSso.mjs';
import { createScimRouter } from './routes/scim.mjs';
import { createWikiSpacesRouter } from './routes/wikiSpaces.mjs';
import { wikiParentError } from './utils/wikiSpaces.mjs';
import { createVaultRouter } from './routes/vault.mjs';
import { createMailGatewayRouter } from './routes/mailGateway.mjs';
import { createNotificationsRouter } from './routes/notifications.mjs';
import { createPlatformOpsRouter, createSupportRouter } from './routes/platformOps.mjs';
import { createBillingRouter, FREE_SEAT_LIMIT, PRICE_ANNUAL_USD, PRICE_MONTHLY_USD, countOrgActiveUsers } from './routes/billing.mjs';
import { createAdsRouter } from './routes/ads.mjs';
import { createLarkDesktopRouter, maybeTriggerOooAutoReply } from './routes/larkDesktop.mjs';
import { createLarkPowerRouter } from './routes/larkPower.mjs';
import { createPulseRouter } from './routes/pulse.mjs';
import {
  checkProtectedRangeEdits,
  exportSpreadsheetToXlsxBuffer,
  importXlsxBufferToTabs,
} from './utils/sheetXlsx.mjs';
import { closeXlsxImportPool, importXlsxOffThread } from './utils/xlsxImportPool.mjs';
import { ensureVapidKeys, getUserNotificationPrefs, isDndActive, matchAlertKeyword, serializeNotificationPrefs, startNotificationScheduler } from './pushEngine.mjs';
import { closeAllSockets, flushAllCollabRooms, sendToUser } from './ws.mjs';
import { startMeshHealthWorker } from './meshStorage.mjs';
import { decryptSecret, encryptSecret, secretAad } from './cryptoVault.mjs';
import {
  getInfraReadinessReport,
  initReadyInfrastructure,
  recordReminderWorkerTick,
  registerGracefulShutdown,
} from './utils/infraBootstrap.mjs';
import {
  computeOkrWithProgress,
  isChannelGroupAdmin,
  isUserInOrg,
  normalizeKeyResults,
  requireChannelAccess,
  requireOrgRow,
  runScheduledOkrReminders,
} from './utils/guards.mjs';
import {
  VALID_COMPLETION_MODES,
  VALID_RECURRENCE_RULES,
  VALID_REMINDER_RULES,
  computeReminderAt,
  normalizeOrgUserIds,
  normalizeSubtasks,
  runScheduledTaskReminders,
  spawnNextRecurringInstance,
} from './utils/taskEngine.mjs';
import {
  cancelUndoOutboxTimer,
  deliverEmailCopiesAndExternal,
  dispatchScheduledEmailRecord,
  enqueueAndDispatchExternal,
  flushUndoOutboxEmail,
  scheduleUndoOutboxFlush,
  startMailBackgroundWorker,
  syncEmailFlagsToImap,
  wakeDueSnoozedEmails,
} from './mailGateway.mjs';
import { extractIcsInvite, searchEmailsWithOperators } from './utils/mailEngine.mjs';
import { computeMailCounts, decodeMailCursor, pageMailRows } from './utils/mailPaging.mjs';
import { dispatchWebhookEvent } from './utils/webhooks.mjs';
import {
  evaluateBaseRecordConditions,
  executeBaseRuleActions,
  nextBaseAutoNumber,
  recordBaseHistory,
  runBaseAutomationsForTable,
  runScheduledBaseReminders,
} from './utils/baseAutomationEngine.mjs';
import {
  adjustChunkRefs,
  assertOrgStorageQuota,
  chunkExists,
  DEFAULT_CHUNK_SIZE,
  getCloudStats,
  ingestBufferAsFile,
  readVersionRangeBuffer,
  runGarbageCollect,
  sha256,
  storeChunk,
  streamVersionWithRange,
  versionReadable,
} from './cloud.mjs';
import { canManageTrashEntry, purgeExpiredTaskTrash, restoreTrashEntry, serializeTrashEntry, trashTask, TASK_TRASH_DAYS } from './utils/taskTrash.mjs';
import { checkSheetTabsLimits, checkDocBlocksLimits, purgeSheetCompletely, purgeExpiredSheetTrash, SHEET_TRASH_DAYS } from './utils/officeLimits.mjs';
import {
  attachWebSocket,
  broadcast,
  closeRtcRoom,
  getLiveDocBlocks,
  getLiveSheetTabs,
  getRoomPeers,
  getRtcStats,
  resetDocYjsRoom,
  resetSheetYjsRoom,
  syncSheetMetaToLiveYjs,
  disconnectUserSockets,
  isUserOnline,
} from './ws.mjs';
import { isCompanyMember, isMultiCompanyUser, otherCompanyIds, MULTI_ORG_MESSAGE, removeFromCompany } from './utils/orgMembership.mjs';
import { performHandover, summarizeHandover, validateSuccessor } from './utils/memberHandover.mjs';
import { describeWindow, getMessageWindows, isWithinWindow } from './utils/messageWindows.mjs';
import { migrateAllLegacyDocsToYjs, normalizeDocBlocks } from './utils/docYjs.mjs';
import {
  countSheetCells,
  maybeCreateSheetSnapshot,
  mergeSheetMetadataOntoTabs,
  migrateAllLegacySheetsToYjs,
  normalizeSheetLocale,
} from './utils/sheetYjs.mjs';
import { exportDocToDocxBuffer, importDocxBufferToBlocks } from './utils/docDocx.mjs';
import { getClientIp } from './utils/clientIp.mjs';
import { enforceOrgIpAllowlist } from './utils/ipAllowlist.mjs';
import { enforceOrgTwoFactor, twoFactorRequiredFor } from './utils/orgSecurityPolicy.mjs';
import { describeDevice } from './utils/deviceLabel.mjs';
import {
  addVnDays,
  adjustRruleForSplit,
  buildIcsCalendar,
  expandEventsInRange,
  findRoomConflict,
  localizeEventForViewer,
  maskEventForViewer,
  normalizeEventTiming,
  normalizeReminders,
  normalizeVisibility,
  parseIcsToEvents,
  truncateRruleBefore,
  utcIsoToVnParts,
  validateRrule,
  vnDayEndUtcMs,
  vnDayStartUtcMs,
} from './utils/calendarEngine.mjs';
import { normalizeTimeZone, resolveUserTimeZone } from './utils/timezones.mjs';
import { normalizeExternalAttendees, sendEventInvites, sendInviteReply } from './utils/calendarInvites.mjs';
import {
  CLOUD_TRASH_RETENTION_DAYS,
  cloudFileAccessLevel,
  cloudFolderAccessLevel,
  collectSubfolderTreeIds,
  isFolderDescendant,
  purgeExpiredCloudTrash,
} from './utils/cloudAcl.mjs';
import { runUnifiedGlobalSearch } from './utils/searchEngine.mjs';
import { GeminiError } from './utils/gemini.mjs';
import { ensureLinkPreviewTable, getLinkPreviewCached } from './utils/linkPreview.mjs';
import {
  getOrgGeminiCipher,
  getOrgGeminiKeyRow,
  getTranslateDictionaryMode,
  isPlausibleGeminiKey,
  setOrgGeminiCipher,
} from './utils/orgAiSettings.mjs';
import {
  normalizeTranslateLang,
  translateWithDictionary,
  translateWithGemini,
  TRANSLATE_MAX_CHARS,
} from './utils/translate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = process.env.EKOFLOW_CLIENT_DIST
  ? path.resolve(process.env.EKOFLOW_CLIENT_DIST)
  : path.join(__dirname, '..', 'client', 'dist');
const OPS_DIST = process.env.EKOFLOW_OPS_DIST
  ? path.resolve(process.env.EKOFLOW_OPS_DIST)
  : path.join(__dirname, '..', 'ops-dist');
const DISABLE_PUBLIC_OPS = process.env.EKOFLOW_DISABLE_PUBLIC_OPS === '1';
const OPS_PORT = Number(process.env.EKOFLOW_OPS_PORT || 0);
const PORT = Number(process.env.PORT || 3840);

const useCleanSeed =
  process.env.EKOFLOW_CLEAN_START === '1' || (process.env.NODE_ENV === 'production' && process.env.EKOFLOW_DEMO !== '1');
if (useCleanSeed) {
  seedCleanProduction();
} else {
  seedIfEmpty();
  ensurePhase2Seed();
  ensurePhase3Seed();
  ensureV3Seed();
  ensureWave2Seed();
  ensureEnterpriseSeed();
  ensureEnterpriseV2Seed();
}
migrateAllLegacyDocsToYjs({ db, serializeDoc });
migrateAllLegacySheetsToYjs({ db, serializeSpreadsheet });
migrateLegacyCalendarEvents(db);
ensureOrgMeetingRooms(db, 'org-ekotech');

installAsyncErrorForwarding();
installProcessErrorLogging();

const app = express();
app.use(requestContext);
app.use(securityHeaders);
app.use(compressResponses());
app.use(
  cors(
    corsOptionsFor({
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Chunk-Hash'],
      exposedHeaders: ['X-Has-More', 'X-Next-Cursor', 'X-Total-Count', 'X-Search-Scan-Capped'],
    }),
  ),
);
app.use(
  express.json({
    limit: '25mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);
app.use(rejectInvalidFieldTypes);
app.use(attachUser(db));
app.use(enforceOrgIpAllowlist(db, getClientIp));
app.use(enforceOrgTwoFactor(db));

onSessionCreated(({ userId, deviceInfo, ipAddress }) => {
  const { key, label } = describeDevice(deviceInfo);
  const now = new Date().toISOString();
  const known = db.prepare('SELECT 1 FROM known_devices WHERE user_id = ? AND device_key = ?').get(userId, key);
  const hasAny = known || db.prepare('SELECT 1 FROM known_devices WHERE user_id = ? LIMIT 1').get(userId);
  db.prepare(
    `INSERT INTO known_devices (user_id, device_key, label, first_seen_at, last_seen_at, last_ip) VALUES (?,?,?,?,?,?)
     ON CONFLICT(user_id, device_key) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_ip = excluded.last_ip`,
  ).run(userId, key, label, now, now, ipAddress || null);
  if (known || !hasAny) return;
  const user = db.prepare('SELECT active_org_id FROM users WHERE id = ?').get(userId);
  createNotification(db, broadcast, {
    user_id: userId,
    org_id: user?.active_org_id || null,
    type: 'security',
    title: `Đăng nhập mới trên ${label}`,
    body: `Địa chỉ ${ipAddress || 'không rõ'}. Nếu không phải bạn, hãy đổi mật khẩu và đăng xuất thiết bị đó trong Cài đặt > Thiết bị.`,
    target_tab: 'home',
    urgent: true,
  });
});

function decodeUtf8Filename(name) {
  if (!name) return 'file';
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (decoded.includes('\uFFFD')) return name;
    return decoded;
  } catch {
    return name;
  }
}

function classifyFile(mime, filename) {
  const ext = path.extname(filename || '').toLowerCase();
  if ((mime || '').startsWith('image/') || (mime || '').startsWith('video/')) return 'media';
  if ((mime || '').startsWith('audio/') || ['.webm', '.mp3', '.wav', '.ogg', '.m4a'].includes(ext)) return 'audio';
  if (['.svg', '.fig', '.psd', '.ai', '.sketch', '.rar', '.zip', '.7z'].includes(ext)) return 'design';
  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.ppt', '.pptx', '.txt', '.md', '.json'].includes(ext)) return 'doc';
  return 'other';
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const cleanOrig = decodeUtf8Filename(file.originalname);
      const ext = path.extname(cleanOrig).slice(0, 16);
      cb(null, `${Date.now()}-${uuid().slice(0, 8)}${ext}`);
    },
  }),
  // 20 files plus one small preview image for each picture (see /api/upload).
  limits: { fileSize: 200 * 1024 * 1024, files: 40 },
});

// ---- Chat file access ----
// A file sent in a chat follows that chat: only people who can open the channel
// it was sent in (or a channel it was later forwarded to) may download it.
// Files not tied to any chat keep the company rule below.
function uploadStoredNameFromUrl(url) {
  const m = /\/uploads\/([^/?#]+)/.exec(String(url || ''));
  return m ? path.basename(decodeURIComponent(m[1])) : null;
}
function uploadChannelIds(storedName, fileRec) {
  const ids = new Set(db.prepare('SELECT channel_id FROM file_channel_grants WHERE stored_name = ?').all(storedName).map((r) => r.channel_id));
  if (fileRec?.channel_id) ids.add(fileRec.channel_id);
  return [...ids];
}
// true / false when the file belongs to chats; null when it is not a chat file.
function chatUploadAccess(user, storedName, fileRec) {
  const chIds = uploadChannelIds(storedName, fileRec);
  if (chIds.length === 0) return null;
  for (const chId of chIds) {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(chId);
    if (ch && canAccessChannel(ch, user)) return true;
  }
  return false;
}
function canUserReadUpload(user, storedName, fileRec) {
  if (!fileRec) return false;
  if (fileRec.uploader_id === user.id) return true;
  const chat = chatUploadAccess(user, storedName, fileRec);
  if (chat !== null) return chat;
  return false;
}
// Re-sending or forwarding attachments into a channel lets that channel open
// them, but only for files the sender could open themselves.
function grantAttachmentsToChannel(user, attachments, channelId) {
  const list = Array.isArray(attachments) ? attachments : parseJson(attachments, []);
  if (!Array.isArray(list) || list.length === 0 || !channelId) return;
  const ins = db.prepare('INSERT OR IGNORE INTO file_channel_grants (stored_name, channel_id, granted_by, created_at) VALUES (?,?,?,?)');
  const now = new Date().toISOString();
  for (const a of list.slice(0, 50)) {
    const stored = uploadStoredNameFromUrl(a?.url || a?.path || '');
    if (!stored) continue;
    const rec = db.prepare('SELECT uploader_id, channel_id FROM files WHERE stored_name = ?').get(stored);
    if (!rec || !canUserReadUpload(user, stored, rec)) continue;
    ins.run(stored, channelId, user.id, now);
  }
}

function canUserReadUploadFile(user, orgId, safeName) {
  let fileRec = db.prepare('SELECT original_name, mime_type, uploader_id, channel_id FROM files WHERE stored_name = ?').get(safeName);
  let aclName = safeName;
  if (!fileRec) {
    // A picture's small preview follows the picture's own access rules.
    const parent = db.prepare('SELECT stored_name, original_name, uploader_id, channel_id, thumb_name FROM files WHERE thumb_name = ?').get(safeName);
    if (parent) {
      const ext = path.extname(safeName).toLowerCase();
      aclName = parent.stored_name;
      fileRec = {
        original_name: parent.original_name,
        uploader_id: parent.uploader_id,
        channel_id: parent.channel_id,
        mime_type: ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/webp',
      };
    }
  }
  if (!fileRec) return { allowed: false, fileRec: null, aclName };
  if (fileRec.uploader_id && fileRec.uploader_id !== user.id && !user.is_platform_admin) {
    const chat = chatUploadAccess(user, aclName, fileRec);
    if (chat === false) return { allowed: false, fileRec, aclName };
    if (chat === null) {
      let sameOrg = false;
      try {
        sameOrg = Boolean(
          orgId &&
            db
              .prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ? LIMIT 1')
              .get(orgId, fileRec.uploader_id),
        );
        // Attachments stay visible in their channel even after the uploader leaves the company.
        if (!sameOrg && orgId && fileRec.channel_id) {
          const ch = db.prepare('SELECT org_id FROM channels WHERE id = ?').get(fileRec.channel_id);
          sameOrg = Boolean(ch && (ch.org_id || 'org-ekotech') === orgId);
        }
      } catch {
        sameOrg = true; // membership table not ready (very old DB): keep previous behaviour
      }
      if (!sameOrg) return { allowed: false, fileRec, aclName };
    }
  }
  return { allowed: true, fileRec, aclName };
}

app.get('/uploads/:storedName', requireAuth, (req, res) => {
  const safeName = path.basename(req.params.storedName);
  const fullPath = path.join(UPLOADS_DIR, safeName);
  if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  const orgId = getUserOrgId(req);
  if (req.user.role_key === 'guest' && getOrgDlpPolicies(orgId).blockGuestDownload) {
    return res.status(403).json({ error: 'Quản trị viên đã chặn tài khoản khách tải tệp' });
  }
  const { allowed, fileRec } = canUserReadUploadFile(req.user, orgId, safeName);
  if (!allowed && fileRec) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  if (fileRec?.mime_type) res.setHeader('Content-Type', fileRec.mime_type);
  // Uploaded files are user content served from the app's own origin. Only plain media and
  // PDF may open inline; anything else (HTML, SVG, JS...) is forced to download and sandboxed
  // so an uploaded page cannot run script as the viewer (stored XSS).
  const effectiveType = String(fileRec?.mime_type || '').split(';')[0].trim().toLowerCase();
  const ext = path.extname(safeName).toLowerCase();
  const inlineSafe = effectiveType
    ? /^(image\/(png|jpe?g|gif|webp|avif|bmp)|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/pdf)$/.test(effectiveType)
    : ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.mp4', '.webm', '.mp3', '.wav', '.ogg', '.m4a', '.pdf'].includes(ext);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.query.download === '1' || !inlineSafe) {
    const downloadName = fileRec?.original_name || safeName;
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
  }
  if (!inlineSafe) {
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  }
  // Stored names are unique and never reused, so the viewer's own browser may keep the
  // file for a day instead of asking again on every scroll.
  res.setHeader('Cache-Control', 'private, max-age=86400');
  return res.sendFile(fullPath);
});

// ================= HEALTH & AUTH =================
// Link previews for URLs in chat. Fetched server-side with private-network guards
// (utils/linkPreview.mjs), cached for a day, and limited per user.
ensureLinkPreviewTable(db);
const linkPreviewHits = new Map();
app.get('/api/link-preview', requireAuth, async (req, res) => {
  const url = String(req.query.url || '').slice(0, 2048);
  if (!url) return res.status(400).json({ ok: false, error: 'INVALID_URL' });
  if (process.env.EKOFLOW_DISABLE_RATE_LIMIT !== '1') {
    const now = Date.now();
    const recent = (linkPreviewHits.get(req.user.id) || []).filter((t) => now - t < 60_000);
    if (recent.length >= 40) return res.status(429).json({ ok: false, error: 'RATE_LIMITED' });
    recent.push(now);
    linkPreviewHits.set(req.user.id, recent);
    if (linkPreviewHits.size > 5000) linkPreviewHits.clear();
  }
  try {
    const result = await getLinkPreviewCached(db, url);
    res.set('Cache-Control', 'private, max-age=3600');
    res.json(result);
  } catch {
    res.json({ ok: false, error: 'FETCH_FAILED' });
  }
});

function canViewInfraDetails(req) {
  return Boolean(req.user && isPlatformOperator(req));
}

function getDbStatus() {
  try {
    db.prepare('SELECT 1').get();
    return 'ok';
  } catch {
    return 'error';
  }
}

app.get('/api/health', (req, res) => {
  const dbStatus = getDbStatus();
  const ok = dbStatus === 'ok';
  res.set('Cache-Control', 'no-store');
  res.status(ok ? 200 : 503);
  if (!canViewInfraDetails(req)) return res.json({ ok, service: 'ekoflow-v2' });
  res.json({
    ok,
    service: 'ekoflow-v2',
    version: '3.1.0',
    clean_mode: process.env.EKOFLOW_CLEAN_START === '1',
    demo: process.env.EKOFLOW_DEMO === '1' && process.env.DISABLE_DEMO_SWITCH !== '1',
    port: PORT,
    db: dbStatus,
    time: new Date().toISOString(),
    uptime_sec: Math.round(process.uptime()),
    memory_mb: Math.round(process.memoryUsage().rss / 1048576),
    disk: getDiskStatus(DATA_DIR),
    backup: getLatestBackupRun(db),
    rtc: getRtcStats(),
  });
});

app.get('/api/health/ready', (req, res) => {
  const report = getInfraReadinessReport({ db, dataDir: DATA_DIR });
  res.set('Cache-Control', 'no-store');
  res.status(report.ok ? 200 : 503);
  if (!canViewInfraDetails(req)) return res.json({ ok: report.ok, status: report.ok ? 'ready' : 'not_ready' });
  res.json({
    ...report,
    runtime: getRuntimeMetrics({ wsConnections: getRtcStats().wsClients, disk: getDiskStatus(DATA_DIR) }),
  });
});

// Signed-in users need the LAN addresses for device pairing; hostname stays platform-only.
app.get('/api/system/network-info', requireAuth, (req, res) => {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const entries of Object.values(ifaces)) {
    for (const addr of entries || []) {
      if (addr.family === 'IPv4' && !addr.internal && addr.address) {
        if (!ips.includes(addr.address)) ips.push(addr.address);
      }
    }
  }
  res.set('Cache-Control', 'no-store');
  res.json({
    port: PORT,
    ...(canViewInfraDetails(req) ? { hostname: os.hostname() } : {}),
    clean_mode: process.env.EKOFLOW_CLEAN_START === '1',
    lan_urls: ips.map((ip) => `http://${ip}:${PORT}`),
  });
});

app.use('/api', apiRateLimit());
app.use('/api/auth', createAuthRouter({ db, broadcast }));
app.use('/scim/v2', createScimRouter({ db, broadcast, disconnectUserSockets }));
app.use('/api/orgs', createOrgRouter({ db, broadcast }));
app.use('/api/mesh', createMeshRouter({ db, broadcast }));
// Enterprise upgrade routers (mounted before legacy handlers so their guards run first)
app.use('/api', createAttendanceGroupsRouter({ db, broadcast }));
const workflowsRouter = createWorkflowsRouter({ db, broadcast });
app.use('/api', workflowsRouter);
app.use('/api', createBaseProRouter({ db, broadcast, createNotification }));
app.use('/api', createTaskListsRouter({ db, broadcast }));
app.use('/api', createAdminExportRouter({ db }));
app.use('/api', createTaskTemplatesRouter({ db, broadcast }));
app.use('/api', createTaskStatusesRouter({ db, broadcast }));
app.use('/api', createContactsRouter({ db, broadcast, createNotification }));
app.use('/api', createWorkProRouter({ db, broadcast }));
app.use('/api', createCommsProRouter({ db, broadcast }));
app.use('/api', createKnowledgeProRouter({ db, broadcast }));
app.use('/api', createWikiSpacesRouter({ db, broadcast }));
app.use('/api', createPlatformEnterpriseRouter({ db, broadcast }));
app.use('/api', createEnterpriseRouter({ db, broadcast }));
app.use('/api', createVaultRouter({ db }));
app.use('/api', createMailGatewayRouter({ db, broadcast, createNotification }));
app.use('/api', createNotificationsRouter({ db, broadcast, createNotification }));
app.use('/api', createSystemDiagnosticsRouter({ db, dataDir: DATA_DIR }));
app.use('/api', createOrgConfigRouter({ db }));
app.use('/api', createOrgSsoRouter({ db }));
app.use('/api/billing', createBillingRouter({ db, broadcast }));
app.use('/api/ads', createAdsRouter({ db }));
if (!DISABLE_PUBLIC_OPS) {
  app.use('/api/platform', createPlatformOpsRouter({ db, broadcast, createNotification }));
} else {
  app.use('/api/platform', (_req, res) => {
    res.status(404).json({ error: 'EkoTech Platform Ops không mở trên cổng người dùng' });
  });
}
app.use('/api/support', createSupportRouter({ db, broadcast, createNotification }));
app.use('/api/lark', createLarkDesktopRouter({ db, broadcast }));
app.use('/api/lark-power', createLarkPowerRouter({ db, broadcast, createNotification }));
app.use('/api/pulse', createPulseRouter({ db, broadcast, createNotification }));
app.use(createMeetingsRouter({ db, requireAuth, broadcast, closeRtcRoom, serializeHuddle, serializeDoc, enrichMessageForUser, serializeMessageForBroadcast, getUserOrgId, createNotification, getRoomPeers }));

app.get('/api/bootstrap', requireAuth, (req, res) => {
  const twoFactorRequired = twoFactorRequiredFor(db, req.user);
  if (twoFactorRequired && !req.user.totp_enabled) {
    return res.json({ auth: { user: req.user }, security: { two_factor_required: true, two_factor_pending: true } });
  }
  res.json({ ...getBootstrapData(req.user, req.userPermissions), security: { two_factor_required: twoFactorRequired, two_factor_pending: false } });
});

// ================= ADMIN & RBAC =================
app.get('/api/admin/overview', requireAuth, (req, res) => {
  if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'audit:read')) {
    return res.status(403).json({ error: 'Cần quyền Manager hoặc Admin để xem trung tâm quản trị' });
  }
  const orgId = getUserOrgId(req);
  const users = db
    .prepare(
      `SELECT * FROM users
       WHERE id IN (SELECT user_id FROM organization_members WHERE org_id = ?)
          OR COALESCE(active_org_id, 'org-ekotech') = ?
       ORDER BY role_key ASC, name ASC`,
    )
    .all(orgId, orgId)
    .map(sanitizeUser);
  const orgOverrides = new Map(
    db
      .prepare('SELECT role_key, label, permissions_json FROM org_role_permissions WHERE org_id = ?')
      .all(orgId)
      .map((r) => [r.role_key, r]),
  );
  const roles = db.prepare('SELECT * FROM role_permissions').all().map((r) => {
    const ov = orgOverrides.get(r.role_key);
    return {
      ...r,
      label: ov?.label || r.label,
      permissions: parseJson(ov ? ov.permissions_json : r.permissions_json, []),
    };
  });
  const auditPage = pageAuditLogs(db, orgId, { limit: 100, maxLimit: 100 });
  const cloudStats = getCloudStats(db, orgId);
  res.json({ users, roles, auditLogs: auditPage.items, auditLogsNextCursor: auditPage.next_cursor, cloudStats });
});

function isValidRoleKey(roleKey, orgId) {
  const rk = String(roleKey || '').trim();
  if (!rk) return false;
  if (DEFAULT_ROLES[rk]) return true;
  if (db.prepare('SELECT 1 FROM role_permissions WHERE role_key = ?').get(rk)) return true;
  if (orgId && db.prepare('SELECT 1 FROM org_role_permissions WHERE org_id = ? AND role_key = ?').get(orgId, rk)) {
    return true;
  }
  return false;
}

app.post('/api/admin/users', requirePermission(db, '*'), (req, res) => {
  const { email, password, name, role = 'Chuyên viên', department = 'Vận hành', role_key = 'member' } = req.body || {};
  if (!email?.trim() || !name?.trim()) return res.status(400).json({ error: 'Thiếu email hoặc họ tên' });
  const orgId = getUserOrgId(req);
  if (!isValidRoleKey(role_key, orgId)) {
    return res.status(400).json({ error: 'Vai trò không tồn tại' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email.trim());
  if (existing) return res.status(409).json({ error: 'Email đã tồn tại' });

  const orgRow = db.prepare('SELECT max_users FROM organizations WHERE id = ?').get(orgId);
  const maxUsers = Number(orgRow?.max_users || FREE_SEAT_LIMIT);
  const currentUsersCount = countOrgActiveUsers(db, orgId);
  if (currentUsersCount >= maxUsers) {
    return res.status(402).json({
      error: `Tổ chức đã đạt giới hạn tối đa ${maxUsers} thành viên theo gói hiện tại. Vui lòng nâng cấp gói Pro ($2.50/user/tháng hoặc $1.99/user/tháng khi mua năm) để thêm nhân sự.`,
      code: 'SEAT_LIMIT_EXCEEDED',
      current_users: currentUsersCount,
      max_users: maxUsers,
      pricing: { monthly_usd: PRICE_MONTHLY_USD, annual_usd: PRICE_ANNUAL_USD },
    });
  }

  const explicitPw = typeof password === 'string' && password.trim().length > 0 ? password : '';
  const tempPassword = explicitPw ? null : crypto.randomBytes(9).toString('base64url');
  const rawPassword = explicitPw || tempPassword;
  const mustChangePw = tempPassword ? 1 : (req.body?.must_change_password ? 1 : 0);

  const id = `u-${uuid().slice(0, 6)}`;
  const now = new Date().toISOString();
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(-2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('')
    .slice(0, 2) || 'EK';
  const colors = ['#0052FF', '#0B1F5C', '#0E9F6E', '#D97706', '#7C3AED'];
  const color = colors[Math.floor(Math.random() * colors.length)];

  db.prepare(
    `INSERT INTO users (id,email,password_hash,role_key,name,role,department,avatar_initials,avatar_color,vibe_emoji,vibe_text,status,xp,active,active_org_id,must_change_password)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, email.trim().toLowerCase(), hashPassword(rawPassword), role_key, name.trim(), role, department, initials, color, '⚡', 'Thành viên mới', 'online', 100, 1, orgId, mustChangePw);

  db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
    orgId,
    id,
    role_key,
    now,
  );

  const created = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.user_create', target_type: 'user', target_id: id, detail: { email: created.email, role_key, must_change_password: Boolean(mustChangePw) } });
  broadcast('user:updated', created, null, { orgId });
  res.status(201).json(tempPassword ? { ...created, temp_password: tempPassword } : created);
});

app.patch('/api/admin/users/:id/role', requirePermission(db, '*'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = isCompanyMember(db, req.params.id, orgId)
    ? db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id)
    : null;
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhân sự trong tổ chức' });
  const membership = db
    .prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?')
    .get(orgId, req.params.id);
  const currentOrgRole = membership?.role_key || existing.role_key;
  const { role_key, active } = req.body || {};
  const nextRole = role_key ?? currentOrgRole;
  if (!isValidRoleKey(nextRole, orgId)) {
    return res.status(400).json({ error: 'Vai trò không tồn tại' });
  }
  const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;
  if (req.params.id === req.user.id && (nextRole !== 'admin' || nextActive === 0)) {
    return res.status(400).json({ error: 'Không thể tự hạ quyền hoặc tự khóa tài khoản của chính mình' });
  }
  // `users.active` locks the account everywhere. A company admin may not lock someone out of
  // their other companies: they remove the person from this company instead.
  if (nextActive !== Number(existing.active) && isMultiCompanyUser(db, req.params.id, orgId)) {
    return res.status(409).json({ error: MULTI_ORG_MESSAGE, code: 'MULTI_ORG_USER' });
  }
  if (currentOrgRole === 'admin' && (nextRole !== 'admin' || nextActive === 0)) {
    const adminCountRow = db
      .prepare(
        `SELECT COUNT(*) as c
         FROM users u
         LEFT JOIN organization_members om ON om.user_id = u.id AND om.org_id = ?
         WHERE u.active = 1
           AND (om.user_id IS NOT NULL OR COALESCE(u.active_org_id, 'org-ekotech') = ?)
           AND COALESCE(om.role_key, u.role_key) = 'admin'`,
      )
      .get(orgId, orgId);
    if ((adminCountRow?.c || 0) <= 1) {
      return res.status(400).json({ error: 'Không thể hạ quyền hoặc khóa quản trị viên cuối cùng của tổ chức' });
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO organization_members (org_id, user_id, role_key, joined_at)
     VALUES (?,?,?,?)
     ON CONFLICT(org_id, user_id) DO UPDATE SET role_key = excluded.role_key`,
  ).run(orgId, req.params.id, nextRole, now);

  if ((existing.active_org_id || 'org-ekotech') === orgId) {
    db.prepare('UPDATE users SET role_key = ?, active = ? WHERE id = ?').run(nextRole, nextActive, req.params.id);
  } else {
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(nextActive, req.params.id);
  }
  if (nextActive === 0) {
    db.prepare('DELETE FROM calendar_subscriptions WHERE user_id = ? AND org_id = ?').run(req.params.id, orgId);
  }

  const updated = sanitizeUser({
    ...db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id),
    role_key: (existing.active_org_id || 'org-ekotech') === orgId ? nextRole : existing.role_key,
  });
  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: 'admin.role_change',
    target_type: 'user',
    target_id: req.params.id,
    detail: { from: currentOrgRole, to: nextRole, active: Boolean(nextActive) },
  });
  if (nextActive === 0 && Number(existing.active) !== 0) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
    disconnectUserSockets(req.params.id, 'account_locked');
  }
  broadcast('user:updated', updated, null, { orgId });
  res.json(updated);
});

app.get('/api/admin/users/:id/handover', requirePermission(db, '*'), (req, res) => {
  const orgId = getUserOrgId(req);
  if (!isCompanyMember(db, req.params.id, orgId)) return res.status(404).json({ error: 'Không tìm thấy nhân sự trong tổ chức' });
  res.json({ user_id: req.params.id, counts: summarizeHandover(db, req.params.id, orgId) });
});

app.post('/api/admin/users/:id/handover', requirePermission(db, '*'), (req, res) => {
  const orgId = getUserOrgId(req);
  const userId = req.params.id;
  if (!isCompanyMember(db, userId, orgId)) return res.status(404).json({ error: 'Không tìm thấy nhân sự trong tổ chức' });
  const successorId = String(req.body?.successor_id || '').trim();
  const check = validateSuccessor(db, { userId, successorId, orgId });
  if (!check.ok) return res.status(check.status).json({ error: check.error, code: check.code });

  const { counts, taskIds, approvalIds, channelIds } = performHandover(db, { userId, successorId, orgId });

  for (const taskId of taskIds) {
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (row) broadcast('task:updated', serializeTask(row), null, { orgId });
  }
  const departing = db.prepare('SELECT name FROM users WHERE id = ?').get(userId);
  for (const channelId of channelIds) {
    insertSystemMessage(channelId, `${departing?.name || 'Thành viên'} đã bàn giao quyền chủ nhóm cho ${check.successor.name}`);
    const updatedChannel = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId), successorId);
    broadcast('channel:updated', updatedChannel, null, { orgId });
  }
  if (counts.total > 0) {
    createNotification(db, broadcast, {
      user_id: successorId,
      org_id: orgId,
      type: 'system',
      title: `Bạn nhận bàn giao công việc từ ${departing?.name || 'một đồng nghiệp'}`,
      body: [
        counts.tasks ? `${counts.tasks} công việc` : '',
        counts.approval_steps ? `${counts.approval_steps} bước phê duyệt` : '',
        counts.docs + counts.sheets + counts.bases ? `${counts.docs + counts.sheets + counts.bases} tài liệu` : '',
        counts.files + counts.folders ? `${counts.files + counts.folders} tệp và thư mục` : '',
        counts.channels ? `${counts.channels} nhóm chat` : '',
      ]
        .filter(Boolean)
        .join(', '),
      target_tab: approvalIds.length ? 'approvals' : 'tasks',
    });
  }
  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: 'admin.member_handover',
    target_type: 'user',
    target_id: userId,
    detail: { successor_id: successorId, ...counts },
  });
  res.json({ ok: true, successor_id: successorId, counts });
});

// Remove a person from the current company only. Their account, password and other
// companies stay as they are. Someone whose only company is this one is locked instead.
app.delete('/api/admin/users/:id/membership', requirePermission(db, '*'), (req, res) => {
  const orgId = getUserOrgId(req);
  const userId = req.params.id;
  if (userId === req.user.id) return res.status(400).json({ error: 'Không thể tự gỡ chính mình khỏi công ty', code: 'SELF' });
  const membership = db.prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, userId);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!membership || !target) return res.status(404).json({ error: 'Không tìm thấy nhân sự trong tổ chức' });
  const others = otherCompanyIds(db, userId, orgId);
  if (others.length === 0) {
    return res.status(409).json({ error: 'Đây là công ty duy nhất của nhân sự này. Hãy khóa tài khoản thay vì gỡ.', code: 'SINGLE_ORG_USER' });
  }
  if (membership.role_key === 'admin') {
    const admins = db
      .prepare(
        `SELECT COUNT(*) AS c FROM organization_members om JOIN users u ON u.id = om.user_id
         WHERE om.org_id = ? AND om.role_key = 'admin' AND u.active = 1`,
      )
      .get(orgId)?.c || 0;
    if (admins <= 1) return res.status(400).json({ error: 'Không thể gỡ quản trị viên cuối cùng của công ty', code: 'LAST_ADMIN' });
  }
  const removedChannels = removeFromCompany(db, { userId, orgId });
  // Live sockets cache the user's active company; drop them so they reconnect with fresh state.
  disconnectUserSockets(userId, 'removed_from_org');
  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: 'admin.member_remove',
    target_type: 'user',
    target_id: userId,
    detail: { role: membership.role_key, channels_left: removedChannels },
  });
  broadcast('user:removed', { id: userId, org_id: orgId }, null, { orgId });
  res.json({ ok: true, channels_left: removedChannels });
});

app.patch('/api/admin/roles/:roleKey', requirePermission(db, '*'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM role_permissions WHERE role_key = ?').get(req.params.roleKey);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy vai trò' });
  if (req.params.roleKey === 'admin') return res.status(400).json({ error: 'Không thể thu hồi quyền mặc định của Admin' });
  const perms = Array.isArray(req.body?.permissions) ? req.body.permissions : [];
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO org_role_permissions (org_id, role_key, label, permissions_json, updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(org_id, role_key) DO UPDATE SET permissions_json = excluded.permissions_json, updated_at = excluded.updated_at`,
  ).run(orgId, req.params.roleKey, existing.label, JSON.stringify(perms), now);
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'admin.permission_update', target_type: 'role', target_id: req.params.roleKey, detail: { permissions: perms } });
  res.json({ role_key: req.params.roleKey, label: existing.label, permissions: perms });
});

app.post('/api/admin/cloud/gc', requirePlatformOperator, (req, res) => {
  const result = runGarbageCollect(db);
  writeAudit(db, { actor_id: req.user.id, action: 'cloud.gc', target_type: 'cloud', detail: result });
  res.json({ ...result, stats: getCloudStats(db) });
});

// ================= LOCAL CHUNKED CLOUD (CAS) =================
function getOrgCloudFile(id, orgId) {
  const file = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id);
  if (!file || (file.org_id || 'org-ekotech') !== orgId) return null;
  return file;
}

function canMutateCloudFile(file, user) {
  return cloudFileAccessLevel(db, file, user, file?.org_id || 'org-ekotech') === 'edit';
}

function canDeleteCloudFile(file, user) {
  return Boolean(file && user && (file.owner_id === user.id || hasPermission(db, user, '*')));
}

const SHARE_PW_WINDOW_MS = 15 * 60 * 1000;
const SHARE_PW_MAX_FAILS = 5;
const sharePasswordFailures = new Map();

  function enrichCloudFileForUser(f, user, orgId, allPermsByFile) {
    const level = cloudFileAccessLevel(db, f, user, orgId);
    const trashedAtMs = f.trashed_at ? Date.parse(f.trashed_at) : NaN;
    const trashDaysLeft =
      Number(f.trashed) === 1 && Number.isFinite(trashedAtMs)
        ? Math.max(0, Math.ceil((trashedAtMs + CLOUD_TRASH_RETENTION_DAYS * 86_400_000 - Date.now()) / 86_400_000))
        : null;
    const canManagePerms = f.owner_id === user.id || hasPermission(db, user, '*');
    return {
      ...f,
      starred: Boolean(f.starred),
      trashed: Boolean(f.trashed),
      access_level: level || 'view',
      trash_days_left: trashDaysLeft,
      permissions: canManagePerms ? allPermsByFile.get(f.id) || [] : undefined,
    };
  }

  app.get('/api/cloud/overview', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    purgeExpiredCloudTrash(db, { orgId });
    const permsRows = db
      .prepare("SELECT * FROM cloud_permissions WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
      .all(orgId);
    const permsByFile = new Map();
    const permsByFolder = new Map();
    for (const p of permsRows) {
      const targetMap = p.resource_type === 'folder' ? permsByFolder : permsByFile;
      if (!targetMap.has(p.resource_id)) targetMap.set(p.resource_id, []);
      targetMap.get(p.resource_id).push(p);
    }

    const folders = db
      .prepare("SELECT * FROM cloud_folders WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY name ASC")
      .all(orgId)
      .filter((fld) => cloudFolderAccessLevel(db, fld, req.user, orgId) !== null)
      .map((fld) => ({
        ...fld,
        access_level: cloudFolderAccessLevel(db, fld, req.user, orgId) || 'view',
        permissions:
          fld.owner_id === req.user.id || hasPermission(db, req.user, '*') ? permsByFolder.get(fld.id) || [] : undefined,
      }));

    let files;
    let filesNextCursor = null;
    if (req.query.files_limit !== undefined) {
      const page = pageCloudFiles(req.user, orgId, permsByFile, { limit: req.query.files_limit });
      files = page.items;
      filesNextCursor = page.next_cursor;
    } else {
      files = db
        .prepare("SELECT * FROM cloud_files WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
        .all(orgId)
        .filter((f) => cloudFileAccessLevel(db, f, req.user, orgId) !== null)
        .filter((f) => req.user.role_key !== 'guest' || !f.trashed)
        .map((f) => enrichCloudFileForUser(f, req.user, orgId, permsByFile));
    }

    const shares = db
      .prepare(
        `SELECT cs.*
         FROM cloud_shares cs
         JOIN cloud_files cf ON cf.id = cs.file_id
         WHERE COALESCE(cf.org_id, 'org-ekotech') = ? AND cf.owner_id = ?
         ORDER BY cs.created_at DESC`,
      )
      .all(orgId, req.user.id)
      .map((s) => ({
        token: s.token,
        file_id: s.file_id,
        has_password: Boolean(s.password_hash),
        expires_at: s.expires_at,
        download_count: s.download_count,
        created_at: s.created_at,
      }));
    res.json({ folders, files, files_next_cursor: filesNextCursor, shares, stats: getCloudStats(db, orgId) });
  });

  function cloudPermsByFile(orgId) {
    const map = new Map();
    const rows = db
      .prepare(
        "SELECT * FROM cloud_permissions WHERE COALESCE(org_id, 'org-ekotech') = ? AND resource_type = 'file' ORDER BY created_at ASC",
      )
      .all(orgId);
    for (const p of rows) {
      if (!map.has(p.resource_id)) map.set(p.resource_id, []);
      map.get(p.resource_id).push(p);
    }
    return map;
  }

  function encodeCloudCursor(row) {
    return Buffer.from(`${row.updated_at}|${row.id}`).toString('base64url');
  }

  function decodeCloudCursor(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    const text = Buffer.from(raw, 'base64url').toString('utf8');
    const cut = text.lastIndexOf('|');
    if (cut <= 0) return null;
    return { updated_at: text.slice(0, cut), id: text.slice(cut + 1) };
  }

  function pageCloudFiles(user, orgId, permsByFile, opts = {}) {
    const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 500, 1), 2000);
    const where = ["COALESCE(org_id, 'org-ekotech') = ?"];
    const params = [orgId];
    if (typeof opts.folderId === 'string' && opts.folderId) {
      where.push('folder_id = ?');
      params.push(opts.folderId);
    }
    if (opts.trashed === '1') where.push('trashed = 1');
    else if (opts.trashed === '0') where.push('trashed = 0');
    if (opts.starred === '1') where.push('starred = 1');
    if (typeof opts.q === 'string' && opts.q.trim()) {
      const term = `%${opts.q.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(LOWER(name) LIKE ? ESCAPE '\\' OR full_hash LIKE ? ESCAPE '\\')");
      params.push(term, term);
    }
    let cursor = decodeCloudCursor(opts.before);
    const stmtFor = (withCursor) =>
      db.prepare(
        `SELECT * FROM cloud_files WHERE ${where.join(' AND ')}${
          withCursor ? ' AND (updated_at < ? OR (updated_at = ? AND id < ?))' : ''
        } ORDER BY updated_at DESC, id DESC LIMIT ?`,
      );
    const batchSize = Math.max(limit * 2, 200);
    const items = [];
    let lastScanned = null;
    let exhausted = false;
    while (items.length < limit) {
      const batch = cursor
        ? stmtFor(true).all(...params, cursor.updated_at, cursor.updated_at, cursor.id, batchSize)
        : stmtFor(false).all(...params, batchSize);
      if (!batch.length) {
        exhausted = true;
        break;
      }
      for (const row of batch) {
        lastScanned = row;
        if (cloudFileAccessLevel(db, row, user, orgId) === null) continue;
        if (user.role_key === 'guest' && Number(row.trashed)) continue;
        items.push(enrichCloudFileForUser(row, user, orgId, permsByFile));
        if (items.length >= limit) break;
      }
      if (batch.length < batchSize && lastScanned === batch[batch.length - 1]) {
        exhausted = true;
        break;
      }
      cursor = { updated_at: lastScanned.updated_at, id: lastScanned.id };
    }
    return { items, next_cursor: exhausted || !lastScanned ? null : encodeCloudCursor(lastScanned) };
  }

  app.get('/api/cloud/files', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const q = req.query || {};
    const page = pageCloudFiles(req.user, orgId, cloudPermsByFile(orgId), {
      limit: q.limit,
      before: q.before,
      folderId: q.folder_id,
      trashed: q.trashed,
      starred: q.starred,
      q: q.q,
    });
    res.json(page);
  });

  app.post('/api/cloud/folders', requirePermission(db, 'cloud:upload'), (req, res) => {
    const orgId = getUserOrgId(req);
    const { name, parent_id = 'fld-root', visibility = 'team' } = req.body || {};
    if (!name?.trim()) return res.status(400).json({ error: 'Tên thư mục không được trống' });
    const cleanParent = String(parent_id || 'fld-root').trim() || 'fld-root';
    if (cleanParent !== 'fld-root') {
      const parentRow = db
        .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(cleanParent, orgId);
      if (!parentRow) return res.status(404).json({ error: 'Thư mục cha không tồn tại trong tổ chức' });
      if (cloudFolderAccessLevel(db, parentRow, req.user, orgId) !== 'edit') {
        return res.status(403).json({ error: 'Bạn không có quyền tạo thư mục con trong thư mục này' });
      }
    } else if (req.user.role_key === 'guest') {
      return res.status(403).json({ error: 'Tài khoản khách không thể tạo thư mục gốc' });
    }
    const vis = ['team', 'private', 'guest'].includes(visibility) ? visibility : 'team';
    const id = `fld-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO cloud_folders (id,org_id,parent_id,name,visibility,owner_id,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, orgId, cleanParent, name.trim(), vis, req.user.id, now);
    const folder = db.prepare('SELECT * FROM cloud_folders WHERE id = ?').get(id);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.folder_create', target_type: 'folder', target_id: id, detail: { name: folder.name, parent_id: cleanParent } });
    broadcast('cloud:updated', { type: 'folder' }, null, { orgId });
    res.status(201).json({ ...folder, access_level: 'edit' });
  });

  app.patch('/api/cloud/folders/:id', requirePermission(db, 'cloud:edit'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thư mục' });
    if (existing.id === 'fld-root') return res.status(400).json({ error: 'Không thể sửa thư mục gốc' });
    if (cloudFolderAccessLevel(db, existing, req.user, orgId) !== 'edit') {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa thư mục này' });
    }
    const b = req.body || {};
    const nextName = b.name !== undefined ? String(b.name || '').trim() : existing.name;
    if (!nextName) return res.status(400).json({ error: 'Tên thư mục không được trống' });
    let nextParent = b.parent_id !== undefined ? String(b.parent_id || 'fld-root').trim() || 'fld-root' : existing.parent_id;
    if (nextParent !== 'fld-root') {
      const parentRow = db
        .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(nextParent, orgId);
      if (!parentRow) return res.status(404).json({ error: 'Thư mục đích không tồn tại' });
      if (cloudFolderAccessLevel(db, parentRow, req.user, orgId) !== 'edit') {
        return res.status(403).json({ error: 'Bạn không có quyền di chuyển vào thư mục này' });
      }
      if (isFolderDescendant(db, nextParent, existing.id, orgId)) {
        return res.status(400).json({ error: 'Không thể di chuyển thư mục vào chính nó hoặc thư mục con của nó' });
      }
    } else if (req.user.role_key === 'guest') {
      return res.status(403).json({ error: 'Tài khoản khách không thể chuyển thư mục ra thư mục gốc' });
    }
    const nextVis = b.visibility && ['team', 'workspace', 'restricted', 'private', 'guest'].includes(b.visibility) ? b.visibility : existing.visibility;
    db.prepare('UPDATE cloud_folders SET name = ?, parent_id = ?, visibility = ? WHERE id = ?').run(
      nextName,
      nextParent,
      nextVis,
      existing.id,
    );
    const updated = db.prepare('SELECT * FROM cloud_folders WHERE id = ?').get(existing.id);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.folder_update', target_type: 'folder', target_id: existing.id, detail: { name: nextName, parent_id: nextParent } });
    broadcast('cloud:updated', { type: 'folder', folderId: existing.id }, null, { orgId });
    res.json({ ...updated, access_level: 'edit' });
  });

  app.delete('/api/cloud/folders/:id', requirePermission(db, 'cloud:delete'), (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db
      .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thư mục' });
    if (existing.id === 'fld-root') return res.status(400).json({ error: 'Không thể xoá thư mục gốc' });
    if (existing.owner_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Chỉ chủ thư mục hoặc Quản trị viên mới được xoá thư mục này' });
    }
    const treeIds = collectSubfolderTreeIds(db, existing.id, orgId);
    const now = new Date().toISOString();
    let trashedFilesCount = 0;
    if (treeIds.length > 0) {
      const ph = treeIds.map(() => '?').join(',');
      const upd = db
        .prepare(`UPDATE cloud_files SET trashed = 1, trashed_at = COALESCE(trashed_at, ?), folder_id = 'fld-root', updated_at = ? WHERE COALESCE(org_id, 'org-ekotech') = ? AND folder_id IN (${ph})`)
        .run(now, now, orgId, ...treeIds);
      trashedFilesCount = upd.changes || 0;
      db.prepare(`DELETE FROM cloud_permissions WHERE resource_type = 'folder' AND resource_id IN (${ph})`).run(...treeIds);
      db.prepare(`DELETE FROM cloud_folders WHERE id IN (${ph})`).run(...treeIds);
    }
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.folder_delete', target_type: 'folder', target_id: existing.id, detail: { name: existing.name, removed_folders: treeIds.length, trashed_files: trashedFilesCount } });
    broadcast('cloud:updated', { type: 'folder', deletedFolderId: existing.id }, null, { orgId });
    res.json({ ok: true, deleted_folders: treeIds.length, trashed_files: trashedFilesCount });
  });

app.post('/api/cloud/uploads/init', requirePermission(db, 'cloud:upload'), (req, res) => {
  const orgId = getUserOrgId(req);
  const {
    file_id = null,
    folder_id = 'fld-root',
    name,
    mime_type = 'application/octet-stream',
    size_bytes = 0,
    chunk_size = DEFAULT_CHUNK_SIZE,
    chunk_hashes = [],
    change_note = 'Tải lên qua CAS',
  } = req.body || {};

  if (!name?.trim() || !Array.isArray(chunk_hashes)) {
    return res.status(400).json({ error: 'Thiếu thông tin tệp cần tải lên' });
  }
  const initBlockedExt = blockedUploadExtension(name, getOrgUploadPolicy(orgId));
  if (initBlockedExt) return res.status(400).json(uploadBlockedResponse(initBlockedExt));
  const cleanFolderId = String(folder_id || 'fld-root').trim() || 'fld-root';
  if (cleanFolderId !== 'fld-root') {
    const targetFld = db
      .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(cleanFolderId, orgId);
    if (!targetFld) return res.status(404).json({ error: 'Thư mục đích không tồn tại' });
    if (cloudFolderAccessLevel(db, targetFld, req.user, orgId) !== 'edit') {
      return res.status(403).json({ error: 'Bạn không có quyền tải tệp lên thư mục này' });
    }
  } else if (req.user.role_key === 'guest') {
    return res.status(403).json({ error: 'Tài khoản khách không thể tải tệp lên thư mục gốc' });
  }
  if (file_id) {
    const existingTarget = getOrgCloudFile(file_id, orgId);
    if (!existingTarget) return res.status(404).json({ error: 'Không tìm thấy tệp để cập nhật phiên bản' });
    if (!canMutateCloudFile(existingTarget, req.user)) return res.status(403).json({ error: 'Không có quyền cập nhật tệp này' });
  }
  try {
    assertOrgStorageQuota(db, orgId, Number(size_bytes) || 0);
  } catch (err) {
    if (err?.status === 413 || err?.status === 403) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        quota_bytes: err.quota_bytes,
        used_bytes: err.used_bytes,
      });
    }
    throw err;
  }

  // Only mark chunks as deduplicated if they belong to a non-trashed file in the same org
  // that this user is allowed to read (prevents cross-org chunk existence oracle).
  const accessibleOrgChunkHashes = new Set();
  const orgVersions = db
    .prepare(
      `SELECT cf.*, cfv.chunk_hashes_json
       FROM cloud_file_versions cfv
       JOIN cloud_files cf ON cf.id = cfv.file_id
       WHERE COALESCE(cf.org_id, 'org-ekotech') = ? AND cf.trashed = 0`,
    )
    .all(orgId);
  for (const row of orgVersions) {
    if (cloudFileAccessLevel(db, row, req.user, orgId) === null) continue;
    for (const h of parseJson(row.chunk_hashes_json, [])) {
      accessibleOrgChunkHashes.add(h);
    }
  }

  const existingChunkHashes = [];
  const receivedIndices = [];
  chunk_hashes.forEach((h, idx) => {
    if (accessibleOrgChunkHashes.has(h) && chunkExists(h)) {
      existingChunkHashes.push(h);
      receivedIndices.push(idx);
    }
  });

  const sessionId = `up-${uuid().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO cloud_upload_sessions (id,org_id,file_id,folder_id,name,mime_type,size_bytes,chunk_size,chunk_hashes_json,received_indices_json,owner_id,change_note,completed,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    sessionId,
    orgId,
    file_id,
    cleanFolderId,
    name.trim(),
    mime_type,
    Number(size_bytes) || 0,
    Number(chunk_size) || DEFAULT_CHUNK_SIZE,
    JSON.stringify(chunk_hashes),
    JSON.stringify(receivedIndices),
    req.user.id,
    change_note,
    0,
    new Date().toISOString(),
  );

  res.status(201).json({
    sessionId,
    existingChunkHashes,
    receivedIndices,
    totalChunks: chunk_hashes.length,
    deduplicatedCount: existingChunkHashes.length,
  });
});

app.get('/api/cloud/uploads/:sessionId', requireAuth, (req, res) => {
  const s = db.prepare('SELECT * FROM cloud_upload_sessions WHERE id = ?').get(req.params.sessionId);
  if (!s || (s.org_id || 'org-ekotech') !== getUserOrgId(req)) return res.status(404).json({ error: 'Không tìm thấy phiên upload' });
  if (s.owner_id !== req.user.id) return res.status(403).json({ error: 'Bạn không có quyền truy cập phiên upload này' });
  res.json({
    sessionId: s.id,
    receivedIndices: parseJson(s.received_indices_json, []),
    completed: Boolean(s.completed),
  });
});

app.put(
  '/api/cloud/uploads/:sessionId/chunk/:index',
  requirePermission(db, 'cloud:upload'),
  express.raw({ type: 'application/octet-stream', limit: '8mb' }),
  (req, res) => {
    const sess = db.prepare('SELECT * FROM cloud_upload_sessions WHERE id = ?').get(req.params.sessionId);
    if (!sess || (sess.org_id || 'org-ekotech') !== getUserOrgId(req)) return res.status(404).json({ error: 'Không tìm thấy phiên upload' });
    if (sess.owner_id !== req.user.id) return res.status(403).json({ error: 'Bạn không có quyền tải lên phiên này' });

    const idx = Number(req.params.index);
    const expectedHashes = parseJson(sess.chunk_hashes_json, []);
    const expectedHash = expectedHashes[idx];
    if (!expectedHash) return res.status(400).json({ error: 'Phần tải lên không hợp lệ' });

    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const actualHash = sha256(buf);
    const clientHeaderHash = req.headers['x-chunk-hash'];
    if (actualHash !== expectedHash || (clientHeaderHash && clientHeaderHash !== actualHash)) {
      return res.status(400).json({ error: 'Dữ liệu tải lên bị lỗi, vui lòng thử lại' });
    }

    const stored = storeChunk(db, buf);
    const received = new Set(parseJson(sess.received_indices_json, []));
    received.add(idx);
    db.prepare('UPDATE cloud_upload_sessions SET received_indices_json = ? WHERE id = ?').run(
      JSON.stringify([...received].sort((a, b) => a - b)),
      sess.id,
    );

    res.json({ ok: true, index: idx, hash: stored.hash, deduplicated: stored.deduplicated });
  },
);

app.post('/api/cloud/uploads/:sessionId/complete', requirePermission(db, 'cloud:upload'), (req, res) => {
  const orgId = getUserOrgId(req);
  const sess = db.prepare('SELECT * FROM cloud_upload_sessions WHERE id = ?').get(req.params.sessionId);
  if (!sess || (sess.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy phiên upload' });
  if (sess.owner_id !== req.user.id) return res.status(403).json({ error: 'Bạn không có quyền hoàn tất phiên upload này' });

  const chunkHashes = parseJson(sess.chunk_hashes_json, []);
  let actualSizeBytes = 0;
  for (const h of chunkHashes) {
    if (!chunkExists(h)) {
      return res.status(400).json({ error: `Tệp tải lên chưa đầy đủ, vui lòng thử lại` });
    }
    const chRow = db.prepare('SELECT size_bytes FROM cloud_chunks WHERE hash = ?').get(h);
    actualSizeBytes += Number(chRow?.size_bytes || 0);
  }
  const effectiveSizeBytes = Math.max(Number(sess.size_bytes || 0), actualSizeBytes);
  try {
    assertOrgStorageQuota(db, orgId, effectiveSizeBytes);
  } catch (err) {
    if (err?.status === 413 || err?.status === 403) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        quota_bytes: err.quota_bytes,
        used_bytes: err.used_bytes,
      });
    }
    throw err;
  }

  // Compute full hash across all chunks
  const fullHash =
    chunkHashes.length === 1
      ? chunkHashes[0]
      : sha256(Buffer.concat(chunkHashes.map((h) => readVersionRangeBuffer({ chunk_hashes_json: JSON.stringify([h]), chunk_size: sess.chunk_size, size_bytes: sess.chunk_size }, 0, sess.chunk_size - 1))));

  const now = new Date().toISOString();
  let fileId = sess.file_id;
  let versionNum = 1;

  if (fileId) {
    const existingFile = getOrgCloudFile(fileId, orgId);
    if (existingFile) {
      if (!canMutateCloudFile(existingFile, req.user)) return res.status(403).json({ error: 'Không có quyền cập nhật tệp này' });
      const mv = db.prepare('SELECT MAX(version_num) as mv FROM cloud_file_versions WHERE file_id = ?').get(fileId);
      versionNum = (mv?.mv || 0) + 1;
    } else {
      fileId = null;
    }
  }

  if (!fileId) {
    fileId = `cf-${uuid().slice(0, 8)}`;
    const reqVis = req.body?.visibility;
    const vis = req.user.role_key === 'guest' ? 'guest' : ['team', 'private', 'guest'].includes(reqVis) ? reqVis : 'team';
    db.prepare(
      `INSERT INTO cloud_files (id,org_id,folder_id,name,mime_type,size_bytes,current_version_id,current_version_num,full_hash,owner_id,starred,trashed,visibility,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(fileId, orgId, sess.folder_id, sess.name, sess.mime_type, sess.size_bytes, '', 1, fullHash, req.user.id, 0, 0, vis, now, now);
  }

  const versionId = `cfv-${uuid().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO cloud_file_versions (id,file_id,version_num,size_bytes,chunk_size,chunk_hashes_json,full_hash,editor_id,change_note,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(versionId, fileId, versionNum, sess.size_bytes, sess.chunk_size, JSON.stringify(chunkHashes), fullHash, req.user.id, sess.change_note, now);

  adjustChunkRefs(db, chunkHashes, 1);

  db.prepare(
    `UPDATE cloud_files SET size_bytes=?, current_version_id=?, current_version_num=?, full_hash=?, mime_type=?, updated_at=? WHERE id=?`,
  ).run(sess.size_bytes, versionId, versionNum, fullHash, sess.mime_type, now, fileId);

  db.prepare('UPDATE cloud_upload_sessions SET completed = 1 WHERE id = ?').run(sess.id);

  const file = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(fileId);
  const version = db.prepare('SELECT * FROM cloud_file_versions WHERE id = ?').get(versionId);

  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: versionNum > 1 ? 'cloud.version_upload' : 'cloud.file_upload',
    target_type: 'cloud_file',
    target_id: fileId,
    detail: { name: file.name, version: versionNum, chunks: chunkHashes.length, size_bytes: file.size_bytes },
  });

  broadcast('cloud:updated', { fileId }, null, { orgId });
  res.status(201).json({
    file: { ...file, starred: Boolean(file.starred), trashed: Boolean(file.trashed) },
    version,
    stats: getCloudStats(db, orgId),
  });
});

// Admin data-loss-prevention switches (Admin > Organization > policies).
function getOrgUploadPolicy(orgId) {
  const row = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId || 'org-ekotech');
  return readUploadPolicy(parseJson(row?.policies_json, {}));
}

function getOrgDlpPolicies(orgId) {
  const row = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId || 'org-ekotech');
  const p = parseJson(row?.policies_json, {}) || {};
  return {
    blockGuestDownload: Boolean(p.dlp_block_guest_download),
    requireSharePassword: Boolean(p.dlp_require_share_password),
    externalShareDisabled: Boolean(p.dlp_external_share_disabled),
  };
}

app.get('/api/cloud/files/:id/content', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const file = getOrgCloudFile(req.params.id, orgId);
  if (!file) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  const level = cloudFileAccessLevel(db, file, req.user, orgId);
  if (level === null) {
    return res.status(403).json({ error: 'Bạn không có quyền xem tệp này' });
  }
  if (Number(file.trashed) === 1 && (req.user.role_key === 'guest' || level !== 'edit')) {
    return res.status(404).json({ error: 'Không tìm thấy tệp' });
  }
  if (req.user.role_key === 'guest' && getOrgDlpPolicies(orgId).blockGuestDownload) {
    return res.status(403).json({ error: 'Quản trị viên đã chặn tài khoản khách tải tệp' });
  }
  const versionId = req.query.versionId || file.current_version_id;
  const version = db.prepare('SELECT * FROM cloud_file_versions WHERE id = ? AND file_id = ?').get(versionId, file.id);
  if (!version) return res.status(404).json({ error: 'Không tìm thấy phiên bản tệp' });

  const downloadName = req.query.download === '1' ? file.name : null;
  return streamVersionWithRange(version, file.mime_type, req, res, { downloadName });
});

const ZIP_MAX_FILES = 1000;

// Collects the files under a folder the user may open, keeping the folder path for the archive.
function collectFolderFilesForZip(rootFolder, user, orgId) {
  const out = [];
  const queue = [{ folder: rootFolder, prefix: '' }];
  const seen = new Set();
  while (queue.length && out.length <= ZIP_MAX_FILES) {
    const { folder, prefix } = queue.shift();
    if (seen.has(folder.id)) continue;
    seen.add(folder.id);
    const files = db
      .prepare("SELECT * FROM cloud_files WHERE folder_id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND trashed = 0")
      .all(folder.id, orgId);
    for (const f of files) {
      if (cloudFileAccessLevel(db, f, user, orgId) !== null) out.push({ file: f, dir: prefix });
    }
    const children = db
      .prepare("SELECT * FROM cloud_folders WHERE parent_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .all(folder.id, orgId);
    for (const child of children) {
      if (cloudFolderAccessLevel(db, child, user, orgId) !== null) {
        queue.push({ folder: child, prefix: `${prefix}${sanitizeZipSegment(child.name)}/` });
      }
    }
  }
  return out;
}

function sanitizeZipSegment(name) {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  return clean.slice(0, 180) || 'file';
}

function uniqueZipPath(used, dir, name) {
  const base = sanitizeZipSegment(name);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  let candidate = `${dir}${base}`;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${dir}${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

app.post('/api/cloud/download-zip', requireAuth, async (req, res) => {
  const orgId = getUserOrgId(req);
  if (req.user.role_key === 'guest' && getOrgDlpPolicies(orgId).blockGuestDownload) {
    return res.status(403).json({ error: 'Quản trị viên đã chặn tài khoản khách tải tệp' });
  }
  const fileIds = Array.isArray(req.body?.file_ids) ? [...new Set(req.body.file_ids.map(String))] : [];
  const folderId = req.body?.folder_id ? String(req.body.folder_id) : '';
  if (!fileIds.length && !folderId) return res.status(400).json({ error: 'Chưa chọn tệp hoặc thư mục', code: 'ZIP_EMPTY' });
  if (fileIds.length > ZIP_MAX_FILES) return res.status(400).json({ error: `Tối đa ${ZIP_MAX_FILES} tệp mỗi lần`, code: 'ZIP_TOO_MANY' });

  const entries = [];
  let archiveName = `EkoFlow-${new Date().toISOString().slice(0, 10)}`;
  if (folderId) {
    const folder = db.prepare('SELECT * FROM cloud_folders WHERE id = ?').get(folderId);
    if (!folder || cloudFolderAccessLevel(db, folder, req.user, orgId) === null) {
      return res.status(404).json({ error: 'Không tìm thấy thư mục' });
    }
    entries.push(...collectFolderFilesForZip(folder, req.user, orgId));
    if (folder.id !== 'fld-root') archiveName = sanitizeZipSegment(folder.name);
  }
  for (const id of fileIds) {
    const file = getOrgCloudFile(id, orgId);
    if (!file || Number(file.trashed) === 1 || cloudFileAccessLevel(db, file, req.user, orgId) === null) {
      return res.status(404).json({ error: 'Không tìm thấy một số tệp đã chọn', code: 'ZIP_FILE_NOT_FOUND' });
    }
    entries.push({ file, dir: '' });
  }
  if (!entries.length) return res.status(400).json({ error: 'Thư mục không có tệp nào', code: 'ZIP_EMPTY' });
  if (entries.length > ZIP_MAX_FILES) return res.status(400).json({ error: `Tối đa ${ZIP_MAX_FILES} tệp mỗi lần`, code: 'ZIP_TOO_MANY' });
  const maxBytes = Math.max(1, Number(process.env.EKOFLOW_ZIP_MAX_BYTES || 1024 * 1024 * 1024));
  const totalBytes = entries.reduce((sum, e) => sum + Number(e.file.size_bytes || 0), 0);
  if (totalBytes > maxBytes) {
    return res.status(413).json({ error: 'Dung lượng vượt giới hạn tải một lần, hãy chọn ít tệp hơn', code: 'ZIP_TOO_LARGE' });
  }

  const { default: archiver } = await import('archiver');
  const archive = archiver('zip', { zlib: { level: 6 } });
  res.status(200);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${archiveName}.zip`)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  archive.on('error', () => res.destroy());
  res.on('close', () => archive.abort());
  archive.pipe(res);
  const used = new Set();
  for (const { file, dir } of entries) {
    const version = db.prepare('SELECT * FROM cloud_file_versions WHERE id = ? AND file_id = ?').get(file.current_version_id, file.id);
    if (!version) continue;
    archive.append(versionReadable(version), { name: uniqueZipPath(used, dir, file.name), date: new Date(file.updated_at || Date.now()) });
  }
  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: 'cloud.zip_download',
    target_type: folderId ? 'folder' : 'file',
    target_id: folderId || null,
    detail: { files: entries.length, bytes: totalBytes },
  });
  archive.finalize();
});

app.get('/api/cloud/files/:id/versions', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const file = getOrgCloudFile(req.params.id, orgId);
  if (!file) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  const level = cloudFileAccessLevel(db, file, req.user, orgId);
  if (level === null) {
    return res.status(403).json({ error: 'Bạn không có quyền xem phiên bản tệp này' });
  }
  if (Number(file.trashed) === 1 && (req.user.role_key === 'guest' || level !== 'edit')) {
    return res.status(404).json({ error: 'Không tìm thấy tệp' });
  }
  const versions = db.prepare('SELECT * FROM cloud_file_versions WHERE file_id = ? ORDER BY version_num DESC').all(file.id).map((v) => ({
    ...v,
    chunk_hashes: parseJson(v.chunk_hashes_json, []),
  }));
  res.json({ file, versions });
});

app.post('/api/cloud/files/create-text', requirePermission(db, 'cloud:upload'), (req, res) => {
  const orgId = getUserOrgId(req);
  const { name, folder_id = 'fld-root', content = '', mime_type = 'text/markdown', visibility = 'team' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Thiếu tên tệp' });
  const textBlockedExt = blockedUploadExtension(name, getOrgUploadPolicy(orgId));
  if (textBlockedExt) return res.status(400).json(uploadBlockedResponse(textBlockedExt));
  const cleanFolderId = String(folder_id || 'fld-root').trim() || 'fld-root';
  if (cleanFolderId !== 'fld-root') {
    const targetFld = db
      .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(cleanFolderId, orgId);
    if (!targetFld) return res.status(404).json({ error: 'Thư mục đích không tồn tại' });
    if (cloudFolderAccessLevel(db, targetFld, req.user, orgId) !== 'edit') {
      return res.status(403).json({ error: 'Bạn không có quyền tạo tệp trong thư mục này' });
    }
  } else if (req.user.role_key === 'guest') {
    return res.status(403).json({ error: 'Tài khoản khách không thể tạo tệp ở thư mục gốc' });
  }
  const vis = req.user.role_key === 'guest' ? 'guest' : ['team', 'private', 'guest'].includes(visibility) ? visibility : 'team';
  const buf = Buffer.from(content, 'utf8');
  try {
    assertOrgStorageQuota(db, orgId, buf.length);
  } catch (err) {
    if (err?.status === 413 || err?.status === 403) {
      return res.status(err.status).json({ error: err.message, code: err.code, quota_bytes: err.quota_bytes, used_bytes: err.used_bytes });
    }
    throw err;
  }
  const { file, version } = ingestBufferAsFile(db, {
    name: name.trim(),
    folder_id: cleanFolderId,
    mime_type,
    buffer: buf,
    owner_id: req.user.id,
    org_id: orgId,
    change_note: 'Tạo tệp mới trực tiếp trên Cloud',
    visibility: vis,
  });
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.file_create_text', target_type: 'cloud_file', target_id: file.id, detail: { name: file.name, visibility: vis } });
  broadcast('cloud:updated', { fileId: file.id }, null, { orgId });
  res.status(201).json({ file: { ...file, starred: Boolean(file.starred), trashed: Boolean(file.trashed), access_level: 'edit' }, version });
});

app.post('/api/cloud/files/:id/save-text', requirePermission(db, 'cloud:edit'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = getOrgCloudFile(req.params.id, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  if (!canMutateCloudFile(existing, req.user)) return res.status(403).json({ error: 'Chỉ chủ tệp hoặc Quản trị viên mới được chỉnh sửa tệp này' });
  const { content = '', change_note = 'Chỉnh sửa nội dung' } = req.body || {};
  const buf = Buffer.from(content, 'utf8');
  try {
    assertOrgStorageQuota(db, orgId, buf.length);
  } catch (err) {
    if (err?.status === 413 || err?.status === 403) {
      return res.status(err.status).json({ error: err.message, code: err.code, quota_bytes: err.quota_bytes, used_bytes: err.used_bytes });
    }
    throw err;
  }
  const { file, version } = ingestBufferAsFile(db, {
    file_id: existing.id,
    name: existing.name,
    folder_id: existing.folder_id,
    mime_type: existing.mime_type,
    buffer: buf,
    owner_id: req.user.id,
    org_id: orgId,
    change_note,
    visibility: existing.visibility,
  });
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.file_edit', target_type: 'cloud_file', target_id: file.id, detail: { name: file.name, version: version.version_num, change_note } });
  broadcast('cloud:updated', { fileId: file.id }, null, { orgId });
  res.json({ file: { ...file, starred: Boolean(file.starred), trashed: Boolean(file.trashed) }, version, stats: getCloudStats(db, orgId) });
});

app.post('/api/cloud/files/:id/versions/:versionId/restore', requirePermission(db, 'cloud:edit'), (req, res) => {
  const orgId = getUserOrgId(req);
  const file = getOrgCloudFile(req.params.id, orgId);
  const oldVer = file && db.prepare('SELECT * FROM cloud_file_versions WHERE id = ? AND file_id = ?').get(req.params.versionId, req.params.id);
  if (!file || !oldVer) return res.status(404).json({ error: 'Không tìm thấy phiên bản cần khôi phục' });
  if (!canMutateCloudFile(file, req.user)) return res.status(403).json({ error: 'Chỉ chủ tệp hoặc Quản trị viên mới được khôi phục phiên bản' });

  const mv = db.prepare('SELECT MAX(version_num) as mv FROM cloud_file_versions WHERE file_id = ?').get(file.id);
  const nextNum = (mv?.mv || 0) + 1;
  const newVerId = `cfv-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const chunkHashes = parseJson(oldVer.chunk_hashes_json, []);

  db.prepare(
    `INSERT INTO cloud_file_versions (id,file_id,version_num,size_bytes,chunk_size,chunk_hashes_json,full_hash,editor_id,change_note,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(newVerId, file.id, nextNum, oldVer.size_bytes, oldVer.chunk_size, oldVer.chunk_hashes_json, oldVer.full_hash, req.user.id, `Khôi phục từ v${oldVer.version_num}`, now);

  adjustChunkRefs(db, chunkHashes, 1);
  db.prepare('UPDATE cloud_files SET size_bytes=?, current_version_id=?, current_version_num=?, full_hash=?, updated_at=? WHERE id=?')
    .run(oldVer.size_bytes, newVerId, nextNum, oldVer.full_hash, now, file.id);

  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.version_restore', target_type: 'cloud_file', target_id: file.id, detail: { restoredFrom: oldVer.version_num, newVersion: nextNum } });
  broadcast('cloud:updated', { fileId: file.id }, null, { orgId });
  res.json({
    file: db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(file.id),
    version: db.prepare('SELECT * FROM cloud_file_versions WHERE id = ?').get(newVerId),
  });
});

app.patch('/api/cloud/files/:id', requirePermission(db, 'cloud:edit'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = getOrgCloudFile(req.params.id, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  if (!canMutateCloudFile(existing, req.user)) return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa tệp này' });
  const b = req.body || {};
  const name = b.name?.trim() || existing.name;
  if (name !== existing.name) {
    const renameBlockedExt = blockedUploadExtension(name, getOrgUploadPolicy(orgId));
    if (renameBlockedExt) return res.status(400).json(uploadBlockedResponse(renameBlockedExt));
  }
  let folder_id = existing.folder_id;
  if (b.folder_id !== undefined) {
    const cleanFid = String(b.folder_id || 'fld-root').trim() || 'fld-root';
    if (cleanFid !== 'fld-root') {
      const targetFld = db
        .prepare("SELECT * FROM cloud_folders WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(cleanFid, orgId);
      if (!targetFld) return res.status(404).json({ error: 'Thư mục đích không tồn tại' });
      if (cloudFolderAccessLevel(db, targetFld, req.user, orgId) !== 'edit') {
        return res.status(403).json({ error: 'Không có quyền chuyển tệp vào thư mục này' });
      }
    } else if (req.user.role_key === 'guest') {
      return res.status(403).json({ error: 'Tài khoản khách không thể chuyển tệp ra thư mục gốc' });
    }
    folder_id = cleanFid;
  }
  const starred = b.starred !== undefined ? (b.starred ? 1 : 0) : existing.starred;
  const trashed = b.trashed !== undefined ? (b.trashed ? 1 : 0) : existing.trashed;
  const now = new Date().toISOString();
  const trashed_at =
    b.trashed !== undefined
      ? trashed === 1
        ? existing.trashed_at || now
        : null
      : existing.trashed_at || null;
  const visibility = b.visibility && ['team', 'workspace', 'restricted', 'private', 'guest'].includes(b.visibility) ? b.visibility : existing.visibility;
  db.prepare('UPDATE cloud_files SET name=?, folder_id=?, starred=?, trashed=?, trashed_at=?, visibility=?, updated_at=? WHERE id=?')
    .run(name, folder_id, starred, trashed, trashed_at, visibility, now, req.params.id);
  const updated = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(req.params.id);
  broadcast('cloud:updated', { fileId: updated.id }, null, { orgId });
  res.json({
    ...updated,
    starred: Boolean(updated.starred),
    trashed: Boolean(updated.trashed),
    access_level: cloudFileAccessLevel(db, updated, req.user, orgId) || 'edit',
  });
});

app.post('/api/cloud/trash/restore-all', requirePermission(db, 'cloud:edit'), (req, res) => {
  const orgId = getUserOrgId(req);
  const trashedRows = db
    .prepare("SELECT * FROM cloud_files WHERE trashed = 1 AND COALESCE(org_id, 'org-ekotech') = ?")
    .all(orgId);
  const now = new Date().toISOString();
  let restoredCount = 0;
  const upd = db.prepare('UPDATE cloud_files SET trashed = 0, trashed_at = NULL, updated_at = ? WHERE id = ?');
  for (const f of trashedRows) {
    if (!canMutateCloudFile(f, req.user)) continue;
    upd.run(now, f.id);
    restoredCount++;
  }
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.trash_restore_all', target_type: 'cloud_trash', target_id: orgId, detail: { restored_count: restoredCount } });
  broadcast('cloud:updated', { restoredTrash: true }, null, { orgId });
  res.json({ ok: true, restored_count: restoredCount });
});

app.post('/api/cloud/trash/purge-expired', requireAuth, (req, res) => {
  if (!hasPermission(db, req.user, '*') && !req.user.is_platform_admin) {
    return res.status(403).json({ error: 'Chỉ Quản trị viên mới được dọn tệp quá hạn trong thùng rác' });
  }
  const orgId = getUserOrgId(req);
  const allowSimNow =
    req.body?.now &&
    (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1' || req.user.role_key === 'admin' || req.user.is_platform_admin);
  const nowMs = allowSimNow && Number.isFinite(Date.parse(String(req.body.now))) ? Date.parse(String(req.body.now)) : Date.now();
  const result = purgeExpiredCloudTrash(db, { orgId, nowMs });
  if (result.purged_count > 0) broadcast('cloud:updated', { purgedTrash: true }, null, { orgId });
  res.json({ ok: true, ...result });
});

app.delete('/api/cloud/trash', requirePermission(db, 'cloud:delete'), (req, res) => {
  const orgId = getUserOrgId(req);
  const trashedRows = db
    .prepare("SELECT * FROM cloud_files WHERE trashed = 1 AND COALESCE(org_id, 'org-ekotech') = ?")
    .all(orgId)
    .filter((f) => canDeleteCloudFile(f, req.user));
  for (const existing of trashedRows) {
    const versions = db.prepare('SELECT chunk_hashes_json FROM cloud_file_versions WHERE file_id = ?').all(existing.id);
    for (const v of versions) {
      adjustChunkRefs(db, parseJson(v.chunk_hashes_json, []), -1);
    }
    db.prepare("DELETE FROM cloud_permissions WHERE resource_type = 'file' AND resource_id = ?").run(existing.id);
    db.prepare('DELETE FROM cloud_shares WHERE file_id = ?').run(existing.id);
    db.prepare('DELETE FROM cloud_file_versions WHERE file_id = ?').run(existing.id);
    db.prepare('DELETE FROM cloud_files WHERE id = ?').run(existing.id);
  }
  const gc = runGarbageCollect(db);
  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: 'cloud.trash_emptied',
    target_type: 'cloud_trash',
    target_id: orgId,
    detail: { deleted_count: trashedRows.length, gc },
  });
  broadcast('cloud:updated', { emptiedTrash: true }, null, { orgId });
  res.json({ ok: true, deleted_count: trashedRows.length, gc, stats: getCloudStats(db, orgId) });
});

app.delete('/api/cloud/files/:id', requirePermission(db, 'cloud:delete'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = getOrgCloudFile(req.params.id, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  if (!canDeleteCloudFile(existing, req.user)) return res.status(403).json({ error: 'Chỉ chủ tệp hoặc Quản trị viên mới được xóa tệp này' });

  const versions = db.prepare('SELECT chunk_hashes_json FROM cloud_file_versions WHERE file_id = ?').all(existing.id);
  for (const v of versions) {
    adjustChunkRefs(db, parseJson(v.chunk_hashes_json, []), -1);
  }
  db.prepare("DELETE FROM cloud_permissions WHERE resource_type = 'file' AND resource_id = ?").run(existing.id);
  db.prepare('DELETE FROM cloud_shares WHERE file_id = ?').run(existing.id);
  db.prepare('DELETE FROM cloud_file_versions WHERE file_id = ?').run(existing.id);
  db.prepare('DELETE FROM cloud_files WHERE id = ?').run(existing.id);
  const gc = runGarbageCollect(db);

  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.file_delete', target_type: 'cloud_file', target_id: existing.id, detail: { name: existing.name, gc } });
  broadcast('cloud:updated', { deleted: existing.id }, null, { orgId });
  res.json({ ok: true, gc, stats: getCloudStats(db, orgId) });
});

function handleCloudPermissionsRoutes(resourceType) {
  const table = resourceType === 'folder' ? 'cloud_folders' : 'cloud_files';
  const paramBase = resourceType === 'folder' ? '/api/cloud/folders/:id/permissions' : '/api/cloud/files/:id/permissions';

  app.get(paramBase, requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const resRow = db
      .prepare(`SELECT * FROM ${table} WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?`)
      .get(req.params.id, orgId);
    if (!resRow) return res.status(404).json({ error: 'Không tìm thấy tài nguyên Drive' });
    const access = resourceType === 'folder'
      ? cloudFolderAccessLevel(db, resRow, req.user, orgId)
      : cloudFileAccessLevel(db, resRow, req.user, orgId);
    if (access === null) return res.status(403).json({ error: 'Không có quyền xem chia sẻ' });
    const list = db
      .prepare("SELECT * FROM cloud_permissions WHERE resource_type = ? AND resource_id = ? AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
      .all(resourceType, resRow.id, orgId);
    res.json({ permissions: list });
  });

  app.post(paramBase, requirePermission(db, 'cloud:share'), (req, res) => {
    const orgId = getUserOrgId(req);
    const resRow = db
      .prepare(`SELECT * FROM ${table} WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?`)
      .get(req.params.id, orgId);
    if (!resRow) return res.status(404).json({ error: 'Không tìm thấy tài nguyên Drive' });
    if (resRow.owner_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu hoặc Quản trị viên mới được cấp quyền' });
    }
    const { target_type = 'user', target_id, permission = 'view' } = req.body || {};
    if (!['user', 'department'].includes(target_type) || !String(target_id || '').trim()) {
      return res.status(400).json({ error: 'Thiếu đối tượng được chia sẻ hợp lệ' });
    }
    if (!['view', 'edit'].includes(permission)) {
      return res.status(400).json({ error: 'Quyền chia sẻ phải là view hoặc edit' });
    }
    const cleanTarget = String(target_id).trim();
    if (target_type === 'user' && !isUserInOrg(db, cleanTarget, orgId)) {
      return res.status(400).json({ error: 'Người được chia sẻ không thuộc tổ chức này' });
    }
    const id = `cperm-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO cloud_permissions (id, org_id, resource_type, resource_id, target_type, target_id, permission, granted_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(resource_type, resource_id, target_type, target_id)
       DO UPDATE SET permission = excluded.permission, granted_by = excluded.granted_by`,
    ).run(id, orgId, resourceType, resRow.id, target_type, cleanTarget, permission, req.user.id, now);

    if (target_type === 'user' && cleanTarget !== req.user.id) {
      createNotification(db, broadcast, {
        user_id: cleanTarget,
        org_id: orgId,
        type: 'cloud',
        title: `${req.user.name} đã chia sẻ "${resRow.name}" cho bạn`,
        body: `Quyền: ${permission === 'edit' ? 'Xem và chỉnh sửa' : 'Chỉ xem'}`,
        target_tab: 'cloud',
        target_type: 'file',
        target_id: resRow.id,
      });
    }
    broadcast('cloud:updated', { resourceType, resourceId: resRow.id }, null, { orgId });
    const saved = db
      .prepare('SELECT * FROM cloud_permissions WHERE resource_type = ? AND resource_id = ? AND target_type = ? AND target_id = ?')
      .get(resourceType, resRow.id, target_type, cleanTarget);
    res.status(201).json(saved);
  });

  app.delete(`${paramBase}/:permId`, requirePermission(db, 'cloud:share'), (req, res) => {
    const orgId = getUserOrgId(req);
    const resRow = db
      .prepare(`SELECT * FROM ${table} WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?`)
      .get(req.params.id, orgId);
    if (!resRow) return res.status(404).json({ error: 'Không tìm thấy tài nguyên Drive' });
    if (resRow.owner_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu hoặc Quản trị viên mới được thu hồi quyền' });
    }
    db.prepare("DELETE FROM cloud_permissions WHERE id = ? AND resource_type = ? AND resource_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .run(req.params.permId, resourceType, resRow.id, orgId);
    broadcast('cloud:updated', { resourceType, resourceId: resRow.id }, null, { orgId });
    res.json({ ok: true });
  });
}

handleCloudPermissionsRoutes('file');
handleCloudPermissionsRoutes('folder');

app.post('/api/cloud/files/:id/share', requirePermission(db, 'cloud:share'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = getOrgCloudFile(req.params.id, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  if (!canMutateCloudFile(existing, req.user)) return res.status(403).json({ error: 'Chỉ chủ tệp hoặc Quản trị viên mới được tạo liên kết chia sẻ' });
  const { password = '', expires_hours = 168 } = req.body || {};
  const dlp = getOrgDlpPolicies(orgId);
  if (dlp.externalShareDisabled) {
    return res.status(403).json({ error: 'Quản trị viên đã tắt chia sẻ tệp ra bên ngoài' });
  }
  if (dlp.requireSharePassword && !String(password || '').trim()) {
    return res.status(400).json({ error: 'Quản trị viên yêu cầu đặt mật khẩu cho liên kết chia sẻ' });
  }
  const token = uuid().replace(/-/g, '').slice(0, 16);
  const expiresAt = expires_hours ? new Date(Date.now() + Number(expires_hours) * 3600000).toISOString() : null;
  const passHash = password.trim() ? hashPassword(password.trim()) : null;

  db.prepare('INSERT INTO cloud_shares (token,file_id,password_hash,expires_at,created_by,download_count,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(token, existing.id, passHash, expiresAt, req.user.id, 0, new Date().toISOString());

  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.share_create', target_type: 'cloud_file', target_id: existing.id, detail: { has_password: Boolean(passHash), expires_at: expiresAt } });
  broadcast('cloud:updated', { fileId: existing.id }, null, { orgId });
  res.status(201).json({
    token,
    file_id: existing.id,
    has_password: Boolean(passHash),
    expires_at: expiresAt,
    url: `/api/share/${token}`,
  });
});

function serializeCloudShare(row) {
  const expired = Boolean(row.expires_at && new Date(row.expires_at).getTime() < Date.now());
  return {
    token: row.token,
    file_id: row.file_id,
    file_name: row.file_name,
    url: `/api/share/${row.token}`,
    has_password: Boolean(row.password_hash),
    expires_at: row.expires_at || null,
    expired,
    download_count: Number(row.download_count || 0),
    created_by: row.created_by,
    created_by_name: row.created_by_name || null,
    created_at: row.created_at,
  };
}

const CLOUD_SHARE_SELECT = `SELECT s.*, f.name AS file_name, f.org_id AS file_org_id, u.name AS created_by_name
  FROM cloud_shares s JOIN cloud_files f ON f.id = s.file_id LEFT JOIN users u ON u.id = s.created_by`;

// Links of one file: whoever can create links on it can see and revoke them.
app.get('/api/cloud/files/:id/shares', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const file = getOrgCloudFile(req.params.id, orgId);
  if (!file) return res.status(404).json({ error: 'Không tìm thấy tệp' });
  if (!canMutateCloudFile(file, req.user)) return res.status(403).json({ error: 'Bạn không có quyền quản lý liên kết của tệp này' });
  const rows = db.prepare(`${CLOUD_SHARE_SELECT} WHERE s.file_id = ? ORDER BY s.created_at DESC`).all(file.id);
  res.json({ shares: rows.map(serializeCloudShare) });
});

// Every link in the organization, for admins.
app.get('/api/cloud/shares', requireAuth, (req, res) => {
  if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Chỉ Quản trị viên mới xem được toàn bộ liên kết chia sẻ' });
  const orgId = getUserOrgId(req);
  const rows = db
    .prepare(`${CLOUD_SHARE_SELECT} WHERE COALESCE(f.org_id, 'org-ekotech') = ? ORDER BY s.created_at DESC LIMIT 500`)
    .all(orgId);
  res.json({ shares: rows.map(serializeCloudShare) });
});

app.delete('/api/cloud/shares/:token', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const row = db.prepare(`${CLOUD_SHARE_SELECT} WHERE s.token = ?`).get(req.params.token);
  if (!row || (row.file_org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Liên kết chia sẻ không tồn tại' });
  const file = getOrgCloudFile(row.file_id, orgId);
  const allowed = row.created_by === req.user.id || hasPermission(db, req.user, '*') || (file && canMutateCloudFile(file, req.user));
  if (!allowed) return res.status(403).json({ error: 'Bạn không có quyền thu hồi liên kết này' });
  db.prepare('DELETE FROM cloud_shares WHERE token = ?').run(row.token);
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'cloud.share_revoke', target_type: 'cloud_file', target_id: row.file_id, detail: { created_by: row.created_by } });
  broadcast('cloud:updated', { fileId: row.file_id }, null, { orgId });
  res.json({ ok: true });
});

function shareBlockedByDlp(share) {
  const owner = db.prepare('SELECT org_id FROM cloud_files WHERE id = ?').get(share.file_id);
  return getOrgDlpPolicies(owner?.org_id || 'org-ekotech').externalShareDisabled;
}

app.get('/api/share/:token', (req, res) => {
  const share = db.prepare('SELECT * FROM cloud_shares WHERE token = ?').get(req.params.token);
  if (!share) return res.status(404).json({ error: 'Liên kết chia sẻ không tồn tại' });
  if (share.expires_at && new Date(share.expires_at).getTime() < Date.now()) {
    return res.status(410).json({ error: 'Liên kết chia sẻ đã hết hạn' });
  }
  if (shareBlockedByDlp(share)) {
    return res.status(403).json({ error: 'Quản trị viên đã tắt chia sẻ tệp ra bên ngoài' });
  }
  const file = db.prepare('SELECT id, name, mime_type, size_bytes, current_version_num, trashed FROM cloud_files WHERE id = ?').get(share.file_id);
  if (!file || Number(file.trashed) === 1) return res.status(404).json({ error: 'Tệp gốc không còn tồn tại hoặc đã đưa vào thùng rác' });
  res.json({
    token: share.token,
    password_required: Boolean(share.password_hash),
    expires_at: share.expires_at,
    file: { id: file.id, name: file.name, mime_type: file.mime_type, size_bytes: file.size_bytes, current_version_num: file.current_version_num },
  });
});

app.post('/api/share/:token/download', (req, res) => {
  const share = db.prepare('SELECT * FROM cloud_shares WHERE token = ?').get(req.params.token);
  if (!share) return res.status(404).json({ error: 'Liên kết chia sẻ không tồn tại' });
  if (share.expires_at && new Date(share.expires_at).getTime() < Date.now()) {
    return res.status(410).json({ error: 'Liên kết chia sẻ đã hết hạn' });
  }
  if (shareBlockedByDlp(share)) {
    return res.status(403).json({ error: 'Quản trị viên đã tắt chia sẻ tệp ra bên ngoài' });
  }
  const file = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(share.file_id);
  const version = file && db.prepare('SELECT * FROM cloud_file_versions WHERE id = ?').get(file.current_version_id);
  if (!file || Number(file.trashed) === 1 || !version) {
    return res.status(404).json({ error: 'Tệp không tồn tại hoặc đã bị xóa' });
  }
  if (share.password_hash) {
    const ip = getClientIp(req);
    const failKey = `${ip}:${share.token}`;
    const nowMs = Date.now();
    const rec = sharePasswordFailures.get(failKey);
    if (rec && rec.resetAt > nowMs && rec.count >= SHARE_PW_MAX_FAILS) {
      return res.status(429).json({ error: 'Nhập sai mật khẩu quá 5 lần. Vui lòng thử lại sau 15 phút.' });
    }
    const pass = String(req.body?.password || '');
    if (!verifyPassword(pass, share.password_hash)) {
      const next = !rec || rec.resetAt <= nowMs ? { count: 1, resetAt: nowMs + SHARE_PW_WINDOW_MS } : { count: rec.count + 1, resetAt: rec.resetAt };
      sharePasswordFailures.set(failKey, next);
      return res.status(401).json({ error: 'Mật khẩu chia sẻ không đúng' });
    }
    sharePasswordFailures.delete(failKey);
  }
  db.prepare('UPDATE cloud_shares SET download_count = download_count + 1 WHERE token = ?').run(share.token);
  return streamVersionWithRange(version, file.mime_type, req, res, { downloadName: file.name });
});

// ================= WORKSPACE ENDPOINTS =================
app.patch('/api/users/me/locale', requireAuth, (req, res) => {
  const loc = String(req.body?.locale ?? '').trim().toLowerCase();
  if (!VALID_LOCALES.has(loc)) {
    return res.status(400).json({ error: 'Ngôn ngữ không hợp lệ (chỉ hỗ trợ vi, en, zh)' });
  }
  db.prepare('UPDATE users SET locale = ?, locale_explicit = 1 WHERE id = ?').run(loc, req.user.id);
  const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id), loc);
  broadcast('user:updated', updated, null, { orgId: updated?.active_org_id || getUserOrgId(req) });
  res.json({ ok: true, locale: loc, user: updated });
});

app.patch('/api/users/me/timezone', requireAuth, (req, res) => {
  const raw = req.body?.timezone;
  let tz = null;
  if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
    tz = normalizeTimeZone(raw);
    if (!tz) return res.status(400).json({ error: 'Múi giờ không hợp lệ', code: 'TIMEZONE_INVALID' });
  }
  db.prepare('UPDATE users SET timezone = ? WHERE id = ?').run(tz, req.user.id);
  const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id));
  broadcast('user:updated', updated, null, { orgId: updated?.active_org_id || getUserOrgId(req) });
  res.json({ ok: true, timezone: tz, effective_timezone: resolveUserTimeZone(updated), user: updated });
});

// Live presence for a few people at once (chat headers, member lists). Only people who share a
// company or a conversation with the viewer are answered, and someone who hides their activity
// always reads as unknown to others.
app.get('/api/presence', requireAuth, (req, res) => {
  const ids = [...new Set(String(req.query.ids || '').split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 200);
  if (!ids.length) return res.json({ items: [] });
  const orgId = getUserOrgId(req);
  const viewerId = req.user.id;
  const sharesDm = db.prepare(
    `SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id
     WHERE a.user_id = ? AND b.user_id = ? LIMIT 1`,
  );
  const items = [];
  for (const id of ids) {
    const u = db.prepare('SELECT id, last_seen_at, show_last_seen FROM users WHERE id = ?').get(id);
    if (!u) continue;
    if (id !== viewerId && !isCompanyMember(db, id, orgId) && !sharesDm.get(viewerId, id)) continue;
    const hidden = id !== viewerId && Number(u.show_last_seen ?? 1) === 0;
    if (hidden) {
      items.push({ user_id: id, online: false, last_seen_at: null, hidden: true });
      continue;
    }
    const online = isUserOnline(id);
    items.push({ user_id: id, online, last_seen_at: online ? null : u.last_seen_at || null, hidden: false });
  }
  res.json({ items });
});

app.patch('/api/users/me/privacy', requireAuth, (req, res) => {
  const { show_last_seen } = req.body || {};
  if (typeof show_last_seen !== 'boolean') return res.status(400).json({ error: 'Thiếu lựa chọn', code: 'INVALID_PRIVACY' });
  db.prepare('UPDATE users SET show_last_seen = ? WHERE id = ?').run(show_last_seen ? 1 : 0, req.user.id);
  const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id));
  broadcast('presence:update', { user_id: req.user.id, online: show_last_seen ? isUserOnline(req.user.id) : false, last_seen_at: null, hidden: !show_last_seen }, null, {
    orgId: updated?.active_org_id || getUserOrgId(req),
  });
  res.json({ ok: true, user: updated });
});

app.patch('/api/users/:id/vibe', requireAuth, (req, res) => {
  const { id } = req.params;
  if (id !== req.user.id && (!hasPermission(db, req.user, '*') || !isCompanyMember(db, id, getUserOrgId(req)))) {
    return res.status(403).json({ error: 'Không thể đổi Vibe của người khác' });
  }
  const { vibe_emoji, vibe_text, status } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) return res.status(404).json({ error: 'Không tìm thấy nhân sự' });
  db.prepare('UPDATE users SET vibe_emoji = ?, vibe_text = ?, status = ? WHERE id = ?')
    .run(vibe_emoji ?? user.vibe_emoji, vibe_text ?? user.vibe_text, status ?? user.status, id);
  const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  broadcast('user:updated', updated, null, { orgId: updated?.active_org_id || getUserOrgId(req) });
  res.json(updated);
});

function insertSystemMessage(channelId, content) {
  const id = `msg-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO messages (id,channel_id,sender_id,content,msg_type,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,recalled,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, channelId, 'u-ekobot', content, 'system', '[]', '[]', '[]', '{}', 0, 0, 0, now);
  const rawRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(id);
  const msg = serializeMessageForBroadcast(rawRow);
  const sysChRow = db.prepare('SELECT org_id FROM channels WHERE id = ?').get(channelId);
  broadcast('message:created', msg, null, { orgId: sysChRow?.org_id || 'org-ekotech' });
  return msg;
}

const VALID_NOTIFICATION_MODES = new Set(['all', 'mentions', 'mute']);

// Timed mutes end on their own: put those chats back to normal before deciding who to notify.
function expireTimedMutes(channelId) {
  try {
    db.prepare(
      `UPDATE channel_members SET notification_mode = 'all', muted = 0, muted_until = NULL
       WHERE channel_id = ? AND muted_until IS NOT NULL AND muted_until <= ?`,
    ).run(channelId, new Date().toISOString());
  } catch {}
}

function getChannelActiveMembers(channel, orgId) {
  const explicit = db
    .prepare(
      `SELECT u.id, u.name, u.dnd_until, cm.notification_mode, cm.muted
       FROM channel_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.channel_id = ? AND u.active != 0 AND u.id != 'u-ekobot'`,
    )
    .all(channel.id);
  if (explicit.length > 0 || channel.type === 'dm' || channel.visibility === 'private') {
    return explicit;
  }
  return db
    .prepare(
      `SELECT u.id, u.name, u.dnd_until, 'all' as notification_mode, 0 as muted
       FROM users u
       WHERE u.active != 0 AND u.id != 'u-ekobot' AND COALESCE(u.active_org_id, 'org-ekotech') = ?`,
    )
    .all(orgId || channel.org_id || 'org-ekotech');
}

const BROAD_MENTION_MEMBER_LIMIT = Number(process.env.EKOFLOW_BROAD_MENTION_LIMIT) || 30;

function resolveMessageMentions(channel, senderId, content, explicitMentions = []) {
  const orgId = channel.org_id || 'org-ekotech';
  const memberRows = getChannelActiveMembers(channel, orgId);
  const mentionSet = new Set();
  if (Array.isArray(explicitMentions)) {
    for (const uid of explicitMentions) {
      if (uid && uid !== senderId && uid !== 'u-ekobot') mentionSet.add(String(uid));
    }
  }
  const lowerContent = String(content || '').toLowerCase();
  let hasAll = lowerContent.includes('@all') || lowerContent.includes('@mọi người') || mentionSet.has('all');
  let hasHere = /(^|\s)@here\b/.test(lowerContent) || lowerContent.includes('@đang online') || mentionSet.has('here');
  mentionSet.delete('all');
  mentionSet.delete('here');
  // In a big group only its managers may ping everyone (@all) or everyone online (@here),
  // so one message can't buzz hundreds of phones.
  let broadMentionBlocked = false;
  if ((hasAll || hasHere) && channel.type !== 'dm' && memberRows.length > BROAD_MENTION_MEMBER_LIMIT) {
    const senderRow = db.prepare('SELECT * FROM users WHERE id = ?').get(senderId);
    if (!senderRow || !isChannelManager(senderRow, channel)) {
      broadMentionBlocked = true;
      hasAll = false;
      hasHere = false;
    }
  }
  if (hasHere && !hasAll) mentionSet.add('here');
  if (hasAll) {
    mentionSet.add('all');
  } else {
    for (const m of memberRows) {
      if (m.id === senderId || mentionSet.has(m.id)) continue;
      const lowerName = String(m.name || '').toLowerCase().trim();
      const lastWord = lowerName.split(/\s+/).pop();
      if (
        (lowerName && lowerContent.includes(`@${lowerName}`)) ||
        (lastWord && lastWord.length >= 2 && new RegExp(`(^|\\s)@${lastWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|\\s|$)`, 'i').test(lowerContent))
      ) {
        mentionSet.add(m.id);
      }
    }
  }
  return { mentionIds: [...mentionSet], hasAll, hasHere, broadMentionBlocked, memberRows };
}

function notifyMessageRecipients({ channel, sender, content, mentions = [], isUrgent = false, isSilent = false, orgId = null, messageId = null, threadRootId = null, onlyMentioned = false }) {
  if (isSilent || !channel || !sender) return;
  const msgOrgId = orgId || channel.org_id || 'org-ekotech';
  // Personal DMs aren't tied to a company: file the notification under the recipient's open org.
  const notifyOrgId = msgOrgId === PERSONAL_CHANNEL_ORG ? null : msgOrgId;
  const previewText = String(content || '').trim().slice(0, 120) || 'Đã gửi một tệp đính kèm';
  expireTimedMutes(channel.id);
  // A new message brings an archived chat back to the list, unless the chat is muted.
  db.prepare(
    `UPDATE channel_members SET archived_at = NULL
     WHERE channel_id = ? AND archived_at IS NOT NULL AND user_id != ?
       AND COALESCE(notification_mode, CASE WHEN muted = 1 THEN 'mute' ELSE 'all' END) != 'mute'`,
  ).run(channel.id, sender.id);
  const memberRows = getChannelActiveMembers(channel, msgOrgId);
  const mentionSet = new Set(Array.isArray(mentions) ? mentions : []);
  const mentionsAll = mentionSet.has('all') || Boolean(isUrgent);
  // @here reaches the members who have EkoFlow open right now.
  const mentionsHere = mentionSet.has('here');
  // A reply in a thread only concerns the people in that thread (who started it or replied),
  // like Slack, instead of pinging the whole channel.
  let threadPeople = null;
  if (threadRootId) {
    threadPeople = new Set(
      db
        .prepare(
          `SELECT sender_id FROM messages WHERE id = ?
           UNION SELECT sender_id FROM messages WHERE thread_root_id = ?`,
        )
        .all(threadRootId, threadRootId)
        .map((r) => r.sender_id),
    );
    // People can follow a thread they never wrote in, or stop following one they did.
    for (const f of db.prepare('SELECT user_id, following FROM thread_follows WHERE thread_root_id = ?').all(threadRootId)) {
      if (f.following) threadPeople.add(f.user_id);
      else threadPeople.delete(f.user_id);
    }
  }

  // Load everyone's notification settings in one go instead of two queries per member
  // (a busy company channel can have hundreds of members).
  const prefsById = new Map();
  const memberIds = memberRows.map((r) => r?.id).filter(Boolean);
  for (let i = 0; i < memberIds.length; i += 500) {
    const chunk = memberIds.slice(i, i + 500);
    const rows = db
      .prepare(`SELECT * FROM notification_preferences WHERE user_id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk);
    for (const row of rows) prefsById.set(row.user_id, serializeNotificationPrefs(row, row.user_id));
  }
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);

  for (const m of memberRows) {
    if (!m?.id || m.id === sender.id || m.id === 'u-ekobot') continue;
    const mode = VALID_NOTIFICATION_MODES.has(m.notification_mode)
      ? m.notification_mode
      : m.muted
      ? 'mute'
      : 'all';
    if (mode === 'mute') continue;

    const prefs = prefsById.get(m.id) || serializeNotificationPrefs(null, m.id);
    const directlyMentioned = mentionsAll || mentionSet.has(m.id) || (mentionsHere && isUserOnline(m.id));
    // A word the person chose to watch (a project, a nickname) counts like a mention.
    const keywordHit =
      !directlyMentioned && !onlyMentioned && channel.type !== 'dm' ? matchAlertKeyword(content, prefs.keywords) : null;
    const isMentioned = directlyMentioned || Boolean(keywordHit);
    if (mode === 'mentions' && !isMentioned) continue;
    if (onlyMentioned && !isMentioned) continue;
    if (threadPeople && !isMentioned && !threadPeople.has(m.id)) continue;

    // Respect user DND schedule and temporary DND window unless urgent
    const timedDndActive = Boolean(m.dnd_until && new Date(m.dnd_until).getTime() > nowMs);
    if ((isDndActive(prefs, nowDate) || timedDndActive) && !isUrgent) {
      continue;
    }

    const msgMeta = messageId ? { channel_id: channel.id, message_id: messageId } : { channel_id: channel.id };
    if (threadPeople && !isMentioned) {
      createNotification(db, broadcast, {
        user_id: m.id,
        org_id: notifyOrgId,
        type: 'chat',
        title: channel.type === 'dm' ? `${sender.name} trả lời trong chủ đề` : `Trả lời mới trong chủ đề ở #${channel.name}`,
        body: `${sender.name}: ${previewText}`,
        target_tab: 'chat',
        target_type: 'message',
        target_id: channel.id,
        urgent: false,
        meta: { ...msgMeta, thread_root_id: threadRootId },
        group: { key: `thread:${threadRootId}`, titleMany: (n) => `${n} trả lời mới trong một chủ đề ở #${channel.name}` },
      });
      continue;
    }
    if (channel.type === 'dm') {
      createNotification(db, broadcast, {
        user_id: m.id,
        org_id: notifyOrgId,
        type: 'chat',
        title: `Tin nhắn mới từ ${sender.name}`,
        body: previewText,
        target_tab: 'chat',
        target_type: 'message',
        target_id: channel.id,
        urgent: Boolean(isUrgent),
        meta: msgMeta,
        group: isUrgent ? null : { key: `chat:${channel.id}`, titleMany: (n) => `${n} tin nhắn mới từ ${sender.name}` },
      });
    } else if (isMentioned) {
      createNotification(db, broadcast, {
        user_id: m.id,
        org_id: notifyOrgId,
        type: 'mention',
        title: isUrgent
          ? `Tin khẩn trong #${channel.name} từ ${sender.name}`
          : keywordHit
            ? `${sender.name} nhắc tới "${keywordHit}" trong #${channel.name}`
            : `${sender.name} đã nhắc đến bạn trong #${channel.name}`,
        body: previewText,
        target_tab: 'chat',
        target_type: 'message',
        target_id: channel.id,
        urgent: Boolean(isUrgent),
        meta: msgMeta,
      });
    } else if (mode === 'all') {
      createNotification(db, broadcast, {
        user_id: m.id,
        org_id: notifyOrgId,
        type: 'chat',
        title: `Tin nhắn mới trong #${channel.name}`,
        body: `${sender.name}: ${previewText}`,
        target_tab: 'chat',
        target_type: 'message',
        target_id: channel.id,
        urgent: false,
        meta: msgMeta,
        group: { key: `chat:${channel.id}`, titleMany: (n) => `${n} tin nhắn mới trong #${channel.name}` },
      });
    }
  }
}

// ---- Channel management guards ----
// A channel is "in reach" when it belongs to the company the user has open, or
// is a personal DM the user is in. Every management route starts from this, so
// an admin of one company can never touch another company's channels.
const CHANNEL_MEMBER_ROLES = new Set(['owner', 'admin', 'member']);
const CHANNEL_VISIBILITIES = new Set(['public', 'private', 'guest']);
function loadChannelInReach(req, channelId) {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
  if (!ch) return null;
  const chOrg = ch.org_id || 'org-ekotech';
  if (chOrg === PERSONAL_CHANNEL_ORG) {
    const mine = db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, req.user.id);
    return mine ? ch : null;
  }
  return chOrg === getUserOrgId(req) ? ch : null;
}
function channelRoleOf(chId, userId) {
  return db.prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?').get(chId, userId)?.member_role || null;
}
// Company admins manage their own company's group channels; personal DMs have no company admin.
function isOrgAdminForChannel(req, ch) {
  return (ch.org_id || 'org-ekotech') !== PERSONAL_CHANNEL_ORG && hasPermission(db, req.user, '*');
}
const SLOW_MODE_CHOICES = new Set([0, 5, 10, 30, 60, 300, 900, 3600]);

// Disappearing messages for one chat. In a DM either person may set it (both see a notice);
// in a group only its managers may.
app.patch('/api/channels/:id/auto-delete', requireAuth, (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const ch = access.channel;
  const seconds = Number(req.body?.seconds);
  if (!AUTO_DELETE_CHOICES.has(seconds)) {
    return res.status(400).json({ error: 'Thời gian tự xóa không hợp lệ (tắt, 1 ngày, 7 ngày hoặc 30 ngày)', code: 'AUTO_DELETE_INVALID' });
  }
  const isMember = Boolean(db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, req.user.id));
  const allowed = ch.type === 'dm' ? isMember : isChannelManager(req.user, ch);
  if (!allowed) return res.status(403).json({ error: 'Chỉ quản trị nhóm mới đổi được chế độ tự xóa tin nhắn' });
  if (seconds === Number(ch.auto_delete_seconds || 0)) {
    return res.json(enrichChannelForUser(ch, req.user.id));
  }
  db.prepare('UPDATE channels SET auto_delete_seconds = ? WHERE id = ?').run(seconds, ch.id);
  writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id, action: 'channel.auto_delete', target_type: 'channel', target_id: ch.id, detail: { seconds } });
  insertSystemMessage(
    ch.id,
    seconds
      ? `${req.user.name} đã bật tự xóa tin nhắn sau ${describeAutoDelete(seconds)}. Tin đã ghim được giữ lại.`
      : `${req.user.name} đã tắt tự xóa tin nhắn.`,
  );
  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  broadcast('channel:updated', updated, null, { orgId: updated?.org_id || getUserOrgId(req) });
  res.json(updated);
});
// Group owners/admins and company admins skip slow mode and may pin when pins are admin-only.
function isChannelManager(user, ch) {
  if ((ch.org_id || 'org-ekotech') !== PERSONAL_CHANNEL_ORG && hasPermission(db, user, '*')) return true;
  return ['owner', 'admin'].includes(channelRoleOf(ch.id, user.id));
}
// Shared posting rules for any path that drops a message into a channel
// (forward, merge-forward): personal DMs only between connected contacts,
// announcement channels only for managers, and slow mode for everyone else.
function channelPostBlock(ch, user) {
  if ((ch.org_id || 'org-ekotech') === PERSONAL_CHANNEL_ORG) {
    const peer = db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id != ?').get(ch.id, user.id)?.user_id;
    if (!peer || isBlockedEither(db, user.id, peer) || !areContacts(db, user.id, peer)) {
      return { status: 403, error: 'Không thể gửi tin nhắn cho người này', code: 'DM_NOT_CONNECTED' };
    }
  }
  const manager = isChannelManager(user, ch);
  if ((ch.channel_mode || 'standard') === 'announcement' && !manager) {
    return { status: 403, error: 'Kênh thông báo: chỉ quản trị kênh mới được đăng bài', code: 'ANNOUNCEMENT_ONLY' };
  }
  const slow = Number(ch.slow_mode_seconds || 0);
  if (slow > 0 && ch.type !== 'dm' && !manager) {
    const last = db.prepare(
      "SELECT created_at FROM messages WHERE channel_id = ? AND sender_id = ? AND COALESCE(msg_type, 'text') != 'system' ORDER BY created_at DESC LIMIT 1",
    ).get(ch.id, user.id);
    const waitMs = last ? Date.parse(last.created_at) + slow * 1000 - Date.now() : 0;
    if (waitMs > 0) {
      const retryAfter = Math.ceil(waitMs / 1000);
      return { status: 429, error: `Nhóm đang bật chế độ chậm, bạn gửi lại sau ${retryAfter} giây`, code: 'SLOW_MODE', retry_after: retryAfter };
    }
  }
  return null;
}
function isOrgMemberUser(orgId, userId) {
  if (userId === 'u-ekobot') return true;
  return Boolean(db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, userId));
}

app.get('/api/channels', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const all = listChannelRowsForUser(orgId, req.user.id);
  const list = all
    .filter((c) => canAccessChannel(c, req.user))
    .map((c) => enrichChannelForUser(c, req.user.id))
    .sort((a, b) => Number(b.pinned_chat) - Number(a.pinned_chat) || b.last_message_at.localeCompare(a.last_message_at));
  res.json(list);
});

app.post('/api/channels', requirePermission(db, 'channel:create'), (req, res) => {
  const { name, type = 'channel', folder = 'projects', visibility = 'public', description = '', icon = 'hash', member_ids = [] } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Tên kênh không được trống' });
  if (String(name).trim().length > 120) return res.status(400).json({ error: 'Tên kênh tối đa 120 ký tự' });
  if (type === 'dm') return res.status(400).json({ error: 'Dùng tin nhắn trực tiếp để chat 1-1' });
  if (!CHANNEL_VISIBILITIES.has(visibility)) return res.status(400).json({ error: 'Chế độ hiển thị không hợp lệ (public | private | guest)' });
  const orgId = getUserOrgId(req);
  const id = `ch-${uuid().slice(0, 8)}`;
  const slug = name.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || id;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO channels (id,org_id,name,slug,type,folder,visibility,description,icon,unread_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, orgId, name.trim(), slug, type, folder, visibility, description.trim(), icon, 0, now);

  const insMem = db.prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)');
  insMem.run(id, req.user.id, 'owner', 0, 0, now);
  const uniqueMembers = Array.isArray(member_ids) ? [...new Set(member_ids)] : [];
  for (const uid of uniqueMembers) {
    // Only people in this company can be put in its channels.
    if (uid !== req.user.id && isOrgMemberUser(orgId, uid)) insMem.run(id, uid, 'member', 0, 0, now);
  }

  insertSystemMessage(id, `${req.user.name} đã tạo nhóm "${name.trim()}"`);
  const ch = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(id), req.user.id);
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'channel.create', target_type: 'channel', target_id: id, detail: { name: ch.name, visibility, member_count: ch.member_count } });
  broadcast('channel:created', ch, null, { orgId });
  res.status(201).json(ch);
});

app.post('/api/channels/dm', requireAuth, (req, res) => {
  const target_user_id = String(req.body?.target_user_id || '');
  const orgId = getUserOrgId(req);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(target_user_id);
  if (!target) return res.status(404).json({ error: 'Không tìm thấy đồng đội' });
  const targetInOrg =
    target.id === 'u-ekobot' ||
    Boolean(db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, target.id)) ||
    (target.active_org_id || 'org-ekotech') === orgId;
  if (!targetInOrg) {
    // Outside the open company: only contacts can chat, in a personal DM that
    // belongs to neither company.
    if (!areContacts(db, req.user.id, target.id) || isBlockedEither(db, req.user.id, target.id)) {
      return res.status(403).json({ error: 'Hãy kết bạn trước khi nhắn tin với người ngoài công ty', code: 'DM_NOT_CONNECTED' });
    }
    const personal = db
      .prepare(
        `SELECT c.* FROM channels c
         WHERE c.type = 'dm' AND c.org_id = ?
           AND EXISTS (SELECT 1 FROM channel_members WHERE channel_id = c.id AND user_id = ?)
           AND EXISTS (SELECT 1 FROM channel_members WHERE channel_id = c.id AND user_id = ?)
           AND (SELECT COUNT(*) FROM channel_members WHERE channel_id = c.id) = 2
         LIMIT 1`,
      )
      .get(PERSONAL_CHANNEL_ORG, req.user.id, target.id);
    if (personal) return res.json(enrichChannelForUser(personal, req.user.id));
    const pid = `dm-${uuid().slice(0, 8)}`;
    const pnow = new Date().toISOString();
    db.prepare('INSERT INTO channels (id,org_id,name,slug,type,folder,visibility,description,icon,unread_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(pid, PERSONAL_CHANNEL_ORG, 'Tin nhắn cá nhân', pid, 'dm', 'dm', 'private', 'Tin nhắn riêng giữa hai người bạn', 'user', 0, pnow);
    const insP = db.prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)');
    insP.run(pid, req.user.id, 'owner', 0, 0, pnow);
    insP.run(pid, target.id, 'owner', 0, 0, pnow);
    const pch = db.prepare('SELECT * FROM channels WHERE id = ?').get(pid);
    broadcast('channel:created', { ...pch, channel_id: pid }, null, { orgId: PERSONAL_CHANNEL_ORG });
    return res.status(201).json(enrichChannelForUser(pch, req.user.id));
  }

  // Find existing 2-person DM between current user and target within this organization
  const existingDms = db
    .prepare("SELECT * FROM channels WHERE type = 'dm' AND COALESCE(org_id, 'org-ekotech') = ?")
    .all(orgId);
  for (const dm of existingDms) {
    const mems = db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ?').all(dm.id).map((m) => m.user_id);
    if (dm.id === 'dm-ekobot' && target_user_id === 'u-ekobot') {
      return res.json(enrichChannelForUser(dm, req.user.id));
    }
    if (target_user_id !== 'u-ekobot' && mems.length === 2 && mems.includes(req.user.id) && mems.includes(target_user_id)) {
      return res.json(enrichChannelForUser(dm, req.user.id));
    }
  }

  const id = `dm-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO channels (id,org_id,name,slug,type,folder,visibility,description,icon,unread_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, orgId, target.name, id, 'dm', 'dm', target.role_key === 'guest' ? 'guest' : 'public', `Nhắn tin trực tiếp với ${target.name} · ${target.role}`, 'user', 0, now);
  const insMem = db.prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)');
  insMem.run(id, req.user.id, 'owner', 0, 0, now);
  insMem.run(id, target.id, 'owner', 0, 0, now);

  const ch = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(id), req.user.id);
  broadcast('channel:created', ch, null, { orgId });
  res.status(201).json(ch);
});

app.patch('/api/channels/:id', requireAuth, (req, res) => {
  const ch = loadChannelInReach(req, req.params.id);
  if (!ch) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
  const myRole = channelRoleOf(ch.id, req.user.id);
  if (!isOrgAdminForChannel(req, ch) && !['owner', 'admin'].includes(myRole)) {
    return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc Admin mới được sửa cài đặt nhóm' });
  }
  const b = req.body || {};
  if (ch.type === 'dm' && (b.visibility !== undefined || b.name !== undefined)) {
    return res.status(400).json({ error: 'Không đổi tên hoặc chế độ hiển thị của tin nhắn trực tiếp' });
  }
  if (b.visibility !== undefined && !CHANNEL_VISIBILITIES.has(b.visibility)) {
    return res.status(400).json({ error: 'Chế độ hiển thị không hợp lệ (public | private | guest)' });
  }
  if (b.name !== undefined && String(b.name).trim().length > 120) {
    return res.status(400).json({ error: 'Tên nhóm tối đa 120 ký tự' });
  }
  if (b.description !== undefined && String(b.description).length > 2000) {
    return res.status(400).json({ error: 'Mô tả tối đa 2000 ký tự' });
  }
  if (b.slow_mode_seconds !== undefined) {
    if (ch.type === 'dm') return res.status(400).json({ error: 'Tin nhắn trực tiếp không có chế độ chậm' });
    if (!SLOW_MODE_CHOICES.has(Number(b.slow_mode_seconds))) {
      return res.status(400).json({ error: 'Chế độ chậm không hợp lệ (0, 5, 10, 30, 60, 300, 900 hoặc 3600 giây)' });
    }
  }
  if (b.pin_policy !== undefined) {
    if (ch.type === 'dm') return res.status(400).json({ error: 'Tin nhắn trực tiếp không có quyền ghim riêng' });
    if (!['all', 'admins'].includes(b.pin_policy)) return res.status(400).json({ error: 'Quyền ghim không hợp lệ (all | admins)' });
  }
  db.prepare('UPDATE channels SET name = ?, description = ?, visibility = ?, slow_mode_seconds = ?, pin_policy = ? WHERE id = ?')
    .run(
      b.name?.trim() || ch.name,
      b.description !== undefined ? b.description : ch.description,
      b.visibility ?? ch.visibility,
      b.slow_mode_seconds !== undefined ? Number(b.slow_mode_seconds) : ch.slow_mode_seconds || 0,
      b.pin_policy ?? (ch.pin_policy || 'all'),
      ch.id,
    );
  if ((b.slow_mode_seconds !== undefined && Number(b.slow_mode_seconds) !== (ch.slow_mode_seconds || 0)) || (b.pin_policy !== undefined && b.pin_policy !== (ch.pin_policy || 'all'))) {
    writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id, action: 'channel.moderation', target_type: 'channel', target_id: ch.id, detail: { slow_mode_seconds: b.slow_mode_seconds, pin_policy: b.pin_policy } });
  }
  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  broadcast('channel:updated', updated, null, { orgId: updated?.org_id || getUserOrgId(req) });
  res.json(updated);
});

app.use('/api', createChannelInvitesRouter({ db, broadcast, insertSystemMessage, loadChannelInReach, channelRoleOf, isOrgAdminForChannel, isOrgMemberUser }));

// Server-side pinned list, so older pins show even when they aren't loaded in the chat.
app.get('/api/channels/:id/pins', requireAuth, (req, res) => {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!ch || !canAccessChannel(ch, req.user)) return res.status(403).json({ error: 'Không có quyền truy cập nhóm này' });
  const rows = db.prepare(
    'SELECT rowid, * FROM messages WHERE channel_id = ? AND COALESCE(is_pinned, 0) = 1 AND COALESCE(recalled, 0) = 0 ORDER BY created_at DESC LIMIT 100',
  ).all(ch.id);
  res.json(rows.map((r) => enrichMessageForUser(r, req.user.id)));
});

app.get('/api/channels/:id/members', requireAuth, (req, res) => {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!ch || !canAccessChannel(ch, req.user)) return res.status(403).json({ error: 'Không có quyền truy cập nhóm này' });
  const rows = db.prepare(
    `SELECT cm.user_id, cm.member_role, cm.muted, cm.pinned_chat, cm.joined_at, u.name, u.email, u.role, u.role_key, u.avatar_initials, u.avatar_color
     FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ? ORDER BY cm.joined_at ASC`,
  ).all(ch.id);
  res.json(rows);
});

app.post('/api/channels/:id/members', requireAuth, (req, res) => {
  const ch = loadChannelInReach(req, req.params.id);
  if (!ch) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
  if (!canAccessChannel(ch, req.user) && !isOrgAdminForChannel(req, ch)) {
    return res.status(403).json({ error: 'Bạn không phải thành viên của nhóm này' });
  }
  if (req.user.role_key === 'guest') {
    return res.status(403).json({ error: 'Tài khoản Guest không thể thêm thành viên' });
  }
  // A DM is between its people: adding someone would hand them the whole private history.
  if (ch.type === 'dm') {
    return res.status(400).json({ error: 'Không thể thêm người vào tin nhắn trực tiếp. Hãy tạo nhóm mới.' });
  }
  const chOrgId = ch.org_id || 'org-ekotech';
  const userIds = Array.isArray(req.body?.user_ids) ? req.body.user_ids : [];
  if (userIds.length === 0) return res.status(400).json({ error: 'Chọn ít nhất 1 nhân sự để thêm vào nhóm' });

  const now = new Date().toISOString();
  const insMem = db.prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)');
  const addedNames = [];
  for (const uid of userIds) {
    const u = db.prepare('SELECT id, name FROM users WHERE id = ?').get(uid);
    if (!u) continue;
    if (!isOrgMemberUser(chOrgId, u.id)) continue; // only people in this company
    const exists = db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, uid);
    if (!exists) {
      insMem.run(ch.id, uid, 'member', 0, 0, now);
      addedNames.push(u.name);
    }
  }
  if (addedNames.length > 0) {
    insertSystemMessage(ch.id, `${req.user.name} đã thêm ${addedNames.join(', ')} vào nhóm`);
    writeAudit(db, { actor_id: req.user.id, org_id: chOrgId, action: 'channel.members_add', target_type: 'channel', target_id: ch.id, detail: { added: addedNames } });
  }
  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  broadcast('channel:updated', updated, null, { orgId: updated?.org_id || getUserOrgId(req) });
  res.json(updated);
});

app.patch('/api/channels/:id/members/:userId', requireAuth, (req, res) => {
  const ch = loadChannelInReach(req, req.params.id);
  if (!ch) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
  const targetId = req.params.userId;
  const orgId = getUserOrgId(req);
  const b = req.body || {};
  const wantsSelfPrefs =
    targetId === req.user.id &&
    (b.muted !== undefined ||
      b.pinned_chat !== undefined ||
      b.notification_mode !== undefined ||
      b.mute_minutes !== undefined ||
      b.archived !== undefined);
  // Saving your own preferences may join a channel you can already open (a public
  // channel), never a private group or someone else's DM.
  if (wantsSelfPrefs && !canAccessChannel(ch, req.user)) {
    return res.status(403).json({ error: 'Bạn không có quyền truy cập nhóm này' });
  }

  // Self preferences (notification_mode / mute / pin chat)
  if (wantsSelfPrefs) {
    const existing = db.prepare('SELECT * FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, targetId);
    let nextMode = existing?.notification_mode || (existing?.muted ? 'mute' : 'all');
    if (b.notification_mode !== undefined) {
      const m = String(b.notification_mode).trim();
      if (!VALID_NOTIFICATION_MODES.has(m)) {
        return res.status(400).json({ error: 'Chế độ thông báo không hợp lệ (all | mentions | mute)' });
      }
      nextMode = m;
    } else if (b.muted !== undefined) {
      nextMode = b.muted ? 'mute' : 'all';
    }
    // mute_minutes: mute for a while (1 hour, 8 hours, a day...), then come back on by itself.
    let nextMutedUntil = null;
    if (b.mute_minutes !== undefined && b.mute_minutes !== null) {
      const minutes = Number(b.mute_minutes);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60 * 24 * 30) {
        return res.status(400).json({ error: 'Thời gian tắt thông báo không hợp lệ (1 phút tới 30 ngày)' });
      }
      nextMode = 'mute';
      nextMutedUntil = new Date(Date.now() + Math.round(minutes) * 60_000).toISOString();
    } else if (b.notification_mode === undefined && b.muted === undefined && existing?.notification_mode === 'mute') {
      nextMutedUntil = existing.muted_until || null;
    }
    const nextMuted = nextMode === 'mute' ? 1 : 0;
    // Archiving tucks a chat away from the main list; it comes back by itself when a new
    // message arrives, unless the chat is muted.
    const nextArchivedAt =
      b.archived !== undefined ? (b.archived ? new Date().toISOString() : null) : existing?.archived_at || null;
    if (!existing) {
      db.prepare('INSERT INTO channel_members (channel_id,user_id,member_role,muted,notification_mode,muted_until,pinned_chat,archived_at,joined_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(ch.id, targetId, 'member', nextMuted, nextMode, nextMutedUntil, b.pinned_chat ? 1 : 0, nextArchivedAt, new Date().toISOString());
    } else {
      db.prepare('UPDATE channel_members SET muted = ?, notification_mode = ?, muted_until = ?, pinned_chat = ?, archived_at = ? WHERE channel_id = ? AND user_id = ?')
        .run(
          nextMuted,
          nextMode,
          nextMutedUntil,
          b.pinned_chat !== undefined ? (b.pinned_chat ? 1 : 0) : existing.pinned_chat,
          nextArchivedAt,
          ch.id,
          targetId,
        );
    }
  }

  // Role update. Owners and company admins set any role; group admins may only
  // move plain members to admin and back. Nobody can leave a group without an owner.
  if (b.member_role) {
    const nextRole = String(b.member_role);
    if (!CHANNEL_MEMBER_ROLES.has(nextRole)) {
      return res.status(400).json({ error: 'Vai trò không hợp lệ (owner | admin | member)' });
    }
    if (ch.type === 'dm') return res.status(400).json({ error: 'Tin nhắn trực tiếp không có phân quyền' });
    const myRole = channelRoleOf(ch.id, req.user.id);
    const orgAdmin = isOrgAdminForChannel(req, ch);
    if (!orgAdmin && !['owner', 'admin'].includes(myRole)) {
      return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc Admin mới được phân quyền thành viên' });
    }
    const targetRole = channelRoleOf(ch.id, targetId);
    if (!targetRole) return res.status(404).json({ error: 'Người này không ở trong nhóm' });
    const isOwnerLevel = orgAdmin || myRole === 'owner';
    if (!isOwnerLevel && (targetRole !== 'member' && targetRole !== 'admin' || nextRole === 'owner' || (targetRole === 'admin' && targetId !== req.user.id))) {
      return res.status(403).json({ error: 'Chỉ trưởng nhóm mới đổi được quyền của trưởng nhóm hoặc quản trị viên khác' });
    }
    if (targetRole === 'owner' && nextRole !== 'owner') {
      const owners = db.prepare("SELECT COUNT(*) AS n FROM channel_members WHERE channel_id = ? AND member_role = 'owner'").get(ch.id).n;
      if (owners <= 1) return res.status(400).json({ error: 'Nhóm cần ít nhất một trưởng nhóm. Hãy chuyển quyền trưởng nhóm cho người khác trước.' });
    }
    db.prepare('UPDATE channel_members SET member_role = ? WHERE channel_id = ? AND user_id = ?').run(nextRole, ch.id, targetId);
    writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id || orgId, action: 'channel.member_role', target_type: 'channel', target_id: ch.id, detail: { user_id: targetId, from: targetRole, to: nextRole } });
    const targetUser = db.prepare('SELECT name FROM users WHERE id = ?').get(targetId);
    insertSystemMessage(ch.id, `${req.user.name} đã đổi quyền ${targetUser?.name || targetId} thành ${nextRole}`);
  }

  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  broadcast('channel:updated', updated, null, { orgId: updated?.org_id || orgId });
  res.json(updated);
});

app.patch('/api/channels/:id/notification-mode', requireAuth, (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const ch = access.channel;
  const mode = String(req.body?.notification_mode || '').trim();
  if (!VALID_NOTIFICATION_MODES.has(mode)) {
    return res.status(400).json({ error: 'Chế độ thông báo không hợp lệ (all | mentions | mute)' });
  }
  const mutedVal = mode === 'mute' ? 1 : 0;
  const existing = db.prepare('SELECT * FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, req.user.id);
  if (!existing) {
    db.prepare('INSERT INTO channel_members (channel_id,user_id,member_role,muted,notification_mode,pinned_chat,joined_at) VALUES (?,?,?,?,?,?,?)')
      .run(ch.id, req.user.id, 'member', mutedVal, mode, 0, new Date().toISOString());
  } else {
    db.prepare('UPDATE channel_members SET muted = ?, notification_mode = ? WHERE channel_id = ? AND user_id = ?')
      .run(mutedVal, mode, ch.id, req.user.id);
  }
  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  res.json(updated);
});

app.delete('/api/channels/:id/members/:userId', requireAuth, (req, res) => {
  const ch = loadChannelInReach(req, req.params.id);
  if (!ch) return res.status(404).json({ error: 'Không tìm thấy nhóm' });
  const targetId = req.params.userId;
  const myRole = channelRoleOf(ch.id, req.user.id);
  const targetRole = channelRoleOf(ch.id, targetId);
  if (!targetRole) return res.status(404).json({ error: 'Người này không ở trong nhóm' });
  const orgAdmin = isOrgAdminForChannel(req, ch);

  if (targetId !== req.user.id) {
    if (ch.type === 'dm') return res.status(400).json({ error: 'Không thể mời người khác ra khỏi tin nhắn trực tiếp' });
    if (!orgAdmin && !['owner', 'admin'].includes(myRole)) {
      return res.status(403).json({ error: 'Chỉ trưởng nhóm hoặc Admin mới có quyền mời thành viên ra khỏi nhóm' });
    }
    // Group admins remove plain members; only the owner (or a company admin) removes admins and owners.
    if (!orgAdmin && myRole !== 'owner' && targetRole !== 'member') {
      return res.status(403).json({ error: 'Chỉ trưởng nhóm mới mời được quản trị viên hoặc trưởng nhóm khác ra khỏi nhóm' });
    }
  }
  if (targetRole === 'owner' && ch.type !== 'dm') {
    const owners = db.prepare("SELECT COUNT(*) AS n FROM channel_members WHERE channel_id = ? AND member_role = 'owner'").get(ch.id).n;
    const others = db.prepare('SELECT COUNT(*) AS n FROM channel_members WHERE channel_id = ? AND user_id != ?').get(ch.id, targetId).n;
    if (owners <= 1 && others > 0) {
      return res.status(400).json({ error: 'Nhóm cần ít nhất một trưởng nhóm. Hãy chuyển quyền trưởng nhóm cho người khác trước khi rời.' });
    }
  }

  const targetUser = db.prepare('SELECT name FROM users WHERE id = ?').get(targetId);
  db.prepare('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?').run(ch.id, targetId);
  insertSystemMessage(ch.id, targetId === req.user.id ? `${req.user.name} đã rời khỏi nhóm` : `${req.user.name} đã mời ${targetUser?.name || targetId} ra khỏi nhóm`);
  writeAudit(db, { actor_id: req.user.id, org_id: ch.org_id || getUserOrgId(req), action: 'channel.member_remove', target_type: 'channel', target_id: ch.id, detail: { removed_user: targetId } });

  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  broadcast('channel:updated', updated, null, { orgId: updated?.org_id || getUserOrgId(req), alsoUserIds: [targetId] });
  res.json(updated);
});

function markChannelReadForUser(req, res) {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const ch = access.channel;
  const now = new Date().toISOString();
  const latestMsg = db
    .prepare('SELECT rowid, id, created_at FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY rowid DESC LIMIT 1')
    .get(ch.id);
  const existingCr = db
    .prepare('SELECT last_read_message_id, last_read_at, last_read_rowid FROM channel_reads WHERE user_id = ? AND channel_id = ?')
    .get(req.user.id, ch.id);

  const prevRowid = Number(existingCr?.last_read_rowid || 0);
  const targetRowid = Math.max(prevRowid, Number(latestMsg?.rowid || 0));
  const lastReadMessageId =
    Number(latestMsg?.rowid || 0) >= prevRowid
      ? latestMsg?.id || existingCr?.last_read_message_id || null
      : existingCr?.last_read_message_id || null;
  const lastReadAt = latestMsg?.created_at || now;

  db.prepare(
    `INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, last_read_rowid)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, channel_id) DO UPDATE SET
       last_read_message_id = COALESCE(excluded.last_read_message_id, channel_reads.last_read_message_id),
       last_read_at = excluded.last_read_at,
       last_read_rowid = MAX(channel_reads.last_read_rowid, excluded.last_read_rowid)`,
  ).run(req.user.id, ch.id, lastReadMessageId, lastReadAt, targetRowid);

  // Reading the chat also clears its chat and mention notifications, so the bell doesn't keep
  // counting what the person has just read.
  const clearedNotes = db
    .prepare(
      `SELECT id FROM notifications
       WHERE user_id = ? AND target_id = ? AND type IN ('chat', 'mention') AND is_read = 0`,
    )
    .all(req.user.id, ch.id)
    .map((r) => r.id);
  if (clearedNotes.length) {
    db.prepare(
      `UPDATE notifications SET is_read = 1
       WHERE user_id = ? AND target_id = ? AND type IN ('chat', 'mention') AND is_read = 0`,
    ).run(req.user.id, ch.id);
    sendToUser(req.user.id, 'notifications:read', { ids: clearedNotes });
  }

  // Per-message read receipt ONLY for visible message IDs supplied by client (avoid bulk inserting entire channel)
  let newlyMarked = 0;
  const requestedIds = Array.isArray(req.body?.message_ids)
    ? [...new Set(req.body.message_ids.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 100)
    : [];
  if (requestedIds.length > 0) {
    const chkMsg = db.prepare('SELECT id FROM messages WHERE id = ? AND channel_id = ?');
    const insRead = db.prepare('INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) VALUES (?,?,?)');
    for (const mid of requestedIds) {
      if (!chkMsg.get(mid, ch.id)) continue;
      const info = insRead.run(mid, req.user.id, now);
      if (info.changes > 0) newlyMarked += 1;
    }
  }

  broadcast(
    'channel:reads_updated',
    {
      channel_id: ch.id,
      user_id: req.user.id,
      last_read_message_id: lastReadMessageId,
      last_read_at: lastReadAt,
      message_ids: requestedIds,
    },
    null,
    { orgId: ch.org_id || getUserOrgId(req) },
  );
  return res.json({
    ok: true,
    count: newlyMarked,
    unread_count: 0,
    mention_count: 0,
    last_read_message_id: lastReadMessageId,
    last_read_at: lastReadAt,
  });
}

// Mark a chat unread again (like Telegram / Slack): from one message on, or just the newest
// message from someone else. Only moves this person's own read marker back.
app.post('/api/channels/:id/mark-unread', requireAuth, (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const ch = access.channel;
  const messageId = String(req.body?.message_id || '').trim();
  let from = null;
  if (messageId) {
    from = db
      .prepare('SELECT rowid, id FROM messages WHERE id = ? AND channel_id = ? AND thread_root_id IS NULL')
      .get(messageId, ch.id);
    if (!from) return res.status(404).json({ error: 'Không tìm thấy tin nhắn trong hội thoại này' });
  } else {
    from = db
      .prepare(
        `SELECT rowid, id FROM messages
         WHERE channel_id = ? AND thread_root_id IS NULL AND sender_id != ?
           AND COALESCE(recalled, 0) = 0 AND COALESCE(msg_type, 'user') != 'system'
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(ch.id, req.user.id);
    if (!from) return res.status(400).json({ error: 'Hội thoại chưa có tin nhắn nào để đánh dấu chưa đọc' });
  }
  const before = db
    .prepare('SELECT rowid, id, created_at FROM messages WHERE channel_id = ? AND thread_root_id IS NULL AND rowid < ? ORDER BY rowid DESC LIMIT 1')
    .get(ch.id, from.rowid);
  const targetRowid = Number(before?.rowid || 0);
  db.prepare(
    `INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, last_read_rowid)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, channel_id) DO UPDATE SET
       last_read_message_id = excluded.last_read_message_id,
       last_read_at = excluded.last_read_at,
       last_read_rowid = excluded.last_read_rowid`,
  ).run(req.user.id, ch.id, before?.id || null, before?.created_at || null, targetRowid);
  const updated = enrichChannelForUser(db.prepare('SELECT * FROM channels WHERE id = ?').get(ch.id), req.user.id);
  sendToUser(req.user.id, 'channel:unread_marked', {
    channel_id: ch.id,
    unread_count: updated?.unread_count || 0,
    mention_count: updated?.mention_count || 0,
    last_read_message_id: before?.id || null,
  });
  res.json({
    ok: true,
    channel_id: ch.id,
    unread_count: updated?.unread_count || 0,
    mention_count: updated?.mention_count || 0,
    last_read_message_id: before?.id || null,
  });
});

app.post('/api/channels/mark-all-read', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const now = new Date().toISOString();
  const orgChannels = db
    .prepare("SELECT * FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ?")
    .all(orgId)
    .filter((ch) => canAccessChannel(ch, req.user));

  const latestStmt = db.prepare('SELECT rowid, id FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY rowid DESC LIMIT 1');
  const upsertCr = db.prepare(
    `INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, last_read_rowid)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, channel_id) DO UPDATE SET
       last_read_message_id = COALESCE(excluded.last_read_message_id, channel_reads.last_read_message_id),
       last_read_at = excluded.last_read_at,
       last_read_rowid = MAX(channel_reads.last_read_rowid, excluded.last_read_rowid)`,
  );
  const upsertTr = db.prepare(
    `INSERT INTO thread_reads (user_id, thread_root_id, channel_id, last_read_at, last_read_rowid)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, thread_root_id) DO UPDATE SET
       last_read_at = excluded.last_read_at,
       last_read_rowid = MAX(thread_reads.last_read_rowid, excluded.last_read_rowid)`,
  );
  const threadLatestStmt = db.prepare(
    `SELECT thread_root_id, MAX(rowid) as max_rowid
     FROM messages
     WHERE channel_id = ? AND thread_root_id IS NOT NULL
     GROUP BY thread_root_id`,
  );

  let channelsCleared = 0;
  for (const ch of orgChannels) {
    const latest = latestStmt.get(ch.id);
    upsertCr.run(req.user.id, ch.id, latest?.id || null, now, Number(latest?.rowid || 0));
    for (const tr of threadLatestStmt.all(ch.id)) {
      upsertTr.run(req.user.id, tr.thread_root_id, ch.id, now, Number(tr.max_rowid || 0));
    }
    channelsCleared += 1;
  }
  broadcast('channel:reads_updated', { org_id: orgId, user_id: req.user.id }, null, { orgId });
  res.json({ ok: true, count: channelsCleared, channels_cleared: channelsCleared });
});

app.post('/api/channels/:id/read', requireAuth, markChannelReadForUser);

app.post('/api/channels/:id/mark-read', requireAuth, markChannelReadForUser);

app.post('/api/messages/:id/thread/read', requireAuth, (req, res) => {
  const rootRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  if (!rootRow) return res.status(404).json({ error: 'Không tìm thấy tin nhắn gốc' });
  const access = requireChannelAccess(db, req.user, rootRow.channel_id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const latestReply = db
    .prepare('SELECT MAX(rowid) as max_rowid FROM messages WHERE thread_root_id = ?')
    .get(rootRow.id);
  const maxRowid = Number(latestReply?.max_rowid || rootRow.rowid || 0);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO thread_reads (user_id, thread_root_id, channel_id, last_read_at, last_read_rowid)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, thread_root_id) DO UPDATE SET
       last_read_at = excluded.last_read_at,
       last_read_rowid = MAX(thread_reads.last_read_rowid, excluded.last_read_rowid)`,
  ).run(req.user.id, rootRow.id, rootRow.channel_id, now, maxRowid);
  res.json({ ok: true, thread_root_id: rootRow.id, channel_id: rootRow.channel_id, thread_unread_count: 0 });
});

// Synced per-user, per-channel message drafts
app.get('/api/channels/drafts', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const rows = db
    .prepare(
      `SELECT d.channel_id, d.content, d.reply_to_id, d.updated_at
       FROM message_drafts d
       JOIN channels c ON c.id = d.channel_id
       WHERE d.user_id = ? AND COALESCE(c.org_id, 'org-ekotech') = ? AND trim(d.content) != ''
       ORDER BY d.updated_at DESC`,
    )
    .all(req.user.id, orgId);
  res.json(rows);
});

app.get('/api/channels/:id/draft', requireAuth, (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const row = db
    .prepare('SELECT channel_id, content, reply_to_id, updated_at FROM message_drafts WHERE user_id = ? AND channel_id = ?')
    .get(req.user.id, access.channel.id);
  res.json(row || { channel_id: access.channel.id, content: '', reply_to_id: null, updated_at: null });
});

app.put('/api/channels/:id/draft', requireAuth, (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const orgId = access.channel.org_id || getUserOrgId(req);
  const content = String(req.body?.content ?? '').slice(0, 10000);
  const replyToId = req.body?.reply_to_id ? String(req.body.reply_to_id) : null;
  const now = new Date().toISOString();
  if (!content.trim()) {
    db.prepare('DELETE FROM message_drafts WHERE user_id = ? AND channel_id = ?').run(req.user.id, access.channel.id);
    const cleared = { channel_id: access.channel.id, content: '', reply_to_id: null, updated_at: now };
    sendToUser(req.user.id, 'draft:updated', cleared);
    return res.json(cleared);
  }
  db.prepare(
    `INSERT INTO message_drafts (user_id, channel_id, org_id, content, reply_to_id, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(user_id, channel_id) DO UPDATE SET
       content = excluded.content,
       reply_to_id = excluded.reply_to_id,
       updated_at = excluded.updated_at`,
  ).run(req.user.id, access.channel.id, orgId, content, replyToId, now);
  const saved = { channel_id: access.channel.id, content, reply_to_id: replyToId, updated_at: now };
  sendToUser(req.user.id, 'draft:updated', saved);
  res.json(saved);
});

app.get('/api/channels/:id/messages', requireAuth, (req, res) => {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!ch) return res.status(404).json({ error: 'Không tìm thấy kênh' });
  if (!canAccessChannel(ch, req.user)) {
    return res.status(403).json({ error: 'Bạn không có quyền xem kênh hoặc nhóm kín này' });
  }
  const { q, filter, type, sender_id, date_from, date_to, before, limit, offset } = req.query;
  const parsedLimit = limit !== undefined && limit !== '' ? Math.max(1, Math.min(200, Number(limit) || 50)) : 0;
  const parsedOffset = Math.max(0, Number(offset) || 0);
  const rawQ = String(q || '').trim();
  const activeType = String(type || (['files', 'images', 'links', 'file', 'image', 'link'].includes(String(filter || '')) ? filter : '') || '').trim();
  const hasFilters = Boolean(
    rawQ ||
      (filter && filter !== 'all') ||
      activeType ||
      (sender_id && String(sender_id).trim()) ||
      (date_from && String(date_from).trim()) ||
      (date_to && String(date_to).trim()),
  );

  if (parsedLimit > 0 && !hasFilters) {
    const beforeCursor = before && String(before).trim() ? String(before).trim() : null;
    const rawRows = beforeCursor
      ? db
          .prepare('SELECT rowid, * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL AND created_at < ? ORDER BY created_at DESC LIMIT ?')
          .all(req.params.id, beforeCursor, parsedLimit + 1)
      : db
          .prepare('SELECT rowid, * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at DESC LIMIT ?')
          .all(req.params.id, parsedLimit + 1);
    const hasMore = rawRows.length > parsedLimit;
    const pageRows = (hasMore ? rawRows.slice(0, parsedLimit) : rawRows).reverse();
    const list = pageRows.map((r) => enrichMessageForUser(r, req.user.id));
    res.setHeader('X-Has-More', hasMore ? 'true' : 'false');
    res.setHeader('X-Next-Cursor', hasMore && pageRows[0]?.created_at ? pageRows[0].created_at : '');
    return res.json(list);
  }

  if (hasFilters) {
    const clauses = ['m.channel_id = ?', 'm.thread_root_id IS NULL'];
    const params = [ch.id];
    let joinFts = '';

    const matchExpr = rawQ ? buildFtsMatchQuery(foldVietnameseText(rawQ)) : '';
    // With field encryption the index only holds ciphertext: match on decrypted text instead.
    const decryptScan = Boolean(rawQ) && fieldEncryptionOn();
    if (rawQ) {
      clauses.push('COALESCE(m.recalled, 0) = 0');
      if (decryptScan) {
        // text filter applied after decryption below
      } else if (matchExpr) {
        joinFts = 'JOIN messages_fts f ON f.id = m.id';
        clauses.push('f.channel_id = ?');
        clauses.push('messages_fts MATCH ?');
        params.push(ch.id, matchExpr);
      } else {
        clauses.push('lower(m.content) LIKE ?');
        params.push(`%${rawQ.toLowerCase()}%`);
      }
    }

    if (sender_id && String(sender_id).trim()) {
      clauses.push('m.sender_id = ?');
      params.push(String(sender_id).trim());
    }
    if (date_from && String(date_from).trim()) {
      const df = String(date_from).trim();
      const isoFrom = /^\d{4}-\d{2}-\d{2}$/.test(df) ? new Date(`${df}T00:00:00+07:00`).toISOString() : df;
      clauses.push('m.created_at >= ?');
      params.push(isoFrom);
    }
    if (date_to && String(date_to).trim()) {
      const dt = String(date_to).trim();
      const isoTo = /^\d{4}-\d{2}-\d{2}$/.test(dt) ? new Date(`${dt}T23:59:59.999+07:00`).toISOString() : dt;
      clauses.push('m.created_at <= ?');
      params.push(isoTo);
    }

    if (filter === 'pinned') clauses.push('COALESCE(m.is_pinned, 0) = 1');
    else if (filter === 'urgent') clauses.push('COALESCE(m.is_urgent, 0) = 1');
    else if (filter === 'mentions') {
      clauses.push("(m.mentions_json LIKE ? OR m.mentions_json LIKE '%\"all\"%')");
      params.push(`%"${req.user.id}"%`);
    }

    if (activeType === 'file' || activeType === 'files') {
      clauses.push("((m.attachments_json IS NOT NULL AND m.attachments_json != '[]') OR (m.cloud_files_json IS NOT NULL AND m.cloud_files_json != '[]'))");
    } else if (activeType === 'image' || activeType === 'images') {
      clauses.push("(lower(m.attachments_json) LIKE '%\"image/%' OR lower(m.cloud_files_json) LIKE '%\"image/%')");
    } else if (activeType === 'link' || activeType === 'links') {
      clauses.push("(lower(m.content) LIKE '%http://%' OR lower(m.content) LIKE '%https://%')");
    }

    const whereSql = clauses.join(' AND ');
    if (decryptScan) {
      const scanned = db
        .prepare(`SELECT m.rowid, m.* FROM messages m WHERE ${whereSql} ORDER BY m.created_at DESC LIMIT ?`)
        .all(...params, CHANNEL_SCAN_CAP);
      const matches = filterRowsByDecryptedText(db, scanned, rawQ, () => ch.org_id || 'org-ekotech');
      const effectiveLimit = parsedLimit > 0 ? parsedLimit : 100;
      const pageRows = matches.slice(parsedOffset, parsedOffset + effectiveLimit);
      const hasMore = matches.length > parsedOffset + effectiveLimit;
      const list = pageRows.map(({ _plain, ...r }) => enrichMessageForUser(r, req.user.id));
      res.setHeader('X-Total-Count', String(matches.length));
      res.setHeader('X-Has-More', hasMore ? 'true' : 'false');
      res.setHeader('X-Next-Cursor', hasMore && pageRows[pageRows.length - 1]?.created_at ? pageRows[pageRows.length - 1].created_at : '');
      // Only the newest CHANNEL_SCAN_CAP messages were searched.
      res.setHeader('X-Search-Scan-Capped', scanned.length >= CHANNEL_SCAN_CAP ? 'true' : 'false');
      return res.json(list);
    }
    const totalCount =
      db.prepare(`SELECT COUNT(*) as c FROM messages m ${joinFts} WHERE ${whereSql}`).get(...params)?.c || 0;

    let sql = `SELECT m.rowid, m.* FROM messages m ${joinFts} WHERE ${whereSql} ORDER BY m.created_at DESC`;
    const queryParams = [...params];
    const effectiveLimit = parsedLimit > 0 ? parsedLimit : 100;
    sql += ' LIMIT ? OFFSET ?';
    queryParams.push(effectiveLimit + 1, parsedOffset);

    const rawRows = db.prepare(sql).all(...queryParams);
    const hasMore = rawRows.length > effectiveLimit;
    const pageRows = hasMore ? rawRows.slice(0, effectiveLimit) : rawRows;
    const list = pageRows.map((r) => enrichMessageForUser(r, req.user.id));

    res.setHeader('X-Total-Count', String(totalCount));
    res.setHeader('X-Has-More', hasMore ? 'true' : 'false');
    res.setHeader('X-Next-Cursor', hasMore && pageRows[pageRows.length - 1]?.created_at ? pageRows[pageRows.length - 1].created_at : '');
    return res.json(list);
  }

  // No limit given: return the newest messages, capped so one request can't pull a whole
  // channel's history (that took ~20 s for a 3,000-message channel). Older ones page with ?before.
  const UNPAGED_CAP = 1000;
  const newestFirst = db
    .prepare('SELECT rowid, * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at DESC LIMIT ?')
    .all(req.params.id, UNPAGED_CAP + 1);
  const capped = newestFirst.length > UNPAGED_CAP;
  const rows = (capped ? newestFirst.slice(0, UNPAGED_CAP) : newestFirst).reverse();
  const list = rows.map((r) => enrichMessageForUser(r, req.user.id));
  const totalCount = capped
    ? db.prepare('SELECT COUNT(*) AS c FROM messages WHERE channel_id = ? AND thread_root_id IS NULL').get(req.params.id)?.c || list.length
    : list.length;
  res.setHeader('X-Total-Count', String(totalCount));
  res.setHeader('X-Has-More', capped ? 'true' : 'false');
  res.setHeader('X-Next-Cursor', capped && rows[0]?.created_at ? rows[0].created_at : '');
  res.json(list);
});

app.get('/api/messages/:id/thread', requireAuth, (req, res) => {
  const rootRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  if (!rootRow) return res.status(404).json({ error: 'Không tìm thấy tin nhắn gốc' });
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(rootRow.channel_id);
  if (!canAccessChannel(ch, req.user)) return res.status(403).json({ error: 'Không có quyền truy cập' });
  const replies = db.prepare('SELECT rowid, * FROM messages WHERE thread_root_id = ? ORDER BY created_at ASC').all(rootRow.id)
    .map((r) => enrichMessageForUser(r, req.user.id));
  res.json({ root: enrichMessageForUser(rootRow, req.user.id), replies, following: isFollowingThread(rootRow, req.user.id) });
});

// Whether replies in this thread notify the person: those who wrote in it do, unless they
// stopped following; anyone else does once they follow it.
function isFollowingThread(rootRow, userId) {
  const f = db.prepare('SELECT following FROM thread_follows WHERE thread_root_id = ? AND user_id = ?').get(rootRow.id, userId);
  if (f) return Boolean(f.following);
  if (rootRow.sender_id === userId) return true;
  return Boolean(db.prepare('SELECT 1 FROM messages WHERE thread_root_id = ? AND sender_id = ? LIMIT 1').get(rootRow.id, userId));
}

app.post('/api/messages/:id/thread-follow', requireAuth, (req, res) => {
  const rootRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!rootRow || rootRow.thread_root_id) return res.status(404).json({ error: 'Không tìm thấy tin nhắn gốc' });
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(rootRow.channel_id);
  if (!ch || !canAccessChannel(ch, req.user)) return res.status(404).json({ error: 'Không tìm thấy tin nhắn gốc' });
  if (typeof req.body?.follow !== 'boolean') return res.status(400).json({ error: 'Thiếu lựa chọn theo dõi', code: 'INVALID_FOLLOW' });
  db.prepare(
    `INSERT INTO thread_follows (thread_root_id, user_id, following, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(thread_root_id, user_id) DO UPDATE SET following = excluded.following, updated_at = excluded.updated_at`,
  ).run(rootRow.id, req.user.id, req.body.follow ? 1 : 0, new Date().toISOString());
  res.json({ ok: true, following: req.body.follow });
});

// Long enough for a detailed update, short enough that one message can't bloat every chat load.
const MAX_MESSAGE_CHARS = 10_000;
function messageTooLong(res, text) {
  if (String(text || '').length <= MAX_MESSAGE_CHARS) return false;
  res.status(413).json({
    error: `Tin nhắn quá dài (tối đa ${MAX_MESSAGE_CHARS.toLocaleString('vi-VN')} ký tự). Hãy chia nhỏ hoặc gửi dưới dạng tài liệu.`,
    code: 'MESSAGE_TOO_LONG',
    max_chars: MAX_MESSAGE_CHARS,
  });
  return true;
}

// Besides a chat's own slow mode, one account can send at most MESSAGE_RATE_MAX messages per
// MESSAGE_RATE_WINDOW_MS across all chats (admins too), so a script cannot flood the server.
const messageSendLimiter = createSendRateLimiter({
  max: Number(process.env.EKOFLOW_MESSAGE_RATE_MAX) || 20,
  windowMs: Number(process.env.EKOFLOW_MESSAGE_RATE_WINDOW_MS) || 10_000,
});

app.post('/api/channels/:id/messages', requirePermission(db, 'chat:write'), async (req, res) => {
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Không tìm thấy kênh' });
  if (!canAccessChannel(channel, req.user)) {
    return res.status(403).json({ error: 'Bạn không có quyền nhắn trong nhóm này' });
  }
  if (channel.org_id === PERSONAL_CHANNEL_ORG) {
    const peer = db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id != ?').get(channel.id, req.user.id)?.user_id;
    if (!peer || isBlockedEither(db, req.user.id, peer) || !areContacts(db, req.user.id, peer)) {
      return res.status(403).json({ error: 'Không thể gửi tin nhắn cho người này', code: 'DM_NOT_CONNECTED' });
    }
  }
  const {
    content = '',
    reply_to_id = null,
    thread_root_id = null,
    is_urgent = false,
    mentions = [],
    cloud_files = [],
    card_type = null,
    card_payload = null,
    attachments = [],
    topic_id = null,
    is_silent = false,
  } = req.body || {};
  if (typeof content !== 'string') return res.status(400).json({ error: 'Nội dung tin nhắn không hợp lệ' });
  if (messageTooLong(res, content)) return;
  const cloudRefs = resolveCloudFileRefs(db, { user: req.user, orgId: getUserOrgId(req), refs: cloud_files });
  if (!cloudRefs.ok) return sendCloudRefError(res, cloudRefs);

  if (!content.trim() && !card_type && (!attachments || attachments.length === 0) && cloudRefs.refs.length === 0) {
    return res.status(400).json({ error: 'Nội dung tin nhắn trống' });
  }

  const channelMode = channel.channel_mode || 'standard';
  if (channelMode === 'announcement' && !thread_root_id && !hasPermission(db, req.user, '*')) {
    const memberRole = db.prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?').get(channel.id, req.user.id)?.member_role;
    if (!['owner', 'admin'].includes(memberRole)) {
      return res.status(403).json({ error: 'Kênh thông báo: chỉ quản trị kênh mới được đăng bài, bạn có thể trả lời trong luồng' });
    }
  }
  {
    const block = channelPostBlock({ ...channel, channel_mode: 'standard' }, req.user);
    if (block && block.code === 'SLOW_MODE') {
      res.set('Retry-After', String(block.retry_after));
      return res.status(429).json(block);
    }
  }
  {
    const wait = messageSendLimiter.hit(req.user.id);
    if (wait) {
      res.set('Retry-After', String(wait));
      return res.status(429).json({
        error: `Bạn đang gửi tin quá nhanh, thử lại sau ${wait} giây`,
        code: 'MESSAGE_RATE_LIMIT',
        retry_after: wait,
      });
    }
  }
  let resolvedTopicId = null;
  if (topic_id) {
    const topic = db.prepare('SELECT * FROM channel_topics WHERE id = ? AND channel_id = ?').get(topic_id, channel.id);
    if (!topic) return res.status(400).json({ error: 'Chủ đề không tồn tại trong kênh này' });
    if (topic.is_closed) return res.status(403).json({ error: 'Chủ đề đã đóng, không thể gửi thêm tin nhắn' });
    resolvedTopicId = topic.id;
  }

  const { mentionIds, broadMentionBlocked } = resolveMessageMentions(channel, req.user.id, content, mentions);

  const id = `msg-${uuid().slice(0, 8)}`;
  const createdAt = new Date().toISOString();
  const msgOrgId = channel.org_id || 'org-ekotech';
  const storedContent = process.env.EKOFLOW_FIELD_ENCRYPTION === '1' && content
    ? encryptField(content, { db, orgId: msgOrgId, aad: `msg:${id}` })
    : content;
  db.prepare(
    `INSERT INTO messages (id,channel_id,sender_id,content,reply_to_id,thread_root_id,is_urgent,recalled,msg_type,card_type,card_payload_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,created_at,topic_id,is_silent)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    req.params.id,
    req.user.id,
    storedContent,
    reply_to_id,
    thread_root_id,
    is_urgent ? 1 : 0,
    0,
    'user',
    card_type,
    card_payload ? JSON.stringify(card_payload) : null,
    JSON.stringify(attachments || []),
    JSON.stringify(cloudRefs.refs),
    JSON.stringify(mentionIds),
    '{}',
    0,
    createdAt,
    resolvedTopicId,
    is_silent ? 1 : 0,
  );
  grantAttachmentsToChannel(req.user, attachments, req.params.id);

  const insertedRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(id);
  db.prepare('INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) VALUES (?,?,?)').run(id, req.user.id, createdAt);

  if (!thread_root_id && insertedRow?.rowid) {
    db.prepare(
      `INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, last_read_rowid)
       VALUES (?,?,?,?,?)
       ON CONFLICT(user_id, channel_id) DO UPDATE SET
         last_read_message_id = excluded.last_read_message_id,
         last_read_at = excluded.last_read_at,
         last_read_rowid = MAX(channel_reads.last_read_rowid, excluded.last_read_rowid)`,
    ).run(req.user.id, channel.id, id, createdAt, insertedRow.rowid);

    const deletedDraft = db.prepare('DELETE FROM message_drafts WHERE user_id = ? AND channel_id = ?').run(req.user.id, channel.id);
    if (deletedDraft.changes > 0) {
      sendToUser(req.user.id, 'draft:updated', { channel_id: channel.id, content: '', reply_to_id: null, updated_at: createdAt });
    }
  } else if (thread_root_id && insertedRow?.rowid) {
    db.prepare(
      `INSERT INTO thread_reads (user_id, thread_root_id, channel_id, last_read_at, last_read_rowid)
       VALUES (?,?,?,?,?)
       ON CONFLICT(user_id, thread_root_id) DO UPDATE SET
         last_read_at = excluded.last_read_at,
         last_read_rowid = MAX(thread_reads.last_read_rowid, excluded.last_read_rowid)`,
    ).run(req.user.id, thread_root_id, channel.id, createdAt, insertedRow.rowid);
  }

  const msg = enrichMessageForUser(insertedRow, req.user.id);
  const broadcastMsg = serializeMessageForBroadcast(insertedRow);
  broadcast('message:created', broadcastMsg, null, { orgId: msgOrgId });
  if (thread_root_id) {
    const rootRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(thread_root_id);
    if (rootRow) broadcast('message:updated', serializeMessageForBroadcast(rootRow), null, { orgId: msgOrgId });
  }

  // Writing in a thread you had stopped following follows it again.
  if (thread_root_id) {
    db.prepare('UPDATE thread_follows SET following = 1, updated_at = ? WHERE thread_root_id = ? AND user_id = ? AND following = 0').run(
      new Date().toISOString(),
      thread_root_id,
      req.user.id,
    );
  }

  // Push / In-app Notifications respecting channel notification_mode & user DND
  notifyMessageRecipients({
    channel,
    sender: req.user,
    content,
    mentions: mentionIds,
    isUrgent: Boolean(is_urgent),
    isSilent: Boolean(is_silent),
    orgId: msgOrgId,
    messageId: insertedRow.id,
    threadRootId: thread_root_id || null,
  });

  // Trigger @EkoBot if invoked
  if (!thread_root_id && shouldTriggerBot(channel, content)) {
    handleBotReply(db, { channelId: channel.id, user: req.user, content, broadcast }).catch(() => {});
  }

  res.status(201).json(broadMentionBlocked ? { ...msg, mention_all_blocked: true } : msg);
});

app.get('/api/messages/:id/history', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const chAccess = requireChannelAccess(db, req.user, existing.channel_id, canAccessChannel);
  if (!chAccess.ok) return res.status(chAccess.status).json({ error: chAccess.error });
  if (existing.recalled) {
    return res.json({ message_id: existing.id, recalled: true, current_content: 'Tin nhắn đã được thu hồi', edited_at: existing.edited_at, edits: [] });
  }
  const edits = db
    .prepare(
      `SELECT h.id, h.message_id, h.editor_id, u.name as editor_name, h.previous_content, h.new_content, h.edited_at
       FROM message_edit_history h
       LEFT JOIN users u ON u.id = h.editor_id
       WHERE h.message_id = ?
       ORDER BY h.edited_at DESC`,
    )
    .all(existing.id);
  const serialized = serializeMessage(existing);
  res.json({
    message_id: existing.id,
    recalled: false,
    current_content: serialized.content,
    edited_at: existing.edited_at,
    edits,
  });
});

const MAX_PINNED_PER_CHAT = 50;

app.patch('/api/messages/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const chAccess = requireChannelAccess(db, req.user, existing.channel_id, canAccessChannel);
  if (!chAccess.ok) return res.status(chAccess.status).json({ error: chAccess.error });
  const { content, is_pinned, mentions: editMentions } = req.body || {};
  if (content !== undefined && existing.recalled) {
    return res.status(400).json({ error: 'Không thể sửa tin nhắn đã thu hồi' });
  }
  if (content !== undefined && existing.sender_id !== req.user.id) {
    return res.status(403).json({ error: 'Chỉ người gửi mới có thể sửa nội dung tin nhắn' });
  }
  if (content !== undefined) {
    const { editMinutes } = getMessageWindows(db, chAccess.channel.org_id || getUserOrgId(req));
    if (!isWithinWindow(existing.created_at, editMinutes)) {
      return res.status(403).json({
        error: `Chỉ sửa được tin nhắn trong vòng ${describeWindow(editMinutes)} sau khi gửi`,
        code: 'EDIT_WINDOW_PASSED',
      });
    }
  }
  if (content !== undefined && messageTooLong(res, content)) return;
  if (content !== undefined && !String(content).trim()) {
    const hasFiles =
      parseJson(existing.attachments_json, []).length > 0 || parseJson(existing.cloud_files_json, []).length > 0;
    if (!hasFiles) return res.status(400).json({ error: 'Tin nhắn không được để trống. Muốn bỏ tin này thì hãy thu hồi hoặc xóa.' });
  }

  const orgId = chAccess.channel.org_id || getUserOrgId(req);
  const plainPrev = serializeMessage(existing).content;
  const now = new Date().toISOString();
  let nextStoredContent = existing.content;
  let editedAt = existing.edited_at;

  if (content !== undefined) {
    const plainNext = String(content);
    if (plainNext !== plainPrev) {
      db.prepare(
        'INSERT INTO message_edit_history (id, message_id, channel_id, editor_id, previous_content, new_content, edited_at) VALUES (?,?,?,?,?,?,?)',
      ).run(`eh-${uuid().slice(0, 8)}`, existing.id, existing.channel_id, req.user.id, plainPrev, plainNext, now);
    }
    nextStoredContent =
      process.env.EKOFLOW_FIELD_ENCRYPTION === '1' && plainNext
        ? encryptField(plainNext, { db, orgId, aad: `msg:${existing.id}` })
        : plainNext;
    editedAt = now;
  }

  const nextPinned = is_pinned !== undefined ? (is_pinned ? 1 : 0) : existing.is_pinned;
  if (nextPinned !== (existing.is_pinned ? 1 : 0)) {
    const pinCh = chAccess.channel;
    if (pinCh.type !== 'dm' && (pinCh.pin_policy || 'all') === 'admins' && !isChannelManager(req.user, pinCh)) {
      return res.status(403).json({ error: 'Nhóm này chỉ cho quản trị ghim hoặc bỏ ghim tin nhắn' });
    }
    if (existing.recalled && nextPinned) return res.status(400).json({ error: 'Không thể ghim tin nhắn đã thu hồi' });
    if (nextPinned) {
      const pinnedCount = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE channel_id = ? AND is_pinned = 1 AND COALESCE(recalled, 0) = 0').get(existing.channel_id)?.c || 0;
      if (pinnedCount >= MAX_PINNED_PER_CHAT) {
        return res.status(400).json({ error: `Mỗi cuộc trò chuyện ghim tối đa ${MAX_PINNED_PER_CHAT} tin. Hãy bỏ ghim bớt.`, code: 'PIN_LIMIT' });
      }
    }
  }
  const justPinned = nextPinned === 1 && !existing.is_pinned;
  db.prepare('UPDATE messages SET content = ?, is_pinned = ?, edited_at = ? WHERE id = ?').run(nextStoredContent, nextPinned, editedAt, req.params.id);
  if (justPinned && content === undefined) {
    // Everyone in the chat sees who pinned what, like Telegram's "X pinned a message".
    const snippet = String(plainPrev || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'một tệp';
    insertSystemMessage(existing.channel_id, `${req.user.name} đã ghim: "${snippet}${String(plainPrev || '').length > 60 ? '…' : ''}"`);
  }
  // An edit that names someone new tells that person, like a fresh mention. Broad mentions
  // (@all, @here) added by an edit stay quiet so an edit can't re-ping a whole group.
  if (content !== undefined && String(content) !== plainPrev && chAccess.channel.type !== 'dm') {
    const prevMentions = new Set(parseJson(existing.mentions_json, []));
    const { mentionIds } = resolveMessageMentions(chAccess.channel, req.user.id, String(content), Array.isArray(editMentions) ? editMentions : []);
    db.prepare('UPDATE messages SET mentions_json = ? WHERE id = ?').run(JSON.stringify(mentionIds), existing.id);
    const added = mentionIds.filter((id) => id !== 'all' && id !== 'here' && !prevMentions.has(id));
    if (added.length && !existing.is_silent) {
      notifyMessageRecipients({
        channel: chAccess.channel,
        sender: req.user,
        content: String(content),
        mentions: added,
        orgId,
        messageId: existing.id,
        threadRootId: existing.thread_root_id || null,
        onlyMentioned: true,
      });
    }
  }
  const rawUpdated = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  const updated = enrichMessageForUser(rawUpdated, req.user.id);
  broadcast('message:updated', serializeMessageForBroadcast(rawUpdated), null, { orgId });
  res.json(updated);
});

app.post('/api/messages/:id/recall', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const chAccess = requireChannelAccess(db, req.user, existing.channel_id, canAccessChannel);
  if (!chAccess.ok) return res.status(chAccess.status).json({ error: chAccess.error });
  const isGroupAdmin = isChannelGroupAdmin(db, chAccess.channel, req.user, hasPermission);
  const { recallMinutes } = getMessageWindows(db, chAccess.channel.org_id || getUserOrgId(req));
  const withinWindow = isWithinWindow(existing.created_at, recallMinutes);
  if (!isGroupAdmin && (existing.sender_id !== req.user.id || !withinWindow)) {
    return res.status(403).json({
      error:
        existing.sender_id === req.user.id
          ? `Chỉ có thể thu hồi tin nhắn trong vòng ${describeWindow(recallMinutes)} sau khi gửi`
          : 'Chỉ người gửi hoặc Quản trị nhóm mới có thể thu hồi',
      code: existing.sender_id === req.user.id ? 'RECALL_WINDOW_PASSED' : 'FORBIDDEN',
    });
  }
  // Recalling a message also unpins it.
  db.prepare("UPDATE messages SET recalled = 1, is_pinned = 0, content = 'Tin nhắn đã được thu hồi', attachments_json = '[]', cloud_files_json = '[]', edited_at = ? WHERE id = ?")
    .run(new Date().toISOString(), req.params.id);
  db.prepare('DELETE FROM message_edit_history WHERE message_id = ?').run(req.params.id);
  const rawUpdated = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  const updated = enrichMessageForUser(rawUpdated, req.user.id);
  broadcast('message:updated', serializeMessageForBroadcast(rawUpdated), null, { orgId: chAccess.channel.org_id || getUserOrgId(req) });
  res.json(updated);
});

const MAX_FORWARD_TARGETS = 20;

app.post('/api/messages/:id/forward', requirePermission(db, 'chat:write'), (req, res) => {
  const orig = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!orig || orig.recalled) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hợp lệ để chuyển tiếp' });
  // Only a message you can read may be forwarded, or forwarding would copy a
  // private group's or someone else's DM's message into a chat you can see.
  const origRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(orig.channel_id);
  if (!origRow || !canAccessChannel(origRow, req.user)) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hợp lệ để chuyển tiếp' });
  const targetIds = Array.isArray(req.body?.target_channel_ids)
    ? [...new Set(req.body.target_channel_ids.map((x) => String(x || '').trim()).filter(Boolean))]
    : [];
  if (targetIds.length === 0) return res.status(400).json({ error: 'Chọn ít nhất 1 kênh đích' });
  if (targetIds.length > MAX_FORWARD_TARGETS) {
    return res.status(400).json({ error: `Mỗi lần chuyển tiếp tối đa ${MAX_FORWARD_TARGETS} cuộc trò chuyện`, code: 'FORWARD_TOO_MANY' });
  }
  // The original may be stored encrypted for its own id and company: forward the readable
  // text and encrypt it again for each copy, or the copy shows a garbled code.
  const plainContent = serializeMessage(orig)?.content ?? '';

  const origChannel = db.prepare('SELECT name FROM channels WHERE id = ?').get(orig.channel_id);
  const origSender = db.prepare('SELECT name FROM users WHERE id = ?').get(orig.sender_id);
  const forwardedMeta = {
    originalId: orig.id,
    channelName: origChannel?.name || 'Kênh nội bộ',
    senderName: origSender?.name || 'Thành viên',
  };

  const created = [];
  const skipped = [];
  const now = new Date().toISOString();
  for (const tid of targetIds) {
    const targetCh = db.prepare('SELECT * FROM channels WHERE id = ?').get(tid);
    if (!targetCh || !canAccessChannel(targetCh, req.user)) continue;
    const block = channelPostBlock(targetCh, req.user);
    if (block) {
      skipped.push({ channel_id: tid, code: block.code, error: block.error });
      continue;
    }
    const id = `msg-${uuid().slice(0, 8)}`;
    const targetOrgId = targetCh.org_id || 'org-ekotech';
    const storedContent =
      process.env.EKOFLOW_FIELD_ENCRYPTION === '1' && plainContent
        ? encryptField(plainContent, { db, orgId: targetOrgId, aad: `msg:${id}` })
        : plainContent;
    db.prepare(
      `INSERT INTO messages (id,channel_id,sender_id,content,forwarded_from_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,recalled,msg_type,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, tid, req.user.id, storedContent, JSON.stringify(forwardedMeta), orig.attachments_json, orig.cloud_files_json, '[]', '{}', 0, 0, 0, 'user', now);
    grantAttachmentsToChannel(req.user, orig.attachments_json, tid);
    const rawRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(id);
    created.push(enrichMessageForUser(rawRow, req.user.id));
    broadcast('message:created', serializeMessageForBroadcast(rawRow), null, { orgId: targetCh.org_id || getUserOrgId(req) });
    // The people in the target chat hear about it like any new message.
    notifyMessageRecipients({
      channel: targetCh,
      sender: req.user,
      content: `↪ ${plainContent || 'Đã chuyển tiếp một tệp'}`,
      mentions: [],
      orgId: targetCh.org_id || getUserOrgId(req),
      messageId: id,
    });
  }
  if (created.length === 0 && skipped.length > 0) {
    return res.status(skipped[0].code === 'SLOW_MODE' ? 429 : 403).json({ error: skipped[0].error, code: skipped[0].code, forwarded: [], skipped });
  }
  res.status(201).json({ forwarded: created, skipped });
});

app.post('/api/messages/merge-forward', requirePermission(db, 'chat:write'), (req, res) => {
  const { message_ids = [], target_channel_id, title = 'Tin nhắn gộp chuyển tiếp' } = req.body || {};
  if (!Array.isArray(message_ids) || message_ids.length === 0 || !target_channel_id) {
    return res.status(400).json({ error: 'Cần chọn tin nhắn và kênh đích' });
  }
  const targetCh = db.prepare('SELECT * FROM channels WHERE id = ?').get(target_channel_id);
  if (!targetCh || !canAccessChannel(targetCh, req.user)) {
    return res.status(403).json({ error: 'Không có quyền gửi vào kênh này' });
  }
  const mergeBlock = channelPostBlock(targetCh, req.user);
  if (mergeBlock) return res.status(mergeBlock.status).json({ error: mergeBlock.error, code: mergeBlock.code, retry_after: mergeBlock.retry_after });
  const readableChannel = new Map();
  const canReadChannelId = (cid) => {
    if (!readableChannel.has(cid)) {
      const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(cid);
      readableChannel.set(cid, Boolean(row && canAccessChannel(row, req.user)));
    }
    return readableChannel.get(cid);
  };
  if (message_ids.length > 100) {
    return res.status(400).json({ error: 'Mỗi lần gộp tối đa 100 tin nhắn', code: 'MERGE_TOO_MANY' });
  }
  const senderName = (uid) => db.prepare('SELECT name FROM users WHERE id = ?').get(uid)?.name || 'Thành viên';
  const items = [];
  for (const mid of [...new Set(message_ids.map((x) => String(x || '')))]) {
    const m = db.prepare('SELECT * FROM messages WHERE id = ? AND recalled = 0').get(mid);
    if (m && canReadChannelId(m.channel_id)) {
      // Stored text can be encrypted for the original message: copy the readable text.
      const text = serializeMessage(m)?.content || '';
      items.push({
        id: m.id,
        senderName: senderName(m.sender_id),
        content: text || (m.attachments_json !== '[]' ? '[Tệp đính kèm]' : ''),
        createdAt: m.created_at,
      });
    }
  }
  items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (items.length === 0) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hợp lệ' });

  const id = `msg-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,recalled,msg_type,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    target_channel_id,
    req.user.id,
    `${title} (${items.length} tin nhắn)`,
    'merged',
    JSON.stringify({ title, count: items.length, items }),
    '[]',
    '[]',
    '[]',
    '{}',
    0,
    0,
    0,
    'user',
    now,
  );
  const rawRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(id);
  const msg = enrichMessageForUser(rawRow, req.user.id);
  broadcast('message:created', serializeMessageForBroadcast(rawRow), null, { orgId: targetCh.org_id || getUserOrgId(req) });
  notifyMessageRecipients({
    channel: targetCh,
    sender: req.user,
    content: `${title} (${items.length} tin nhắn)`,
    mentions: [],
    orgId: targetCh.org_id || getUserOrgId(req),
    messageId: id,
  });
  res.status(201).json(msg);
});

app.get('/api/messages/:id/reads', requireAuth, (req, res) => {
  const msg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  if (!msg) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const chAccess = requireChannelAccess(db, req.user, msg.channel_id, canAccessChannel);
  if (!chAccess.ok) return res.status(chAccess.status).json({ error: chAccess.error });
  const memRows = db.prepare(
    `SELECT u.id, u.name, u.avatar_initials, u.avatar_color, u.role FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ? AND u.id != 'u-ekobot' AND u.id != ?`,
  ).all(msg.channel_id, msg.sender_id);
  const readRows = db.prepare('SELECT user_id, read_at FROM message_reads WHERE message_id = ?').all(msg.id);
  const readMap = new Map(readRows.map((r) => [r.user_id, r.read_at]));
  if (!msg.thread_root_id && msg.rowid) {
    const crRows = db
      .prepare('SELECT user_id, last_read_at FROM channel_reads WHERE channel_id = ? AND last_read_rowid >= ?')
      .all(msg.channel_id, msg.rowid);
    for (const r of crRows) {
      if (!readMap.has(r.user_id)) readMap.set(r.user_id, r.last_read_at);
    }
  }

  const read_users = memRows.filter((u) => readMap.has(u.id)).map((u) => ({ ...u, read_at: readMap.get(u.id) }));
  const unread_users = memRows.filter((u) => !readMap.has(u.id));
  res.json({ read_users, unread_users });
});

app.get('/api/saved-messages', requireAuth, (req, res) => {
  const rows = db.prepare(
    `SELECT sm.id as saved_id, sm.created_at as saved_at, m.*, c.name as channel_name
     FROM saved_messages sm
     JOIN messages m ON m.id = sm.message_id
     JOIN channels c ON c.id = sm.channel_id
     WHERE sm.user_id = ?
     ORDER BY sm.created_at DESC`,
  ).all(req.user.id);
  // A saved message stays readable only while the user can still open its channel.
  const channelOk = new Map();
  const visible = rows.filter((r) => {
    if (!channelOk.has(r.channel_id)) {
      const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(r.channel_id);
      channelOk.set(r.channel_id, Boolean(ch && canAccessChannel(ch, req.user)));
    }
    return channelOk.get(r.channel_id);
  });
  res.json(visible.map((r) => ({ ...enrichMessageForUser(r, req.user.id), saved_id: r.saved_id, saved_at: r.saved_at, channel_name: r.channel_name })));
});

app.post('/api/saved-messages/:messageId/toggle', requireAuth, (req, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.messageId);
  if (!msg) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const existing = db.prepare('SELECT id FROM saved_messages WHERE user_id = ? AND message_id = ?').get(req.user.id, msg.id);
  const msgChannel = db.prepare('SELECT * FROM channels WHERE id = ?').get(msg.channel_id);
  // Removing a saved item is always allowed; saving needs access to the message's channel.
  if (!existing && !(msgChannel && canAccessChannel(msgChannel, req.user))) {
    return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  }
  if (existing) {
    db.prepare('DELETE FROM saved_messages WHERE id = ?').run(existing.id);
    return res.json({ saved: false });
  }
  db.prepare('INSERT INTO saved_messages (id,user_id,message_id,channel_id,note,created_at) VALUES (?,?,?,?,?,?)')
    .run(`sav-${uuid().slice(0, 8)}`, req.user.id, msg.id, msg.channel_id, '', new Date().toISOString());
  res.json({ saved: true });
});

function getOrgGeminiKey(orgId) {
  return getOrgGeminiCipher(db, orgId);
}

app.get('/api/bot/settings', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  res.json({ has_gemini_key: Boolean(getOrgGeminiKey(orgId)) });
});

app.patch('/api/bot/settings', requirePermission(db, '*'), (req, res) => {
  const orgId = getUserOrgId(req);
  const keyVal = String(req.body?.gemini_api_key || '').trim();
  if (keyVal && !isPlausibleGeminiKey(keyVal)) {
    return res.status(400).json({ error: 'Khóa Gemini không đúng định dạng', code: 'GEMINI_KEY_INVALID' });
  }
  setOrgGeminiCipher(
    db,
    orgId,
    keyVal ? encryptSecret(keyVal, { db, orgId, aad: secretAad('bot_settings', 'value', `${orgId}:gemini_api_key`) }) : null,
  );
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'bot.settings_update', target_type: 'bot', detail: { has_gemini_key: Boolean(keyVal) } });
  res.json({ has_gemini_key: Boolean(keyVal) });
});

app.delete('/api/messages/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const chAccess = requireChannelAccess(db, req.user, existing.channel_id, canAccessChannel);
  if (!chAccess.ok) return res.status(chAccess.status).json({ error: chAccess.error });
  const deleterIsGroupAdmin = isChannelGroupAdmin(db, chAccess.channel, req.user, hasPermission);
  if (existing.sender_id !== req.user.id && !deleterIsGroupAdmin) {
    return res.status(403).json({ error: 'Không có quyền xóa tin nhắn của người khác' });
  }
  const delOrgId = chAccess.channel.org_id || getUserOrgId(req);
  if (!deleterIsGroupAdmin) {
    const { recallMinutes } = getMessageWindows(db, delOrgId);
    if (!isWithinWindow(existing.created_at, recallMinutes)) {
      return res.status(403).json({
        error: `Chỉ có thể xóa tin nhắn trong vòng ${describeWindow(recallMinutes)} sau khi gửi`,
        code: 'RECALL_WINDOW_PASSED',
      });
    }
  }
  // A message that started a thread stays as a "deleted" placeholder so its replies keep their place.
  const replyCount = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE thread_root_id = ?').get(existing.id)?.c || 0;
  if (replyCount > 0) {
    db.prepare(
      "UPDATE messages SET recalled = 1, is_pinned = 0, content = 'Tin nhắn đã bị xóa', attachments_json = '[]', cloud_files_json = '[]', edited_at = ? WHERE id = ?",
    ).run(new Date().toISOString(), existing.id);
    db.prepare('DELETE FROM message_edit_history WHERE message_id = ?').run(existing.id);
    const tomb = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(existing.id);
    broadcast('message:updated', serializeMessageForBroadcast(tomb), null, { orgId: delOrgId });
    return res.json({ ok: true, id: existing.id, kept_for_thread: true });
  }
  db.prepare('DELETE FROM messages WHERE id = ?').run(req.params.id);
  // Clear what pointed at it, so nothing shows a message that's gone.
  for (const sql of [
    'DELETE FROM message_edit_history WHERE message_id = ?',
    'DELETE FROM saved_messages WHERE message_id = ?',
    'DELETE FROM message_reads WHERE message_id = ?',
  ]) {
    try {
      db.prepare(sql).run(req.params.id);
    } catch {}
  }
  broadcast('message:deleted', { id: req.params.id, channel_id: existing.channel_id }, null, {
    orgId: delOrgId,
  });
  res.json({ ok: true, id: req.params.id });
});

// Tell the author someone reacted to their message (like Telegram), once per person and emoji,
// and only if they'd get a normal message from that chat (not muted, not in Do Not Disturb).
function notifyReactionToAuthor(message, channel, reactor, emoji) {
  try {
    const authorId = message.sender_id;
    if (!authorId || authorId === reactor.id || authorId === 'u-ekobot') return;
    if (message.msg_type === 'system' || Number(message.recalled || 0)) return;
    expireTimedMutes(channel.id);
    const member = db.prepare('SELECT notification_mode, muted FROM channel_members WHERE channel_id = ? AND user_id = ?').get(channel.id, authorId);
    if (channel.type !== 'channel' || member) {
      const mode = member?.notification_mode || (member?.muted ? 'mute' : 'all');
      if (mode === 'mute' || mode === 'mentions') return;
    }
    if (!canAccessChannel(channel, db.prepare('SELECT * FROM users WHERE id = ?').get(authorId))) return;
    const prefs = getUserNotificationPrefs(db, authorId);
    const dndRow = db.prepare('SELECT dnd_until FROM users WHERE id = ?').get(authorId);
    if (isDndActive(prefs) || (dndRow?.dnd_until && new Date(dndRow.dnd_until).getTime() > Date.now())) return;
    const orgId = channel.org_id === PERSONAL_CHANNEL_ORG ? null : channel.org_id || null;
    const snippet = String(serializeMessage(message)?.content || '').trim().slice(0, 80) || 'tệp đính kèm';
    createNotification(db, broadcast, {
      user_id: authorId,
      org_id: orgId,
      type: 'chat',
      title: `${reactor.name} đã thả ${emoji} vào tin của bạn`,
      body: snippet,
      target_tab: 'chat',
      target_type: 'message',
      target_id: channel.id,
      dedup_key: `reaction:${message.id}:${reactor.id}:${emoji}`,
      meta: { channel_id: channel.id, message_id: message.id, reaction: emoji },
    });
  } catch {}
}

app.post('/api/messages/:id/reactions', requirePermission(db, 'chat:write'), (req, res) => {
  const existing = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  const chAccess = requireChannelAccess(db, req.user, existing.channel_id, canAccessChannel);
  if (!chAccess.ok) return res.status(chAccess.status).json({ error: chAccess.error });
  const emoji = String(req.body?.emoji || '').trim();
  if (!emoji) return res.status(400).json({ error: 'Thiếu emoji' });
  // One emoji (or a short shortcode), not a block of text stored on every message.
  if (emoji.length > 32 || /[\s<>]/.test(emoji)) return res.status(400).json({ error: 'Biểu tượng cảm xúc không hợp lệ' });
  const reactions = parseJson(existing.reactions_json, {});
  const list = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
  const adding = !list.includes(req.user.id);
  if (adding && !reactions[emoji] && Object.keys(reactions).length >= 50) {
    return res.status(400).json({ error: 'Tin nhắn đã có quá nhiều loại cảm xúc' });
  }
  reactions[emoji] = adding ? [...list, req.user.id] : list.filter((u) => u !== req.user.id);
  if (reactions[emoji].length === 0) delete reactions[emoji];
  db.prepare('UPDATE messages SET reactions_json = ? WHERE id = ?').run(JSON.stringify(reactions), req.params.id);
  if (adding) notifyReactionToAuthor(existing, chAccess.channel, req.user, emoji);
  const rawUpdated = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(req.params.id);
  const updated = enrichMessageForUser(rawUpdated, req.user.id);
  broadcast('message:updated', serializeMessageForBroadcast(rawUpdated), null, { orgId: chAccess.channel.org_id || getUserOrgId(req) });
  res.json(updated);
});

const THUMB_MAX_BYTES = 300 * 1024;
const THUMB_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);
// Pictures get a small preview; videos get a still frame shown before they play.
const THUMB_PARENT_TYPES = /^(image\/(png|jpe?g|webp|avif|bmp|heic|heif)|video\/(mp4|webm|quicktime|ogg|x-matroska|3gpp))$/i;

// Checked before multer writes anything: a company that is already full, or a request whose
// declared size would not fit, is refused without first putting up to 40 x 200 MB on disk.
// The exact check on the received bytes still runs in the handler.
function chatUploadQuotaPrecheck(req, res, next) {
  let declared = Number(req.headers['content-length']);
  if (!Number.isFinite(declared) || declared < 0) declared = 0;
  try {
    // Multipart framing adds a little to the body; allow for it so a file that exactly fits passes.
    assertOrgStorageQuota(db, getUserOrgId(req), Math.max(0, declared - 64 * 1024));
  } catch (err) {
    if (err?.status === 413 || err?.status === 403) {
      res.set('Connection', 'close');
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        quota_bytes: err.quota_bytes,
        used_bytes: err.used_bytes,
      });
    }
    return next(err);
  }
  next();
}

app.post('/api/upload', requirePermission(db, 'chat:write'), chatUploadQuotaPrecheck, upload.array('files', 40), (req, res) => {
  const channelId = req.body?.channel_id || null;
  const compressed = req.body?.compressed === 'true' || req.body?.compressed === '1' ? 1 : 0;
  const allUploaded = req.files || [];
  // Pictures can come with a small preview made by the browser (Telegram-style), so chat
  // lists load a ~30 KB image instead of the full photo. thumb_for[i] is the index of the
  // picture that file i previews; other entries are null.
  let thumbFor = [];
  try {
    const parsed = JSON.parse(String(req.body?.thumb_for || '[]'));
    if (Array.isArray(parsed)) thumbFor = parsed;
  } catch {}
  const thumbUploads = [];
  const uploadedFiles = [];
  const indexToOriginal = new Map();
  allUploaded.forEach((f, i) => {
    const target = thumbFor[i];
    if (Number.isInteger(target) && target >= 0 && target < allUploaded.length && target !== i && !Number.isInteger(thumbFor[target])) {
      thumbUploads.push({ f, target });
    } else {
      indexToOriginal.set(i, uploadedFiles.length);
      uploadedFiles.push(f);
    }
  });
  if (uploadedFiles.length === 0 || uploadedFiles.length > 20) {
    for (const f of allUploaded) {
      try { fs.unlinkSync(f.path); } catch {}
    }
    return res.status(400).json({ error: uploadedFiles.length === 0 ? 'Không có tệp nào' : 'Mỗi lần gửi tối đa 20 tệp' });
  }
  const uploadPolicy = getOrgUploadPolicy(getUserOrgId(req));
  const blockedExt = uploadedFiles.map((f) => blockedUploadExtension(decodeUtf8Filename(f.originalname), uploadPolicy)).find(Boolean);
  if (blockedExt) {
    for (const f of allUploaded) {
      try { fs.unlinkSync(f.path); } catch {}
    }
    return res.status(400).json(uploadBlockedResponse(blockedExt));
  }
  let uploadChannel = null;
  if (channelId) {
    uploadChannel = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
    if (!uploadChannel || !canAccessChannel(uploadChannel, req.user)) {
      for (const f of allUploaded) {
        try { fs.unlinkSync(f.path); } catch {}
      }
      return res.status(403).json({ error: 'Bạn không có quyền gửi tệp vào nhóm này' });
    }
  }
  // Only files sent in an open company channel are copied into the company Cloud.
  // Files from private groups, DMs, guest rooms or outside any chat stay with
  // their chat (and are not stored twice).
  const mirrorToCloud = Boolean(
    uploadChannel &&
      uploadChannel.type !== 'dm' &&
      uploadChannel.visibility === 'public' &&
      (uploadChannel.org_id || 'org-ekotech') !== PERSONAL_CHANNEL_ORG,
  );
  const totalIncoming = allUploaded.reduce((acc, f) => acc + (Number(f.size) || 0), 0);
  try {
    assertOrgStorageQuota(db, getUserOrgId(req), totalIncoming);
  } catch (err) {
    for (const f of allUploaded) {
      try { fs.unlinkSync(f.path); } catch {}
    }
    if (err?.status === 413 || err?.status === 403) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        quota_bytes: err.quota_bytes,
        used_bytes: err.used_bytes,
      });
    }
    throw err;
  }

  const ins = db.prepare(`INSERT INTO files (id,original_name,stored_name,mime_type,size_bytes,category,url,uploader_id,channel_id,compressed,created_at,org_id,in_cloud) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const created = [];
  const now = new Date().toISOString();

  const thumbsByOriginal = new Map();
  for (const { f, target } of thumbUploads) {
    const origPos = indexToOriginal.get(target);
    const parent = origPos === undefined ? null : uploadedFiles[origPos];
    const ok =
      parent &&
      !thumbsByOriginal.has(origPos) &&
      THUMB_PARENT_TYPES.test(String(parent.mimetype || '')) &&
      THUMB_TYPES.has(String(f.mimetype || '').toLowerCase()) &&
      Number(f.size) > 0 &&
      Number(f.size) <= THUMB_MAX_BYTES;
    if (ok) thumbsByOriginal.set(origPos, f);
    else {
      try { fs.unlinkSync(f.path); } catch {}
    }
  }

  for (const [pos, f] of uploadedFiles.entries()) {
    const id = `file-${uuid().slice(0, 8)}`;
    const originalName = decodeUtf8Filename(f.originalname);
    // Browsers label recordings like "audio/webm;codecs=opus": keep the plain type so the
    // file can play inline and is sorted as audio.
    const baseMime = String(f.mimetype || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    const category = classifyFile(baseMime, originalName);
    const url = `/uploads/${f.filename}`;
    ins.run(id, originalName, f.filename, baseMime, f.size, category, url, req.user.id, channelId, compressed, now, getUserOrgId(req), mirrorToCloud ? 1 : 0);
    const thumb = thumbsByOriginal.get(pos);
    if (thumb) {
      db.prepare('UPDATE files SET thumb_name = ?, thumb_url = ? WHERE id = ?').run(thumb.filename, `/uploads/${thumb.filename}`, id);
    }
    if (mirrorToCloud) try {
      const buf = fs.readFileSync(f.path);
      ingestBufferAsFile(db, {
        name: originalName,
        folder_id: 'fld-root',
        mime_type: baseMime,
        buffer: buf,
        owner_id: req.user.id,
        org_id: getUserOrgId(req),
        change_note: `Đồng bộ từ Chat (${channelId || 'trực tiếp'})`,
        visibility: req.user.role_key === 'guest' ? 'guest' : 'team',
      });
    } catch {}
    const rec = db.prepare('SELECT * FROM files WHERE id = ?').get(id);
    created.push(rec);
    if (uploadChannel) broadcast('file:created', rec, null, { orgId: uploadChannel.org_id || getUserOrgId(req) });
  }
  if (mirrorToCloud) broadcast('cloud:updated', { synced: created.length }, null, { orgId: getUserOrgId(req) });
  res.status(201).json({ files: created });
});

// ===================== PHASE 3: PROJECTS & TASKS PRO =====================

app.get('/api/projects', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  res.json(db.prepare("SELECT * FROM task_projects WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC").all(orgId));
});

app.post('/api/projects', requirePermission(db, 'task:write'), (req, res) => {
  const { name, code = 'PRJ', color = '#0052FF', description = '' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Tên dự án không được trống' });
  const orgId = getUserOrgId(req);
  const id = `proj-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const cleanCode = String(code || 'PRJ').trim().toUpperCase().slice(0, 6) || 'PRJ';
  db.prepare('INSERT INTO task_projects (id,org_id,name,code,color,owner_id,description,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, orgId, name.trim(), cleanCode, color, req.user.id, description, now);
  const project = db.prepare('SELECT * FROM task_projects WHERE id = ?').get(id);
  broadcast('project:created', project, null, { orgId });
  res.status(201).json(project);
});

// Loads a task the caller may see (404 otherwise, so hidden tasks stay hidden).
function loadVisibleTask(req, res, id, notFound = TASK_HIDDEN_ERROR) {
  const orgId = getUserOrgId(req);
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!row || (row.org_id || 'org-ekotech') !== orgId) {
    res.status(404).json({ error: notFound });
    return null;
  }
  const ctx = buildTaskAccessContext(db, req.user, orgId);
  if (!canViewTaskWith(ctx, row)) {
    res.status(404).json({ error: notFound });
    return null;
  }
  return { row, ctx };
}

// Loads a task the caller may edit (404 if hidden, 403 if they can only view it).
function loadEditableTask(req, res, id, notFound = TASK_HIDDEN_ERROR) {
  const found = loadVisibleTask(req, res, id, notFound);
  if (!found) return null;
  if (!canEditTaskWith(found.ctx, found.row)) {
    res.status(403).json({ error: TASK_READONLY_ERROR, code: 'TASK_READ_ONLY' });
    return null;
  }
  return found.row;
}

app.get('/api/tasks', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const rows = db
    .prepare("SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY position ASC, created_at DESC")
    .all(orgId);
  res.json(filterVisibleTasks(db, req.user, rows, orgId).map(serializeTask));
});

app.get('/api/tasks/export/csv', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const tasks = filterVisibleTasks(
    db,
    req.user,
    db.prepare("SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY position ASC, created_at DESC").all(orgId),
    orgId,
  ).map(serializeTask);
  const usersMap = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
  const projMap = new Map(
    db.prepare("SELECT id, name FROM task_projects WHERE COALESCE(org_id, 'org-ekotech') = ?").all(orgId).map((p) => [p.id, p.name]),
  );
  const esc = csvCell;
  const headers = ['ID', 'Tiêu đề', 'Dự án', 'Trạng thái', 'Ưu tiên', 'Người phụ trách', 'Deadline', 'Ước tính (h)', 'Thực tế (phút)'];
  const lines = [headers.map(esc).join(',')];
  for (const t of tasks) {
    lines.push([
      t.id,
      t.title,
      projMap.get(t.project_id) || t.project_id,
      t.status,
      t.priority,
      usersMap.get(t.assignee_id) || '',
      t.due_date || '',
      t.estimate_hours ?? 0,
      t.actual_minutes ?? 0,
    ].map(esc).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="ekoflow-tasks.csv"');
  res.send(`\uFEFF${lines.join('\r\n')}`);
});

function enrichTaskCommentRow(c) {
  if (!c) return null;
  const u = db.prepare('SELECT id, name, avatar_initials, avatar_color FROM users WHERE id = ?').get(c.user_id);
  return {
    ...c,
    user_name: u?.name || c.user_id,
    user_initials: u?.avatar_initials || '',
    user_color: u?.avatar_color || '#64748B',
    attachments: parseJson(c.attachments_json, []),
    mentions: parseJson(c.mentions_json, []),
    edited_at: c.edited_at || null,
  };
}

function fetchTaskActivities(taskId) {
  return db
    .prepare(
      `SELECT a.*, u.name AS actor_name, u.avatar_initials AS actor_initials, u.avatar_color AS actor_color
       FROM task_activities a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.task_id = ?
       ORDER BY a.created_at ASC, a.rowid ASC`,
    )
    .all(taskId)
    .map((a) => ({
      ...a,
      actor_name: a.actor_name || a.actor_id,
      actor_initials: a.actor_initials || '',
      actor_color: a.actor_color || '#64748B',
      meta: parseJson(a.meta_json, {}),
    }));
}

function extractTaskCommentMentions(orgId, content = '', explicitMentions = []) {
  const orgUsers = db
    .prepare(
      `SELECT id, name, email FROM users
       WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'
         AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))`,
    )
    .all(orgId, orgId);
  const validById = new Map(orgUsers.map((u) => [u.id, u]));
  const found = new Set();
  if (Array.isArray(explicitMentions)) {
    for (const uid of explicitMentions) {
      if (validById.has(String(uid))) found.add(String(uid));
    }
  }
  const lower = String(content || '').toLowerCase();
  const folded = foldVietnameseText(String(content || ''));
  const sorted = orgUsers.slice().sort((a, b) => (b.name?.length || 0) - (a.name?.length || 0));
  for (const u of sorted) {
    const nm = String(u.name || '').trim();
    const nmLower = nm.toLowerCase();
    const nmFolded = foldVietnameseText(nm);
    const emailPrefix = String(u.email || '').split('@')[0]?.toLowerCase() || '';
    if (
      (nmLower && lower.includes(`@${nmLower}`)) ||
      (nmFolded && folded.includes(`@${nmFolded}`)) ||
      (emailPrefix && lower.includes(`@${emailPrefix}`)) ||
      lower.includes(`@${u.id.toLowerCase()}`)
    ) {
      found.add(u.id);
    }
  }
  return Array.from(found);
}

app.get('/api/tasks/:id/details', requireAuth, (req, res) => {
  const found = loadVisibleTask(req, res, req.params.id);
  if (!found) return;
  const { row } = found;
  const comments = db.prepare('SELECT * FROM task_comments WHERE task_id = ? ORDER BY created_at ASC').all(req.params.id).map(enrichTaskCommentRow);
  const activities = fetchTaskActivities(req.params.id);
  const timeLogs = db.prepare('SELECT * FROM task_time_logs WHERE task_id = ? ORDER BY created_at DESC').all(req.params.id);
  res.json({ task: serializeTask(row), comments, activities, timeLogs });
});

app.get('/api/tasks/:id/activities', requireAuth, (req, res) => {
  if (!loadVisibleTask(req, res, req.params.id)) return;
  res.json(fetchTaskActivities(req.params.id));
});

app.post('/api/tasks', requirePermission(db, 'task:write'), (req, res) => {
  const {
    title,
    description = '',
    status = 'todo',
    priority = 'medium',
    assignee_id = req.user.id,
    assignee_ids,
    follower_ids = [],
    completion_mode = 'any',
    start_date = null,
    start_time = null,
    due_date = '',
    due_time = null,
    reminder_rule = 'none',
    custom_reminder_at = null,
    recurrence_rule = 'none',
    recurrence_config = {},
    parent_task_id = null,
    tags = [],
    subtasks = [],
    cloud_files = [],
    project_id = 'proj-ekotech',
    source_channel_id = null,
    source_message_id = null,
    list_id = null,
    list_ids = [],
    section_id = null,
    position,
    estimate_hours = 2,
    post_to_channel = false,
    visibility = 'org',
  } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Tiêu đề task không được trống' });
  if (!TASK_VISIBILITIES.includes(String(visibility || 'org'))) {
    return res.status(400).json({ error: 'Chế độ hiển thị công việc không hợp lệ' });
  }
  if (!VALID_COMPLETION_MODES.includes(String(completion_mode))) {
    return res.status(400).json({ error: 'Chế độ hoàn thành không hợp lệ' });
  }
  if (!VALID_REMINDER_RULES.includes(String(reminder_rule))) {
    return res.status(400).json({ error: 'Quy tắc nhắc việc không hợp lệ' });
  }
  if (!VALID_RECURRENCE_RULES.includes(String(recurrence_rule))) {
    return res.status(400).json({ error: 'Quy tắc lặp lại không hợp lệ' });
  }

  const id = `task-${uuid().slice(0, 8)}`;
  const orgId = getUserOrgId(req);
  const taskCloudRefs = resolveCloudFileRefs(db, { user: req.user, orgId, refs: cloud_files });
  if (!taskCloudRefs.ok) return sendCloudRefError(res, taskCloudRefs);
  const createdAt = new Date().toISOString();
  const completedAt = status === 'done' ? createdAt : null;

  const rawAssignees = Array.isArray(assignee_ids) ? assignee_ids : [assignee_id || req.user.id];
  const safeAssignees = normalizeOrgUserIds(db, orgId, rawAssignees, req.user.id);
  const primaryAssigneeId = safeAssignees[0] || req.user.id;
  const safeFollowers = normalizeOrgUserIds(db, orgId, follower_ids, null);
  const { subtasks: normalizedSubs, newlyAssigned: subAssignees } = normalizeSubtasks(db, orgId, subtasks, [], req.user.id);

  const cleanStartDate = start_date && /^\d{4}-\d{2}-\d{2}$/.test(String(start_date)) ? String(start_date) : null;
  const cleanStartTime = start_time && /^\d{2}:\d{2}$/.test(String(start_time)) ? String(start_time) : null;
  const cleanDueDate = String(due_date || '').trim();
  const cleanDueTime = due_time && /^\d{2}:\d{2}$/.test(String(due_time)) ? String(due_time) : null;
  const reminderAt = computeReminderAt({
    dueDate: cleanDueDate,
    dueTime: cleanDueTime,
    reminderRule: reminder_rule,
    customReminderAt: custom_reminder_at,
  });

  const recCfg = recurrence_config && typeof recurrence_config === 'object' ? { ...recurrence_config } : {};
  let recurrenceSeriesId = null;
  if (recurrence_rule !== 'none') {
    recurrenceSeriesId = `rser-${uuid().slice(0, 8)}`;
    if (!recCfg.occurrence_index) recCfg.occurrence_index = 1;
  }

  let effectiveSourceChannelId = source_channel_id || null;
  let effectiveSourceMessageId = source_message_id || null;
  if (effectiveSourceMessageId) {
    const srcMsg = db
      .prepare(
        `SELECT m.id, m.channel_id FROM messages m
         JOIN channels c ON c.id = m.channel_id
         WHERE m.id = ? AND COALESCE(c.org_id, 'org-ekotech') = ?`,
      )
      .get(String(effectiveSourceMessageId), orgId);
    if (srcMsg) {
      effectiveSourceChannelId = effectiveSourceChannelId || srcMsg.channel_id;
    } else {
      effectiveSourceMessageId = null;
    }
  }

  const maxPos = db
    .prepare("SELECT MAX(position) AS m FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = ?")
    .get(orgId, status)?.m ?? 0;
  const initialPos =
    position !== undefined && !Number.isNaN(Number(position)) ? Number(position) : Number(maxPos) + 1000;

  db.prepare(
    `INSERT INTO tasks (
      id,org_id,title,description,status,priority,assignee_id,assignee_ids_json,
      follower_ids_json,completion_mode,completed_by_json,start_date,start_time,due_date,due_time,
      reminder_rule,reminder_at,reminder_sent_at,tags_json,subtasks_json,cloud_files_json,
      project_id,source_channel_id,source_message_id,recurrence_rule,recurrence_config_json,
      recurrence_series_id,parent_task_id,estimate_hours,actual_minutes,completed_at,position,created_by,created_at,visibility
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    orgId,
    title.trim(),
    description,
    status,
    priority,
    primaryAssigneeId,
    JSON.stringify(safeAssignees),
    JSON.stringify(safeFollowers),
    completion_mode,
    '[]',
    cleanStartDate,
    cleanStartTime,
    cleanDueDate,
    cleanDueTime,
    reminder_rule,
    reminderAt,
    null,
    JSON.stringify(tags),
    JSON.stringify(normalizedSubs),
    JSON.stringify(taskCloudRefs.refs),
    project_id || 'proj-ekotech',
    effectiveSourceChannelId,
    effectiveSourceMessageId,
    recurrence_rule,
    JSON.stringify(recCfg),
    recurrenceSeriesId,
    parent_task_id || null,
    estimate_hours,
    0,
    completedAt,
    initialPos,
    req.user.id,
    createdAt,
    String(visibility || 'org'),
  );

  // Attach to requested task lists if any
  const requestedListIds = Array.from(
    new Set([...(Array.isArray(list_ids) ? list_ids : []), ...(list_id ? [list_id] : [])].map((x) => String(x || '').trim()).filter(Boolean)),
  );
  for (const lid of requestedListIds) {
    const lRow = db.prepare("SELECT * FROM task_lists WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(lid, orgId);
    if (lRow && canEditTaskList(getTaskListRole(db, lRow, req.user))) {
      let targetSec = section_id ? String(section_id) : null;
      if (targetSec) {
        const secOk = db.prepare('SELECT id FROM task_list_sections WHERE id = ? AND list_id = ?').get(targetSec, lid);
        if (!secOk) targetSec = null;
      }
      if (!targetSec) {
        targetSec = db.prepare('SELECT id FROM task_list_sections WHERE list_id = ? ORDER BY position ASC LIMIT 1').get(lid)?.id || null;
      }
      const lMax = db.prepare('SELECT MAX(position) AS m FROM task_list_items WHERE list_id = ?').get(lid)?.m ?? 0;
      db.prepare('INSERT OR IGNORE INTO task_list_items (list_id, task_id, section_id, position, added_at) VALUES (?,?,?,?,?)')
        .run(lid, id, targetSec, Number(lMax) + 1000, createdAt);
    }
  }

  if (req.body?.custom_status_id) {
    // An org-wide status, or a status of the list the new task was just added to.
    const st = resolveStatusForTask(db, orgId, req.body.custom_status_id, id);
    if (st) {
      db.prepare(
        "UPDATE tasks SET custom_status_id = ?, status = ?, completed_at = CASE WHEN ? = 'done' THEN COALESCE(completed_at, ?) ELSE NULL END WHERE id = ?",
      ).run(st.id, st.category, st.category, new Date().toISOString(), id);
    }
  }
  const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
  recordTaskActivity(db, broadcast, {
    orgId,
    taskId: task.id,
    actorId: req.user.id,
    action: 'created',
    summary: task.source_channel_name
      ? `đã tạo công việc từ trò chuyện #${task.source_channel_name}`
      : 'đã tạo công việc mới',
    meta: { source_channel_id: effectiveSourceChannelId, source_message_id: effectiveSourceMessageId },
  });
  broadcast('task:created', task, null, { orgId });
  dispatchWebhookEvent(db, orgId, 'task.created', {
    id: task.id,
    title: task.title,
    assignee_id: task.assignee_id,
    assignee_ids: task.assignee_ids,
    due_date: task.due_date,
    due_time: task.due_time,
  });

  const notifiedUsers = new Set([req.user.id]);
  for (const uid of safeAssignees) {
    if (notifiedUsers.has(uid)) continue;
    notifiedUsers.add(uid);
    createNotification(db, broadcast, {
      user_id: uid,
      org_id: orgId,
      type: 'task',
      title: `Bạn được giao việc: ${task.title}`,
      body: `${req.user.name} đã giao một công việc mới cho bạn${cleanDueDate ? ` (hạn ${cleanDueDate}${cleanDueTime ? ` ${cleanDueTime}` : ''})` : ''}.`,
      target_tab: 'tasks',
      target_id: task.id,
    });
  }
  for (const uid of safeFollowers) {
    if (notifiedUsers.has(uid)) continue;
    notifiedUsers.add(uid);
    createNotification(db, broadcast, {
      user_id: uid,
      org_id: orgId,
      type: 'task',
      title: `Theo dõi công việc: ${task.title}`,
      body: `${req.user.name} đã thêm bạn làm người theo dõi công việc.`,
      target_tab: 'tasks',
      target_id: task.id,
    });
  }
  for (const subItem of subAssignees) {
    if (notifiedUsers.has(subItem.userId)) continue;
    notifiedUsers.add(subItem.userId);
    createNotification(db, broadcast, {
      user_id: subItem.userId,
      org_id: orgId,
      type: 'task',
      title: `Tác vụ con mới: ${subItem.subtaskText}`,
      body: `${req.user.name} vừa giao bạn phụ trách tác vụ con trong "${task.title}".`,
      target_tab: 'tasks',
      target_id: task.id,
    });
  }

  if (post_to_channel && source_channel_id) {
    const ch = db
      .prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
      .get(source_channel_id, orgId);
    if (ch && canAccessChannel(ch, req.user)) {
      const msgId = `msg-${uuid().slice(0, 8)}`;
      db.prepare(`INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(
          msgId,
          ch.id,
          req.user.id,
          `Tạo công việc mới: ${task.title}`,
          'task',
          JSON.stringify({
            taskId: task.id,
            title: task.title,
            status: task.status,
            priority: task.priority,
            assigneeId: task.assignee_id,
            assigneeIds: task.assignee_ids,
            dueDate: task.due_date,
            dueTime: task.due_time,
            recurrenceRule: task.recurrence_rule,
            subtaskCount: task.subtasks.length,
          }),
          '[]',
          '{}',
          0,
          createdAt,
        );
      const rawCardMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
      broadcast('message:created', serializeMessageForBroadcast(rawCardMsg), null, { orgId });
    }
  }
  res.status(201).json(task);
});

app.post('/api/tasks/bulk', requirePermission(db, 'task:write'), (req, res) => {
  const { ids, action, value } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'Cần chọn ít nhất 1 công việc' });
  }
  const orgId = getUserOrgId(req);
  const bulkCtx = buildTaskAccessContext(db, req.user, orgId);
  const bulkRowStmt = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
  // Tasks the caller cannot edit are skipped, as if they were not in the list.
  const cleanIds = ids
    .map((x) => String(x))
    .filter(Boolean)
    .filter((id) => {
      const row = bulkRowStmt.get(id, orgId);
      return row && canEditTaskWith(bulkCtx, row);
    });
  if (action === 'delete') {
    if (!hasPermission(db, req.user, 'task:delete')) {
      return res.status(403).json({ error: 'Không có quyền xóa công việc' });
    }
    let affected = 0;
    const trashIds = [];
    for (const id of cleanIds) {
      // A child already moved with its parent earlier in this loop is gone by now.
      const row = bulkRowStmt.get(id, orgId);
      if (!row) continue;
      const result = moveTaskToTrash(req, orgId, bulkCtx, row);
      if (!result) continue;
      trashIds.push(result.entry.id);
      affected += 1;
    }
    return res.json({ ok: true, affected, trash_ids: trashIds, retention_days: TASK_TRASH_DAYS });
  }

  if (action === 'assignee') {
    if (!value || !isUserInOrg(db, String(value), orgId)) {
      return res.status(400).json({ error: 'Nhân sự được giao không thuộc tổ chức hiện tại' });
    }
  }
  if (action === 'status' && String(value) === 'done' && req.query.force !== '1') {
    for (const id of cleanIds) {
      const existing = db.prepare("SELECT id FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, orgId);
      if (!existing) continue;
      const open = db
        .prepare("SELECT t.title FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND t.status != 'done'")
        .all(id);
      if (open.length) {
        return res.status(409).json({
          error: `Chưa thể hoàn thành: còn bị chặn bởi “${open[0].title}”${open.length > 1 ? ` và ${open.length - 1} việc khác` : ''}`,
        });
      }
    }
  }

  let affected = 0;
  const now = new Date().toISOString();
  for (const id of cleanIds) {
    const existing = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(id, orgId);
    if (!existing) continue;
    if (action === 'status' && ['todo', 'doing', 'in_progress', 'review', 'done'].includes(String(value))) {
      const completedAt = value === 'done' ? existing.completed_at || now : null;
      db.prepare(
        'UPDATE tasks SET status = ?, completed_at = ?, custom_status_id = CASE WHEN custom_status_id IN (SELECT id FROM task_statuses WHERE category = ?) THEN custom_status_id ELSE NULL END WHERE id = ?',
      ).run(String(value), completedAt, normalizeStatusCategory(value), id);
      if (existing.status !== String(value)) {
        recordTaskActivity(db, broadcast, {
          orgId,
          taskId: id,
          actorId: req.user.id,
          action: value === 'done' ? 'completed' : existing.status === 'done' ? 'reopened' : 'status_changed',
          summary: value === 'done' ? 'đã đánh dấu hoàn thành' : existing.status === 'done' ? 'đã mở lại công việc' : `đã đổi trạng thái sang "${value}"`,
        });
      }
    } else if (action === 'priority' && ['low', 'medium', 'high', 'urgent'].includes(String(value))) {
      db.prepare('UPDATE tasks SET priority = ? WHERE id = ?').run(String(value), id);
    } else if (action === 'assignee' && value) {
      db.prepare('UPDATE tasks SET assignee_id = ? WHERE id = ?').run(String(value), id);
    } else {
      return res.status(400).json({ error: 'Hành động hoặc giá trị không hợp lệ' });
    }
    const updated = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
    broadcast('task:updated', updated, null, { orgId });
    affected += 1;
  }
  res.json({ ok: true, affected });
});

app.post('/api/tasks/:id/duplicate', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const srcFound = loadVisibleTask(req, res, req.params.id, 'Không tìm thấy công việc');
  if (!srcFound) return;
  const src = srcFound.row;

  const id = `task-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const subtasks = parseJson(src.subtasks_json, []).map((st) => ({ ...st, done: false }));
  db.prepare(
    'INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,due_date,tags_json,subtasks_json,cloud_files_json,project_id,source_channel_id,source_message_id,estimate_hours,actual_minutes,completed_at,position,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    orgId,
    `${src.title} (Bản sao)`,
    src.description || '',
    'todo',
    src.priority || 'medium',
    src.assignee_id || req.user.id,
    src.due_date || '',
    src.tags_json || '[]',
    JSON.stringify(subtasks),
    src.cloud_files_json || '[]',
    src.project_id || 'proj-ekotech',
    src.source_channel_id || null,
    null,
    src.estimate_hours ?? 2,
    0,
    null,
    (src.position ?? 0) + 1,
    now,
  );
  const cloned = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
  broadcast('task:created', cloned, null, { orgId: cloned?.org_id || getUserOrgId(req) });
  res.status(201).json(cloned);
});

function userCanScheduleTask(user, existing) {
  if (!user || !existing) return false;
  if (hasPermission(db, user, '*') || ['admin', 'owner', 'manager'].includes(user.role_key)) return true;
  if (existing.created_by && existing.created_by === user.id) return true;
  const parsed = parseJson(existing.assignee_ids_json, []);
  const ids = Array.isArray(parsed) && parsed.length > 0 ? parsed : (existing.assignee_id ? [existing.assignee_id] : []);
  return ids.includes(user.id);
}

app.patch('/api/tasks/:id', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = loadEditableTask(req, res, req.params.id);
  if (!existing) return;
  const b = req.body || {};
  let nextTaskCloudRefs = null;
  if (b.cloud_files !== undefined) {
    const resolved = resolveCloudFileRefs(db, { user: req.user, orgId, refs: b.cloud_files, previous: parseJson(existing.cloud_files_json, []) });
    if (!resolved.ok) return sendCloudRefError(res, resolved);
    nextTaskCloudRefs = resolved.refs;
  }
  if (b.visibility !== undefined) {
    if (!TASK_VISIBILITIES.includes(String(b.visibility))) {
      return res.status(400).json({ error: 'Chế độ hiển thị công việc không hợp lệ' });
    }
    if (String(b.visibility) !== (existing.visibility || 'org') && !canChangeTaskVisibility(buildTaskAccessContext(db, req.user, orgId), existing)) {
      return res.status(403).json({ error: 'Chỉ người tạo, người được giao hoặc quản trị viên mới đổi được chế độ hiển thị', code: 'TASK_VISIBILITY_FORBIDDEN' });
    }
  }
  const currVersion = Number(existing.version || 1);
  if (b.expected_version !== undefined && Number(b.expected_version) !== currVersion) {
    return res.status(409).json({
      error: 'Công việc vừa được đồng đội cập nhật, vui lòng tải lại bản mới nhất',
      current_version: currVersion,
      latest: serializeTask(existing),
    });
  }
  if (b.status !== undefined && !['todo', 'doing', 'in_progress', 'review', 'done'].includes(String(b.status))) {
    return res.status(400).json({ error: 'Trạng thái công việc không hợp lệ' });
  }
  if (b.priority !== undefined && !['low', 'medium', 'high', 'urgent'].includes(String(b.priority))) {
    return res.status(400).json({ error: 'Mức độ ưu tiên không hợp lệ' });
  }
  if (b.due_date !== undefined && b.due_date !== null && String(b.due_date) !== '') {
    const dueStr = String(b.due_date).trim();
    if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(dueStr) || Number.isNaN(Date.parse(dueStr.slice(0, 10)))) {
      return res.status(400).json({ error: 'Định dạng hạn chót (due_date) phải là YYYY-MM-DD' });
    }
  }
  if ((b.due_date !== undefined || b.due_time !== undefined) && !userCanScheduleTask(req.user, existing)) {
    return res.status(403).json({ error: 'Chỉ người được giao, người tạo hoặc quản lý mới đổi được hạn' });
  }
  if (b.project_id !== undefined && b.project_id !== null && String(b.project_id) !== '') {
    const projRow = requireOrgRow(db, 'task_projects', String(b.project_id), orgId);
    if (!projRow) {
      return res.status(404).json({ error: 'Không tìm thấy dự án trong tổ chức' });
    }
  }
  if (b.completion_mode !== undefined && !VALID_COMPLETION_MODES.includes(String(b.completion_mode))) {
    return res.status(400).json({ error: 'Chế độ hoàn thành không hợp lệ' });
  }
  if (b.reminder_rule !== undefined && !VALID_REMINDER_RULES.includes(String(b.reminder_rule))) {
    return res.status(400).json({ error: 'Quy tắc nhắc việc không hợp lệ' });
  }
  if (b.recurrence_rule !== undefined && !VALID_RECURRENCE_RULES.includes(String(b.recurrence_rule))) {
    return res.status(400).json({ error: 'Quy tắc lặp lại không hợp lệ' });
  }

  // Custom status: picking one sets the category; changing the category drops a label that no longer fits.
  let nextCustomStatusId = existing.custom_status_id || null;
  let pickedCustomStatus = null;
  if (b.custom_status_id !== undefined) {
    if (b.custom_status_id === null || b.custom_status_id === '') {
      nextCustomStatusId = null;
    } else {
      pickedCustomStatus = resolveStatusForTask(db, orgId, b.custom_status_id, existing.id);
      if (!pickedCustomStatus) {
        return res.status(400).json({ error: 'Trạng thái này không dùng được cho công việc', code: 'TASK_STATUS_INVALID' });
      }
      nextCustomStatusId = pickedCustomStatus.id;
      if (b.status === undefined || normalizeStatusCategory(b.status) !== pickedCustomStatus.category) {
        b.status = pickedCustomStatus.category;
      }
    }
  } else if (b.status !== undefined && nextCustomStatusId) {
    const cur = db.prepare('SELECT category FROM task_statuses WHERE id = ?').get(nextCustomStatusId);
    if (!cur || cur.category !== normalizeStatusCategory(b.status)) nextCustomStatusId = null;
  }

  const prevAssignees = parseJson(existing.assignee_ids_json, []);
  const existingAssignees = Array.isArray(prevAssignees) && prevAssignees.length > 0 ? prevAssignees : (existing.assignee_id ? [existing.assignee_id] : []);
  let nextAssignees = existingAssignees;
  if (b.assignee_ids !== undefined) {
    nextAssignees = normalizeOrgUserIds(db, orgId, b.assignee_ids, req.user.id);
  } else if (b.assignee_id !== undefined) {
    nextAssignees = b.assignee_id ? normalizeOrgUserIds(db, orgId, [b.assignee_id], req.user.id) : [];
  }
  const nextPrimaryAssignee = nextAssignees[0] || (b.assignee_id !== undefined ? b.assignee_id : existing.assignee_id);

  const existingFollowers = parseJson(existing.follower_ids_json, []);
  const nextFollowers = b.follower_ids !== undefined ? normalizeOrgUserIds(db, orgId, b.follower_ids, null) : existingFollowers;
  const nextCompletionMode = b.completion_mode !== undefined ? String(b.completion_mode) : (existing.completion_mode || 'any');

  const existingSubs = parseJson(existing.subtasks_json, []);
  let nextSubs = existingSubs;
  let newlyAssignedSubs = [];
  if (b.subtasks !== undefined) {
    const resSub = normalizeSubtasks(db, orgId, b.subtasks, existingSubs, req.user.id);
    nextSubs = resSub.subtasks;
    newlyAssignedSubs = resSub.newlyAssigned;
  }

  const nextStartDate = b.start_date !== undefined ? (b.start_date && /^\d{4}-\d{2}-\d{2}$/.test(String(b.start_date)) ? String(b.start_date) : null) : existing.start_date;
  const nextStartTime = b.start_time !== undefined ? (b.start_time && /^\d{2}:\d{2}$/.test(String(b.start_time)) ? String(b.start_time) : null) : existing.start_time;
  const nextDueDate = b.due_date !== undefined ? String(b.due_date || '') : existing.due_date;
  const nextDueTime = b.due_time !== undefined ? (b.due_time && /^\d{2}:\d{2}$/.test(String(b.due_time)) ? String(b.due_time) : null) : existing.due_time;
  const nextReminderRule = b.reminder_rule !== undefined ? String(b.reminder_rule) : (existing.reminder_rule || 'none');

  const scheduleOrReminderChanged =
    b.due_date !== undefined || b.due_time !== undefined || b.reminder_rule !== undefined || b.custom_reminder_at !== undefined;
  const nextReminderAt = scheduleOrReminderChanged
    ? computeReminderAt({
        dueDate: nextDueDate,
        dueTime: nextDueTime,
        reminderRule: nextReminderRule,
        customReminderAt: b.custom_reminder_at,
      })
    : existing.reminder_at;
  const nextReminderSentAt = scheduleOrReminderChanged ? null : existing.reminder_sent_at;

  const nextRecurrenceRule = b.recurrence_rule !== undefined ? String(b.recurrence_rule) : (existing.recurrence_rule || 'none');
  const existingRecCfg = parseJson(existing.recurrence_config_json, {});
  const nextRecCfg = b.recurrence_config !== undefined ? { ...existingRecCfg, ...b.recurrence_config } : existingRecCfg;
  let nextSeriesId = existing.recurrence_series_id || null;
  if (nextRecurrenceRule !== 'none' && !nextSeriesId) {
    nextSeriesId = `rser-${uuid().slice(0, 8)}`;
    if (!nextRecCfg.occurrence_index) nextRecCfg.occurrence_index = 1;
  }

  const nextVersion = currVersion + 1;
  const nextStatus = b.status ?? existing.status;
  const completedAt = nextStatus === 'done' ? (existing.completed_at || new Date().toISOString()) : (b.status !== undefined ? null : existing.completed_at);

  const nextPos = b.position !== undefined && !Number.isNaN(Number(b.position)) ? Number(b.position) : existing.position;
  db.prepare(
    `UPDATE tasks SET
      title=?, description=?, status=?, priority=?, assignee_id=?, assignee_ids_json=?,
      follower_ids_json=?, completion_mode=?, start_date=?, start_time=?, due_date=?, due_time=?,
      reminder_rule=?, reminder_at=?, reminder_sent_at=?, tags_json=?, subtasks_json=?,
      cloud_files_json=?, project_id=?, recurrence_rule=?, recurrence_config_json=?, recurrence_series_id=?,
      estimate_hours=?, completed_at=?, position=?, version=?
     WHERE id=?`,
  ).run(
    b.title ?? existing.title,
    b.description ?? existing.description,
    nextStatus,
    b.priority ?? existing.priority,
    nextPrimaryAssignee,
    JSON.stringify(nextAssignees),
    JSON.stringify(nextFollowers),
    nextCompletionMode,
    nextStartDate,
    nextStartTime,
    nextDueDate,
    nextDueTime,
    nextReminderRule,
    nextReminderAt,
    nextReminderSentAt,
    b.tags !== undefined ? JSON.stringify(b.tags) : existing.tags_json,
    JSON.stringify(nextSubs),
    nextTaskCloudRefs ? JSON.stringify(nextTaskCloudRefs) : (existing.cloud_files_json || '[]'),
    b.project_id !== undefined ? b.project_id : (existing.project_id || 'proj-ekotech'),
    nextRecurrenceRule,
    JSON.stringify(nextRecCfg),
    nextSeriesId,
    b.estimate_hours !== undefined ? b.estimate_hours : existing.estimate_hours,
    completedAt,
    nextPos,
    nextVersion,
    req.params.id,
  );
  if ((existing.custom_status_id || null) !== nextCustomStatusId) {
    db.prepare('UPDATE tasks SET custom_status_id = ? WHERE id = ?').run(nextCustomStatusId, req.params.id);
  }
  if (b.visibility !== undefined && String(b.visibility) !== (existing.visibility || 'org')) {
    db.prepare('UPDATE tasks SET visibility = ? WHERE id = ?').run(String(b.visibility), req.params.id);
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: req.params.id,
      actorId: req.user.id,
      action: 'visibility_changed',
      summary: String(b.visibility) === 'private' ? 'đã chuyển công việc sang riêng tư' : 'đã mở công việc cho cả tổ chức',
      meta: { visibility: String(b.visibility) },
    });
  }
  const updatedRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
  const updated = serializeTask(updatedRow);
  broadcast('task:updated', updated, null, { orgId });
  if (pickedCustomStatus && (existing.custom_status_id || null) !== pickedCustomStatus.id) {
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'custom_status_changed',
      summary: `đã chuyển sang trạng thái "${pickedCustomStatus.name}"`,
      meta: { custom_status_id: pickedCustomStatus.id },
    });
  }

  // R26: Record chronological activity log entries for every meaningful field change
  if (b.title !== undefined && String(b.title).trim() !== String(existing.title || '').trim()) {
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'title_changed',
      summary: `đã đổi tiêu đề thành "${updated.title}"`,
      meta: { from: existing.title, to: updated.title },
    });
  }
  if (existing.status !== nextStatus) {
    const statusLabels = { todo: 'Cần làm', doing: 'Đang làm', in_progress: 'Đang làm', review: 'Chờ duyệt', done: 'Hoàn thành' };
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: nextStatus === 'done' ? 'completed' : existing.status === 'done' ? 'reopened' : 'status_changed',
      summary:
        nextStatus === 'done'
          ? 'đã hoàn thành công việc'
          : existing.status === 'done'
            ? `đã mở lại công việc (${statusLabels[nextStatus] || nextStatus})`
            : `đã chuyển trạng thái sang ${statusLabels[nextStatus] || nextStatus}`,
      meta: { from: existing.status, to: nextStatus },
    });
  }
  if ((existing.due_date || '') !== (nextDueDate || '') || (existing.due_time || '') !== (nextDueTime || '') || (existing.start_date || '') !== (nextStartDate || '')) {
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'schedule_changed',
      summary: nextDueDate
        ? `đã đặt thời hạn ${nextStartDate ? `${nextStartDate} → ` : ''}${nextDueDate}${nextDueTime ? ` ${nextDueTime}` : ''}`
        : 'đã xóa ngày đến hạn',
      meta: { from_due: existing.due_date || null, to_due: nextDueDate || null, to_start: nextStartDate || null },
    });
  }
  if (b.assignee_ids !== undefined || b.assignee_id !== undefined) {
    if (JSON.stringify(existingAssignees) !== JSON.stringify(nextAssignees)) {
      const names = nextAssignees.map((uid) => db.prepare('SELECT name FROM users WHERE id = ?').get(uid)?.name || uid);
      recordTaskActivity(db, broadcast, {
        orgId,
        taskId: updated.id,
        actorId: req.user.id,
        action: 'assignees_changed',
        summary: names.length ? `đã cập nhật chủ sở hữu: ${names.join(', ')}` : 'đã gỡ chủ sở hữu',
        meta: { from: existingAssignees, to: nextAssignees },
      });
    }
  }
  if (b.priority !== undefined && b.priority !== existing.priority) {
    const pLabels = { urgent: 'Khẩn cấp', high: 'Cao', medium: 'Trung bình', low: 'Thấp' };
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'priority_changed',
      summary: `đã đổi mức ưu tiên sang ${pLabels[updated.priority] || updated.priority}`,
      meta: { from: existing.priority, to: updated.priority },
    });
  }
  if (b.subtasks !== undefined && JSON.stringify(existingSubs) !== JSON.stringify(nextSubs)) {
    const added = nextSubs.filter((s) => !existingSubs.some((o) => o.id === s.id));
    const removed = existingSubs.filter((o) => !nextSubs.some((s) => s.id === o.id));
    const toggled = nextSubs.filter((s) => {
      const prev = existingSubs.find((o) => o.id === s.id);
      return prev && Boolean(prev.done) !== Boolean(s.done);
    });
    let summary = 'đã cập nhật tác vụ con';
    if (added.length === 1 && removed.length === 0) summary = `đã thêm tác vụ con "${added[0].text}"`;
    else if (removed.length === 1 && added.length === 0) summary = `đã xóa tác vụ con "${removed[0].text}"`;
    else if (toggled.length === 1) summary = `${toggled[0].done ? 'đã hoàn thành' : 'đã mở lại'} tác vụ con "${toggled[0].text}"`;
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'subtasks_updated',
      summary,
      meta: { total: nextSubs.length, done: nextSubs.filter((s) => s.done).length },
    });
  }
  if (nextTaskCloudRefs && String(existing.cloud_files_json || '[]') !== JSON.stringify(nextTaskCloudRefs)) {
    const oldFiles = parseJson(existing.cloud_files_json, []);
    const newFiles = Array.isArray(b.cloud_files) ? b.cloud_files : [];
    const diffSummary =
      newFiles.length > oldFiles.length
        ? `đã đính kèm tệp (${newFiles[newFiles.length - 1]?.name || newFiles.length})`
        : newFiles.length < oldFiles.length
          ? 'đã gỡ tệp đính kèm'
          : 'đã cập nhật tệp đính kèm';
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'attachments_updated',
      summary: diffSummary,
      meta: { count: newFiles.length },
    });
  }
  if (b.follower_ids !== undefined && JSON.stringify(existingFollowers) !== JSON.stringify(nextFollowers)) {
    recordTaskActivity(db, broadcast, {
      orgId,
      taskId: updated.id,
      actorId: req.user.id,
      action: 'followers_changed',
      summary: `đã cập nhật người theo dõi (${nextFollowers.length})`,
      meta: { follower_ids: nextFollowers },
    });
  }

  // Notify newly added owners, followers, and subtask owners
  const prevOwnerSet = new Set(existingAssignees);
  const prevFollowerSet = new Set(Array.isArray(existingFollowers) ? existingFollowers : []);
  const notified = new Set([req.user.id]);
  for (const uid of nextAssignees) {
    if (!prevOwnerSet.has(uid) && !notified.has(uid)) {
      notified.add(uid);
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'task',
        title: `Bạn được thêm làm chủ sở hữu: ${updated.title}`,
        body: `${req.user.name} vừa giao thêm bạn phụ trách công việc này.`,
        target_tab: 'tasks',
        target_id: updated.id,
      });
    }
  }
  for (const uid of nextFollowers) {
    if (!prevFollowerSet.has(uid) && !notified.has(uid)) {
      notified.add(uid);
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'task',
        title: `Theo dõi công việc: ${updated.title}`,
        body: `${req.user.name} đã thêm bạn làm người theo dõi công việc.`,
        target_tab: 'tasks',
        target_id: updated.id,
      });
    }
  }
  for (const subItem of newlyAssignedSubs) {
    if (!notified.has(subItem.userId)) {
      notified.add(subItem.userId);
      createNotification(db, broadcast, {
        user_id: subItem.userId,
        org_id: orgId,
        type: 'task',
        title: `Tác vụ con mới: ${subItem.subtaskText}`,
        body: `${req.user.name} vừa giao bạn tác vụ con trong "${updated.title}".`,
        target_tab: 'tasks',
        target_id: updated.id,
      });
    }
  }

  let spawnedNext = null;
  if (existing.status !== 'done' && nextStatus === 'done') {
    const dependents = db
      .prepare('SELECT t.id, t.title, t.assignee_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on_task_id = ?')
      .all(existing.id);
    for (const dep of dependents) {
      const stillBlocked = db
        .prepare("SELECT 1 FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND t.status != 'done'")
        .get(dep.id);
      if (!stillBlocked && dep.assignee_id) {
        createNotification(db, broadcast, {
          user_id: dep.assignee_id,
          org_id: orgId,
          type: 'task',
          title: `Đã có thể bắt đầu: ${dep.title}`,
          body: `“${existing.title}” vừa hoàn thành, việc của bạn không còn bị chặn.`,
          target_tab: 'tasks',
          target_id: dep.id,
        });
      }
    }
    dispatchWebhookEvent(db, orgId, 'task.completed', { id: updated.id, title: updated.title, assignee_id: updated.assignee_id });
    if (nextRecurrenceRule !== 'none') {
      spawnedNext = spawnNextRecurringInstance({ db, taskRow: updatedRow, broadcast, createNotification, serializeTask });
    }
  }
  res.json(spawnedNext ? { ...updated, spawned_next_task: spawnedNext } : updated);
});

app.post('/api/tasks/:id/toggle-member-done', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = loadEditableTask(req, res, req.params.id, 'Không tìm thấy công việc');
  if (!existing) return;
  const now = new Date().toISOString();
  const parsedOwners = parseJson(existing.assignee_ids_json, []);
  const owners = Array.isArray(parsedOwners) && parsedOwners.length > 0 ? parsedOwners : (existing.assignee_id ? [existing.assignee_id] : []);
  const mode = existing.completion_mode === 'all' ? 'all' : 'any';

  let nextCompletedBy = parseJson(existing.completed_by_json, []);
  if (!Array.isArray(nextCompletedBy)) nextCompletedBy = [];
  let nextStatus = existing.status;
  let completedAt = existing.completed_at;
  let spawnedNext = null;

  if (mode === 'all') {
    if (!owners.includes(req.user.id)) {
      return res.status(403).json({ error: 'Chỉ chủ sở hữu được phân công mới xác nhận được phần việc của mình' });
    }
    const alreadyDone = nextCompletedBy.some((entry) => entry.user_id === req.user.id);
    if (alreadyDone) {
      nextCompletedBy = nextCompletedBy.filter((entry) => entry.user_id !== req.user.id);
      if (nextStatus === 'done') {
        nextStatus = 'in_progress';
        completedAt = null;
      }
    } else {
      nextCompletedBy = [...nextCompletedBy, { user_id: req.user.id, completed_at: now }];
      const doneSet = new Set(nextCompletedBy.map((e) => e.user_id));
      const allOwnersDone = owners.length > 0 && owners.every((uid) => doneSet.has(uid));
      if (allOwnersDone) {
        nextStatus = 'done';
        completedAt = completedAt || now;
      } else {
        if (nextStatus === 'todo') nextStatus = 'in_progress';
        for (const uid of owners) {
          if (!doneSet.has(uid) && uid !== req.user.id) {
            createNotification(db, broadcast, {
              user_id: uid,
              org_id: orgId,
              type: 'task',
              title: `${req.user.name} đã xong phần của mình`,
              body: `Còn bạn để hoàn tất công việc đồng sở hữu "${existing.title}".`,
              target_tab: 'tasks',
              target_id: existing.id,
            });
          }
        }
      }
    }
  } else {
    const turningDone = existing.status !== 'done';
    nextStatus = turningDone ? 'done' : 'in_progress';
    completedAt = turningDone ? (existing.completed_at || now) : null;
    nextCompletedBy = turningDone ? [{ user_id: req.user.id, completed_at: now }] : [];
  }

  if (nextStatus === 'done' && existing.status !== 'done' && req.query.force !== '1') {
    const open = db
      .prepare("SELECT t.title FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND t.status != 'done'")
      .all(existing.id);
    if (open.length) {
      return res.status(409).json({
        error: `Chưa thể hoàn thành: còn bị chặn bởi “${open[0].title}”${open.length > 1 ? ` và ${open.length - 1} việc khác` : ''}`,
      });
    }
  }

  const nextVersion = Number(existing.version || 1) + 1;
  db.prepare('UPDATE tasks SET status = ?, completed_at = ?, completed_by_json = ?, version = ? WHERE id = ?').run(
    nextStatus,
    completedAt,
    JSON.stringify(nextCompletedBy),
    nextVersion,
    existing.id,
  );
  const updatedRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(existing.id);
  const updated = serializeTask(updatedRow);
  recordTaskActivity(db, broadcast, {
    orgId,
    taskId: existing.id,
    actorId: req.user.id,
    action: nextStatus === 'done' ? 'completed' : existing.status === 'done' ? 'reopened' : 'member_completed',
    summary:
      nextStatus === 'done'
        ? 'đã đánh dấu hoàn thành công việc'
        : existing.status === 'done'
          ? 'đã mở lại công việc'
          : 'đã cập nhật xác nhận hoàn thành thành viên',
    meta: { status: nextStatus, completed_by: nextCompletedBy.length },
  });
  broadcast('task:updated', updated, null, { orgId });

  if (existing.status !== 'done' && nextStatus === 'done') {
    const dependents = db
      .prepare('SELECT t.id, t.title, t.assignee_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on_task_id = ?')
      .all(existing.id);
    for (const dep of dependents) {
      const stillBlocked = db
        .prepare("SELECT 1 FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND t.status != 'done'")
        .get(dep.id);
      if (!stillBlocked && dep.assignee_id) {
        createNotification(db, broadcast, {
          user_id: dep.assignee_id,
          org_id: orgId,
          type: 'task',
          title: `Đã có thể bắt đầu: ${dep.title}`,
          body: `“${existing.title}” vừa hoàn thành, việc của bạn không còn bị chặn.`,
          target_tab: 'tasks',
          target_id: dep.id,
        });
      }
    }
    dispatchWebhookEvent(db, orgId, 'task.completed', { id: updated.id, title: updated.title, assignee_id: updated.assignee_id });
    if ((updatedRow.recurrence_rule || 'none') !== 'none') {
      spawnedNext = spawnNextRecurringInstance({ db, taskRow: updatedRow, broadcast, createNotification, serializeTask });
    }
  }

  res.json(spawnedNext ? { ...updated, spawned_next_task: spawnedNext } : updated);
});

app.post('/api/tasks/:id/subtasks/:subId/promote', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = loadEditableTask(req, res, req.params.id, 'Không tìm thấy công việc cha');
  if (!existing) return;
  const subtasks = parseJson(existing.subtasks_json, []);
  const idx = Array.isArray(subtasks) ? subtasks.findIndex((s) => s.id === req.params.subId) : -1;
  if (idx < 0) return res.status(404).json({ error: 'Không tìm thấy tác vụ con' });

  const sub = subtasks[idx];
  if (sub.promoted_task_id) {
    const already = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(sub.promoted_task_id, orgId);
    if (already) {
      return res.json({ task: serializeTask(already), parent_task: serializeTask(existing), already_promoted: true });
    }
  }

  const now = new Date().toISOString();
  const newId = `task-${uuid().slice(0, 8)}`;
  const subAssignees = normalizeOrgUserIds(db, orgId, sub.assignee_ids || [], existing.assignee_id || req.user.id);
  const primaryOwner = subAssignees[0] || req.user.id;
  const dueDate = sub.due_date || existing.due_date || '';
  const dueTime = sub.due_time || existing.due_time || null;
  const priority = ['low', 'medium', 'high', 'urgent'].includes(sub.priority) ? sub.priority : (existing.priority || 'medium');

  db.prepare(
    `INSERT INTO tasks (
      id,org_id,title,description,status,priority,assignee_id,assignee_ids_json,
      follower_ids_json,completion_mode,completed_by_json,due_date,due_time,
      tags_json,subtasks_json,cloud_files_json,project_id,source_channel_id,parent_task_id,estimate_hours,actual_minutes,position,created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    newId,
    orgId,
    sub.text,
    sub.notes || `Tách từ tác vụ con của "${existing.title}"`,
    sub.done ? 'done' : 'todo',
    priority,
    primaryOwner,
    JSON.stringify(subAssignees),
    '[]',
    'any',
    '[]',
    dueDate,
    dueTime,
    JSON.stringify(['tác-vụ-con']),
    '[]',
    '[]',
    existing.project_id || 'proj-ekotech',
    existing.source_channel_id || null,
    existing.id,
    1,
    0,
    0,
    now,
  );

  const nextSubs = subtasks.slice();
  nextSubs[idx] = { ...sub, promoted_task_id: newId };
  db.prepare('UPDATE tasks SET subtasks_json = ?, version = ? WHERE id = ?').run(
    JSON.stringify(nextSubs),
    Number(existing.version || 1) + 1,
    existing.id,
  );

  autoLinkEntities(db, {
    orgId,
    sourceType: 'task',
    sourceId: existing.id,
    targetType: 'task',
    targetId: newId,
    label: 'Nâng cấp từ tác vụ con',
    actorId: req.user.id,
  });

  const promotedTask = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(newId));
  const updatedParent = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(existing.id));

  recordTaskActivity(db, broadcast, {
    orgId,
    taskId: existing.id,
    actorId: req.user.id,
    action: 'subtask_promoted',
    summary: `đã nâng cấp tác vụ con "${sub.text}" thành công việc độc lập`,
    meta: { promoted_task_id: newId },
  });
  broadcast('task:created', promotedTask, null, { orgId });
  broadcast('task:updated', updatedParent, null, { orgId });

  for (const uid of subAssignees) {
    if (uid !== req.user.id) {
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'task',
        title: `Tác vụ con được nâng cấp: ${promotedTask.title}`,
        body: `${req.user.name} đã nâng cấp tác vụ con thành công việc độc lập.`,
        target_tab: 'tasks',
        target_id: promotedTask.id,
      });
    }
  }

  res.status(201).json({ task: promotedTask, parent_task: updatedParent });
});

app.get('/api/tasks/done-history', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
  if (!before) return res.status(400).json({ error: 'Thiếu mốc thời gian' });
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
  const page = loadDoneTasksPage(req.user, orgId, { before, limit });
  const last = page.rows[page.rows.length - 1];
  res.json({
    items: page.rows.map(serializeTask),
    next_cursor: page.has_more && last ? last.completed_at || last.created_at : null,
  });
});

app.post('/api/tasks/reminders/run-now', requirePermission(db, 'task:write'), (req, res) => {
  const result = runScheduledTaskReminders({ db, broadcast, createNotification, serializeTask });
  res.json({ ok: true, ...result });
});

app.post('/api/tasks/:id/comments', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const visibleFound = loadVisibleTask(req, res, req.params.id);
  if (!visibleFound) return;
  const existing = visibleFound.row;
  const content = String(req.body?.content || '').trim();
  const resolvedAttachments = resolveCloudFileRefs(db, { user: req.user, orgId, refs: req.body?.attachments, max: 10 });
  if (!resolvedAttachments.ok) return sendCloudRefError(res, resolvedAttachments);
  const attachments = resolvedAttachments.refs;
  if (!content && attachments.length === 0) {
    return res.status(400).json({ error: 'Nội dung bình luận hoặc tệp đính kèm không được trống' });
  }

  const mentions = extractTaskCommentMentions(orgId, content, req.body?.mentions);
  const id = `tcmt-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO task_comments (id,task_id,user_id,content,attachments_json,mentions_json,edited_at,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, req.params.id, req.user.id, content, JSON.stringify(attachments), JSON.stringify(mentions), null, now);

  // Auto-add mentioned users to task followers
  if (mentions.length > 0) {
    const prevFollowers = parseJson(existing.follower_ids_json, []);
    const nextFollowers = Array.from(new Set([...(Array.isArray(prevFollowers) ? prevFollowers : []), ...mentions]));
    if (nextFollowers.length !== (Array.isArray(prevFollowers) ? prevFollowers.length : 0)) {
      db.prepare('UPDATE tasks SET follower_ids_json = ?, version = COALESCE(version, 1) + 1 WHERE id = ?')
        .run(JSON.stringify(nextFollowers), existing.id);
    }
    for (const uid of mentions) {
      if (uid === req.user.id) continue;
      createNotification(db, broadcast, {
        user_id: uid,
        org_id: orgId,
        type: 'mention',
        title: `${req.user.name} đã nhắc đến bạn trong "${existing.title}"`,
        body: content ? content.slice(0, 140) : 'Đã gửi tệp đính kèm trong bình luận công việc',
        target_tab: 'tasks',
        target_id: existing.id,
      });
    }
  }

  const comment = enrichTaskCommentRow(db.prepare('SELECT * FROM task_comments WHERE id = ?').get(id));
  const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id));
  broadcast('task:comment_created', comment, null, { orgId });
  broadcast('task:updated', task, null, { orgId });
  res.status(201).json({ comment, task });
});

app.patch('/api/tasks/:id/comments/:commentId', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const visibleFound = loadVisibleTask(req, res, req.params.id);
  if (!visibleFound) return;
  const existing = visibleFound.row;
  const cRow = db.prepare('SELECT * FROM task_comments WHERE id = ? AND task_id = ?').get(req.params.commentId, existing.id);
  if (!cRow) return res.status(404).json({ error: 'Không tìm thấy bình luận' });
  if (cRow.user_id !== req.user.id) {
    return res.status(403).json({ error: 'Chỉ tác giả mới được chỉnh sửa bình luận này' });
  }
  const nextContent = req.body?.content !== undefined ? String(req.body.content).trim() : cRow.content;
  let nextAttachments = parseJson(cRow.attachments_json, []);
  if (req.body?.attachments !== undefined) {
    const resolved = resolveCloudFileRefs(db, { user: req.user, orgId, refs: req.body.attachments, previous: nextAttachments, max: 10 });
    if (!resolved.ok) return sendCloudRefError(res, resolved);
    nextAttachments = resolved.refs;
  }
  if (!nextContent && nextAttachments.length === 0) {
    return res.status(400).json({ error: 'Nội dung bình luận không được trống' });
  }
  const mentions = extractTaskCommentMentions(orgId, nextContent, req.body?.mentions ?? parseJson(cRow.mentions_json, []));
  const now = new Date().toISOString();
  db.prepare('UPDATE task_comments SET content = ?, attachments_json = ?, mentions_json = ?, edited_at = ? WHERE id = ?')
    .run(nextContent, JSON.stringify(nextAttachments), JSON.stringify(mentions), now, cRow.id);
  const comment = enrichTaskCommentRow(db.prepare('SELECT * FROM task_comments WHERE id = ?').get(cRow.id));
  broadcast('task:comment_updated', comment, null, { orgId });
  res.json({ comment });
});

app.delete('/api/tasks/:id/comments/:commentId', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const visibleFound = loadVisibleTask(req, res, req.params.id);
  if (!visibleFound) return;
  const existing = visibleFound.row;
  const cRow = db.prepare('SELECT * FROM task_comments WHERE id = ? AND task_id = ?').get(req.params.commentId, existing.id);
  if (!cRow) return res.status(404).json({ error: 'Không tìm thấy bình luận' });
  if (cRow.user_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Bạn không có quyền xóa bình luận này' });
  }
  db.prepare('DELETE FROM task_comments WHERE id = ?').run(cRow.id);
  const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(existing.id));
  broadcast('task:comment_deleted', { id: cRow.id, task_id: existing.id }, null, { orgId });
  broadcast('task:updated', task, null, { orgId });
  res.json({ ok: true, id: cRow.id, task });
});

app.post('/api/tasks/:id/timer/toggle', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = loadEditableTask(req, res, req.params.id);
  if (!existing) return;
  const now = new Date().toISOString();
  const openLog = db.prepare('SELECT * FROM task_time_logs WHERE task_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(req.params.id);
  if (openLog) {
    const mins = Math.max(1, Math.round((new Date(now).getTime() - new Date(openLog.started_at).getTime()) / 60000));
    db.prepare('UPDATE task_time_logs SET ended_at = ?, duration_minutes = ? WHERE id = ?').run(now, mins, openLog.id);
    db.prepare('UPDATE tasks SET actual_minutes = COALESCE(actual_minutes, 0) + ? WHERE id = ?').run(mins, req.params.id);
    const log = db.prepare('SELECT * FROM task_time_logs WHERE id = ?').get(openLog.id);
    const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id));
    broadcast('task:updated', task, null, { orgId });
    return res.json({ action: 'stopped', log, task });
  }
  const id = `tlog-${uuid().slice(0, 8)}`;
  db.prepare('INSERT INTO task_time_logs (id,task_id,user_id,started_at,ended_at,duration_minutes,note,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, req.params.id, req.user.id, now, null, 0, req.body?.note || 'Bấm giờ trực tiếp', now);
  const log = db.prepare('SELECT * FROM task_time_logs WHERE id = ?').get(id);
  const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id));
  broadcast('task:updated', task, null, { orgId });
  res.status(201).json({ action: 'started', log, task });
});

app.post('/api/tasks/:id/time-logs', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = loadEditableTask(req, res, req.params.id);
  if (!existing) return;
  const mins = Math.max(1, Math.min(2400, Number(req.body?.duration_minutes) || 0));
  const note = String(req.body?.note || 'Ghi nhận thủ công').trim();
  const now = new Date().toISOString();
  const id = `tlog-${uuid().slice(0, 8)}`;
  db.prepare('INSERT INTO task_time_logs (id,task_id,user_id,started_at,ended_at,duration_minutes,note,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, req.params.id, req.user.id, now, now, mins, note, now);
  db.prepare('UPDATE tasks SET actual_minutes = COALESCE(actual_minutes, 0) + ? WHERE id = ?').run(mins, req.params.id);
  const log = db.prepare('SELECT * FROM task_time_logs WHERE id = ?').get(id);
  const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id));
  broadcast('task:updated', task, null, { orgId });
  res.status(201).json({ log, task });
});

// Deleting a task moves it, with the child tasks the caller may edit, to the trash.
function moveTaskToTrash(req, orgId, ctx, row) {
  const result = trashTask(db, { orgId, rootId: row.id, ctx, actorId: req.user.id });
  if (!result) return null;
  broadcast('task:deleted', { id: row.id, parent_task_id: row.parent_task_id || null, trashed: true }, null, { orgId });
  for (const id of result.removedIds.slice(1)) broadcast('task:deleted', { id, trashed: true }, null, { orgId, rollup: false });
  for (const id of result.detachedIds) {
    const detached = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (detached) broadcast('task:updated', serializeTask(detached), null, { orgId });
  }
  writeAudit(db, {
    actor_id: req.user.id,
    org_id: orgId,
    action: 'task.trashed',
    target_type: 'task',
    target_id: row.id,
    detail: { title: row.title, child_count: result.removedIds.length - 1 },
  });
  return result;
}

app.get('/api/tasks/trash', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  purgeExpiredTaskTrash(db);
  const isAdmin = hasPermission(db, req.user, '*');
  const rows = db
    .prepare('SELECT id, org_id, task_id, title, parent_task_id, child_count, created_by, deleted_by, deleted_at FROM task_trash WHERE org_id = ? ORDER BY deleted_at DESC LIMIT 500')
    .all(orgId)
    .filter((r) => canManageTrashEntry(isAdmin, req.user.id, r));
  res.json({ items: rows.map((r) => serializeTrashEntry(db, r)), retention_days: TASK_TRASH_DAYS });
});

function loadTrashEntry(req, res) {
  const orgId = getUserOrgId(req);
  const row = db.prepare('SELECT * FROM task_trash WHERE id = ? AND org_id = ?').get(req.params.trashId, orgId);
  if (!row || !canManageTrashEntry(hasPermission(db, req.user, '*'), req.user.id, row)) {
    res.status(404).json({ error: 'Không tìm thấy công việc trong thùng rác', code: 'TASK_TRASH_NOT_FOUND' });
    return null;
  }
  return row;
}

app.post('/api/tasks/trash/:trashId/restore', requirePermission(db, 'task:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const row = loadTrashEntry(req, res);
  if (!row) return;
  const result = restoreTrashEntry(db, row);
  if (result.conflict) return res.status(409).json({ error: 'Đã có công việc trùng mã, không khôi phục được', code: 'TASK_TRASH_CONFLICT' });
  const restored = result.restoredIds
    .map((id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id))
    .filter(Boolean)
    .map(serializeTask);
  restored.forEach((t, idx) => broadcast('task:created', t, null, { orgId, rollup: idx === 0 }));
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'task.restored', target_type: 'task', target_id: row.task_id, detail: { title: row.title } });
  res.json({ ok: true, task: restored[0] || null, tasks: restored });
});

app.delete('/api/tasks/trash/:trashId', requirePermission(db, 'task:delete'), (req, res) => {
  const orgId = getUserOrgId(req);
  const row = loadTrashEntry(req, res);
  if (!row) return;
  db.prepare('DELETE FROM task_trash WHERE id = ?').run(row.id);
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'task.purged', target_type: 'task', target_id: row.task_id, detail: { title: row.title } });
  res.json({ ok: true, id: row.id });
});

app.delete('/api/tasks/:id', requirePermission(db, 'task:delete'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = loadEditableTask(req, res, req.params.id, 'Không tìm thấy task');
  if (!existing) return;
  const ctx = buildTaskAccessContext(db, req.user, orgId);
  const result = moveTaskToTrash(req, orgId, ctx, existing);
  if (!result) return res.status(404).json({ error: 'Không tìm thấy task' });
  res.json({
    ok: true,
    id: req.params.id,
    trash_id: result.entry.id,
    removed_ids: result.removedIds,
    detached_ids: result.detachedIds,
    retention_days: TASK_TRASH_DAYS,
  });
});

// ===================== PHASE 3: NOTES & WIKI PRO =====================

function notifyAdminPrivateEdit({ user_id, org_id, title, body, kind, id }) {
  createNotification(db, broadcast, {
    user_id,
    org_id,
    type: 'warning',
    title,
    body,
    target_tab: kind === 'doc' ? 'notes' : 'sheets',
    target_type: kind === 'doc' ? 'doc' : 'spreadsheet',
    target_id: id,
  });
}

app.get('/api/docs', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const docType = req.query.type;
  const wantTrash = req.query.trashed === '1';
  if (wantTrash) {
    const cutoff30 = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
    const isAdmin = hasPermission(db, req.user, '*');
    let trashRows = db
      .prepare("SELECT * FROM docs WHERE deleted_at IS NOT NULL AND deleted_at >= ? AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY deleted_at DESC")
      .all(cutoff30, orgId)
      .filter((d) => isAdmin || d.author_id === req.user.id)
      .map(serializeDoc);
    if (docType === 'note' || docType === 'wiki') {
      trashRows = trashRows.filter((d) => d.doc_type === docType);
    }
    return res.json(trashRows);
  }
  const visibleDocs = db
    .prepare("SELECT * FROM docs WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY pinned DESC, updated_at DESC")
    .all(orgId)
    .filter((d) => docAccessLevel(d, req.user, db) !== null);
  // The list carries each doc's content, so log admins seeing others' private docs here.
  recordAdminPrivateListing(db, { kind: 'doc', rows: visibleDocs, user: req.user });
  let rows = visibleDocs.map(serializeDoc);
  if (docType === 'note' || docType === 'wiki') {
    rows = rows.filter((d) => d.doc_type === docType);
  }
  res.json(rows);
});

const docxUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});

app.post('/api/docs/import/docx', requirePermission(db, 'notes:write'), docxUpload.single('file'), async (req, res) => {
  try {
    const orgId = getUserOrgId(req);
    let buffer = req.file?.buffer || null;
    let filename = req.file?.originalname ? decodeUtf8Filename(req.file.originalname) : String(req.body?.filename || 'Tai-lieu.docx');
    if (!buffer && req.body?.base64) {
      const b64 = String(req.body.base64).replace(/^data:[^;]+;base64,/, '');
      buffer = Buffer.from(b64, 'base64');
    }
    if (!buffer || buffer.length === 0) {
      return res.status(400).json({ error: 'Vui lòng chọn tệp Word (.docx) hợp lệ' });
    }
    try {
      assertOrgStorageQuota(db, orgId, buffer.length);
    } catch (qErr) {
      if (qErr?.status === 413 || qErr?.status === 403) {
        return res.status(qErr.status).json({ error: qErr.message, code: qErr.code, quota_bytes: qErr.quota_bytes, used_bytes: qErr.used_bytes });
      }
      throw qErr;
    }
    const parsed = await importDocxBufferToBlocks({ buffer, filename });
    const blocks = normalizeDocBlocks(parsed.blocks);
    const title = String(req.body?.title || parsed.title || 'Tài liệu nhập từ Word').trim();
    const docType = req.body?.doc_type === 'note' ? 'note' : 'wiki';
    const folder = String(req.body?.folder || (docType === 'wiki' ? 'SOP' : 'Chung'));
    const locationSpace = String(req.body?.location_space || 'drive');
    const id = `doc-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const rawBlocksJson = JSON.stringify(blocks);
    const storedBlocksJson =
      process.env.EKOFLOW_FIELD_ENCRYPTION === '1'
        ? encryptField(rawBlocksJson, { db, orgId, aad: `doc:${id}` })
        : rawBlocksJson;

    db.prepare(
      `INSERT INTO docs (id,org_id,title,emoji,category,cover_gradient,blocks_json,author_id,visibility,org_access,updated_at,created_at,doc_type,folder,tags_json,pinned,cloud_files_json,current_version,parent_id,full_width,show_cover,location_space,starred,last_opened_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      title,
      '📄',
      folder,
      'linear-gradient(135deg,#0B1F5C 0%,#0052FF 100%)',
      storedBlocksJson,
      req.user.id,
      'org',
      'edit',
      now,
      now,
      docType,
      folder,
      '[]',
      0,
      '[]',
      1,
      req.body?.parent_id || null,
      0,
      0,
      locationSpace,
      0,
      now,
    );
    db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      `rev-${uuid().slice(0, 8)}`,
      id,
      1,
      title,
      rawBlocksJson,
      req.user.id,
      `Nhập từ Word (${filename})`,
      now,
    );
    resetDocYjsRoom({ db, orgId, docId: id, title, blocks });
    const rawDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(id);
    const doc = serializeDoc(rawDoc);
    broadcast('doc:created', docBroadcastMeta(doc), null, { orgId, docRow: rawDoc });
    res.status(201).json({ ...doc, warnings: parsed.warnings });
  } catch (err) {
    res.status(400).json({ error: `Không thể đọc tệp Word (.docx): ${err?.message || 'Lỗi định dạng'}` });
  }
});

app.get('/api/docs/:id/export/docx', requireAuth, async (req, res) => {
  const orgId = getUserOrgId(req);
  if (req.user.role_key === 'guest' && getOrgDlpPolicies(orgId).blockGuestDownload) {
    return res.status(403).json({ error: 'Quản trị viên đã chặn tài khoản khách tải tệp' });
  }
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId || !docAccessLevel(existing, req.user, db)) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  const doc = serializeDoc(existing);
  const liveBlocks = getLiveDocBlocks({ orgId, docId: existing.id });
  const exportDoc = liveBlocks ? { ...doc, blocks: liveBlocks } : doc;
  const buf = await exportDocToDocxBuffer({
    db,
    doc: exportDoc,
    uploadsDir: UPLOADS_DIR,
    viewer: req.user,
    orgId,
    canReadCloudFile: (cf) =>
      (cf.org_id || 'org-ekotech') === orgId &&
      Number(cf.trashed || 0) === 0 &&
      cloudFileAccessLevel(db, cf, req.user, orgId) !== null,
    canReadUpload: (safeName) => canUserReadUploadFile(req.user, orgId, safeName).allowed,
  });
  const slug = String(exportDoc.title || 'ekodocs')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u1ef9]+/gi, '-')
    .replace(/^-|-$/g, '');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${slug || 'ekodocs'}.docx`)}`);
  res.send(buf);
});

app.post('/api/docs/:id/import/docx', requirePermission(db, 'notes:write'), docxUpload.single('file'), async (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  const level = docAccessLevel(existing, req.user, db);
  if (level !== 'edit' && level !== 'owner') {
    return res.status(403).json({ error: 'Bạn không có quyền nhập nội dung vào tài liệu này' });
  }
  try {
    let buffer = req.file?.buffer || null;
    const filename = req.file?.originalname ? decodeUtf8Filename(req.file.originalname) : String(req.body?.filename || 'Tai-lieu.docx');
    if (!buffer && req.body?.base64) {
      const b64 = String(req.body.base64).replace(/^data:[^;]+;base64,/, '');
      buffer = Buffer.from(b64, 'base64');
    }
    if (!buffer || buffer.length === 0) {
      return res.status(400).json({ error: 'Vui lòng chọn tệp Word (.docx) hợp lệ' });
    }
    try {
      assertOrgStorageQuota(db, orgId, buffer.length);
    } catch (qErr) {
      if (qErr?.status === 413 || qErr?.status === 403) {
        return res.status(qErr.status).json({ error: qErr.message, code: qErr.code, quota_bytes: qErr.quota_bytes, used_bytes: qErr.used_bytes });
      }
      throw qErr;
    }
    const parsed = await importDocxBufferToBlocks({ buffer, filename });
    const blocks = normalizeDocBlocks(parsed.blocks);
    const nextTitle = existing.title?.trim() ? existing.title : parsed.title;
    const nextVer = Number(existing.current_version || 1) + 1;
    const now = new Date().toISOString();
    const rawBlocksJson = JSON.stringify(blocks);
    const storedBlocksJson =
      process.env.EKOFLOW_FIELD_ENCRYPTION === '1'
        ? encryptField(rawBlocksJson, { db, orgId, aad: `doc:${existing.id}` })
        : rawBlocksJson;
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE docs SET title=?, blocks_json=?, current_version=?, updated_at=? WHERE id=?').run(
        nextTitle,
        storedBlocksJson,
        nextVer,
        now,
        existing.id,
      );
      db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)').run(
        `rev-${uuid().slice(0, 8)}`,
        existing.id,
        nextVer,
        nextTitle,
        rawBlocksJson,
        req.user.id,
        `Nhập nội dung từ Word (${filename})`,
        now,
      );
      resetDocYjsRoom({ db, orgId, docId: existing.id, title: nextTitle, blocks });
      db.exec('COMMIT');
    } catch (txErr) {
      try { db.exec('ROLLBACK'); } catch {}
      throw txErr;
    }
    const rawDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(existing.id);
    const doc = serializeDoc(rawDoc);
    broadcast('doc:updated', docBroadcastMeta(doc), null, { orgId, docRow: rawDoc });
    res.json({ doc, warnings: parsed.warnings });
  } catch (err) {
    res.status(400).json({ error: `Không thể đọc tệp Word (.docx): ${err?.message || 'Lỗi định dạng'}` });
  }
});

app.post('/api/docs/:id/apply-template', requirePermission(db, 'notes:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  const level = docAccessLevel(existing, req.user, db);
  if (level !== 'edit' && level !== 'owner') {
    return res.status(403).json({ error: 'Bạn không có quyền áp dụng mẫu cho tài liệu này' });
  }
  const b = req.body || {};
  const nextTitle = b.title !== undefined && String(b.title).trim() ? String(b.title).trim() : existing.title;
  const blocks = normalizeDocBlocks(b.blocks);
  const rawBlocksJson = JSON.stringify(blocks);
  const storedBlocksJson =
    process.env.EKOFLOW_FIELD_ENCRYPTION === '1'
      ? encryptField(rawBlocksJson, { db, orgId, aad: `doc:${existing.id}` })
      : rawBlocksJson;
  const nextVer = Number(existing.current_version || 1) + 1;
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE docs SET title=?, blocks_json=?, current_version=?, updated_at=? WHERE id=?').run(
      nextTitle,
      storedBlocksJson,
      nextVer,
      now,
      existing.id,
    );
    db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      `rev-${uuid().slice(0, 8)}`,
      existing.id,
      nextVer,
      nextTitle,
      rawBlocksJson,
      req.user.id,
      b.template_label ? `Áp dụng mẫu ${b.template_label}` : 'Áp dụng mẫu tài liệu',
      now,
    );
    resetDocYjsRoom({ db, orgId, docId: existing.id, title: nextTitle, blocks });
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    return res.status(500).json({ error: err?.message || 'Lỗi áp dụng mẫu tài liệu' });
  }

  const rawUpdated = db.prepare('SELECT * FROM docs WHERE id = ?').get(existing.id);
  const doc = serializeDoc(rawUpdated);
  broadcast('doc:updated', docBroadcastMeta(doc), null, { orgId, docRow: rawUpdated });
  res.json(doc);
});

app.get('/api/docs/:id/revisions', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== getUserOrgId(req) || !docAccessLevel(existing, req.user, db)) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  const revisions = db.prepare('SELECT * FROM doc_revisions WHERE doc_id = ? ORDER BY version_num DESC').all(req.params.id).map((r) => ({
    ...r,
    blocks: parseJson(r.blocks_json, []),
  }));
  res.json(revisions);
});

app.post('/api/docs/:id/revisions/:revId/restore', requirePermission(db, 'notes:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  const level = docAccessLevel(existing, req.user, db);
  if (level !== 'edit' && level !== 'owner') {
    return res.status(403).json({ error: 'Bạn không có quyền khôi phục phiên bản tài liệu này' });
  }
  const rev = db.prepare('SELECT * FROM doc_revisions WHERE id = ? AND doc_id = ?').get(req.params.revId, req.params.id);
  if (!rev) return res.status(404).json({ error: 'Không tìm thấy phiên bản' });
  const plainRevBlocksJson = String(rev.blocks_json || '').startsWith('ekof1:')
    ? decryptField(rev.blocks_json, { db, orgId, aad: `doc:${existing.id}` })
    : rev.blocks_json;
  const restoredBlocks = normalizeDocBlocks(parseJson(plainRevBlocksJson, []));
  const normalizedPlainJson = JSON.stringify(restoredBlocks);
  const storedBlocksJson =
    process.env.EKOFLOW_FIELD_ENCRYPTION === '1'
      ? encryptField(normalizedPlainJson, { db, orgId, aad: `doc:${existing.id}` })
      : normalizedPlainJson;
  const nextVer = Number(existing.current_version || 1) + 1;
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE docs SET title=?, blocks_json=?, current_version=?, updated_at=? WHERE id=?').run(
      rev.title,
      storedBlocksJson,
      nextVer,
      now,
      req.params.id,
    );
    db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      `rev-${uuid().slice(0, 8)}`,
      req.params.id,
      nextVer,
      rev.title,
      normalizedPlainJson,
      req.user.id,
      `Khôi phục từ v${rev.version_num}`,
      now,
    );
    resetDocYjsRoom({ db, orgId, docId: req.params.id, title: rev.title, blocks: restoredBlocks });
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    return res.status(500).json({ error: err?.message || 'Lỗi khôi phục phiên bản' });
  }

  const rawDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  const doc = serializeDoc(rawDoc);
  const revisions = db.prepare('SELECT * FROM doc_revisions WHERE doc_id = ? ORDER BY version_num DESC').all(req.params.id).map((r) => ({
    ...r,
    blocks: parseJson(r.blocks_json, []),
  }));
  broadcast('doc:updated', docBroadcastMeta(doc), null, { orgId, docRow: rawDoc });
  res.json({ doc, revisions });
});

app.post('/api/docs', requirePermission(db, 'notes:write'), (req, res) => {
  const {
    title = 'Tài liệu không có tiêu đề',
    emoji = '📄',
    category = 'SOP',
    doc_type = 'wiki',
    folder = 'SOP',
    visibility = 'org',
    org_access = 'view',
    tags = [],
    pinned = false,
    starred = false,
    location_space = 'drive',
    parent_id = null,
    full_width = false,
    show_cover = false,
    cloud_files = [],
    cover_gradient = 'linear-gradient(135deg,#0B1F5C 0%,#0052FF 100%)',
    blocks = [{ id: uuid().slice(0, 6), type: 'p', text: '' }],
    channel_id = null,
  } = req.body || {};
  const id = `doc-${uuid().slice(0, 8)}`;
  const orgId = getUserOrgId(req);
  const docCloudRefs = resolveCloudFileRefs(db, { user: req.user, orgId, refs: cloud_files });
  if (!docCloudRefs.ok) return sendCloudRefError(res, docCloudRefs);
  const now = new Date().toISOString();
  const safeVis = ['org', 'restricted', 'private'].includes(visibility) ? visibility : 'org';
  const safeOrgAccess = org_access === 'edit' ? 'edit' : 'view';
  const rawBlocksJson = JSON.stringify(blocks);
  const docSizeErr = checkDocBlocksLimits(blocks, rawBlocksJson);
  if (docSizeErr) return res.status(docSizeErr.status).json({ error: docSizeErr.error, code: docSizeErr.code });
  const docQuotaErr = officeQuotaError(orgId, Buffer.byteLength(rawBlocksJson, 'utf8'));
  if (docQuotaErr) return res.status(docQuotaErr.status).json(docQuotaErr.body);
  const storedBlocksJson = process.env.EKOFLOW_FIELD_ENCRYPTION === '1'
    ? encryptField(rawBlocksJson, { db, orgId, aad: `doc:${id}` })
    : rawBlocksJson;
  db.prepare(`INSERT INTO docs (id,org_id,title,emoji,category,cover_gradient,blocks_json,author_id,visibility,org_access,updated_at,created_at,doc_type,folder,tags_json,pinned,cloud_files_json,current_version,parent_id,full_width,show_cover,location_space,starred,last_opened_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, orgId, title, emoji, category, cover_gradient, storedBlocksJson, req.user.id, safeVis, safeOrgAccess, now, now, doc_type === 'note' ? 'note' : 'wiki', folder || category, JSON.stringify(tags), pinned ? 1 : 0, JSON.stringify(docCloudRefs.refs), 1, parent_id || null, full_width ? 1 : 0, show_cover ? 1 : 0, location_space || 'drive', starred ? 1 : 0, now);
  db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(`rev-${uuid().slice(0, 8)}`, id, 1, title, rawBlocksJson, req.user.id, 'Khởi tạo tài liệu', now);
  resetDocYjsRoom({ db, orgId, docId: id, title, blocks });
  const rawDoc = db.prepare('SELECT * FROM docs WHERE id = ?').get(id);
  const doc = serializeDoc(rawDoc);
  broadcast('doc:created', docBroadcastMeta(doc), null, { orgId, docRow: rawDoc });
  if (channel_id) {
    const targetCh = db.prepare("SELECT * FROM channels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?").get(channel_id, orgId);
    if (targetCh && canAccessChannel(targetCh, req.user)) {
      const msgId = `msg-${uuid().slice(0, 8)}`;
      db.prepare(`INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(msgId, targetCh.id, req.user.id, `Chia sẻ tài liệu: ${doc.title}`, 'doc', JSON.stringify({ docId: doc.id, title: doc.title, emoji: doc.emoji, category: doc.category }), '[]', '{}', 0, now);
      const rawCardMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
      broadcast('message:created', serializeMessageForBroadcast(rawCardMsg), null, { orgId });
    }
  }
  res.status(201).json(doc);
});

app.patch('/api/docs/:id', requirePermission(db, 'notes:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  const level = docAccessLevel(existing, req.user, db);
  if (level !== 'edit' && level !== 'owner') {
    return res.status(403).json({ error: 'Bạn chỉ có quyền xem/bình luận, không được chỉnh sửa tài liệu này' });
  }
  const b = req.body || {};
  let nextDocCloudRefs = null;
  if (b.cloud_files !== undefined) {
    const resolved = resolveCloudFileRefs(db, { user: req.user, orgId, refs: b.cloud_files, previous: parseJson(existing.cloud_files_json, []) });
    if (!resolved.ok) return sendCloudRefError(res, resolved);
    nextDocCloudRefs = resolved.refs;
  }
  recordAdminPrivateAccess(db, { kind: 'doc', row: existing, user: req.user, mode: 'edit', via: 'api', notify: notifyAdminPrivateEdit });
  const currVer = Number(existing.current_version || 1);
  if (b.expected_version !== undefined && Number(b.expected_version) !== currVer) {
    return res.status(409).json({
      error: 'Tài liệu vừa được đồng đội cập nhật, vui lòng tải lại phiên bản mới nhất',
      current_version: currVer,
      latest: serializeDoc(existing),
    });
  }
  const nextTitle = b.title ?? existing.title;
  const decryptedExisting = serializeDoc(existing);
  const prevBlocksJson = decryptedExisting?.blocks_json || existing.blocks_json;
  const plainNextBlocksJson = b.blocks !== undefined ? JSON.stringify(b.blocks) : prevBlocksJson;
  if (b.blocks !== undefined) {
    const docSizeErr = checkDocBlocksLimits(b.blocks, plainNextBlocksJson);
    if (docSizeErr) return res.status(docSizeErr.status).json({ error: docSizeErr.error, code: docSizeErr.code });
    const growth = Buffer.byteLength(plainNextBlocksJson, 'utf8') - Buffer.byteLength(String(prevBlocksJson || ''), 'utf8');
    const docQuotaErr = officeQuotaError(orgId, growth);
    if (docQuotaErr) return res.status(docQuotaErr.status).json(docQuotaErr.body);
  }
  const contentChanged = nextTitle !== existing.title || plainNextBlocksJson !== prevBlocksJson || Boolean(b.save_revision);
  const nextBlocksJson = b.blocks !== undefined && process.env.EKOFLOW_FIELD_ENCRYPTION === '1'
    ? encryptField(plainNextBlocksJson, { db, orgId, aad: `doc:${req.params.id}` })
    : (b.blocks !== undefined ? plainNextBlocksJson : existing.blocks_json);
  if (b.parent_id !== undefined && b.parent_id !== (existing.parent_id || null)) {
    const parentErr = wikiParentError(db, existing, b.parent_id || null);
    if (parentErr) return res.status(400).json({ error: parentErr });
  }
  const nextVer = contentChanged ? currVer + 1 : currVer;
  const now = new Date().toISOString();
  const nextUpdatedAt = contentChanged ? now : existing.updated_at;
  db.prepare('UPDATE docs SET title=?, emoji=?, category=?, cover_gradient=?, blocks_json=?, doc_type=?, folder=?, tags_json=?, pinned=?, starred=?, location_space=?, last_opened_at=?, cloud_files_json=?, parent_id=?, full_width=?, show_cover=?, current_version=?, updated_at=? WHERE id=?')
    .run(
      nextTitle,
      b.emoji ?? existing.emoji,
      b.category ?? existing.category,
      b.cover_gradient ?? existing.cover_gradient,
      nextBlocksJson,
      b.doc_type ?? existing.doc_type ?? 'wiki',
      b.folder ?? existing.folder ?? existing.category,
      b.tags !== undefined ? JSON.stringify(b.tags) : (existing.tags_json || '[]'),
      b.pinned !== undefined ? (b.pinned ? 1 : 0) : (existing.pinned || 0),
      b.starred !== undefined ? (b.starred ? 1 : 0) : (existing.starred || 0),
      b.location_space ?? existing.location_space ?? 'drive',
      b.last_opened_at ?? existing.last_opened_at ?? existing.updated_at,
      nextDocCloudRefs ? JSON.stringify(nextDocCloudRefs) : (existing.cloud_files_json || '[]'),
      b.parent_id !== undefined ? b.parent_id : (existing.parent_id || null),
      b.full_width !== undefined ? (b.full_width ? 1 : 0) : (existing.full_width || 0),
      b.show_cover !== undefined ? (b.show_cover ? 1 : 0) : (existing.show_cover || 0),
      nextVer,
      nextUpdatedAt,
      req.params.id,
    );
  if (contentChanged) {
    db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(`rev-${uuid().slice(0, 8)}`, req.params.id, nextVer, nextTitle, plainNextBlocksJson, req.user.id, b.revision_summary || `Lưu phiên bản v${nextVer}`, now);
    if (b.blocks !== undefined) {
      resetDocYjsRoom({ db, orgId, docId: req.params.id, title: nextTitle, blocks: b.blocks });
    }
  }
  const rawUpdated = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  const updated = serializeDoc(rawUpdated);
  broadcast('doc:updated', docBroadcastMeta(updated), null, { orgId, docRow: rawUpdated });
  res.json(updated);
});

app.delete('/api/docs/:id', requirePermission(db, 'notes:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu' });
  }
  if (existing.author_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Chỉ chủ tài liệu hoặc Quản trị viên mới có quyền xóa tài liệu này' });
  }
  const now = new Date().toISOString();
  const purgeBefore = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
  db.prepare('UPDATE docs SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, req.params.id);
  db.prepare("DELETE FROM collab_yjs_states WHERE room_type = 'doc' AND entity_id IN (SELECT id FROM docs WHERE deleted_at IS NOT NULL AND deleted_at < ? AND COALESCE(org_id, 'org-ekotech') = ?)").run(purgeBefore, orgId);
  db.prepare("DELETE FROM doc_revisions WHERE doc_id IN (SELECT id FROM docs WHERE deleted_at IS NOT NULL AND deleted_at < ? AND COALESCE(org_id, 'org-ekotech') = ?)").run(purgeBefore, orgId);
  db.prepare("DELETE FROM docs WHERE deleted_at IS NOT NULL AND deleted_at < ? AND COALESCE(org_id, 'org-ekotech') = ?").run(purgeBefore, orgId);
  broadcast('doc:deleted', { id: req.params.id }, null, { orgId, docRow: existing });
  res.json({ ok: true, deleted_at: now });
});

app.post('/api/docs/:id/restore', requirePermission(db, 'notes:write'), (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM docs WHERE id = ?').get(req.params.id);
  if (!existing || !existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy tài liệu trong thùng rác' });
  }
  if (existing.author_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Chỉ chủ tài liệu hoặc Quản trị viên mới có quyền khôi phục' });
  }
  const ageMs = Date.now() - new Date(existing.deleted_at).getTime();
  if (ageMs > 30 * 86400 * 1000) {
    return res.status(410).json({ error: 'Tài liệu đã quá hạn lưu thùng rác 30 ngày' });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE docs SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(now, existing.id);
  const rawRestored = db.prepare('SELECT * FROM docs WHERE id = ?').get(existing.id);
  const restored = serializeDoc(rawRestored);
  broadcast('doc:created', docBroadcastMeta(restored), null, { orgId, docRow: rawRestored });
  res.json(restored);
});

app.get('/api/approvals/history', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.json({ items: [], has_more: false });
  const orgId = getUserOrgId(req);
  const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);
  const page = loadClosedApprovalsPage(req.user, orgId, { before, limit });
  res.json({ items: decorateApprovalsForUser(page.rows, req.user, orgId), has_more: page.has_more });
});

app.get('/api/approvals/export/csv', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') {
    return res.status(403).json({ error: 'Tài khoản khách không thể xuất dữ liệu phê duyệt' });
  }
  const orgId = getUserOrgId(req);
  const statusFilter = String(req.query.status || '').trim();
  let rows = db
    .prepare("SELECT * FROM approvals WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC")
    .all(orgId);
  if (!hasPermission(db, req.user, '*')) {
    const myStepApprovalIds = new Set(
      db
        .prepare('SELECT DISTINCT approval_id FROM approval_steps WHERE approver_id = ? OR approver_role = ?')
        .all(req.user.id, req.user.role_key)
        .map((s) => s.approval_id),
    );
    rows = rows.filter((r) => {
      if (r.requester_id === req.user.id || r.approver_id === req.user.id) return true;
      if (myStepApprovalIds.has(r.id)) return true;
      const cc = parseJson(r.cc_user_ids_json, []);
      return Array.isArray(cc) && cc.includes(req.user.id);
    });
  }
  if (statusFilter === 'pending') {
    rows = rows.filter((r) => r.status === 'pending');
  } else if (statusFilter === 'mine') {
    rows = rows.filter((r) => r.requester_id === req.user.id);
  } else if (statusFilter === 'done') {
    rows = rows.filter((r) => r.status !== 'pending');
  }
  const userMap = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
  const lines = [csvRow(['Mã phiếu', 'Tiêu đề', 'Loại', 'Người đề xuất', 'Giá trị (VND)', 'Trạng thái', 'Ngày tạo', 'Lý do'])];
  for (const r of rows) {
    lines.push(
      csvRow([
        r.id,
        r.title,
        r.type,
        userMap.get(r.requester_id) || r.requester_id || '',
        r.amount_vnd || 0,
        r.status,
        r.created_at,
        r.reason || '',
      ]),
    );
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="ekoflow-approvals.csv"');
  res.send(`\uFEFF${lines.join('\r\n')}`);
});

app.post('/api/approvals', requireNonGuest, (req, res) => {
  try {
    const flow = workflowsRouter.approvalEngine.createApprovalRequestCore(req.user, req.body || {}, { legacyAdapter: true });
    res.status(201).json({
      ...flow.approval,
      ...flow,
      steps: flow.steps,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Không thể tạo phiếu duyệt' });
  }
});

app.patch('/api/approvals/:id/decide', requireNonGuest, (req, res) => {
  try {
    const { status, decision, comment = '', admin_override = false } = req.body || {};
    const resolvedDecision = decision || status;
    if (!['approved', 'rejected', 'returned'].includes(resolvedDecision)) {
      return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    }
    const flow = workflowsRouter.approvalEngine.decideApprovalStepCore(req.user, req.params.id, {
      decision: resolvedDecision,
      comment: String(comment || '').trim() || (resolvedDecision === 'rejected' ? 'Từ chối' : resolvedDecision === 'returned' ? 'Cần bổ sung' : ''),
      admin_override: Boolean(admin_override),
    });
    res.json({
      ...flow.approval,
      ...flow,
      steps: flow.steps,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Không thể xử lý phiếu duyệt' });
  }
});

// A user may post a card (poll, standup, kudos) into a channel only if they can read it and,
// in an announcement channel, they are its owner/admin or an org admin.
function resolveCardChannel(user, channelId) {
  const access = requireChannelAccess(db, user, channelId, canAccessChannel);
  if (!access.ok) return access;
  const ch = access.channel;
  if ((ch.channel_mode || 'standard') === 'announcement' && !hasPermission(db, user, '*')) {
    const memberRole = db.prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, user.id)?.member_role;
    if (!['owner', 'admin'].includes(memberRole)) {
      return { ok: false, status: 403, error: 'Kênh thông báo: chỉ quản trị kênh mới được đăng bài' };
    }
  }
  return access;
}

const POLL_MAX_OPTIONS = 12;
const KUDOS_DAILY_LIMIT = 10;

app.post('/api/polls', requirePermission(db, 'chat:write'), (req, res) => {
  const { question, options = [], anonymous = false, multi_select = false, channel_id = 'ch-general' } = req.body || {};
  const cleanQuestion = String(question || '').trim();
  const optionTexts = Array.isArray(options)
    ? options.map((opt) => String((typeof opt === 'string' ? opt : opt?.text) || '').trim()).filter(Boolean)
    : [];
  if (!cleanQuestion || optionTexts.length < 2) return res.status(400).json({ error: 'Cần câu hỏi và ít nhất 2 lựa chọn' });
  if (cleanQuestion.length > 300) return res.status(400).json({ error: 'Câu hỏi bình chọn tối đa 300 ký tự' });
  if (optionTexts.length > POLL_MAX_OPTIONS) return res.status(400).json({ error: `Bình chọn tối đa ${POLL_MAX_OPTIONS} lựa chọn` });
  if (optionTexts.some((t) => t.length > 200)) return res.status(400).json({ error: 'Mỗi lựa chọn tối đa 200 ký tự' });
  const access = resolveCardChannel(req.user, channel_id);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const channelId = access.channel.id;
  const orgId = getUserOrgId(req);
  const pollId = `poll-${uuid().slice(0, 8)}`;
  const msgId = `msg-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const normalizedOpts = optionTexts.map((text, idx) => ({ id: `opt-${idx + 1}`, text, votes: [] }));
  db.prepare(`INSERT INTO polls (id,org_id,question,options_json,anonymous,multi_select,creator_id,channel_id,message_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(pollId, orgId, cleanQuestion, JSON.stringify(normalizedOpts), anonymous ? 1 : 0, multi_select ? 1 : 0, req.user.id, channelId, msgId, now);
  db.prepare(`INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(msgId, channelId, req.user.id, `Bình chọn: ${cleanQuestion}`, 'poll', JSON.stringify(anonymizePollPayload({ pollId, question: cleanQuestion, options: normalizedOpts, anonymous: Boolean(anonymous), multiSelect: Boolean(multi_select) })), '[]', '{}', 0, now);
  const rawPollMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
  const msg = enrichMessageForUser(rawPollMsg, req.user.id);
  broadcast('message:created', serializeMessageForBroadcast(rawPollMsg), null, { orgId: getUserOrgId(req) });
  // A poll is a message like any other: the chat hears about it.
  notifyMessageRecipients({
    channel: access.channel,
    sender: req.user,
    content: `📊 Bình chọn: ${cleanQuestion}`,
    mentions: [],
    orgId: access.channel.org_id || getUserOrgId(req),
    messageId: msgId,
  });
  res.status(201).json({ poll: serializePoll(db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId), req.user.id), message: msg });
});

app.post('/api/polls/:id/vote', requirePermission(db, 'chat:write'), (req, res) => {
  const pollRow = db.prepare('SELECT * FROM polls WHERE id = ?').get(req.params.id);
  if (!pollRow) return res.status(404).json({ error: 'Không tìm thấy bình chọn' });
  if (pollRow.channel_id) {
    const access = requireChannelAccess(db, req.user, pollRow.channel_id, canAccessChannel);
    if (!access.ok) return res.status(access.status === 403 ? 403 : 404).json({ error: access.status === 403 ? access.error : 'Không tìm thấy bình chọn' });
  } else if ((pollRow.org_id || 'org-ekotech') !== getUserOrgId(req)) {
    return res.status(404).json({ error: 'Không tìm thấy bình chọn' });
  }
  const { option_id } = req.body || {};
  const options = parseJson(pollRow.options_json, []);
  if (!options.some((opt) => opt.id === option_id)) return res.status(400).json({ error: 'Lựa chọn không hợp lệ' });
  const multi = Boolean(pollRow.multi_select);
  const nextOptions = options.map((opt) => {
    const votes = Array.isArray(opt.votes) ? [...opt.votes] : [];
    const hasVoted = votes.includes(req.user.id);
    if (opt.id === option_id) return { ...opt, votes: hasVoted ? votes.filter((u) => u !== req.user.id) : [...votes, req.user.id] };
    return multi ? opt : { ...opt, votes: votes.filter((u) => u !== req.user.id) };
  });
  db.prepare('UPDATE polls SET options_json = ? WHERE id = ?').run(JSON.stringify(nextOptions), req.params.id);
  if (pollRow.message_id) {
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(pollRow.message_id);
    if (msgRow) {
      const payload = parseJson(msgRow.card_payload_json, {});
      payload.options = nextOptions;
      db.prepare('UPDATE messages SET card_payload_json = ? WHERE id = ?').run(JSON.stringify(anonymizePollPayload(payload)), pollRow.message_id);
      broadcast('message:updated', serializeMessageForBroadcast(db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(pollRow.message_id)), null, {
        orgId: getUserOrgId(req),
      });
    }
  }
  const pollOut = serializePoll(db.prepare('SELECT * FROM polls WHERE id = ?').get(req.params.id), req.user.id);
  // The voter's own copy of the card, with their vote marked (broadcasts carry counts only for anonymous polls).
  const ownMsgRow = pollRow.message_id ? db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(pollRow.message_id) : null;
  res.json({ ...pollOut, message: ownMsgRow ? enrichMessageForUser(ownMsgRow, req.user.id) : null });
});

app.post('/api/standups', requireAuth, (req, res) => {
  const { yesterday = '', today = '', blockers = 'Không có', mood = '⚡' } = req.body || {};
  const channelGiven = req.body?.channel_id !== undefined;
  const requestedChannel = channelGiven ? req.body.channel_id : 'ch-standup';
  if (!String(today || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập mục tiêu hôm nay' });
  // An explicit channel must be one the user can post to; the default standup channel is skipped quietly when it is not.
  let channel_id = null;
  if (requestedChannel) {
    const access = resolveCardChannel(req.user, requestedChannel);
    if (access.ok) channel_id = access.channel.id;
    else if (channelGiven) return res.status(access.status).json({ error: access.error });
  }
  const id = `st-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO standups (id,org_id,user_id,yesterday,today,blockers,mood,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, getUserOrgId(req), req.user.id, yesterday, today, blockers, mood, now);
  const created = db.prepare('SELECT * FROM standups WHERE id = ?').get(id);
  broadcast('standup:created', created, null, { orgId: getUserOrgId(req) });
  if (channel_id) {
    const msgId = `msg-${uuid().slice(0, 8)}`;
    db.prepare(`INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(msgId, channel_id, req.user.id, 'Daily Standup', 'standup', JSON.stringify({ userId: req.user.id, yesterday, today, blockers, mood }), '[]', '{}', 0, now);
    broadcast('message:created', serializeMessageForBroadcast(db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId)), null, {
      orgId: getUserOrgId(req),
    });
  }
  res.status(201).json(created);
});

function getEffectiveAttNowIso(bodyNow = null) {
  if (process.env.EKOFLOW_TEST_CLOCK === '1' && bodyNow && !Number.isNaN(Date.parse(String(bodyNow)))) {
    return new Date(String(bodyNow)).toISOString();
  }
  return new Date().toISOString();
}

function extractClientIp(req) {
  if (process.env.EKOFLOW_TEST_CLOCK === '1' && req.body?.client_ip) {
    return String(req.body.client_ip).trim();
  }
  return getClientIp(req);
}

function resolveOpenShiftObj(openRow, userRow) {
  if (openRow?.shift_id) {
    const sh = db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(openRow.shift_id);
    if (sh) return sh;
  }
  const grpCtx = userRow ? findUserAttendanceGroup(db, userRow) : null;
  const workDate = openRow?.work_date || toVnDateParts(openRow.checked_in_at).workDate;
  return resolveShiftForDate(db, userRow, grpCtx?.group || null, workDate).shift;
}

function autoCloseStaleOpenShifts({ userId = null, orgId = null, nowIso = new Date().toISOString() } = {}) {
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) return 0;
  const rows = userId
    ? db
        .prepare(
          `SELECT * FROM checkins
           WHERE user_id = ? AND checked_out_at IS NULL
             AND COALESCE(missing_checkout, 0) = 0
             AND mode NOT IN ('leave', 'leave_half')
           ORDER BY checked_in_at ASC`,
        )
        .all(userId)
    : orgId
      ? db
          .prepare(
            `SELECT * FROM checkins
             WHERE checked_out_at IS NULL
               AND COALESCE(org_id, 'org-ekotech') = ?
               AND COALESCE(missing_checkout, 0) = 0
               AND mode NOT IN ('leave', 'leave_half')
             ORDER BY checked_in_at ASC`,
          )
          .all(orgId)
      : db
          .prepare(
            `SELECT * FROM checkins
             WHERE checked_out_at IS NULL
               AND COALESCE(missing_checkout, 0) = 0
               AND mode NOT IN ('leave', 'leave_half')
             ORDER BY checked_in_at ASC`,
          )
          .all();

  let closed = 0;
  for (const open of rows) {
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(open.user_id);
    const shift = resolveOpenShiftObj(open, userRow);
    const metrics = computeShiftMetrics(open.checked_in_at, null, open.mode, shift, open.work_date || null);
    const cutoffMs = metrics.shiftEndMs + 4 * 3600000;
    if (nowMs > cutoffMs) {
      const nextNote = open.note ? `${open.note} · Quên check-out (tự động đóng ca)` : 'Quên check-out (tự động đóng ca)';
      db.prepare(
        "UPDATE checkins SET missing_checkout = 1, status_tag = 'missing_checkout', note = ?, late_minutes = ? WHERE id = ?",
      ).run(nextNote, metrics.lateMinutes, open.id);
      const updated = db.prepare('SELECT * FROM checkins WHERE id = ?').get(open.id);
      const orgId = open.org_id || userRow?.active_org_id || 'org-ekotech';
      broadcast('checkin:updated', updated, null, { orgId });
      createNotification(db, broadcast, {
        user_id: open.user_id,
        org_id: orgId,
        type: 'attendance',
        title: `Thiếu check-out ngày ${metrics.workDate}`,
        body: `Ca làm ngày ${metrics.workDate} chưa được check-out và đã tự đóng sau 4h. Vui lòng gửi đơn bổ sung chấm công.`,
        target_tab: 'attendance',
        target_id: open.id,
      });
      closed += 1;
    }
  }
  return closed;
}

const staleShiftTimer = setInterval(() => {
  try {
    autoCloseStaleOpenShifts();
  } catch {}
}, 300_000);
if (typeof staleShiftTimer.unref === 'function') staleShiftTimer.unref();

app.post('/api/attendance/auto-close-stale', requireAuth, (req, res) => {
  if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'attendance:manage') && !req.user.is_platform_admin) {
    return res.status(403).json({ error: 'Chỉ quản trị viên mới được tự động đóng ca quên check-out' });
  }
  const now = getEffectiveAttNowIso(req.body?.now);
  const scopeOrgId = req.user.is_platform_admin && req.body?.all_orgs ? null : getUserOrgId(req);
  const closed = autoCloseStaleOpenShifts({ orgId: scopeOrgId, nowIso: now });
  res.json({ ok: true, now, closed });
});

const SELF_CHECKIN_MODES = ['onsite', 'wfh', 'remote'];

app.post('/api/checkins/toggle', requireAuth, (req, res) => {
  const {
    mode = 'onsite',
    mood = '⚡',
    note = '',
    gps_lat = null,
    gps_lng = null,
    gps_accuracy = null,
    wifi_bssid = null,
    photo_url = null,
    attendance_context = 'normal',
  } = req.body || {};
  // Only ways of working are picked here. Leave ('leave', 'leave_half') counts as a paid day
  // off in the timesheet, so it comes only from an approved leave request, never a self check-in.
  if (!SELF_CHECKIN_MODES.includes(String(mode))) {
    return res.status(400).json({ error: 'Hình thức chấm công không hợp lệ (tại văn phòng, tại nhà hoặc từ xa)', code: 'CHECKIN_MODE_INVALID' });
  }
  const now = getEffectiveAttNowIso(req.body?.now);
  const clientIp = extractClientIp(req);
  const autoClosedCount = autoCloseStaleOpenShifts({ userId: req.user.id, nowIso: now });

  const openShift = db
    .prepare(
      `SELECT * FROM checkins
       WHERE user_id = ? AND checked_out_at IS NULL
         AND COALESCE(missing_checkout, 0) = 0
         AND mode NOT IN ('leave', 'leave_half')
       ORDER BY checked_in_at DESC LIMIT 1`,
    )
    .get(req.user.id);

  const policyRes = evaluateCheckinPolicy(
    db,
    req.user,
    { gps_lat, gps_lng, gps_accuracy, wifi_bssid, photo_url, attendance_context, client_ip: clientIp },
    now,
  );
  if (!policyRes.ok) {
    return res.status(policyRes.status || 400).json({ error: policyRes.error });
  }
  const shiftObj = policyRes.shift || null;
  const orgId = getUserOrgId(req);

  if (openShift) {
    const existingShift = resolveOpenShiftObj(openShift, req.user) || shiftObj;
    const m = computeShiftMetrics(openShift.checked_in_at, now, openShift.mode, existingShift, openShift.work_date || null);
    db.prepare(
      `UPDATE checkins
       SET checked_out_at=?, work_date=?, late_minutes=?, early_leave_minutes=?, ot_minutes=?, status_tag=?, note=?,
           missing_checkout=0, gps_accuracy=COALESCE(?, gps_accuracy), client_ip=COALESCE(?, client_ip)
       WHERE id=?`,
    ).run(
      now,
      m.workDate,
      m.lateMinutes,
      m.earlyLeaveMinutes,
      m.otMinutes,
      m.statusTag,
      note || openShift.note || '',
      gps_accuracy !== null && gps_accuracy !== undefined && gps_accuracy !== '' ? Number(gps_accuracy) : null,
      clientIp || null,
      openShift.id,
    );
    const updated = db.prepare('SELECT * FROM checkins WHERE id = ?').get(openShift.id);
    broadcast('checkin:updated', updated, null, { orgId });
    return res.json({ action: 'checked_out', record: updated, metrics: m, auto_closed_count: autoClosedCount });
  }

  const prevCount = db.prepare('SELECT COUNT(*) as c FROM checkins WHERE user_id = ?').get(req.user.id)?.c || 0;
  const id = `chk-${uuid().slice(0, 8)}`;
  const m = computeShiftMetrics(now, null, mode, shiftObj);
  db.prepare(
    `INSERT INTO checkins (id,org_id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days,work_date,late_minutes,early_leave_minutes,ot_minutes,note,status_tag,group_id,shift_id,gps_lat,gps_lng,wifi_bssid,photo_url,is_offsite,attendance_context,missing_checkout,gps_accuracy,client_ip)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    orgId,
    req.user.id,
    mode,
    mood,
    now,
    null,
    Math.max(1, prevCount + 1),
    m.workDate,
    m.lateMinutes,
    m.earlyLeaveMinutes,
    m.otMinutes,
    note || '',
    m.statusTag,
    policyRes.group?.id || null,
    shiftObj?.id || null,
    gps_lat !== null && gps_lat !== undefined ? Number(gps_lat) : null,
    gps_lng !== null && gps_lng !== undefined ? Number(gps_lng) : null,
    wifi_bssid ? String(wifi_bssid).trim().toUpperCase() : null,
    photo_url ? String(photo_url).trim() : null,
    policyRes.is_offsite ? 1 : 0,
    policyRes.attendance_context || 'normal',
    0,
    gps_accuracy !== null && gps_accuracy !== undefined && gps_accuracy !== '' ? Number(gps_accuracy) : null,
    clientIp || null,
  );
  const created = db.prepare('SELECT * FROM checkins WHERE id = ?').get(id);
  broadcast('checkin:updated', created, null, { orgId });
  return res.status(201).json({
    action: 'checked_in',
    record: created,
    policy: {
      is_offsite: policyRes.is_offsite,
      verified_by: policyRes.verified_by || null,
      group_name: policyRes.group?.name || null,
    },
    auto_closed_count: autoClosedCount,
  });
});

function buildTimesheetData(monthParam, reqUser, nowIsoParam = null) {
  const effectiveNow = getEffectiveAttNowIso(nowIsoParam);
  const todayVn = toVnDateParts(effectiveNow).workDate;
  const defaultMonth = todayVn.slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(monthParam || '') ? monthParam : defaultMonth;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${month}-${String(d).padStart(2, '0')}`;
    const dow = new Date(`${dateStr}T12:00:00+07:00`).getUTCDay();
    days.push({ day: d, date: dateStr, isWeekend: dow === 0 || dow === 6 });
  }

  const orgId = reqUser?.active_org_id || 'org-ekotech';
  const canViewAll = hasPermission(db, reqUser, 'attendance:view_all');
  const users = canViewAll
    ? db
        .prepare(
          `SELECT * FROM users
           WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'
             AND (COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?))
           ORDER BY xp DESC`,
        )
        .all(orgId, orgId)
        .map(sanitizeUser)
    : [sanitizeUser(reqUser)];

  const shiftCache = new Map();
  const getShiftById = (sid) => {
    if (!sid) return null;
    if (!shiftCache.has(sid)) shiftCache.set(sid, db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(sid) || null);
    return shiftCache.get(sid);
  };
  const publicHolidayMap = new Map(getVietnamPublicHolidays(y).map((h) => [h.date, h.name]));

  const rows = users.map((u) => {
    const chks = db
      .prepare(
        "SELECT * FROM checkins WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND COALESCE(work_date, substr(checked_in_at, 1, 10)) LIKE ? ORDER BY checked_in_at ASC",
      )
      .all(u.id, orgId, `${month}-%`);
    const groupInfo = findUserAttendanceGroup(db, u);
    const group = groupInfo?.group || null;

    const byDate = new Map();
    for (const c of chks) {
      const dateStr = c.work_date || toVnDateParts(c.checked_in_at).workDate;
      if (!byDate.has(dateStr)) byDate.set(dateStr, []);
      byDate.get(dateStr).push(c);
    }

    const cells = {};
    let workDays = 0;
    let lateDays = 0;
    let earlyLeaveDays = 0;
    let lateMinutes = 0;
    let earlyLeaveMinutes = 0;
    let otMinutes = 0;
    let leaveDays = 0;
    let absentDays = 0;
    let holidayDays = 0;
    let missingCheckoutDays = 0;
    let offsiteDays = 0;
    let totalHours = 0;

    for (const dayObj of days) {
      const dateStr = dayObj.date;
      const dayRows = byDate.get(dateStr) || [];
      const sched = group
        ? resolveShiftForDate(db, u, group, dateStr)
        : {
            shift: getShiftById(u.shift_id) || resolveShiftForDate(db, u, null, dateStr).shift,
            is_day_off: dayObj.isWeekend || publicHolidayMap.has(dateStr),
            holiday_name: publicHolidayMap.get(dateStr) || null,
          };

      if (dayRows.length === 0) {
        if (sched.holiday_name) {
          holidayDays += 1;
          cells[dateStr] = {
            status: 'holiday',
            checkIn: '',
            checkOut: '',
            mode: 'holiday',
            lateMinutes: 0,
            earlyLeaveMinutes: 0,
            otMinutes: 0,
            workedHours: 0,
            punchCount: 0,
            punches: [],
            note: sched.holiday_name,
          };
        } else if (!sched.is_day_off && dateStr < todayVn) {
          absentDays += 1;
          cells[dateStr] = {
            status: 'absent',
            checkIn: '',
            checkOut: '',
            mode: 'absent',
            lateMinutes: 0,
            earlyLeaveMinutes: 0,
            otMinutes: 0,
            workedHours: 0,
            punchCount: 0,
            punches: [],
            note: 'Vắng không phép',
          };
        }
        continue;
      }

      const leaveRows = dayRows.filter(
        (c) =>
          c.mode === 'leave' ||
          c.mode === 'leave_half' ||
          c.status_tag === 'leave' ||
          c.status_tag === 'leave_half_am' ||
          c.status_tag === 'leave_half_pm',
      );
      const workRows = dayRows.filter((c) => !leaveRows.includes(c));

      if (leaveRows.length > 0 && workRows.length === 0) {
        const lc = leaveRows[0];
        const isHalfLeave =
          lc.mode === 'leave_half' || lc.status_tag === 'leave_half_am' || lc.status_tag === 'leave_half_pm';
        const inParts = toVnDateParts(lc.checked_in_at);
        const inLabel = `${String(Math.floor(inParts.mins / 60)).padStart(2, '0')}:${String(inParts.mins % 60).padStart(2, '0')}`;
        const outParts = lc.checked_out_at ? toVnDateParts(lc.checked_out_at) : null;
        const outLabel = outParts
          ? `${String(Math.floor(outParts.mins / 60)).padStart(2, '0')}:${String(outParts.mins % 60).padStart(2, '0')}`
          : '';
        const hrs = isHalfLeave ? 4 : 8;
        leaveDays += isHalfLeave ? 0.5 : 1;
        totalHours += hrs;
        cells[dateStr] = {
          status: 'leave',
          checkIn: inLabel,
          checkOut: outLabel,
          mode: lc.mode,
          lateMinutes: 0,
          earlyLeaveMinutes: 0,
          otMinutes: 0,
          workedHours: hrs,
          punchCount: 1,
          punches: [],
          note: lc.note || '',
        };
        continue;
      }

      // Work punches for this day (supports multiple check-in/check-out punches cleanly)
      const punches = workRows.map((r) => {
        const pIn = toVnDateParts(r.checked_in_at);
        const pOut = r.checked_out_at ? toVnDateParts(r.checked_out_at) : null;
        return {
          id: r.id,
          checkIn: `${String(Math.floor(pIn.mins / 60)).padStart(2, '0')}:${String(pIn.mins % 60).padStart(2, '0')}`,
          checkOut: pOut
            ? `${String(Math.floor(pOut.mins / 60)).padStart(2, '0')}:${String(pOut.mins % 60).padStart(2, '0')}`
            : '',
          mode: r.mode,
          missingCheckout: Boolean(r.missing_checkout),
          isOffsite: Boolean(r.is_offsite),
          gpsAccuracy: r.gps_accuracy ?? null,
          clientIp: r.client_ip || null,
        };
      });

      const firstInRow = workRows[0];
      const firstInParts = toVnDateParts(firstInRow.checked_in_at);
      const inLabel = `${String(Math.floor(firstInParts.mins / 60)).padStart(2, '0')}:${String(firstInParts.mins % 60).padStart(2, '0')}`;
      const isAnyOffsite = workRows.some((r) => Boolean(r.is_offsite));
      if (isAnyOffsite) offsiteDays += 1;

      const hasExplicitMissing = workRows.some((r) => Boolean(r.missing_checkout) || r.status_tag === 'missing_checkout');
      const closedRows = workRows.filter((r) => r.checked_out_at && !r.missing_checkout && r.status_tag !== 'missing_checkout');

      if (hasExplicitMissing || closedRows.length === 0) {
        if (!hasExplicitMissing && dateStr >= todayVn) {
          const isLateInProgress = Number(firstInRow.late_minutes || 0) > 0;
          if (isLateInProgress) {
            lateDays += 1;
            lateMinutes += Number(firstInRow.late_minutes || 0);
          }
          cells[dateStr] = {
            status: isLateInProgress ? 'late' : 'ontime',
            needsCorrection: false,
            checkIn: inLabel,
            checkOut: '',
            mode: firstInRow.mode,
            lateMinutes: Number(firstInRow.late_minutes || 0),
            earlyLeaveMinutes: 0,
            otMinutes: 0,
            workedHours: 0,
            punchCount: workRows.length,
            punches,
            isOffsite: isAnyOffsite,
            note: firstInRow.note || 'Đang trong ca làm việc',
          };
          continue;
        }
        // Incomplete past shift or explicit missing check-out: 0 workDays, 0 hours, flagged for correction
        missingCheckoutDays += 1;
        cells[dateStr] = {
          status: 'missing_checkout',
          needsCorrection: true,
          checkIn: inLabel,
          checkOut: '',
          mode: firstInRow.mode,
          lateMinutes: Number(firstInRow.late_minutes || 0),
          earlyLeaveMinutes: 0,
          otMinutes: 0,
          workedHours: 0,
          punchCount: workRows.length,
          punches,
          isOffsite: isAnyOffsite,
          note: firstInRow.note || 'Thiếu check-out · Cần làm đơn bổ sung công',
        };
        continue;
      }

      // Compute aggregated metrics from FIRST check-in to LAST check-out
      let lastOutRow = closedRows[0];
      let maxOutMs = Date.parse(lastOutRow.checked_out_at);
      let maxRowOt = 0;
      for (const cr of closedRows) {
        const ms = Date.parse(cr.checked_out_at);
        if (ms > maxOutMs) {
          maxOutMs = ms;
          lastOutRow = cr;
        }
        maxRowOt = Math.max(maxRowOt, Number(cr.ot_minutes || 0));
      }
      const outParts = toVnDateParts(lastOutRow.checked_out_at);
      const outLabel = `${String(Math.floor(outParts.mins / 60)).padStart(2, '0')}:${String(outParts.mins % 60).padStart(2, '0')}`;
      const shiftForDay = getShiftById(firstInRow.shift_id) || sched.shift;
      const agg = computeShiftMetrics(firstInRow.checked_in_at, lastOutRow.checked_out_at, firstInRow.mode, shiftForDay, dateStr);
      const dayOt = Math.max(agg.otMinutes, maxRowOt);

      workDays += 1;
      if (agg.lateMinutes > 0) lateDays += 1;
      if (agg.earlyLeaveMinutes > 0) earlyLeaveDays += 1;
      lateMinutes += agg.lateMinutes;
      earlyLeaveMinutes += agg.earlyLeaveMinutes;
      otMinutes += dayOt;
      totalHours += agg.workedHours;

      const cellStatus =
        agg.lateMinutes > 0 ? 'late' : agg.earlyLeaveMinutes > 0 ? 'early' : dayOt > 0 ? 'ot' : 'ontime';
      cells[dateStr] = {
        status: cellStatus,
        checkIn: inLabel,
        checkOut: outLabel,
        mode: firstInRow.mode,
        lateMinutes: agg.lateMinutes,
        earlyLeaveMinutes: agg.earlyLeaveMinutes,
        otMinutes: dayOt,
        workedHours: agg.workedHours,
        punchCount: workRows.length,
        punches,
        isOffsite: isAnyOffsite,
        note: lastOutRow.note || firstInRow.note || '',
      };
    }

    return {
      user: u,
      summary: {
        workDays,
        lateDays,
        earlyLeaveDays,
        lateMinutes,
        earlyLeaveMinutes,
        otMinutes,
        leaveDays,
        absentDays,
        holidayDays,
        missingCheckoutDays,
        offsiteDays,
        totalHours: Math.round(totalHours * 10) / 10,
      },
      cells,
    };
  });

  return { month, canViewAll, days, rows };
}

app.get('/api/attendance/timesheet', requireAuth, (req, res) => {
  res.json(buildTimesheetData(req.query.month, req.user, req.query.now || null));
});

app.get('/api/attendance/export/csv', requireAuth, (req, res) => {
  const data = buildTimesheetData(req.query.month, req.user, req.query.now || null);
  const esc = csvCell;
  const headers = [
    'Nhân sự',
    'Phòng ban',
    'Vai trò',
    'Ngày công',
    'Đi muộn (ngày)',
    'Tổng phút muộn',
    'Về sớm (phút)',
    'Tổng phút OT',
    'Nghỉ phép (ngày)',
    'Ngày vắng',
    'Thiếu check-out',
    'Ngoài vùng',
    'Tổng giờ làm',
  ];
  const lines = [headers.map(esc).join(',')];
  for (const r of data.rows) {
    lines.push(
      [
        r.user.name,
        r.user.department,
        r.user.role,
        r.summary.workDays,
        r.summary.lateDays,
        r.summary.lateMinutes,
        r.summary.earlyLeaveMinutes,
        r.summary.otMinutes,
        r.summary.leaveDays,
        r.summary.absentDays,
        r.summary.missingCheckoutDays,
        r.summary.offsiteDays,
        r.summary.totalHours,
      ]
        .map(esc)
        .join(','),
    );
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ekoflow-bang-cong-${data.month}.csv"`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
});

app.post('/api/kudos', requireAuth, (req, res) => {
  const { to_user_id, badge = 'Ship thần tốc', message, xp_amount = 25 } = req.body || {};
  const channelGiven = req.body?.channel_id !== undefined;
  const requestedChannel = channelGiven ? req.body.channel_id : 'ch-general';
  if (!to_user_id || !String(message || '').trim()) return res.status(400).json({ error: 'Thiếu người nhận hoặc lời khen' });
  const orgId = getUserOrgId(req);
  if (to_user_id === req.user.id) return res.status(400).json({ error: 'Không thể tự gửi Kudos cho chính mình' });
  if (!isUserInOrg(db, String(to_user_id), orgId)) return res.status(404).json({ error: 'Không tìm thấy người nhận trong công ty' });
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const sentToday = db.prepare('SELECT COUNT(*) AS c FROM kudos WHERE from_user_id = ? AND created_at >= ?').get(req.user.id, dayAgo)?.c || 0;
  if (sentToday >= KUDOS_DAILY_LIMIT) {
    return res.status(429).json({ error: `Mỗi người gửi tối đa ${KUDOS_DAILY_LIMIT} Kudos trong 24 giờ` });
  }
  let channel_id = null;
  if (requestedChannel) {
    const access = resolveCardChannel(req.user, requestedChannel);
    if (access.ok) channel_id = access.channel.id;
    else if (channelGiven) return res.status(access.status).json({ error: access.error });
  }
  const id = `kud-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const xp = Math.max(5, Math.min(100, Number(xp_amount) || 25));
  const cleanMessage = String(message).trim().slice(0, 1000);
  db.prepare('INSERT INTO kudos (id,org_id,from_user_id,to_user_id,badge,message,xp_amount,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, orgId, req.user.id, to_user_id, String(badge || '').slice(0, 60), cleanMessage, xp, now);
  db.prepare('UPDATE users SET xp = xp + ? WHERE id = ?').run(xp, to_user_id);
  const recipient = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(to_user_id));
  if (recipient) broadcast('user:updated', recipient, null, { orgId: recipient.active_org_id || getUserOrgId(req) });
  const created = db.prepare('SELECT * FROM kudos WHERE id = ?').get(id);
  broadcast('kudos:created', created, null, { orgId: getUserOrgId(req) });
  if (channel_id) {
    const msgId = `msg-${uuid().slice(0, 8)}`;
    db.prepare(`INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(msgId, channel_id, req.user.id, `Gửi Kudos cho ${recipient?.name || 'đồng đội'}`, 'kudos', JSON.stringify({ kudosId: id, fromUserId: req.user.id, toUserId: to_user_id, badge: String(badge || '').slice(0, 60), message: cleanMessage, xp }), '[]', '{}', 0, now);
    broadcast('message:created', serializeMessageForBroadcast(db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId)), null, {
      orgId: getUserOrgId(req),
    });
  }
  res.status(201).json({ kudos: created, recipient });
});

app.post('/api/deals', requireNonGuest, (req, res) => {
  const { brand_name, campaign_title, value_vnd = 0, stage = 'lead', koc_count = 10, deadline = '' } = req.body || {};
  if (!brand_name?.trim() || !campaign_title?.trim()) return res.status(400).json({ error: 'Thiếu thông tin deal' });
  const id = `deal-${uuid().slice(0, 8)}`;
  db.prepare('INSERT INTO deals (id,org_id,brand_name,campaign_title,value_vnd,stage,owner_id,koc_count,deadline,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, getUserOrgId(req), brand_name.trim(), campaign_title.trim(), Number(value_vnd) || 0, stage, req.user.id, Number(koc_count) || 10, deadline, new Date().toISOString());
  const created = db.prepare('SELECT * FROM deals WHERE id = ?').get(id);
  broadcast('deal:created', created, null, { orgId: getUserOrgId(req) });
  res.status(201).json(created);
});

app.patch('/api/deals/:id', requireNonGuest, (req, res) => {
  const existing = db.prepare('SELECT * FROM deals WHERE id = ?').get(req.params.id);
  if (!existing || (existing.org_id || 'org-ekotech') !== getUserOrgId(req)) return res.status(404).json({ error: 'Không tìm thấy deal' });
  const b = req.body || {};
  db.prepare('UPDATE deals SET stage=?, value_vnd=?, koc_count=?, campaign_title=? WHERE id=?')
    .run(b.stage ?? existing.stage, b.value_vnd !== undefined ? Number(b.value_vnd) : existing.value_vnd, b.koc_count !== undefined ? Number(b.koc_count) : existing.koc_count, b.campaign_title ?? existing.campaign_title, req.params.id);
  const updated = db.prepare('SELECT * FROM deals WHERE id = ?').get(req.params.id);
  broadcast('deal:updated', updated, null, { orgId: getUserOrgId(req) });
  res.json(updated);
});

app.patch('/api/okrs/:id', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = requireOrgRow(db, 'okrs', req.params.id, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy OKR' });
  const canEditOkr =
    existing.owner_id === req.user.id ||
    hasPermission(db, req.user, '*') ||
    hasPermission(db, req.user, 'approval:decide');
  if (!canEditOkr) {
    return res.status(403).json({ error: 'Chỉ chủ sở hữu OKR hoặc Quản lý/Quản trị viên mới được cập nhật OKR này' });
  }
  const b = req.body || {};
  const nextKrsJson = b.key_results !== undefined ? JSON.stringify(normalizeKeyResults(b.key_results)) : existing.key_results_json;
  db.prepare('UPDATE okrs SET objective = ?, owner_dept = ?, quarter = ?, status = ?, progress_mode = ?, weight = ?, key_results_json = ?, updated_at = ? WHERE id = ?')
    .run(
      b.objective ?? existing.objective,
      b.owner_dept ?? existing.owner_dept,
      b.quarter ?? existing.quarter,
      b.status ?? existing.status ?? 'on_track',
      b.progress_mode ?? existing.progress_mode ?? 'manual',
      b.weight !== undefined && Number(b.weight) > 0 ? Number(b.weight) : Number(existing.weight ?? 1),
      nextKrsJson,
      new Date().toISOString(),
      req.params.id,
    );
  const updated = computeOkrWithProgress(db, db.prepare('SELECT * FROM okrs WHERE id = ?').get(req.params.id), serializeOkr);
  broadcast('okr:updated', updated, null, { orgId });
  if (updated?.parent_okr_id) {
    const pRow = db.prepare('SELECT * FROM okrs WHERE id = ? AND org_id = ?').get(updated.parent_okr_id, orgId);
    if (pRow) broadcast('okr:updated', computeOkrWithProgress(db, pRow, serializeOkr), null, { orgId });
  }
  res.json(updated);
});

app.patch('/api/skills/:key', requirePermission(db, '*'), (req, res) => {
  const existing = db.prepare('SELECT * FROM skills_config WHERE key = ?').get(req.params.key);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy skill' });
  const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : existing.enabled;
  db.prepare('UPDATE skills_config SET enabled = ? WHERE key = ?').run(enabled, req.params.key);
  const updated = serializeSkill(db.prepare('SELECT * FROM skills_config WHERE key = ?').get(req.params.key));
  broadcast('skill:updated', updated, null, { orgId: getUserOrgId(req) });
  res.json(updated);
});

app.post('/api/reminders', requireAuth, (req, res) => {
  const { text, remind_at = new Date(Date.now() + 3600000).toISOString() } = req.body || {};
  let channelId = req.body?.channel_id ? String(req.body.channel_id) : null;
  let messageId = req.body?.message_id ? String(req.body.message_id) : null;
  if (!String(text || '').trim()) return res.status(400).json({ error: 'Thiếu nội dung nhắc việc' });
  const when = new Date(remind_at);
  if (Number.isNaN(when.getTime())) return res.status(400).json({ error: 'Thời gian nhắc không hợp lệ' });
  if (messageId) {
    const msg = db.prepare('SELECT id, channel_id FROM messages WHERE id = ?').get(messageId);
    if (!msg) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    channelId = msg.channel_id;
  }
  if (channelId) {
    const access = requireChannelAccess(db, req.user, channelId, canAccessChannel);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
  }
  const id = `rem-${uuid().slice(0, 8)}`;
  db.prepare('INSERT INTO reminders (id,user_id,org_id,channel_id,message_id,text,remind_at,done,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, req.user.id, getUserOrgId(req), channelId, messageId, String(text).trim().slice(0, 500), when.toISOString(), 0, new Date().toISOString());
  const created = db.prepare('SELECT * FROM reminders WHERE id = ?').get(id);
  res.status(201).json({ ...created, done: Boolean(created.done) });
});

app.patch('/api/reminders/:id/done', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM reminders WHERE id = ?').get(req.params.id);
  if (!existing || existing.user_id !== req.user.id) return res.status(404).json({ error: 'Không tìm thấy nhắc việc' });
  const done = req.body?.done !== undefined ? (req.body.done ? 1 : 0) : (existing.done ? 0 : 1);
  db.prepare('UPDATE reminders SET done = ? WHERE id = ?').run(done, req.params.id);
  const updated = db.prepare('SELECT * FROM reminders WHERE id = ?').get(req.params.id);
  res.json({ ...updated, done: Boolean(updated.done) });
});

// ===================== V3 WAVE 1: EKOMAIL =====================

app.get('/api/mail', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  wakeDueSnoozedEmails(db, broadcast, createNotification, { orgId, userId: req.user.id });

  const folder = String(req.query.folder || '').trim();
  const labelFilter = String(req.query.label || '').trim();
  const qRaw = String(req.query.q || '').trim();
  const filter = String(req.query.filter || '').trim();
  const accountId = String(req.query.account_id || '').trim();
  const nowIso = new Date().toISOString();
  const outboxStmt = db.prepare('SELECT id, status, last_error FROM mail_outbox WHERE email_id = ? ORDER BY created_at DESC LIMIT 1');
  const withOutbox = (row) => {
    const em = serializeEmail(row);
    if (em.direction === 'outbound_external' && em.delivery_status !== 'delivered') {
      const ob = outboxStmt.get(em.id);
      if (ob) return { ...em, outbox_id: ob.id, outbox_status: ob.status, outbox_error: ob.last_error };
    }
    return em;
  };

  const paged = req.query.limit !== undefined || req.query.before !== undefined;
  if (paged && !qRaw) {
    const beforeRaw = String(req.query.before || '');
    const before = beforeRaw ? decodeMailCursor(beforeRaw) : null;
    if (beforeRaw && !before) return res.status(400).json({ error: 'Con trỏ phân trang không hợp lệ' });
    const page = pageMailRows(db, {
      orgId,
      userId: req.user.id,
      folder,
      label: labelFilter,
      filter,
      accountId,
      limit: req.query.limit,
      before,
      nowIso,
    });
    const payload = { emails: page.rows.map(withOutbox), next_cursor: page.nextCursor };
    if (!before) payload.counts = computeMailCounts(db, { orgId, userId: req.user.id, accountId, nowIso });
    return res.json(payload);
  }

  const allRows = db
    .prepare(
      "SELECT * FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND (owner_user_id = ? OR owner_user_id = 'all') ORDER BY is_pinned DESC, created_at DESC",
    )
    .all(orgId, req.user.id)
    .map(withOutbox);

  let rows = allRows;
  if (accountId === 'internal') {
    rows = rows.filter((e) => !e.account_id && !e.sender_account_id);
  } else if (accountId) {
    rows = rows.filter((e) => (e.account_id || e.sender_account_id) === accountId);
  }

  const isSnoozedActive = (e) => Boolean(e.snoozed_until && e.snoozed_until > nowIso);

  if (folder === 'starred') {
    rows = rows.filter((e) => e.is_starred && e.folder !== 'trash' && e.folder !== 'spam');
  } else if (folder === 'snoozed') {
    rows = rows.filter((e) => isSnoozedActive(e) && e.folder !== 'trash');
  } else if (folder === 'outbox') {
    rows = rows.filter((e) => e.folder === 'outbox');
  } else if (folder.startsWith('custom:')) {
    const targetFldId = folder.slice(7);
    rows = rows.filter((e) => e.custom_folder_id === targetFldId && e.folder !== 'trash');
  } else if (folder.startsWith('label:')) {
    const targetLbl = folder.slice(6).trim().toLowerCase();
    rows = rows.filter(
      (e) =>
        e.folder !== 'trash' &&
        (e.labels || []).some((l) => String(l || '').trim().toLowerCase() === targetLbl),
    );
  } else if (folder === 'inbox') {
    rows = rows.filter((e) => e.folder === 'inbox' && (!isSnoozedActive(e) || Boolean(qRaw)));
  } else if (folder) {
    rows = rows.filter((e) => e.folder === folder);
  }

  if (labelFilter) {
    const targetLbl = labelFilter.toLowerCase();
    rows = rows.filter(
      (e) =>
        e.folder !== 'trash' &&
        (e.labels || []).some((l) => String(l || '').trim().toLowerCase() === targetLbl),
    );
  }

  if (filter === 'unread') rows = rows.filter((e) => !e.is_read);
  else if (filter === 'flagged') rows = rows.filter((e) => e.is_starred);
  else if (filter === 'high') rows = rows.filter((e) => e.priority === 'high');
  else if (filter === 'attachments') rows = rows.filter((e) => (e.cloud_files || []).length > 0 || Boolean(e.ics_raw));

  if (qRaw) {
    rows = searchEmailsWithOperators(db, {
      orgId,
      userId: req.user.id,
      rawQuery: qRaw,
      candidateRows: rows,
    });
  }

  rows.sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0));

  const counts = computeMailCounts(db, { orgId, userId: req.user.id, accountId, nowIso });
  res.json({ emails: rows, counts });
});

app.get('/api/mail/folders', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const folders = db
    .prepare("SELECT * FROM mail_folders WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ? ORDER BY sort_order ASC, created_at ASC")
    .all(orgId, req.user.id);
  const countRows = db
    .prepare("SELECT custom_folder_id, COUNT(*) as c FROM emails WHERE owner_user_id = ? AND folder != 'trash' AND custom_folder_id IS NOT NULL GROUP BY custom_folder_id")
    .all(req.user.id);
  const cMap = new Map(countRows.map((r) => [r.custom_folder_id, r.c]));
  res.json({ folders: folders.map((f) => ({ ...f, count: cMap.get(f.id) || 0 })) });
});

app.post('/api/mail/folders', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Tên thư mục không được trống' });
  const orgId = getUserOrgId(req);
  const id = `mfld-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const maxOrder = db
    .prepare("SELECT MAX(sort_order) as m FROM mail_folders WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ?")
    .get(orgId, req.user.id)?.m ?? -1;
  db.prepare('INSERT INTO mail_folders (id, org_id, user_id, name, parent_id, sort_order, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, orgId, req.user.id, name.slice(0, 50), req.body?.parent_id || null, maxOrder + 1, now);
  const created = db.prepare('SELECT * FROM mail_folders WHERE id = ?').get(id);
  res.status(201).json({ ...created, count: 0 });
});

app.patch('/api/mail/folders/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM mail_folders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy thư mục' });
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Tên thư mục không được trống' });
  db.prepare('UPDATE mail_folders SET name = ? WHERE id = ?').run(name.slice(0, 50), req.params.id);
  res.json(db.prepare('SELECT * FROM mail_folders WHERE id = ?').get(req.params.id));
});

app.delete('/api/mail/folders/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM mail_folders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy thư mục' });
  db.prepare('UPDATE emails SET custom_folder_id = NULL WHERE custom_folder_id = ? AND owner_user_id = ?').run(req.params.id, req.user.id);
  db.prepare('DELETE FROM mail_folders WHERE id = ?').run(req.params.id);
  res.json({ ok: true, id: req.params.id });
});

app.get('/api/mail/identities', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const org = db.prepare('SELECT name FROM organizations WHERE id = ?').get(orgId);
  const accounts = db
    .prepare(
      "SELECT id, user_id, display_name, email_address, provider, auth_type, color, scope, status, is_default FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? AND active = 1 AND (user_id = ? OR user_id IS NULL OR user_id = '') ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, is_default DESC, updated_at DESC",
    )
    .all(orgId, req.user.id, req.user.id);

  const hasDefaultAcc = accounts.some((a) => a.is_default && a.user_id === req.user.id);
  const identities = [
    {
      id: 'self',
      name: req.user.name,
      email: req.user.email,
      label: `${req.user.name} <${req.user.email}>`,
      is_default: !hasDefaultAcc,
      provider: 'internal',
      auth_type: 'internal',
      color: '#0B1F5C',
      scope: 'internal',
      status: 'verified',
    },
  ];
  for (const acc of accounts) {
    if (!acc.email_address) continue;
    const disp = acc.display_name || org?.name || 'EkoTech Mail';
    identities.push({
      id: acc.id,
      name: disp,
      email: acc.email_address,
      label: `${disp} <${acc.email_address}>`,
      is_default: Boolean(acc.is_default),
      provider: acc.provider || 'smtp_imap',
      auth_type: acc.auth_type || 'password',
      color: acc.color || '#0052FF',
      scope: acc.scope || (acc.user_id ? 'personal' : 'shared'),
      status: acc.status || 'configured',
    });
  }
  identities.sort((a, b) => (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0));
  res.json({ identities });
});

app.get('/api/mail/labels', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const labels = db
    .prepare("SELECT * FROM mail_labels WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ? ORDER BY created_at ASC, name ASC")
    .all(orgId, req.user.id);
  const mailRows = db
    .prepare("SELECT labels_json FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND owner_user_id = ? AND folder != 'trash'")
    .all(orgId, req.user.id);
  const countMap = new Map();
  for (const r of mailRows) {
    for (const l of parseJson(r.labels_json, [])) {
      const key = String(l || '').trim().toLowerCase();
      if (key) countMap.set(key, (countMap.get(key) || 0) + 1);
    }
  }
  res.json({ labels: labels.map((l) => ({ ...l, count: countMap.get(String(l.name).trim().toLowerCase()) || 0 })) });
});

app.post('/api/mail/labels', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const name = String(req.body?.name || '').trim().slice(0, 40);
  const color = /^#[0-9A-Fa-f]{6}$/.test(String(req.body?.color || '').trim()) ? String(req.body.color).trim() : '#0052FF';
  if (!name) return res.status(400).json({ error: 'Tên nhãn không được trống' });
  const dup = db
    .prepare("SELECT id FROM mail_labels WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ? AND lower(name) = lower(?)")
    .get(orgId, req.user.id, name);
  if (dup) return res.status(409).json({ error: 'Nhãn này đã tồn tại' });
  const id = `mlbl-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO mail_labels (id, org_id, user_id, name, color, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, orgId, req.user.id, name, color, now);
  res.status(201).json({ ...db.prepare('SELECT * FROM mail_labels WHERE id = ?').get(id), count: 0 });
});

app.patch('/api/mail/labels/:id', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db
    .prepare("SELECT * FROM mail_labels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND user_id = ?")
    .get(req.params.id, orgId, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhãn' });
  const nextName = req.body?.name !== undefined ? String(req.body.name || '').trim().slice(0, 40) : existing.name;
  if (!nextName) return res.status(400).json({ error: 'Tên nhãn không được trống' });
  const nextColor =
    req.body?.color && /^#[0-9A-Fa-f]{6}$/.test(String(req.body.color).trim())
      ? String(req.body.color).trim()
      : existing.color;
  db.prepare('UPDATE mail_labels SET name = ?, color = ? WHERE id = ?').run(nextName, nextColor, existing.id);
  if (nextName !== existing.name) {
    const userMails = db
      .prepare("SELECT id, labels_json FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND owner_user_id = ?")
      .all(orgId, req.user.id);
    const updStmt = db.prepare('UPDATE emails SET labels_json = ? WHERE id = ?');
    for (const m of userMails) {
      const arr = parseJson(m.labels_json, []);
      if (arr.some((x) => String(x) === existing.name)) {
        const nextArr = Array.from(new Set(arr.map((x) => (String(x) === existing.name ? nextName : String(x)))));
        updStmt.run(JSON.stringify(nextArr), m.id);
      }
    }
  }
  res.json(db.prepare('SELECT * FROM mail_labels WHERE id = ?').get(existing.id));
});

app.delete('/api/mail/labels/:id', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db
    .prepare("SELECT * FROM mail_labels WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND user_id = ?")
    .get(req.params.id, orgId, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhãn' });
  const userMails = db
    .prepare("SELECT id, labels_json FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND owner_user_id = ?")
    .all(orgId, req.user.id);
  const updStmt = db.prepare('UPDATE emails SET labels_json = ? WHERE id = ?');
  for (const m of userMails) {
    const arr = parseJson(m.labels_json, []);
    const nextArr = arr.filter((x) => String(x) !== existing.name);
    if (nextArr.length !== arr.length) updStmt.run(JSON.stringify(nextArr), m.id);
  }
  db.prepare('DELETE FROM mail_labels WHERE id = ?').run(existing.id);
  res.json({ ok: true, id: existing.id });
});

app.get('/api/mail/preferences', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const row = db
    .prepare("SELECT undo_send_seconds, updated_at FROM mail_user_prefs WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(req.user.id, orgId);
  res.json({ undo_send_seconds: row ? Number(row.undo_send_seconds) : 10, updated_at: row?.updated_at || null });
});

app.put('/api/mail/preferences', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const rawSec = Number(req.body?.undo_send_seconds);
  if (![0, 5, 10, 20, 30].includes(rawSec)) {
    return res.status(400).json({ error: 'Thời gian hoàn tác gửi chỉ hỗ trợ 0, 5, 10, 20 hoặc 30 giây' });
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO mail_user_prefs (user_id, org_id, undo_send_seconds, updated_at)
     VALUES (?,?,?,?)
     ON CONFLICT(user_id, org_id) DO UPDATE SET undo_send_seconds = excluded.undo_send_seconds, updated_at = excluded.updated_at`,
  ).run(req.user.id, orgId, rawSec, now);
  res.json({ undo_send_seconds: rawSec, updated_at: now });
});

app.post('/api/mail/run-maintenance', requireAuth, async (req, res) => {
  const orgId = getUserOrgId(req);
  const useSimNow =
    req.body?.now &&
    (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1' || req.user.role_key === 'admin' || req.user.is_platform_admin);
  const nowIso = useSimNow && !Number.isNaN(Date.parse(String(req.body.now)))
    ? new Date(Date.parse(String(req.body.now))).toISOString()
    : new Date().toISOString();

  const woken_snoozed = wakeDueSnoozedEmails(db, broadcast, createNotification, {
    orgId,
    userId: req.user.id,
    nowIso,
  });

  const dueOutbox = db
    .prepare(
      "SELECT id FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND owner_user_id = ? AND folder = 'outbox' AND send_after IS NOT NULL AND send_after <= ?",
    )
    .all(orgId, req.user.id, nowIso);
  let flushed_outbox = 0;
  for (const row of dueOutbox) {
    const resFlush = await flushUndoOutboxEmail(db, broadcast, row.id, createNotification);
    if (resFlush) flushed_outbox += 1;
  }
  res.json({ ok: true, now: nowIso, woken_snoozed, flushed_outbox });
});

app.get('/api/mail/threads/:threadId', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const threadId = String(req.params.threadId || '').trim();
  const outboxStmt = db.prepare('SELECT id, status, last_error FROM mail_outbox WHERE email_id = ? ORDER BY created_at DESC LIMIT 1');
  const rows = db
    .prepare(
      "SELECT * FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND thread_id = ? AND (owner_user_id = ? OR owner_user_id = 'all') AND folder != 'trash' ORDER BY created_at ASC",
    )
    .all(orgId, threadId, req.user.id)
    .map((row) => {
      const em = serializeEmail(row);
      const ob = outboxStmt.get(em.id);
      return ob ? { ...em, outbox_id: ob.id, outbox_status: ob.status, outbox_error: ob.last_error } : em;
    });
  res.json({ thread_id: threadId, messages: rows });
});

app.post('/api/mail', requireAuth, async (req, res) => {
  const {
    to_emails = [],
    cc_emails = [],
    bcc_emails = [],
    subject = '(Không có tiêu đề)',
    body = '',
    body_html = '',
    folder = 'sent',
    labels = [],
    cloud_files = [],
    priority = 'normal',
    thread_id = null,
    in_reply_to = null,
    draft_id = null,
    scheduled_at = null,
    separate_send = false,
    read_receipt = false,
    custom_folder_id = null,
    sender_account_id = null,
    from_email = '',
    from_name = '',
    ics_raw = null,
    undo_delay_sec = undefined,
    use_undo_delay = false,
  } = req.body || {};

  const parseEmailList = (raw) =>
    Array.isArray(raw)
      ? raw.map((x) => String(x).trim()).filter(Boolean)
      : String(raw || '').split(',').map((x) => x.trim()).filter(Boolean);

  const toList = parseEmailList(to_emails);
  const ccList = parseEmailList(cc_emails);
  const bccList = parseEmailList(bcc_emails);
  const id = `mail-${uuid().slice(0, 8)}`;
  const tid = thread_id || `thr-${uuid().slice(0, 6)}`;
  const now = new Date().toISOString();
  const orgId = getUserOrgId(req);
  if (Array.isArray(cloud_files) && cloud_files.length > 0) {
    for (const item of cloud_files) {
      const fileId = typeof item === 'string' ? item : item?.id;
      if (!fileId) return res.status(403).json({ error: 'Tệp đính kèm EkoDrive không hợp lệ' });
      const cf = db.prepare('SELECT * FROM cloud_files WHERE id = ? AND trashed = 0').get(String(fileId));
      if (
        !cf ||
        (cf.org_id || 'org-ekotech') !== orgId ||
        cloudFileAccessLevel(db, cf, req.user, orgId) === null
      ) {
        return res.status(403).json({ error: 'Bạn không có quyền đính kèm tệp EkoDrive này' });
      }
    }
  }
  const cleanText = String(body || '');
  const snippet = cleanText.replace(/\s+/g, ' ').trim().slice(0, 120);
  const isScheduled = folder !== 'drafts' && Boolean(scheduled_at);
  const baseTargetFolder = folder === 'drafts' ? 'drafts' : isScheduled ? 'scheduled' : 'sent';

  let undoDelaySec = 0;
  if (baseTargetFolder === 'sent') {
    if (undo_delay_sec !== undefined) {
      const n = Number(undo_delay_sec);
      if (Number.isFinite(n) && n > 0) undoDelaySec = Math.min(30, Math.round(n));
    } else if (use_undo_delay) {
      const pref = db
        .prepare("SELECT undo_send_seconds FROM mail_user_prefs WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
        .get(req.user.id, orgId);
      undoDelaySec = pref ? Math.max(0, Math.min(30, Number(pref.undo_send_seconds))) : 10;
    }
  }
  const targetFolder = undoDelaySec > 0 ? 'outbox' : baseTargetFolder;
  const sendAfterIso = undoDelaySec > 0 ? new Date(Date.now() + undoDelaySec * 1000).toISOString() : null;
  const icsInvite = extractIcsInvite(db, { ics_raw, body_text: cleanText, cloud_files });

  let fromEmail = req.user.email;
  let fromName = req.user.name;
  let resolvedSenderAccId = null;
  if (sender_account_id && sender_account_id !== 'self') {
    const acc = db
      .prepare("SELECT id, display_name, email_address FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND active = 1 AND (user_id = ? OR user_id IS NULL OR user_id = '')")
      .get(String(sender_account_id), orgId, req.user.id);
    if (acc?.email_address) {
      fromEmail = acc.email_address;
      fromName = acc.display_name || req.user.name;
      resolvedSenderAccId = acc.id;
    }
  } else if (from_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(from_email).trim())) {
    const cleanFromEmail = String(from_email).trim();
    const cleanFromName = String(from_name || '').trim();
    const acc = db
      .prepare("SELECT id, display_name, email_address FROM mail_accounts WHERE lower(email_address) = lower(?) AND COALESCE(org_id, 'org-ekotech') = ? AND active = 1 AND (user_id = ? OR user_id IS NULL OR user_id = '')")
      .get(cleanFromEmail, orgId, req.user.id);
    if (acc?.email_address) {
      resolvedSenderAccId = acc.id;
      fromEmail = acc.email_address;
      fromName = cleanFromName || acc.display_name || req.user.name;
    } else if (cleanFromEmail.toLowerCase() === String(req.user.email || '').toLowerCase()) {
      fromEmail = req.user.email;
      fromName = cleanFromName || req.user.name;
    }
  }

  const senderDomain = (fromEmail || '').includes('@') ? fromEmail.split('@')[1] : 'ekotech.io.vn';
  const messageId = `<${id}.${Date.now()}@${senderDomain}>`;

  let resolvedInReplyTo = in_reply_to ? String(in_reply_to).trim() : null;
  let referencesHeader = resolvedInReplyTo || null;
  if (thread_id && !resolvedInReplyTo) {
    const parentMsg = db
      .prepare('SELECT message_id, references_header FROM emails WHERE thread_id = ? AND message_id IS NOT NULL ORDER BY created_at DESC LIMIT 1')
      .get(thread_id);
    if (parentMsg?.message_id) {
      resolvedInReplyTo = parentMsg.message_id;
      referencesHeader = [parentMsg.references_header, parentMsg.message_id].filter(Boolean).join(' ');
    }
  }

  const allUsers = db.prepare('SELECT id, email FROM users WHERE active = 1').all();
  const userByEmail = new Map(allUsers.map((u) => [String(u.email || '').toLowerCase(), u]));
  const isInternalAddr = (addr) => userByEmail.has(String(addr || '').toLowerCase());

  const externalTo = toList.filter((a) => !isInternalAddr(a));
  const externalCc = ccList.filter((a) => !isInternalAddr(a));
  const externalBcc = bccList.filter((a) => !isInternalAddr(a));
  const hasExternal = externalTo.length + externalCc.length + externalBcc.length > 0;

  const direction = hasExternal ? 'outbound_external' : 'internal';
  const deliveryStatus =
    targetFolder === 'drafts'
      ? 'draft'
      : targetFolder === 'outbox'
        ? 'undo_pending'
        : targetFolder === 'scheduled' || hasExternal
          ? 'queued'
          : 'delivered';

  db.prepare(
    `INSERT INTO emails
     (id, org_id, account_id, thread_id, folder, custom_folder_id, scheduled_at, send_after, separate_send, read_receipt, sender_account_id, from_email, from_name, to_emails_json, cc_emails_json, bcc_emails_json, subject, body, body_html, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, message_id, in_reply_to, references_header, direction, delivery_status, owner_user_id, created_at, ics_raw, ics_event_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    orgId,
    resolvedSenderAccId,
    tid,
    targetFolder,
    custom_folder_id || null,
    isScheduled ? String(scheduled_at) : null,
    sendAfterIso,
    separate_send ? 1 : 0,
    read_receipt ? 1 : 0,
    resolvedSenderAccId,
    fromEmail,
    fromName,
    JSON.stringify(toList),
    JSON.stringify(ccList),
    JSON.stringify(bccList),
    String(subject || '(Không có tiêu đề)').trim(),
    cleanText,
    String(body_html || ''),
    snippet,
    JSON.stringify(labels),
    JSON.stringify(cloud_files),
    1,
    0,
    priority,
    messageId,
    resolvedInReplyTo,
    referencesHeader,
    direction,
    deliveryStatus,
    req.user.id,
    now,
    icsInvite?.ics_raw || null,
    icsInvite ? JSON.stringify(icsInvite.ics_event) : null,
  );
  let created = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(id));
  broadcast('mail:created', created, null, { orgId: created?.org_id || getUserOrgId(req), userId: req.user.id });

  if (draft_id && (targetFolder === 'sent' || targetFolder === 'outbox' || targetFolder === 'scheduled')) {
    const removed = db
      .prepare("DELETE FROM emails WHERE id = ? AND folder = 'drafts' AND owner_user_id = ?")
      .run(String(draft_id), req.user.id);
    if (removed.changes > 0) {
      broadcast(
        'mail:deleted',
        { id: String(draft_id), owner_user_id: req.user.id, was_unread: false },
        null,
        { orgId: getUserOrgId(req), userId: req.user.id },
      );
    }
  }

  if (targetFolder === 'outbox') {
    scheduleUndoOutboxFlush(db, broadcast, id, undoDelaySec * 1000, createNotification);
    created = { ...created, undo_delay_sec: undoDelaySec };
  } else if (targetFolder === 'sent') {
    const delivered = await deliverEmailCopiesAndExternal(
      db,
      broadcast,
      db.prepare('SELECT * FROM emails WHERE id = ?').get(id),
      createNotification,
    );
    if (delivered) created = delivered;
  }
  res.status(201).json(created);
});

function requireOwnedEmail(req, res, emailId) {
  const orgId = getUserOrgId(req);
  const row = requireOrgRow(db, 'emails', emailId, orgId);
  if (!row) {
    res.status(404).json({ error: 'Không tìm thấy email' });
    return null;
  }
  if (row.owner_user_id !== req.user.id && row.owner_user_id !== 'all') {
    res.status(403).json({ error: 'Bạn không có quyền thao tác trên email của người khác' });
    return null;
  }
  return row;
}

const ALLOWED_PATCH_MAIL_FOLDERS = new Set(['inbox', 'archive', 'trash', 'spam', 'drafts']);

app.post('/api/mail/:id/send-now', requireAuth, async (req, res) => {
  const existing = requireOrgRow(db, 'emails', req.params.id, getUserOrgId(req));
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy email hẹn giờ' });
  if (existing.owner_user_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không có quyền gửi email của người khác' });
  }
  const updated =
    existing.folder === 'outbox'
      ? await flushUndoOutboxEmail(db, broadcast, existing.id, createNotification)
      : await dispatchScheduledEmailRecord(db, broadcast, existing, createNotification);
  res.json(updated || serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(existing.id)));
});

app.post('/api/mail/:id/cancel-send', requireAuth, (req, res) => {
  const existing = requireOwnedEmail(req, res, req.params.id);
  if (!existing) return;
  cancelUndoOutboxTimer(existing.id);
  const info = db
    .prepare("UPDATE emails SET folder = 'drafts', delivery_status = 'draft', send_after = NULL WHERE id = ? AND folder = 'outbox'")
    .run(existing.id);
  if (!info.changes) {
    return res.status(409).json({ error: 'Email đã được gửi đi hoặc không nằm trong hộp thư chờ hoàn tác' });
  }
  const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(existing.id));
  broadcast('mail:updated', { ...updated, owner_user_id: existing.owner_user_id, was_unread: false }, null, {
    orgId: updated?.org_id || getUserOrgId(req),
    userId: existing.owner_user_id,
  });
  res.json({ ok: true, cancelled: true, email: updated });
});

app.post('/api/mail/:id/snooze', requireAuth, (req, res) => {
  const existing = requireOwnedEmail(req, res, req.params.id);
  if (!existing) return;
  const raw = req.body?.snoozed_until;
  let nextSnooze = null;
  let nextFolder = existing.folder;
  if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
    const ms = Date.parse(String(raw));
    if (Number.isNaN(ms)) return res.status(400).json({ error: 'Thời điểm hoãn (snooze) không hợp lệ' });
    nextSnooze = new Date(ms).toISOString();
  } else {
    nextFolder = existing.folder === 'snoozed' ? 'inbox' : existing.folder;
  }
  db.prepare('UPDATE emails SET snoozed_until = ?, folder = ? WHERE id = ?').run(nextSnooze, nextFolder, existing.id);
  const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(existing.id));
  broadcast('mail:updated', { ...updated, owner_user_id: existing.owner_user_id, was_unread: false }, null, {
    orgId: updated?.org_id || getUserOrgId(req),
    userId: existing.owner_user_id,
  });
  res.json(updated);
});

app.post('/api/mail/:id/ics/add-to-calendar', requireAuth, (req, res) => {
  const existing = requireOwnedEmail(req, res, req.params.id);
  if (!existing) return;
  const orgId = getUserOrgId(req);
  if (existing.linked_calendar_event_id) {
    const found = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(existing.linked_calendar_event_id);
    if (found) {
      return res.json({ created: false, event: serializeCalendarEvent(found), email: serializeEmail(existing) });
    }
  }
  const invite =
    parseJson(existing.ics_event_json, null) ||
    extractIcsInvite(db, { ics_raw: existing.ics_raw, body_text: existing.body })?.ics_event;
  if (!invite || !invite.start_at) {
    return res.status(400).json({ error: 'Email này không chứa lời mời sự kiện .ics hợp lệ' });
  }
  const timing = normalizeEventTiming({
    start_at: invite.start_at,
    end_at: invite.end_at,
    all_day: Boolean(invite.all_day),
    timezone: invite.timezone || 'Asia/Ho_Chi_Minh',
  });
  if (timing.error) return res.status(400).json({ error: timing.error });

  const calId = `cal-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO calendar_events
     (id,org_id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at,start_at,end_at,timezone,all_day,rrule,exdates_json,reminders_json,visibility)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    calId,
    orgId,
    String(invite.title || existing.subject || 'Sự kiện từ Email').trim(),
    String(invite.description || existing.snippet || ''),
    timing.event_date,
    timing.start_time,
    timing.end_time,
    'meeting',
    String(invite.room_or_link || ''),
    JSON.stringify([req.user.id]),
    req.user.id,
    now,
    timing.start_at,
    timing.end_at,
    timing.timezone,
    timing.all_day ? 1 : 0,
    invite.rrule || null,
    '[]',
    JSON.stringify([15]),
    'public',
  );
  db.prepare('UPDATE emails SET linked_calendar_event_id = ? WHERE id = ?').run(calId, existing.id);
  const createdEv = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(calId));
  const updatedMail = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(existing.id));
  broadcast('calendar:created', createdEv, null, { orgId });
  broadcast('mail:updated', { ...updatedMail, owner_user_id: existing.owner_user_id }, null, {
    orgId,
    userId: existing.owner_user_id,
  });
  res.status(201).json({ created: true, event: createdEv, email: updatedMail });
});

app.post('/api/mail/:id/ics/rsvp', requireAuth, (req, res) => {
  const existing = requireOwnedEmail(req, res, req.params.id);
  if (!existing) return;
  const orgId = getUserOrgId(req);
  const status = String(req.body?.status || '').trim();
  if (!['accepted', 'tentative', 'declined'].includes(status)) {
    return res.status(400).json({ error: 'Phản hồi RSVP phải là accepted, tentative hoặc declined' });
  }
  const invite =
    parseJson(existing.ics_event_json, null) ||
    extractIcsInvite(db, { ics_raw: existing.ics_raw, body_text: existing.body })?.ics_event;
  if (!invite || !invite.start_at) {
    return res.status(400).json({ error: 'Email này không chứa lời mời sự kiện .ics hợp lệ' });
  }

  let linkedEventId = existing.linked_calendar_event_id || null;
  if (!linkedEventId && status !== 'declined') {
    const timing = normalizeEventTiming({
      start_at: invite.start_at,
      end_at: invite.end_at,
      all_day: Boolean(invite.all_day),
      timezone: invite.timezone || 'Asia/Ho_Chi_Minh',
    });
    if (!timing.error) {
      linkedEventId = `cal-${uuid().slice(0, 8)}`;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO calendar_events
         (id,org_id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at,start_at,end_at,timezone,all_day,rrule,exdates_json,reminders_json,visibility)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        linkedEventId,
        orgId,
        String(invite.title || existing.subject || 'Sự kiện từ Email').trim(),
        String(invite.description || existing.snippet || ''),
        timing.event_date,
        timing.start_time,
        timing.end_time,
        'meeting',
        String(invite.room_or_link || ''),
        JSON.stringify([req.user.id]),
        req.user.id,
        now,
        timing.start_at,
        timing.end_at,
        timing.timezone,
        timing.all_day ? 1 : 0,
        invite.rrule || null,
        '[]',
        JSON.stringify([15]),
        'public',
      );
      const createdEv = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(linkedEventId));
      broadcast('calendar:created', createdEv, null, { orgId });
    }
  }

  const now = new Date().toISOString();
  if (linkedEventId) {
    db.prepare(
      'INSERT INTO calendar_rsvps (id, event_id, user_id, status, note, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at',
    ).run(`rsvp-${uuid().slice(0, 8)}`, linkedEventId, req.user.id, status, String(req.body?.note || '').slice(0, 300), now);
  }

  const nextInvite = { ...invite, rsvp_status: status };
  db.prepare('UPDATE emails SET ics_event_json = ?, linked_calendar_event_id = ? WHERE id = ?').run(
    JSON.stringify(nextInvite),
    linkedEventId,
    existing.id,
  );

  const orgAddr = String(invite.organizer || existing.from_email || '').trim().toLowerCase();
  if (orgAddr) {
    const orgUser = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND active = 1').get(orgAddr);
    if (orgUser && orgUser.id !== req.user.id) {
      const label = status === 'accepted' ? 'sẽ tham gia' : status === 'declined' ? 'từ chối' : 'có thể tham gia';
      createNotification(db, broadcast, {
        user_id: orgUser.id,
        org_id: orgId,
        type: 'calendar',
        title: `${req.user.name} ${label}: ${invite.title || existing.subject}`,
        body: 'Phản hồi từ lời mời .ics qua EkoMail',
        target_tab: 'calendar',
        target_id: linkedEventId || existing.id,
      });
    }
  }

  let reply = null;
  if (req.body?.send_reply !== false && String(invite.method || 'REQUEST').toUpperCase() === 'REQUEST') {
    reply = summarizeInvite(sendInviteReply(db, broadcast, { orgId, user: req.user, emailRow: existing, invite, status }));
  }

  const updatedMail = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(existing.id));
  broadcast('mail:updated', { ...updatedMail, owner_user_id: existing.owner_user_id }, null, {
    orgId,
    userId: existing.owner_user_id,
  });
  res.json({ ok: true, status, event_id: linkedEventId, email: updatedMail, reply });
});

app.patch('/api/mail/:id', requireAuth, (req, res) => {
  const existing = requireOwnedEmail(req, res, req.params.id);
  if (!existing) return;
  const b = req.body || {};
  if (b.scheduled_at !== undefined) {
    return res.status(400).json({ error: 'Không thể đặt lịch gửi qua PATCH; vui lòng dùng luồng gửi email' });
  }
  if (b.folder !== undefined && !ALLOWED_PATCH_MAIL_FOLDERS.has(String(b.folder))) {
    return res.status(400).json({ error: 'Thư mục không hợp lệ; chỉ chấp nhận inbox, archive, trash, spam, drafts' });
  }
  let nextSnooze = existing.snoozed_until || null;
  if (b.snoozed_until !== undefined) {
    if (b.snoozed_until === null || String(b.snoozed_until).trim() === '') {
      nextSnooze = null;
    } else {
      const ms = Date.parse(String(b.snoozed_until));
      if (Number.isNaN(ms)) return res.status(400).json({ error: 'Thời điểm hoãn (snooze) không hợp lệ' });
      nextSnooze = new Date(ms).toISOString();
    }
  }
  const isDraft = existing.folder === 'drafts';
  const nextBody = isDraft && b.body !== undefined ? b.body : existing.body;
  const nextSnippet = isDraft && b.body !== undefined ? String(b.body).replace(/\s+/g, ' ').trim().slice(0, 120) : existing.snippet;
  const starInput = b.is_starred !== undefined ? b.is_starred : b.starred;
  const pinInput = b.is_pinned !== undefined ? b.is_pinned : b.pinned;
  db.prepare(
    'UPDATE emails SET folder=?, custom_folder_id=?, scheduled_at=?, snoozed_until=?, subject=?, body=?, body_html=?, snippet=?, labels_json=?, cloud_files_json=?, is_read=?, is_starred=?, is_pinned=?, priority=? WHERE id=?',
  ).run(
    b.folder ?? existing.folder,
    b.custom_folder_id !== undefined ? b.custom_folder_id : existing.custom_folder_id,
    existing.scheduled_at,
    nextSnooze,
    isDraft && b.subject !== undefined ? b.subject : existing.subject,
    nextBody,
    isDraft && b.body_html !== undefined ? b.body_html : existing.body_html,
    nextSnippet,
    b.labels !== undefined ? JSON.stringify(b.labels) : existing.labels_json,
    isDraft && b.cloud_files !== undefined ? JSON.stringify(b.cloud_files) : existing.cloud_files_json,
    b.is_read !== undefined ? (b.is_read ? 1 : 0) : existing.is_read,
    starInput !== undefined ? (starInput ? 1 : 0) : existing.is_starred,
    pinInput !== undefined ? (pinInput ? 1 : 0) : (existing.is_pinned || 0),
    isDraft && b.priority !== undefined ? b.priority : existing.priority,
    req.params.id,
  );
  const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(req.params.id));
  const wasUnread = existing.folder === 'inbox' && !existing.is_read;
  broadcast('mail:updated', { ...updated, owner_user_id: existing.owner_user_id, was_unread: wasUnread }, null, {
    orgId: updated?.org_id || getUserOrgId(req),
    userId: existing.owner_user_id,
  });

  if (existing.imap_uid && existing.account_id && (b.is_read !== undefined || starInput !== undefined)) {
    const acc = db.prepare('SELECT * FROM mail_accounts WHERE id = ? AND active = 1').get(existing.account_id);
    if (acc) {
      void syncEmailFlagsToImap(db, acc, existing.imap_uid, {
        is_read: b.is_read !== undefined ? Boolean(b.is_read) : undefined,
        is_starred: starInput !== undefined ? Boolean(starInput) : undefined,
      });
    }
  }

  res.json(updated);
});

app.delete('/api/mail/:id', requireAuth, (req, res) => {
  const existing = requireOwnedEmail(req, res, req.params.id);
  if (!existing) return;
  cancelUndoOutboxTimer(req.params.id);
  const wasUnread = existing.folder === 'inbox' && !existing.is_read;
  if (existing.imap_uid && existing.account_id) {
    const acc = db.prepare('SELECT * FROM mail_accounts WHERE id = ? AND active = 1').get(existing.account_id);
    if (acc) {
      void syncEmailFlagsToImap(db, acc, existing.imap_uid, { deleted: true });
    }
  }
  if (existing.folder !== 'trash') {
    db.prepare("UPDATE emails SET folder = 'trash' WHERE id = ?").run(req.params.id);
    const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(req.params.id));
    broadcast('mail:updated', { ...updated, owner_user_id: existing.owner_user_id, was_unread: wasUnread }, null, {
      orgId: updated?.org_id || getUserOrgId(req),
      userId: existing.owner_user_id,
    });
    return res.json({ ok: true, trashed: true, email: updated });
  }
  db.prepare('DELETE FROM emails WHERE id = ?').run(req.params.id);
  broadcast('mail:deleted', { id: req.params.id, owner_user_id: existing.owner_user_id, was_unread: wasUnread }, null, {
    orgId: existing.org_id || getUserOrgId(req),
    userId: existing.owner_user_id,
  });
  res.json({ ok: true, deleted: true });
});

app.post('/api/mail/:id/share-to-chat', requireAuth, (req, res) => {
  const rawEmail = requireOwnedEmail(req, res, req.params.id);
  if (!rawEmail) return;
  const email = serializeEmail(rawEmail);
  const channelId = req.body?.channel_id || 'ch-general';
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
  if (!ch || !canAccessChannel(ch, req.user)) return res.status(403).json({ error: 'Không có quyền gửi vào kênh này' });
  const msgId = `msg-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,msg_type,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    msgId,
    channelId,
    req.user.id,
    `Chia sẻ Email: ${email.subject}`,
    'mail',
    JSON.stringify({
      emailId: email.id,
      subject: email.subject,
      fromName: email.from_name,
      fromEmail: email.from_email,
      snippet: email.snippet,
      labels: email.labels,
    }),
    '[]',
    JSON.stringify(email.cloud_files || []),
    '[]',
    '{}',
    0,
    0,
    'user',
    now,
  );
  const rawMailMsg = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
  const msg = enrichMessageForUser(rawMailMsg, req.user.id);
  broadcast('message:created', serializeMessageForBroadcast(rawMailMsg), null, { orgId: ch.org_id || getUserOrgId(req) });
  res.status(201).json(msg);
});

app.post('/api/mail/:id/to-task', requirePermission(db, 'task:write'), (req, res) => {
  const rawEmail = requireOwnedEmail(req, res, req.params.id);
  if (!rawEmail) return;
  const email = serializeEmail(rawEmail);
  const id = `task-${uuid().slice(0, 8)}`;
  const orgId = getUserOrgId(req);
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,due_date,tags_json,subtasks_json,cloud_files_json,project_id,estimate_hours,actual_minutes,position,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    orgId,
    email.subject,
    `Từ email của ${email.from_name} (${email.from_email}):\n\n${email.body}`,
    'todo',
    email.priority === 'high' ? 'high' : 'medium',
    req.body?.assignee_id || req.user.id,
    req.body?.due_date || toVnDateParts(new Date(Date.now() + 2 * 86400000).toISOString()).workDate,
    JSON.stringify(['FromMail', ...(email.labels || []).slice(0, 2)]),
    '[]',
    JSON.stringify(email.cloud_files || []),
    req.body?.project_id || 'proj-ekotech',
    2,
    0,
    0,
    now,
  );
  const task = serializeTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
  broadcast('task:created', task, null, { orgId: task?.org_id || getUserOrgId(req) });
  dispatchWebhookEvent(db, req.user.active_org_id || 'org-ekotech', 'task.created', { id: task.id, title: task.title, assignee_id: task.assignee_id, due_date: task.due_date });
  if (task.assignee_id && task.assignee_id !== req.user.id) {
    createNotification(db, broadcast, {
      user_id: task.assignee_id,
      type: 'task',
      title: `Bạn được giao việc: ${task.title}`,
      body: `${req.user.name} đã giao một công việc mới cho bạn.`,
      target_tab: 'tasks',
      target_id: task.id,
    });
  }
  res.status(201).json(task);
});

// ===================== V3 WAVE 1: EKOSHEET (SPREADSHEETS) =====================

// Checks that growing sheet/doc content by growthBytes still fits the org quota.
// Returns null when it fits, or the JSON body to send with its status.
function officeQuotaError(orgId, growthBytes) {
  if (!(growthBytes > 0)) return null;
  try {
    assertOrgStorageQuota(db, orgId, growthBytes);
    return null;
  } catch (err) {
    if (err?.status) {
      return { status: err.status, body: { error: err.message, code: err.code, quota_bytes: err.quota_bytes, used_bytes: err.used_bytes } };
    }
    throw err;
  }
}


app.get('/api/sheets', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  if (req.query.trashed === '1') {
    const cutoff = new Date(Date.now() - SHEET_TRASH_DAYS * 86400 * 1000).toISOString();
    const isAdmin = hasPermission(db, req.user, '*');
    const trashRows = db
      .prepare("SELECT id, org_id, title, folder, owner_id, visibility, org_access, version, locale, updated_at, created_at, deleted_at FROM spreadsheets WHERE deleted_at IS NOT NULL AND deleted_at >= ? AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY deleted_at DESC")
      .all(cutoff, orgId)
      .filter((s) => isAdmin || s.owner_id === req.user.id)
      .map((s) => ({
        ...s,
        version: Number(s.version || 1),
        locale: normalizeSheetLocale(s.locale),
        purge_at: new Date(new Date(s.deleted_at).getTime() + SHEET_TRASH_DAYS * 86400 * 1000).toISOString(),
      }));
    return res.json(trashRows);
  }
  const rows = db
    .prepare("SELECT id, org_id, title, folder, owner_id, visibility, org_access, version, locale, updated_at, created_at FROM spreadsheets WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
    .all(orgId)
    .filter((s) => sheetAccessLevel(s, req.user, db) !== null)
    .map((s) => ({ ...s, version: Number(s.version || 1), locale: normalizeSheetLocale(s.locale) }));
  res.json(rows);
});

app.get('/api/sheets/:id', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const row = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!row || row.deleted_at || (row.org_id || 'org-ekotech') !== orgId) return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  if (!sheetAccessLevel(row, req.user, db)) return res.status(403).json({ error: 'Bạn không có quyền xem bảng tính này' });
  recordAdminPrivateAccess(db, { kind: 'sheet', row, user: req.user, mode: 'view', via: 'api' });
  const serialized = serializeSpreadsheet(row);
  const liveTabs = getLiveSheetTabs({ orgId, sheetId: req.params.id, fallbackTabs: serialized.tabs });
  if (liveTabs) {
    serialized.tabs = liveTabs;
  }
  res.json(serialized);
});

app.post('/api/sheets', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể tạo bảng tính' });
  const { title = 'Bảng tính mới', folder = 'Tài chính & KPI', tabs, visibility = 'org', org_access = 'view', locale = 'vi' } = req.body || {};
  const id = `sheet-${uuid().slice(0, 8)}`;
  const orgId = getUserOrgId(req);
  const now = new Date().toISOString();
  const safeTitle = String(title).trim() || 'Bảng tính mới';
  const safeVis = ['org', 'restricted', 'private'].includes(visibility) ? visibility : 'org';
  const safeOrgAccess = org_access === 'edit' ? 'edit' : 'view';
  const safeLocale = normalizeSheetLocale(locale);
  const initialTabs = Array.isArray(tabs) && tabs.length > 0
    ? tabs
    : [{ id: `tab-${uuid().slice(0, 6)}`, name: 'Trang tính 1', cells: { A1: { v: 'Hạng mục', bold: true, bg: '#F3F2EE' }, B1: { v: 'Giá trị', bold: true, bg: '#F3F2EE', align: 'right' } } }];
  const initialTabsJson = JSON.stringify(initialTabs);
  const sizeErr = checkSheetTabsLimits(initialTabs, initialTabsJson);
  if (sizeErr) return res.status(sizeErr.status).json({ error: sizeErr.error, code: sizeErr.code });
  const quotaErr = officeQuotaError(orgId, Buffer.byteLength(initialTabsJson, 'utf8'));
  if (quotaErr) return res.status(quotaErr.status).json(quotaErr.body);
  db.prepare('INSERT INTO spreadsheets (id,org_id,title,folder,owner_id,visibility,org_access,tabs_json,version,locale,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, orgId, safeTitle, folder, req.user.id, safeVis, safeOrgAccess, initialTabsJson, 1, safeLocale, now, now);
  resetSheetYjsRoom({ db, orgId, sheetId: id, title: safeTitle, tabs: initialTabs, locale: safeLocale, version: 1 });
  maybeCreateSheetSnapshot(db, {
    sheetId: id,
    orgId,
    versionNum: 1,
    title: safeTitle,
    tabsJson: initialTabsJson,
    locale: safeLocale,
    editorId: req.user.id,
    summary: 'Khởi tạo bảng tính',
    force: true,
  });
  const created = serializeSpreadsheet(db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(id));
  broadcast('sheet:created', created, null, { orgId });
  res.status(201).json(created);
});

app.patch('/api/sheets/:id', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể chỉnh sửa bảng tính' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  }
  const level = sheetAccessLevel(existing, req.user, db);
  if (!level) return res.status(403).json({ error: 'Bạn không có quyền truy cập bảng tính này' });
  if (level !== 'owner' && level !== 'edit') {
    return res.status(403).json({ error: 'Bạn chỉ có quyền xem bảng tính này' });
  }
  recordAdminPrivateAccess(db, { kind: 'sheet', row: existing, user: req.user, mode: 'edit', via: 'api', notify: notifyAdminPrivateEdit });
  const b = req.body || {};
  const currVersion = Number(existing.version || 1);
  if (b.expected_version !== undefined && Number(b.expected_version) !== currVersion) {
    const latest = serializeSpreadsheet(existing);
    const liveTabs = getLiveSheetTabs({ orgId, sheetId: req.params.id, fallbackTabs: latest.tabs });
    if (liveTabs) latest.tabs = liveTabs;
    return res.status(409).json({
      error: 'Bảng tính vừa được đồng đội cập nhật, vui lòng tải lại phiên bản mới nhất',
      current_version: currVersion,
      latest,
    });
  }
  const canChangeAcl = existing.owner_id === req.user.id || hasPermission(db, req.user, '*');
  const nextVis = canChangeAcl && ['org', 'restricted', 'private'].includes(b.visibility) ? b.visibility : (existing.visibility || 'org');
  const nextOrgAccess = canChangeAcl && ['view', 'edit'].includes(b.org_access) ? b.org_access : (existing.org_access || 'view');
  const nextTitle = b.title !== undefined ? String(b.title) : existing.title;
  const nextFolder = b.folder ?? existing.folder;
  const nextLocale = b.locale !== undefined ? normalizeSheetLocale(b.locale) : normalizeSheetLocale(existing.locale);
  const nextVersion = currVersion + 1;
  const now = new Date().toISOString();

  const existingTabs = parseJson(existing.tabs_json, []);
  const liveTabs = getLiveSheetTabs({ orgId, sheetId: req.params.id, fallbackTabs: existingTabs }) || existingTabs;

  let nextTabs = liveTabs;
  let fullTabsReplaced = false;
  if (Array.isArray(b.tabs_meta)) {
    nextTabs = mergeSheetMetadataOntoTabs(liveTabs, b.tabs_meta);
  } else if (Array.isArray(b.tabs)) {
    nextTabs = b.tabs;
    fullTabsReplaced = true;
  }
  const lockCheck = checkProtectedRangeEdits({
    existingTabs: liveTabs,
    nextTabs,
    userId: req.user.id,
    isOwnerOrAdmin: canChangeAcl,
  });
  if (!lockCheck.ok) {
    return res.status(403).json({
      error: `Vùng ô ${lockCheck.range} đã bị khóa bởi chủ sở hữu bảng tính`,
      code: 'SHEET_RANGE_LOCKED',
      params: { range: lockCheck.range },
    });
  }
  const nextTabsJson = JSON.stringify(nextTabs);
  if (fullTabsReplaced) {
    const sizeErr = checkSheetTabsLimits(nextTabs, nextTabsJson);
    if (sizeErr) return res.status(sizeErr.status).json({ error: sizeErr.error, code: sizeErr.code });
    const growth = Buffer.byteLength(nextTabsJson, 'utf8') - Buffer.byteLength(String(existing.tabs_json || ''), 'utf8');
    const quotaErr = officeQuotaError(orgId, growth);
    if (quotaErr) return res.status(quotaErr.status).json(quotaErr.body);
  }

  db.prepare('UPDATE spreadsheets SET title=?, folder=?, visibility=?, org_access=?, tabs_json=?, version=?, locale=?, updated_at=? WHERE id=?')
    .run(
      nextTitle,
      nextFolder,
      nextVis,
      nextOrgAccess,
      nextTabsJson,
      nextVersion,
      nextLocale,
      now,
      req.params.id,
    );

  if (fullTabsReplaced) {
    resetSheetYjsRoom({ db, orgId, sheetId: req.params.id, title: nextTitle, tabs: nextTabs, locale: nextLocale, version: nextVersion });
  } else if (Array.isArray(b.tabs_meta) || b.title !== undefined || b.locale !== undefined) {
    syncSheetMetaToLiveYjs({ db, orgId, sheetId: req.params.id, tabs: nextTabs, title: nextTitle, locale: nextLocale });
  }

  maybeCreateSheetSnapshot(db, {
    sheetId: req.params.id,
    orgId,
    versionNum: nextVersion,
    title: nextTitle,
    tabsJson: nextTabsJson,
    locale: nextLocale,
    editorId: req.user.id,
    force: false,
  });

  const updated = serializeSpreadsheet(db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id));
  broadcast('sheet:updated', updated, null, { orgId });
  res.json(updated);
});

const xlsxUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

app.get('/api/sheets/:id/export-xlsx', requireAuth, async (req, res) => {
  try {
    const orgId = getUserOrgId(req);
    const row = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
    if (!row || (row.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
    }
    if (!sheetAccessLevel(row, req.user, db)) {
      return res.status(403).json({ error: 'Bạn không có quyền xuất bảng tính này' });
    }
    const serialized = serializeSpreadsheet(row);
    const liveTabs = getLiveSheetTabs({ orgId, sheetId: req.params.id, fallbackTabs: serialized.tabs });
    if (liveTabs) serialized.tabs = liveTabs;
    const buffer = await exportSpreadsheetToXlsxBuffer(serialized);
    const safeName =
      String(serialized.title || 'ekosheet')
        .replace(/[^a-zA-Z0-9._\-\u00C0-\u1EF9 ]+/g, '_')
        .trim() || 'ekosheet';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}.xlsx`)}`);
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Không thể xuất file Excel (.xlsx)' });
  }
});

app.post('/api/sheets/import-xlsx', requireNonGuest, xlsxUpload.single('file'), async (req, res) => {
  try {
    const orgId = getUserOrgId(req);
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'Vui lòng chọn tệp Excel (.xlsx) hợp lệ' });
    }
    const { tabs } = await importXlsxOffThread(req.file.buffer);
    const targetSheetId = String(req.body?.sheet_id || '').trim();
    const rawFilename = String(req.file.originalname || '').replace(/\.xlsx?$/i, '').trim();
    const title = String(req.body?.title || rawFilename || 'Bảng tính Excel').slice(0, 120);
    const now = new Date().toISOString();

    if (targetSheetId) {
      const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(targetSheetId);
      if (!existing || (existing.org_id || 'org-ekotech') !== orgId) {
        return res.status(404).json({ error: 'Không tìm thấy bảng tính đích' });
      }
      const level = sheetAccessLevel(existing, req.user, db);
      if (!level || (level !== 'owner' && level !== 'edit')) {
        return res.status(403).json({ error: 'Bạn không có quyền ghi đè bảng tính này' });
      }
      const existingTabs = parseJson(existing.tabs_json, []);
      const liveTabs = getLiveSheetTabs({ orgId, sheetId: targetSheetId, fallbackTabs: existingTabs }) || existingTabs;
      const mergedTabs = [...liveTabs, ...tabs.map((t, i) => ({ ...t, id: `tab-${uuid().slice(0, 6)}-${i}` }))];
      const nextVersion = Number(existing.version || 1) + 1;
      const nextTabsJson = JSON.stringify(mergedTabs);
      // Same limits, quota and range locks as a normal save of the whole sheet.
      const lockCheck = checkProtectedRangeEdits({
        existingTabs: liveTabs,
        nextTabs: mergedTabs,
        userId: req.user.id,
        isOwnerOrAdmin: existing.owner_id === req.user.id || hasPermission(db, req.user, '*'),
      });
      if (!lockCheck.ok) {
        return res.status(403).json({ error: `Vùng ô ${lockCheck.range} đã bị khóa bởi chủ sở hữu bảng tính`, code: 'SHEET_RANGE_LOCKED', params: { range: lockCheck.range } });
      }
      const sizeErr = checkSheetTabsLimits(mergedTabs, nextTabsJson);
      if (sizeErr) return res.status(sizeErr.status).json({ error: sizeErr.error, code: sizeErr.code });
      const quotaErr = officeQuotaError(
        orgId,
        Buffer.byteLength(nextTabsJson, 'utf8') - Buffer.byteLength(String(existing.tabs_json || ''), 'utf8'),
      );
      if (quotaErr) return res.status(quotaErr.status).json(quotaErr.body);
      db.prepare('UPDATE spreadsheets SET tabs_json = ?, version = ?, updated_at = ? WHERE id = ?').run(
        nextTabsJson,
        nextVersion,
        now,
        targetSheetId,
      );
      resetSheetYjsRoom({
        db,
        orgId,
        sheetId: targetSheetId,
        title: existing.title,
        tabs: mergedTabs,
        locale: normalizeSheetLocale(existing.locale),
        version: nextVersion,
      });
      const updated = serializeSpreadsheet(db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(targetSheetId));
      broadcast('sheet:updated', updated, null, { orgId });
      return res.json(updated);
    }

    const id = `sheet-${uuid().slice(0, 8)}`;
    const locale = normalizeSheetLocale(req.body?.locale);
    const tabsJson = JSON.stringify(tabs);
    const sizeErr = checkSheetTabsLimits(tabs, tabsJson);
    if (sizeErr) return res.status(sizeErr.status).json({ error: sizeErr.error, code: sizeErr.code });
    const quotaErr = officeQuotaError(orgId, Buffer.byteLength(tabsJson, 'utf8'));
    if (quotaErr) return res.status(quotaErr.status).json(quotaErr.body);
    db.prepare(
      'INSERT INTO spreadsheets (id,org_id,title,folder,owner_id,visibility,org_access,tabs_json,locale,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(id, orgId, title, 'Excel Import', req.user.id, 'org', 'view', tabsJson, locale, now, now);
    const created = serializeSpreadsheet(db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(id));
    broadcast('sheet:created', created, null, { orgId });
    return res.status(201).json(created);
  } catch (err) {
    return res
      .status(Number(err?.status) || 400)
      .json({ error: err?.message || 'Không thể đọc tệp Excel (.xlsx)', ...(err?.code ? { code: err.code } : {}) });
  }
});

app.get('/api/sheets/:id/snapshots', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  }
  if (!sheetAccessLevel(existing, req.user, db)) {
    return res.status(403).json({ error: 'Bạn không có quyền xem lịch sử bảng tính này' });
  }
  const rows = db
    .prepare(
      `SELECT s.*, u.name as editor_name
       FROM sheet_snapshots s
       LEFT JOIN users u ON u.id = s.editor_id
       WHERE s.sheet_id = ? AND COALESCE(s.org_id, 'org-ekotech') = ?
       ORDER BY s.created_at DESC, s.rowid DESC
       LIMIT 60`,
    )
    .all(req.params.id, orgId);
  res.json(
    rows.map((r) => {
      const parsedTabs = parseJson(r.tabs_json, []);
      return {
        id: r.id,
        sheet_id: r.sheet_id,
        version_num: Number(r.version_num || 1),
        title: r.title || existing.title,
        locale: normalizeSheetLocale(r.locale),
        editor_id: r.editor_id || null,
        editor_name: r.editor_name || null,
        summary: r.summary || '',
        tab_count: Array.isArray(parsedTabs) ? parsedTabs.length : 0,
        cell_count: countSheetCells(parsedTabs),
        created_at: r.created_at,
      };
    }),
  );
});

app.post('/api/sheets/:id/snapshots', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể tạo mốc phiên bản' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  }
  const level = sheetAccessLevel(existing, req.user, db);
  if (level !== 'owner' && level !== 'edit') {
    return res.status(403).json({ error: 'Bạn không có quyền tạo mốc phiên bản bảng tính này' });
  }
  const fallbackTabs = parseJson(existing.tabs_json, []);
  const currentTabs = getLiveSheetTabs({ orgId, sheetId: req.params.id, fallbackTabs }) || fallbackTabs;
  const tabsJson = JSON.stringify(currentTabs);
  db.prepare('UPDATE spreadsheets SET tabs_json = ? WHERE id = ?').run(tabsJson, req.params.id);
  const created = maybeCreateSheetSnapshot(db, {
    sheetId: req.params.id,
    orgId,
    versionNum: Number(existing.version || 1),
    title: existing.title,
    tabsJson,
    locale: normalizeSheetLocale(existing.locale),
    editorId: req.user.id,
    summary: String(req.body?.summary || '').trim() || 'Lưu mốc thủ công',
    force: true,
  });
  res.status(201).json({ ...created, editor_name: req.user.name || null });
});

app.post('/api/sheets/:id/snapshots/:snapId/restore', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể khôi phục bảng tính' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!existing || existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  }
  const level = sheetAccessLevel(existing, req.user, db);
  if (level !== 'owner' && level !== 'edit') {
    return res.status(403).json({ error: 'Bạn không có quyền khôi phục bảng tính này' });
  }
  const snap = db
    .prepare("SELECT * FROM sheet_snapshots WHERE id = ? AND sheet_id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(req.params.snapId, req.params.id, orgId);
  if (!snap) {
    return res.status(404).json({ error: 'Không tìm thấy mốc phiên bản' });
  }
  const restoredTabs = parseJson(snap.tabs_json, []);
  // Restoring an old version must not undo cells another user locked (or the lock itself).
  const currentTabsForLock =
    getLiveSheetTabs({ orgId, sheetId: req.params.id, fallbackTabs: parseJson(existing.tabs_json, []) }) ||
    parseJson(existing.tabs_json, []);
  const restoreLockCheck = checkProtectedRangeEdits({
    existingTabs: currentTabsForLock,
    nextTabs: restoredTabs,
    userId: req.user.id,
    isOwnerOrAdmin: existing.owner_id === req.user.id || hasPermission(db, req.user, '*'),
  });
  if (!restoreLockCheck.ok) {
    return res.status(403).json({
      error: `Không khôi phục được: vùng ô ${restoreLockCheck.range} đã bị khóa bởi chủ sở hữu bảng tính`,
      code: 'SHEET_RANGE_LOCKED',
      params: { range: restoreLockCheck.range },
    });
  }
  const restoredTitle = String(snap.title || existing.title || 'Bảng tính');
  const restoredLocale = normalizeSheetLocale(snap.locale || existing.locale);
  const nextVersion = Number(existing.version || 1) + 1;
  const now = new Date().toISOString();

  db.prepare('UPDATE spreadsheets SET title=?, tabs_json=?, locale=?, version=?, updated_at=? WHERE id=?')
    .run(restoredTitle, JSON.stringify(restoredTabs), restoredLocale, nextVersion, now, req.params.id);

  resetSheetYjsRoom({
    db,
    orgId,
    sheetId: req.params.id,
    title: restoredTitle,
    tabs: restoredTabs,
    locale: restoredLocale,
    version: nextVersion,
  });

  maybeCreateSheetSnapshot(db, {
    sheetId: req.params.id,
    orgId,
    versionNum: nextVersion,
    title: restoredTitle,
    tabsJson: JSON.stringify(restoredTabs),
    locale: restoredLocale,
    editorId: req.user.id,
    summary: `Khôi phục từ mốc v${snap.version_num}`,
    force: true,
  });

  const updated = serializeSpreadsheet(db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id));
  broadcast('sheet:updated', updated, null, { orgId });
  res.json({ sheet: updated, restored_from: snap.id });
});

app.delete('/api/sheets/:id', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể xóa bảng tính' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!existing || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  }
  if (existing.owner_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Chỉ chủ bảng tính hoặc Quản trị viên mới có quyền xóa' });
  }
  const permanent = req.query.permanent === '1';
  if (permanent) {
    // Only a sheet already in the trash can be removed for good, so one click
    // can never wipe a sheet that people are still using.
    if (!existing.deleted_at) {
      return res.status(409).json({ error: 'Hãy chuyển bảng tính vào thùng rác trước khi xóa vĩnh viễn' });
    }
    purgeSheetCompletely(db, existing.id, orgId);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'sheet.purge', target_type: 'spreadsheet', target_id: existing.id, detail: { title: existing.title } });
    return res.json({ ok: true, purged: true });
  }
  if (existing.deleted_at) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính' });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE spreadsheets SET deleted_at = ? WHERE id = ?').run(now, existing.id);
  purgeExpiredSheetTrash(db, orgId);
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'sheet.trash', target_type: 'spreadsheet', target_id: existing.id, detail: { title: existing.title } });
  broadcast('sheet:deleted', { id: req.params.id }, null, { orgId, sheetRow: existing });
  res.json({ ok: true, deleted_at: now, purge_after_days: SHEET_TRASH_DAYS });
});

app.post('/api/sheets/:id/restore', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể khôi phục bảng tính' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(req.params.id);
  if (!existing || !existing.deleted_at || (existing.org_id || 'org-ekotech') !== orgId) {
    return res.status(404).json({ error: 'Không tìm thấy bảng tính trong thùng rác' });
  }
  if (existing.owner_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Chỉ chủ bảng tính hoặc Quản trị viên mới có quyền khôi phục' });
  }
  if (Date.now() - new Date(existing.deleted_at).getTime() > SHEET_TRASH_DAYS * 86400 * 1000) {
    return res.status(410).json({ error: 'Bảng tính đã quá hạn lưu thùng rác 30 ngày' });
  }
  db.prepare('UPDATE spreadsheets SET deleted_at = NULL WHERE id = ?').run(existing.id);
  writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'sheet.restore', target_type: 'spreadsheet', target_id: existing.id, detail: { title: existing.title } });
  const restored = serializeSpreadsheet(db.prepare('SELECT * FROM spreadsheets WHERE id = ?').get(existing.id));
  broadcast('sheet:created', restored, null, { orgId });
  res.json(restored);
});

// ===================== V3 WAVE 1: EKOBASE (NO-CODE DB) =====================

// Lookup/rollup fields may only point at tables the editor can open in the same company.
function baseLinkedFieldError(fields, user) {
  if (!Array.isArray(fields)) return 'Danh sách trường không hợp lệ';
  for (const f of fields) {
    if (!f || (f.type !== 'lookup' && f.type !== 'rollup')) continue;
    const targetId = f.config?.target_table_id || f.target_table_id;
    if (!targetId) continue;
    const target = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(String(targetId));
    if (!target || !canViewBase(db, target, user)) {
      return `Trường "${String(f.name || f.id || '').slice(0, 60)}" liên kết tới bảng bạn không có quyền xem`;
    }
  }
  return null;
}

app.get('/api/base/tables', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const out = [];
  for (const t of db.prepare("SELECT * FROM base_tables WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC").all(orgId)) {
    const lvl = baseAccessLevel(db, t, req.user);
    if (!lvl) continue;
    out.push({ ...serializeBaseTable(t), my_access: lvl, visibility: t.visibility || 'org', org_access: t.org_access || 'edit' });
  }
  res.json(out);
});

app.post('/api/base/tables', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể tạo bảng EkoBase' });
  const { name, icon = 'table', description = '', fields } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Tên bảng Base không được trống' });
  if (fields !== undefined) {
    const fieldErr = baseLinkedFieldError(fields, req.user);
    if (fieldErr) return res.status(400).json({ error: fieldErr });
  }
  const id = `base-${uuid().slice(0, 8)}`;
  const orgId = getUserOrgId(req);
  const now = new Date().toISOString();
  const defaultFields = Array.isArray(fields) && fields.length > 0
    ? fields
    : [
        { id: 'f_title', name: 'Tiêu đề', type: 'text', width: 210 },
        { id: 'f_status', name: 'Trạng thái', type: 'single_select', width: 145, options: ['Mới', 'Đang xử lý', 'Hoàn thành'] },
        { id: 'f_val', name: 'Ngân sách', type: 'currency_vnd', width: 140 },
        { id: 'f_owner', name: 'Phụ trách', type: 'person', width: 140 },
        { id: 'f_date', name: 'Hạn chót', type: 'date', width: 125 },
      ];
  db.prepare('INSERT INTO base_tables (id,org_id,name,icon,description,fields_json,owner_id,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, orgId, name.trim(), icon, description, JSON.stringify(defaultFields), req.user.id, now);
  db.prepare('INSERT INTO base_views (id,table_id,name,view_type,config_json,sort_order,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(`vw-${id}-all`, id, 'Tất cả', 'grid', JSON.stringify({ rowHeight: 'medium', hiddenFields: [], filters: [], sorts: [] }), 0, now);
  db.prepare('INSERT INTO base_views (id,table_id,name,view_type,config_json,sort_order,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(`vw-${id}-kan`, id, 'Chờ kiểm tra', 'kanban', JSON.stringify({ rowHeight: 'medium', hiddenFields: [], filters: [], sorts: [] }), 1, now);
  const rawCreated = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(id);
  const table = { ...serializeBaseTable(rawCreated), my_access: baseAccessLevel(db, rawCreated, req.user), visibility: rawCreated.visibility || 'org', org_access: rawCreated.org_access || 'edit' };
  broadcast('base:updated', { tableId: id }, null, { orgId, baseRow: rawCreated });
  res.status(201).json(table);
});

app.patch('/api/base/tables/:id', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể chỉnh sửa bảng EkoBase' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  if (!existing || !canViewBase(db, existing, req.user)) {
    return res.status(404).json({ error: BASE_VIEW_ERROR });
  }
  if (!canEditBase(db, existing, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
  const b = req.body || {};
  if (b.fields !== undefined) {
    const fieldErr = baseLinkedFieldError(b.fields, req.user);
    if (fieldErr) return res.status(400).json({ error: fieldErr });
  }
  const currVersion = Number(existing.version || 1);
  if (b.expected_version !== undefined && Number(b.expected_version) !== currVersion) {
    return res.status(409).json({
      error: 'Cấu trúc bảng Base vừa được đồng đội cập nhật, vui lòng tải lại',
      current_version: currVersion,
      latest: serializeBaseTable(existing),
    });
  }
  const nextVersion = currVersion + 1;
  db.prepare('UPDATE base_tables SET name=?, description=?, fields_json=?, version=? WHERE id=?')
    .run(
      b.name ?? existing.name,
      b.description ?? existing.description,
      b.fields !== undefined ? JSON.stringify(b.fields) : existing.fields_json,
      nextVersion,
      req.params.id,
    );
  const rawUpdated = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  const updated = { ...serializeBaseTable(rawUpdated), my_access: baseAccessLevel(db, rawUpdated, req.user), visibility: rawUpdated.visibility || 'org', org_access: rawUpdated.org_access || 'edit' };
  broadcast('base:updated', { tableId: req.params.id }, null, { orgId, baseRow: rawUpdated });
  res.json(updated);
});

app.get('/api/base/tables/:id/records', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  const myAccess = baseAccessLevel(db, table, req.user);
  if (!table || !myAccess) {
    return res.status(404).json({ error: BASE_VIEW_ERROR });
  }
  const records = db.prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC').all(req.params.id).map(serializeBaseRecord);
  res.json({ table: { ...serializeBaseTable(table), my_access: myAccess, visibility: table.visibility || 'org', org_access: table.org_access || 'edit' }, records });
});

function runBaseAutomations(tableRow, record, eventType, actorUser, prevValues = null) {
  return runBaseAutomationsForTable({
    db,
    broadcast,
    createNotification,
    enrichMessageForUser,
    serializeTask,
    tableRow,
    record,
    eventType,
    actorUser,
    prevValues,
  });
}

app.post('/api/base/tables/:id/records', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể thêm bản ghi EkoBase' });
  const orgId = getUserOrgId(req);
  const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  if (!table || !canViewBase(db, table, req.user)) return res.status(404).json({ error: BASE_VIEW_ERROR });
  if (!canEditBase(db, table, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
  const id = `rec-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const maxPos = db.prepare('SELECT MAX(position) as m FROM base_records WHERE table_id = ?').get(req.params.id)?.m ?? -1;
  const autoNumber = nextBaseAutoNumber(db, req.params.id);
  const initVals = req.body?.values || {};
  db.prepare('INSERT INTO base_records (id,table_id,values_json,position,auto_number,created_by,updated_by,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, req.params.id, JSON.stringify(initVals), maxPos + 1, autoNumber, req.user.id, req.user.id, now, now);
  recordBaseHistory(db, {
    orgId,
    tableId: req.params.id,
    recordId: id,
    actorId: req.user.id,
    action: 'create',
    beforeValues: {},
    afterValues: initVals,
  });
  const record = serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(id));
  broadcast('base:updated', { tableId: req.params.id }, null, { orgId });
  runBaseAutomations(table, record, 'record_created', req.user, null);
  res.status(201).json(record);
});

function parseCsvMatrix(csvText) {
  const cleaned = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  const firstLine = cleaned.split(/\r?\n/, 1)[0] || '';
  const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"' && cleaned[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cur.trim());
      cur = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(cur.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  row.push(cur.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

app.post('/api/base/tables/:id/import-csv', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể nhập CSV vào EkoBase' });
  const orgId = getUserOrgId(req);
  const rawTable = db
    .prepare("SELECT * FROM base_tables WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(req.params.id, orgId);
  if (!rawTable || !canViewBase(db, rawTable, req.user)) return res.status(404).json({ error: BASE_VIEW_ERROR });
  if (!canEditBase(db, rawTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
  const table = serializeBaseTable(rawTable);
  const matrix = parseCsvMatrix(req.body?.csvText || '');
  if (matrix.length < 2) {
    return res.status(400).json({ error: 'Tệp CSV cần ít nhất 1 dòng tiêu đề và 1 dòng dữ liệu' });
  }
  const headers = matrix[0];
  const fields = table.fields || [];
  let mapped = headers.map((h) => {
    const low = String(h || '').trim().toLowerCase();
    return fields.find((f) => f.name.trim().toLowerCase() === low || f.id.toLowerCase() === low) || null;
  });
  if (mapped.every((m) => m === null)) {
    mapped = headers.map((_, idx) => fields[idx] || null);
  }
  let maxPos = db.prepare('SELECT MAX(position) as m FROM base_records WHERE table_id = ?').get(req.params.id)?.m ?? -1;
  const now = new Date().toISOString();
  const inserted = [];
  let skipped = 0;

  const SYSTEM_READONLY_CSV_TYPES = new Set([
    'lookup',
    'rollup',
    'formula',
    'auto_number',
    'created_by',
    'updated_by',
    'created_at',
    'updated_at',
  ]);
  db.exec('BEGIN');
  try {
    for (const dataRow of matrix.slice(1)) {
      const values = {};
      let hasValue = false;
      mapped.forEach((field, colIdx) => {
        if (!field || SYSTEM_READONLY_CSV_TYPES.has(field.type)) return;
        const rawVal = String(dataRow[colIdx] ?? '').trim();
        if (rawVal === '') return;
        hasValue = true;
        if (['number', 'currency_vnd', 'percent', 'rating', 'progress'].includes(field.type)) {
          const cleanedNum = Number(rawVal.replace(/[,\s₫%]/g, ''));
          values[field.id] = Number.isFinite(cleanedNum) ? cleanedNum : 0;
        } else if (field.type === 'checkbox') {
          values[field.id] = ['true', '1', 'yes', 'có', 'x'].includes(rawVal.toLowerCase());
        } else if (field.type === 'multi_select') {
          values[field.id] = rawVal.split(/[|;,]/).map((s) => s.trim()).filter(Boolean);
        } else {
          values[field.id] = rawVal;
        }
      });
      if (!hasValue) {
        skipped += 1;
        continue;
      }
      const id = `rec-${uuid().slice(0, 8)}`;
      maxPos += 1;
      const autoNum = nextBaseAutoNumber(db, req.params.id);
      db.prepare('INSERT INTO base_records (id,table_id,values_json,position,auto_number,created_by,updated_by,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, req.params.id, JSON.stringify(values), maxPos, autoNum, req.user.id, req.user.id, now, now);
      inserted.push(serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(id)));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  broadcast('base:updated', { tableId: req.params.id }, null, { orgId, baseRow: rawTable });
  res.status(201).json({ ok: true, imported: inserted.length, skipped, records: inserted });
});

app.post('/api/base/tables/:id/records/:recId/duplicate', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể nhân bản bản ghi EkoBase' });
  const orgId = getUserOrgId(req);
  const rawTable = db
    .prepare("SELECT * FROM base_tables WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(req.params.id, orgId);
  if (!rawTable || !canViewBase(db, rawTable, req.user)) return res.status(404).json({ error: BASE_VIEW_ERROR });
  if (!canEditBase(db, rawTable, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
  const table = serializeBaseTable(rawTable);
  const src = db.prepare('SELECT * FROM base_records WHERE id = ? AND table_id = ? AND deleted_at IS NULL').get(req.params.recId, req.params.id);
  if (!src) return res.status(404).json({ error: 'Không tìm thấy bản ghi gốc' });

  const vals = { ...parseJson(src.values_json, {}) };
  const firstField = (table.fields || [])[0];
  if (firstField && firstField.type === 'text' && typeof vals[firstField.id] === 'string' && vals[firstField.id].trim()) {
    vals[firstField.id] = `${vals[firstField.id]} (Bản sao)`;
  }
  const id = `rec-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const maxPos = db.prepare('SELECT MAX(position) as m FROM base_records WHERE table_id = ?').get(req.params.id)?.m ?? -1;
  const autoNum = nextBaseAutoNumber(db, req.params.id);
  db.prepare('INSERT INTO base_records (id,table_id,values_json,position,auto_number,created_by,updated_by,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, req.params.id, JSON.stringify(vals), maxPos + 1, autoNum, req.user.id, req.user.id, now, now);
  recordBaseHistory(db, {
    orgId,
    tableId: req.params.id,
    recordId: id,
    actorId: req.user.id,
    action: 'duplicate',
    beforeValues: {},
    afterValues: vals,
  });
  const cloned = serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(id));
  broadcast('base:updated', { tableId: req.params.id }, null, { orgId });
  res.status(201).json(cloned);
});

app.patch('/api/base/records/:id', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể chỉnh sửa bản ghi EkoBase' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM base_records WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
  const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(existing.table_id);
  if (!table || !canViewBase(db, table, req.user)) {
    return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
  }
  if (!canEditBase(db, table, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
  const currVersion = Number(existing.version || 1);
  if (req.body?.expected_version !== undefined && Number(req.body.expected_version) !== currVersion) {
    return res.status(409).json({
      error: 'Dữ liệu dòng vừa được đồng đội cập nhật, vui lòng tải lại bản mới nhất',
      current_version: currVersion,
      latest: serializeBaseRecord(existing),
    });
  }
  const nextVersion = currVersion + 1;
  const currVals = parseJson(existing.values_json, {});
  const merged = req.body?.values ? { ...currVals, ...req.body.values } : currVals;
  const now = new Date().toISOString();
  db.prepare('UPDATE base_records SET values_json=?, version=?, updated_by=?, updated_at=? WHERE id=?')
    .run(JSON.stringify(merged), nextVersion, req.user.id, now, req.params.id);
  recordBaseHistory(db, {
    orgId,
    tableId: existing.table_id,
    recordId: req.params.id,
    actorId: req.user.id,
    action: 'update',
    beforeValues: currVals,
    afterValues: merged,
  });
  const updated = serializeBaseRecord(db.prepare('SELECT * FROM base_records WHERE id = ?').get(req.params.id));
  broadcast('base:updated', { tableId: existing.table_id }, null, { orgId });
  runBaseAutomations(table, updated, 'record_updated', req.user, currVals);
  res.json(updated);
});

app.delete('/api/base/records/:id', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể xóa bản ghi EkoBase' });
  const orgId = getUserOrgId(req);
  const existing = db.prepare('SELECT * FROM base_records WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
  const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(existing.table_id);
  if (!table || !canViewBase(db, table, req.user)) {
    return res.status(404).json({ error: 'Không tìm thấy bản ghi' });
  }
  if (!canEditBase(db, table, req.user)) return res.status(403).json({ error: BASE_EDIT_ERROR });
  const permanent = String(req.query?.permanent || '') === '1' || Boolean(existing.deleted_at);
  if (permanent) {
    db.prepare('DELETE FROM base_record_history WHERE record_id = ?').run(req.params.id);
    db.prepare('DELETE FROM base_records WHERE id = ?').run(req.params.id);
    broadcast('base:updated', { tableId: existing.table_id }, null, { orgId });
    return res.json({ ok: true, id: req.params.id, permanent: true });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE base_records SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(now, req.user.id, req.params.id);
  recordBaseHistory(db, {
    orgId,
    tableId: existing.table_id,
    recordId: req.params.id,
    actorId: req.user.id,
    action: 'trash',
    beforeValues: parseJson(existing.values_json, {}),
    afterValues: {},
  });
  broadcast('base:updated', { tableId: existing.table_id }, null, { orgId });
  res.json({ ok: true, id: req.params.id, trashed: true });
});

function loadBaseSharing(table) {
  const members = db
    .prepare(`SELECT m.user_id, m.access_level, m.added_by, m.created_at, u.name, u.email, u.avatar_initials, u.avatar_color,
                     COALESCE(om.role_key, u.role_key) AS role_key
              FROM base_table_members m
              JOIN users u ON u.id = m.user_id
              LEFT JOIN organization_members om ON om.user_id = m.user_id AND om.org_id = ?
              WHERE m.table_id = ? ORDER BY m.created_at ASC`)
    .all(table.org_id || 'org-ekotech', table.id);
  const owner = table.owner_id ? db.prepare('SELECT id, name, email, avatar_initials, avatar_color FROM users WHERE id = ?').get(table.owner_id) : null;
  return {
    table_id: table.id,
    visibility: table.visibility || 'org',
    org_access: table.org_access || 'edit',
    owner: owner || null,
    members,
  };
}

app.get('/api/base/tables/:id/sharing', requireAuth, (req, res) => {
  const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  if (!table || !canViewBase(db, table, req.user)) return res.status(404).json({ error: BASE_VIEW_ERROR });
  if (!canManageBase(db, table, req.user)) return res.status(403).json({ error: 'Chỉ người tạo bảng hoặc quản trị mới xem được cài đặt chia sẻ' });
  res.json(loadBaseSharing(table));
});

app.put('/api/base/tables/:id/sharing', requireAuth, (req, res) => {
  const table = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  if (!table || !canViewBase(db, table, req.user)) return res.status(404).json({ error: BASE_VIEW_ERROR });
  if (!canManageBase(db, table, req.user)) return res.status(403).json({ error: 'Chỉ người tạo bảng hoặc quản trị mới đổi được cài đặt chia sẻ' });
  const orgId = table.org_id || 'org-ekotech';
  const b = req.body || {};
  const visibility = b.visibility === undefined ? (table.visibility || 'org') : b.visibility;
  const orgAccess = b.org_access === undefined ? (table.org_access || 'edit') : b.org_access;
  if (!['org', 'restricted'].includes(visibility)) return res.status(400).json({ error: 'Chế độ hiển thị không hợp lệ' });
  if (!['view', 'edit'].includes(orgAccess)) return res.status(400).json({ error: 'Quyền mặc định không hợp lệ' });
  let members = null;
  if (b.members !== undefined) {
    if (!Array.isArray(b.members) || b.members.length > 300) return res.status(400).json({ error: 'Danh sách thành viên không hợp lệ' });
    const seen = new Map();
    for (const m of b.members) {
      const uid = String(m?.user_id || '').trim();
      if (!uid || uid === table.owner_id) continue;
      const row = db.prepare('SELECT role_key FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, uid);
      if (!row) return res.status(400).json({ error: 'Chỉ chia sẻ được cho người trong công ty' });
      // Guests (CTV/KOC) can only be given read access.
      const level = row.role_key === 'guest' ? 'view' : (m?.access_level === 'edit' ? 'edit' : 'view');
      seen.set(uid, level);
    }
    members = [...seen.entries()];
  }
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE base_tables SET visibility = ?, org_access = ? WHERE id = ?').run(visibility, orgAccess, table.id);
    if (members) {
      const prev = new Map(db.prepare('SELECT user_id, added_by, created_at FROM base_table_members WHERE table_id = ?').all(table.id).map((r) => [r.user_id, r]));
      db.prepare('DELETE FROM base_table_members WHERE table_id = ?').run(table.id);
      const ins = db.prepare('INSERT INTO base_table_members (table_id, user_id, access_level, added_by, created_at) VALUES (?,?,?,?,?)');
      for (const [uid, level] of members) {
        const old = prev.get(uid);
        ins.run(table.id, uid, level, old?.added_by || req.user.id, old?.created_at || now);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const fresh = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(table.id);
  broadcast('base:updated', { tableId: table.id }, null, { orgId });
  res.json(loadBaseSharing(fresh));
});

app.get('/api/base/tables/:id/export/csv', requireAuth, (req, res) => {
  const rawTable = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(req.params.id);
  if (!rawTable || !canViewBase(db, rawTable, req.user)) {
    return res.status(404).json({ error: BASE_VIEW_ERROR });
  }
  const table = serializeBaseTable(rawTable);
  const tblOrgId = rawTable.org_id || 'org-ekotech';
  const rawRecords = db.prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC').all(req.params.id).map(serializeBaseRecord);
  const records = hydrateComputedRecords(table, rawRecords, (targetTableId) => {
    const target = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(String(targetTableId || ''));
    if (!target || (target.org_id || 'org-ekotech') !== tblOrgId || !canViewBase(db, target, req.user)) return [];
    return db.prepare('SELECT * FROM base_records WHERE table_id = ? AND deleted_at IS NULL').all(target.id).map(serializeBaseRecord);
  });
  const usersMap = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
  const formatCsvVal = (v) => {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.map((item) => formatCsvVal(item)).filter(Boolean).join(', ');
    if (typeof v === 'object') return String(v.label || v.name || v.title || v.url || JSON.stringify(v));
    return String(v);
  };
  const esc = (v) => csvCell(formatCsvVal(v));
  const headers = table.fields.map((f) => f.name);
  const lines = [headers.map(esc).join(',')];
  for (const r of records) {
    lines.push(
      table.fields
        .map((f) => {
          const val = r.values[f.id];
          if (f.type === 'person' || f.type === 'created_by' || f.type === 'updated_by') return usersMap.get(val) || val || '';
          if (f.type === 'checkbox') return val ? 'Có' : 'Không';
          return val ?? '';
        })
        .map(esc)
        .join(','),
    );
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ekoflow-${table.id}.csv"`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
});

// ===================== WAVE 2: EKOCALENDAR & MEETINGS (R28 UPGRADED) =====================

function sendBotEventInviteCards(dbRef, { orgId, event, recipientIds, inviterName, isUpdate = false }) {
  const targets = Array.from(new Set(Array.isArray(recipientIds) ? recipientIds : []))
    .filter((uid) => uid && uid !== event.creator_id && uid !== 'u-ekobot');
  if (targets.length === 0) return;

  const now = new Date().toISOString();
  const timeText = event.all_day
    ? `${event.event_date}${event.end_date && event.end_date !== event.event_date ? ` → ${event.end_date}` : ''} (Cả ngày)`
    : `${event.event_date} · ${event.start_time}–${event.end_time}${event.end_date && event.end_date !== event.event_date ? ` (${event.end_date})` : ''}`;

  for (const uid of targets) {
    const userRow = dbRef.prepare('SELECT id, active FROM users WHERE id = ?').get(uid);
    if (!userRow || userRow.active === 0) continue;

    createNotification(dbRef, broadcast, {
      user_id: uid,
      org_id: orgId,
      type: 'calendar',
      title: isUpdate ? `Lịch họp thay đổi: ${event.title}` : `Lời mời họp: ${event.title}`,
      body: `${inviterName} mời bạn tham gia (${timeText})${event.room_or_link ? ` · ${event.room_or_link}` : ''}.`,
      target_tab: 'calendar',
      target_id: event.id,
      dedup_key: `cal_inv:${event.id}:${uid}:${isUpdate ? event.start_at : 'create'}`,
    });

    const botChId = `dm-bot-${orgId}-${uid}`;
    let ch = dbRef.prepare('SELECT * FROM channels WHERE id = ?').get(botChId);
    if (!ch) {
      dbRef
        .prepare(
          'INSERT OR IGNORE INTO channels (id,org_id,name,slug,type,folder,visibility,description,icon,unread_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(botChId, orgId, 'EkoBot Trợ lý', botChId, 'dm', 'dm', 'private', 'Thông báo lịch họp & nhắc việc riêng tư từ EkoBot', 'bot', 0, now);
      dbRef
        .prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)')
        .run(botChId, uid, 'owner', 0, 0, now);
      dbRef
        .prepare('INSERT OR IGNORE INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)')
        .run(botChId, 'u-ekobot', 'member', 0, 0, now);
      ch = dbRef.prepare('SELECT * FROM channels WHERE id = ?').get(botChId);
      if (ch) sendToUser(uid, 'channel:created', enrichChannelForUser(ch, uid));
    }

    const msgId = `msg-${uuid().slice(0, 10)}`;
    const cardPayload = {
      event_id: event.id,
      title: event.title,
      event_date: event.event_date,
      end_date: event.end_date || event.event_date,
      start_time: event.start_time,
      end_time: event.end_time,
      start_at: event.start_at,
      end_at: event.end_at,
      all_day: Boolean(event.all_day),
      room_or_link: event.room_or_link || '',
      creator_name: inviterName,
      rsvp_enabled: true,
    };
    const msgContent = isUpdate
      ? `📅 **Cập nhật lịch họp**: ${event.title} (${timeText})`
      : `📅 **${inviterName}** mời bạn tham gia cuộc họp **${event.title}** (${timeText})`;

    dbRef
      .prepare(
        `INSERT INTO messages (id,channel_id,sender_id,content,card_type,card_payload_json,attachments_json,reactions_json,is_pinned,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(msgId, botChId, 'u-ekobot', msgContent, 'event', JSON.stringify(cardPayload), '[]', '{}', 0, now);

    const savedMsg = dbRef.prepare('SELECT * FROM messages WHERE id = ?').get(msgId);
    if (savedMsg) {
      sendToUser(uid, 'message:created', serializeMessageForBroadcast(savedMsg));
    }
  }
}

function serializeMeetingRoom(row) {
  if (!row) return null;
  return {
    ...row,
    capacity: Number(row.capacity || 8),
    equipment: parseJson(row.equipment_json, []),
    active: Boolean(row.active),
  };
}

function resolveViewerTimeZone(req) {
  const override = normalizeTimeZone(req?.query?.tz);
  return override || resolveUserTimeZone(req?.user);
}

function localizeForRequester(ev, req) {
  return localizeEventForViewer(ev, resolveViewerTimeZone(req));
}

function resolveCalendarRange(query, tz = null) {
  const fromQ = String(query?.from || '').trim();
  const toQ = String(query?.to || '').trim();
  if (fromQ && toQ) {
    const startMs = /^\d{4}-\d{2}-\d{2}$/.test(fromQ) ? vnDayStartUtcMs(fromQ, tz) : Date.parse(fromQ);
    const endMs = /^\d{4}-\d{2}-\d{2}$/.test(toQ) ? vnDayEndUtcMs(toQ, tz) : Date.parse(toQ);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      const fromVn = utcIsoToVnParts(startMs, tz)?.date || fromQ.slice(0, 10);
      const toVn = utcIsoToVnParts(endMs, tz)?.date || toQ.slice(0, 10);
      return { from: fromVn, to: toVn, startMs, endMs, month: fromVn.slice(0, 7) };
    }
  }
  const defaultMonth = toVnDateParts(new Date().toISOString()).workDate.slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(query?.month || '') ? query.month : defaultMonth;
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = `${month}-01`;
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  return {
    from,
    to,
    startMs: vnDayStartUtcMs(from, tz),
    endMs: vnDayEndUtcMs(to, tz),
    month,
  };
}

function attachEventRsvpSummaries(events, viewerUserId) {
  const out = [];
  for (const ev of events) {
    if (ev.masked) {
      out.push(ev);
      continue;
    }
    const rsvps = db.prepare('SELECT user_id, status FROM calendar_rsvps WHERE event_id = ?').all(ev.master_id || ev.id);
    const attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
    const accepted = rsvps.filter((r) => r.status === 'accepted').length;
    const tentative = rsvps.filter((r) => r.status === 'tentative').length;
    const declined = rsvps.filter((r) => r.status === 'declined').length;
    const myRow = rsvps.find((r) => r.user_id === viewerUserId);
    out.push({
      ...ev,
      rsvp_summary: {
        accepted,
        tentative,
        declined,
        pending: Math.max(0, attendees.length - (accepted + tentative + declined)),
        my_status: myRow?.status || (attendees.includes(viewerUserId) ? 'pending' : null),
      },
    });
  }
  return out;
}

app.get('/api/calendar', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const viewerTz = resolveViewerTimeZone(req);
  const range = resolveCalendarRange(req.query || {}, viewerTz);
  const filterUsers = String(req.query.user_ids || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const filterRoomId = String(req.query.room_id || '').trim() || null;

  let events = expandEventsInRange(db, {
    orgId,
    rangeStartMs: range.startMs,
    rangeEndMs: range.endMs,
    roomId: filterRoomId,
    viewerTz,
  });

  if (filterUsers.length > 0) {
    const userSet = new Set(filterUsers);
    events = events.filter(
      (ev) => userSet.has(ev.creator_id) || (Array.isArray(ev.attendees) && ev.attendees.some((u) => userSet.has(u))),
    );
  }

  const calendarIsGuest = req.user.role_key === 'guest';
  if (calendarIsGuest) {
    // Guests only see events they created or were invited to.
    events = events.filter(
      (ev) => ev.creator_id === req.user.id || (Array.isArray(ev.attendees) && ev.attendees.includes(req.user.id)),
    );
  }
  events = events.map((ev) => maskEventForViewer(ev, req.user.id));
  events = attachEventRsvpSummaries(events, req.user.id);

  const taskDeadlines = filterVisibleTasks(
    db,
    req.user,
    db
      .prepare(
        "SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND due_date >= ? AND due_date <= ? ORDER BY due_date ASC",
      )
      .all(orgId, range.from, range.to),
    orgId,
  ).map(serializeTask);

  let leaveDays = db
    .prepare(
      `SELECT id, user_id, work_date, note
       FROM checkins
       WHERE (mode IN ('leave', 'leave_half') OR status_tag IN ('leave', 'leave_half_am', 'leave_half_pm'))
         AND COALESCE(work_date, substr(checked_in_at, 1, 10)) >= ?
         AND COALESCE(work_date, substr(checked_in_at, 1, 10)) <= ?
         AND user_id IN (
           SELECT u.id FROM users u
           WHERE COALESCE(u.active_org_id, 'org-ekotech') = ?
              OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = ? AND om.user_id = u.id)
         )`,
    )
    .all(range.from, range.to, orgId, orgId);

  if (filterUsers.length > 0) {
    const userSet = new Set(filterUsers);
    leaveDays = leaveDays.filter((l) => userSet.has(l.user_id));
  }
  if (calendarIsGuest) leaveDays = leaveDays.filter((l) => l.user_id === req.user.id);

  res.json({
    month: range.month,
    from: range.from,
    to: range.to,
    timezone: viewerTz,
    events,
    taskDeadlines,
    leaveDays,
  });
});

app.get('/api/calendar/rooms', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  ensureOrgMeetingRooms(db, orgId);
  const rows = db
    .prepare("SELECT * FROM meeting_rooms WHERE COALESCE(org_id, 'org-ekotech') = ? AND active = 1 ORDER BY name ASC")
    .all(orgId)
    .map(serializeMeetingRoom);
  res.json(rows);
});

app.post('/api/calendar/rooms', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể tạo phòng họp' });
  const orgId = getUserOrgId(req);
  if (!hasPermission(db, req.user, '*') && !['admin', 'manager'].includes(req.user.role_key)) {
    return res.status(403).json({ error: 'Chỉ Quản trị viên hoặc Quản lý mới được thêm phòng họp' });
  }
  const { name, location = '', capacity = 8, equipment = [] } = req.body || {};
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Tên phòng họp không được trống' });
  const id = `room-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO meeting_rooms (id, org_id, name, location, capacity, equipment_json, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    orgId,
    String(name).trim().slice(0, 100),
    String(location || '').trim().slice(0, 120),
    Math.max(1, Math.min(500, Number(capacity) || 8)),
    JSON.stringify(Array.isArray(equipment) ? equipment.slice(0, 20) : []),
    1,
    req.user.id,
    now,
  );
  res.status(201).json(serializeMeetingRoom(db.prepare('SELECT * FROM meeting_rooms WHERE id = ?').get(id)));
});

app.patch('/api/calendar/rooms/:roomId', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  if (!hasPermission(db, req.user, '*') && !['admin', 'manager'].includes(req.user.role_key)) {
    return res.status(403).json({ error: 'Chỉ Quản trị viên hoặc Quản lý mới được sửa phòng họp' });
  }
  const existing = db
    .prepare("SELECT * FROM meeting_rooms WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(req.params.roomId, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
  const b = req.body || {};
  db.prepare('UPDATE meeting_rooms SET name=?, location=?, capacity=?, equipment_json=?, active=? WHERE id=?').run(
    b.name !== undefined ? String(b.name).trim() || existing.name : existing.name,
    b.location !== undefined ? String(b.location).trim() : existing.location,
    b.capacity !== undefined ? Math.max(1, Math.min(500, Number(b.capacity) || 8)) : existing.capacity,
    b.equipment !== undefined ? JSON.stringify(Array.isArray(b.equipment) ? b.equipment : []) : existing.equipment_json,
    b.active !== undefined ? (b.active ? 1 : 0) : existing.active,
    existing.id,
  );
  res.json(serializeMeetingRoom(db.prepare('SELECT * FROM meeting_rooms WHERE id = ?').get(existing.id)));
});

app.delete('/api/calendar/rooms/:roomId', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  if (!hasPermission(db, req.user, '*') && !['admin', 'manager'].includes(req.user.role_key)) {
    return res.status(403).json({ error: 'Chỉ Quản trị viên hoặc Quản lý mới được xóa phòng họp' });
  }
  const existing = db
    .prepare("SELECT * FROM meeting_rooms WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?")
    .get(req.params.roomId, orgId);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
  db.prepare('UPDATE meeting_rooms SET active = 0 WHERE id = ?').run(existing.id);
  res.json({ ok: true });
});

app.get('/api/calendar/rooms/:roomId/schedule', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  ensureOrgMeetingRooms(db, orgId);
  const room = db
    .prepare("SELECT * FROM meeting_rooms WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND active = 1")
    .get(req.params.roomId, orgId);
  if (!room) return res.status(404).json({ error: 'Không tìm thấy phòng họp' });
  const viewerTz = resolveViewerTimeZone(req);
  const range = resolveCalendarRange(req.query || {}, viewerTz);
  const bookings = expandEventsInRange(db, {
    orgId,
    rangeStartMs: range.startMs,
    rangeEndMs: range.endMs,
    roomId: room.id,
    viewerTz,
  }).map((ev) =>
    // Guests see other people's room bookings only as busy blocks.
    maskEventForViewer(req.user.role_key === 'guest' ? { ...ev, visibility: 'busy_only' } : ev, req.user.id),
  );
  res.json({ room: serializeMeetingRoom(room), from: range.from, to: range.to, bookings });
});

function buildUserIcsPayload(orgId, viewerUserId, onlyPersonal = false) {
  let rows = db
    .prepare("SELECT * FROM calendar_events WHERE COALESCE(org_id, 'org-ekotech') = ? AND recurrence_parent_id IS NULL ORDER BY COALESCE(start_at, event_date) ASC")
    .all(orgId)
    .map(serializeCalendarEvent);
  if (onlyPersonal && viewerUserId) {
    rows = rows.filter(
      (ev) => ev.creator_id === viewerUserId || (Array.isArray(ev.attendees) && ev.attendees.includes(viewerUserId)),
    );
  }
  const userRows = db
    .prepare(
      "SELECT id, name, email FROM users WHERE COALESCE(active_org_id, 'org-ekotech') = ? OR id IN (SELECT user_id FROM organization_members WHERE org_id = ?)",
    )
    .all(orgId, orgId);
  const usersById = {};
  for (const u of userRows) usersById[u.id] = u;
  const rsvpsByEventId = {};
  for (const ev of rows) {
    rsvpsByEventId[ev.id] = db.prepare('SELECT user_id, status FROM calendar_rsvps WHERE event_id = ?').all(ev.id);
  }
  return buildIcsCalendar(rows, { usersById, rsvpsByEventId, viewerUserId });
}

app.get('/api/calendar/export.ics', (req, res) => {
  const authedUser = req.user || null;
  if (!authedUser) return res.status(401).json({ error: 'Chưa xác thực tải lịch (.ics)' });

  const orgId = authedUser.active_org_id || 'org-ekotech';
  // Guests export only their own events, like the in-app calendar shows them.
  const icsBody = buildUserIcsPayload(orgId, authedUser.id, authedUser.role_key === 'guest');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="ekoflow-calendar.ics"');
  res.send(icsBody);
});

app.get('/api/calendar/subscribe-token', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  let row = db
    .prepare('SELECT * FROM calendar_subscriptions WHERE user_id = ? AND org_id = ?')
    .get(req.user.id, orgId);
  if (!row) {
    const token = crypto.randomBytes(24).toString('hex');
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO calendar_subscriptions (user_id, org_id, token, created_at, rotated_at) VALUES (?,?,?,?,?)',
    ).run(req.user.id, orgId, token, now, now);
    row = db.prepare('SELECT * FROM calendar_subscriptions WHERE user_id = ? AND org_id = ?').get(req.user.id, orgId);
  }
  res.json({
    token: row.token,
    subscribe_path: `/api/calendar/subscribe/${row.token}.ics`,
    rotated_at: row.rotated_at,
  });
});

app.post('/api/calendar/subscribe-token/rotate', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const token = crypto.randomBytes(24).toString('hex');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO calendar_subscriptions (user_id, org_id, token, created_at, rotated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, org_id) DO UPDATE SET token = excluded.token, rotated_at = excluded.rotated_at`,
  ).run(req.user.id, orgId, token, now, now);
  res.json({
    token,
    subscribe_path: `/api/calendar/subscribe/${token}.ics`,
    rotated_at: now,
  });
});

app.get('/api/calendar/subscribe/:token', (req, res) => {
  const token = String(req.params.token || '').replace(/\.ics$/i, '').trim();
  if (!token) return res.status(404).json({ error: 'Liên kết đăng ký lịch không hợp lệ' });
  const sub = db.prepare('SELECT * FROM calendar_subscriptions WHERE token = ?').get(token);
  if (!sub) return res.status(404).json({ error: 'Liên kết đăng ký lịch không tồn tại hoặc đã bị thu hồi' });
  const subOrgId = sub.org_id || 'org-ekotech';
  const userRow = db.prepare('SELECT id, active, active_org_id FROM users WHERE id = ?').get(sub.user_id);
  if (!userRow || userRow.active === 0) {
    db.prepare('DELETE FROM calendar_subscriptions WHERE user_id = ? AND org_id = ?').run(sub.user_id, subOrgId);
    return res.status(404).json({ error: 'Tài khoản lịch không còn hoạt động' });
  }
  const hasOrgMembership = Boolean(
    db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(subOrgId, sub.user_id),
  );
  if (!hasOrgMembership) {
    const anyMemberships = Number(
      db.prepare('SELECT COUNT(*) as c FROM organization_members WHERE user_id = ?').get(sub.user_id)?.c || 0,
    );
    const legacyMatch = anyMemberships === 0 && (userRow.active_org_id || 'org-ekotech') === subOrgId;
    if (!legacyMatch) {
      db.prepare('DELETE FROM calendar_subscriptions WHERE user_id = ? AND org_id = ?').run(sub.user_id, subOrgId);
      return res.status(404).json({ error: 'Liên kết đăng ký lịch đã bị thu hồi do người dùng không còn thuộc tổ chức' });
    }
  }

  const icsBody = buildUserIcsPayload(subOrgId, sub.user_id, true);
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="ekoflow-personal.ics"');
  res.send(icsBody);
});

app.post('/api/calendar/import.ics', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể nhập lịch' });
  const orgId = getUserOrgId(req);
  const icsText = typeof req.body === 'string' ? req.body : req.body?.ics_text || req.body?.content || '';
  if (!String(icsText).trim()) return res.status(400).json({ error: 'Thiếu nội dung tệp .ics để nhập' });

  const parsed = parseIcsToEvents(icsText, { defaultTimeZone: resolveUserTimeZone(req.user) });
  if (parsed.length === 0) {
    return res.status(400).json({ error: 'Không tìm thấy sự kiện VEVENT hợp lệ trong tệp .ics' });
  }

  const now = new Date().toISOString();
  const createdEvents = [];
  const ins = db.prepare(
    `INSERT INTO calendar_events
     (id,org_id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at,start_at,end_at,timezone,all_day,rrule,exdates_json,reminders_json,room_id,visibility)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );

  for (const item of parsed.slice(0, 100)) {
    const timing = normalizeEventTiming(item);
    if (timing.error) continue;
    const id = `cal-${uuid().slice(0, 8)}`;
    const reminders = normalizeReminders(item.reminders);
    const visibility = normalizeVisibility(item.visibility);
    ins.run(
      id,
      orgId,
      item.title.slice(0, 200),
      item.description || '',
      timing.event_date,
      timing.start_time,
      timing.end_time,
      'meeting',
      item.room_or_link || '',
      JSON.stringify([req.user.id]),
      req.user.id,
      now,
      timing.start_at,
      timing.end_at,
      timing.timezone || 'Asia/Ho_Chi_Minh',
      timing.all_day ? 1 : 0,
      item.rrule || null,
      '[]',
      JSON.stringify(reminders),
      null,
      visibility,
    );
    const created = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));
    createdEvents.push(created);
    broadcast('calendar:updated', created, null, { orgId });
  }

  if (createdEvents.length === 0) {
    return res.status(400).json({ error: 'Không thể nhập sự kiện nào từ tệp .ics' });
  }
  res.status(201).json({ imported: createdEvents.length, events: createdEvents.map((ev) => localizeForRequester(ev, req)) });
});

app.post('/api/calendar', requireAuth, (req, res) => {
  if (req.user.role_key === 'guest') return res.status(403).json({ error: 'Tài khoản khách không thể tạo sự kiện lịch' });
  const orgId = getUserOrgId(req);
  const b = req.body || {};
  if (!String(b.title || '').trim()) {
    return res.status(400).json({ error: 'Thiếu tiêu đề sự kiện' });
  }
  const hasTz = b.timezone !== undefined && b.timezone !== null && String(b.timezone).trim() !== '';
  const timing = normalizeEventTiming(hasTz ? b : { ...b, timezone: resolveUserTimeZone(req.user) });
  if (timing.error) {
    return res.status(400).json({ error: timing.error });
  }
  const rruleCheck = validateRrule(b.rrule);
  if (!rruleCheck.ok) {
    return res.status(400).json({ error: rruleCheck.error });
  }

  let roomId = b.room_id ? String(b.room_id).trim() : null;
  let roomOrLink = String(b.room_or_link || '').trim();
  if (roomId) {
    ensureOrgMeetingRooms(db, orgId);
    const room = db
      .prepare("SELECT * FROM meeting_rooms WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND active = 1")
      .get(roomId, orgId);
    if (!room) return res.status(404).json({ error: 'Phòng họp không tồn tại trong tổ chức' });
    const conflict = findRoomConflict(db, {
      orgId,
      roomId,
      startAtIso: timing.start_at,
      endAtIso: timing.end_at,
      rrule: rruleCheck.normalized,
    });
    if (conflict) {
      return res.status(409).json({
        error: `Phòng "${room.name}" đã có lịch trùng (${conflict.title})`,
        conflict,
      });
    }
    if (!roomOrLink) roomOrLink = room.name;
  }

  const id = `cal-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const extInput = normalizeExternalAttendees(db, orgId, b.external_attendees, []);
  if (extInput.error) return res.status(400).json({ error: extInput.error, code: extInput.code });
  const attendees = Array.from(
    new Set([...(Array.isArray(b.attendees) ? b.attendees.map(String).filter(Boolean) : []), ...extInput.internalUserIds]),
  );
  const reminders = normalizeReminders(b.reminders);
  const visibility = normalizeVisibility(b.visibility);

  db.prepare(
    `INSERT INTO calendar_events
     (id,org_id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at,start_at,end_at,timezone,all_day,rrule,exdates_json,reminders_json,room_id,visibility)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    orgId,
    String(b.title).trim(),
    b.description || '',
    timing.event_date,
    timing.start_time,
    timing.end_time,
    b.event_type || 'meeting',
    roomOrLink,
    JSON.stringify(attendees),
    req.user.id,
    now,
    timing.start_at,
    timing.end_at,
    timing.timezone,
    timing.all_day ? 1 : 0,
    rruleCheck.normalized,
    '[]',
    JSON.stringify(reminders),
    roomId,
    visibility,
  );

  if (extInput.attendees.length > 0) {
    db.prepare('UPDATE calendar_events SET external_attendees_json = ?, ics_uid = ? WHERE id = ?').run(
      JSON.stringify(extInput.attendees),
      `${id}@ekoflow`,
      id,
    );
  }
  const created = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));
  sendBotEventInviteCards(db, {
    orgId,
    event: created,
    recipientIds: attendees,
    inviterName: req.user.name || 'Đồng nghiệp',
    isUpdate: false,
  });
  const externalInvite = extInput.attendees.length > 0 ? summarizeInvite(sendEventInvites(db, broadcast, { orgId, event: created })) : null;
  broadcast('calendar:updated', created, null, { orgId });
  const localizedCreated = localizeForRequester(created, req);
  res.status(201).json(externalInvite ? { ...localizedCreated, external_invite: externalInvite } : localizedCreated);
});

function summarizeInvite(result) {
  if (!result) return null;
  const { done, ...rest } = result;
  return rest;
}

app.patch('/api/calendar/:id', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const existingRow = requireOrgRow(db, 'calendar_events', req.params.id, orgId);
  if (!existingRow) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn' });
  if (existingRow.creator_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Chỉ người tạo sự kiện hoặc Quản trị viên mới được chỉnh sửa lịch hẹn này' });
  }
  const existing = serializeCalendarEvent(existingRow);
  const b = req.body || {};
  const scope = ['single', 'following', 'all'].includes(b.scope) ? b.scope : 'all';
  const occStartParam = b.occurrence_start ? String(b.occurrence_start).trim() : null;

  const rruleCheck = b.rrule !== undefined ? validateRrule(b.rrule) : { ok: true, normalized: existing.rrule };
  if (!rruleCheck.ok) return res.status(400).json({ error: rruleCheck.error });
  const extPatch =
    b.external_attendees !== undefined
      ? normalizeExternalAttendees(db, orgId, b.external_attendees, existing.external_attendees)
      : null;
  if (extPatch?.error) return res.status(400).json({ error: extPatch.error, code: extPatch.code });

  const hasTimingPatch =
    b.start_at !== undefined ||
    b.end_at !== undefined ||
    b.event_date !== undefined ||
    b.end_date !== undefined ||
    b.start_time !== undefined ||
    b.end_time !== undefined ||
    b.all_day !== undefined;

  let timing;
  if (hasTimingPatch) {
    timing = normalizeEventTiming(b, existing);
  } else if (existing.rrule && (scope === 'single' || scope === 'following') && occStartParam && Number.isFinite(Date.parse(occStartParam))) {
    const occMs = Date.parse(occStartParam);
    const origDur = Math.max(60_000, Date.parse(existing.end_at) - Date.parse(existing.start_at));
    timing = normalizeEventTiming(
      {
        start_at: new Date(occMs).toISOString(),
        end_at: new Date(occMs + origDur).toISOString(),
        all_day: existing.all_day,
        timezone: existing.timezone || 'Asia/Ho_Chi_Minh',
      },
      existing,
    );
  } else {
    timing = {
      start_at: existing.start_at,
      end_at: existing.end_at,
      timezone: existing.timezone || 'Asia/Ho_Chi_Minh',
      all_day: existing.all_day,
      event_date: existing.event_date,
      start_time: existing.start_time,
      end_date: existing.end_date,
      end_time: existing.end_time,
    };
  }
  if (timing.error) return res.status(400).json({ error: timing.error });

  const nextTitle = b.title !== undefined ? String(b.title).trim() || existing.title : existing.title;
  const nextDesc = b.description !== undefined ? b.description : existing.description;
  const nextType = b.event_type ?? existing.event_type;
  const nextRoomId = b.room_id !== undefined ? (b.room_id ? String(b.room_id).trim() : null) : existing.room_id;
  let nextRoomOrLink = b.room_or_link !== undefined ? String(b.room_or_link || '').trim() : existing.room_or_link;
  const nextAttendees = Array.from(
    new Set([
      ...(b.attendees !== undefined ? b.attendees.map(String).filter(Boolean) : existing.attendees),
      ...(extPatch?.internalUserIds || []),
    ]),
  );
  const nextReminders = b.reminders !== undefined ? normalizeReminders(b.reminders) : existing.reminders;
  const nextVisibility = b.visibility !== undefined ? normalizeVisibility(b.visibility) : existing.visibility;

  if (nextRoomId) {
    ensureOrgMeetingRooms(db, orgId);
    const room = db
      .prepare("SELECT * FROM meeting_rooms WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND active = 1")
      .get(nextRoomId, orgId);
    if (!room) return res.status(404).json({ error: 'Phòng họp không tồn tại trong tổ chức' });
    const conflict = findRoomConflict(db, {
      orgId,
      roomId: nextRoomId,
      startAtIso: timing.start_at,
      endAtIso: timing.end_at,
      rrule: scope === 'single' ? null : rruleCheck.normalized,
      excludeEventId: existing.id,
      excludeOccurrenceStart: scope === 'single' ? occStartParam : null,
    });
    if (conflict) {
      return res.status(409).json({
        error: `Phòng "${room.name}" đã có lịch trùng (${conflict.title})`,
        conflict,
      });
    }
    if (b.room_id !== undefined && b.room_or_link === undefined) nextRoomOrLink = room.name;
  }

  // Handle recurrence exception scopes: single / following
  if (existing.rrule && scope === 'single' && occStartParam) {
    const exdates = Array.isArray(existing.exdates) ? [...existing.exdates] : [];
    if (!exdates.includes(occStartParam)) exdates.push(occStartParam);
    db.prepare('UPDATE calendar_events SET exdates_json = ? WHERE id = ?').run(JSON.stringify(exdates), existing.id);

    const existingOverride = db
      .prepare('SELECT id FROM calendar_events WHERE recurrence_parent_id = ? AND recurrence_instance_start = ?')
      .get(existing.id, occStartParam);
    const ovId = existingOverride?.id || `cal-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    if (existingOverride) {
      db.prepare(
        `UPDATE calendar_events SET title=?, description=?, event_date=?, start_time=?, end_time=?, event_type=?, room_or_link=?, attendees_json=?, start_at=?, end_at=?, timezone=?, all_day=?, reminders_json=?, room_id=?, visibility=? WHERE id=?`,
      ).run(
        nextTitle,
        nextDesc,
        timing.event_date,
        timing.start_time,
        timing.end_time,
        nextType,
        nextRoomOrLink,
        JSON.stringify(nextAttendees),
        timing.start_at,
        timing.end_at,
        timing.timezone,
        timing.all_day ? 1 : 0,
        JSON.stringify(nextReminders),
        nextRoomId,
        nextVisibility,
        ovId,
      );
    } else {
      db.prepare(
        `INSERT INTO calendar_events
         (id,org_id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at,start_at,end_at,timezone,all_day,rrule,exdates_json,recurrence_parent_id,recurrence_instance_start,reminders_json,room_id,visibility)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        ovId,
        orgId,
        nextTitle,
        nextDesc,
        timing.event_date,
        timing.start_time,
        timing.end_time,
        nextType,
        nextRoomOrLink,
        JSON.stringify(nextAttendees),
        existing.creator_id,
        now,
        timing.start_at,
        timing.end_at,
        timing.timezone,
        timing.all_day ? 1 : 0,
        null,
        '[]',
        existing.id,
        occStartParam,
        JSON.stringify(nextReminders),
        nextRoomId,
        nextVisibility,
      );
    }
    const createdOv = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(ovId));
    broadcast('calendar:updated', createdOv, null, { orgId });
    return res.json(localizeForRequester(createdOv, req));
  }

  if (existing.rrule && scope === 'following' && occStartParam) {
    const masterStartMs = Date.parse(existing.start_at);
    const occStartMs = Date.parse(occStartParam);
    if (Number.isFinite(masterStartMs) && Number.isFinite(occStartMs) && occStartMs > masterStartMs) {
      const truncatedRrule = truncateRruleBefore(existing.rrule, occStartParam);
      db.prepare('UPDATE calendar_events SET rrule = ? WHERE id = ?').run(truncatedRrule, existing.id);
      db.prepare(
        'DELETE FROM calendar_events WHERE recurrence_parent_id = ? AND recurrence_instance_start >= ?',
      ).run(existing.id, occStartParam);

      const splitId = `cal-${uuid().slice(0, 8)}`;
      const now = new Date().toISOString();
      const keptExdates = (existing.exdates || []).filter((ex) => {
        const ms = /^\d{4}-\d{2}-\d{2}$/.test(ex) ? vnDayStartUtcMs(ex) : Date.parse(ex);
        return Number.isFinite(ms) && ms >= occStartMs;
      });
      db.prepare(
        `INSERT INTO calendar_events
         (id,org_id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at,start_at,end_at,timezone,all_day,rrule,exdates_json,reminders_json,room_id,visibility)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        splitId,
        orgId,
        nextTitle,
        nextDesc,
        timing.event_date,
        timing.start_time,
        timing.end_time,
        nextType,
        nextRoomOrLink,
        JSON.stringify(nextAttendees),
        existing.creator_id,
        now,
        timing.start_at,
        timing.end_at,
        timing.timezone,
        timing.all_day ? 1 : 0,
        b.rrule !== undefined ? rruleCheck.normalized : adjustRruleForSplit(existing.start_at, existing.rrule, occStartParam),
        JSON.stringify(keptExdates),
        JSON.stringify(nextReminders),
        nextRoomId,
        nextVisibility,
      );
      const splitEv = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(splitId));
      broadcast('calendar:updated', splitEv, null, { orgId });
      return res.json(localizeForRequester(splitEv, req));
    }
  }

  db.prepare(
    `UPDATE calendar_events
     SET title=?, description=?, event_date=?, start_time=?, end_time=?, event_type=?, room_or_link=?, attendees_json=?,
         start_at=?, end_at=?, timezone=?, all_day=?, rrule=?, reminders_json=?, room_id=?, visibility=?
     WHERE id=?`,
  ).run(
    nextTitle,
    nextDesc,
    timing.event_date,
    timing.start_time,
    timing.end_time,
    nextType,
    nextRoomOrLink,
    JSON.stringify(nextAttendees),
    timing.start_at,
    timing.end_at,
    timing.timezone,
    timing.all_day ? 1 : 0,
    rruleCheck.normalized,
    JSON.stringify(nextReminders),
    nextRoomId,
    nextVisibility,
    req.params.id,
  );
  let updated = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(req.params.id));
  const externalInvite = notifyExternalGuestsOnEdit(orgId, existing, updated, extPatch);
  if (externalInvite) updated = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(req.params.id));

  const addedAttendees = nextAttendees.filter((u) => !existing.attendees.includes(u));
  if (addedAttendees.length > 0 || timing.start_at !== existing.start_at) {
    sendBotEventInviteCards(db, {
      orgId,
      event: updated,
      recipientIds: timing.start_at !== existing.start_at ? nextAttendees : addedAttendees,
      inviterName: req.user.name || 'Đồng nghiệp',
      isUpdate: timing.start_at !== existing.start_at,
    });
  }

  broadcast('calendar:updated', updated, null, { orgId });
  const localizedUpdated = localizeForRequester(updated, req);
  res.json(externalInvite ? { ...localizedUpdated, external_invite: externalInvite } : localizedUpdated);
});

// Sends updates to outside guests after an edit of the whole event:
// removed guests get CANCEL; a change of time, title, place or repeat bumps SEQUENCE and
// re-sends REQUEST to everyone (their answers reset when the time moves); new guests get REQUEST.
function notifyExternalGuestsOnEdit(orgId, before, after, extPatch) {
  const prev = Array.isArray(before.external_attendees) ? before.external_attendees : [];
  let next = extPatch ? extPatch.attendees : prev;
  if (prev.length === 0 && next.length === 0) return null;
  const key = (a) => String(a.email).toLowerCase();
  const prevKeys = new Set(prev.map(key));
  const nextKeys = new Set(next.map(key));
  const removed = prev.filter((a) => !nextKeys.has(key(a)));
  const added = next.filter((a) => !prevKeys.has(key(a)));
  const timeChanged = before.start_at !== after.start_at || before.end_at !== after.end_at || Boolean(before.all_day) !== Boolean(after.all_day);
  const detailsChanged =
    timeChanged ||
    before.title !== after.title ||
    (before.room_or_link || '') !== (after.room_or_link || '') ||
    (before.rrule || '') !== (after.rrule || '') ||
    (before.description || '') !== (after.description || '');
  if (timeChanged) next = next.map((a) => ({ ...a, status: 'needs-action', responded_at: null }));
  const sequence = Number(before.ics_sequence || 0) + (detailsChanged || removed.length ? 1 : 0);
  const icsUid = after.ics_uid || `${after.id}@ekoflow`;
  db.prepare('UPDATE calendar_events SET external_attendees_json = ?, ics_uid = ?, ics_sequence = ? WHERE id = ?').run(
    JSON.stringify(next),
    icsUid,
    sequence,
    after.id,
  );
  const fresh = serializeCalendarEvent(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(after.id));
  const results = {};
  if (removed.length) {
    results.cancelled = summarizeInvite(sendEventInvites(db, broadcast, { orgId, event: fresh, method: 'CANCEL', recipients: removed }));
  }
  if (detailsChanged && next.length) {
    results.updated = summarizeInvite(sendEventInvites(db, broadcast, { orgId, event: fresh, isUpdate: true }));
  } else if (added.length) {
    results.invited = summarizeInvite(sendEventInvites(db, broadcast, { orgId, event: fresh, recipients: added }));
  }
  return Object.keys(results).length ? results : null;
}

app.delete('/api/calendar/:id', requireAuth, (req, res) => {
  const orgId = getUserOrgId(req);
  const existingRow = requireOrgRow(db, 'calendar_events', req.params.id, orgId);
  if (!existingRow) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn' });
  if (existingRow.creator_id !== req.user.id && !hasPermission(db, req.user, '*')) {
    return res.status(403).json({ error: 'Chỉ người tạo sự kiện hoặc Quản trị viên mới được xóa lịch hẹn này' });
  }
  const existing = serializeCalendarEvent(existingRow);
  const scope = String(req.query.scope || req.body?.scope || 'all').trim();
  const occStartParam = String(req.query.occurrence_start || req.body?.occurrence_start || '').trim();

  if (existing.rrule && scope === 'single' && occStartParam) {
    const exdates = Array.isArray(existing.exdates) ? [...existing.exdates] : [];
    if (!exdates.includes(occStartParam)) exdates.push(occStartParam);
    db.prepare('UPDATE calendar_events SET exdates_json = ? WHERE id = ?').run(JSON.stringify(exdates), existing.id);
    db.prepare('DELETE FROM calendar_events WHERE recurrence_parent_id = ? AND recurrence_instance_start = ?').run(
      existing.id,
      occStartParam,
    );
    broadcast('calendar:updated', { id: req.params.id, org_id: orgId, scope: 'single', occurrence_start: occStartParam }, null, { orgId });
    return res.json({ ok: true, scope: 'single', occurrence_start: occStartParam });
  }

  if (existing.rrule && scope === 'following' && occStartParam) {
    const masterStartMs = Date.parse(existing.start_at);
    const occStartMs = Date.parse(occStartParam);
    if (Number.isFinite(masterStartMs) && Number.isFinite(occStartMs) && occStartMs > masterStartMs) {
      const truncatedRrule = truncateRruleBefore(existing.rrule, occStartParam);
      db.prepare('UPDATE calendar_events SET rrule = ? WHERE id = ?').run(truncatedRrule, existing.id);
      db.prepare(
        'DELETE FROM calendar_events WHERE recurrence_parent_id = ? AND recurrence_instance_start >= ?',
      ).run(existing.id, occStartParam);
      broadcast('calendar:updated', { id: req.params.id, org_id: orgId, scope: 'following', occurrence_start: occStartParam }, null, { orgId });
      return res.json({ ok: true, scope: 'following', occurrence_start: occStartParam });
    }
  }

  let externalCancel = null;
  if (Array.isArray(existing.external_attendees) && existing.external_attendees.length > 0) {
    externalCancel = summarizeInvite(
      sendEventInvites(db, broadcast, {
        orgId,
        event: { ...existing, ics_sequence: Number(existing.ics_sequence || 0) + 1 },
        method: 'CANCEL',
      }),
    );
  }
  db.prepare('DELETE FROM calendar_rsvps WHERE event_id = ?').run(req.params.id);
  db.prepare('DELETE FROM calendar_events WHERE recurrence_parent_id = ?').run(req.params.id);
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(req.params.id);
  broadcast('calendar:updated', { id: req.params.id, org_id: orgId, deleted: true }, null, { orgId });
  res.json({ ok: true, scope: 'all', ...(externalCancel ? { external_invite: externalCancel } : {}) });
});

// ===================== CHAT POWER: SCHEDULED SEND & TRANSLATE-AS-YOU-TYPE =====================

const MAX_SCHEDULE_DAYS = 30;
const MAX_PENDING_SCHEDULED_PER_USER = 100;

function validateScheduledSendAt(raw, nowMs = Date.now()) {
  const str = String(raw || '').trim();
  if (!str) return { ok: false, error: 'Thiếu thời gian hẹn gửi' };
  const parsed = new Date(str);
  const ms = parsed.getTime();
  if (!Number.isFinite(ms)) {
    return { ok: false, error: 'Thời gian hẹn gửi không hợp lệ' };
  }
  if (ms <= nowMs) {
    return { ok: false, error: 'Thời gian hẹn gửi phải ở trong tương lai' };
  }
  if (ms > nowMs + MAX_SCHEDULE_DAYS * 86400 * 1000) {
    return { ok: false, error: 'Thời gian hẹn gửi không được quá 30 ngày kể từ hiện tại' };
  }
  return { ok: true, sendAtIso: parsed.toISOString() };
}

function rejectScheduledRow(row, reason) {
  db.prepare("UPDATE scheduled_messages SET status = 'rejected', error_reason = ? WHERE id = ?").run(reason, row.id);
  if (row.sender_id) {
    const ch = row.channel_id ? db.prepare('SELECT org_id, name FROM channels WHERE id = ?').get(row.channel_id) : null;
    createNotification(db, broadcast, {
      user_id: row.sender_id,
      org_id: ch?.org_id || 'org-ekotech',
      type: 'chat',
      title: 'Tin nhắn hẹn giờ bị từ chối gửi',
      body: `${reason}${ch?.name ? ` (#${ch.name})` : ''}`,
      target_tab: 'chat',
      target_id: row.channel_id,
    });
  }
  return { ok: false, status: 403, error: reason };
}

function dispatchScheduledRow(row) {
  const sender = row.sender_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(row.sender_id) : null;
  const ch = row.channel_id ? db.prepare('SELECT * FROM channels WHERE id = ?').get(row.channel_id) : null;
  if (!sender || sender.active === 0 || !ch || !canAccessChannel(ch, sender)) {
    return rejectScheduledRow(row, 'Bạn không còn quyền gửi tin vào kênh này');
  }
  if ((ch.channel_mode || 'standard') === 'announcement' && !hasPermission(db, sender, '*')) {
    const memberRole = db.prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, sender.id)?.member_role;
    if (!['owner', 'admin'].includes(memberRole)) {
      return rejectScheduledRow(row, 'Kênh ở chế độ chỉ thông báo: không đủ quyền gửi tin hẹn giờ');
    }
  }
  // Same posting rules as a live message: blocked or unfriended personal DMs are refused;
  // slow mode only delays the scheduled message until the wait is over.
  const block = channelPostBlock(ch, sender);
  if (block?.code === 'SLOW_MODE') return { ok: false, status: 429, deferred: true, error: block.error };
  if (block) return rejectScheduledRow(row, block.error);

  const now = new Date().toISOString();
  const msgId = `msg-${uuid().slice(0, 8)}`;
  const msgOrgId = ch.org_id || 'org-ekotech';
  const { mentionIds } = resolveMessageMentions(ch, sender.id, row.content, []);
  const storedContent =
    process.env.EKOFLOW_FIELD_ENCRYPTION === '1' && row.content
      ? encryptField(row.content, { db, orgId: msgOrgId, aad: `msg:${msgId}` })
      : row.content;

  db.prepare(
    'INSERT INTO messages (id,channel_id,sender_id,content,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,recalled,msg_type,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(msgId, ch.id, sender.id, storedContent, '[]', '[]', JSON.stringify(mentionIds), '{}', 0, 0, 0, 'user', now);
  db.prepare("UPDATE scheduled_messages SET status = 'sent', error_reason = NULL WHERE id = ?").run(row.id);

  const insertedRow = db.prepare('SELECT rowid, * FROM messages WHERE id = ?').get(msgId);
  db.prepare('INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) VALUES (?,?,?)').run(msgId, sender.id, now);
  if (insertedRow?.rowid) {
    db.prepare(
      `INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, last_read_rowid)
       VALUES (?,?,?,?,?)
       ON CONFLICT(user_id, channel_id) DO UPDATE SET
         last_read_message_id = excluded.last_read_message_id,
         last_read_at = excluded.last_read_at,
         last_read_rowid = MAX(channel_reads.last_read_rowid, excluded.last_read_rowid)`,
    ).run(sender.id, ch.id, msgId, now, insertedRow.rowid);
  }

  broadcast('message:created', serializeMessageForBroadcast(insertedRow), null, { orgId: msgOrgId });
  notifyMessageRecipients({
    channel: ch,
    sender,
    content: row.content,
    mentions: mentionIds,
    isUrgent: false,
    isSilent: false,
    orgId: msgOrgId,
    messageId: msgId,
  });
  return { ok: true, message: enrichMessageForUser(insertedRow, sender.id) };
}

function dispatchDueScheduledMessages(nowIso = new Date().toISOString(), filterUserId = null) {
  const due = filterUserId
    ? db.prepare("SELECT * FROM scheduled_messages WHERE status = 'pending' AND sender_id = ? AND send_at <= ? ORDER BY send_at ASC").all(filterUserId, nowIso)
    : db.prepare("SELECT * FROM scheduled_messages WHERE status = 'pending' AND send_at <= ? ORDER BY send_at ASC").all(nowIso);
  let sent = 0;
  let rejected = 0;
  let deferred = 0;
  for (const row of due) {
    const r = dispatchScheduledRow(row);
    if (r?.ok) sent += 1;
    else if (r?.deferred) deferred += 1;
    else rejected += 1;
  }
  return { checked: due.length, sent, rejected, deferred };
}

setInterval(() => {
  try {
    dispatchDueScheduledMessages();
  } catch {
    // non-fatal
  }
}, 15000).unref();

app.post('/api/scheduled/dispatch-due', requireAuth, (req, res) => {
  let nowIso = new Date().toISOString();
  if (req.body?.now && process.env.EKOFLOW_TEST_CLOCK === '1') {
    const d = new Date(String(req.body.now));
    if (Number.isFinite(d.getTime())) nowIso = d.toISOString();
  }
  const filterUser = hasPermission(db, req.user, '*') ? null : req.user.id;
  const summary = dispatchDueScheduledMessages(nowIso, filterUser);
  res.json({ ok: true, now: nowIso, ...summary });
});

app.get('/api/channels/:id/scheduled', requireAuth, (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const rows = db
    .prepare("SELECT * FROM scheduled_messages WHERE channel_id = ? AND sender_id = ? AND status = 'pending' ORDER BY send_at ASC")
    .all(access.channel.id, req.user.id);
  res.json(rows);
});

app.post('/api/channels/:id/scheduled', requirePermission(db, 'chat:write'), (req, res) => {
  const access = requireChannelAccess(db, req.user, req.params.id, canAccessChannel);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const ch = access.channel;
  if ((ch.channel_mode || 'standard') === 'announcement' && !hasPermission(db, req.user, '*')) {
    const memberRole = db.prepare('SELECT member_role FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, req.user.id)?.member_role;
    if (!['owner', 'admin'].includes(memberRole)) {
      return res.status(403).json({ error: 'Kênh thông báo: chỉ quản trị kênh mới được hẹn giờ đăng bài' });
    }
  }
  const postBlock = channelPostBlock(ch, req.user);
  if (postBlock && postBlock.code !== 'SLOW_MODE') return res.status(postBlock.status).json({ error: postBlock.error, code: postBlock.code });
  const content = String(req.body?.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Thiếu nội dung tin nhắn hẹn giờ' });
  if (messageTooLong(res, content)) return;
  const checkAt = validateScheduledSendAt(req.body?.send_at);
  if (!checkAt.ok) return res.status(400).json({ error: checkAt.error });
  // A cap on waiting messages, or one account could line up thousands to go out at the
  // same minute and get round the per-person sending limit.
  const pendingCount =
    db.prepare("SELECT COUNT(*) AS c FROM scheduled_messages WHERE sender_id = ? AND status = 'pending'").get(req.user.id)?.c || 0;
  if (pendingCount >= MAX_PENDING_SCHEDULED_PER_USER) {
    return res.status(400).json({
      error: `Bạn đã có ${MAX_PENDING_SCHEDULED_PER_USER} tin hẹn giờ đang chờ. Hãy gửi hoặc xóa bớt.`,
      code: 'SCHEDULED_LIMIT',
      max_pending: MAX_PENDING_SCHEDULED_PER_USER,
    });
  }
  const id = `sch-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO scheduled_messages (id,channel_id,sender_id,content,send_at,status,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, ch.id, req.user.id, content, checkAt.sendAtIso, 'pending', now);
  res.status(201).json(db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(id));
});

app.patch('/api/scheduled/:id', requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM scheduled_messages WHERE id = ? AND status = 'pending'").get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hẹn giờ đang chờ' });
  const access = requireChannelAccess(db, req.user, row.channel_id, canAccessChannel);
  // Only the sender may change it: the message goes out under their name, so an admin who
  // rewrote it would be putting words in someone else's mouth. Admins can still cancel it.
  if (row.sender_id !== req.user.id) {
    return res.status(access.ok ? 403 : 404).json({
      error: access.ok ? 'Chỉ người hẹn giờ mới sửa được tin này' : 'Không tìm thấy tin nhắn hẹn giờ đang chờ',
    });
  }
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const nextContent = req.body?.content !== undefined ? String(req.body.content).trim() : row.content;
  if (!nextContent) return res.status(400).json({ error: 'Nội dung tin nhắn không được trống' });
  if (messageTooLong(res, nextContent)) return;
  let nextSendAt = row.send_at;
  if (req.body?.send_at !== undefined) {
    const checkAt = validateScheduledSendAt(req.body.send_at);
    if (!checkAt.ok) return res.status(400).json({ error: checkAt.error });
    nextSendAt = checkAt.sendAtIso;
  }
  db.prepare('UPDATE scheduled_messages SET content = ?, send_at = ? WHERE id = ?').run(nextContent, nextSendAt, row.id);
  res.json(db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(row.id));
});

app.post('/api/scheduled/:id/send-now', requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM scheduled_messages WHERE id = ? AND status = 'pending'").get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hẹn giờ' });
  if (row.sender_id !== req.user.id) {
    // Only an org admin of the channel's own company may act on someone else's scheduled message.
    const access = requireChannelAccess(db, req.user, row.channel_id, canAccessChannel);
    if (!access.ok) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hẹn giờ' });
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Không có quyền' });
  }
  const result = dispatchScheduledRow(row);
  if (!result?.ok) {
    return res.status(result?.status || 403).json({ error: result?.error || 'Không thể gửi tin nhắn hẹn giờ' });
  }
  res.status(201).json({ ok: true, message: result.message });
});

app.delete('/api/scheduled/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hẹn giờ' });
  if (row.sender_id !== req.user.id) {
    // Only an org admin of the channel's own company may act on someone else's scheduled message.
    const access = requireChannelAccess(db, req.user, row.channel_id, canAccessChannel);
    if (!access.ok) return res.status(404).json({ error: 'Không tìm thấy tin nhắn hẹn giờ' });
    if (!hasPermission(db, req.user, '*')) return res.status(403).json({ error: 'Không có quyền' });
  }
  db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

function isTranslateDictionaryMode(orgId) {
  return getTranslateDictionaryMode(db, orgId);
}

app.post('/api/translate', requireAuth, async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const requested = req.body?.target_lang;
  let targetLang = normalizeTranslateLang(requested);
  if (requested && !targetLang) {
    return res.status(400).json({ error: 'Ngôn ngữ đích không hợp lệ (chỉ hỗ trợ vi, en, zh)', code: 'TRANSLATE_LANG_INVALID' });
  }
  if (!targetLang) {
    const row = db.prepare('SELECT locale FROM users WHERE id = ?').get(req.user.id);
    targetLang = normalizeTranslateLang(row?.locale) || 'vi';
  }
  if (!text) return res.json({ translated: '', source: 'empty', target_lang: targetLang });
  if (text.length > TRANSLATE_MAX_CHARS) {
    return res.status(413).json({ error: `Đoạn cần dịch quá dài (tối đa ${TRANSLATE_MAX_CHARS} ký tự)`, code: 'TRANSLATE_TOO_LONG', target_lang: targetLang });
  }

  const orgId = getUserOrgId(req);
  const dictionaryMode = isTranslateDictionaryMode(orgId);
  const gemRow = getOrgGeminiKeyRow(db, orgId);
  const gemCipher = gemRow?.value || '';
  let aiError = null;

  if (gemCipher) {
    try {
      const gemKey = decryptSecret(gemCipher, {
        db,
        orgId,
        aad: secretAad('bot_settings', 'value', gemRow.key || `${orgId}:gemini_api_key`),
      });
      const translated = await translateWithGemini({ apiKey: gemKey, text, targetLang });
      return res.json({ translated, source: 'gemini', target_lang: targetLang });
    } catch (err) {
      aiError = err instanceof GeminiError ? err : new GeminiError('không đọc được khóa Gemini đã lưu, hãy nhập lại khóa');
    }
  }

  if (dictionaryMode) {
    const translated = translateWithDictionary(text, targetLang);
    if (translated) {
      return res.json({
        translated,
        source: 'dictionary',
        approximate: true,
        target_lang: targetLang,
        ...(aiError ? { ai_error: aiError.message } : {}),
      });
    }
    if (!aiError) {
      return res.status(422).json({
        error: 'Từ điển nội bộ không có cụm từ này, cần bật AI để dịch',
        code: 'TRANSLATE_NO_MATCH',
        target_lang: targetLang,
      });
    }
  }

  if (aiError) {
    return res.status(502).json({ error: `Dịch vụ AI lỗi: ${aiError.message}`, code: 'AI_SERVICE_ERROR', target_lang: targetLang });
  }
  return res.status(503).json({
    error: 'Chưa cấu hình AI để dịch. Quản trị viên nhập khóa Gemini trong Quản trị > Cấu hình công ty.',
    code: 'AI_NOT_CONFIGURED',
    target_lang: targetLang,
  });
});

app.get('/api/search', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  const type = String(req.query.type || 'all');
  const out = runUnifiedGlobalSearch(db, { req, qRaw: q, type });
  res.json({ ...out.legacy, results: out.results, ...(out.message_scan_capped ? { message_scan_capped: true } : {}) });
});

if (DISABLE_PUBLIC_OPS) {
  app.get(/^\/ops(\/.*)?$/, (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
} else if (fs.existsSync(OPS_DIST)) {
  app.use('/assets', express.static(path.join(OPS_DIST, 'assets')));
  app.use('/ops', express.static(OPS_DIST));
  app.get(/^\/ops(\/.*)?$/, (_req, res) => {
    res.sendFile(path.join(OPS_DIST, 'ops.html'));
  });
}

if (fs.existsSync(CLIENT_DIST)) {
  const clientText = staticCompressed(CLIENT_DIST);
  app.use(clientText);
  app.use(
    express.static(CLIENT_DIST, {
      setHeaders: (res, filePath) => {
        // Hashed build files never change; everything else is checked again.
        const rel = path.relative(CLIENT_DIST, filePath).split(path.sep).join('/');
        res.setHeader('Cache-Control', rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );
  app.get(/^\/(?!api|uploads|ws).*/, (req, res) => {
    clientText.sendFile(req, res, () => res.sendFile(path.join(CLIENT_DIST, 'index.html')), '/index.html');
  });
}

app.use(errorHandler);

const server = http.createServer(app);
attachWebSocket(server, {
  db,
  validateSessionToken,
  canAccessChannel,
  canViewTask,
  canViewApproval,
  docAccessLevel,
  sheetAccessLevel,
  baseAccessLevel,
  canViewBase,
  maskEventForViewer,
  canViewTaskList: (d, user, listRow) => Boolean(getTaskListRole(d, listRow, user)),
  canViewAllAttendance: (user, orgId) => hasPermission(db, { ...user, active_org_id: orgId }, 'attendance:view_all'),
  onCollabJoin: ({ kind, row, user, canWrite }) => recordAdminPrivateAccess(db, { kind, row, user, mode: canWrite ? 'edit' : 'view', via: 'collab', notify: notifyAdminPrivateEdit }),
  serializeDoc,
  serializeSpreadsheet,
  encryptField,
  docBroadcastMeta,
  serializeTask,
});

let opsServer = null;
const activeIntervals = [];

const LISTEN_HOST = String(process.env.EKOFLOW_HOST || '0.0.0.0').trim() || '0.0.0.0';
startDataRetention(db, {
  firstDelayMs: Number(process.env.EKOFLOW_RETENTION_FIRST_DELAY_MS) || 60_000,
});
startOrphanChatFileSweep(db, {
  uploadsDir: UPLOADS_DIR,
  everyMs: Number(process.env.EKOFLOW_ORPHAN_SWEEP_MS) || 86400_000,
  firstDelayMs: Number(process.env.EKOFLOW_ORPHAN_SWEEP_FIRST_DELAY_MS) || 5 * 60_000,
  graceMs:
    process.env.EKOFLOW_ORPHAN_FILE_GRACE_MS !== undefined && process.env.EKOFLOW_ORPHAN_FILE_GRACE_MS !== ''
      ? Number(process.env.EKOFLOW_ORPHAN_FILE_GRACE_MS)
      : undefined,
});

server.listen(PORT, LISTEN_HOST, () => {
  const infraHandles = initReadyInfrastructure({ db, dataDir: DATA_DIR, ensureVapidKeys });
  if (infraHandles?.backupTimer) activeIntervals.push(infraHandles.backupTimer);
  if (infraHandles?.optimizeTimer) activeIntervals.push(infraHandles.optimizeTimer);
  const offsiteTimer = startOffsiteBackupScheduler({ db, dataDir: path.dirname(UPLOADS_DIR) });
  if (offsiteTimer) activeIntervals.push(offsiteTimer);
  activeIntervals.push(startEventLoopMonitor());
  startMailBackgroundWorker(db, broadcast, createNotification);
  startNotificationScheduler(db, broadcast, createNotification);
  startMeshHealthWorker(db, broadcast);
  const remTimer = setInterval(() => {
    try {
      const logs = runScheduledBaseReminders({ db, broadcast, createNotification, enrichMessageForUser, serializeTask });
      const taskRem = runScheduledTaskReminders({ db, broadcast, createNotification, serializeTask });
      const okrRem = runScheduledOkrReminders({ db, broadcast, createNotification });
      purgeExpiredTaskTrash(db);
      runDueChatReminders({ db, broadcast, createNotification });
      runAutoDeleteMessages({ db, broadcast });
      recordReminderWorkerTick(
        logs.length + (taskRem?.fired_task_reminders || 0) + (taskRem?.fired_subtask_reminders || 0) + (okrRem?.reminded_count || 0),
      );
    } catch {}
  }, Number(process.env.EKOFLOW_REMINDER_TICK_MS) || 60_000);
  if (typeof remTimer.unref === 'function') remTimer.unref();
  activeIntervals.push(remTimer);
  console.log(`EkoFlow v3 Server running on http://${LISTEN_HOST}:${PORT}`);
});

if (Number.isFinite(OPS_PORT) && OPS_PORT > 0 && OPS_PORT !== PORT) {
  const opsApp = express();
  opsApp.use(requestContext);
  opsApp.use(securityHeaders);
  opsApp.use(
    cors({
      origin: true,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    }),
  );
  opsApp.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  opsApp.use(attachUser(db));
  opsApp.get('/api/health', (req, res) => {
    const dbStatus = getDbStatus();
    const ok = dbStatus === 'ok';
    res.set('Cache-Control', 'no-store');
    res.status(ok ? 200 : 503);
    if (!canViewInfraDetails(req)) return res.json({ ok, service: 'ekotech-platform-ops' });
    res.json({
      ok,
      service: 'ekotech-platform-ops',
      version: '3.1.0',
      port: OPS_PORT,
      db: dbStatus,
      time: new Date().toISOString(),
      uptime_sec: Math.round(process.uptime()),
      memory_mb: Math.round(process.memoryUsage().rss / 1048576),
      disk: getDiskStatus(DATA_DIR),
      backup: getLatestBackupRun(db),
    });
  });
  opsApp.use('/api', apiRateLimit());
  opsApp.use('/api/auth', createAuthRouter({ db, broadcast }));
  opsApp.use('/api/platform', createPlatformOpsRouter({ db, broadcast, createNotification }));
  opsApp.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint không tồn tại trên ứng dụng EkoTech Platform Ops' });
  });
  if (fs.existsSync(OPS_DIST)) {
    opsApp.use(express.static(OPS_DIST));
    opsApp.get(/^\/(?!api|ws).*/, (_req, res) => {
      res.sendFile(path.join(OPS_DIST, 'ops.html'));
    });
  }
  opsApp.use(errorHandler);

  const opsHost = process.env.EKOFLOW_OPS_HOST || '127.0.0.1';
  opsServer = http.createServer(opsApp);
  opsServer.listen(OPS_PORT, opsHost, () => {
    console.log(`EkoTech Platform Ops Console running on http://${opsHost}:${OPS_PORT}`);
  });
}

registerGracefulShutdown({
  server,
  opsServer,
  db,
  intervals: activeIntervals,
  beforeClose: [flushAllCollabRooms, () => closeAllSockets(1012, 'server_restart'), closeXlsxImportPool],
});
