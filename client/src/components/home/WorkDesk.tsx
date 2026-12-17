import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarDays, Check, MessageSquare, Search } from 'lucide-react';
import {
  FOCUS_FILTERS,
  groupFocusItems,
  filterFocusItems,
  type FocusFilter,
  type FocusItem,
  type FocusReason,
} from '../../utils/focusInbox';
import { formatCurrencyVnd } from '../../utils/fmt';
import type { ApprovalItem, TaskItem } from '../../types';

export type DeskEvent = {
  id: string;
  title: string;
  start_time?: string | null;
};

type WorkDeskProps = {
  items: FocusItem[];
  tasks: TaskItem[];
  approvals: ApprovalItem[];
  events: DeskEvent[];
  busyTaskId: string | null;
  busyApprovalId: string | null;
  onOpen: (item: FocusItem) => void;
  onOpenEvent: (eventId: string) => void;
  onToggleTask: (task: TaskItem) => Promise<void>;
  onCompleteTasks: (ids: string[]) => Promise<void>;
  onDecide: (id: string, status: 'approved' | 'rejected', comment?: string) => Promise<void>;
};

export const WorkDesk: React.FC<WorkDeskProps> = ({
  items,
  tasks,
  approvals,
  events,
  busyTaskId,
  busyApprovalId,
  onOpen,
  onOpenEvent,
  onToggleTask,
  onCompleteTasks,
  onDecide,
}) => {
  const { t, i18n } = useTranslation('common');
  const [filter, setFilter] = useState<FocusFilter>('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const approvalById = useMemo(() => new Map(approvals.map((item) => [item.id, item])), [approvals]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = filterFocusItems(items, filter);
    if (!q) return base;
    return base.filter((item) => item.title.toLowerCase().includes(q));
  }, [items, filter, query]);

  const groups = filter === 'all' ? groupFocusItems(visible) : visible.length ? [{ reason: filter as FocusReason, items: visible }] : [];
  const pickedTasks = picked.filter((id) => taskById.get(id)?.status !== 'done');

  function togglePick(id: string) {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function completePicked() {
    if (!pickedTasks.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await onCompleteTasks(pickedTasks);
      setPicked([]);
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <div className="grid lg:grid-cols-[220px_minmax(0,1fr)] gap-4">
      <aside className="bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl p-3 h-fit space-y-3">
        <div>
          <h2 className="text-sm font-bold text-[var(--text-primary)]">{t('focus.deskTitle')}</h2>
          <p className="text-[11px] text-[var(--text-muted)] mt-1 leading-snug">{t('focus.deskHint')}</p>
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-2 py-1.5">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('focus.search')}
            className="w-full bg-transparent text-xs outline-none text-[var(--text-primary)]"
          />
        </label>
        <div className="space-y-0.5">
          {FOCUS_FILTERS.map((key) => {
            const count = key === 'all' ? items.length : items.filter((item) => item.reason === key).length;
            if (key !== 'all' && count === 0) return null;
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  active ? 'bg-[#F54A45] text-white' : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                }`}
              >
                <span>{t(`focus.${key}`)}</span>
                <span className="tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>
        {pickedTasks.length > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void completePicked()}
              className="w-full px-2 py-1.5 rounded-lg bg-[#0052FF] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {t('focus.bulkDone', { count: pickedTasks.length })}
            </button>
            <button
              type="button"
              onClick={() => setPicked([])}
              className="w-full text-[11px] font-semibold text-[var(--text-muted)] cursor-pointer"
            >
              {t('focus.clearPick')}
            </button>
          </div>
        )}
      </aside>

      <div className="space-y-4 min-w-0">
        {filter === 'all' && !query.trim() && events.length > 0 && (
          <section className="bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[var(--text-muted)] mb-2">
              <CalendarDays className="w-3.5 h-3.5" />
              {t('focus.todayCalendar')}
            </div>
            <div className="space-y-1">
              {events.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onOpenEvent(ev.id)}
                  className="w-full flex items-center justify-between gap-3 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-surface-hover)] text-left cursor-pointer"
                >
                  <span className="text-[13px] font-medium truncate">{ev.title}</span>
                  <span className="text-[11px] tabular-nums text-[var(--text-muted)] shrink-0">{ev.start_time || ''}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {groups.length === 0 ? (
          <div className="bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl px-4 py-10 text-center text-sm text-[var(--text-muted)]">
            {items.length === 0 ? t('focus.noWork') : t('focus.noSearch')}
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.reason} className="bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl">
              <header className="px-3 py-2 border-b border-[var(--border-hairline)] flex items-center justify-between">
                <h3 className="text-[12px] font-bold text-[var(--text-primary)]">{t(`focus.${group.reason}`)}</h3>
                <span className="text-[11px] tabular-nums text-[var(--text-muted)]">{group.items.length}</span>
              </header>
              <ul>
                {group.items.map((item) => {
                  const task = item.kind === 'task' ? taskById.get(item.source_id) : undefined;
                  const approval = item.kind === 'approval' ? approvalById.get(item.source_id) : undefined;
                  return (
                    <li key={item.id} className="px-3 py-2 border-b border-[var(--border-hairline)] last:border-b-0">
                      <div className="flex items-start gap-2">
                        {task ? (
                          <button
                            type="button"
                            aria-label={t('focus.done')}
                            disabled={busyTaskId === task.id || bulkBusy}
                            onClick={() => void onToggleTask(task)}
                            className="mt-0.5 w-4 h-4 rounded border border-[var(--border-strong)] shrink-0 cursor-pointer disabled:opacity-50"
                          />
                        ) : (
                          <span className="mt-1 w-1.5 h-1.5 rounded-full bg-[#F54A45] shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => onOpen(item)}
                            className="block text-left text-[13px] font-medium text-[var(--text-primary)] hover:underline cursor-pointer truncate max-w-full"
                          >
                            {item.title}
                          </button>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--text-muted)]">
                            {task?.due_date && <span className="tabular-nums">{task.due_date}</span>}
                            {task?.priority && <span>{t(`focus.prio.${task.priority}`, { defaultValue: task.priority })}</span>}
                            {approval?.amount_vnd ? <span className="tabular-nums">{formatCurrencyVnd(approval.amount_vnd, { symbol: i18n.language === 'vi' ? '₫' : 'VND' })}</span> : null}
                            {task?.source_channel_name && <span>#{task.source_channel_name}</span>}
                          </div>
                          {approval && rejectId === approval.id && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              <input
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder={t('focus.rejectHint')}
                                className="flex-1 min-w-[140px] rounded-lg border border-[var(--border-hairline)] bg-transparent px-2 py-1 text-xs"
                              />
                              <button
                                type="button"
                                disabled={busyApprovalId === approval.id}
                                onClick={() => void onDecide(approval.id, 'rejected', rejectReason)}
                                className="px-2 py-1 rounded-lg bg-[#F54A45] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {t('focus.confirmReject')}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectId(null);
                                  setRejectReason('');
                                }}
                                className="px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)] cursor-pointer"
                              >
                                {t('focus.cancel')}
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {task && (
                            <button
                              type="button"
                              aria-pressed={picked.includes(task.id)}
                              onClick={() => togglePick(task.id)}
                              className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${
                                picked.includes(task.id) ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-hairline)]'
                              }`}
                            >
                              {picked.includes(task.id) && <Check className="w-3 h-3" />}
                            </button>
                          )}
                          {task?.source_channel_id && (
                            <button
                              type="button"
                              title={t('focus.openChat')}
                              onClick={() =>
                                onOpen({ ...item, kind: 'mention', source_id: task.source_channel_id as string })
                              }
                              className="p-1 rounded-md hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                            >
                              <MessageSquare className="w-3.5 h-3.5 text-[#0052FF]" />
                            </button>
                          )}
                          {approval && rejectId !== approval.id && (
                            <>
                              <button
                                type="button"
                                disabled={busyApprovalId === approval.id}
                                onClick={() => void onDecide(approval.id, 'approved')}
                                className="px-2 py-1 rounded-lg bg-[#0052FF] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {t('focus.approve')}
                              </button>
                              <button
                                type="button"
                                disabled={busyApprovalId === approval.id}
                                onClick={() => {
                                  setRejectId(approval.id);
                                  setRejectReason('');
                                }}
                                className="px-2 py-1 rounded-lg border border-[var(--border-hairline)] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {t('focus.reject')}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
};
