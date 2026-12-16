import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { api } from '../api';
import { vnDayKey } from '../utils/vnCalendar';
import { focusOpenTarget } from '../utils/focusInbox';
import { isMyTask, isOnlyFollowing } from '../utils/myWork';
import {
  coversDay,
  eventBlock,
  hourAtOffset,
  placeTasks,
  slotPatch,
  taskDay,
  weekDays,
  weekStartMonday,
  WORKDAY_HOUR_PX,
  WORKDAY_HOURS,
  type DaySlot,
} from '../workday/model';
import type { ApprovalItem, Channel, TaskItem, User } from '../types';

type WorkdayViewProps = {
  currentUser: User | null;
  tasks: TaskItem[];
  approvals: ApprovalItem[];
  channels: Channel[];
  canDecideApproval: boolean;
  onDecideApproval: (id: string, status: 'approved' | 'rejected', comment?: string) => Promise<void>;
  onOpenChannel: (channelId: string) => void;
  onNavigateTab: (tab: 'tasks' | 'calendar' | 'approvals' | 'chat') => void;
  onShowOverview: () => void;
};

type Draft = {
  title: string;
  description: string;
  status: TaskItem['status'];
  priority: TaskItem['priority'];
  due_date: string;
  due_time: string;
};

const STATUSES: TaskItem['status'][] = ['todo', 'in_progress', 'review', 'done'];
const PRIORITIES: TaskItem['priority'][] = ['urgent', 'high', 'medium', 'low'];

type WeekEvent = {
  id: string;
  title: string;
  event_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  all_day?: boolean;
  occurrence_id?: string | null;
};

function sameField(key: string, server: unknown, local: unknown): boolean {
  if (key === 'due_date') return taskDay(server as string | null) === taskDay(local as string | null);
  if (key === 'due_time') {
    const clock = (value: unknown) => /^(\d{2}):(\d{2})/.exec(String(value || ''))?.slice(1, 3).join(':') || '';
    return clock(server) === clock(local);
  }
  return server === local;
}

function draftFrom(task: TaskItem): Draft {
  return {
    title: task.title || '',
    description: task.description || '',
    status: task.status,
    priority: task.priority,
    due_date: taskDay(task.due_date) || '',
    due_time: task.due_time && /^\d{2}:\d{2}/.test(task.due_time) ? task.due_time.slice(0, 5) : '',
  };
}

