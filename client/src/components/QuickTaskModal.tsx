import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlignLeft,
  Bell,
  Calendar as CalendarIcon,
  Check,
  FolderKanban,
  GitBranch,
  MessageSquare,
  Paperclip,
  Plus,
  Repeat,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';
import { vnTodayIso } from '../utils/vnDate';
import { CloudPickerModal } from './chat/CloudPickerModal';
import { TaskMemberPickerPopover } from './tasks/TaskMemberPickerPopover';
import {
  TaskSchedulePopover,
  formatRecurrenceShort,
  formatReminderShort,
  formatScheduleBadge,
  type TaskScheduleValue,
} from './tasks/TaskSchedulePopover';
import type { Channel, CloudFile, Subtask, TaskItem, TaskProject, User } from '../types';

export { vnTodayIso };

interface QuickTaskModalProps {
  open: boolean;
  onClose: () => void;
  users: User[];
  projects: TaskProject[];
  channels?: Channel[];
  defaultChannelId?: string;
  cloudFiles?: CloudFile[];
  currentUserId: string;
  initialDate?: string;
  initialProjectId?: string;
  initialStatus?: TaskItem['status'];
  initialTitle?: string;
  initialDescription?: string;
  sourceMessageId?: string | null;
  initialListId?: string | null;
  initialSectionId?: string | null;
  onCreated?: (task: TaskItem) => void | Promise<void>;
}

const PRIORITY_OPTIONS: { value: TaskItem['priority']; labelKey: string; badge: string }[] = [
  { value: 'urgent', labelKey: 'quickTask.priority.urgent', badge: 'bg-red-500/12 text-[#DC2626]' },
  { value: 'high', labelKey: 'quickTask.priority.high', badge: 'bg-amber-500/12 text-[#D97706]' },
  { value: 'medium', labelKey: 'quickTask.priority.medium', badge: 'bg-[#0052FF]/10 text-[#0052FF]' },
  { value: 'low', labelKey: 'quickTask.priority.low', badge: 'bg-emerald-500/12 text-[#0F9D76]' },
];

function cyclePriority(cur?: Subtask['priority']): NonNullable<Subtask['priority']> {
  const order: NonNullable<Subtask['priority']>[] = ['medium', 'high', 'urgent', 'low'];
  const idx = order.indexOf(cur || 'medium');
  return order[(idx + 1) % order.length];
}

