import { generateVAPIDKeys, sendNotification, setVapidDetails } from 'web-push';
import { v4 as uuid } from 'uuid';
import { encryptSecret, decryptSecret, secretAad } from './cryptoVault.mjs';
import { parseJson, toVnDateParts } from './db.mjs';
import { expandEventsInRange, normalizeReminders } from './utils/calendarEngine.mjs';
import { assertPublicHostAsync, checkOutboundUrl, privateWebhooksAllowed } from './utils/safeOutbound.mjs';
import { getUserLocale, t as tServer } from './utils/i18n.mjs';

let configuredVapid = null;

function parseHhmmToMins(hhmm, fallback) {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return h * 60 + min;
}

function normalizeHhmm(val, fallback) {
  const m = String(val || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function ensureVapidKeys(db) {
  if (configuredVapid) return configuredVapid;

  const envPub = process.env.EKOFLOW_VAPID_PUBLIC_KEY;
  const envPriv = process.env.EKOFLOW_VAPID_PRIVATE_KEY;
  if (envPub && envPriv) {
    setVapidDetails('mailto:notify@ekotech.io.vn', envPub, envPriv);
    configuredVapid = { publicKey: envPub };
    return configuredVapid;
  }

  const pubRow = db.prepare("SELECT value FROM bot_settings WHERE key = 'vapid_public_key'").get();
  const privRow = db.prepare("SELECT value FROM bot_settings WHERE key = 'vapid_private_key'").get();
  if (pubRow?.value && privRow?.value) {
    const privDecrypted = decryptSecret(privRow.value, {
      db,
      aad: secretAad('bot_settings', 'value', 'vapid_private_key'),
    });
    if (privDecrypted) {
      setVapidDetails('mailto:notify@ekotech.io.vn', pubRow.value, privDecrypted);
      configuredVapid = { publicKey: pubRow.value };
      return configuredVapid;
    }
  }

  const generated = generateVAPIDKeys();
  const now = new Date().toISOString();
  const encPriv = encryptSecret(generated.privateKey, {
    db,
    aad: secretAad('bot_settings', 'value', 'vapid_private_key'),
  });
  const upsert = db.prepare(
    'INSERT INTO bot_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
  );
  upsert.run('vapid_public_key', generated.publicKey, now);
  upsert.run('vapid_private_key', encPriv, now);

  setVapidDetails('mailto:notify@ekotech.io.vn', generated.publicKey, generated.privateKey);
  configuredVapid = { publicKey: generated.publicKey };
  return configuredVapid;
}

export function resetVapidCache() {
  configuredVapid = null;
}

// Words that should ping you like a mention (a project name, a nickname...). Up to 10, each
// 2 to 40 characters.
export const MAX_ALERT_KEYWORDS = 10;
export function normalizeKeywords(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  const out = [];
  for (const raw of list) {
    const k = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (k.length < 2 || k.length > 40 || out.includes(k)) continue;
    out.push(k);
    if (out.length >= MAX_ALERT_KEYWORDS) break;
  }
  return out;
}
function parseKeywords(json) {
  try {
    return normalizeKeywords(JSON.parse(json || '[]'));
  } catch {
    return [];
  }
}
/** The first keyword that appears in the text as a whole word, or null. */
export function matchAlertKeyword(text, keywords) {
  if (!keywords?.length || !text) return null;
  const lower = String(text).toLowerCase();
  for (const k of keywords) {
    const idx = lower.indexOf(k);
    if (idx < 0) continue;
    const before = idx === 0 ? '' : lower[idx - 1];
    const after = lower[idx + k.length] || '';
    const isWordChar = (ch) => Boolean(ch) && /[\p{L}\p{N}_]/u.test(ch);
    if (!isWordChar(before) && !isWordChar(after)) return k;
  }
  return null;
}

export function serializeNotificationPrefs(row, userId, orgId = 'org-ekotech') {
  if (!row) {
    return {
      user_id: userId,
      org_id: orgId,
      push_enabled: true,
      sound_enabled: true,
      desktop_enabled: true,
      dnd_enabled: false,
      dnd_start: '22:00',
      dnd_end: '07:00',
      mute_chat: false,
      mute_tasks: false,
      mute_calls: false,
      mute_mail: false,
      mute_approvals: false,
      mute_calendar: false,
      show_preview: true,
      keywords: [],
      updated_at: new Date().toISOString(),
    };
  }
  return {
    user_id: row.user_id,
    org_id: row.org_id || orgId,
    push_enabled: Boolean(row.push_enabled),
    sound_enabled: Boolean(row.sound_enabled),
    desktop_enabled: Boolean(row.desktop_enabled),
    dnd_enabled: Boolean(row.dnd_enabled),
    dnd_start: row.dnd_start || '22:00',
    dnd_end: row.dnd_end || '07:00',
    mute_chat: Boolean(row.mute_chat),
    mute_tasks: Boolean(row.mute_tasks),
    mute_calls: Boolean(row.mute_calls),
    mute_mail: Boolean(row.mute_mail),
    mute_approvals: Boolean(row.mute_approvals),
    mute_calendar: Boolean(row.mute_calendar),
    show_preview: row.show_preview === undefined || row.show_preview === null ? true : Boolean(row.show_preview),
    keywords: parseKeywords(row.keywords_json),
    updated_at: row.updated_at,
  };
}

export function getUserNotificationPrefs(db, userId) {
  const row = db.prepare('SELECT * FROM notification_preferences WHERE user_id = ?').get(userId);
  return serializeNotificationPrefs(row, userId);
}

export function updateUserNotificationPrefs(db, userId, orgId = 'org-ekotech', patch = {}) {
  const cur = getUserNotificationPrefs(db, userId);
  const next = {
    push_enabled: patch.push_enabled !== undefined ? Boolean(patch.push_enabled) : cur.push_enabled,
    sound_enabled: patch.sound_enabled !== undefined ? Boolean(patch.sound_enabled) : cur.sound_enabled,
    desktop_enabled: patch.desktop_enabled !== undefined ? Boolean(patch.desktop_enabled) : cur.desktop_enabled,
    dnd_enabled: patch.dnd_enabled !== undefined ? Boolean(patch.dnd_enabled) : cur.dnd_enabled,
    dnd_start: patch.dnd_start !== undefined ? normalizeHhmm(patch.dnd_start, cur.dnd_start) : cur.dnd_start,
    dnd_end: patch.dnd_end !== undefined ? normalizeHhmm(patch.dnd_end, cur.dnd_end) : cur.dnd_end,
    mute_chat: patch.mute_chat !== undefined ? Boolean(patch.mute_chat) : cur.mute_chat,
    mute_tasks: patch.mute_tasks !== undefined ? Boolean(patch.mute_tasks) : cur.mute_tasks,
    mute_calls: patch.mute_calls !== undefined ? Boolean(patch.mute_calls) : cur.mute_calls,
    mute_mail: patch.mute_mail !== undefined ? Boolean(patch.mute_mail) : cur.mute_mail,
    mute_approvals: patch.mute_approvals !== undefined ? Boolean(patch.mute_approvals) : cur.mute_approvals,
    mute_calendar: patch.mute_calendar !== undefined ? Boolean(patch.mute_calendar) : cur.mute_calendar,
    show_preview: patch.show_preview !== undefined ? Boolean(patch.show_preview) : cur.show_preview,
    keywords: patch.keywords !== undefined ? normalizeKeywords(patch.keywords) : cur.keywords,
  };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO notification_preferences
      (user_id, org_id, push_enabled, sound_enabled, desktop_enabled, dnd_enabled, dnd_start, dnd_end,
       mute_chat, mute_tasks, mute_calls, mute_mail, mute_approvals, mute_calendar, show_preview, keywords_json, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET
       org_id = excluded.org_id,
       push_enabled = excluded.push_enabled,
       sound_enabled = excluded.sound_enabled,
       desktop_enabled = excluded.desktop_enabled,
       dnd_enabled = excluded.dnd_enabled,
       dnd_start = excluded.dnd_start,
       dnd_end = excluded.dnd_end,
       mute_chat = excluded.mute_chat,
       mute_tasks = excluded.mute_tasks,
       mute_calls = excluded.mute_calls,
       mute_mail = excluded.mute_mail,
       mute_approvals = excluded.mute_approvals,
       mute_calendar = excluded.mute_calendar,
       show_preview = excluded.show_preview,
       keywords_json = excluded.keywords_json,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    orgId,
    next.push_enabled ? 1 : 0,
    next.sound_enabled ? 1 : 0,
    next.desktop_enabled ? 1 : 0,
    next.dnd_enabled ? 1 : 0,
    next.dnd_start,
    next.dnd_end,
    next.mute_chat ? 1 : 0,
    next.mute_tasks ? 1 : 0,
    next.mute_calls ? 1 : 0,
    next.mute_mail ? 1 : 0,
    next.mute_approvals ? 1 : 0,
    next.mute_calendar ? 1 : 0,
    next.show_preview ? 1 : 0,
    JSON.stringify(next.keywords || []),
    now,
  );
  return getUserNotificationPrefs(db, userId);
}

export function isDndActive(prefs, nowDate = new Date()) {
  if (!prefs?.dnd_enabled) return false;
  const { mins } = toVnDateParts(nowDate.toISOString());
  const startMins = parseHhmmToMins(prefs.dnd_start, 22 * 60);
  const endMins = parseHhmmToMins(prefs.dnd_end, 7 * 60);
  if (startMins === endMins) return true;
  if (startMins < endMins) {
    return mins >= startMins && mins < endMins;
  }
  // Overnight range e.g. 22:00 -> 07:00
  return mins >= startMins || mins < endMins;
}

export function isCategoryMuted(prefs, type) {
  if (!prefs) return false;
  switch (type) {
    case 'chat':
    case 'mention':
      return Boolean(prefs.mute_chat);
    case 'task':
    case 'task_overdue':
    case 'task_due_soon':
      return Boolean(prefs.mute_tasks);
    case 'call':
      return Boolean(prefs.mute_calls);
    case 'mail':
      return Boolean(prefs.mute_mail);
    case 'approval':
      return Boolean(prefs.mute_approvals);
    case 'calendar':
      return Boolean(prefs.mute_calendar);
    default:
      return false;
  }
}

const HIDDEN_PREVIEW = {
  vi: { title: 'EkoFlow', body: 'Bạn có thông báo mới' },
  en: { title: 'EkoFlow', body: 'You have a new notification' },
  zh: { title: 'EkoFlow', body: '你有一条新通知' },
};

// With previews off, a phone's lock screen shows only that something arrived, not who or what.
export function buildPushPayload(db, userId, notification = {}, prefs = getUserNotificationPrefs(db, userId)) {
  const locale = notification?.locale || getUserLocale(db, userId);
  const hidden = prefs?.show_preview === false ? HIDDEN_PREVIEW[locale] || HIDDEN_PREVIEW.vi : null;
  const baseTitle = notification?.title || tServer(locale, 'push.defaultTitle');
  const title = notification?.urgent ? tServer(locale, 'push.urgentPrefix', { title: baseTitle }) : baseTitle;
  const body = notification?.body || tServer(locale, 'push.defaultBody');
  return {
    notification_id: notification?.id || null,
    type: notification?.type || 'info',
    locale,
    title: hidden ? hidden.title : title,
    body: hidden ? hidden.body : body,
    target_tab: notification?.target_tab || 'home',
    target_id: notification?.target_id || null,
    urgent: Boolean(notification?.urgent),
    created_at: notification?.created_at || new Date().toISOString(),
  };
}

export async function dispatchWebPush(db, userId, notification) {
  try {
    if (!db || !userId || !notification) return { sent: 0, skipped: 'invalid' };
    // Most people have no phone or browser registered for push: stop before any other lookup.
    const hasSub = db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? LIMIT 1').get(userId);
    if (!hasSub) return { sent: 0, skipped: 'no_subscriptions' };
    const prefs = getUserNotificationPrefs(db, userId);
    if (!prefs.push_enabled) return { sent: 0, skipped: 'push_disabled' };
    if (isCategoryMuted(prefs, notification.type)) return { sent: 0, skipped: 'category_muted' };
    const userDndRow = db.prepare('SELECT dnd_until FROM users WHERE id = ?').get(userId);
    const timedDndActive = Boolean(userDndRow?.dnd_until && new Date(userDndRow.dnd_until).getTime() > Date.now());
    if ((isDndActive(prefs) || timedDndActive) && !(notification.urgent && !prefs.mute_calls)) {
      return { sent: 0, skipped: 'dnd_active' };
    }

    const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
    if (!subs.length) return { sent: 0, skipped: 'no_subscriptions' };

    ensureVapidKeys(db);
    const payload = JSON.stringify(buildPushPayload(db, userId, notification, prefs));

    let sent = 0;
    const now = new Date().toISOString();
    await Promise.all(
      subs.map(async (sub) => {
        try {
          const epCheck = checkOutboundUrl(sub.endpoint);
          if (!epCheck.ok || (!privateWebhooksAllowed() && !epCheck.url.startsWith('https://'))) {
            return;
          }
          const hostCheck = await assertPublicHostAsync(new URL(epCheck.url).hostname);
          if (!hostCheck.ok) return;
          await sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payload,
            { TTL: notification.urgent ? 60 : 86400 },
          );
          db.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?').run(now, sub.id);
          sent += 1;
        } catch (err) {
          const code = err?.statusCode;
          if (code === 404 || code === 410) {
            db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
          }
        }
      }),
    );
    return { sent };
  } catch {
    return { sent: 0, skipped: 'error' };
  }
}

export function runNotificationSchedulerTick(db, broadcast, createNotification, nowDate = new Date()) {
  if (!db || !createNotification) return { overdue_notified: 0, due_soon_notified: 0, calendar_notified: 0 };
  const { workDate: todayVn, mins: nowMin } = toVnDateParts(nowDate.toISOString());

  let overdue_notified = 0;
  let due_soon_notified = 0;
  let calendar_notified = 0;

  // 1. Overdue tasks (due_date < todayVn and status != 'done')
  const overdueTasks = db
    .prepare(
      `SELECT t.* FROM tasks t
       JOIN users u ON u.id = t.assignee_id
       WHERE t.status != 'done'
         AND t.due_date IS NOT NULL
         AND trim(t.due_date) != ''
         AND substr(t.due_date, 1, 10) < ?
         AND t.assignee_id IS NOT NULL
         AND u.active != 0
         AND u.id != 'u-ekobot'`,
    )
    .all(todayVn);

  for (const t of overdueTasks) {
    const dueLabel = String(t.due_date || '').slice(0, 10);
    const created = createNotification(db, broadcast, {
      user_id: t.assignee_id,
      org_id: t.org_id || 'org-ekotech',
      type: 'task_overdue',
      title_key: 'notifications.taskOverdueTitle',
      title_params: { title: t.title },
      body_key: 'notifications.taskOverdueBody',
      body_params: { dueDate: dueLabel },
      target_tab: 'tasks',
      target_id: t.id,
      urgent: true,
      dedup_key: `task_overdue:${t.id}:${t.assignee_id}:${todayVn}`,
    });
    if (created) overdue_notified += 1;

    if (t.priority === 'high' || t.priority === 'urgent') {
      const managers = db
        .prepare(
          "SELECT id FROM users WHERE COALESCE(active_org_id, 'org-ekotech') = ? AND role_key IN ('admin', 'manager') AND active != 0 AND id != ?",
        )
        .all(t.org_id || 'org-ekotech', t.assignee_id);
      for (const mgr of managers) {
        const mgrNotif = createNotification(db, broadcast, {
          user_id: mgr.id,
          org_id: t.org_id || 'org-ekotech',
          type: 'task_overdue',
          title_key: 'notifications.taskOverdueMgrTitle',
          title_params: { title: t.title },
          body_key: 'notifications.taskOverdueMgrBody',
          body_params: { dueDate: dueLabel },
          target_tab: 'tasks',
          target_id: t.id,
          urgent: true,
          dedup_key: `task_overdue_mgr:${t.id}:${mgr.id}:${todayVn}`,
        });
        if (mgrNotif) overdue_notified += 1;
      }
    }
  }

  // 2. Due today tasks
  const dueTodayTasks = db
    .prepare(
      `SELECT t.* FROM tasks t
       JOIN users u ON u.id = t.assignee_id
       WHERE t.status != 'done'
         AND t.due_date IS NOT NULL
         AND substr(t.due_date, 1, 10) = ?
         AND t.assignee_id IS NOT NULL
         AND u.active != 0
         AND u.id != 'u-ekobot'`,
    )
    .all(todayVn);

  for (const t of dueTodayTasks) {
    const created = createNotification(db, broadcast, {
      user_id: t.assignee_id,
      org_id: t.org_id || 'org-ekotech',
      type: 'task_due_soon',
      title_key: 'notifications.taskDueTodayTitle',
      title_params: { title: t.title },
      body_key: 'notifications.taskDueTodayBody',
      body_params: { dueDate: todayVn },
      target_tab: 'tasks',
      target_id: t.id,
      dedup_key: `task_due_today:${t.id}:${t.assignee_id}:${todayVn}`,
    });
    if (created) due_soon_notified += 1;
  }

  // 3. Calendar meetings & multi-reminder triggers (supports RRULE, overnight & 5/15/30/1440m reminders)
  const nowMs = nowDate.getTime();
  const upcomingOccurrences = expandEventsInRange(db, {
    orgId: null,
    rangeStartMs: nowMs,
    rangeEndMs: nowMs + 25 * 3600_000,
  });

  for (const ev of upcomingOccurrences) {
    const occStartMs = Date.parse(ev.start_at);
    if (!Number.isFinite(occStartMs) || occStartMs < nowMs) continue;
    const diffMins = Math.round((occStartMs - nowMs) / 60_000);
    const reminders = normalizeReminders(ev.reminders);
    if (reminders.length === 0) continue;

    const triggeredRem = reminders.find((remMin) => {
      if (remMin === 0) return diffMins <= 1;
      if (remMin <= 60) return diffMins >= 0 && diffMins <= remMin;
      // For long reminders (e.g. 1 day = 1440m), fire inside [remMin - 20, remMin]
      return diffMins <= remMin && diffMins >= Math.max(0, remMin - 20);
    });
    if (triggeredRem === undefined) continue;

    const attendees = Array.isArray(ev.attendees) ? ev.attendees : parseJson(ev.attendees_json, []);
    const eventKeyId = ev.master_id || ev.id;
    const declinedSet = new Set(
      db
        .prepare("SELECT user_id FROM calendar_rsvps WHERE event_id = ? AND status = 'declined'")
        .all(eventKeyId)
        .map((r) => r.user_id),
    );
    const targets = new Set(
      [...(Array.isArray(attendees) ? attendees : []), ev.creator_id].filter(
        (u) => u && u !== 'u-ekobot' && !declinedSet.has(u),
      ),
    );
    for (const uid of targets) {
      const recLocale = getUserLocale(db, uid);
      const whenText =
        diffMins === 0
          ? tServer(recLocale, 'notifications.calendarWhenNow')
          : diffMins >= 1400
          ? tServer(recLocale, 'notifications.calendarWhenHours', {
              hours: Math.round(diffMins / 60),
              date: ev.event_date,
              time: ev.start_time,
            })
          : tServer(recLocale, 'notifications.calendarWhenMinutes', {
              minutes: diffMins,
              time: ev.start_time,
            });
      const created = createNotification(db, broadcast, {
        user_id: uid,
        org_id: ev.org_id || 'org-ekotech',
        type: 'calendar',
        title_key: 'notifications.calendarReminderTitle',
        title_params: { when: whenText, title: ev.title },
        body_key: ev.room_or_link ? 'notifications.calendarReminderLocationBody' : 'notifications.calendarReminderDefaultBody',
        body_params: ev.room_or_link ? { location: ev.room_or_link } : {},
        target_tab: 'calendar',
        target_id: eventKeyId,
        urgent: triggeredRem <= 30,
        dedup_key: `cal_rem:${eventKeyId}:${ev.start_at}:${triggeredRem}:${uid}`,
      });
      if (created) calendar_notified += 1;
    }
  }

  // 4. Prune dedup records older than 7 days
  try {
    const cutoffIso = new Date(Date.now() - 7 * 86400_000).toISOString();
    db.prepare('DELETE FROM notification_dedup WHERE created_at < ?').run(cutoffIso);
  } catch {}

  return { overdue_notified, due_soon_notified, calendar_notified };
}

export function startNotificationScheduler(db, broadcast, createNotification) {
  if (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1') return null;
  try {
    ensureVapidKeys(db);
  } catch {}

  const runSafe = () => {
    try {
      runNotificationSchedulerTick(db, broadcast, createNotification);
    } catch {}
  };

  // Run first check shortly after startup, then every 60s
  const bootTimer = setTimeout(runSafe, 4000);
  bootTimer.unref?.();
  const timer = setInterval(runSafe, 60_000);
  timer.unref?.();
  return timer;
}

export function registerPushSubscription(db, { userId, orgId = 'org-ekotech', endpoint, p256dh, auth, userAgent = '', deviceLabel = '' }) {
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanEndpoint || !p256dh || !auth) return null;
  const now = new Date().toISOString();
  const id = `psub-${uuid().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO push_subscriptions (id, org_id, user_id, endpoint, p256dh, auth, user_agent, device_label, created_at, last_used_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET
       org_id = excluded.org_id,
       user_id = excluded.user_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       user_agent = excluded.user_agent,
       device_label = excluded.device_label,
       last_used_at = excluded.last_used_at`,
  ).run(id, orgId, userId, cleanEndpoint, String(p256dh), String(auth), String(userAgent).slice(0, 220), String(deviceLabel).slice(0, 80), now, now);

  return db.prepare('SELECT id, org_id, user_id, endpoint, device_label, created_at, last_used_at FROM push_subscriptions WHERE endpoint = ?').get(cleanEndpoint);
}
