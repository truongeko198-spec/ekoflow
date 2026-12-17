/**
 * Telegram-style chat rows: date chip, unread seam, same-author clusters.
 * Pure data — the view can adopt it without a new server or a paid API.
 */
import i18next from 'i18next';
import viChatExtra from '../locales/vi/chatExtra.json' with { type: 'json' };
import enChatExtra from '../locales/en/chatExtra.json' with { type: 'json' };
import zhChatExtra from '../locales/zh/chatExtra.json' with { type: 'json' };
import { addCalendarDays, vnDayKey } from './vnCalendar.ts';

export type TimelineMessage = {
  id: string;
  sender_id: string;
  created_at: string;
  /** Reply or system row: do not glue this bubble to the one above. */
  breakBefore?: boolean;
  /** Server unread count ignores system and recalled rows. Default true. */
  countsAsUnread?: boolean;
};

export type ClusterPos = 'single' | 'start' | 'middle' | 'end';

export type TimelineRow =
  | { kind: 'date'; id: string; dayKey: string; label: string }
  | { kind: 'unread'; id: string }
  | {
      kind: 'message';
      id: string;
      message: TimelineMessage;
      cluster: ClusterPos;
      showAvatar: boolean;
    };

const CLUSTER_MS = 5 * 60 * 1000;

const FALLBACK_TIMELINE = {
  vi: viChatExtra.timeline,
  en: enChatExtra.timeline,
  zh: zhChatExtra.timeline,
} as const;

function dateLabel(dayKey: string, now: Date, locale: string): string {
  const lng = locale === 'en' || locale === 'zh' ? locale : 'vi';
  const today = vnDayKey(now);
  if (dayKey === today) {
    return i18next.isInitialized
      ? i18next.t('chatExtra:timeline.today', { lng })
      : FALLBACK_TIMELINE[lng].today;
  }
  if (dayKey === addCalendarDays(today, -1)) {
    return i18next.isInitialized
      ? i18next.t('chatExtra:timeline.yesterday', { lng })
      : FALLBACK_TIMELINE[lng].yesterday;
  }
  const [y, m, d] = dayKey.split('-');
  if (lng === 'en') return `${m}/${d}/${y}`;
  if (lng === 'zh') return `${y}年${Number(m)}月${Number(d)}日`;
  return `${d}/${m}/${y}`;
}

function clusterOf(hasPrev: boolean, hasNext: boolean): ClusterPos {
  if (hasPrev && hasNext) return 'middle';
  if (hasPrev) return 'end';
  if (hasNext) return 'start';
  return 'single';
}

export function buildChatTimeline(
  messages: TimelineMessage[],
  opts: { now?: Date; locale?: string; lastReadAt?: string | null } = {},
): TimelineRow[] {
  const now = opts.now ?? new Date();
  const locale = (opts.locale || 'vi').slice(0, 2);
  const lastReadMs = opts.lastReadAt ? Date.parse(opts.lastReadAt) : NaN;
  const sorted = messages
    .filter((m) => m && m.id && Number.isFinite(Date.parse(m.created_at)))
    .slice()
    .sort((a, b) => {
      const d = Date.parse(a.created_at) - Date.parse(b.created_at);
      return d !== 0 ? d : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const rows: TimelineRow[] = [];
  let prevDay = '';
  let unreadPlaced = false;

  for (const message of sorted) {
    const at = Date.parse(message.created_at);
    const dayKey = vnDayKey(new Date(at));
    if (dayKey !== prevDay) {
      rows.push({
        kind: 'date',
        id: `date:${dayKey}`,
        dayKey,
        label: dateLabel(dayKey, now, locale),
      });
      prevDay = dayKey;
    }
    if (!unreadPlaced && Number.isFinite(lastReadMs) && at > lastReadMs) {
      rows.push({ kind: 'unread', id: 'unread' });
      unreadPlaced = true;
    }
    rows.push({
      kind: 'message',
      id: message.id,
      message,
      cluster: 'single',
      showAvatar: true,
    });
  }

  const msgRows = rows.filter((r): r is Extract<TimelineRow, { kind: 'message' }> => r.kind === 'message');
  msgRows.forEach((row, i) => {
    const prev = msgRows[i - 1];
    const next = msgRows[i + 1];
    const continues = (other: typeof row | undefined, dir: -1 | 1) => {
      if (!other || other.message.sender_id !== row.message.sender_id) return false;
      if (dir > 0 && other.message.breakBefore) return false;
      if (dir < 0 && row.message.breakBefore) return false;
      const gap = Date.parse(other.message.created_at) - Date.parse(row.message.created_at);
      if (Math.abs(gap) > CLUSTER_MS) return false;
      if (vnDayKey(new Date(other.message.created_at)) !== vnDayKey(new Date(row.message.created_at))) return false;
      const from = dir < 0 ? rows.indexOf(other) : rows.indexOf(row);
      const to = dir < 0 ? rows.indexOf(row) : rows.indexOf(other);
      for (let k = from + 1; k < to; k += 1) {
        if (rows[k].kind !== 'message') return false;
      }
      return true;
    };
    const hasPrev = continues(prev, -1);
    const hasNext = continues(next, 1);
    row.cluster = clusterOf(hasPrev, hasNext);
    row.showAvatar = !hasPrev;
  });

  return rows;
}

export type StreamDecor = {
  showAvatar: boolean;
  dateLabel: string | null;
  unreadBefore: boolean;
};

/** Map each message id to the chips and cluster flags the stream should paint. */
export function decorateChatStream(
  messages: TimelineMessage[],
  opts: {
    now?: Date;
    locale?: string;
    unreadCount?: number;
    lastReadAt?: string | null;
    selfId?: string;
  } = {},
): Map<string, StreamDecor> {
  let lastReadAt: string | null = null;
  const unread = opts.unreadCount || 0;
  const selfId = opts.selfId || '';
  const ordered = messages
    .filter((m) => m && m.id && Number.isFinite(Date.parse(m.created_at)))
    .slice()
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
  const cursor = opts.lastReadAt && Number.isFinite(Date.parse(opts.lastReadAt)) ? opts.lastReadAt : null;
  if (cursor) {
    lastReadAt = cursor;
  } else if (unread > 0 && ordered.length) {
    let left = unread;
    for (let i = ordered.length - 1; i >= 0 && left > 0; i -= 1) {
      if (ordered[i].countsAsUnread === false) continue;
      if (ordered[i].sender_id === selfId) continue;
      left -= 1;
      if (left === 0) {
        const at = Date.parse(ordered[i].created_at);
        lastReadAt = new Date(at - 1).toISOString();
      }
    }
    if (left > 0) {
      const at = Date.parse(ordered[0].created_at);
      if (Number.isFinite(at)) lastReadAt = new Date(at - 1).toISOString();
    }
  }

  const rows = buildChatTimeline(ordered, {
    now: opts.now,
    locale: opts.locale,
    lastReadAt,
  });
  const map = new Map<string, StreamDecor>();
  let pendingDate: string | null = null;
  let pendingUnread = false;
  for (const row of rows) {
    if (row.kind === 'date') pendingDate = row.label;
    else if (row.kind === 'unread') pendingUnread = true;
    else {
      map.set(row.id, {
        showAvatar: row.showAvatar,
        dateLabel: pendingDate,
        unreadBefore: pendingUnread,
      });
      pendingDate = null;
      pendingUnread = false;
    }
  }
  return map;
}
