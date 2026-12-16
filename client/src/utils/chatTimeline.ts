/**
 * Telegram-style chat rows: date chip, unread seam, same-author clusters.
 * Pure data — the view can adopt it without a new server or a paid API.
 */
import { addCalendarDays, vnDayKey } from './vnCalendar.ts';

export type TimelineMessage = {
  id: string;
  sender_id: string;
  created_at: string;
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

const DATE_LABEL: Record<string, { today: string; yesterday: string }> = {
  vi: { today: 'Hôm nay', yesterday: 'Hôm qua' },
  en: { today: 'Today', yesterday: 'Yesterday' },
  zh: { today: '今天', yesterday: '昨天' },
};

function dateLabel(dayKey: string, now: Date, locale: string): string {
  const pack = DATE_LABEL[locale] || DATE_LABEL.vi;
  const today = vnDayKey(now);
  if (dayKey === today) return pack.today;
  if (dayKey === addCalendarDays(today, -1)) return pack.yesterday;
  const [y, m, d] = dayKey.split('-');
  if (locale === 'en') return `${m}/${d}/${y}`;
  if (locale === 'zh') return `${y}年${Number(m)}月${Number(d)}日`;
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
