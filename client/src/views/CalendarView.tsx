import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import {
  Building2,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Edit3,
  FileText,
  Link2,
  Lock,
  Mail,
  MapPin,
  MessageSquare,
  Palmtree,
  Plus,
  RefreshCw,
  Repeat,
  Trash2,
  Upload,
  UserCheck,
  Users,
  Video,
  X as XIcon,
} from 'lucide-react';
import { api } from '../api';
import { MotionModal, SegmentedTabs } from '../components/ui';
import { QuickTaskModal, vnTodayIso } from '../components/QuickTaskModal';
import { formatDate, formatTime, getAppTimeZone, getMonthNames, getWeekdayNames, zonedWallToIso } from '../utils/fmt';
import { vnDayKey } from '../utils/vnCalendar';
import type { CalendarEvent, Channel, CloudFile, MeetingRoom, NavTab, TaskItem, TaskProject, User } from '../types';

interface CalendarViewProps {
  users: User[];
  channels: Channel[];
  activeChannelId: string;
  getUser: (id: string | null | undefined) => User | null;
  projects?: TaskProject[];
  cloudFiles?: CloudFile[];
  currentUserId?: string;
  canWriteTask?: boolean;
  onStartHuddle: (channelId: string, title: string) => void;
  onNavigateTab: (tab: NavTab) => void;
  onRefreshChannels?: () => Promise<void> | void;
  onOpenChannel?: (channelId: string) => void;
  initialEventId?: string | null;
  onClearInitialEventId?: () => void;
}

const EVENT_TYPE_STYLE: Record<string, { labelKey: string; bg: string; fg: string }> = {
  meeting: { labelKey: 'eventTypes.meeting', bg: 'rgba(0,82,255,0.12)', fg: '#0052FF' },
  client: { labelKey: 'eventTypes.client', bg: 'rgba(16,185,129,0.14)', fg: '#059669' },
  review: { labelKey: 'eventTypes.review', bg: 'rgba(217,119,6,0.14)', fg: '#D97706' },
  hr: { labelKey: 'eventTypes.hr', bg: 'rgba(11,31,92,0.10)', fg: '#0B1F5C' },
  milestone: { labelKey: 'eventTypes.milestone', bg: 'rgba(245,74,69,0.12)', fg: '#DC2626' },
};

const HOURS = Array.from({ length: 14 }, (_, i) => i + 7); // 07:00..20:00
const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const REMINDER_OPTIONS = [
  { mins: 5, labelKey: 'reminders.m5' },
  { mins: 15, labelKey: 'reminders.m15' },
  { mins: 30, labelKey: 'reminders.m30' },
  { mins: 60, labelKey: 'reminders.h1' },
  { mins: 1440, labelKey: 'reminders.d1' },
];

