import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatDate, getMonthNames } from '../../utils/fmt';
import type { TaskItem, User } from '../../types';

export interface TaskGanttViewProps {
  tasks: TaskItem[];
  dependencies: { task_id: string; depends_on_task_id: string; blocker_status?: string }[];
  todayIso: string;
  canWrite: boolean;
  getUser: (id: string | null | undefined) => User | null;
  onOpenTask: (taskId: string) => void;
  onUpdateTaskDates: (task: TaskItem, nextStart: string, nextDue: string) => Promise<void>;
}

type ZoomMode = 'day' | 'week' | 'month';

function addDaysVn(iso: string, delta: number): string {
  const dt = new Date(`${iso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function diffDays(a: string, b: string): number {
  const ma = Date.parse(`${a}T12:00:00Z`);
  const mb = Date.parse(`${b}T12:00:00Z`);
  return Math.round((mb - ma) / 86400000);
}

export const TaskGanttView: React.FC<TaskGanttViewProps> = ({
  tasks,
  dependencies,
  todayIso,
  canWrite,
  getUser,
  onOpenTask,
  onUpdateTaskDates,
}) => {
  const { t, i18n } = useTranslation('mailTasks');
  const monthNames = useMemo(() => getMonthNames('short', i18n.language), [i18n.language]);
  const [zoom, setZoom] = useState<ZoomMode>('day');
  const [offsetDays, setOffsetDays] = useState(0);
  const [dragState, setDragState] = useState<{
    task: TaskItem;
    mode: 'move' | 'start' | 'end';
    originX: number;
    origStart: string;
    origDue: string;
    deltaDays: number;
  } | null>(null);

  const colWidth = zoom === 'day' ? 42 : zoom === 'week' ? 22 : 10;
  const totalSpanDays = zoom === 'day' ? 35 : zoom === 'week' ? 70 : 120;

  // Dynamic timeline anchor (never fixed 14-day window; uses VN date math)
  const rangeStart = useMemo(() => {
    const validStarts = tasks
      .map((t) => (t.start_date || t.due_date || '').slice(0, 10))
      .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
      .sort();
    const baseAnchor = validStarts[0] && validStarts[0] < todayIso ? validStarts[0] : addDaysVn(todayIso, -5);
    return addDaysVn(baseAnchor, offsetDays);
  }, [tasks, todayIso, offsetDays]);

  const dayColumns = useMemo(
    () =>
      Array.from({ length: totalSpanDays }, (_, i) => {
        const iso = addDaysVn(rangeStart, i);
        const [yy, mm, dd] = iso.split('-');
        const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
        return {
          iso,
          dayNum: Number(dd),
          monthNum: Number(mm),
          yearNum: Number(yy),
          isToday: iso === todayIso,
          isWeekend: dow === 0 || dow === 6,
          isMonday: dow === 1,
          isMonthStart: Number(dd) === 1,
        };
      }),
    [rangeStart, totalSpanDays, todayIso],
  );

  const rowBars = useMemo(() => {
    return tasks.map((t, idx) => {
      const baseDue = (t.due_date || '').slice(0, 10) || addDaysVn(todayIso, 2 + (idx % 5));
      const baseStart = (t.start_date || '').slice(0, 10) || addDaysVn(baseDue, -2);
      let start = baseStart <= baseDue ? baseStart : baseDue;
      let due = baseDue >= start ? baseDue : start;
      if (dragState && dragState.task.id === t.id) {
        if (dragState.mode === 'move') {
          start = addDaysVn(dragState.origStart, dragState.deltaDays);
          due = addDaysVn(dragState.origDue, dragState.deltaDays);
        } else if (dragState.mode === 'start') {
          const cand = addDaysVn(dragState.origStart, dragState.deltaDays);
          start = cand <= dragState.origDue ? cand : dragState.origDue;
        } else if (dragState.mode === 'end') {
          const cand = addDaysVn(dragState.origDue, dragState.deltaDays);
          due = cand >= dragState.origStart ? cand : dragState.origStart;
        }
      }
      const startIdx = diffDays(rangeStart, start);
      const endIdx = diffDays(rangeStart, due);
      return { task: t, start, due, startIdx, endIdx, rowIndex: idx };
    });
  }, [tasks, todayIso, rangeStart, dragState]);

  useEffect(() => {
    if (!dragState) return;
    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - dragState.originX;
      const d = Math.round(dx / colWidth);
      setDragState((cur) => (cur ? { ...cur, deltaDays: d } : null));
    };
    const onUp = () => {
      setDragState((cur) => {
        if (!cur || cur.deltaDays === 0) return null;
        let nextStart = cur.origStart;
        let nextDue = cur.origDue;
        if (cur.mode === 'move') {
          nextStart = addDaysVn(cur.origStart, cur.deltaDays);
          nextDue = addDaysVn(cur.origDue, cur.deltaDays);
        } else if (cur.mode === 'start') {
          const cand = addDaysVn(cur.origStart, cur.deltaDays);
          nextStart = cand <= cur.origDue ? cand : cur.origDue;
        } else {
          const cand = addDaysVn(cur.origDue, cur.deltaDays);
          nextDue = cand >= cur.origStart ? cand : cur.origStart;
        }
        void onUpdateTaskDates(cur.task, nextStart, nextDue);
        return null;
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragState?.task.id, dragState?.mode, dragState?.originX, colWidth, onUpdateTaskDates]);

  const rowHeight = 42;
  const barById = new Map(rowBars.map((b) => [b.task.id, b]));
  const timelineWidth = totalSpanDays * colWidth;

  return (
    <div data-testid="tasks-timeline-board" className="flex-1 overflow-auto p-4 space-y-2.5">
      {/* Gantt Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1 rounded-lg p-0.5 bg-[var(--bg-subtle)]">
          {(
            [
              ['day', t('gantt.zoom.day')],
              ['week', t('gantt.zoom.week')],
              ['month', t('gantt.zoom.month')],
            ] as const
          ).map(([z, lbl]) => (
            <button
              key={z}
              type="button"
              data-testid={`gantt-zoom-${z}`}
              onClick={() => setZoom(z)}
              className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                zoom === z ? 'bg-[var(--bg-card)] shadow-sm text-[#0052FF]' : ''
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOffsetDays((d) => d - (zoom === 'day' ? 7 : zoom === 'week' ? 14 : 30))}
            className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setOffsetDays(0)}
            className="px-2.5 py-1 rounded-lg border font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {t('gantt.today')}
          </button>
          <button
            type="button"
            onClick={() => setOffsetDays((d) => d + (zoom === 'day' ? 7 : zoom === 'week' ? 14 : 30))}
            className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="studio-card rounded-xl overflow-x-auto">
        <div className="flex min-w-max">
          {/* Left Sticky Task Column */}
          <div className="w-[240px] shrink-0 sticky left-0 z-20 border-r" style={{ background: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}>
            <div className="h-9 px-3 flex items-center text-[11px] font-bold border-b" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
              {t('gantt.taskCount', { count: rowBars.length })}
            </div>
            {rowBars.map(({ task, start, due }) => {
              const owner = getUser(task.assignee_ids?.[0] || task.assignee_id);
              return (
                <div
                  key={task.id}
                  onClick={() => onOpenTask(task.id)}
                  style={{ height: rowHeight, borderColor: 'var(--border-subtle)' }}
                  className="px-3 border-b flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer text-xs"
                >
                  {owner && (
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                      style={{ background: owner.avatar_color }}
                    >
                      {owner.avatar_initials}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{task.title}</div>
                    <div className="text-[10px] font-num truncate" style={{ color: 'var(--text-muted)' }}>
                      {formatDate(`${start}T00:00:00+07:00`, { day: '2-digit', month: '2-digit' }, i18n.language)} →{' '}
                      {formatDate(`${due}T00:00:00+07:00`, { day: '2-digit', month: '2-digit' }, i18n.language)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Gantt Grid + SVG Dependency Arrows */}
          <div className="relative" style={{ width: timelineWidth }}>
            {/* Time Header */}
            <div className="h-9 flex border-b text-[10px] font-num font-bold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
              {dayColumns.map((col, ci) => {
                const showLabel =
                  zoom === 'day' ||
                  (zoom === 'week' && (col.isMonday || ci === 0)) ||
                  (zoom === 'month' && (col.isMonthStart || ci === 0));
                return (
                  <div
                    key={col.iso}
                    style={{ width: colWidth, borderColor: 'var(--border-subtle)' }}
                    className={`shrink-0 flex items-center justify-center border-r whitespace-nowrap ${
                      col.isToday ? 'bg-[#0052FF]/15 text-[#0052FF]' : col.isWeekend && zoom === 'day' ? 'bg-black/[0.03]' : ''
                    }`}
                  >
                    {showLabel
                      ? zoom === 'month'
                        ? monthNames[col.monthNum - 1]
                        : formatDate(`${col.iso}T00:00:00+07:00`, { day: '2-digit', month: '2-digit' }, i18n.language)
                      : ''}
                  </div>
                );
              })}
            </div>

            {/* Rows */}
            <div className="relative" style={{ height: rowBars.length * rowHeight }}>
              {/* Background grid lines */}
              <div className="absolute inset-0 flex pointer-events-none">
                {dayColumns.map((col) => (
                  <div
                    key={col.iso}
                    style={{ width: colWidth, borderColor: 'var(--border-subtle)' }}
                    className={`shrink-0 h-full border-r ${col.isToday ? 'bg-[#0052FF]/[0.05]' : ''}`}
                  />
                ))}
              </div>

              {/* Dependency SVG Arrows */}
              <svg
                width={timelineWidth}
                height={Math.max(1, rowBars.length * rowHeight)}
                className="absolute inset-0 pointer-events-none z-10"
              >
                <defs>
                  <marker id="gantt-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L6,3 L0,6 Z" fill="#D97706" />
                  </marker>
                </defs>
                {dependencies.map((dep, idx) => {
                  const blocker = barById.get(dep.depends_on_task_id);
                  const child = barById.get(dep.task_id);
                  if (!blocker || !child) return null;
                  const x1 = (blocker.endIdx + 1) * colWidth - 2;
                  const y1 = blocker.rowIndex * rowHeight + rowHeight / 2;
                  const x2 = child.startIdx * colWidth;
                  const y2 = child.rowIndex * rowHeight + rowHeight / 2;
                  const midX = x1 + 10;
                  const d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
                  return (
                    <path
                      key={`${dep.task_id}-${dep.depends_on_task_id}-${idx}`}
                      d={d}
                      fill="none"
                      stroke="#D97706"
                      strokeWidth={1.5}
                      markerEnd="url(#gantt-arrow)"
                      opacity={0.85}
                    />
                  );
                })}
              </svg>

              {/* Task Bars */}
              {rowBars.map(({ task, start, due, startIdx, endIdx, rowIndex }) => {
                const leftPx = startIdx * colWidth + 2;
                const widthPx = Math.max(colWidth - 4, (endIdx - startIdx + 1) * colWidth - 4);
                const barColor =
                  task.status === 'done'
                    ? '#0E9F6E'
                    : task.priority === 'urgent'
                      ? '#DC2626'
                      : task.priority === 'high'
                        ? '#D97706'
                        : '#0052FF';
                return (
                  <div
                    key={task.id}
                    style={{ height: rowHeight, top: rowIndex * rowHeight, borderColor: 'var(--border-subtle)' }}
                    className="absolute left-0 right-0 border-b flex items-center"
                  >
                    <div
                      onMouseDown={(e) => {
                        if (!canWrite) return;
                        e.stopPropagation();
                        setDragState({ task, mode: 'move', originX: e.clientX, origStart: start, origDue: due, deltaDays: 0 });
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!dragState) onOpenTask(task.id);
                      }}
                      style={{ left: leftPx, width: widthPx, background: barColor }}
                      title={t('gantt.dragBarTooltip', { title: task.title, start, due })}
                      className="absolute h-6 rounded-md text-white text-[10px] font-bold flex items-center justify-between px-1.5 shadow-sm select-none cursor-grab active:cursor-grabbing z-20"
                    >
                      {canWrite && (
                        <span
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setDragState({ task, mode: 'start', originX: e.clientX, origStart: start, origDue: due, deltaDays: 0 });
                          }}
                          className="w-1.5 h-4 rounded-sm bg-white/40 hover:bg-white cursor-ew-resize shrink-0"
                          title={t('gantt.dragStartTooltip')}
                        />
                      )}
                      <span className="truncate px-1">{task.title}</span>
                      {canWrite && (
                        <span
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setDragState({ task, mode: 'end', originX: e.clientX, origStart: start, origDue: due, deltaDays: 0 });
                          }}
                          className="w-1.5 h-4 rounded-sm bg-white/40 hover:bg-white cursor-ew-resize shrink-0"
                          title={t('gantt.dragDueTooltip')}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
