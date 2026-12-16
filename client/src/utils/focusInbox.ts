/**
 * One "what needs me" list from tasks, approvals and mentions already on the client.
 * No extra server, no AI. Ranking is fixed so a free SQLite host stays enough.
 */
import { vnDayDiff, vnDayKey } from './vnCalendar.ts';

export type FocusTask = {
  id: string;
  title: string;
  status: string;
  assignee_id?: string | null;
  due_at?: string | null;
  priority?: string | null;
  /** Caller already decided this task belongs to the user (assignee or follower). */
  mine?: boolean;
};

export type FocusApproval = {
  id: string;
  title: string;
  status: string;
  waiting_user_id?: string | null;
  created_at: string;
};

export type FocusMention = {
  id: string;
  title: string;
  unread: boolean;
  created_at: string;
};

export type FocusReason = 'overdue' | 'approval' | 'due_today' | 'mention' | 'due_soon' | 'unscheduled' | 'later';

export type FocusItem = {
  id: string;
  kind: 'task' | 'approval' | 'mention';
  source_id: string;
  title: string;
  score: number;
  reason: FocusReason;
};

export type FocusOpenTarget = {
  target_tab: 'tasks' | 'approvals' | 'chat';
  target_type: 'task' | 'approval' | 'message';
  target_id: string;
  channel_id?: string;
};

/** Payload for the existing ekoflow:open-notification listener. Opens the row, not just the tab. */
export function focusOpenTarget(item: Pick<FocusItem, 'kind' | 'source_id'>): FocusOpenTarget {
  if (item.kind === 'mention') {
    return {
      target_tab: 'chat',
      target_type: 'message',
      target_id: item.source_id,
      channel_id: item.source_id,
    };
  }
  if (item.kind === 'approval') {
    return { target_tab: 'approvals', target_type: 'approval', target_id: item.source_id };
  }
  return { target_tab: 'tasks', target_type: 'task', target_id: item.source_id };
}

const CLOSED_TASK = new Set(['done', 'completed', 'cancelled', 'canceled']);
const CLOSED_APPROVAL = new Set(['approved', 'rejected', 'withdrawn', 'cancelled', 'canceled']);

function priorityBoost(priority?: string | null): number {
  if (priority === 'urgent') return 8;
  if (priority === 'high') return 4;
  return 0;
}

export function buildFocusInbox(
  input: { tasks?: FocusTask[]; approvals?: FocusApproval[]; mentions?: FocusMention[] },
  opts: { userId: string; now?: Date; limit?: number },
): FocusItem[] {
  const now = opts.now ?? new Date();
  const today = vnDayKey(now);
  const items: FocusItem[] = [];

  for (const task of input.tasks || []) {
    if (!(task.mine || (task.assignee_id && task.assignee_id === opts.userId))) continue;
    if (CLOSED_TASK.has(String(task.status || '').toLowerCase())) continue;
    const boost = priorityBoost(task.priority);
    if (!task.due_at || !Number.isFinite(Date.parse(task.due_at))) {
      items.push({
        id: `task:${task.id}`,
        kind: 'task',
        source_id: task.id,
        title: task.title,
        score: 28 + boost,
        reason: 'unscheduled',
      });
      continue;
    }
    const dueKey = vnDayKey(new Date(task.due_at));
    const delta = vnDayDiff(today, dueKey);
    if (delta < 0) {
      items.push({
        id: `task:${task.id}`,
        kind: 'task',
        source_id: task.id,
        title: task.title,
        score: 100 + boost + Math.min(20, -delta),
        reason: 'overdue',
      });
    } else if (delta === 0) {
      items.push({
        id: `task:${task.id}`,
        kind: 'task',
        source_id: task.id,
        title: task.title,
        score: 74 + boost,
        reason: 'due_today',
      });
    } else if (delta <= 7) {
      items.push({
        id: `task:${task.id}`,
        kind: 'task',
        source_id: task.id,
        title: task.title,
        score: 42 + boost + (7 - delta),
        reason: 'due_soon',
      });
    } else {
      items.push({
        id: `task:${task.id}`,
        kind: 'task',
        source_id: task.id,
        title: task.title,
        score: 16 + boost,
        reason: 'later',
      });
    }
  }

  for (const approval of input.approvals || []) {
    if (approval.waiting_user_id !== opts.userId) continue;
    if (CLOSED_APPROVAL.has(String(approval.status || '').toLowerCase())) continue;
    const ageDays = Number.isFinite(Date.parse(approval.created_at))
      ? Math.max(0, vnDayDiff(vnDayKey(new Date(approval.created_at)), today))
      : 0;
    items.push({
      id: `approval:${approval.id}`,
      kind: 'approval',
      source_id: approval.id,
      title: approval.title,
      score: 92 + Math.min(10, ageDays),
      reason: 'approval',
    });
  }

  for (const mention of input.mentions || []) {
    if (!mention.unread) continue;
    const ageDays = Number.isFinite(Date.parse(mention.created_at))
      ? Math.max(0, vnDayDiff(vnDayKey(new Date(mention.created_at)), today))
      : 0;
    items.push({
      id: `mention:${mention.id}`,
      kind: 'mention',
      source_id: mention.id,
      title: mention.title,
      score: Math.max(40, 64 - ageDays * 4),
      reason: 'mention',
    });
  }

  items.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return items.slice(0, opts.limit ?? 12);
}

export const FOCUS_FILTERS = ['all', 'overdue', 'approval', 'due_today', 'mention', 'due_soon', 'unscheduled', 'later'] as const;
export type FocusFilter = (typeof FOCUS_FILTERS)[number];

export function filterFocusItems(items: FocusItem[], filter: FocusFilter): FocusItem[] {
  if (filter === 'all') return items;
  return items.filter((item) => item.reason === filter);
}

export const FOCUS_SECTION_ORDER: FocusReason[] = ['overdue', 'approval', 'due_today', 'mention', 'due_soon', 'unscheduled', 'later'];

const TRIAGE_REASONS = new Set<FocusReason>(['overdue', 'approval', 'due_today', 'mention', 'due_soon']);

/** Home desk stays a short triage list. The week planner still shows the rest. */
export function triageFocusItems(items: FocusItem[]): FocusItem[] {
  return items.filter((item) => TRIAGE_REASONS.has(item.reason));
}

export function groupFocusItems(items: FocusItem[]): { reason: FocusReason; items: FocusItem[] }[] {
  return FOCUS_SECTION_ORDER.map((reason) => ({
    reason,
    items: items.filter((item) => item.reason === reason),
  })).filter((group) => group.items.length > 0);
}
