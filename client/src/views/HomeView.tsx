import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  BellRing,
  CalendarDays,
  Check,
  CheckSquare,
  Clock,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  HardDrive,
  Mail,
  MapPin,
  MessageSquare,
  Plus,
  Shield,
  Table2,
  Target,
  X,
} from 'lucide-react';
import { api, formatBytes, formatTimeShort, formatVnd } from '../api';
import { formatDate as fmtDate, formatNumber, formatTime as fmtTime } from '../utils/fmt';
import { buildFocusInbox, filterFocusItems, focusOpenTarget, triageFocusItems, FOCUS_FILTERS, type FocusFilter, type FocusItem } from '../utils/focusInbox';
import { isMyTask, isOpenTask } from '../utils/myWork';
import { PulseCommandHero } from '../components/home/PulseCommandHero';
import { WorkDesk } from '../components/home/WorkDesk';
import { EmptyState, SectionCard, SegmentedTabs, StatusBadge } from '../components/ui';
import type { StatusTone } from '../components/ui';
import type {
  ApprovalItem,
  BaseTable,
  CalendarEvent,
  Channel,
  CheckinItem,
  CloudStats,
  DocItem,
  EmailItem,
  NavTab,
  ReminderItem,
  SpreadsheetDoc,
  TaskItem,
  User,
} from '../types';

interface ActivityFeedItem {
  id: string;
  actor_id: string;
  actor_name: string;
  avatar_color?: string;
  action: string;
  verb: string;
  target_type: string;
  target_id: string | null;
  target_title: string;
  created_at: string;
}

interface HomeViewProps {
  currentUser: User | null;
  organizationName?: string;
  users: User[];
  channels: Channel[];
  tasks: TaskItem[];
  docs: DocItem[];
  checkins: CheckinItem[];
  approvals: ApprovalItem[];
  reminders: ReminderItem[];
  cloudStats: CloudStats;
  unreadMailCount: number;
  recentEmails: EmailItem[];
  spreadsheets: SpreadsheetDoc[];
  baseTables: BaseTable[];
  canDecideApproval: boolean;
  getUser: (id: string | null | undefined) => User | null;
  onNavigateTab: (tab: NavTab) => void;
  onOpenChannel: (channelId: string) => void;
  onToggleCheckin: (mode: string) => Promise<void>;
  onDecideApproval: (id: string, status: 'approved' | 'rejected', comment?: string) => Promise<void>;
  onToggleTaskDone: (task: TaskItem) => Promise<void>;
  onToggleReminder: (id: string, nextDone?: boolean) => Promise<void>;
  onOpenSkill: (skillKey: string) => void;
  onQuickCreate: (kind: 'mail' | 'sheet' | 'base' | 'doc' | 'task') => void;
  onOpenWorkday?: () => void;
}

const PRIORITY_TONES: Record<TaskItem['priority'], StatusTone> = {
  urgent: 'danger',
  high: 'warning',
  medium: 'accent',
  low: 'neutral',
};