export const WorkdayView: React.FC<WorkdayViewProps> = ({
  currentUser,
  tasks,
  approvals,
  channels,
  canDecideApproval,
  onDecideApproval,
  onOpenChannel,
  onNavigateTab,
  onShowOverview,
}) => {
  const { t, i18n } = useTranslation('common');
  const today = vnDayKey(new Date());
  const [anchor, setAnchor] = useState(today);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Partial<TaskItem>>>({});
  const [events, setEvents] = useState<WeekEvent[]>([]);
  const [comments, setComments] = useState<{ id: string; author_name?: string; content: string; created_at?: string }[]>([]);
  const [commentText, setCommentText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const monday = weekStartMonday(anchor);
  const days = useMemo(() => weekDays(monday), [monday]);

  const merged = useMemo(
    () => tasks.map((task) => (overrides[task.id] ? { ...task, ...overrides[task.id] } : task)),
    [tasks, overrides],
  );
  const myTasks = useMemo(
    () => (currentUser ? merged.filter((task) => isMyTask(task, currentUser.id)) : []),
    [merged, currentUser],
  );

  useEffect(() => {
    setOverrides((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, patch] of Object.entries(prev)) {
        const task = tasks.find((item) => item.id === id);
        if (!task) continue;
        const caughtUp = (Object.keys(patch) as (keyof TaskItem)[]).every((key) =>
          sameField(String(key), task[key], patch[key]),
        );
        if (caughtUp) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [tasks]);
  const placed = useMemo(() => placeTasks(myTasks, days), [myTasks, days]);
  const selected = myTasks.find((task) => task.id === selectedId) || null;

  const pending = useMemo(
    () =>
      approvals.filter(
        (item) =>
          item.status === 'pending' &&
          (item.can_decide ?? (canDecideApproval && item.requester_id !== currentUser?.id)),
      ),
    [approvals, canDecideApproval, currentUser?.id],
  );
  const mentions = useMemo(
    () => channels.filter((ch) => (ch.mention_count || 0) > 0 || (ch.unread_count || 0) > 0).slice(0, 8),
    [channels],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .getCalendar({ from: days[0], to: days[6] })
      .then((res) => {
        if (!cancelled) setEvents(Array.isArray(res?.events) ? res.events : []);
      })
      .catch(() => {
        if (!cancelled) setEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [days]);

  useEffect(() => {
    if (!selected) {
      setDraft(null);
      setComments([]);
      return;
    }
    setDraft(draftFrom(selected));
    let cancelled = false;
    api
      .getTaskDetails(selected.id)
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res?.comments) ? res.comments : [];
        setComments(
          rows.map((row: any) => ({
            id: String(row.id),
            author_name: row.author_name || row.user_name || '',
            content: String(row.content || ''),
            created_at: row.created_at,
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setComments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selected?.id]);

  async function patch(id: string, body: Partial<TaskItem>) {
    let prior: Partial<TaskItem> | undefined;
    setOverrides((prev) => {
      prior = prev[id];
      return { ...prev, [id]: { ...prev[id], ...body } };
    });
    setError(null);
    try {
      await api.patchTask(id, body);
    } catch (err: any) {
      setOverrides((prev) => {
        const cur = { ...(prev[id] || {}) };
        for (const key of Object.keys(body) as (keyof TaskItem)[]) {
          if (prior && key in prior) cur[key] = prior[key] as never;
          else delete cur[key];
        }
        const next = { ...prev };
        if (Object.keys(cur).length === 0) delete next[id];
        else next[id] = cur;
        return next;
      });
      setError(err?.message || t('workday.errorPatch'));
    }
  }

  function openEvent(ev: WeekEvent) {
    window.dispatchEvent(
      new CustomEvent('ekoflow:open-notification', {
        detail: { target_tab: 'calendar', target_type: 'event', target_id: ev.occurrence_id || ev.id },
      }),
    );
  }

  function openApproval(id: string) {
    window.dispatchEvent(
      new CustomEvent('ekoflow:open-notification', {
        detail: focusOpenTarget({ kind: 'approval', source_id: id }),
      }),
    );
  }

  async function decide(id: string, status: 'approved' | 'rejected', comment?: string) {
    if (decidingId) return;
    setDecidingId(id);
    try {
      await onDecideApproval(id, status, comment);
      setRejectId(null);
      setRejectReason('');
    } finally {
      setDecidingId(null);
    }
  }

  function onDropSlot(event: React.DragEvent, slot: DaySlot) {
    event.preventDefault();
    const id = event.dataTransfer.getData('text/task-id') || event.dataTransfer.getData('text/plain');
    if (!id) return;
    const task = merged.find((item) => item.id === id);
    if (task && currentUser && isOnlyFollowing(task, currentUser.id)) return;
    const body = slotPatch(slot, task?.due_time);
    void patch(id, body as Partial<TaskItem>);
    setSelectedId(id);
    setDraft((prev) =>
      prev && selectedId === id
        ? { ...prev, due_date: body.due_date || '', due_time: body.due_time || '' }
        : prev,
    );
  }

  async function saveDraft() {
    if (!selected || !draft || busy) return;
    setBusy(true);
    try {
      await patch(selected.id, {
        title: draft.title.trim() || selected.title,
        description: draft.description,
        status: draft.status,
        priority: draft.priority,
        ...(currentUser && isOnlyFollowing(selected, currentUser.id)
          ? {}
          : {
              due_date: (draft.due_date || '').slice(0, 10) || null,
              due_time: /^\d{2}:\d{2}/.test(draft.due_time || '') ? draft.due_time.slice(0, 5) : null,
            }),
      } as Partial<TaskItem>);
    } finally {
      setBusy(false);
    }
  }

  async function sendComment() {
    if (!selected || !commentText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await api.addTaskComment(selected.id, commentText.trim());
      const row = res?.comment;
      if (row) {
        setComments((prev) => [
          ...prev,
          { id: String(row.id), author_name: row.author_name || currentUser?.name || '', content: row.content, created_at: row.created_at },
        ]);
      }
      setCommentText('');
    } catch (err: any) {
      setError(err?.message || t('workday.errorPatch'));
    } finally {
      setBusy(false);
    }
  }

  const weekday = new Intl.DateTimeFormat(i18n.language || 'vi', { weekday: 'short', timeZone: 'Asia/Ho_Chi_Minh' });

  function chip(task: TaskItem, compact = false) {
    const followingOnly = Boolean(currentUser && isOnlyFollowing(task, currentUser.id));
    return (
      <button
        key={task.id}
        type="button"
        draggable={!followingOnly}
        onDragStart={(event) => {
          if (followingOnly) {
            event.preventDefault();
            return;
          }
          event.dataTransfer.setData('text/task-id', task.id);
          event.dataTransfer.setData('text/plain', task.id);
          event.dataTransfer.effectAllowed = 'move';
        }}
        onClick={() => setSelectedId(task.id)}
        className={`w-full text-left rounded-md px-1.5 py-1 cursor-grab border ${
          selectedId === task.id ? 'border-[#0052FF] bg-[#0052FF]/10' : 'border-transparent bg-[var(--bg-surface-1)]'
        }`}
      >
        <div className={`font-medium text-[var(--text-primary)] truncate ${compact ? 'text-[11px]' : 'text-xs'}`}>
          {compact && task.due_time ? <span className="tabular-nums text-[var(--text-muted)]">{task.due_time.slice(0, 5)} </span> : null}
          {task.title}
        </div>
        {currentUser && isOnlyFollowing(task, currentUser.id) && (
          <div className="text-[10px] text-[#0052FF]">{t('workday.following')}</div>
        )}
        {!compact && task.due_date && (
          <div className="text-[10px] tabular-nums text-[var(--text-muted)]">
            {task.due_date}
            {task.due_time ? ` ${task.due_time.slice(0, 5)}` : ''}
          </div>
        )}
      </button>
    );
  }

  return (
    <div className="h-full flex flex-col bg-[var(--bg-workspace)] text-[var(--text-primary)]">
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-1)]">
        <div>
          <h1 className="text-base font-bold">{t('workday.title')}</h1>
          <p className="text-[11px] text-[var(--text-muted)]">{t('workday.subtitle', { name: currentUser?.name || '' })}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setAnchor(today)} className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-[var(--border-hairline)] cursor-pointer">
            {t('workday.today')}
          </button>
          <button type="button" onClick={() => setAnchor(shift(monday, -7))} className="p-1.5 rounded-lg border border-[var(--border-hairline)] cursor-pointer" aria-label={t('workday.prev')}>
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button type="button" onClick={() => setAnchor(shift(monday, 7))} className="p-1.5 rounded-lg border border-[var(--border-hairline)] cursor-pointer" aria-label={t('workday.next')}>
            <ChevronRight className="w-4 h-4" />
          </button>
          <span className="text-xs tabular-nums px-1">{days[0]} → {days[6]}</span>
          <button type="button" onClick={onShowOverview} className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#0052FF] cursor-pointer">
            {t('workday.overview')}
          </button>
        </div>
      </header>

      {error && (
        <div className="px-4 py-2 text-xs bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]">{error}</div>
      )}

      <div className="flex-1 min-h-0 overflow-auto grid grid-cols-1 xl:grid-cols-[240px_minmax(0,1fr)_320px]">
        <aside className="border-r border-[var(--border-hairline)] overflow-y-auto p-3 space-y-4 bg-[var(--bg-surface-1)]">
          <section>
            <h2 className="text-[11px] font-bold uppercase tracking-wide text-[var(--text-muted)] mb-2">
              {t('workday.backlog')} · {placed.backlog.length}
            </h2>
            <div
              className="space-y-1 min-h-16 rounded-lg"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => onDropSlot(event, { day: '', hour: null, clear: true })}
            >
              {placed.backlog.length === 0 ? (
                <p className="text-[11px] text-[var(--text-muted)]">{t('workday.backlogEmpty')}</p>
              ) : (
                placed.backlog.map((task) => chip(task as TaskItem))
              )}
            </div>
          </section>
          <section>
            <h2 className="text-[11px] font-bold uppercase tracking-wide text-[var(--text-muted)] mb-2">
              {t('workday.approvals')} · {pending.length}
            </h2>
            <div className="space-y-2">
              {pending.slice(0, 6).map((item) => (
                <div key={item.id} className="rounded-lg border border-[var(--border-hairline)] p-2">
                  <button type="button" onClick={() => openApproval(item.id)} className="text-xs font-medium text-left hover:underline cursor-pointer">
                    {item.title}
                  </button>
                  <div className="mt-1.5 flex gap-1">
                    <button
                      type="button"
                      disabled={decidingId === item.id}
                      onClick={() => void decide(item.id, 'approved')}
                      className="px-2 py-1 rounded-md bg-[#0052FF] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {t('workday.approve')}
                    </button>
                    <button
                      type="button"
                      disabled={decidingId === item.id}
                      onClick={() => setRejectId(item.id)}
                      className="px-2 py-1 rounded-md border border-[var(--border-hairline)] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {t('workday.reject')}
                    </button>
                  </div>
                  {rejectId === item.id && (
                    <div className="mt-1.5 space-y-1">
                      <input
                        value={rejectReason}
                        onChange={(event) => setRejectReason(event.target.value)}
                        placeholder={t('workday.rejectHint')}
                        className="w-full rounded-md border border-[var(--border-hairline)] bg-transparent px-2 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={decidingId === item.id}
                        onClick={() => void decide(item.id, 'rejected', rejectReason)}
                        className="text-[11px] font-semibold text-[#F54A45] cursor-pointer disabled:opacity-50"
                      >
                        {t('workday.confirmReject')}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
          <section>
            <h2 className="text-[11px] font-bold uppercase tracking-wide text-[var(--text-muted)] mb-2">{t('workday.chats')}</h2>
            <div className="space-y-1">
              {mentions.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => {
                    onOpenChannel(ch.id);
                    onNavigateTab('chat');
                  }}
                  className="w-full flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-[var(--bg-surface-hover)] text-left cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                  <span className="text-xs truncate flex-1">{ch.name}</span>
                  <span className="text-[10px] tabular-nums text-[#F54A45]">{ch.unread_count || ch.mention_count}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>

        <div className="overflow-auto">
          <div className="min-w-[760px]">
            <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] sticky top-0 z-10 bg-[var(--bg-workspace)] border-b border-[var(--border-hairline)]">
              <div />
              {days.map((day) => (
                <div key={day} className={`px-1 py-2 text-center ${day === today ? 'text-[#0052FF]' : ''}`}>
                  <div className="text-[10px] uppercase">{weekday.format(new Date(`${day}T12:00:00+07:00`))}</div>
                  <div className="text-sm font-bold tabular-nums">{day.slice(8)}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-[var(--border-hairline)]">
              <div className="text-[10px] text-[var(--text-muted)] px-1 py-2">{t('workday.allDay')}</div>
              {days.map((day) => (
                <div
                  key={day}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => onDropSlot(event, { day, hour: null })}
                  className="min-h-14 p-1 space-y-1 border-l border-[var(--border-hairline)]"
                >
                  {(placed.allDay.get(day) || []).map((task) => chip(task as TaskItem, true))}
                  {events
                    .filter((ev) => coversDay(ev.event_date, ev.end_date, day) && (ev.all_day || (ev.end_date && ev.end_date.slice(0, 10) > ev.event_date.slice(0, 10)) || !eventBlock(ev.start_time, ev.end_time)))
                    .map((ev) => (
                      <button key={ev.occurrence_id || ev.id} type="button" onClick={() => openEvent(ev)} className="w-full text-left text-[11px] truncate px-1 py-0.5 rounded bg-amber-500/15 cursor-pointer">
                        {ev.title}
                      </button>
                    ))}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))]">
              <div className="relative border-r border-[var(--border-hairline)]" style={{ height: WORKDAY_HOURS.length * WORKDAY_HOUR_PX }}>
                {WORKDAY_HOURS.map((hour) => (
                  <div
                    key={hour}
                    className="absolute left-0 right-0 px-1 text-[10px] tabular-nums text-[var(--text-muted)]"
                    style={{ top: (hour - WORKDAY_HOURS[0]) * WORKDAY_HOUR_PX }}
                  >
                    {String(hour).padStart(2, '0')}:00
                  </div>
                ))}
              </div>
              {days.map((day) => (
                <div
                  key={day}
                  className={`relative border-l border-[var(--border-hairline)] ${day === today ? 'bg-[#0052FF]/5' : ''}`}
                  style={{ height: WORKDAY_HOURS.length * WORKDAY_HOUR_PX }}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    onDropSlot(event, { day, hour: hourAtOffset(event.clientY - rect.top) });
                  }}
                >
                  {WORKDAY_HOURS.map((hour) => (
                    <div
                      key={hour}
                      className="absolute inset-x-0 border-b border-[var(--border-hairline)] p-0.5 pointer-events-none"
                      style={{ top: (hour - WORKDAY_HOURS[0]) * WORKDAY_HOUR_PX, height: WORKDAY_HOUR_PX }}
                    >
                      <div className="pointer-events-auto relative z-30">
                        {(placed.cells.get(`${day}|${hour}`) || []).map((task) => chip(task as TaskItem, true))}
                      </div>
                    </div>
                  ))}
                  {events
                    .filter((ev) => {
                      const start = ev.event_date.slice(0, 10);
                      const multi = Boolean(ev.end_date && ev.end_date.slice(0, 10) > start);
                      return start === day && !ev.all_day && !multi;
                    })
                    .map((ev) => {
                      const box = eventBlock(ev.start_time, ev.end_time);
                      if (!box) return null;
                      const range = `${(ev.start_time || '').slice(0, 5)}–${(ev.end_time || '').slice(0, 5)}`;
                      return (
                        <div
                          key={ev.occurrence_id || `${ev.id}-${ev.event_date}`}
                          className="absolute z-20 left-0.5 right-0.5 overflow-hidden rounded bg-amber-500/20 px-1 text-[11px] leading-tight pointer-events-none"
                          style={{ top: box.top, height: box.height }}
                        >
                          <button
                            type="button"
                            title={`${range} ${ev.title}`}
                            onClick={() => openEvent(ev)}
                            className="pointer-events-auto block w-full truncate text-left cursor-pointer"
                          >
                            <span className="font-semibold tabular-nums">{range}</span> {ev.title}
                          </button>
                        </div>
                      );
                    })}
                </div>
              ))}
            </div>
          </div>
        </div>

        <aside className="border-l border-[var(--border-hairline)] overflow-y-auto p-3 bg-[var(--bg-surface-1)]">
          {!selected || !draft ? (
            <p className="text-xs text-[var(--text-muted)]">{t('workday.pick')}</p>
          ) : (
            <div className="space-y-3">
              <label className="block text-[11px] font-semibold text-[var(--text-muted)]">
                {t('workday.fieldTitle')}
                <input
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-sm font-medium text-[var(--text-primary)]"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                  {t('workday.status')}
                  <select
                    value={draft.status}
                    onChange={(event) => setDraft({ ...draft, status: event.target.value as TaskItem['status'] })}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-xs"
                  >
                    {STATUSES.map((status) => (
                      <option key={status} value={status}>{t(`workday.statuses.${status}`)}</option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                  {t('workday.priority')}
                  <select
                    value={draft.priority}
                    onChange={(event) => setDraft({ ...draft, priority: event.target.value as TaskItem['priority'] })}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-xs"
                  >
                    {PRIORITIES.map((priority) => (
                      <option key={priority} value={priority}>{t(`workday.priorities.${priority}`)}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                  {t('workday.due')}
                  <input
                    type="date"
                    value={draft.due_date}
                    disabled={Boolean(currentUser && isOnlyFollowing(selected, currentUser.id))}
                    onChange={(event) => setDraft({ ...draft, due_date: event.target.value })}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-xs"
                  />
                </label>
                <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                  {t('workday.time')}
                  <input
                    type="time"
                    value={draft.due_time?.slice(0, 5) || ''}
                    disabled={Boolean(currentUser && isOnlyFollowing(selected, currentUser.id))}
                    onChange={(event) => setDraft({ ...draft, due_time: event.target.value })}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-xs"
                  />
                </label>
              </div>
              <label className="block text-[11px] font-semibold text-[var(--text-muted)]">
                {t('workday.description')}
                <textarea
                  value={draft.description}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  rows={5}
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-xs"
                />
              </label>
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => void saveDraft()} className="px-3 py-1.5 rounded-lg bg-[#0052FF] text-white text-xs font-semibold cursor-pointer disabled:opacity-50">
                  {busy ? t('workday.saving') : t('workday.save')}
                </button>
                {selected.source_channel_id && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChannel(selected.source_channel_id as string);
                      onNavigateTab('chat');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs font-semibold cursor-pointer"
                  >
                    {t('workday.openChat')}
                  </button>
                )}
              </div>
              <section>
                <h3 className="text-[11px] font-bold uppercase text-[var(--text-muted)] mb-1">{t('workday.comments')}</h3>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {comments.length === 0 && <p className="text-[11px] text-[var(--text-muted)]">{t('workday.noComments')}</p>}
                  {comments.map((row) => (
                    <div key={row.id} className="text-xs">
                      <span className="font-semibold">{row.author_name}</span> {row.content}
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex gap-1">
                  <input
                    value={commentText}
                    onChange={(event) => setCommentText(event.target.value)}
                    placeholder={t('workday.commentHint')}
                    className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1.5 text-xs"
                  />
                  <button type="button" disabled={busy} onClick={() => void sendComment()} className="px-2 rounded-lg bg-[var(--bg-surface-2)] text-xs font-semibold cursor-pointer">
                    {t('workday.send')}
                  </button>
                </div>
              </section>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};

function shift(dayKey: string, delta: number) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + delta));
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${utc.getUTCFullYear()}-${mm}-${dd}`;
}