function addCalendarDaysStr(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function weekDatesFor(anchorDate: string): string[] {
  const [y, m, d] = anchorDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dow = (dt.getUTCDay() + 6) % 7; // 0 = Mon
  return Array.from({ length: 7 }, (_, i) => addCalendarDaysStr(anchorDate, i - dow));
}

function eventOccursOnDate(ev: CalendarEvent, dateStr: string): boolean {
  const sDate = ev.event_date;
  const eDate = ev.end_date || ev.event_date;
  return Boolean(dateStr >= sDate && dateStr <= eDate);
}

function buildRruleString(cfg: {
  freq: 'none' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  byDays: string[];
  monthlyMode: 'monthday' | 'nthday';
  startDate: string;
  endMode: 'never' | 'count' | 'until';
  count: number;
  untilDate: string;
}): string | null {
  if (cfg.freq === 'none') return null;
  const parts = [`FREQ=${cfg.freq}`];
  if (cfg.interval > 1) parts.push(`INTERVAL=${cfg.interval}`);

  if (cfg.freq === 'WEEKLY' && cfg.byDays.length > 0) {
    parts.push(`BYDAY=${cfg.byDays.join(',')}`);
  } else if (cfg.freq === 'MONTHLY' && cfg.monthlyMode === 'nthday' && /^\d{4}-\d{2}-\d{2}$/.test(cfg.startDate)) {
    const [y, m, d] = cfg.startDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const codes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const nth = Math.ceil(d / 7);
    parts.push(`BYDAY=${nth}${codes[dt.getUTCDay()]}`);
  }

  if (cfg.endMode === 'count' && cfg.count > 0) {
    parts.push(`COUNT=${cfg.count}`);
  } else if (cfg.endMode === 'until' && /^\d{4}-\d{2}-\d{2}$/.test(cfg.untilDate)) {
    parts.push(`UNTIL=${cfg.untilDate}`);
  }
  return parts.join(';');
}

function parseRruleToState(rruleStr?: string | null): {
  freq: 'none' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  byDays: string[];
  monthlyMode: 'monthday' | 'nthday';
  endMode: 'never' | 'count' | 'until';
  count: number;
  untilDate: string;
} {
  const def = {
    freq: 'none' as const,
    interval: 1,
    byDays: ['MO'],
    monthlyMode: 'monthday' as const,
    endMode: 'never' as const,
    count: 10,
    untilDate: '',
  };
  if (!rruleStr) return def;
  const map: Record<string, string> = {};
  for (const p of rruleStr.split(';')) {
    const eq = p.indexOf('=');
    if (eq > 0) map[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  const freq = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(map.FREQ)
    ? (map.FREQ as 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY')
    : 'none';
  if (freq === 'none') return def;
  return {
    freq,
    interval: Math.max(1, Number(map.INTERVAL || 1)),
    byDays: map.BYDAY ? map.BYDAY.split(',').map((s) => s.replace(/^[+-]?\d+/, '')) : ['MO'],
    monthlyMode: map.BYDAY && /^[+-]?\d+/.test(map.BYDAY) ? 'nthday' : 'monthday',
    endMode: map.COUNT ? 'count' : map.UNTIL ? 'until' : 'never',
    count: Math.max(1, Number(map.COUNT || 10)),
    untilDate: map.UNTIL && /^\d{4}-\d{2}-\d{2}$/.test(map.UNTIL) ? map.UNTIL : '',
  };
}

export const CalendarView: React.FC<CalendarViewProps> = ({
  users,
  activeChannelId,
  getUser,
  projects = [],
  cloudFiles = [],
  currentUserId = '',
  canWriteTask = true,
  onStartHuddle,
  onNavigateTab,
  onRefreshChannels,
  onOpenChannel,
  initialEventId,
  onClearInitialEventId,
}) => {
  const { t, i18n } = useTranslation('calendar');
  const todayIso = useMemo(() => vnTodayIso(0), []);
  const weekdayNames = useMemo(() => getWeekdayNames('short', true, i18n.language), [i18n.language]);
  const monthNames = useMemo(() => getMonthNames('long', i18n.language), [i18n.language]);
  const fmtDateShort = (dateStr: string) =>
    dateStr ? formatDate(`${dateStr}T05:00:00Z`, undefined, i18n.language) : '';
  const fmtDateFull = (dateStr: string) =>
    dateStr
      ? formatDate(`${dateStr}T05:00:00Z`, { day: '2-digit', month: '2-digit', year: 'numeric' }, i18n.language)
      : '';
  const fmtTimeStr = (dateStr: string, hhmm: string) =>
    hhmm ? formatTime(zonedWallToIso(dateStr || todayIso, hhmm), undefined, i18n.language) : '';
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'day' | 'agenda'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'agenda' : 'month',
  );
  const [month, setMonth] = useState(() => todayIso.slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(() => todayIso);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [taskDeadlines, setTaskDeadlines] = useState<TaskItem[]>([]);
  const [leaveDays, setLeaveDays] = useState<{ id: string; user_id: string; work_date: string; note: string }[]>([]);
  const [loadingCal, setLoadingCal] = useState(false);
  const [calError, setCalError] = useState<string | null>(null);

  const [showMeetings, setShowMeetings] = useState(true);
  const [showDeadlines, setShowDeadlines] = useState(true);
  const [showLeaves, setShowLeaves] = useState(true);

  // Filter / Overlay by user(s)
  const [overlayUserIds, setOverlayUserIds] = useState<string[]>([]);
  const [rooms, setRooms] = useState<MeetingRoom[]>([]);
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [selectedScheduleRoomId, setSelectedScheduleRoomId] = useState<string>('');
  const [roomBookings, setRoomBookings] = useState<CalendarEvent[]>([]);
  const [loadingRoomSchedule, setLoadingRoomSchedule] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomLoc, setNewRoomLoc] = useState('');
  const [newRoomCap, setNewRoomCap] = useState(8);

  // Subscribe .ics link modal & import ref
  const icsInputRef = useRef<HTMLInputElement>(null);
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [subInfo, setSubInfo] = useState<{ token: string; subscribe_path: string; rotated_at: string } | null>(null);
  const [subLoading, setSubLoading] = useState(false);

  const [rsvpsByEvent, setRsvpsByEvent] = useState<Record<string, any[]>>({});
  const [toast, setToast] = useState<string | null>(null);

  // Quick Task Modal state
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [quickTaskDate, setQuickTaskDate] = useState<string>(todayIso);

  // Create / Edit Modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [savingEvent, setSavingEvent] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editingIsRecurring, setEditingIsRecurring] = useState(false);
  const [editingOccurrenceStart, setEditingOccurrenceStart] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [eventDate, setEventDate] = useState(todayIso);
  const [endDate, setEndDate] = useState(todayIso);
  const [allDay, setAllDay] = useState(false);
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('11:00');
  const [eventType, setEventType] = useState<CalendarEvent['event_type']>('meeting');
  const [roomId, setRoomId] = useState<string>('');
  const [roomOrLink, setRoomOrLink] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'busy_only' | 'private'>('public');
  const [reminders, setReminders] = useState<number[]>([15]);
  const [rFreq, setRFreq] = useState<'none' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'>('none');
  const [rInterval, setRInterval] = useState(1);
  const [rByDays, setRByDays] = useState<string[]>(['MO']);
  const [rMonthlyMode, setRMonthlyMode] = useState<'monthday' | 'nthday'>('monthday');
  const [rEndMode, setREndMode] = useState<'never' | 'count' | 'until'>('never');
  const [rCount, setRCount] = useState(8);
  const [rUntilDate, setRUntilDate] = useState('');

  const [desc, setDesc] = useState('');
  const [externalEmails, setExternalEmails] = useState('');
  const [attendeeIds, setAttendeeIds] = useState<string[]>([]);
  const [availability, setAvailability] = useState<{ free_slots: { start: string; end: string }[]; people: any[] } | null>(null);
  const [checkingSlots, setCheckingSlots] = useState(false);

  // Scope modal for recurring edit / delete
  const [scopePrompt, setScopePrompt] = useState<{
    mode: 'edit' | 'delete';
    event: CalendarEvent;
    pendingPayload?: any;
  } | null>(null);

  const showNotice = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  const weekDates = useMemo(() => weekDatesFor(selectedDate), [selectedDate]);

  const cells = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const firstDate = `${month}-01`;
    const firstDow = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const out: { day: number; dateStr: string; inMonth: boolean }[] = [];
    for (let i = firstDow; i > 0; i--) {
      const ds = addCalendarDaysStr(firstDate, -i);
      out.push({ day: Number(ds.slice(8)), dateStr: ds, inMonth: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      out.push({ day: d, dateStr: `${month}-${String(d).padStart(2, '0')}`, inMonth: true });
    }
    while (out.length % 7 !== 0) {
      const ds = addCalendarDaysStr(`${month}-${String(daysInMonth).padStart(2, '0')}`, out.length - firstDow - daysInMonth + 1);
      out.push({ day: Number(ds.slice(8)), dateStr: ds, inMonth: false });
    }
    return out;
  }, [month]);

  const visibleRange = useMemo(() => {
    if (viewMode === 'week') {
      return { from: weekDates[0], to: weekDates[6] };
    }
    if (viewMode === 'day') {
      return { from: selectedDate, to: selectedDate };
    }
    if (viewMode === 'month' && cells.length > 0) {
      return { from: cells[0].dateStr, to: cells[cells.length - 1].dateStr };
    }
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, '0')}` };
  }, [viewMode, weekDates, selectedDate, cells, month]);

  const loadRooms = async () => {
    try {
      const list = await api.getCalendarRooms();
      setRooms(Array.isArray(list) ? list : []);
    } catch (err: any) {
      showNotice(err?.message || t('errors.loadRooms'));
    }
  };

  const loadCalendarRange = async (range = visibleRange, userIds = overlayUserIds) => {
    setLoadingCal(true);
    setCalError(null);
    try {
      const res = await api.getCalendar({
        from: range.from,
        to: range.to,
        user_ids: userIds.length > 0 ? userIds : undefined,
      });
      setEvents(res.events || []);
      setTaskDeadlines(res.taskDeadlines || []);
      setLeaveDays(res.leaveDays || []);
    } catch (err: any) {
      const msg = err?.message || t('errors.loadCalendar');
      setCalError(msg);
      showNotice(msg);
    } finally {
      setLoadingCal(false);
    }
  };

  useEffect(() => {
    loadRooms();
  }, []);

  useEffect(() => {
    loadCalendarRange(visibleRange, overlayUserIds);
  }, [visibleRange.from, visibleRange.to, overlayUserIds.join(',')]);

  useEffect(() => {
    if (!initialEventId) return;
    const stamp = initialEventId.includes('::') ? initialEventId.split('::').slice(1).join('::') : '';
    const parsed = stamp ? Date.parse(stamp) : NaN;
    if (!Number.isFinite(parsed)) return;
    const day = vnDayKey(new Date(parsed));
    setSelectedDate(day);
    setMonth(day.slice(0, 7));
  }, [initialEventId]);

  useEffect(() => {
    if (!initialEventId || events.length === 0) return;
    const ev =
      events.find((e) => e.occurrence_id === initialEventId) ||
      events.find((e) => e.id === initialEventId) ||
      events.find((e) => !initialEventId.includes('::') && e.master_id === initialEventId);
    if (!ev) return;
    if (ev.event_date) {
      setSelectedDate(ev.event_date);
      setMonth(ev.event_date.slice(0, 7));
    }
    openEditModal(ev);
    onClearInitialEventId?.();
  }, [initialEventId, events]);

  const dayEvents = events.filter((e) => eventOccursOnDate(e, selectedDate));
  const dayTasks = taskDeadlines.filter((task) => task.due_date === selectedDate);
  const dayLeaves = leaveDays.filter((l) => l.work_date === selectedDate);

  useEffect(() => {
    for (const ev of dayEvents) {
      if (ev.masked) continue;
      api
        .getCalendarRsvps(ev.master_id || ev.id)
        .then((rows) => setRsvpsByEvent((prev) => ({ ...prev, [ev.master_id || ev.id]: rows || [] })))
        .catch((err: unknown) => {
          console.error('Load calendar RSVPs error:', err);
        });
    }
  }, [selectedDate, events.length]);

  const openQuickTaskFor = (dateStr: string) => {
    if (!canWriteTask) {
      showNotice(t('errors.noTaskPermission'));
      return;
    }
    setQuickTaskDate(dateStr);
    setQuickTaskOpen(true);
  };

  function shiftPeriod(delta: number) {
    if (viewMode === 'week') {
      const nextDate = addCalendarDaysStr(selectedDate, delta * 7);
      setSelectedDate(nextDate);
      setMonth(nextDate.slice(0, 7));
    } else if (viewMode === 'day') {
      const nextDate = addCalendarDaysStr(selectedDate, delta);
      setSelectedDate(nextDate);
      setMonth(nextDate.slice(0, 7));
    } else {
      const [y, m] = month.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      const next = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      setMonth(next);
      setSelectedDate(`${next}-01`);
    }
  }

  function openCreateModal(dateStr = selectedDate) {
    setEditingEventId(null);
    setEditingIsRecurring(false);
    setEditingOccurrenceStart(null);
    setTitle('');
    setEventDate(dateStr);
    setEndDate(dateStr);
    setAllDay(false);
    setStartTime('10:00');
    setEndTime('11:00');
    setEventType('meeting');
    setRoomId(rooms[0]?.id || '');
    setRoomOrLink(rooms[0]?.name || '');
    setVisibility('public');
    setReminders([15]);
    setRFreq('none');
    setRInterval(1);
    setRByDays(['MO']);
    setRMonthlyMode('monthday');
    setREndMode('never');
    setRCount(8);
    setRUntilDate('');
    setDesc('');
    setExternalEmails('');
    setAttendeeIds(users.filter((u) => u.id !== 'u-ekobot').slice(0, 3).map((u) => u.id));
    setAvailability(null);
    setCreateOpen(true);
  }

  function openEditModal(ev: CalendarEvent) {
    if (ev.masked) {
      showNotice(t('notices.privateBusyOnly'));
      return;
    }
    const masterId = ev.master_id || ev.id;
    const rParsed = parseRruleToState(ev.rrule);
    setEditingEventId(masterId);
    setEditingIsRecurring(Boolean(ev.rrule || ev.is_recurring));
    setEditingOccurrenceStart(ev.occurrence_start || ev.start_at || null);
    setTitle(ev.title);
    setEventDate(ev.event_date);
    setEndDate(ev.end_date || ev.event_date);
    setAllDay(Boolean(ev.all_day));
    setStartTime(ev.start_time || '09:00');
    setEndTime(ev.end_time || '10:00');
    setEventType(ev.event_type);
    setRoomId(ev.room_id || '');
    setRoomOrLink(ev.room_or_link || '');
    setVisibility(ev.visibility || 'public');
    setReminders(Array.isArray(ev.reminders) && ev.reminders.length > 0 ? ev.reminders : [15]);
    setRFreq(rParsed.freq);
    setRInterval(rParsed.interval);
    setRByDays(rParsed.byDays);
    setRMonthlyMode(rParsed.monthlyMode);
    setREndMode(rParsed.endMode);
    setRCount(rParsed.count);
    setRUntilDate(rParsed.untilDate);
    setDesc(ev.description || '');
    setAttendeeIds(ev.attendees || []);
    setExternalEmails((ev.external_attendees || []).map((a) => a.email).join(', '));
    setAvailability(null);
    setCreateOpen(true);
  }

  async function findFreeSlots() {
    setCheckingSlots(true);
    try {
      const res = await api.getCalendarAvailability(eventDate, attendeeIds, 60);
      setAvailability(res);
    } catch (err: any) {
      showNotice(err?.message || t('errors.checkAvailability'));
    } finally {
      setCheckingSlots(false);
    }
  }

  async function openRoomCatalogModal(initialRoomId?: string) {
    setRoomModalOpen(true);
    const targetRoomId = initialRoomId || selectedScheduleRoomId || rooms[0]?.id || '';
    setSelectedScheduleRoomId(targetRoomId);
    if (!targetRoomId) return;
    setLoadingRoomSchedule(true);
    try {
      const res = await api.getCalendarRoomSchedule(targetRoomId, visibleRange.from, visibleRange.to);
      setRoomBookings(res.bookings || []);
    } catch (err: any) {
      showNotice(err?.message || t('errors.loadRoomSchedule'));
    } finally {
      setLoadingRoomSchedule(false);
    }
  }

  async function submitEventPayload(payload: any, scope?: 'single' | 'following' | 'all') {
    setSavingEvent(true);
    try {
      let saved: any = null;
      if (editingEventId) {
        saved = await api.patchCalendarEvent(editingEventId, {
          ...payload,
          ...(scope ? { scope, occurrence_start: editingOccurrenceStart } : {}),
        });
        showNotice(t('notices.eventUpdated'));
      } else {
        saved = await api.createCalendarEvent(payload);
        showNotice(t('notices.eventCreated'));
      }
      const invite = saved?.external_invite;
      if (invite && invite.sent === false && invite.reason === 'NO_MAIL_ACCOUNT') {
        showNotice(t('externalGuests.noMailAccount'));
      } else if (invite?.sent && invite.queued) {
        showNotice(t('externalGuests.invitesSent', { count: invite.queued }));
      }
      setScopePrompt(null);
      setCreateOpen(false);
      setSelectedDate(eventDate);
      if (eventDate.slice(0, 7) !== month) setMonth(eventDate.slice(0, 7));
      await loadCalendarRange(visibleRange, overlayUserIds);
    } catch (err: any) {
      showNotice(err?.message || t('errors.saveEvent'));
    } finally {
      setSavingEvent(false);
    }
  }

  async function handleSaveEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      showNotice(t('errors.titleRequired'));
      return;
    }
    const effectiveEndDate = endDate || eventDate;
    if (allDay) {
      if (effectiveEndDate < eventDate) {
        showNotice(t('errors.endDateBeforeStart'));
        return;
      }
    } else {
      const sIso = zonedWallToIso(eventDate, startTime);
      const eIso = zonedWallToIso(effectiveEndDate, endTime);
      if (Date.parse(eIso) <= Date.parse(sIso)) {
        showNotice(t('errors.endTimeBeforeStart'));
        return;
      }
    }

    const rrule = buildRruleString({
      freq: rFreq,
      interval: rInterval,
      byDays: rByDays,
      monthlyMode: rMonthlyMode,
      startDate: eventDate,
      endMode: rEndMode,
      count: rCount,
      untilDate: rUntilDate,
    });

    const payload = {
      title: title.trim(),
      description: desc.trim(),
      event_date: eventDate,
      end_date: effectiveEndDate,
      start_time: startTime,
      end_time: endTime,
      all_day: allDay,
      timezone: getAppTimeZone(),
      event_type: eventType,
      room_id: roomId || null,
      room_or_link: roomOrLink.trim(),
      visibility,
      reminders,
      rrule,
      attendees: attendeeIds,
      external_attendees: externalEmails
        .split(/[\s,;]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    };

    if (editingEventId && editingIsRecurring && editingOccurrenceStart) {
      setScopePrompt({
        mode: 'edit',
        event: { id: editingEventId, title: title.trim(), occurrence_start: editingOccurrenceStart } as CalendarEvent,
        pendingPayload: payload,
      });
      return;
    }

    await submitEventPayload(payload);
  }

  async function handleDeleteEvent(ev: CalendarEvent, scope?: 'single' | 'following' | 'all') {
    const masterId = ev.master_id || ev.id;
    if (!scope && (ev.rrule || ev.is_recurring)) {
      setScopePrompt({ mode: 'delete', event: ev });
      return;
    }
    try {
      await api.deleteCalendarEvent(
        masterId,
        scope ? { scope, occurrence_start: ev.occurrence_start || ev.start_at } : undefined,
      );
      setScopePrompt(null);
      showNotice(t('notices.eventDeleted'));
      await loadCalendarRange(visibleRange, overlayUserIds);
    } catch (err: any) {
      showNotice(err?.message || t('errors.deleteEvent'));
    }
  }

  async function handleImportIcsFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await api.importCalendarIcs(text);
      showNotice(t('notices.icsImported', { count: res.imported, fileName: file.name }));
      await loadCalendarRange(visibleRange, overlayUserIds);
    } catch (err: any) {
      showNotice(err?.message || t('errors.importIcs'));
    } finally {
      e.target.value = '';
    }
  }

  async function openSubscribeModal() {
    setSubscribeOpen(true);
    setSubLoading(true);
    try {
      const info = await api.getCalendarSubscribeToken();
      setSubInfo(info);
    } catch (err: any) {
      showNotice(err?.message || t('errors.loadSubscribeLink'));
    } finally {
      setSubLoading(false);
    }
  }

  const subscribeFullUrl = useMemo(() => {
    if (!subInfo?.subscribe_path) return '';
    if (typeof window === 'undefined') return subInfo.subscribe_path;
    return `${window.location.origin}${subInfo.subscribe_path}`;
  }, [subInfo]);

  return (
    <div className="h-full flex flex-col md:flex-row overflow-y-auto md:overflow-hidden relative">
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-6 z-50 px-4 py-2 rounded-full bg-[#14161B] text-white text-xs font-bold shadow-lg">
          {toast}
        </div>
      )}

      <input ref={icsInputRef} type="file" accept=".ics,text/calendar" onChange={handleImportIcsFile} className="hidden" />

      {/* Main Calendar Stage */}
      <section className="shrink-0 md:shrink md:flex-1 flex flex-col md:overflow-hidden min-w-0">
        <header
          className="px-4 sm:px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <CalendarDays className="w-5 h-5 text-[#0052FF]" />
            <h2 className="text-sm font-extrabold">{t('header.title')}</h2>
            <div className="flex items-center gap-1 ml-1">
              <button
                onClick={() => shiftPeriod(-1)}
                className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
                title={t('header.prevPeriod')}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-num font-bold px-2">
                {viewMode === 'week'
                  ? t('header.dateRange', { from: fmtDateShort(visibleRange.from), to: fmtDateShort(visibleRange.to) })
                  : viewMode === 'day'
                  ? fmtDateFull(selectedDate)
                  : (() => {
                      const [y, m] = month.split('-').map(Number);
                      return t('header.monthYear', { month: monthNames[(m || 1) - 1] || month, year: y });
                    })()}
              </span>
              <button
                onClick={() => shiftPeriod(1)}
                className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
                title={t('header.nextPeriod')}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                data-testid="calendar-today-btn"
                onClick={() => {
                  setMonth(todayIso.slice(0, 7));
                  setSelectedDate(todayIso);
                }}
                className="px-2 py-1 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer ml-1"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                {t('header.today')}
              </button>
            </div>

            <SegmentedTabs
              value={viewMode}
              onChange={(v) => setViewMode(v as 'month' | 'week' | 'day' | 'agenda')}
              items={[
                { id: 'month', label: t('views.month'), dataTestId: 'cal-view-month' },
                { id: 'week', label: t('views.week'), dataTestId: 'cal-view-week' },
                { id: 'day', label: t('views.day'), dataTestId: 'cal-view-day' },
                { id: 'agenda', label: t('views.agenda'), dataTestId: 'cal-view-agenda' },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 w-full sm:w-auto">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
              <button
                onClick={() => setShowMeetings((v) => !v)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0 ${
                  showMeetings ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                }`}
              >
                {t('filters.meetings', { count: events.length })}
              </button>
              <button
                onClick={() => setShowDeadlines((v) => !v)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0 ${
                  showDeadlines ? 'bg-[#10B981] text-white' : 'bg-[var(--bg-subtle)]'
                }`}
              >
                {t('filters.deadlines', { count: taskDeadlines.length })}
              </button>
              <button
                onClick={() => setShowLeaves((v) => !v)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0 ${
                  showLeaves ? 'bg-[#D97706] text-white' : 'bg-[var(--bg-subtle)]'
                }`}
              >
                {t('filters.leaves', { count: leaveDays.length })}
              </button>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
              <button
                type="button"
                data-testid="cal-rooms-btn"
                onClick={() => openRoomCatalogModal()}
                className="px-2 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                title={t('header.roomsTitle')}
              >
                <Building2 className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">{t('header.roomsCount', { count: rooms.length })}</span>
              </button>
              <button
                type="button"
                data-testid="cal-import-ics-btn"
                onClick={() => icsInputRef.current?.click()}
                className="px-2 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                title={t('header.importIcsTitle')}
              >
                <Upload className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{t('header.importIcs')}</span>
              </button>
              <button
                type="button"
                data-testid="cal-subscribe-ics-btn"
                onClick={openSubscribeModal}
                className="px-2 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                title={t('header.subscribeIcsTitle')}
              >
                <Link2 className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{t('header.subscribeIcs')}</span>
              </button>
              <button
                type="button"
                data-testid="cal-export-ics-btn"
                onClick={() => {
                  api.downloadCalendarIcs().catch((err) => showNotice(err?.message || t('errors.loadSubscribeLink')));
                }}
                className="px-2 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                title={t('header.exportIcsTitle')}
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t('header.exportIcs')}</span>
              </button>
              <button
                onClick={() => openCreateModal(selectedDate)}
                data-testid="calendar-new-btn"
                className="studio-btn-primary rounded-lg px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> {t('header.createEvent')}
              </button>
            </div>
          </div>
        </header>

        {/* Teammate / Group Free-Busy Overlay Filter Bar */}
        <div
          className="px-4 sm:px-5 py-1.5 border-b flex items-center gap-1.5 overflow-x-auto no-scrollbar text-[11px] shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
        >
          <span className="font-bold shrink-0 flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
            <Users className="w-3 h-3" /> {t('overlay.label')}
          </span>
          <button
            type="button"
            onClick={() => setOverlayUserIds([])}
            className={`px-2 py-0.5 rounded-full border font-semibold cursor-pointer shrink-0 ${
              overlayUserIds.length === 0 ? 'bg-[var(--accent-soft)] text-[#0052FF] border-[#0052FF]/35' : ''
            }`}
            style={overlayUserIds.length === 0 ? undefined : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            {t('overlay.allTeam')}
          </button>
          <button
            type="button"
            onClick={() => currentUserId && setOverlayUserIds([currentUserId])}
            className={`px-2 py-0.5 rounded-full border font-semibold cursor-pointer shrink-0 ${
              overlayUserIds.length === 1 && overlayUserIds[0] === currentUserId
                ? 'bg-[var(--accent-soft)] text-[#0052FF] border-[#0052FF]/35'
                : ''
            }`}
            style={
              overlayUserIds.length === 1 && overlayUserIds[0] === currentUserId
                ? undefined
                : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
            }
          >
            {t('overlay.myCalendar')}
          </button>
          {users
            .filter((u) => u.id !== 'u-ekobot' && u.id !== currentUserId)
            .slice(0, 8)
            .map((u) => {
              const active = overlayUserIds.includes(u.id);
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() =>
                    setOverlayUserIds((prev) => (active ? prev.filter((id) => id !== u.id) : [...prev, u.id]))
                  }
                  className={`px-2 py-0.5 rounded-full border font-semibold cursor-pointer shrink-0 ${
                    active ? 'bg-[#0052FF] text-white border-[#0052FF]' : ''
                  }`}
                  style={active ? undefined : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
                >
                  {u.name}
                </button>
              );
            })}
          {loadingCal && (
            <span className="ml-auto text-[10.5px] shrink-0" style={{ color: 'var(--text-muted)' }}>
              {t('status.loading')}
            </span>
          )}
        </div>

        {calError && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-rose-300 bg-rose-500/10 text-rose-600 text-xs flex items-center justify-between">
            <span>{calError}</span>
            <button
              type="button"
              onClick={() => loadCalendarRange(visibleRange, overlayUserIds)}
              className="font-bold underline cursor-pointer"
            >
              {t('actions.retry')}
            </button>
          </div>
        )}

        <div className="flex-1 overflow-x-auto lg:overflow-auto p-2.5 sm:p-4 min-w-0">
          {viewMode === 'month' && (
            <div className="studio-card rounded-xl overflow-hidden w-full" data-testid="calendar-grid">
              <div
                className="grid grid-cols-[repeat(7,minmax(0,1fr))] border-b text-[11px] font-bold uppercase text-center"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)', color: 'var(--text-muted)' }}
              >
                {weekdayNames.map((d, idx) => (
                  <div key={idx} className="py-1.5 sm:py-2 border-r last:border-r-0" style={{ borderColor: 'var(--border-subtle)' }}>
                    {d}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-[repeat(7,minmax(0,1fr))]">
                {cells.map((cell, idx) => {
                  const active = cell.dateStr === selectedDate;
                  const isToday = cell.dateStr === todayIso;
                  const cellEvents = showMeetings ? events.filter((e) => eventOccursOnDate(e, cell.dateStr)) : [];
                  const cellTasks = showDeadlines ? taskDeadlines.filter((task) => task.due_date === cell.dateStr) : [];
                  const cellLeaves = showLeaves ? leaveDays.filter((l) => l.work_date === cell.dateStr) : [];
                  return (
                    <div
                      key={idx}
                      data-testid={`calendar-day-cell-${cell.dateStr}`}
                      onClick={() => {
                        setSelectedDate(cell.dateStr);
                        if (!cell.inMonth) setMonth(cell.dateStr.slice(0, 7));
                      }}
                      onDoubleClick={() => openQuickTaskFor(cell.dateStr)}
                      className={`group relative min-h-14 sm:min-h-24 p-1 sm:p-1.5 border-r border-b last:border-r-0 space-y-0.5 sm:space-y-1 cursor-pointer transition min-w-0 ${
                        active ? 'ring-2 ring-inset ring-[#0052FF]' : ''
                      }`}
                      style={{
                        borderColor: 'var(--border-subtle)',
                        background: active
                          ? 'var(--accent-soft)'
                          : cell.inMonth
                          ? 'var(--bg-canvas)'
                          : 'var(--bg-subtle)',
                        opacity: cell.inMonth ? 1 : 0.72,
                      }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`text-[11px] font-num font-bold leading-none ${
                            isToday
                              ? 'w-5 h-5 rounded-full bg-[#0052FF] text-white inline-flex items-center justify-center'
                              : active
                              ? 'text-[#0052FF]'
                              : ''
                          }`}
                          style={!isToday && !active ? { color: 'var(--text-muted)' } : undefined}
                        >
                          {cell.day}
                        </span>
                        {canWriteTask && (
                          <button
                            type="button"
                            data-testid={`cal-cell-add-task-${cell.dateStr}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(cell.dateStr);
                              openQuickTaskFor(cell.dateStr);
                            }}
                            title={t('grid.addTaskTitle')}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 sm:inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[9.5px] font-bold bg-[var(--accent-soft)] text-[#0052FF] hover:bg-[#0052FF] hover:text-white transition cursor-pointer"
                          >
                            {t('grid.addTaskShort')}
                          </button>
                        )}
                      </div>
                      {cellEvents.slice(0, 2).map((ev) => {
                        const st = EVENT_TYPE_STYLE[ev.event_type] || EVENT_TYPE_STYLE.meeting;
                        return (
                          <div
                            key={ev.occurrence_id || ev.id}
                            className="px-1.5 py-0.5 rounded text-[10px] font-bold truncate flex items-center gap-1"
                            style={
                              ev.masked
                                ? { background: 'var(--bg-surface-2)', color: 'var(--text-muted)' }
                                : { background: st.bg, color: st.fg }
                            }
                          >
                            {ev.masked && <Lock className="w-2.5 h-2.5 shrink-0" />}
                            <span className="truncate">
                              {ev.all_day ? t('event.allDay') : fmtTimeStr(ev.event_date, ev.start_time)} {ev.title}
                            </span>
                          </div>
                        );
                      })}
                      {cellTasks.slice(0, 1).map((task) => (
                        <div key={task.id} className="px-1.5 py-0.5 rounded text-[10px] font-semibold truncate bg-emerald-500/12 text-[#059669]">
                          ✓ {task.title}
                        </div>
                      ))}
                      {cellLeaves.slice(0, 1).map((l) => (
                        <div key={l.id} className="px-1.5 py-0.5 rounded text-[10px] font-semibold truncate bg-amber-500/12 text-[#D97706]">
                          {t('grid.leaveLabel', { name: getUser(l.user_id)?.name || '' })}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {viewMode === 'week' && (
            <div className="grid grid-cols-7 gap-2 min-w-[680px]" data-testid="calendar-week-view">
              {weekDates.map((dStr, idx) => {
                const active = dStr === selectedDate;
                const dEvents = showMeetings ? events.filter((e) => eventOccursOnDate(e, dStr)) : [];
                const dTasks = showDeadlines ? taskDeadlines.filter((task) => task.due_date === dStr) : [];
                return (
                  <div
                    key={dStr}
                    onClick={() => setSelectedDate(dStr)}
                    onDoubleClick={() => openQuickTaskFor(dStr)}
                    className={`group rounded-xl border p-2.5 min-h-[320px] space-y-2 cursor-pointer ${
                      active ? 'ring-2 ring-[#0052FF]' : ''
                    }`}
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                  >
                    <div className="pb-1.5 border-b flex items-center justify-between text-xs font-bold" style={{ borderColor: 'var(--border-hairline)' }}>
                      <span>{weekdayNames[idx]}</span>
                      <div className="flex items-center gap-1">
                        {canWriteTask && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(dStr);
                              openQuickTaskFor(dStr);
                            }}
                            title={t('grid.createTaskTitle')}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 px-1 py-0.5 rounded text-[9.5px] font-bold bg-[var(--accent-soft)] text-[#0052FF] hover:bg-[#0052FF] hover:text-white cursor-pointer transition"
                          >
                            {t('grid.addTaskShort')}
                          </button>
                        )}
                        <span className="tabular-nums text-[11px]" style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }}>
                          {fmtDateShort(dStr)}
                        </span>
                      </div>
                    </div>
                    {dEvents.map((ev) => {
                      const st = EVENT_TYPE_STYLE[ev.event_type] || EVENT_TYPE_STYLE.meeting;
                      return (
                        <div
                          key={ev.occurrence_id || ev.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDate(dStr);
                            openEditModal(ev);
                          }}
                          className="p-2 rounded-lg text-[11px] space-y-0.5 cursor-pointer hover:opacity-90"
                          style={
                            ev.masked
                              ? { background: 'var(--bg-surface-2)', color: 'var(--text-muted)' }
                              : { background: st.bg, color: st.fg }
                          }
                        >
                          <div className="font-bold truncate flex items-center gap-1">
                            {ev.is_recurring && <Repeat className="w-3 h-3 shrink-0" />}
                            <span className="truncate">{ev.title}</span>
                          </div>
                          <div className="tabular-nums text-[10px] opacity-85">
                            {ev.all_day ? t('event.allDay') : `${fmtTimeStr(ev.event_date, ev.start_time)}–${fmtTimeStr(ev.end_date || ev.event_date, ev.end_time)}`}
                          </div>
                        </div>
                      );
                    })}
                    {dTasks.map((task) => (
                      <div key={task.id} className="px-2 py-1 rounded-lg text-[10.5px] font-semibold truncate bg-emerald-500/12 text-[#059669]">
                        ✓ {task.title}
                      </div>
                    ))}
                    {dEvents.length === 0 && dTasks.length === 0 && (
                      <div className="text-[11px] py-4 text-center" style={{ color: 'var(--text-muted)' }}>{t('week.emptyHint')}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {viewMode === 'day' && (
            <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }} data-testid="calendar-day-view">
              {HOURS.map((hr) => {
                const startStr = `${String(hr).padStart(2, '0')}:00`;
                const endStr = `${String(Math.min(23, hr + 1)).padStart(2, '0')}:00`;
                const hh = `${String(hr).padStart(2, '0')}:`;
                const slotEvents = dayEvents.filter((ev) => ev.start_time.startsWith(hh) || (hr === 7 && ev.all_day));
                return (
                  <div
                    key={hr}
                    onClick={() => {
                      openCreateModal(selectedDate);
                      setStartTime(startStr);
                      setEndTime(endStr);
                    }}
                    className="group flex items-stretch min-h-[56px] cursor-pointer hover:bg-[var(--bg-hover)]/50 transition"
                  >
                    <div className="w-16 shrink-0 p-2.5 text-xs tabular-nums font-semibold border-r" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                      {fmtTimeStr(selectedDate, startStr)}
                    </div>
                    <div className="flex-1 p-2 flex flex-wrap items-center gap-2">
                      {slotEvents.map((ev) => {
                        const st = EVENT_TYPE_STYLE[ev.event_type] || EVENT_TYPE_STYLE.meeting;
                        return (
                          <div
                            key={ev.occurrence_id || ev.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditModal(ev);
                            }}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold hover:opacity-90 cursor-pointer flex items-center gap-1"
                            style={ev.masked ? { background: 'var(--bg-surface-2)', color: 'var(--text-muted)' } : { background: st.bg, color: st.fg }}
                          >
                            {ev.is_recurring && <Repeat className="w-3 h-3" />}
                            <span>{ev.all_day ? t('event.allDay') : `${fmtTimeStr(ev.event_date, ev.start_time)}–${fmtTimeStr(ev.end_date || ev.event_date, ev.end_time)}`} · {ev.title}</span>
                          </div>
                        );
                      })}
                      {slotEvents.length === 0 && (
                        <span className="opacity-0 group-hover:opacity-100 text-[11px] font-medium transition" style={{ color: 'var(--text-muted)' }}>
                          {t('day.createAtTime', { time: fmtTimeStr(selectedDate, startStr) })}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {viewMode === 'agenda' && (
            <div className="space-y-2 max-w-2xl" data-testid="calendar-agenda-view">
              {events
                .slice()
                .sort((a, b) => `${a.event_date} ${a.start_time}`.localeCompare(`${b.event_date} ${b.start_time}`))
                .map((ev) => {
                  const st = EVENT_TYPE_STYLE[ev.event_type] || EVENT_TYPE_STYLE.meeting;
                  return (
                    <div
                      key={ev.occurrence_id || ev.id}
                      onClick={() => setSelectedDate(ev.event_date)}
                      className="rounded-xl border p-3.5 flex items-center justify-between gap-3 cursor-pointer hover:border-[#0052FF]"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold" style={{ background: st.bg, color: st.fg }}>
                            {ev.masked ? t('visibility.private') : t(st.labelKey)}
                          </span>
                          <span className="text-xs font-bold truncate">{ev.title}</span>
                        </div>
                        <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          {fmtDateFull(ev.event_date)} · {ev.all_day ? t('event.allDay') : `${fmtTimeStr(ev.event_date, ev.start_time)}–${fmtTimeStr(ev.end_date || ev.event_date, ev.end_time)}`}
                          {ev.room_or_link ? ` · ${ev.room_or_link}` : ''}
                        </div>
                      </div>
                      {!ev.masked && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditModal(ev);
                          }}
                          className="px-2.5 py-1 rounded-lg border text-xs font-semibold shrink-0 cursor-pointer"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          {t('actions.edit')}
                        </button>
                      )}
                    </div>
                  );
                })}
              {events.length === 0 && (
                <div className="rounded-xl border p-8 text-center text-xs" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                  {t('agenda.empty')}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Right Day Agenda & RSVP Panel */}
      <aside className="w-full md:w-[275px] xl:w-[315px] shrink-0 border-t md:border-t-0 md:border-l studio-sidebar p-4 md:overflow-y-auto space-y-4">
        <div className="flex items-center justify-between pb-2 border-b gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#0052FF]">{t('sidebar.dayAgenda')}</div>
            <div className="text-base font-extrabold font-num">{fmtDateFull(selectedDate)}</div>
          </div>
          <div className="flex items-center gap-1.5">
            {canWriteTask && (
              <button
                type="button"
                data-testid="cal-new-task-btn"
                onClick={() => openQuickTaskFor(selectedDate)}
                title={t('sidebar.addTaskTitle')}
                className="px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] hover:bg-[#0052FF] hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5" /> {t('sidebar.addTask')}
              </button>
            )}
            <button
              type="button"
              data-testid="cal-new-event-day-btn"
              onClick={() => openCreateModal(selectedDate)}
              title={t('sidebar.addEventTitle')}
              className="px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer transition"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <Plus className="w-3.5 h-3.5" /> {t('sidebar.addEvent')}
            </button>
          </div>
        </div>

        {/* Meetings */}
        <div className="space-y-2.5">
          <div className="text-[11px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            {t('sidebar.eventsCount', { count: dayEvents.length })}
          </div>
          {dayEvents.length === 0 ? (
            <div className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>{t('sidebar.noEvents')}</div>
          ) : (
            dayEvents.map((ev) => {
              const st = EVENT_TYPE_STYLE[ev.event_type] || EVENT_TYPE_STYLE.meeting;
              const masterId = ev.master_id || ev.id;
              const rsvps = rsvpsByEvent[masterId] || [];
              if (ev.masked) {
                return (
                  <div key={ev.occurrence_id || ev.id} className="studio-card rounded-xl p-3 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
                      <Lock className="w-3.5 h-3.5" /> {t('event.busyPrivate')}
                    </div>
                    <div className="text-[11px] font-num flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <Clock className="w-3 h-3" /> {ev.all_day ? t('event.allDay') : `${fmtTimeStr(ev.event_date, ev.start_time)} – ${fmtTimeStr(ev.end_date || ev.event_date, ev.end_time)}`}
                    </div>
                  </div>
                );
              }
              return (
                <div key={ev.occurrence_id || ev.id} className="studio-card rounded-xl p-3 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold" style={{ background: st.bg, color: st.fg }}>
                        {t(st.labelKey)}
                      </span>
                      {ev.is_recurring && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--bg-subtle)] flex items-center gap-0.5" style={{ color: 'var(--text-muted)' }}>
                          <Repeat className="w-2.5 h-2.5" /> {t('event.recurringBadge')}
                        </span>
                      )}
                      {ev.visibility && ev.visibility !== 'public' && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--bg-subtle)] flex items-center gap-0.5" style={{ color: 'var(--text-muted)' }}>
                          <Lock className="w-2.5 h-2.5" /> {ev.visibility === 'private' ? t('visibility.private') : t('visibility.busyOnly')}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(ev)}
                        title={t('sidebar.editEventTitle')}
                        className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDeleteEvent(ev)}
                        className="p-1 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                        title={t('sidebar.deleteEventTitle')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xs font-extrabold">{ev.title}</div>
                  {ev.description && <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{ev.description}</div>}
                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />{' '}
                      {ev.all_day
                        ? ev.end_date && ev.end_date !== ev.event_date
                          ? t('event.allDayRange', { from: fmtDateFull(ev.event_date), to: fmtDateFull(ev.end_date) })
                          : t('event.allDay')
                        : `${fmtTimeStr(ev.event_date, ev.start_time)} – ${fmtTimeStr(ev.end_date || ev.event_date, ev.end_time)}${ev.end_date && ev.end_date !== ev.event_date ? ` (+${fmtDateShort(ev.end_date)})` : ''}`}
                    </span>
                    {ev.room_or_link && <span className="flex items-center gap-1 truncate"><MapPin className="w-3 h-3 shrink-0" /> {ev.room_or_link}</span>}
                  </div>
                  {Array.isArray(ev.external_attendees) && ev.external_attendees.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 text-[10.5px]" data-testid="cal-external-statuses">
                      <Mail className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />
                      {ev.external_attendees.map((g) => (
                        <span
                          key={g.email}
                          title={g.email}
                          className="px-1.5 py-0.5 rounded font-semibold"
                          style={{
                            background: 'var(--bg-subtle)',
                            color: g.status === 'accepted' ? '#16A34A' : g.status === 'declined' ? '#DC2626' : g.status === 'tentative' ? '#D97706' : 'var(--text-muted)',
                          }}
                        >
                          {(g.name || g.email)} · {t(`externalGuests.status.${g.status}`)}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* RSVP Bar */}
                  <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                    <div className="flex items-center gap-1 text-[10.5px]">
                      {([
                        ['accepted', t('rsvp.actions.accepted'), Check],
                        ['tentative', t('rsvp.actions.tentative'), Clock],
                        ['declined', t('rsvp.actions.declined'), XIcon],
                      ] as const).map(([stKey, lbl, Icon]) => (
                        <button
                          key={stKey}
                          type="button"
                          data-testid={`rsvp-${masterId}-${stKey}`}
                          onClick={async () => {
                            try {
                              await api.submitCalendarRsvp(masterId, stKey);
                              const fresh = await api.getCalendarRsvps(masterId);
                              setRsvpsByEvent((prev) => ({ ...prev, [masterId]: fresh }));
                              showNotice(t('notices.rsvpSent', { status: lbl }));
                            } catch (err: any) {
                              showNotice(err?.message || t('errors.sendRsvp'));
                            }
                          }}
                          className="flex-1 py-1 px-1.5 rounded-lg border text-[10.5px] font-semibold flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <Icon className="w-3 h-3" /> {lbl}
                        </button>
                      ))}
                    </div>
                    {rsvps.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {rsvps.map((r) => (
                          <span
                            key={r.user_id}
                            className="px-1.5 py-0.5 rounded text-[10px]"
                            style={{
                              background:
                                r.status === 'accepted'
                                  ? 'var(--status-success-bg)'
                                  : r.status === 'declined'
                                  ? 'var(--status-danger-bg)'
                                  : 'var(--bg-surface-2)',
                              color:
                                r.status === 'accepted'
                                  ? 'var(--status-success-text)'
                                  : r.status === 'declined'
                                  ? 'var(--status-danger-text)'
                                  : 'var(--text-muted)',
                            }}
                          >
                            {r.name}: {r.status === 'accepted' ? t('rsvp.status.accepted') : r.status === 'declined' ? t('rsvp.status.declined') : r.status === 'tentative' ? t('rsvp.status.tentative') : t('rsvp.status.pending')}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => {
                        onStartHuddle(activeChannelId, t('sidebar.huddleTitle', { title: ev.title }));
                        onNavigateTab('chat');
                      }}
                      className="py-1.5 px-2 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] text-[11px] font-bold flex items-center justify-center gap-1 hover:bg-[#0052FF] hover:text-white cursor-pointer transition"
                    >
                      <Video className="w-3.5 h-3.5" /> {t('sidebar.openHuddle')}
                    </button>
                    <button
                      type="button"
                      data-testid="cal-minutes-btn"
                      onClick={async () => {
                        try {
                          const res = await api.createMeetingMinutesDoc(masterId);
                          await loadCalendarRange(visibleRange, overlayUserIds);
                          showNotice(res.created ? t('notices.minutesCreated') : t('notices.minutesReady'));
                          onNavigateTab('notes');
                        } catch (err: any) {
                          showNotice(err?.message || t('errors.createMinutes'));
                        }
                      }}
                      className="py-1.5 px-2 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <FileText className="w-3.5 h-3.5" /> {t('sidebar.meetingMinutes')}
                    </button>
                    <button
                      type="button"
                      data-testid="cal-checkin-btn"
                      onClick={async () => {
                        try {
                          const res = await api.checkinCalendarEvent(masterId);
                          showNotice(t('notices.checkedIn', { count: res.checkins.length }));
                        } catch (err: any) {
                          showNotice(err?.message || t('errors.checkin'));
                        }
                      }}
                      className="py-1.5 px-2 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)] text-[#0F9D76] cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <UserCheck className="w-3.5 h-3.5" /> {t('sidebar.checkin')}
                    </button>
                    <button
                      type="button"
                      data-testid="cal-create-chat-btn"
                      onClick={async () => {
                        try {
                          const res = await api.createCalendarChat(masterId);
                          await onRefreshChannels?.();
                          showNotice(t('notices.chatCreated'));
                          if (res?.channel?.id) onOpenChannel?.(res.channel.id);
                        } catch (err: any) {
                          showNotice(err?.message || t('errors.createChat'));
                        }
                      }}
                      className="py-1.5 px-2 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-[#0052FF]" /> {t('sidebar.meetingChat')}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Task Deadlines */}
        <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between">
            <div className="text-[11px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('sidebar.taskDeadlinesCount', { count: dayTasks.length })}
            </div>
            {canWriteTask && (
              <button
                type="button"
                onClick={() => openQuickTaskFor(selectedDate)}
                className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
              >
                {t('sidebar.addTaskLink')}
              </button>
            )}
          </div>
          {dayTasks.length === 0 ? (
            <div className="text-xs py-1" style={{ color: 'var(--text-muted)' }}>
              {t('sidebar.noTasks')}
            </div>
          ) : (
            dayTasks.map((task) => {
              const isDone = task.status === 'done';
              return (
                <div
                  key={task.id}
                  onClick={() => onNavigateTab('tasks')}
                  className="w-full studio-card rounded-xl p-2.5 text-left flex items-center gap-2 hover:border-[#0052FF] cursor-pointer transition"
                >
                  <button
                    type="button"
                    data-testid={`cal-task-toggle-${task.id}`}
                    title={isDone ? t('sidebar.markUndone') : t('sidebar.markDone')}
                    onClick={async (e) => {
                      e.stopPropagation();
                      const nextStatus = isDone ? 'todo' : 'done';
                      try {
                        await api.patchTask(task.id, { status: nextStatus });
                        await loadCalendarRange(visibleRange, overlayUserIds);
                        showNotice(nextStatus === 'done' ? t('notices.taskCompleted', { title: task.title }) : t('notices.taskReopened', { title: task.title }));
                      } catch (err: any) {
                        showNotice(err?.message || t('errors.updateTaskStatus'));
                      }
                    }}
                    className={`w-4.5 h-4.5 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition ${
                      isDone
                        ? 'bg-[#10B981] border-[#10B981] text-white'
                        : 'border-[var(--border-subtle)] hover:border-[#0052FF]'
                    }`}
                  >
                    {isDone && <Check className="w-2.5 h-2.5" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className={`text-xs font-bold truncate ${isDone ? 'line-through opacity-60' : ''}`}>{task.title}</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {t('sidebar.assignee', { name: getUser(task.assignee_id)?.name || t('sidebar.teamFallback') })}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Leaves */}
        {dayLeaves.length > 0 && (
          <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-[11px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('sidebar.leavesCount', { count: dayLeaves.length })}
            </div>
            {dayLeaves.map((l) => (
              <div key={l.id} className="studio-card rounded-xl p-2.5 flex items-center gap-2 text-xs">
                <Palmtree className="w-4 h-4 text-[#D97706] shrink-0" />
                <span><strong>{getUser(l.user_id)?.name}</strong> · {l.note || t('sidebar.leaveFallback')}</span>
              </div>
            ))}
          </div>
        )}
      </aside>

      {/* Create / Edit Event Modal */}
      <MotionModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={editingEventId ? t('modal.editTitle') : t('modal.createTitle')}
        size="lg"
      >
        <form onSubmit={handleSaveEvent} className="space-y-3 text-xs">
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            data-testid="cal-title-input"
            placeholder={t('modal.titlePlaceholder')}
            className="studio-input w-full rounded-xl px-3 py-2 text-xs font-semibold"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
              <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
              <span>{t('modal.allDayLabel')}</span>
            </label>
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as any)}
              data-testid="cal-visibility-select"
              className="studio-input rounded-lg px-2.5 py-1 text-xs font-semibold"
            >
              <option value="public">{t('visibility.public')}</option>
              <option value="busy_only">{t('visibility.busyOnly')}</option>
              <option value="private">{t('visibility.private')}</option>
            </select>
          </div>

          <div className={`grid gap-2 ${allDay ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
            <div>
              <label className="block text-[10px] font-semibold mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('modal.startDate')}</label>
              <input
                type="date"
                value={eventDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setEventDate(val);
                  if (!endDate || endDate < val) setEndDate(val);
                }}
                className="studio-input w-full rounded-xl px-2 py-2 text-xs font-num"
              />
            </div>
            {!allDay && (
              <div>
                <label className="block text-[10px] font-semibold mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('modal.startTime')}</label>
                <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="studio-input w-full rounded-xl px-2 py-2 text-xs font-num" />
              </div>
            )}
            <div>
              <label className="block text-[10px] font-semibold mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('modal.endDate')}</label>
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="studio-input w-full rounded-xl px-2 py-2 text-xs font-num" />
            </div>
            {!allDay && (
              <div>
                <label className="block text-[10px] font-semibold mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('modal.endTime')}</label>
                <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="studio-input w-full rounded-xl px-2 py-2 text-xs font-num" />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select value={eventType} onChange={(e) => setEventType(e.target.value as any)} className="studio-input rounded-xl px-2.5 py-2 text-xs">
              <option value="meeting">{t('eventTypes.meeting')}</option>
              <option value="client">{t('eventTypes.client')}</option>
              <option value="review">{t('eventTypes.review')}</option>
              <option value="hr">{t('eventTypes.hr')}</option>
              <option value="milestone">{t('eventTypes.milestone')}</option>
            </select>
            <select
              value={roomId}
              data-testid="cal-room-select"
              onChange={(e) => {
                const id = e.target.value;
                setRoomId(id);
                const found = rooms.find((r) => r.id === id);
                if (found) setRoomOrLink(found.name);
              }}
              className="studio-input rounded-xl px-2.5 py-2 text-xs"
            >
              <option value="">{t('modal.noRoomOption')}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {t('modal.roomCapacityOption', { name: r.name, capacity: r.capacity })}
                </option>
              ))}
            </select>
            <input value={roomOrLink} onChange={(e) => setRoomOrLink(e.target.value)} placeholder={t('modal.roomOrLinkPlaceholder')} className="studio-input rounded-xl px-2.5 py-2 text-xs" />
          </div>

          {/* RRULE Recurrence Builder */}
          <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                <Repeat className="w-3.5 h-3.5 text-[#0052FF]" /> {t('recurrence.label')}
              </span>
              <select
                value={rFreq}
                onChange={(e) => setRFreq(e.target.value as any)}
                data-testid="cal-rrule-freq"
                className="studio-input rounded-lg px-2.5 py-1 text-xs font-semibold"
              >
                <option value="none">{t('recurrence.freq.none')}</option>
                <option value="DAILY">{t('recurrence.freq.daily')}</option>
                <option value="WEEKLY">{t('recurrence.freq.weekly')}</option>
                <option value="MONTHLY">{t('recurrence.freq.monthly')}</option>
                <option value="YEARLY">{t('recurrence.freq.yearly')}</option>
              </select>
            </div>
            {rFreq !== 'none' && (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{t('recurrence.every')}</span>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={rInterval}
                    onChange={(e) => setRInterval(Math.max(1, Number(e.target.value) || 1))}
                    className="studio-input w-14 rounded-lg px-2 py-1 text-xs font-num"
                  />
                  <span>
                    {rFreq === 'DAILY'
                      ? t('recurrence.unit.day')
                      : rFreq === 'WEEKLY'
                      ? t('recurrence.unit.week')
                      : rFreq === 'MONTHLY'
                      ? t('recurrence.unit.month')
                      : t('recurrence.unit.year')}
                  </span>

                  {rFreq === 'MONTHLY' && (
                    <select
                      value={rMonthlyMode}
                      onChange={(e) => setRMonthlyMode(e.target.value as any)}
                      className="studio-input rounded-lg px-2 py-1 text-xs ml-auto"
                    >
                      <option value="monthday">{t('recurrence.monthlyMode.monthday')}</option>
                      <option value="nthday">{t('recurrence.monthlyMode.nthday')}</option>
                    </select>
                  )}
                </div>

                {rFreq === 'WEEKLY' && (
                  <div className="flex flex-wrap gap-1">
                    {WEEKDAY_CODES.map((code, idx) => {
                      const on = rByDays.includes(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() =>
                            setRByDays((prev) =>
                              on ? (prev.length > 1 ? prev.filter((x) => x !== code) : prev) : [...prev, code],
                            )
                          }
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-bold cursor-pointer ${
                            on ? 'bg-[#0052FF] text-white border-[#0052FF]' : ''
                          }`}
                          style={on ? undefined : { borderColor: 'var(--border-hairline)' }}
                        >
                          {weekdayNames[idx]}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <span>{t('recurrence.endLabel')}</span>
                  <select value={rEndMode} onChange={(e) => setREndMode(e.target.value as any)} className="studio-input rounded-lg px-2 py-1 text-xs">
                    <option value="never">{t('recurrence.endMode.never')}</option>
                    <option value="count">{t('recurrence.endMode.count')}</option>
                    <option value="until">{t('recurrence.endMode.until')}</option>
                  </select>
                  {rEndMode === 'count' && (
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={rCount}
                      onChange={(e) => setRCount(Math.max(1, Number(e.target.value) || 1))}
                      className="studio-input w-16 rounded-lg px-2 py-1 text-xs font-num"
                    />
                  )}
                  {rEndMode === 'until' && (
                    <input type="date" value={rUntilDate} onChange={(e) => setRUntilDate(e.target.value)} className="studio-input rounded-lg px-2 py-1 text-xs font-num" />
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Multi-Reminders Selector */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>{t('reminders.label')}</span>
            {REMINDER_OPTIONS.map((opt) => {
              const on = reminders.includes(opt.mins);
              return (
                <button
                  key={opt.mins}
                  type="button"
                  onClick={() =>
                    setReminders((prev) =>
                      on ? prev.filter((m) => m !== opt.mins) : [...prev, opt.mins].sort((a, b) => a - b),
                    )
                  }
                  className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold cursor-pointer ${
                    on ? 'bg-[var(--accent-soft)] text-[#0052FF] border-[#0052FF]/40' : ''
                  }`}
                  style={on ? undefined : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
                >
                  {t(opt.labelKey)}
                </button>
              );
            })}
          </div>

          {/* Attendee multi-select & Free-Slot Finder */}
          <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#0052FF]" /> {t('attendees.label', { count: attendeeIds.length })}
              </span>
              <button
                type="button"
                data-testid="cal-find-slots-btn"
                disabled={checkingSlots}
                onClick={findFreeSlots}
                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Clock className="w-3 h-3" />
                <span>{checkingSlots ? t('attendees.findingSlots') : t('attendees.findFreeSlots')}</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {users
                .filter((u) => u.id !== 'u-ekobot')
                .map((u) => {
                  const selected = attendeeIds.includes(u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() =>
                        setAttendeeIds((prev) => (selected ? prev.filter((id) => id !== u.id) : [...prev, u.id]))
                      }
                      className="px-2 py-1 rounded-full border text-[11px] font-semibold cursor-pointer"
                      style={
                        selected
                          ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                          : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
                      }
                    >
                      {u.name} {selected ? '✓' : '+'}
                    </button>
                  );
                })}
            </div>

            <label className="block space-y-1 pt-1">
              <span className="text-[11px] font-semibold flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
                <Mail className="w-3 h-3" /> {t('externalGuests.label')}
              </span>
              <input
                type="text"
                data-testid="cal-external-guests"
                value={externalEmails}
                onChange={(e) => setExternalEmails(e.target.value)}
                placeholder={t('externalGuests.placeholder')}
                className="w-full px-2.5 py-1.5 rounded-lg border text-[12px] outline-none"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              <span className="block text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{t('externalGuests.hint')}</span>
            </label>

            {availability && (
              <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-hairline)' }} data-testid="cal-slots-result">
                {availability.people?.some((p) => p.on_leave) && (
                  <div className="text-[11px] text-[#D97706] font-semibold">
                    {t('attendees.onLeaveNotice', { names: availability.people.filter((p) => p.on_leave).map((p) => p.name).join(', ') })}
                  </div>
                )}
                <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  {t('attendees.freeSlotsTitle')}
                </div>
                <div className="flex flex-wrap gap-1">
                  {(availability.free_slots || []).slice(0, 8).map((slot) => (
                    <button
                      key={`${slot.start}-${slot.end}`}
                      type="button"
                      onClick={() => {
                        setStartTime(slot.start);
                        setEndTime(slot.end);
                      }}
                      className="px-2 py-0.5 rounded-md border text-[11px] font-num font-semibold cursor-pointer hover:border-[#0052FF]"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                    >
                      {fmtTimeStr(eventDate, slot.start)}–{fmtTimeStr(eventDate, slot.end)}
                    </button>
                  ))}
                  {(!availability.free_slots || availability.free_slots.length === 0) && (
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('attendees.noFreeSlots')}</span>
                  )}
                </div>
              </div>
            )}
          </div>

          <textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={t('modal.descriptionPlaceholder')} className="studio-input w-full rounded-xl px-3 py-2 text-xs" />
          <button type="submit" disabled={savingEvent} data-testid="cal-submit-btn" className="studio-btn-primary w-full rounded-xl py-2.5 text-xs cursor-pointer disabled:opacity-50">
            {savingEvent ? t('modal.saving') : editingEventId ? t('modal.saveUpdate') : t('modal.saveCreate')}
          </button>
        </form>
      </MotionModal>

      {/* Recurring Scope Prompt Modal */}
      <MotionModal
        open={Boolean(scopePrompt)}
        onClose={() => setScopePrompt(null)}
        title={scopePrompt?.mode === 'delete' ? t('scopeModal.deleteTitle') : t('scopeModal.editTitle')}
        size="sm"
      >
        <div className="space-y-3 text-xs">
          <p style={{ color: 'var(--text-secondary)' }}>
            <Trans
              t={t}
              i18nKey="scopeModal.prompt"
              values={{ title: scopePrompt?.event?.title || '' }}
              components={{ strong: <strong /> }}
            />
          </p>
          <div className="space-y-1.5">
            <button
              type="button"
              data-testid="cal-scope-single"
              onClick={() =>
                scopePrompt?.mode === 'delete'
                  ? handleDeleteEvent(scopePrompt.event, 'single')
                  : submitEventPayload(scopePrompt?.pendingPayload, 'single')
              }
              className="w-full px-3 py-2 rounded-xl border text-left font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {t('scopeModal.single')}
            </button>
            <button
              type="button"
              data-testid="cal-scope-following"
              onClick={() =>
                scopePrompt?.mode === 'delete'
                  ? handleDeleteEvent(scopePrompt.event, 'following')
                  : submitEventPayload(scopePrompt?.pendingPayload, 'following')
              }
              className="w-full px-3 py-2 rounded-xl border text-left font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {t('scopeModal.following')}
            </button>
            <button
              type="button"
              data-testid="cal-scope-all"
              onClick={() =>
                scopePrompt?.mode === 'delete'
                  ? handleDeleteEvent(scopePrompt.event, 'all')
                  : submitEventPayload(scopePrompt?.pendingPayload, 'all')
              }
              className="w-full px-3 py-2 rounded-xl border text-left font-semibold hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {t('scopeModal.all')}
            </button>
          </div>
        </div>
      </MotionModal>

      {/* Meeting Room Schedule & Catalog Modal */}
      <MotionModal
        open={roomModalOpen}
        onClose={() => setRoomModalOpen(false)}
        title={t('roomsModal.title')}
        size="lg"
      >
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {rooms.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => openRoomCatalogModal(r.id)}
                className={`px-3 py-1.5 rounded-xl border text-left cursor-pointer ${
                  selectedScheduleRoomId === r.id ? 'bg-[var(--accent-soft)] border-[#0052FF] text-[#0052FF]' : ''
                }`}
                style={selectedScheduleRoomId === r.id ? undefined : { borderColor: 'var(--border-hairline)' }}
              >
                <div className="font-bold">{r.name}</div>
                <div className="text-[10.5px] opacity-80">{t('roomsModal.capacity', { count: r.capacity })} · {r.equipment.join(', ')}</div>
              </button>
            ))}
          </div>

          <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
            <div className="font-bold">{t('roomsModal.bookingsRange', { from: fmtDateShort(visibleRange.from), to: fmtDateShort(visibleRange.to) })}</div>
            {loadingRoomSchedule ? (
              <div style={{ color: 'var(--text-muted)' }}>{t('roomsModal.loading')}</div>
            ) : roomBookings.length === 0 ? (
              <div className="text-[#059669] font-semibold">{t('roomsModal.empty')}</div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {roomBookings.map((b) => (
                  <div key={b.occurrence_id || b.id} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface-1)] border" style={{ borderColor: 'var(--border-hairline)' }}>
                    <span className="font-semibold truncate">{b.title}</span>
                    <span className="tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {fmtDateFull(b.event_date)} · {fmtTimeStr(b.event_date, b.start_time)}–{fmtTimeStr(b.end_date || b.event_date, b.end_time)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newRoomName.trim()) return;
              try {
                const created = await api.createCalendarRoom({ name: newRoomName.trim(), location: newRoomLoc.trim(), capacity: newRoomCap });
                setNewRoomName('');
                setNewRoomLoc('');
                await loadRooms();
                setSelectedScheduleRoomId(created.id);
                showNotice(t('notices.roomAdded', { name: created.name }));
              } catch (err: any) {
                showNotice(err?.message || t('errors.addRoom'));
              }
            }}
            className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <input value={newRoomName} onChange={(e) => setNewRoomName(e.target.value)} placeholder={t('roomsModal.newNamePlaceholder')} className="studio-input rounded-lg px-2.5 py-1.5 text-xs" />
            <input value={newRoomLoc} onChange={(e) => setNewRoomLoc(e.target.value)} placeholder={t('roomsModal.newLocationPlaceholder')} className="studio-input rounded-lg px-2.5 py-1.5 text-xs" />
            <input type="number" min={1} max={500} value={newRoomCap} onChange={(e) => setNewRoomCap(Number(e.target.value) || 8)} className="studio-input rounded-lg px-2.5 py-1.5 text-xs font-num" />
            <button type="submit" className="studio-btn-primary rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer">{t('roomsModal.addRoom')}</button>
          </form>
        </div>
      </MotionModal>

      {/* Secret Subscribe .ics Modal */}
      <MotionModal
        open={subscribeOpen}
        onClose={() => setSubscribeOpen(false)}
        title={t('subscribeModal.title')}
        size="md"
      >
        <div className="space-y-3 text-xs">
          <p style={{ color: 'var(--text-secondary)' }}>
            {t('subscribeModal.description')}
          </p>
          {subLoading ? (
            <div style={{ color: 'var(--text-muted)' }}>{t('subscribeModal.loading')}</div>
          ) : (
            <>
              <div className="flex items-center gap-1.5">
                <input readOnly value={subscribeFullUrl} data-testid="cal-subscribe-url-input" className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-mono" />
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(subscribeFullUrl)
                      .then(() => showNotice(t('notices.subscribeCopied')))
                      .catch(() => showNotice(t('errors.copySubscribeLink')));
                  }}
                  className="px-2.5 py-1.5 rounded-lg border font-semibold inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <Copy className="w-3.5 h-3.5" /> {t('subscribeModal.copy')}
                </button>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const rotated = await api.rotateCalendarSubscribeToken();
                      setSubInfo(rotated);
                      showNotice(t('notices.subscribeRotated'));
                    } catch (err: any) {
                      showNotice(err?.message || t('errors.rotateSubscribeLink'));
                    }
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 hover:underline cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" /> {t('subscribeModal.rotate')}
                </button>
              </div>
            </>
          )}
        </div>
      </MotionModal>

      <QuickTaskModal
        open={quickTaskOpen}
        onClose={() => setQuickTaskOpen(false)}
        users={users}
        projects={projects}
        cloudFiles={cloudFiles}
        currentUserId={currentUserId}
        initialDate={quickTaskDate}
        onCreated={async (created) => {
          const targetDate = created.due_date || quickTaskDate;
          if (targetDate) {
            setSelectedDate(targetDate);
            const targetMonth = targetDate.slice(0, 7);
            if (targetMonth !== month) setMonth(targetMonth);
          }
          await loadCalendarRange(visibleRange, overlayUserIds);
          showNotice(t('notices.taskCreated', { title: created.title }));
        }}
      />
    </div>
  );
};
