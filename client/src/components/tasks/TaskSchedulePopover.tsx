import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, ChevronDown, ChevronLeft, ChevronRight, Repeat } from 'lucide-react';
import i18next from '../../i18n';
import { formatDate, getMonthNames, getWeekdayNames } from '../../utils/fmt';
import { vnTodayIso } from '../../utils/vnDate';
import type { TaskRecurrenceConfig } from '../../types';

export interface TaskScheduleValue {
  start_date: string;
  start_time: string;
  due_date: string;
  due_time: string;
  include_time: boolean;
  reminder_rule: string;
  recurrence_rule: string;
  recurrence_config: TaskRecurrenceConfig;
}

export const REMINDER_OPTIONS: { value: string; label: string; short: string; requiresTime?: boolean }[] = [
  {
    value: 'none',
    get label() { return i18next.t('mailTasks:schedule.reminder.none'); },
    short: '',
  },
  {
    value: 'on_due_1800',
    get label() { return i18next.t('mailTasks:schedule.reminder.onDue1800'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.onDue1800Short'); },
  },
  {
    value: 'at_due',
    get label() { return i18next.t('mailTasks:schedule.reminder.atDue'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.atDueShort'); },
  },
  {
    value: '15m_before',
    get label() { return i18next.t('mailTasks:schedule.reminder.15mBefore'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.15mBeforeShort'); },
    requiresTime: true,
  },
  {
    value: '1h_before',
    get label() { return i18next.t('mailTasks:schedule.reminder.1hBefore'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.1hBeforeShort'); },
    requiresTime: true,
  },
  {
    value: '1d_before_0900',
    get label() { return i18next.t('mailTasks:schedule.reminder.1dBefore0900'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.1dBefore0900Short'); },
  },
  {
    value: '2d_before_0900',
    get label() { return i18next.t('mailTasks:schedule.reminder.2dBefore0900'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.2dBefore0900Short'); },
  },
  {
    value: '1w_before_0900',
    get label() { return i18next.t('mailTasks:schedule.reminder.1wBefore0900'); },
    get short() { return i18next.t('mailTasks:schedule.reminder.1wBefore0900Short'); },
  },
];

export const RECURRENCE_OPTIONS: { value: string; label: string; short: string }[] = [
  {
    value: 'none',
    get label() { return i18next.t('mailTasks:schedule.recurrence.none'); },
    short: '',
  },
  {
    value: 'daily',
    get label() { return i18next.t('mailTasks:schedule.recurrence.daily'); },
    get short() { return i18next.t('mailTasks:schedule.recurrence.daily'); },
  },
  {
    value: 'weekdays',
    get label() { return i18next.t('mailTasks:schedule.recurrence.weekdays'); },
    get short() { return i18next.t('mailTasks:schedule.recurrence.weekdaysShort'); },
  },
  {
    value: 'weekly',
    get label() { return i18next.t('mailTasks:schedule.recurrence.weekly'); },
    get short() { return i18next.t('mailTasks:schedule.recurrence.weekly'); },
  },
  {
    value: 'monthly',
    get label() { return i18next.t('mailTasks:schedule.recurrence.monthly'); },
    get short() { return i18next.t('mailTasks:schedule.recurrence.monthly'); },
  },
  {
    value: 'yearly',
    get label() { return i18next.t('mailTasks:schedule.recurrence.yearly'); },
    get short() { return i18next.t('mailTasks:schedule.recurrence.yearly'); },
  },
  {
    value: 'custom',
    get label() { return i18next.t('mailTasks:schedule.recurrence.custom'); },
    get short() { return i18next.t('mailTasks:schedule.recurrence.customShort'); },
  },
];

const WEEKDAY_CHIPS: { day: number; label: string }[] = [
  { day: 1, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.1'); } },
  { day: 2, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.2'); } },
  { day: 3, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.3'); } },
  { day: 4, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.4'); } },
  { day: 5, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.5'); } },
  { day: 6, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.6'); } },
  { day: 0, get label() { return i18next.t('mailTasks:schedule.weekdaysShort.0'); } },
];

export function formatReminderShort(rule?: string | null): string {
  if (!rule || rule === 'none') return '';
  return REMINDER_OPTIONS.find((r) => r.value === rule)?.short || i18next.t('mailTasks:schedule.reminder.fallbackShort');
}

export function formatRecurrenceShort(rule?: string | null, cfg?: TaskRecurrenceConfig | null): string {
  if (!rule || rule === 'none') return '';
  if (rule === 'weekly' && Array.isArray(cfg?.weekdays) && cfg.weekdays.length > 0) {
    const labels = WEEKDAY_CHIPS.filter((c) => cfg.weekdays!.includes(c.day)).map((c) => c.label);
    return i18next.t('mailTasks:schedule.recurrence.weeklyWithDays', { days: labels.join(',') });
  }
  if (rule === 'custom') {
    const unitKey = cfg?.unit || 'day';
    const unitLabel = i18next.t(`mailTasks:schedule.units.${unitKey}`);
    return i18next.t('mailTasks:schedule.recurrence.everyCustom', {
      interval: cfg?.interval || 1,
      unit: unitLabel,
    });
  }
  return RECURRENCE_OPTIONS.find((r) => r.value === rule)?.short || rule;
}

export function formatScheduleBadge(v: { due_date?: string | null; due_time?: string | null }): string {
  if (!v.due_date) return i18next.t('mailTasks:schedule.noDue');
  const base = /^\d{4}-\d{2}-\d{2}$/.test(v.due_date)
    ? formatDate(`${v.due_date}T00:00:00+07:00`, { day: '2-digit', month: '2-digit' })
    : v.due_date;
  return v.due_time ? `${base} ${v.due_time}` : base;
}

function buildCalendarCells(year: number, monthZero: number): { iso: string; day: number; inMonth: boolean }[] {
  const firstDow = new Date(Date.UTC(year, monthZero, 1)).getUTCDay(); // 0=CN..6=T7
  const startOffset = -firstDow;
  const cells: { iso: string; day: number; inMonth: boolean }[] = [];
  for (let i = 0; i < 42; i += 1) {
    const dt = new Date(Date.UTC(year, monthZero, 1 + startOffset + i));
    cells.push({
      iso: dt.toISOString().slice(0, 10),
      day: dt.getUTCDate(),
      inMonth: dt.getUTCMonth() === monthZero,
    });
  }
  return cells;
}

interface TaskSchedulePopoverProps {
  open: boolean;
  onClose: () => void;
  value: TaskScheduleValue;
  onChange: (next: TaskScheduleValue) => void;
  align?: 'left' | 'right';
  compactSubtask?: boolean;
}

export const TaskSchedulePopover: React.FC<TaskSchedulePopoverProps> = ({
  open,
  onClose,
  value,
  onChange,
  align = 'left',
  compactSubtask = false,
}) => {
  const { t, i18n } = useTranslation('mailTasks');
  const monthNames = useMemo(
    () => getMonthNames(i18n.language.startsWith('zh') ? 'short' : 'long', i18n.language),
    [i18n.language],
  );
  const weekdayHeaders = useMemo(() => getWeekdayNames('narrow', false, i18n.language), [i18n.language]);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const initialRefDate = value.due_date && /^\d{4}-\d{2}-\d{2}$/.test(value.due_date) ? value.due_date : vnTodayIso(0);
  const [viewYear, setViewYear] = useState(() => Number(initialRefDate.slice(0, 4)));
  const [viewMonthZero, setViewMonthZero] = useState(() => Number(initialRefDate.slice(5, 7)) - 1);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [recurrenceOpen, setRecurrenceOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const base = value.due_date && /^\d{4}-\d{2}-\d{2}$/.test(value.due_date) ? value.due_date : vnTodayIso(0);
    setViewYear(Number(base.slice(0, 4)));
    setViewMonthZero(Number(base.slice(5, 7)) - 1);
    setReminderOpen(false);
    setRecurrenceOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleDown);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleDown);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [open, onClose]);

  const cells = useMemo(() => buildCalendarCells(viewYear, viewMonthZero), [viewYear, viewMonthZero]);
  const todayIso = useMemo(
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date()),
    [open],
  );

  if (!open) return null;

  const shiftMonth = (delta: number) => {
    const dt = new Date(Date.UTC(viewYear, viewMonthZero + delta, 1));
    setViewYear(dt.getUTCFullYear());
    setViewMonthZero(dt.getUTCMonth());
  };

  const patch = (partial: Partial<TaskScheduleValue>) => onChange({ ...value, ...partial });

  const toggleWeekday = (day: number) => {
    const existing = Array.isArray(value.recurrence_config?.weekdays) ? value.recurrence_config.weekdays : [];
    const next = existing.includes(day) ? existing.filter((d) => d !== day) : [...existing, day];
    patch({
      recurrence_rule: 'weekly',
      recurrence_config: { ...value.recurrence_config, weekdays: next },
    });
  };

  return (
    <div
      ref={boxRef}
      data-testid="task-schedule-popover"
      onClick={(e) => e.stopPropagation()}
      className={`absolute top-full mt-1.5 ${align === 'right' ? 'right-0' : 'left-0'} z-[85] w-[300px] rounded-xl border shadow-2xl overflow-hidden text-xs`}
      style={{
        background: 'var(--bg-surface-1)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Calendar Header */}
      <div className="px-3.5 pt-3 pb-2">
        <div className="flex items-center justify-between mb-2">
          <span className="font-bold text-[13px]">
            {t('schedule.monthYearHeader', {
              month: monthNames[viewMonthZero] || String(viewMonthZero + 1),
              year: viewYear,
            })}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              className="p-1 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
              aria-label={t('schedule.prevMonthAria')}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              className="p-1 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
              aria-label={t('schedule.nextMonthAria')}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 text-center text-[10.5px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
          {weekdayHeaders.map((d, idx) => (
            <div key={idx} className="py-0.5">
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-y-0.5 text-center">
          {cells.map((c) => {
            const isSelected = c.iso === value.due_date;
            const isStart = Boolean(value.start_date && c.iso === value.start_date);
            const inRange = Boolean(value.start_date && value.due_date && c.iso > value.start_date && c.iso < value.due_date);
            const isToday = c.iso === todayIso;
            return (
              <button
                key={c.iso}
                type="button"
                onClick={() => patch({ due_date: c.iso })}
                className={`h-7 w-7 mx-auto rounded-full flex items-center justify-center text-[11px] font-num transition cursor-pointer ${
                  isSelected
                    ? 'bg-[#0052FF] text-white font-bold shadow-xs'
                    : isStart
                    ? 'bg-[#0B1F5C] text-white font-bold'
                    : inRange
                    ? 'bg-[#0052FF]/12 text-[#0052FF] font-semibold'
                    : isToday
                    ? 'ring-1 ring-[#0052FF] font-bold text-[#0052FF]'
                    : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={!isSelected && !isStart && !c.inMonth ? { color: 'var(--text-muted)', opacity: 0.45 } : undefined}
              >
                {c.day}
              </button>
            );
          })}
        </div>
      </div>

      {/* Start & Due Date/Time Controls */}
      <div className="px-3.5 py-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        {!compactSubtask && (
          <div>
            <label className="block text-[10px] font-semibold mb-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('schedule.startDateOptional')}
            </label>
            <input
              type="date"
              value={value.start_date}
              onChange={(e) => patch({ start_date: e.target.value })}
              className="studio-input w-full rounded-lg px-2.5 py-1 text-xs font-num"
            />
          </div>
        )}

        <div>
          <label className="block text-[10px] font-semibold mb-0.5" style={{ color: 'var(--text-muted)' }}>
            {t('schedule.dueDateLabel')}
          </label>
          <input
            type="date"
            data-testid="schedule-due-date-input"
            value={value.due_date}
            onChange={(e) => patch({ due_date: e.target.value })}
            className="studio-input w-full rounded-lg px-2.5 py-1 text-xs font-num border-[#0052FF]/50"
          />
        </div>

        <label className="flex items-center gap-2 cursor-pointer select-none pt-0.5">
          <input
            type="checkbox"
            data-testid="schedule-include-time-toggle"
            checked={value.include_time}
            onChange={(e) => {
              const checked = e.target.checked;
              patch({
                include_time: checked,
                start_time: checked ? value.start_time || '09:00' : '',
                due_time: checked ? value.due_time || '18:00' : '',
              });
            }}
            className="accent-[#0052FF] cursor-pointer"
          />
          <span className="font-medium text-xs">{t('schedule.includeTime')}</span>
        </label>

        {value.include_time && (
          <div className="grid grid-cols-2 gap-2">
            {!compactSubtask && (
              <div>
                <label className="block text-[10px] mb-0.5" style={{ color: 'var(--text-muted)' }}>
                  {t('schedule.startTimeLabel')}
                </label>
                <input
                  type="time"
                  value={value.start_time || '09:00'}
                  onChange={(e) => patch({ start_time: e.target.value })}
                  className="studio-input w-full rounded-lg px-2 py-1 text-xs font-num"
                />
              </div>
            )}
            <div className={compactSubtask ? 'col-span-2' : ''}>
              <label className="block text-[10px] mb-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('schedule.dueTimeLabel')}
              </label>
              <input
                type="time"
                data-testid="schedule-due-time-input"
                value={value.due_time || '18:00'}
                onChange={(e) => patch({ due_time: e.target.value })}
                className="studio-input w-full rounded-lg px-2 py-1 text-xs font-num"
              />
            </div>
          </div>
        )}
      </div>

      {/* Reminder & Recurrence Accordions (Main Task) */}
      {!compactSubtask && (
        <div className="border-t divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {/* Thông báo / Nhắc việc */}
          <div>
            <button
              type="button"
              data-testid="schedule-reminder-toggle"
              onClick={() => {
                setReminderOpen((v) => !v);
                setRecurrenceOpen(false);
              }}
              className="w-full px-3.5 py-2 flex items-center justify-between hover:bg-[var(--bg-hover)] cursor-pointer transition"
            >
              <span className="flex items-center gap-2 font-medium">
                <Bell className="w-3.5 h-3.5 text-[#0052FF]" />
                <span>
                  {value.reminder_rule && value.reminder_rule !== 'none'
                    ? REMINDER_OPTIONS.find((r) => r.value === value.reminder_rule)?.label || t('schedule.notificationTitle')
                    : t('schedule.notificationTitle')}
                </span>
              </span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${reminderOpen ? 'rotate-180' : ''}`} style={{ color: 'var(--text-muted)' }} />
            </button>

            {reminderOpen && (
              <div className="px-2 pb-2 max-h-40 overflow-y-auto space-y-0.5" style={{ background: 'var(--bg-surface-2)' }}>
                {REMINDER_OPTIONS.map((opt) => {
                  const disabled = opt.requiresTime && !value.include_time;
                  const active = value.reminder_rule === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled}
                      data-testid={`reminder-opt-${opt.value}`}
                      onClick={() => {
                        patch({ reminder_rule: opt.value });
                        setReminderOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] flex items-center justify-between transition ${
                        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer hover:bg-[var(--bg-hover)]'
                      } ${active ? 'bg-[#0052FF]/12 text-[#0052FF] font-bold' : ''}`}
                    >
                      <span>{opt.label}</span>
                      {active && <span className="text-[10px]">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Lặp lại + Xóa tất cả */}
          <div>
            <div className="px-3.5 py-2 flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="schedule-recurrence-toggle"
                onClick={() => {
                  setRecurrenceOpen((v) => !v);
                  setReminderOpen(false);
                }}
                className="flex items-center gap-2 font-medium hover:text-[#0052FF] cursor-pointer text-left flex-1 min-w-0"
              >
                <Repeat className="w-3.5 h-3.5 shrink-0 text-[#0F9D76]" />
                <span className="truncate">
                  {value.recurrence_rule && value.recurrence_rule !== 'none'
                    ? formatRecurrenceShort(value.recurrence_rule, value.recurrence_config)
                    : t('schedule.setupRecurrence')}
                </span>
              </button>
              <button
                type="button"
                data-testid="schedule-clear-all-btn"
                onClick={() => {
                  onChange({
                    start_date: '',
                    start_time: '',
                    due_date: '',
                    due_time: '',
                    include_time: false,
                    reminder_rule: 'none',
                    recurrence_rule: 'none',
                    recurrence_config: {},
                  });
                  setReminderOpen(false);
                  setRecurrenceOpen(false);
                }}
                className="text-[11px] font-semibold hover:text-[#DC2626] cursor-pointer shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                {t('schedule.clearAll')}
              </button>
            </div>

            {recurrenceOpen && (
              <div className="px-3 pb-3 pt-1 space-y-2 border-t" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}>
                <select
                  data-testid="recurrence-rule-select"
                  value={value.recurrence_rule || 'none'}
                  onChange={(e) => {
                    const r = e.target.value;
                    patch({
                      recurrence_rule: r,
                      recurrence_config:
                        r === 'weekly' && !value.recurrence_config?.weekdays?.length
                          ? { ...value.recurrence_config, weekdays: [new Date(`${value.due_date || todayIso}T00:00:00Z`).getUTCDay()] }
                          : value.recurrence_config,
                    });
                  }}
                  className="studio-input w-full rounded-lg px-2 py-1 text-xs font-semibold"
                >
                  {RECURRENCE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                {value.recurrence_rule === 'weekly' && (
                  <div>
                    <div className="text-[10px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                      {t('schedule.repeatOnDays')}
                    </div>
                    <div className="flex items-center gap-1 flex-wrap">
                      {WEEKDAY_CHIPS.map((w) => {
                        const active = (value.recurrence_config?.weekdays || []).includes(w.day);
                        return (
                          <button
                            key={w.day}
                            type="button"
                            onClick={() => toggleWeekday(w.day)}
                            className={`px-1.5 py-0.5 rounded text-[10.5px] font-bold border cursor-pointer transition ${
                              active ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'bg-[var(--bg-surface-1)] border-[var(--border-hairline)]'
                            }`}
                          >
                            {w.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {value.recurrence_rule === 'custom' && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px]">{t('schedule.everyPrefix')}</span>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={value.recurrence_config?.interval || 1}
                      onChange={(e) =>
                        patch({
                          recurrence_config: { ...value.recurrence_config, interval: Math.max(1, Number(e.target.value) || 1) },
                        })
                      }
                      className="studio-input w-14 rounded px-2 py-1 text-xs font-num"
                    />
                    <select
                      value={value.recurrence_config?.unit || 'day'}
                      onChange={(e) =>
                        patch({
                          recurrence_config: { ...value.recurrence_config, unit: e.target.value as 'day' | 'week' | 'month' | 'year' },
                        })
                      }
                      className="studio-input flex-1 rounded px-2 py-1 text-xs"
                    >
                      <option value="day">{t('schedule.units.day')}</option>
                      <option value="week">{t('schedule.units.week')}</option>
                      <option value="month">{t('schedule.units.month')}</option>
                      <option value="year">{t('schedule.units.year')}</option>
                    </select>
                  </div>
                )}

                {value.recurrence_rule !== 'none' && (
                  <div className="pt-1 space-y-1">
                    <div className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('schedule.endLoopLabel')}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={value.recurrence_config?.end_type || 'never'}
                        onChange={(e) =>
                          patch({
                            recurrence_config: { ...value.recurrence_config, end_type: e.target.value as 'never' | 'date' | 'count' },
                          })
                        }
                        className="studio-input flex-1 rounded px-2 py-1 text-[11px]"
                      >
                        <option value="never">{t('schedule.endNever')}</option>
                        <option value="date">{t('schedule.endOnDate')}</option>
                        <option value="count">{t('schedule.endAfterCount')}</option>
                      </select>
                      {value.recurrence_config?.end_type === 'date' && (
                        <input
                          type="date"
                          value={value.recurrence_config?.end_date || ''}
                          onChange={(e) =>
                            patch({
                              recurrence_config: { ...value.recurrence_config, end_date: e.target.value },
                            })
                          }
                          className="studio-input w-28 rounded px-1.5 py-1 text-[11px] font-num"
                        />
                      )}
                      {value.recurrence_config?.end_type === 'count' && (
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={value.recurrence_config?.max_count || 5}
                          onChange={(e) =>
                            patch({
                              recurrence_config: { ...value.recurrence_config, max_count: Math.max(1, Number(e.target.value) || 1) },
                            })
                          }
                          className="studio-input w-16 rounded px-2 py-1 text-[11px] font-num"
                          title={t('schedule.maxRepeatsTitle')}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="px-3.5 py-2 border-t flex justify-end" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}>
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1 rounded-lg bg-[#0052FF] text-white text-[11px] font-bold hover:opacity-90 cursor-pointer"
        >
          {t('schedule.doneBtn')}
        </button>
      </div>
    </div>
  );
};