export const QuickTaskModal: React.FC<QuickTaskModalProps> = ({
  open,
  onClose,
  users,
  projects,
  channels = [],
  defaultChannelId,
  cloudFiles = [],
  currentUserId,
  initialDate,
  initialProjectId,
  initialStatus = 'todo',
  initialTitle = '',
  initialDescription = '',
  sourceMessageId = null,
  initialListId = null,
  initialSectionId = null,
  onCreated,
}) => {
  const { t } = useTranslation('modalsA');
  const todayIso = useMemo(() => vnTodayIso(0), [open]);
  const tomorrowIso = useMemo(() => vnTodayIso(1), [open]);

  const [title, setTitle] = useState('');
  const [assigneeIds, setAssigneeIds] = useState<string[]>([currentUserId]);
  const [completionMode, setCompletionMode] = useState<'any' | 'all'>('any');
  const [ownerPopoverOpen, setOwnerPopoverOpen] = useState(false);

  const [projectId, setProjectId] = useState(initialProjectId || projects[0]?.id || 'proj-ekotech');
  const [priority, setPriority] = useState<TaskItem['priority']>('medium');

  const [schedule, setSchedule] = useState<TaskScheduleValue>({
    start_date: '',
    start_time: '',
    due_date: initialDate || todayIso,
    due_time: '',
    include_time: false,
    reminder_rule: 'none',
    recurrence_rule: 'none',
    recurrence_config: {},
  });
  const [schedulePopoverOpen, setSchedulePopoverOpen] = useState(false);

  const [showDesc, setShowDesc] = useState(false);
  const [description, setDescription] = useState('');

  const [showSubtasks, setShowSubtasks] = useState(false);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [subtaskDraftOwners, setSubtaskDraftOwners] = useState<string[]>([]);
  const [subtaskDraftDue, setSubtaskDraftDue] = useState<string>('');
  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const [activeSubOwnerId, setActiveSubOwnerId] = useState<string | null>(null);
  const [activeSubCalId, setActiveSubCalId] = useState<string | null>(null);

  const [followerIds, setFollowerIds] = useState<string[]>([]);
  const [followerPopoverOpen, setFollowerPopoverOpen] = useState(false);

  const [estimateHours, setEstimateHours] = useState(2);
  const [attachedFiles, setAttachedFiles] = useState<CloudFile[]>([]);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);

  const [postToChannel, setPostToChannel] = useState(false);
  const [targetChannelId, setTargetChannelId] = useState<string>('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const defaultUser = currentUserId || users.find((u) => u.id !== 'u-ekobot')?.id || '';
    const targetDate = initialDate || todayIso;
    setTitle(initialTitle || '');
    setAssigneeIds(defaultUser ? [defaultUser] : []);
    setCompletionMode('any');
    setOwnerPopoverOpen(false);
    setProjectId(initialProjectId || projects[0]?.id || 'proj-ekotech');
    setPriority('medium');
    setSchedule({
      start_date: '',
      start_time: '',
      due_date: targetDate,
      due_time: '',
      include_time: false,
      reminder_rule: 'none',
      recurrence_rule: 'none',
      recurrence_config: {},
    });
    setSchedulePopoverOpen(false);
    setShowDesc(Boolean(initialDescription));
    setDescription(initialDescription || '');
    setShowSubtasks(false);
    setSubtaskDraft('');
    setSubtaskDraftOwners([]);
    setSubtaskDraftDue('');
    setSubtasks([]);
    setActiveSubOwnerId(null);
    setActiveSubCalId(null);
    setFollowerIds([]);
    setFollowerPopoverOpen(false);
    setEstimateHours(2);
    setAttachedFiles([]);
    setPostToChannel(false);
    setTargetChannelId(defaultChannelId || channels[0]?.id || '');
    setError(null);
    window.setTimeout(() => titleInputRef.current?.focus(), 40);
  }, [open, initialDate, initialProjectId, initialTitle, initialDescription, defaultChannelId, currentUserId, todayIso]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !cloudPickerOpen &&
        !ownerPopoverOpen &&
        !schedulePopoverOpen &&
        !followerPopoverOpen &&
        !activeSubOwnerId &&
        !activeSubCalId
      ) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, cloudPickerOpen, ownerPopoverOpen, schedulePopoverOpen, followerPopoverOpen, activeSubOwnerId, activeSubCalId, onClose]);

  if (!open) return null;

  const humanUsers = users.filter((u) => u.id !== 'u-ekobot' && u.active !== false);
  const userMap = new Map(humanUsers.map((u) => [u.id, u]));
  const selectedOwners = assigneeIds.map((id) => userMap.get(id)).filter(Boolean) as User[];
  const isTodaySelected =
    schedule.due_date === todayIso &&
    !schedule.include_time &&
    schedule.reminder_rule === 'none' &&
    schedule.recurrence_rule === 'none' &&
    !schedule.start_date;
  const isTomorrowSelected =
    schedule.due_date === tomorrowIso &&
    !schedule.include_time &&
    schedule.reminder_rule === 'none' &&
    schedule.recurrence_rule === 'none' &&
    !schedule.start_date;

  const doneSubCount = subtasks.filter((s) => s.done).length;
  const subPct = subtasks.length > 0 ? Math.round((doneSubCount / subtasks.length) * 100) : 0;

  function addSubtaskItem() {
    const t = subtaskDraft.trim();
    if (!t) return;
    setSubtasks((prev) => [
      ...prev,
      {
        id: `sub-${Date.now()}-${prev.length}`,
        text: t,
        done: false,
        assignee_ids: subtaskDraftOwners,
        due_date: subtaskDraftDue || null,
        due_time: null,
        priority: 'medium',
      },
    ]);
    setSubtaskDraft('');
    setSubtaskDraftOwners([]);
    setSubtaskDraftDue('');
  }

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const effectiveOwners = assigneeIds.length > 0 ? assigneeIds : [currentUserId].filter(Boolean);
      const created = await api.createTask({
        title: title.trim(),
        description: description.trim(),
        status: initialStatus,
        priority,
        assignee_id: effectiveOwners[0] || currentUserId,
        assignee_ids: effectiveOwners,
        follower_ids: followerIds,
        completion_mode: completionMode,
        start_date: schedule.start_date || null,
        start_time: schedule.include_time && schedule.start_time ? schedule.start_time : null,
        due_date: schedule.due_date || '',
        due_time: schedule.include_time && schedule.due_time ? schedule.due_time : null,
        reminder_rule: schedule.reminder_rule || 'none',
        recurrence_rule: schedule.recurrence_rule || 'none',
        recurrence_config: schedule.recurrence_config || {},
        estimate_hours: Number(estimateHours) || 2,
        project_id: projectId || 'proj-ekotech',
        tags: ['EkoTech'],
        subtasks,
        source_channel_id: sourceMessageId && defaultChannelId ? defaultChannelId : (postToChannel && targetChannelId ? targetChannelId : null),
        source_message_id: sourceMessageId || null,
        list_id: initialListId || null,
        section_id: initialSectionId || null,
        post_to_channel: Boolean(postToChannel && targetChannelId),
        cloud_files: attachedFiles.map((f) => ({
          id: f.id,
          name: f.name,
          mime_type: f.mime_type,
          size_bytes: f.size_bytes,
          current_version_num: f.current_version_num,
        })),
      });
      await onCreated?.(created);
      onClose();
    } catch (err: any) {
      setError(err?.message || t('quickTask.errors.createFailed'));
    } finally {
      setBusy(false);
    }
  }

  const reminderBadge = formatReminderShort(schedule.reminder_rule);
  const recurrenceBadge = formatRecurrenceShort(schedule.recurrence_rule, schedule.recurrence_config);

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="quick-task-modal"
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50 backdrop-blur-[2px]"
        onClick={onClose}
      >
        <form
          onSubmit={handleSubmit}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-2xl rounded-2xl border shadow-2xl overflow-visible text-xs"
          style={{
            background: 'var(--bg-surface-1)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-primary)',
          }}
        >
          {/* Top close button + Title input */}
          <div className="px-5 pt-4 pb-2 flex items-start gap-2">
            <input
              ref={titleInputRef}
              type="text"
              data-testid="quick-task-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={t('quickTask.titlePlaceholder')}
              className="flex-1 bg-transparent outline-none text-base font-semibold py-1"
              style={{ color: 'var(--text-primary)' }}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label={t('quickTask.actions.close')}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-5 pb-4 space-y-2.5 max-h-[70vh] overflow-y-auto overflow-x-visible">
            {sourceMessageId && defaultChannelId && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0052FF]/10 text-[#0052FF] text-[11px] font-semibold">
                <MessageSquare className="w-3.5 h-3.5" />
                <span>
                  {t('quickTask.createdInChat', {
                    channel: channels.find((c) => c.id === defaultChannelId)?.name || 'EkoChat',
                  })}
                </span>
              </div>
            )}
            {/* Multi-Owner Picker + Project Group + Priority Row */}
            <div className="flex flex-wrap items-center gap-2 py-1">
              <div className="relative flex flex-wrap items-center gap-1.5">
                {selectedOwners.map((u) => (
                  <span
                    key={u.id}
                    className="inline-flex items-center gap-1 pl-1 pr-1.5 py-0.5 rounded-full border text-[11px] font-semibold"
                    style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-hairline)' }}
                  >
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                      style={{ background: u.avatar_color || '#0052FF' }}
                    >
                      {u.avatar_initials}
                    </span>
                    <span>{u.name}</span>
                    {selectedOwners.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setAssigneeIds((prev) => prev.filter((id) => id !== u.id))}
                        className="hover:text-[#DC2626] cursor-pointer ml-0.5"
                        title={t('quickTask.owners.removeTooltip')}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                ))}

                <button
                  type="button"
                  data-testid="quick-task-add-owner-btn"
                  onClick={() => {
                    setOwnerPopoverOpen((v) => !v);
                    setSchedulePopoverOpen(false);
                    setFollowerPopoverOpen(false);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-dashed text-[11px] font-semibold hover:border-[#0052FF] hover:text-[#0052FF] cursor-pointer transition"
                  style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
                >
                  <UserPlus className="w-3 h-3" />
                  <span>{selectedOwners.length === 0 ? t('quickTask.owners.add') : t('quickTask.owners.label')}</span>
                </button>

                {selectedOwners.length > 1 && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1"
                    style={{
                      background: completionMode === 'all' ? 'rgba(0, 82, 255, 0.1)' : 'var(--bg-surface-2)',
                      color: completionMode === 'all' ? '#0052FF' : 'var(--text-muted)',
                    }}
                  >
                    <Users className="w-3 h-3" />
                    {completionMode === 'all' ? t('quickTask.owners.allMustComplete') : t('quickTask.owners.anyCanComplete')}
                  </span>
                )}

                <TaskMemberPickerPopover
                  open={ownerPopoverOpen}
                  onClose={() => setOwnerPopoverOpen(false)}
                  users={users}
                  currentUserId={currentUserId}
                  selectedIds={assigneeIds}
                  onChange={(ids) => setAssigneeIds(ids)}
                  title={t('quickTask.owners.popoverTitle')}
                  showCompletionMode
                  completionMode={completionMode}
                  onCompletionModeChange={setCompletionMode}
                />
              </div>

              <span style={{ color: 'var(--border-hairline)' }}>|</span>

              <div className="inline-flex items-center gap-1">
                <FolderKanban className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="bg-transparent outline-none text-xs font-medium cursor-pointer py-1 px-1 rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-secondary)' }}
                  title={t('quickTask.project.tooltip')}
                >
                  {projects.length === 0 ? (
                    <option value="proj-ekotech">{t('quickTask.project.defaultGroup')}</option>
                  ) : (
                    projects.map((p) => (
                      <option key={p.id} value={p.id} style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskItem['priority'])}
                className="ml-auto studio-input rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                title={t('quickTask.priority.tooltip')}
              >
                {PRIORITY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {t(opt.labelKey)}
                  </option>
                ))}
              </select>
            </div>

            {/* Quick Schedule + Date/Time + Reminder + Recurrence Bar */}
            <div className="flex flex-wrap items-center gap-1.5 py-0.5 relative">
              <CalendarIcon className="w-4 h-4 shrink-0 mr-0.5" style={{ color: 'var(--text-muted)' }} />
              <button
                type="button"
                data-testid="quick-task-today"
                onClick={() =>
                  setSchedule((prev) => ({
                    ...prev,
                    start_date: '',
                    due_date: todayIso,
                    include_time: false,
                    start_time: '',
                    due_time: '',
                  }))
                }
                className="px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer transition"
                style={
                  isTodaySelected
                    ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                    : { background: 'var(--bg-surface-2)', borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
                }
              >
                {t('quickTask.schedule.today')}
              </button>

              <button
                type="button"
                data-testid="quick-task-tomorrow"
                onClick={() =>
                  setSchedule((prev) => ({
                    ...prev,
                    start_date: '',
                    due_date: tomorrowIso,
                    include_time: false,
                    start_time: '',
                    due_time: '',
                  }))
                }
                className="px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer transition"
                style={
                  isTomorrowSelected
                    ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                    : { background: 'var(--bg-surface-2)', borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
                }
              >
                {t('quickTask.schedule.tomorrow')}
              </button>

              <div className="relative">
                <button
                  type="button"
                  data-testid="quick-task-schedule-btn"
                  onClick={() => {
                    setSchedulePopoverOpen((v) => !v);
                    setOwnerPopoverOpen(false);
                    setFollowerPopoverOpen(false);
                  }}
                  className="px-2.5 py-1 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition"
                  style={
                    schedulePopoverOpen || (!isTodaySelected && !isTomorrowSelected)
                      ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                      : { background: 'var(--bg-surface-2)', borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
                  }
                >
                  <span>
                    {!isTodaySelected && !isTomorrowSelected
                      ? formatScheduleBadge(schedule)
                      : t('quickTask.schedule.pickBtn')}
                  </span>
                </button>

                <TaskSchedulePopover
                  open={schedulePopoverOpen}
                  onClose={() => setSchedulePopoverOpen(false)}
                  value={schedule}
                  onChange={setSchedule}
                />
              </div>

              {reminderBadge && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#0052FF]/10 text-[#0052FF] text-[10.5px] font-bold">
                  <Bell className="w-3 h-3" /> {reminderBadge}
                </span>
              )}

              {recurrenceBadge && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-[#0F9D76] text-[10.5px] font-bold">
                  <Repeat className="w-3 h-3" /> {recurrenceBadge}
                </span>
              )}
            </div>

            {/* Expandable Description */}
            <div className="pt-0.5">
              {showDesc ? (
                <textarea
                  rows={2}
                  data-testid="quick-task-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('quickTask.descPlaceholder')}
                  className="studio-input w-full rounded-xl p-2.5 text-xs resize-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setShowDesc(true)}
                  className="flex items-center gap-2 py-1 text-xs hover:text-[var(--text-primary)] cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <AlignLeft className="w-4 h-4" />
                  <span>{t('quickTask.addDesc')}</span>
                </button>
              )}
            </div>

            {/* Pro Subtasks Section (Progress + Per-subtask Owner & Due Date) */}
            {(showSubtasks || subtasks.length > 0) && (
              <div
                className="rounded-xl border p-3 space-y-2 overflow-visible"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] font-bold flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5 text-[#0052FF]" />
                    <span className="font-num">
                      {doneSubCount} / {subtasks.length}
                    </span>
                  </span>
                  <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#0F9D76] transition-all"
                      style={{ width: `${subPct}%` }}
                    />
                  </div>
                </div>

                {subtasks.map((sub) => {
                  const subOwners = (sub.assignee_ids || []).map((id) => userMap.get(id)).filter(Boolean) as User[];
                  const priOpt = PRIORITY_OPTIONS.find((p) => p.value === (sub.priority || 'medium')) || PRIORITY_OPTIONS[2];
                  return (
                    <div
                      key={sub.id}
                      className="relative flex items-center gap-2 px-2.5 py-1.5 rounded-lg border"
                      style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSubtasks((prev) => prev.map((x) => (x.id === sub.id ? { ...x, done: !x.done } : x)))
                        }
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 cursor-pointer ${
                          sub.done ? 'bg-[#0F9D76] border-[#0F9D76] text-white' : 'border-[var(--border-hairline)]'
                        }`}
                      >
                        {sub.done && <Check className="w-2.5 h-2.5" />}
                      </button>

                      <input
                        type="text"
                        value={sub.text}
                        onChange={(e) =>
                          setSubtasks((prev) => prev.map((x) => (x.id === sub.id ? { ...x, text: e.target.value } : x)))
                        }
                        className={`flex-1 bg-transparent outline-none text-xs min-w-0 ${
                          sub.done ? 'line-through opacity-50' : ''
                        }`}
                      />

                      <button
                        type="button"
                        onClick={() =>
                          setSubtasks((prev) =>
                            prev.map((x) => (x.id === sub.id ? { ...x, priority: cyclePriority(x.priority) } : x)),
                          )
                        }
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer shrink-0 ${priOpt.badge}`}
                        title={t('quickTask.subtasks.cyclePriorityTooltip')}
                      >
                        {t(priOpt.labelKey)}
                      </button>

                      {/* Subtask Due Date */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveSubCalId(activeSubCalId === sub.id ? null : sub.id);
                            setActiveSubOwnerId(null);
                          }}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[10.5px] font-num flex items-center gap-1 cursor-pointer"
                          style={{ color: sub.due_date ? '#0052FF' : 'var(--text-muted)' }}
                          title={t('quickTask.subtasks.setDueTooltip')}
                        >
                          <CalendarIcon className="w-3.5 h-3.5" />
                          {sub.due_date && <span>{formatScheduleBadge(sub)}</span>}
                        </button>
                        <TaskSchedulePopover
                          open={activeSubCalId === sub.id}
                          onClose={() => setActiveSubCalId(null)}
                          align="right"
                          compactSubtask
                          value={{
                            start_date: '',
                            start_time: '',
                            due_date: sub.due_date || '',
                            due_time: sub.due_time || '',
                            include_time: Boolean(sub.due_time),
                            reminder_rule: 'none',
                            recurrence_rule: 'none',
                            recurrence_config: {},
                          }}
                          onChange={(next) =>
                            setSubtasks((prev) =>
                              prev.map((x) =>
                                x.id === sub.id
                                  ? {
                                      ...x,
                                      due_date: next.due_date || null,
                                      due_time: next.include_time && next.due_time ? next.due_time : null,
                                    }
                                  : x,
                              ),
                            )
                          }
                        />
                      </div>

                      {/* Subtask Owners */}
                      <div className="relative flex items-center">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveSubOwnerId(activeSubOwnerId === sub.id ? null : sub.id);
                            setActiveSubCalId(null);
                          }}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] flex items-center gap-0.5 cursor-pointer"
                          title={t('quickTask.subtasks.addOwnerTooltip')}
                        >
                          {subOwners.length > 0 ? (
                            <span className="flex -space-x-1">
                              {subOwners.slice(0, 2).map((u) => (
                                <span
                                  key={u.id}
                                  className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold ring-1 ring-white"
                                  style={{ background: u.avatar_color || '#0052FF' }}
                                >
                                  {u.avatar_initials}
                                </span>
                              ))}
                            </span>
                          ) : (
                            <UserPlus className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                          )}
                        </button>
                        <TaskMemberPickerPopover
                          open={activeSubOwnerId === sub.id}
                          onClose={() => setActiveSubOwnerId(null)}
                          align="right"
                          users={users}
                          currentUserId={currentUserId}
                          selectedIds={sub.assignee_ids || []}
                          onChange={(ids) =>
                            setSubtasks((prev) =>
                              prev.map((x) => (x.id === sub.id ? { ...x, assignee_ids: ids } : x)),
                            )
                          }
                          title={t('quickTask.subtasks.ownerPopoverTitle')}
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => setSubtasks((prev) => prev.filter((x) => x.id !== sub.id))}
                        className="p-0.5 text-[#DC2626] hover:opacity-75 cursor-pointer shrink-0"
                        title={t('quickTask.subtasks.deleteTooltip')}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    data-testid="quick-task-subtask-input"
                    value={subtaskDraft}
                    onChange={(e) => setSubtaskDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addSubtaskItem();
                      }
                    }}
                    placeholder={t('quickTask.subtasks.inputPlaceholder')}
                    className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={addSubtaskItem}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('quickTask.subtasks.addBtn')}
                  </button>
                </div>
              </div>
            )}

            {/* Attached Files Chips */}
            {attachedFiles.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {attachedFiles.map((f) => (
                  <span
                    key={f.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium"
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                  >
                    <Paperclip className="w-3 h-3" style={{ color: 'var(--accent)' }} />
                    <span className="truncate max-w-[160px]">{f.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachedFiles((prev) => prev.filter((x) => x.id !== f.id))}
                      className="text-[#DC2626] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Follower Chips + Estimate Hours */}
            {(followerIds.length > 0 || estimateHours !== 2) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {followerIds.length > 0 && (
                  <span style={{ color: 'var(--text-muted)' }}>{t('quickTask.followers.labelColon')}</span>
                )}
                {followerIds.map((fid) => {
                  const u = userMap.get(fid);
                  if (!u) return null;
                  return (
                    <span
                      key={fid}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                    >
                      {u.name}
                      <button
                        type="button"
                        onClick={() => setFollowerIds((prev) => prev.filter((x) => x !== fid))}
                        className="hover:text-[#DC2626] cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </span>
                  );
                })}
                <label className="ml-auto flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <span>{t('quickTask.estimate.label')}</span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={estimateHours}
                    onChange={(e) => setEstimateHours(Number(e.target.value) || 1)}
                    className="studio-input w-12 rounded px-1.5 py-0.5 text-xs tabular-nums"
                  />
                  <span>{t('quickTask.estimate.unit')}</span>
                </label>
              </div>
            )}

            {error && <div className="text-xs font-semibold text-[#DC2626]">{error}</div>}
          </div>

          {/* Bottom Toolbar & Submit Row */}
          <div
            className="px-5 py-3 border-t flex flex-wrap items-center justify-between gap-2 rounded-b-2xl"
            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
          >
            <div className="flex items-center gap-1.5 flex-wrap relative">
              <button
                type="button"
                data-testid="quick-task-subtasks-btn"
                onClick={() => setShowSubtasks((v) => !v)}
                title={t('quickTask.toolbar.subtasksTooltip')}
                className="p-1.5 rounded-lg border cursor-pointer transition flex items-center gap-1 text-xs font-medium"
                style={
                  showSubtasks || subtasks.length > 0
                    ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                    : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
                }
              >
                <GitBranch className="w-4 h-4" />
                {subtasks.length > 0 && <span className="text-[10.5px] font-bold">{subtasks.length}</span>}
              </button>

              <button
                type="button"
                data-testid="quick-task-attach-btn"
                onClick={() => setCloudPickerOpen(true)}
                title={t('quickTask.toolbar.attachTooltip')}
                className="p-1.5 rounded-lg border cursor-pointer transition hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5" />

              <div className="relative">
                <button
                  type="button"
                  data-testid="quick-task-followers-btn"
                  onClick={() => {
                    setFollowerPopoverOpen((v) => !v);
                    setOwnerPopoverOpen(false);
                    setSchedulePopoverOpen(false);
                  }}
                  className="px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-1.5 text-xs font-medium cursor-pointer"
                  style={{ color: followerIds.length > 0 || followerPopoverOpen ? 'var(--accent)' : 'var(--text-secondary)' }}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>
                    {followerIds.length > 0
                      ? t('quickTask.followers.countBtn', { count: followerIds.length })
                      : t('quickTask.followers.btn')}
                  </span>
                </button>

                <TaskMemberPickerPopover
                  open={followerPopoverOpen}
                  onClose={() => setFollowerPopoverOpen(false)}
                  users={users}
                  currentUserId={currentUserId}
                  selectedIds={followerIds}
                  onChange={setFollowerIds}
                  title={t('quickTask.followers.popoverTitle')}
                />
              </div>

              {channels.length > 0 && (
                <div className="flex items-center gap-1.5 ml-1">
                  <label className="flex items-center gap-1 text-[11px] font-medium cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={postToChannel}
                      onChange={(e) => setPostToChannel(e.target.checked)}
                      className="accent-[#0052FF] cursor-pointer"
                    />
                    <MessageSquare className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />
                    <span>{t('quickTask.postToChannel')}</span>
                  </label>
                  {postToChannel && (
                    <select
                      value={targetChannelId}
                      onChange={(e) => setTargetChannelId(e.target.value)}
                      className="studio-input rounded px-1.5 py-0.5 text-[11px] max-w-[130px]"
                    >
                      {channels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          #{ch.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {t('quickTask.actions.cancel')}
              </button>
              <button
                type="submit"
                data-testid="quick-task-submit"
                disabled={!title.trim() || busy}
                className="studio-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-45"
              >
                {busy ? t('quickTask.actions.creating') : t('quickTask.actions.create')}
              </button>
            </div>
          </div>
        </form>
      </div>

      <CloudPickerModal
        open={cloudPickerOpen}
        onClose={() => setCloudPickerOpen(false)}
        cloudFiles={cloudFiles}
        onConfirm={(picked) => {
          const seen = new Set(attachedFiles.map((x) => x.id));
          setAttachedFiles((prev) => [...prev, ...picked.filter((p) => !seen.has(p.id))]);
        }}
      />
    </>
  );
};