const VN_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function formatDurationSeconds(totalSec: number): string {
  const safe = Math.max(0, totalSec);
  const h = String(Math.floor(safe / 3600)).padStart(2, '0');
  const m = String(Math.floor((safe % 3600) / 60)).padStart(2, '0');
  const s = String(safe % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

const LiveClock: React.FC<{ checkedInAt?: string | null }> = React.memo(({ checkedInAt }) => {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (checkedInAt) {
    const diffSec = Math.floor((now.getTime() - new Date(checkedInAt).getTime()) / 1000);
    return <>{formatDurationSeconds(diffSec)}</>;
  }

  return <>{fmtTime(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</>;
});

export const HomeView: React.FC<HomeViewProps> = ({
  currentUser,
  organizationName,
  channels,
  tasks,
  docs,
  checkins,
  approvals,
  reminders,
  cloudStats,
  unreadMailCount,
  recentEmails,
  spreadsheets,
  baseTables,
  canDecideApproval,
  getUser,
  onNavigateTab,
  onOpenChannel,
  onToggleCheckin,
  onDecideApproval,
  onToggleTaskDone,
  onToggleReminder,
  onOpenSkill,
  onQuickCreate,
  onOpenWorkday,
}) => {
  const { t, i18n } = useTranslation(['home', 'common']);
  const [vnDateStr, setVnDateStr] = useState(() => VN_DATE_FMT.format(new Date()));
  const [checkinMode, setCheckinMode] = useState<'onsite' | 'wfh' | 'remote'>('onsite');
  const [checkinBusy, setCheckinBusy] = useState(false);
  const [workTab, setWorkTab] = useState<'tasks' | 'reminders'>('tasks');
  const [focusFilter, setFocusFilter] = useState<FocusFilter>('all');
  const [focusExpanded, setFocusExpanded] = useState(false);
  const [showDesk, setShowDesk] = useState(true);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [rejectingApprovalId, setRejectingApprovalId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [taskBusyId, setTaskBusyId] = useState<string | null>(null);
  const [reminderBusyIds, setReminderBusyIds] = useState<Record<string, boolean>>({});
  const reminderInFlightRef = useRef<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [activityFeed, setActivityFeed] = useState<ActivityFeedItem[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const [activityError, setActivityError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = VN_DATE_FMT.format(new Date());
      setVnDateStr((prev) => (prev === next ? prev : next));
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);

  const monthStr = vnDateStr.slice(0, 7);
  const fullDateLabel = useMemo(
    () => fmtDate(new Date(), { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }),
    [vnDateStr, i18n.language],
  );

  const checkinModes: { id: 'onsite' | 'wfh' | 'remote'; label: string }[] = useMemo(
    () => [
      { id: 'onsite', label: t('attendance.modes.onsite') },
      { id: 'wfh', label: t('attendance.modes.wfh') },
      { id: 'remote', label: t('attendance.modes.remote') },
    ],
    [t],
  );

  const priorityLabels: Record<TaskItem['priority'], string> = useMemo(
    () => ({
      urgent: t('priority.urgent'),
      high: t('priority.high'),
      medium: t('priority.medium'),
      low: t('priority.low'),
    }),
    [t],
  );

  const approvalTypeLabels: Record<string, string> = useMemo(
    () => ({
      leave: t('approvalTypes.leave'),
      expense: t('approvalTypes.expense'),
      purchase: t('approvalTypes.purchase'),
      attendance_correction: t('approvalTypes.attendance_correction'),
    }),
    [t],
  );

  useEffect(() => {
    let cancelled = false;
    setCalendarLoading(true);
    setCalendarError(null);
    api
      .getCalendar(monthStr)
      .then((res) => {
        if (!cancelled) {
          setCalendarEvents(Array.isArray(res?.events) ? res.events : []);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setCalendarEvents([]);
          setCalendarError(err?.message || t('errors.loadCalendar'));
        }
      })
      .finally(() => {
        if (!cancelled) setCalendarLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [monthStr]);

  useEffect(() => {
    let cancelled = false;
    setActivityLoading(true);
    setActivityError(null);
    api
      .getActivityFeed(12)
      .then((list) => {
        if (!cancelled) {
          setActivityFeed(Array.isArray(list) ? list : []);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setActivityFeed([]);
          setActivityError(err?.message || t('errors.loadActivity'));
        }
      })
      .finally(() => {
        if (!cancelled) setActivityLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  const openShift = useMemo(
    () => checkins.find((c) => c.user_id === currentUser?.id && !c.checked_out_at),
    [checkins, currentUser?.id],
  );

  const pendingApprovals = useMemo(
    () =>
      approvals.filter(
        (a) =>
          a.status === 'pending' &&
          (a.can_decide ?? (canDecideApproval && a.requester_id !== currentUser?.id)),
      ),
    [approvals, canDecideApproval, currentUser?.id],
  );

  const myTodayTasks = useMemo(() => {
    const priorityRank: Record<TaskItem['priority'], number> = {
      urgent: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    return [...tasks]
      .filter((t) => isOpenTask(t.status) && isMyTask(t, currentUser?.id || ''))
      .sort((a, b) => {
        const aDueTodayOrLate = a.due_date && a.due_date <= vnDateStr ? 0 : 1;
        const bDueTodayOrLate = b.due_date && b.due_date <= vnDateStr ? 0 : 1;
        if (aDueTodayOrLate !== bDueTodayOrLate) return aDueTodayOrLate - bDueTodayOrLate;
        const pDiff = (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2);
        if (pDiff !== 0) return pDiff;
        return (a.due_date || '9999-99-99').localeCompare(b.due_date || '9999-99-99');
      });
  }, [tasks, currentUser?.id, vnDateStr]);

  const sortedTasks = myTodayTasks;

  const openTasksCount = sortedTasks.length;
  const unreadChatCount = useMemo(
    () => channels.reduce((sum, ch) => sum + (ch.unread_count || 0), 0),
    [channels],
  );

  const focusItems = useMemo(() => {
    if (!currentUser?.id) return [] as FocusItem[];
    const me = currentUser.id;
    return triageFocusItems(
      buildFocusInbox(
      {
        tasks: tasks
          .filter((task) => isOpenTask(task.status) && isMyTask(task, me))
          .map((task) => ({
            id: task.id,
            title: task.title,
            status: task.status,
            assignee_id: task.assignee_id,
            mine: true,
            due_at: task.due_date
              ? task.due_date.includes('T')
                ? task.due_date
                : `${task.due_date}T12:00:00+07:00`
              : null,
            priority: task.priority,
          })),
        approvals: pendingApprovals.map((item) => ({
          id: item.id,
          title: item.title,
          status: item.status,
          waiting_user_id: me,
          created_at: item.created_at,
        })),
        mentions: channels
          .filter((ch) => (ch.mention_count || 0) > 0)
          .map((ch) => ({
            id: ch.id,
            title: ch.type === 'dm' ? ch.name : `#${ch.name}`,
            unread: true,
            created_at: ch.last_message_at || new Date().toISOString(),
          })),
      },
      { userId: me, now: new Date(), limit: 80 },
    ),
    );
  }, [tasks, pendingApprovals, channels, currentUser?.id]);

  const filteredFocus = useMemo(
    () => filterFocusItems(focusItems, focusFilter),
    [focusItems, focusFilter],
  );
  const visibleFocus = focusExpanded ? filteredFocus : filteredFocus.slice(0, 6);

  useEffect(() => {
    if (focusFilter === 'all') return;
    if (!focusItems.some((item) => item.reason === focusFilter)) setFocusFilter('all');
  }, [focusItems, focusFilter]);

  function openFocusItem(item: FocusItem) {
    window.dispatchEvent(new CustomEvent('ekoflow:open-notification', { detail: focusOpenTarget(item) }));
  }

  function openTask(taskId: string) {
    window.dispatchEvent(
      new CustomEvent('ekoflow:open-notification', {
        detail: focusOpenTarget({ kind: 'task', source_id: taskId }),
      }),
    );
  }

  function openEvent(eventId: string) {
    window.dispatchEvent(
      new CustomEvent('ekoflow:open-notification', {
        detail: { target_tab: 'calendar', target_type: 'event', target_id: eventId },
      }),
    );
  }

  async function completeTasks(ids: string[]) {
    for (const id of ids) {
      const task = tasks.find((item) => item.id === id);
      if (!task || task.status === 'done') continue;
      await handleToggleTask(task);
    }
  }

  const resolvedReminders = useMemo(
    () =>
      reminders.map((r) => ({
        ...r,
        done: Boolean(r.done),
      })),
    [reminders],
  );
  const pendingRemindersCount = resolvedReminders.filter((r) => !r.done).length;

  const todayEvents = useMemo(
    () =>
      calendarEvents
        .filter((ev) => ev.event_date === vnDateStr)
        .sort((a, b) => (a.start_time || '').localeCompare(b.start_time || '')),
    [calendarEvents, vnDateStr],
  );

  const upcomingEvents = useMemo(() => {
    if (todayEvents.length > 0) return todayEvents;
    return calendarEvents
      .filter((ev) => ev.event_date >= vnDateStr)
      .sort((a, b) => `${a.event_date} ${a.start_time}`.localeCompare(`${b.event_date} ${b.start_time}`))
      .slice(0, 4);
  }, [calendarEvents, todayEvents, vnDateStr]);

  const quickNavApps: { id: NavTab; label: string; meta: string; icon: React.ComponentType<{ className?: string; strokeWidth?: number }> }[] = [
    { id: 'chat', label: 'EkoChat', meta: t('quickNav.chatMeta', { count: channels.length }), icon: MessageSquare },
    { id: 'mail', label: 'EkoMail', meta: t('quickNav.mailMeta', { count: unreadMailCount }), icon: Mail },
    { id: 'calendar', label: 'EkoCalendar', meta: t('quickNav.calendarMeta', { count: todayEvents.length }), icon: CalendarDays },
    { id: 'notes', label: 'EkoDocs', meta: t('quickNav.docsMeta', { count: docs.length }), icon: FileText },
    { id: 'sheets', label: 'EkoSheet', meta: t('quickNav.sheetsMeta', { count: spreadsheets.length }), icon: FileSpreadsheet },
    { id: 'base', label: 'EkoBase', meta: t('quickNav.baseMeta', { count: baseTables.length }), icon: Table2 },
    { id: 'cloud', label: 'EkoDrive', meta: t('quickNav.driveMeta', { count: cloudStats.file_count }), icon: HardDrive },
    { id: 'tasks', label: t('quickNav.tasksLabel'), meta: t('quickNav.tasksMeta', { count: openTasksCount }), icon: CheckSquare },
    { id: 'goals', label: t('quickNav.goalsLabel'), meta: 'OKR & CRM', icon: Target },
    { id: 'attendance', label: t('quickNav.attendanceLabel'), meta: openShift ? t('quickNav.attendanceActive') : t('quickNav.attendanceReady'), icon: Clock },
    { id: 'approvals', label: t('quickNav.approvalsLabel'), meta: t('quickNav.approvalsMeta', { count: pendingApprovals.length }), icon: FileCheck2 },
    { id: 'admin', label: t('quickNav.adminLabel'), meta: t('quickNav.adminMeta'), icon: Shield },
  ];

  async function handleCheckinClick() {
    if (checkinBusy) return;
    setCheckinBusy(true);
    setActionError(null);
    try {
      await onToggleCheckin(checkinMode);
    } catch (err: any) {
      setActionError(err?.message || t('errors.checkinFailed'));
    } finally {
      setCheckinBusy(false);
    }
  }

  async function handleDecide(id: string, status: 'approved' | 'rejected', comment?: string) {
    setApprovalBusyId(id);
    setActionError(null);
    try {
      await onDecideApproval(id, status, comment);
      if (rejectingApprovalId === id) {
        setRejectingApprovalId(null);
        setRejectReason('');
      }
    } catch (err: any) {
      setActionError(err?.message || t('errors.decideApprovalFailed'));
    } finally {
      setApprovalBusyId(null);
    }
  }

  async function handleToggleTask(task: TaskItem) {
    setTaskBusyId(task.id);
    setActionError(null);
    try {
      await onToggleTaskDone(task);
    } catch (err: any) {
      setActionError(err?.message || t('errors.toggleTaskFailed'));
    } finally {
      setTaskBusyId(null);
    }
  }

  async function handleToggleReminderRow(r: ReminderItem) {
    if (reminderInFlightRef.current.has(r.id)) return;
    reminderInFlightRef.current.add(r.id);
    setReminderBusyIds((prev) => ({ ...prev, [r.id]: true }));
    setActionError(null);
    const nextDone = !Boolean(r.done);
    try {
      await onToggleReminder(r.id, nextDone);
    } catch (err: any) {
      setActionError(err?.message || t('errors.toggleReminderFailed'));
    } finally {
      reminderInFlightRef.current.delete(r.id);
      setReminderBusyIds((prev) => {
        const clone = { ...prev };
        delete clone[r.id];
        return clone;
      });
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-workspace)]">
      <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-5">
        {/* Top Cockpit Header */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] tracking-tight truncate">
              {currentUser?.name ? t('header.titleWithName', { name: currentUser.name }) : t('header.title')}
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5 capitalize tabular-nums">
              {organizationName || 'EkoFlow'} · {fullDateLabel}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => onQuickCreate('mail')}
              className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer transition eko-focus"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
              <span>{t('header.composeMail')}</span>
            </button>
            <button
              type="button"
              onClick={() => onQuickCreate('task')}
              className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer transition eko-focus"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
              <span>{t('header.assignTask')}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSkill('approve')}
              className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer transition eko-focus"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
              <span>{t('header.createApproval')}</span>
            </button>
            <button
              type="button"
              onClick={() => onQuickCreate('base')}
              className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer transition eko-focus"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
              <span>{t('header.createBase')}</span>
            </button>
          </div>
        </header>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDesk(true)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
              showDesk ? 'bg-[#0052FF] text-white' : 'border border-[var(--border-hairline)] text-[var(--text-primary)]'
            }`}
          >
            {t('focus.deskTitle')}
          </button>
          <button
            type="button"
            onClick={() => setShowDesk(false)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
              !showDesk ? 'bg-[#0052FF] text-white' : 'border border-[var(--border-hairline)] text-[var(--text-primary)]'
            }`}
          >
            {t('focus.overview')}
          </button>
          {onOpenWorkday && (
            <button
              type="button"
              onClick={onOpenWorkday}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border border-[var(--border-hairline)] text-[var(--text-primary)]"
            >
              {t('workday.openWorkday')}
            </button>
          )}
        </div>

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-xs font-medium bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] border border-[var(--danger)]/20"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              <span className="truncate">{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label={t('aria.dismissError')}
              className="p-1 rounded-lg hover:bg-[var(--bg-surface-hover)] cursor-pointer shrink-0 eko-focus"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          </div>
        )}

        {showDesk && (
          <WorkDesk
            items={focusItems}
            tasks={tasks}
            approvals={pendingApprovals}
            events={todayEvents.map((ev) => ({ id: ev.id, title: ev.title, start_time: ev.start_time }))}
            busyTaskId={taskBusyId}
            busyApprovalId={approvalBusyId}
            onOpen={openFocusItem}
            onOpenEvent={openEvent}
            onToggleTask={handleToggleTask}
            onCompleteTasks={completeTasks}
            onDecide={handleDecide}
          />
        )}

        {!showDesk && (
        <>
        {/* Live Attendance & Telemetry Strip */}
        <section className="bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Clock className="w-[18px] h-[18px]" strokeWidth={1.75} />
              </div>
              <div>
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                  {openShift ? t('attendance.onShiftLabel') : t('attendance.systemTimeLabel')}
                </div>
                <div className="text-base font-bold text-[var(--text-primary)] tabular-nums leading-tight">
                  <LiveClock checkedInAt={openShift?.checked_in_at} />
                </div>
              </div>
            </div>

            <div className="h-7 w-px bg-[var(--border-hairline)] hidden sm:block" />

            <SegmentedTabs
              items={checkinModes}
              value={checkinMode}
              onChange={(m) => setCheckinMode(m)}
              layoutId="home-checkin-mode"
              ariaLabel={t('attendance.modeAriaLabel')}
            />

            <button
              type="button"
              disabled={checkinBusy}
              onClick={handleCheckinClick}
              data-testid="home-checkin-pill"
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition disabled:opacity-60 eko-focus ${
                openShift
                  ? 'bg-[var(--status-success-bg)] text-[var(--status-success-text)] border border-[var(--success)]/25 hover:opacity-90'
                  : 'studio-btn-primary'
              }`}
            >
              <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span className="tabular-nums">
                {openShift
                  ? t('attendance.workingSince', { time: formatTimeShort(openShift.checked_in_at) })
                  : t('attendance.checkInButton')}
              </span>
            </button>
          </div>

          {/* Inline Telemetry Counters */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigateTab('chat')}
              className="px-3 py-2 rounded-lg bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-left cursor-pointer transition eko-focus"
            >
              <div className="text-[10.5px] text-[var(--text-muted)]">{t('telemetry.unreadChat')}</div>
              <div className="text-sm font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                {formatNumber(unreadChatCount)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('mail')}
              className="px-3 py-2 rounded-lg bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-left cursor-pointer transition eko-focus"
            >
              <div className="text-[10.5px] text-[var(--text-muted)]">{t('telemetry.unreadMail')}</div>
              <div className="text-sm font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                {formatNumber(unreadMailCount)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('tasks')}
              className="px-3 py-2 rounded-lg bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-left cursor-pointer transition eko-focus"
            >
              <div className="text-[10.5px] text-[var(--text-muted)]">{t('telemetry.openTasks')}</div>
              <div className="text-sm font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                {formatNumber(openTasksCount)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('cloud')}
              className="px-3 py-2 rounded-lg bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-left cursor-pointer transition eko-focus"
            >
              <div className="text-[10.5px] text-[var(--text-muted)]">{t('telemetry.driveFiles')}</div>
              <div className="text-sm font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                {formatNumber(cloudStats.file_count)} · {formatBytes(cloudStats.physical_bytes)}
              </div>
            </button>
          </div>
        </section>

        {/* EkoFlow Pulse Command Center Hero + Knowledge Graph */}
        <PulseCommandHero onNavigateTab={onNavigateTab} onOpenChannel={onOpenChannel} />

        {/* Compact Quick-Jump App Pill Strip */}
        <section aria-label={t('aria.moduleNav')} className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
          {quickNavApps.map((app) => {
            const Icon = app.icon;
            return (
              <button
                key={app.id}
                type="button"
                onClick={() => onNavigateTab(app.id)}
                data-testid={`workplace-app-${app.id}`}
                className="shrink-0 px-3 py-2 rounded-xl bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] hover:border-[var(--accent)]/45 hover:bg-[var(--bg-surface-hover)] flex items-center gap-2 cursor-pointer transition group eko-focus"
              >
                <Icon className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                <span className="text-xs font-semibold text-[var(--text-primary)]">{app.label}</span>
                <span className="text-[10.5px] text-[var(--text-muted)] tabular-nums">{app.meta}</span>
              </button>
            );
          })}
        </section>

        {/* 12-Col Actionable Cockpit Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Column (7 cols): Approvals + Tasks/Reminders */}
          <div className="lg:col-span-7 space-y-5">
            {/* Pending Approvals For Current User */}
            <SectionCard
              title={t('approvals.title')}
              subtitle={t('approvals.subtitle')}
              headerRight={
                <div className="flex items-center gap-2">
                  <StatusBadge
                    tone={pendingApprovals.length > 0 ? 'warning' : 'neutral'}
                    label={t('approvals.pendingBadge', { count: pendingApprovals.length })}
                    tabular
                  />
                  <button
                    type="button"
                    onClick={() => onNavigateTab('approvals')}
                    className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    {t('approvals.openLink')} <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              }
            >
              {pendingApprovals.length === 0 ? (
                <EmptyState
                  compact
                  icon={FileCheck2}
                  title={t('approvals.emptyTitle')}
                  description={t('approvals.emptyDesc')}
                  action={
                    <button
                      type="button"
                      onClick={() => onOpenSkill('approve')}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer transition"
                    >
                      {t('approvals.createNew')}
                    </button>
                  }
                />
              ) : (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {pendingApprovals.slice(0, 6).map((item) => {
                    const requester = getUser(item.requester_id);
                    const isBusy = approvalBusyId === item.id;
                    return (
                      <div key={item.id} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <StatusBadge
                              tone="accent"
                              label={approvalTypeLabels[item.type] || t('approvalTypes.default')}
                            />
                            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                              {item.title}
                            </span>
                          </div>
                          <div className="text-[11.5px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                            <span>{t('approvals.requester', { name: requester?.name || t('approvals.memberFallback') })}</span>
                            {item.amount_vnd > 0 && (
                              <span className="font-semibold text-[var(--text-primary)]">
                                {formatVnd(item.amount_vnd)}
                              </span>
                            )}
                            {item.date_range && <span>{item.date_range}</span>}
                          </div>
                        </div>

                        {item.can_decide ?? (canDecideApproval && item.requester_id !== currentUser?.id) ? (
                          <div className="flex flex-col items-end gap-1.5 shrink-0 pt-0.5">
                            {rejectingApprovalId === item.id ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={rejectReason}
                                  onChange={(e) => setRejectReason(e.target.value)}
                                  placeholder={t('approvals.rejectReasonPlaceholder')}
                                  className="px-2 py-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] text-[11px] w-36"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectingApprovalId(null);
                                    setRejectReason('');
                                  }}
                                  className="px-2 py-1 rounded-lg border border-[var(--border-hairline)] text-[11px] cursor-pointer"
                                >
                                  {t('approvals.cancel')}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || !rejectReason.trim()}
                                  onClick={() => handleDecide(item.id, 'rejected', rejectReason.trim())}
                                  className="px-2.5 py-1 rounded-lg bg-[var(--status-danger-text)] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                                >
                                  {t('approvals.send')}
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRejectingApprovalId(item.id);
                                    setRejectReason('');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger-text)] text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer transition disabled:opacity-50 eko-focus"
                                >
                                  {t('approvals.reject')}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDecide(item.id, 'approved')}
                                  className="px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-semibold cursor-pointer transition disabled:opacity-50 eko-focus"
                                >
                                  {t('approvals.approve')}
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <StatusBadge tone="warning" label={t('approvals.waitingStatus')} />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </SectionCard>

            {focusItems.length > 0 && (
              <SectionCard title={t('focus.title')} subtitle={t('focus.subtitle')}>
                <div className="flex flex-wrap gap-1 mb-2">
                  {FOCUS_FILTERS.map((key) => {
                    const count = key === 'all' ? focusItems.length : focusItems.filter((item) => item.reason === key).length;
                    if (key !== 'all' && count === 0) return null;
                    const active = focusFilter === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setFocusFilter(key);
                          setFocusExpanded(false);
                        }}
                        className={`px-2 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition ${
                          active
                            ? 'bg-[#F54A45] text-white'
                            : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                        }`}
                      >
                        {t(`focus.${key}`)} {count}
                      </button>
                    );
                  })}
                </div>
                {visibleFocus.length === 0 ? (
                  <p className="px-2.5 py-3 text-xs text-[var(--text-muted)]">{t('focus.empty')}</p>
                ) : (
                  <div className="space-y-1">
                    {visibleFocus.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => openFocusItem(item)}
                        className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-surface-hover)] text-left cursor-pointer transition"
                      >
                        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">{item.title}</span>
                        <span className="text-[11px] font-semibold shrink-0 text-[#F54A45]">{t(`focus.${item.reason}`)}</span>
                      </button>
                    ))}
                  </div>
                )}
                {filteredFocus.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setFocusExpanded((open) => !open)}
                    className="mt-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
                  >
                    {focusExpanded ? t('focus.collapse') : t('focus.more', { count: filteredFocus.length - 6 })}
                  </button>
                )}
              </SectionCard>
            )}

            {/* My Tasks Today & Personal Reminders */}
            <SectionCard
              title={t('tasks.title')}
              subtitle={t('tasks.subtitle')}
              headerRight={
                <div className="flex items-center gap-2">
                  <SegmentedTabs
                    value={workTab}
                    onChange={setWorkTab}
                    layoutId="home-work-tabs"
                    items={[
                      { id: 'tasks', label: t('tasks.tabTasks'), count: openTasksCount },
                      { id: 'reminders', label: t('tasks.tabReminders'), count: pendingRemindersCount },
                    ]}
                  />
                </div>
              }
            >
              {workTab === 'tasks' ? (
                sortedTasks.length === 0 ? (
                  <EmptyState
                    compact
                    icon={CheckSquare}
                    title={t('tasks.emptyTitle')}
                    description={t('tasks.emptyDesc')}
                    action={
                      <button
                        type="button"
                        onClick={() => onQuickCreate('task')}
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer transition"
                      >
                        {t('tasks.createNew')}
                      </button>
                    }
                  />
                ) : (
                  <div className="space-y-1">
                    {sortedTasks.slice(0, 8).map((task) => {
                      const assignee = getUser(task.assignee_id);
                      const pTone = PRIORITY_TONES[task.priority] || PRIORITY_TONES.medium;
                      const pLabel = priorityLabels[task.priority] || priorityLabels.medium;
                      const isBusy = taskBusyId === task.id;
                      const isMine = task.assignee_id === currentUser?.id;
                      return (
                        <div
                          key={task.id}
                          className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-surface-hover)] transition"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleTask(task)}
                              aria-label={t('tasks.markDoneAria', { title: task.title })}
                              className="w-4 h-4 rounded border border-[var(--border-strong)] hover:border-[var(--accent)] flex items-center justify-center shrink-0 cursor-pointer transition disabled:opacity-50 eko-focus"
                            />
                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => openTask(task.id)}
                                className="block w-full text-left text-[13px] font-medium text-[var(--text-primary)] truncate cursor-pointer"
                              >
                                {task.title}
                              </button>
                              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-2 tabular-nums">
                                <span>{isMine ? t('tasks.yours') : assignee?.name || t('tasks.unassigned')}</span>
                                {task.due_date && <span>· {t('tasks.dueDate', { date: task.due_date })}</span>}
                              </div>
                            </div>
                          </div>
                          <StatusBadge tone={pTone} label={pLabel} />
                        </div>
                      );
                    })}
                    <div className="pt-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => onNavigateTab('tasks')}
                        className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                      >
                        {t('tasks.openKanban')} <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                )
              ) : resolvedReminders.length === 0 ? (
                <EmptyState
                  compact
                  icon={BellRing}
                  title={t('reminders.emptyTitle')}
                  description={t('reminders.emptyDesc')}
                  action={
                    <button
                      type="button"
                      onClick={() => onOpenSkill('remind')}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer transition"
                    >
                      {t('reminders.createButton')}
                    </button>
                  }
                />
              ) : (
                <div className="space-y-1">
                  {resolvedReminders.slice(0, 8).map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-surface-hover)] transition"
                    >
                      <button
                        type="button"
                        disabled={Boolean(reminderBusyIds[r.id])}
                        onClick={() => handleToggleReminderRow(r)}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer disabled:opacity-60 eko-focus"
                      >
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition ${
                            r.done
                              ? 'bg-[var(--success)] border-[var(--success)] text-white'
                              : 'border-[var(--border-strong)]'
                          }`}
                        >
                          {r.done && <Check className="w-3 h-3" strokeWidth={2.25} />}
                        </span>
                        <span
                          className={`text-[13px] truncate ${
                            r.done ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-primary)] font-medium'
                          }`}
                        >
                          {r.text}
                        </span>
                      </button>
                      <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                        {formatTimeShort(r.remind_at)}
                      </span>
                    </div>
                  ))}
                  <div className="pt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => onOpenSkill('remind')}
                      className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('reminders.addButton')}
                    </button>
                  </div>
                </div>
              )}
            </SectionCard>
          </div>

          {/* Right Column (5 cols): Today's Calendar + Team Activity */}
          <div className="lg:col-span-5 space-y-5">
            {/* Today's Schedule */}
            <SectionCard
              title={t('calendar.title')}
              subtitle={todayEvents.length > 0 ? t('calendar.subtitleToday') : t('calendar.subtitleUpcoming')}
              headerRight={
                <button
                  type="button"
                  onClick={() => onNavigateTab('calendar')}
                  className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                >
                  {t('calendar.openLink')} <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
              }
            >
              {calendarLoading ? (
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">{t('calendar.loading')}</div>
              ) : calendarError ? (
                <div className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]">
                  <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span>{calendarError}</span>
                </div>
              ) : upcomingEvents.length === 0 ? (
                <EmptyState
                  compact
                  icon={CalendarDays}
                  title={t('calendar.emptyTitle')}
                  description={t('calendar.emptyDesc')}
                />
              ) : (
                <div className="space-y-2">
                  {upcomingEvents.map((ev) => (
                    <div
                      key={ev.id}
                      onClick={() => onNavigateTab('calendar')}
                      className="p-3 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] hover:border-[var(--accent)]/40 cursor-pointer transition space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                          {ev.title}
                        </span>
                        <StatusBadge
                          tone={ev.event_date === vnDateStr ? 'accent' : 'neutral'}
                          label={ev.event_date === vnDateStr ? t('calendar.todayBadge') : ev.event_date}
                          tabular
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" strokeWidth={1.75} />
                          {ev.start_time}–{ev.end_time}
                        </span>
                        {ev.room_or_link && (
                          <span className="inline-flex items-center gap-1 truncate">
                            <MapPin className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                            <span className="truncate">{ev.room_or_link}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>

            {/* Team Activity Feed */}
            <SectionCard
              title={t('activity.title')}
              subtitle={t('activity.subtitle')}
              headerRight={
                recentEmails.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('mail')}
                    className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span className="tabular-nums">{t('activity.newMailBadge', { count: unreadMailCount })}</span>
                  </button>
                ) : undefined
              }
            >
              {activityLoading ? (
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">{t('activity.loading')}</div>
              ) : activityError ? (
                <div className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]">
                  <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span>{activityError}</span>
                </div>
              ) : activityFeed.length === 0 ? (
                <EmptyState
                  compact
                  icon={Activity}
                  title={t('activity.emptyTitle')}
                  description={t('activity.emptyDesc')}
                />
              ) : (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {activityFeed.slice(0, 8).map((item) => {
                    const initials = (item.actor_name || 'EK')
                      .split(/\s+/)
                      .map((w) => w[0])
                      .slice(-2)
                      .join('')
                      .toUpperCase();
                    return (
                      <div key={item.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start gap-2.5">
                        <div
                          className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9.5px] font-bold shrink-0 mt-0.5"
                          style={{ background: item.avatar_color || 'var(--accent)' }}
                        >
                          {initials}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs text-[var(--text-primary)] leading-snug">
                            <span className="font-semibold">{item.actor_name}</span>{' '}
                            <span className="text-[var(--text-secondary)]">{item.verb}</span>
                            {item.target_title ? (
                              <>
                                {' '}
                                <span className="font-medium text-[var(--text-primary)]">{item.target_title}</span>
                              </>
                            ) : null}
                          </div>
                          <div className="text-[10.5px] text-[var(--text-muted)] tabular-nums mt-0.5">
                            {formatTimeShort(item.created_at)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </SectionCard>
          </div>
        </div>
        </>
        )}
      </div>
    </div>
  );
};
