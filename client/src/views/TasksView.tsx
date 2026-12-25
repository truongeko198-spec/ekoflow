import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Plus,
  LayoutGrid,
  List,
  Target,
  Calendar as CalendarIcon,
  Search,
  X,
  Trash2,
  Check,
  Clock,
  MessageSquare,
  Play,
  Square,
  Download,
  Paperclip,
  FolderKanban,
  Copy,
  Send,
  ChevronLeft,
  ChevronRight,
  BarChart2,
  GitMerge,
  RefreshCw,
  ArrowUpRight,
  Bell,
  Repeat,
  UserPlus,
  Users,
  Edit3,
  FolderPlus,
  History,
  Undo2,
  AtSign,
  ListChecks,
  Lock,
  Globe,
  LayoutTemplate,
  BookmarkPlus,
  CornerDownRight,
  GripVertical,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
} from 'lucide-react';
import TaskStatusManager from '../components/tasks/TaskStatusManager';
import TaskTrashPanel from '../components/tasks/TaskTrashPanel';
import TaskTemplatesPanel from '../components/tasks/TaskTemplatesPanel';
import { taskProgress } from '../utils/taskProgress';
import { api, formatBytes, formatDateShort, withAuthUrl } from '../api';
import { workExtApi } from '../api/workExt';
import { formatDate, getWeekdayNames } from '../utils/fmt';
import {
  computeKanbanDropPositions,
  groupTasksBySwimlane,
  isColumnOverWip,
  type KanbanSwimlaneMode,
} from '../utils/kanbanUtils';
import { MotionModal, StatusBadge } from '../components/ui';
import { EntityLinksPanel } from '../components/EntityLinksPanel';
import { CloudPickerModal } from '../components/chat/CloudPickerModal';
import { QuickTaskModal, vnTodayIso } from '../components/QuickTaskModal';
import { TaskMemberPickerPopover } from '../components/tasks/TaskMemberPickerPopover';
import { LarkTaskTable } from '../components/tasks/LarkTaskTable';
import { TaskGanttView } from '../components/tasks/TaskGanttView';
import {
  TaskSchedulePopover,
  formatRecurrenceShort,
  formatReminderShort,
  formatScheduleBadge,
} from '../components/tasks/TaskSchedulePopover';
import type {
  Channel,
  CloudFile,
  FileRecord,
  Subtask,
  TaskActivity,
  TaskComment,
  TaskItem,
  TaskList,
  TaskProject,
  TaskStatusDef,
  TaskTimeLog,
  TaskViewPrefs,
  User,
} from '../types';

interface TasksViewProps {
  tasks: TaskItem[];
  hasOlderDoneTasks?: boolean;
  onLoadOlderDoneTasks?: () => Promise<void>;
  tasksMeta?: { total: number; loaded: number; limit: number; has_more: boolean; next_offset: number };
  loadingMoreTasks?: boolean;
  onLoadMoreTasks?: () => void | Promise<void>;
  projects: TaskProject[];
  channels?: Channel[];
  cloudFiles: CloudFile[];
  users: User[];
  currentUserId: string;
  getUser: (id: string | null | undefined) => User | null;
  hasPerm: (perm: string) => boolean;
  initialTaskId?: string | null;
  onClearInitialTaskId?: () => void;
  onJumpToChannel: (channelId: string, messageId?: string | null) => void;
  onPreviewFile?: (file: FileRecord) => void;
}

const COLUMNS: { id: TaskItem['status']; labelKey: string; color: string }[] = [
  { id: 'todo', labelKey: 'status.todo', color: '#667085' },
  { id: 'in_progress', labelKey: 'status.inProgress', color: '#0052FF' },
  { id: 'review', labelKey: 'status.review', color: '#D97706' },
  { id: 'done', labelKey: 'status.done', color: '#0E9F6E' },
];

const PRIORITY_STYLE: Record<string, string> = {
  urgent: 'bg-red-500/12 text-[#DC2626]',
  high: 'bg-amber-500/12 text-[#D97706]',
  medium: 'bg-[#0052FF]/10 text-[#0052FF]',
  low: 'bg-emerald-500/12 text-[#0E9F6E]',
};

const PRIORITY_LABEL_KEYS: Record<string, string> = {
  urgent: 'priority.urgent',
  high: 'priority.high',
  medium: 'priority.medium',
  low: 'priority.low',
};

function cloudToPreviewRecord(f: CloudFile): FileRecord {
  const mime = f.mime_type || 'application/octet-stream';
  const category: FileRecord['category'] =
    mime.startsWith('image/') || mime.startsWith('video/')
      ? 'media'
      : mime.startsWith('audio/')
      ? 'audio'
      : 'doc';
  return {
    id: f.id,
    original_name: f.name,
    stored_name: f.name,
    mime_type: mime,
    size_bytes: f.size_bytes || 0,
    category,
    url: withAuthUrl(`/api/cloud/files/${f.id}/raw`),
    created_at: f.updated_at || f.created_at,
  };
}

export const TasksView: React.FC<TasksViewProps> = ({
  tasks: rawTasks,
  hasOlderDoneTasks = false,
  onLoadOlderDoneTasks,
  tasksMeta,
  loadingMoreTasks = false,
  onLoadMoreTasks,
  projects,
  channels = [],
  cloudFiles,
  users,
  currentUserId,
  getUser,
  hasPerm,
  initialTaskId = null,
  onClearInitialTaskId,
  onJumpToChannel,
  onPreviewFile,
}) => {
  const { t, i18n } = useTranslation('tasks');
  const [viewMode, setViewMode] = useState<'kanban' | 'list' | 'calendar' | 'timeline' | 'workload' | 'focus'>('kanban');
  const [taskLists, setTaskLists] = useState<TaskList[]>([]);
  const [viewPrefs, setViewPrefs] = useState<TaskViewPrefs>({});
  const [loadingOlderDone, setLoadingOlderDone] = useState(false);
  const [sidebarFilter, setSidebarFilter] = useState<'all' | 'owned' | 'subscribed' | 'active' | 'created' | 'done'>('all');
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [optimisticTasks, setOptimisticTasks] = useState<Record<string, Partial<TaskItem>>>({});
  const [allDependencies, setAllDependencies] = useState<{ task_id: string; depends_on_task_id: string; blocker_status?: string }[]>([]);
  const [sprints, setSprints] = useState<any[]>([]);
  const [workload, setWorkload] = useState<any | null>(null);
  const [customFields, setCustomFields] = useState<any[]>([]);
  const [selectedDeps, setSelectedDeps] = useState<{ blocked_by: any[]; blocking: any[]; is_blocked: boolean }>({ blocked_by: [], blocking: [], is_blocked: false });
  const [depError, setDepError] = useState<string | null>(null);
  const [sprintModalOpen, setSprintModalOpen] = useState(false);
  const [newSprint, setNewSprint] = useState({ name: '', goal: '', start_date: vnTodayIso(0), end_date: vnTodayIso(13) });
  const [cfName, setCfName] = useState('');
  const [cfType, setCfType] = useState('text');

  // Task List & Member modals
  const [listModalOpen, setListModalOpen] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [newListColor, setNewListColor] = useState('#0052FF');
  const [newListSections, setNewListSections] = useState(() => t('lists.defaultSections'));
  const [memberModalListId, setMemberModalListId] = useState<string | null>(null);

  const tasks = useMemo(
    () =>
      rawTasks
        .map((t) => (optimisticTasks[t.id] ? { ...t, ...optimisticTasks[t.id] } : t))
        .sort((a, b) => Number(a.position || 0) - Number(b.position || 0)),
    [rawTasks, optimisticTasks],
  );
  const allTasksMap = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const activeList = useMemo(
    () => (selectedListId ? taskLists.find((l) => l.id === selectedListId) || null : null),
    [taskLists, selectedListId],
  );

  const [taskStatuses, setTaskStatuses] = useState<TaskStatusDef[]>([]);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  async function refreshTaskStatuses() {
    try {
      const rows = await api.getTaskStatuses();
      setTaskStatuses(Array.isArray(rows) ? rows : []);
    } catch {
      /* statuses are optional; the four built-in columns still work */
    }
  }
  useEffect(() => {
    void refreshTaskStatuses();
    const onChange = () => void refreshTaskStatuses();
    window.addEventListener('ekoflow:task-statuses-changed', onChange);
    return () => window.removeEventListener('ekoflow:task-statuses-changed', onChange);
  }, []);
  // Statuses that apply here: the org-wide ones, plus the open list's own.
  const applicableStatuses = useMemo(
    () =>
      taskStatuses
        .filter((st) => !st.list_id || st.list_id === selectedListId)
        .sort((a, b) => Number(!!a.list_id) - Number(!!b.list_id) || a.position - b.position),
    [taskStatuses, selectedListId],
  );
  const applicableStatusIds = useMemo(() => new Set(applicableStatuses.map((st) => st.id)), [applicableStatuses]);
  type BoardColumn = { key: string; id: TaskItem['status']; customId: string | null; label: string; color: string };
  const boardColumns: BoardColumn[] = useMemo(() => {
    const out: BoardColumn[] = [];
    for (const c of COLUMNS) {
      out.push({ key: c.id, id: c.id, customId: null, label: t(c.labelKey), color: c.color });
      for (const st of applicableStatuses.filter((x) => x.category === c.id)) {
        out.push({ key: `cs-${st.id}`, id: c.id, customId: st.id, label: st.name, color: st.color });
      }
    }
    return out;
  }, [applicableStatuses, t]);
  const taskCustomStatusId = (task: TaskItem) =>
    task.custom_status_id && applicableStatusIds.has(task.custom_status_id) ? task.custom_status_id : null;
  const taskInColumn = (task: TaskItem, col: { id: TaskItem['status']; customId: string | null }) => {
    const norm = (task.status as string) === 'doing' ? 'in_progress' : task.status;
    if (norm !== col.id) return false;
    const cs = taskCustomStatusId(task);
    return col.customId ? cs === col.customId : !cs;
  };
  const canManageOrgStatuses = hasPerm('*') || ['admin', 'owner', 'manager'].includes(String((getUser(currentUserId) as any)?.role_key || ''));

  async function refreshTaskLists() {
    try {
      const lists = await api.getTaskLists();
      setTaskLists(lists || []);
    } catch (err: any) {
      showToast(err?.message || t('errors.loadLists'), 'err');
    }
  }

  async function refreshWorkPro() {
    const [sp, wl, cfs, deps] = await Promise.all([
      api.getSprints().catch(() => []),
      api.getTeamWorkload().catch(() => null),
      workExtApi.getTaskCustomFields().catch(() => []),
      api.getAllTaskDependencies().catch(() => []),
    ]);
    setSprints(sp || []);
    setWorkload(wl || null);
    setCustomFields(cfs || []);
    setAllDependencies(deps || []);
  }

  useEffect(() => {
    refreshTaskLists();
    api
      .getTaskViewPrefs()
      .then((res) => {
        const p = res?.prefs || {};
        setViewPrefs(p);
        if (p.viewMode) setViewMode(p.viewMode);
        if (p.sidebarFilter) setSidebarFilter(p.sidebarFilter as any);
        if (p.selectedListId !== undefined) setSelectedListId(p.selectedListId || null);
      })
      .catch((err) => {
        showToast(err?.message || t('errors.loadPrefs'), 'err');
      });
  }, []);

  useEffect(() => {
    setSelectedTaskIds([]);
    if (viewMode === 'workload' || viewMode === 'timeline') {
      refreshWorkPro();
    }
  }, [viewMode, rawTasks.length]);
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [quickFilter, setQuickFilter] = useState<'all' | 'mine' | 'overdue' | 'urgent'>('all');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [touchDrag, setTouchDrag] = useState<{ taskId: string; title: string; x: number; y: number } | null>(null);
  const [swimlaneMode, setSwimlaneMode] = useState<KanbanSwimlaneMode>('none');
  const [collapsedCols, setCollapsedCols] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('ekoflow_kanban_collapsed_cols') || '{}') || {};
    } catch {
      return {};
    }
  });
  const [wipLimits, setWipLimits] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('ekoflow_kanban_wip_limits') || '{}') || {};
    } catch {
      return {};
    }
  });
  const [wipEditorCol, setWipEditorCol] = useState<string | null>(null);
  const [wipInputDraft, setWipInputDraft] = useState<string>('0');
  const [createOpen, setCreateOpen] = useState(false);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);

  // Calendar Month State (dynamic VN today)
  const todayIso = useMemo(() => vnTodayIso(0), []);
  const [calMonth, setCalMonth] = useState(() => vnTodayIso(0).slice(0, 7));

  // Quick Task Composer Context
  const [createInitialDate, setCreateInitialDate] = useState<string | undefined>(undefined);
  const [createInitialStatus, setCreateInitialStatus] = useState<TaskItem['status']>('todo');
  const [kanbanDrafts, setKanbanDrafts] = useState<Record<string, string>>({});
  const [titleDraft, setTitleDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [metaDrafts, setMetaDrafts] = useState<Record<string, string>>({});
  const [justCompletedId, setJustCompletedId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone?: 'ok' | 'err' } | null>(null);
  const [undoToast, setUndoToast] = useState<{ taskId: string; title: string; prevStatus: TaskItem['status'] } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const [trashUndo, setTrashUndo] = useState<{ trashId: string; title: string } | null>(null);
  const trashUndoTimerRef = useRef<number | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (text: string, tone: 'ok' | 'err' = 'ok') => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ text, tone });
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  };

  function persistViewPrefs(patch: Partial<TaskViewPrefs>) {
    setViewPrefs((prev) => {
      const next = { ...prev, ...patch };
      api.saveTaskViewPrefs(next).catch((err: any) => showToast(err?.message || t('errors.savePrefs'), 'err'));
      return next;
    });
  }

  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      onClearInitialTaskId?.();
    }
  }, [initialTaskId]);

  function openQuickTask(opts?: { date?: string; status?: TaskItem['status'] }) {
    setCreateInitialDate(opts?.date);
    setCreateInitialStatus(opts?.status || 'todo');
    setCreateOpen(true);
  }

  // Create Project State
  const [projName, setProjName] = useState('');
  const [projCode, setProjCode] = useState('');
  const [projColor, setProjColor] = useState('#0052FF');

  // Drawer Detail State (comments, activities, timeLogs & live clock)
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [activities, setActivities] = useState<TaskActivity[]>([]);
  const [timeLogs, setTimeLogs] = useState<TaskTimeLog[]>([]);
  const [commentText, setCommentText] = useState('');
  const [commentMentions, setCommentMentions] = useState<string[]>([]);
  const [commentAttachments, setCommentAttachments] = useState<CloudFile[]>([]);
  const [commentFilePickerOpen, setCommentFilePickerOpen] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editCommentText, setEditCommentText] = useState('');
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [drawerListPickerOpen, setDrawerListPickerOpen] = useState(false);
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualNote, setManualNote] = useState('');
  const [newSubtaskText, setNewSubtaskText] = useState('');
  const [newSubOwners, setNewSubOwners] = useState<string[]>([]);
  const [newSubDue, setNewSubDue] = useState('');
  const [newSubOwnerOpen, setNewSubOwnerOpen] = useState(false);
  const [drawerOwnerOpen, setDrawerOwnerOpen] = useState(false);
  const [drawerFollowerOpen, setDrawerFollowerOpen] = useState(false);
  const [drawerScheduleOpen, setDrawerScheduleOpen] = useState(false);
  const [subOwnerPopoverId, setSubOwnerPopoverId] = useState<string | null>(null);
  const [subCalPopoverId, setSubCalPopoverId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const canWrite = hasPerm('task:write');
  const canDelete = hasPerm('task:delete');

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const loadTaskDetails = async (taskId: string) => {
    setDepError(null);
    try {
      const [res, deps, sp, cfs] = await Promise.all([
        api.getTaskDetails(taskId),
        api.getTaskDependencies(taskId).catch(() => ({ blocked_by: [], blocking: [], is_blocked: false })),
        api.getSprints().catch(() => []),
        workExtApi.getTaskCustomFields().catch(() => []),
      ]);
      setComments(res.comments || []);
      setActivities(res.activities || []);
      setTimeLogs(res.timeLogs || []);
      setSelectedDeps(deps);
      if (sp?.length) setSprints(sp);
      if (cfs?.length) setCustomFields(cfs);
    } catch (err: any) {
      setComments([]);
      setActivities([]);
      setTimeLogs([]);
      showToast(err?.message || t('errors.loadDetails'), 'err');
    }
  };

  useEffect(() => {
    if (selectedTaskId) {
      loadTaskDetails(selectedTaskId);
    } else {
      setComments([]);
      setActivities([]);
      setTimeLogs([]);
    }
  }, [selectedTaskId]);

  const hasTaskOwner = (t: TaskItem, uid: string) =>
    (Array.isArray(t.assignee_ids) && t.assignee_ids.includes(uid)) ||
    t.assignee_id === uid ||
    t.subtasks.some((s) => Array.isArray(s.assignee_ids) && s.assignee_ids.includes(uid));

  const filtered = useMemo(() => {
    const activeListTaskIds = activeList ? new Set((activeList.items || []).map((i) => i.task_id)) : null;
    return tasks.filter((t) => {
      if (activeListTaskIds && !activeListTaskIds.has(t.id)) return false;
      if (sidebarFilter === 'owned' && !hasTaskOwner(t, currentUserId)) return false;
      if (sidebarFilter === 'subscribed' && !(t.follower_ids || []).includes(currentUserId)) return false;
      if (sidebarFilter === 'active' && t.status === 'done') return false;
      if (sidebarFilter === 'created' && t.created_by !== currentUserId) return false;
      if (sidebarFilter === 'done' && t.status !== 'done') return false;
      if (projectFilter !== 'all' && (t.project_id || 'proj-ekotech') !== projectFilter) return false;
      if (viewMode === 'focus' && !hasTaskOwner(t, currentUserId) && t.priority !== 'urgent') return false;
      if (quickFilter === 'mine' && !hasTaskOwner(t, currentUserId)) return false;
      if (quickFilter === 'overdue' && !(t.due_date && t.due_date < todayIso && t.status !== 'done')) return false;
      if (quickFilter === 'urgent' && t.priority !== 'urgent' && t.priority !== 'high') return false;
      if (assigneeFilter !== 'all' && !hasTaskOwner(t, assigneeFilter)) return false;
      if (query.trim() && !t.title.toLowerCase().includes(query.toLowerCase())) return false;
      return true;
    });
  }, [tasks, activeList, sidebarFilter, projectFilter, viewMode, quickFilter, todayIso, assigneeFilter, query, currentUserId]);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) || null;

  useEffect(() => {
    if (selectedTask) {
      setTitleDraft(selectedTask.title);
      setDescDraft(selectedTask.description || '');
      const rawCf = ((selectedTask as any).custom_fields || {}) as Record<string, any>;
      const mapped: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawCf)) mapped[k] = String(v ?? '');
      setMetaDrafts(mapped);
    }
  }, [selectedTask?.id, selectedTask?.title, selectedTask?.description, selectedTask?.version]);

  // Refresh timeline when selected task updates (WS broadcast)
  useEffect(() => {
    if (selectedTask?.id) {
      api.getTaskActivities(selectedTask.id).then(setActivities).catch((err) => {
        showToast(err?.message || t('errors.loadActivities'), 'err');
      });
    }
  }, [selectedTask?.id, selectedTask?.version, selectedTask?.comment_count]);

  const timelineEvents = useMemo(() => {
    const items: Array<
      | { kind: 'activity'; id: string; created_at: string; data: TaskActivity }
      | { kind: 'comment'; id: string; created_at: string; data: TaskComment }
    > = [
      ...activities.map((a) => ({ kind: 'activity' as const, id: `act-${a.id}`, created_at: a.created_at, data: a })),
      ...comments.map((c) => ({ kind: 'comment' as const, id: `cmt-${c.id}`, created_at: c.created_at, data: c })),
    ];
    items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return items;
  }, [activities, comments]);

  async function handlePatchTaskSafe(taskId: string, patch: Record<string, any>) {
    setOptimisticTasks((prev) => ({ ...prev, [taskId]: { ...(prev[taskId] || {}), ...patch } }));
    try {
      const updated = await api.patchTask(taskId, patch);
      setOptimisticTasks((prev) => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
      return updated;
    } catch (err: any) {
      setOptimisticTasks((prev) => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
      showToast(err?.message || t('errors.updateTask'), 'err');
      return null;
    }
  }

  async function handleCompleteTask(task: TaskItem, nextStatus: TaskItem['status']) {
    if (!canWrite || task.status === nextStatus) return;
    const prevStatus = task.status;
    if (nextStatus === 'done') {
      setJustCompletedId(task.id);
      window.setTimeout(() => setJustCompletedId((cur) => (cur === task.id ? null : cur)), 650);
    }
    const updated = await handlePatchTaskSafe(task.id, { status: nextStatus });
    if (!updated) return;
    if (nextStatus === 'done') {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      setUndoToast({ taskId: task.id, title: task.title, prevStatus });
      undoTimerRef.current = window.setTimeout(() => setUndoToast(null), 5000);
      if (updated?.spawned_next_task) {
        showToast(t('toasts.taskCompletedRecurring', { date: updated.spawned_next_task.due_date }));
      }
    } else if (prevStatus === 'done') {
      showToast(t('toasts.taskReopened'));
    }
  }

  async function handleDeleteTask(task: TaskItem) {
    try {
      const res = await api.deleteTask(task.id);
      setSelectedTaskId(null);
      if (res?.trash_id) {
        if (trashUndoTimerRef.current) window.clearTimeout(trashUndoTimerRef.current);
        setTrashUndo({ trashId: res.trash_id, title: task.title });
        trashUndoTimerRef.current = window.setTimeout(() => setTrashUndo(null), 8000);
      }
    } catch (err: any) {
      showToast(err?.message || t('trash.deleteError'), 'err');
    }
  }

  async function handleUndoTrash() {
    if (!trashUndo) return;
    const target = trashUndo;
    if (trashUndoTimerRef.current) window.clearTimeout(trashUndoTimerRef.current);
    setTrashUndo(null);
    try {
      const res = await api.restoreTaskTrash(target.trashId);
      showToast(t('trash.restoredToast', { title: target.title }));
      if (res?.task?.id) setSelectedTaskId(res.task.id);
    } catch (err: any) {
      showToast(err?.message || t('trash.restoreError'), 'err');
    }
  }

  async function handleSaveTaskTemplate(task: TaskItem) {
    const name = window.prompt(t('templates.namePrompt'), task.title);
    if (!name || !name.trim()) return;
    try {
      const tpl = await api.createTaskTemplate({ source_task_id: task.id, name: name.trim() });
      showToast(tpl.visibility === 'private' ? t('templates.savedPrivate') : t('templates.saved'));
    } catch (err: any) {
      showToast(err?.message || t('templates.saveError'), 'err');
    }
  }

  async function handleUndoComplete() {
    if (!undoToast) return;
    const target = undoToast;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    setUndoToast(null);
    await handlePatchTaskSafe(target.taskId, { status: target.prevStatus });
    showToast(t('undo.revertedToast', { title: target.title }));
  }

  function toggleColumnCollapsed(colKey: string) {
    setCollapsedCols((prev) => {
      const next = { ...prev, [colKey]: !prev[colKey] };
      try {
        localStorage.setItem('ekoflow_kanban_collapsed_cols', JSON.stringify(next));
      } catch {}
      return next;
    });
  }

  function saveColumnWipLimit(colKey: string, rawVal: string) {
    const parsed = Math.max(0, Math.min(200, Math.round(Number(rawVal) || 0)));
    setWipLimits((prev) => {
      const next = { ...prev };
      if (parsed > 0) next[colKey] = parsed;
      else delete next[colKey];
      try {
        localStorage.setItem('ekoflow_kanban_wip_limits', JSON.stringify(next));
      } catch {}
      return next;
    });
    setWipEditorCol(null);
  }

  async function handleKanbanDrop(
    colId: TaskItem['status'],
    beforeTaskId?: string,
    customId: string | null = null,
    overrideMovingId?: string,
  ) {
    const movingId = overrideMovingId || draggedId;
    if (!movingId || !canWrite) return;
    setDraggedId(null);
    const movingTask = tasks.find((t) => t.id === movingId);
    if (!movingTask) return;

    const colKey = customId ? `cs-${customId}` : colId;
    const colTasks = filtered
      .filter((t) => taskInColumn(t, { id: colId, customId }) && t.id !== movingId)
      .sort((a, b) => Number(a.position || 0) - Number(b.position || 0));

    const plan = computeKanbanDropPositions(colTasks, movingId, beforeTaskId);
    const nextPos = plan.position;
    const wipLim = wipLimits[colKey] ?? wipLimits[colId];
    const nextCount = colTasks.length + 1;
    if (isColumnOverWip(nextCount, wipLim)) {
      const colMeta = boardColumns.find((c) => c.key === colKey) || boardColumns.find((c) => c.id === colId);
      showToast(t('kanban.wipExceededWarning', { column: colMeta ? colMeta.label : colId, count: nextCount, limit: wipLim }), 'err');
    }

    if (colId === 'done' && movingTask.status !== 'done') {
      setJustCompletedId(movingId);
      window.setTimeout(() => setJustCompletedId((cur) => (cur === movingId ? null : cur)), 650);
    }

    let updated: any = null;
    if (plan.needsRebalance && plan.rebalanced.length > 0) {
      setOptimisticTasks((prev) => {
        const copy = { ...prev };
        for (const item of plan.rebalanced) {
          copy[item.id] = {
            ...(copy[item.id] || {}),
            position: item.position,
            ...(item.id === movingId ? { status: colId, custom_status_id: customId } : {}),
          };
        }
        return copy;
      });
      try {
        const res = await api.reorderTasks(
          plan.rebalanced.map((item) => ({
            id: item.id,
            position: item.position,
            ...(item.id === movingId ? { status: colId, custom_status_id: customId } : {}),
          })),
        );
        updated =
          res.updated?.find((u) => u.id === movingId) || {
            ...movingTask,
            status: colId,
            custom_status_id: customId,
            position: nextPos,
          };
      } catch (err: any) {
        showToast(err?.message || t('errors.updateTask'), 'err');
      } finally {
        setOptimisticTasks((prev) => {
          const copy = { ...prev };
          for (const item of plan.rebalanced) delete copy[item.id];
          return copy;
        });
      }
    } else {
      updated = await handlePatchTaskSafe(movingId, { status: colId, custom_status_id: customId, position: nextPos });
    }
    if (updated && colId === 'done' && movingTask.status !== 'done') {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      setUndoToast({ taskId: movingId, title: movingTask.title, prevStatus: movingTask.status });
      undoTimerRef.current = window.setTimeout(() => setUndoToast(null), 5000);
    }
  }

  async function handleSaveCustomField(task: TaskItem, cfId: string, val: string) {
    const prevFields = { ...((task as any).custom_fields || {}) };
    if (String(prevFields[cfId] ?? '') === val) return;
    const prevDraft = String(prevFields[cfId] ?? '');
    setOptimisticTasks((prev) => ({
      ...prev,
      [task.id]: { ...(prev[task.id] || {}), custom_fields: { ...prevFields, [cfId]: val } } as any,
    }));
    try {
      await workExtApi.patchTaskMeta(task.id, { custom_fields: { [cfId]: val } });
      setOptimisticTasks((prev) => {
        const next = { ...prev };
        delete next[task.id];
        return next;
      });
    } catch (err: any) {
      setMetaDrafts((prev) => ({ ...prev, [cfId]: prevDraft }));
      setOptimisticTasks((prev) => {
        const next = { ...prev };
        delete next[task.id];
        return next;
      });
      showToast(err?.message || t('errors.saveCustomField'), 'err');
    }
  }

  async function handleCreateList(e: React.FormEvent) {
    e.preventDefault();
    if (!newListName.trim()) return;
    try {
      const sections = newListSections
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await api.createTaskList({
        name: newListName.trim(),
        color: newListColor,
        sections,
      });
      setNewListName('');
      setNewListSections(t('lists.defaultSections'));
      setListModalOpen(false);
      await refreshTaskLists();
      setSelectedListId(created.id);
      persistViewPrefs({ selectedListId: created.id });
      showToast(t('toasts.listCreated', { name: created.name }));
    } catch (err: any) {
      showToast(err?.message || t('errors.createList'), 'err');
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!projName.trim() || !canWrite) return;
    try {
      const created = await api.createProject({
        name: projName.trim(),
        code: projCode.trim() || projName.trim().slice(0, 3).toUpperCase(),
        color: projColor,
      });
      setProjName('');
      setProjCode('');
      setProjectModalOpen(false);
      setProjectFilter(created.id);
      showToast(t('toasts.projectCreated', { name: created.name }));
    } catch (err: any) {
      showToast(err?.message || t('errors.createProject'), 'err');
    }
  }

  async function handleToggleTimer(task: TaskItem, e?: React.MouseEvent) {
    e?.stopPropagation();
    if (!canWrite) return;
    try {
      await api.toggleTaskTimer(task.id);
      if (selectedTaskId === task.id) {
        await loadTaskDetails(task.id);
      }
    } catch (err: any) {
      showToast(err?.message || t('errors.toggleTimer'), 'err');
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTask || (!commentText.trim() && commentAttachments.length === 0)) return;
    try {
      await api.addTaskComment(selectedTask.id, {
        content: commentText.trim(),
        mentions: commentMentions,
        attachments: commentAttachments.map((f) => ({
          id: f.id,
          name: f.name,
          mime_type: f.mime_type,
          size_bytes: f.size_bytes,
          current_version_num: f.current_version_num,
        })),
      });
      setCommentText('');
      setCommentMentions([]);
      setCommentAttachments([]);
      setMentionMenuOpen(false);
      await loadTaskDetails(selectedTask.id);
    } catch (err: any) {
      showToast(err?.message || t('errors.addComment'), 'err');
    }
  }

  async function handleManualLog(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTask || !canWrite) return;
    const mins = Math.max(1, Number(manualMinutes) || 15);
    await api.addTaskTimeLog(selectedTask.id, mins, manualNote.trim() || t('time.defaultManualNote'));
    setManualNote('');
    await loadTaskDetails(selectedTask.id);
  }

  function shiftMonth(delta: number) {
    const [y, m] = calMonth.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setCalMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  const calendarCells = useMemo(() => {
    const [y, m] = calMonth.split('-').map(Number);
    const firstDow = new Date(y, m - 1, 1).getDay(); // 0=Sun..6=Sat
    const startOffset = (firstDow + 6) % 7; // Mon=0..Sun=6
    const daysInMonth = new Date(y, m, 0).getDate();
    const cells: { day: number | null; dateStr: string | null }[] = [];
    for (let i = 0; i < startOffset; i++) cells.push({ day: null, dateStr: null });
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, dateStr: `${calMonth}-${String(d).padStart(2, '0')}` });
    }
    while (cells.length % 7 !== 0) cells.push({ day: null, dateStr: null });
    return cells;
  }, [calMonth]);

  const weekdayLabels = useMemo(() => getWeekdayNames('short', true, i18n.language), [i18n.language]);
  const calMonthLabel = useMemo(() => {
    const raw = formatDate(`${calMonth}-15`, { month: 'long', year: 'numeric' }, i18n.language);
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : calMonth;
  }, [calMonth, i18n.language]);

  const formatDurationLabel = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? t('time.hoursMinutes', { h, m }) : t('time.minutesOnly', { m });
  };

  const getRunningSeconds = (task: TaskItem) => {
    if (!task.active_timer?.started_at) return 0;
    return Math.max(0, Math.floor((nowTick - new Date(task.active_timer.started_at).getTime()) / 1000));
  };

  return (
    <div className="h-full flex overflow-hidden relative">
      {/* Toast & 5s Undo Complete Banner */}
      {toast && (
        <div
          className={`fixed bottom-20 md:bottom-6 right-6 z-50 px-4 py-2 rounded-full text-white text-xs font-bold shadow-lg ${
            toast.tone === 'err' ? 'bg-[#DC2626]' : 'bg-[#14161B]'
          }`}
        >
          {toast.text}
        </div>
      )}
      {trashUndo && (
        <div
          data-testid="task-trash-undo-toast"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#14161B] text-white text-xs font-semibold shadow-xl flex items-center gap-3 border border-white/10"
        >
          <span className="inline-flex items-center gap-1.5">
            <Trash2 className="w-3.5 h-3.5 text-[#FCA5A5]" />
            <span>{t('trash.movedBanner', { title: trashUndo.title })}</span>
          </span>
          <button
            type="button"
            data-testid="task-trash-undo-btn"
            onClick={handleUndoTrash}
            className="px-2.5 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[#93C5FD] font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Undo2 className="w-3 h-3" /> {t('undo.button')}
          </button>
        </div>
      )}
      {undoToast && (
        <div
          data-testid="task-undo-toast"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#14161B] text-white text-xs font-semibold shadow-xl flex items-center gap-3 border border-white/10"
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-4 rounded-full bg-[#0E9F6E] flex items-center justify-center text-white">
              <Check className="w-2.5 h-2.5" />
            </span>
            <span>{t('undo.completedBanner', { title: undoToast.title })}</span>
          </span>
          <button
            type="button"
            data-testid="task-undo-btn"
            onClick={handleUndoComplete}
            className="px-2.5 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[#93C5FD] font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Undo2 className="w-3 h-3" /> {t('undo.button')}
          </button>
        </div>
      )}

      {/* Lark Tasks Sidebar */}
      <aside
        className="hidden lg:flex w-56 shrink-0 flex-col border-r overflow-y-auto p-3 gap-4 text-xs"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
      >
        <div className="space-y-0.5">
          <div className="px-2 pb-1 text-[10.5px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            {t('sidebar.quickAccess')}
          </div>
          {(
            [
              ['all', t('sidebar.allTasks'), tasks.length],
              ['owned', t('sidebar.owned'), tasks.filter((t) => hasTaskOwner(t, currentUserId)).length],
              ['subscribed', t('sidebar.subscribed'), tasks.filter((t) => (t.follower_ids || []).includes(currentUserId)).length],
              ['active', t('sidebar.active'), tasks.filter((t) => t.status !== 'done').length],
              ['created', t('sidebar.created'), tasks.filter((t) => t.created_by === currentUserId).length],
              ['done', t('sidebar.done'), tasks.filter((t) => t.status === 'done').length],
            ] as const
          ).map(([fid, flabel, fcount]) => {
            const active = sidebarFilter === fid && !selectedListId;
            return (
              <button
                key={fid}
                type="button"
                data-testid={`tasks-sidebar-${fid}`}
                onClick={() => {
                  setSidebarFilter(fid);
                  setSelectedListId(null);
                  persistViewPrefs({ sidebarFilter: fid, selectedListId: null });
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                  active ? 'bg-[#0052FF]/12 text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="truncate">{flabel}</span>
                <span className="text-[10.5px] font-num opacity-75">{fcount}</span>
              </button>
            );
          })}
          {hasOlderDoneTasks && onLoadOlderDoneTasks && (
            <button
              type="button"
              data-testid="tasks-load-older-done"
              disabled={loadingOlderDone}
              onClick={async () => {
                setLoadingOlderDone(true);
                try {
                  await onLoadOlderDoneTasks();
                } catch (err: any) {
                  showToast(err?.message || t('sidebar.loadOlderDoneFailed'), 'err');
                } finally {
                  setLoadingOlderDone(false);
                }
              }}
              className="w-full text-left px-2.5 py-1 text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer disabled:opacity-60"
            >
              {loadingOlderDone ? t('sidebar.loadingOlderDone') : t('sidebar.loadOlderDone')}
            </button>
          )}
        </div>

        <div className="space-y-1 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-[10.5px] font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('sidebar.taskLists')}
            </span>
            {canWrite && (
              <button
                type="button"
                data-testid="create-task-list-btn"
                onClick={() => setListModalOpen(true)}
                className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
                title={t('sidebar.createListTitle')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {taskLists.length === 0 ? (
            <div className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('sidebar.noLists')}
            </div>
          ) : (
            taskLists.map((l) => {
              const active = selectedListId === l.id;
              return (
                <div
                  key={l.id}
                  onClick={() => {
                    setSelectedListId(l.id);
                    setSidebarFilter('all');
                    persistViewPrefs({ selectedListId: l.id, sidebarFilter: 'all' });
                  }}
                  data-testid={`tasks-list-nav-${l.id}`}
                  className={`group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                    active ? 'bg-[#0052FF]/12 text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: l.color || '#0052FF' }} />
                    <span className="truncate">{l.name}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(l.my_role === 'owner' || l.restrict_tasks) && (
                      <button
                        type="button"
                        disabled={l.my_role !== 'owner'}
                        onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            await api.updateTaskList(l.id, { restrict_tasks: !l.restrict_tasks });
                            await refreshTaskLists();
                          } catch (err: any) {
                            showToast(err?.message || 'Error', 'err');
                          }
                        }}
                        className={`${l.restrict_tasks ? '' : 'opacity-0 group-hover:opacity-100 '}p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer`}
                        title={l.restrict_tasks ? t('sidebar.listPrivateOn') : t('sidebar.listPrivateOff')}
                      >
                        <Lock className={`w-3 h-3 ${l.restrict_tasks ? 'text-[#D97706]' : ''}`} />
                      </button>
                    )}
                    {l.my_role === 'owner' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMemberModalListId(l.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                        title={t('sidebar.listPermissionsTitle')}
                      >
                        <Users className="w-3 h-3" />
                      </button>
                    )}
                    <span className="text-[10.5px] font-num opacity-75">{l.task_count}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
      {/* Project Filter Strip */}
      <div
        className="px-4 py-2 border-b flex items-center gap-1.5 overflow-x-auto shrink-0"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
      >
        <span className="text-[11px] font-extrabold uppercase tracking-wider mr-1 shrink-0" style={{ color: 'var(--text-muted)' }}>
          {t('projectStrip.label')}
        </span>
        <button
          onClick={() => setProjectFilter('all')}
          className={`px-2.5 py-1 rounded-md text-xs font-semibold shrink-0 cursor-pointer ${
            projectFilter === 'all' ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          {t('projectStrip.all', { count: tasks.length })}
        </button>
        {projects.map((p) => {
          const active = projectFilter === p.id;
          const cnt = tasks.filter((t) => (t.project_id || 'proj-ekotech') === p.id).length;
          return (
            <button
              key={p.id}
              onClick={() => setProjectFilter(p.id)}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold shrink-0 flex items-center gap-1.5 cursor-pointer ${
                active ? 'bg-[#0B1F5C] text-white' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: p.color }} />
              <span>{p.name}</span>
              <span className="text-[10px] opacity-75 font-num">({cnt})</span>
            </button>
          );
        })}
        {canWrite && (
          <button
            onClick={() => setProjectModalOpen(true)}
            data-testid="new-project-btn"
            className="ml-auto px-2.5 py-1 rounded-md text-xs font-semibold border hover:bg-[var(--bg-hover)] flex items-center gap-1 shrink-0 cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <FolderKanban className="w-3.5 h-3.5" /> {t('projectStrip.newProject')}
          </button>
        )}
      </div>

      {/* Main Toolbar */}
      <header className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto min-w-0">
          <div className="flex rounded-lg p-0.5 bg-[var(--bg-subtle)] overflow-x-auto max-w-full no-scrollbar">
            {[
              { id: 'kanban', label: t('views.kanban'), icon: LayoutGrid },
              { id: 'list', label: t('views.list'), icon: List },
              { id: 'calendar', label: t('views.calendar'), icon: CalendarIcon },
              { id: 'timeline', label: t('views.timeline'), icon: BarChart2 },
              { id: 'workload', label: t('views.workload'), icon: FolderKanban },
              { id: 'focus', label: t('views.focus'), icon: Target },
            ].map((v) => {
              const Icon = v.icon;
              return (
                <button
                  key={v.id}
                  onClick={() => {
                    setViewMode(v.id as any);
                    persistViewPrefs({ viewMode: v.id as any });
                  }}
                  data-testid={`tasks-view-${v.id}`}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                    viewMode === v.id ? 'bg-[var(--bg-card)] shadow-sm text-[#0052FF]' : ''
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {v.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('toolbar.searchPlaceholder')}
              className="bg-transparent outline-none text-xs w-32 sm:w-44"
            />
          </div>

          <select
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="studio-input rounded-lg px-2.5 py-1.5 text-xs font-medium"
          >
            <option value="all">{t('toolbar.allMembers')}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                ['all', t('toolbar.quickAll')],
                ['mine', t('toolbar.quickMine')],
                ['overdue', t('toolbar.quickOverdue')],
                ['urgent', t('toolbar.quickUrgent')],
              ] as const
            ).map(([qfId, qfLabel]) => (
              <button
                key={qfId}
                type="button"
                data-testid={`tasks-quick-filter-${qfId}`}
                onClick={() => setQuickFilter(qfId)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition ${
                  quickFilter === qfId
                    ? 'bg-[#0052FF] text-white'
                    : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {qfLabel}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {tasksMeta?.has_more && onLoadMoreTasks && (
            <button
              type="button"
              data-testid="tasks-load-more-btn"
              disabled={loadingMoreTasks}
              onClick={() => void onLoadMoreTasks()}
              className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent)' }}
            >
              <RefreshCw className={`w-3 h-3 ${loadingMoreTasks ? 'animate-spin' : ''}`} />
              <span>
                {loadingMoreTasks
                  ? t('kanban.loadingMore')
                  : t('kanban.loadMore', { loaded: tasks.length, total: tasksMeta.total })}
              </span>
            </button>
          )}
          {(viewMode === 'kanban' || viewMode === 'focus') && (
            <div className="flex items-center gap-1.5">
              <span className="hidden lg:inline text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                {t('kanban.swimlaneLabel')}
              </span>
              <select
                data-testid="kanban-swimlane-select"
                value={swimlaneMode}
                onChange={(e) => setSwimlaneMode(e.target.value as KanbanSwimlaneMode)}
                className="studio-input rounded-lg px-2 py-1.5 text-xs font-medium"
              >
                <option value="none">{t('kanban.swimlaneNone')}</option>
                <option value="assignee">{t('kanban.swimlaneAssignee')}</option>
                <option value="priority">{t('kanban.swimlanePriority')}</option>
              </select>
            </div>
          )}
          <button
            onClick={() => setStatusModalOpen(true)}
            data-testid="tasks-statuses-btn"
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ListChecks className="w-3.5 h-3.5" /> {t('statuses.button')}
          </button>
          <button
            onClick={() => setTemplatesOpen(true)}
            data-testid="tasks-templates-btn"
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <LayoutTemplate className="w-3.5 h-3.5" /> {t('templates.button')}
          </button>
          <button
            onClick={() => setTrashOpen(true)}
            data-testid="tasks-trash-btn"
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Trash2 className="w-3.5 h-3.5" /> {t('trash.button')}
          </button>
          <button
            onClick={() => api.downloadTasksCsv()}
            data-testid="tasks-export-csv"
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Download className="w-3.5 h-3.5" /> {t('toolbar.exportCsv')}
          </button>

          {canWrite && (
            <button
              onClick={() => openQuickTask()}
              data-testid="new-task-btn"
              className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {t('toolbar.newTask')}
            </button>
          )}
        </div>
      </header>

      {/* Content */}
      {viewMode === 'kanban' || viewMode === 'focus' ? (
        <div className="flex-1 overflow-auto p-4 space-y-4">
          {groupTasksBySwimlane(
            filtered,
            swimlaneMode,
            (id) => getUser(id)?.name || t('kanban.unassignedLane'),
            (prio) => (PRIORITY_LABEL_KEYS[prio] ? t(PRIORITY_LABEL_KEYS[prio]) : prio),
            t('kanban.unassignedLane'),
          ).map((lane) => (
            <div key={lane.key} className="space-y-2">
              {swimlaneMode !== 'none' && (
                <div className="flex items-center gap-2 px-1">
                  <span className="text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)]" style={{ color: 'var(--text-primary)' }}>
                    {lane.label} ({lane.tasks.length})
                  </span>
                  <div className="flex-1 h-px" style={{ background: 'var(--border-subtle)' }} />
                </div>
              )}
              <div className="flex gap-3.5 items-stretch min-h-[260px]">
          {boardColumns.map((col) => {
            const colTasks = lane.tasks
              .filter((t) => taskInColumn(t, col))
              .sort((a, b) => Number(a.position || 0) - Number(b.position || 0));
            const allColTasksCount = filtered.filter((t) => taskInColumn(t, col)).length;
            const wipLim = wipLimits[col.key] ?? (!col.customId ? wipLimits[col.id] : undefined);
            const overWip = isColumnOverWip(allColTasksCount, wipLim);
            const isCollapsed = Boolean(collapsedCols[col.key]);
            if (isCollapsed) {
              return (
                <div
                  key={col.key}
                  data-testid={`kanban-col-${col.key}`}
                  data-kanban-col={col.id}
                  data-kanban-custom-status={col.customId || ''}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => handleKanbanDrop(col.id, undefined, col.customId)}
                  onClick={() => toggleColumnCollapsed(col.key)}
                  title={t('kanban.expandCol')}
                  className={`w-12 shrink-0 flex flex-col items-center justify-between py-3 rounded-xl border cursor-pointer hover:border-[#0052FF]/50 transition ${
                    overWip ? 'ring-2 ring-rose-500/60' : ''
                  }`}
                  style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}
                >
                  <PanelLeftOpen className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  <span className="text-[11px] font-extrabold [writing-mode:vertical-rl] rotate-180 tracking-wide">
                    {col.label}
                  </span>
                  <span
                    className={`text-[11px] font-num font-bold px-1.5 py-0.5 rounded ${
                      overWip ? 'bg-rose-500/15 text-rose-600' : 'bg-[var(--bg-card)]'
                    }`}
                  >
                    {colTasks.length}{wipLim ? `/${wipLim}` : ''}
                  </span>
                </div>
              );
            }
            return (
              <div
                key={col.key}
                data-testid={`kanban-col-${col.key}`}
                data-kanban-col={col.id}
                data-kanban-custom-status={col.customId || ''}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleKanbanDrop(col.id, undefined, col.customId)}
                className={`w-76 shrink-0 flex flex-col rounded-xl p-2.5 border relative ${
                  overWip ? 'ring-2 ring-rose-500/50 border-rose-400' : ''
                }`}
                style={{ background: 'var(--bg-sidebar)', borderColor: overWip ? undefined : 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between px-1.5 py-1.5 mb-2 gap-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: col.color }} />
                    <span className="text-xs font-extrabold truncate">{col.label}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 relative">
                    <button
                      type="button"
                      data-testid={`kanban-wip-btn-${col.key}`}
                      title={t('kanban.wipLimitTitle')}
                      onClick={() => {
                        if (wipEditorCol === col.key) {
                          setWipEditorCol(null);
                        } else {
                          setWipInputDraft(String(wipLim || 0));
                          setWipEditorCol(col.key);
                        }
                      }}
                      className={`text-xs font-num font-bold px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${
                        overWip ? 'bg-rose-500/15 text-rose-600' : 'bg-[var(--bg-card)]'
                      }`}
                      style={overWip ? undefined : { color: 'var(--text-muted)' }}
                    >
                      <span>{colTasks.length}{wipLim ? `/${wipLim}` : ''}</span>
                      <SlidersHorizontal className="w-2.5 h-2.5 opacity-60" />
                    </button>
                    <button
                      type="button"
                      data-testid={`kanban-collapse-btn-${col.key}`}
                      title={t('kanban.collapseCol')}
                      onClick={() => toggleColumnCollapsed(col.key)}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <PanelLeftClose className="w-3.5 h-3.5" />
                    </button>
                    {wipEditorCol === col.key && (
                      <div
                        className="absolute right-0 top-7 z-30 p-2 rounded-xl border shadow-lg w-44 space-y-1.5"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="text-[10.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          {t('kanban.wipLimitPrompt', { column: col.label })}
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            max={200}
                            value={wipInputDraft}
                            onChange={(e) => setWipInputDraft(e.target.value)}
                            className="studio-input flex-1 rounded px-2 py-1 text-xs font-num"
                          />
                          <button
                            type="button"
                            onClick={() => saveColumnWipLimit(col.key, wipInputDraft)}
                            className="studio-btn-primary rounded px-2 py-1 text-[11px] font-semibold cursor-pointer"
                          >
                            OK
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                  {colTasks.map((task) => {
                    const ownerIds = task.assignee_ids?.length ? task.assignee_ids : task.assignee_id ? [task.assignee_id] : [];
                    const ownerUsers = ownerIds.map((id) => getUser(id)).filter(Boolean) as User[];
                    const prog = taskProgress(task);
                    const proj = projectMap.get(task.project_id || 'proj-ekotech');
                    const running = Boolean(task.active_timer);
                    const hasReminder = Boolean(task.reminder_rule && task.reminder_rule !== 'none');
                    const hasRepeat = Boolean(task.recurrence_rule && task.recurrence_rule !== 'none');
                    const isAllMode = task.completion_mode === 'all' && ownerIds.length > 1;
                    const doneByCount = (task.completed_by || []).filter((c) => ownerIds.includes(c.user_id)).length;
                    const isSpringing = justCompletedId === task.id;
                    return (
                      <div
                        key={task.id}
                        draggable={canWrite}
                        onDragStart={() => setDraggedId(task.id)}
                        onDragOver={(e) => {
                          if (draggedId && draggedId !== task.id) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.stopPropagation();
                          void handleKanbanDrop(col.id, task.id, col.customId);
                        }}
                        onClick={() => setSelectedTaskId(task.id)}
                        data-testid={`kanban-card-${task.id}`}
                        data-kanban-card={task.id}
                        className="studio-card rounded-lg p-3 space-y-2 cursor-pointer hover:border-[#0052FF]/50 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1 flex-wrap">
                            {canWrite && (
                              <span
                                role="button"
                                aria-label={t('kanban.touchDragHint')}
                                title={t('kanban.touchDragHint')}
                                onClick={(e) => e.stopPropagation()}
                                onTouchStart={(e) => {
                                  if (!e.touches?.[0]) return;
                                  e.stopPropagation();
                                  const touch = e.touches[0];
                                  setDraggedId(task.id);
                                  setTouchDrag({ taskId: task.id, title: task.title, x: touch.clientX, y: touch.clientY });
                                }}
                                onTouchMove={(e) => {
                                  if (!touchDrag || !e.touches?.[0]) return;
                                  const touch = e.touches[0];
                                  setTouchDrag((prev) => (prev ? { ...prev, x: touch.clientX, y: touch.clientY } : null));
                                }}
                                onTouchEnd={(e) => {
                                  if (!touchDrag) return;
                                  e.stopPropagation();
                                  const touch = e.changedTouches?.[0];
                                  const moving = touchDrag.taskId;
                                  setTouchDrag(null);
                                  if (!touch) return;
                                  const hitEl = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null;
                                  const cardEl = hitEl?.closest('[data-kanban-card]') as HTMLElement | null;
                                  const colEl = hitEl?.closest('[data-kanban-col]') as HTMLElement | null;
                                  const targetCol = colEl?.getAttribute('data-kanban-col') as TaskItem['status'] | null;
                                  const targetCustomId = colEl?.getAttribute('data-kanban-custom-status') || null;
                                  const targetBefore = cardEl?.getAttribute('data-kanban-card') || undefined;
                                  if (targetCol && targetBefore !== moving) {
                                    void handleKanbanDrop(targetCol, targetBefore, targetCustomId, moving);
                                  } else {
                                    setDraggedId(null);
                                  }
                                }}
                                className="touch-none p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-grab active:cursor-grabbing shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <GripVertical className="w-3.5 h-3.5" />
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={!canWrite}
                              data-testid={`kanban-complete-${task.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleCompleteTask(task, task.status === 'done' ? 'todo' : 'done');
                              }}
                              className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-transform ${
                                isSpringing ? 'scale-125' : ''
                              } ${
                                task.status === 'done'
                                  ? 'bg-[#0E9F6E] border-[#0E9F6E] text-white'
                                  : 'border-[var(--border-strong)] hover:border-[#0052FF]'
                              }`}
                              title={task.status === 'done' ? t('kanban.reopenTask') : t('kanban.markDone')}
                            >
                              {task.status === 'done' && <Check className="w-2.5 h-2.5" />}
                            </button>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${PRIORITY_STYLE[task.priority]}`}>
                              {PRIORITY_LABEL_KEYS[task.priority] ? t(PRIORITY_LABEL_KEYS[task.priority]) : task.priority}
                            </span>
                            {proj && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white"
                                style={{ background: proj.color }}
                              >
                                {proj.code}
                              </span>
                            )}
                            {hasRepeat && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/12 text-[#0F9D76] inline-flex items-center gap-0.5" title={t('kanban.recurringTitle')}>
                                <Repeat className="w-2.5 h-2.5" />
                              </span>
                            )}
                            {hasReminder && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#0052FF]/10 text-[#0052FF] inline-flex items-center gap-0.5" title={t('kanban.reminderTitle')}>
                                <Bell className="w-2.5 h-2.5" />
                              </span>
                            )}
                          </div>
                          {task.due_date && (
                            <span className="text-[10px] font-num flex items-center gap-0.5 shrink-0" style={{ color: 'var(--text-muted)' }}>
                              <Clock className="w-3 h-3" /> {task.due_date}{task.due_time ? ` ${task.due_time}` : ''}
                            </span>
                          )}
                        </div>

                        <div className="text-xs font-bold leading-snug">{task.title}</div>

                        {prog.total > 0 && (
                          <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden" data-testid={`kanban-progress-${task.id}`}>
                            <div
                              className="h-full rounded-full bg-[#0F9D76] transition-all"
                              style={{ width: `${prog.percent}%` }}
                            />
                          </div>
                        )}

                        <div className="flex items-center justify-between pt-1 gap-2">
                          <div className="flex items-center gap-2 text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                            {(task.actual_minutes || 0) > 0 || running ? (
                              <span className={`px-1.5 py-0.5 rounded font-bold ${running ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'}`}>
                                {running ? t('kanban.running') : formatDurationLabel(task.actual_minutes || 0)}
                              </span>
                            ) : null}
                            {isAllMode && (
                              <span className="px-1.5 py-0.5 rounded bg-[#0052FF]/10 text-[#0052FF] font-bold" title={t('kanban.coOwnersAllTitle')}>
                                {t('kanban.coOwnersProgress', { done: doneByCount, total: ownerIds.length })}
                              </span>
                            )}
                            {prog.total > 0 && <span>{t('kanban.subtaskCount', { done: prog.done, total: prog.total })}</span>}
                            {(task.comment_count || 0) > 0 && (
                              <span className="inline-flex items-center gap-0.5">
                                <MessageSquare className="w-3 h-3" /> {task.comment_count}
                              </span>
                            )}
                            {(task.cloud_files?.length || 0) > 0 && (
                              <span className="inline-flex items-center gap-0.5">
                                <Paperclip className="w-3 h-3" /> {task.cloud_files!.length}
                              </span>
                            )}
                          </div>
                          {ownerUsers.length > 0 && (
                            <div className="flex items-center -space-x-1.5 shrink-0">
                              {ownerUsers.slice(0, 3).map((owner) => (
                                <div
                                  key={owner.id}
                                  className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold ring-2 ring-[var(--bg-card)]"
                                  style={{ background: owner.avatar_color }}
                                  title={owner.name}
                                >
                                  {owner.avatar_initials}
                                </div>
                              ))}
                              {ownerUsers.length > 3 && (
                                <div className="w-6 h-6 rounded-full flex items-center justify-center bg-[var(--bg-subtle)] text-[9px] font-bold ring-2 ring-[var(--bg-card)]">
                                  +{ownerUsers.length - 3}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {canWrite && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const val = (kanbanDrafts[col.key] || '').trim();
                      if (!val) return;
                      setKanbanDrafts((prev) => ({ ...prev, [col.key]: '' }));
                      await api.createTask({
                        title: val,
                        status: col.id,
                        ...(col.customId ? { custom_status_id: col.customId } : {}),
                        ...(selectedListId ? { list_id: selectedListId } : {}),
                        priority: 'medium',
                        assignee_id: currentUserId,
                        project_id: projectFilter !== 'all' ? projectFilter : projects[0]?.id || 'proj-ekotech',
                        due_date: todayIso,
                      });
                      showToast(t('kanban.addedToColumn', { column: col.label }));
                    }}
                    className="pt-2 mt-1 border-t"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <input
                      type="text"
                      value={kanbanDrafts[col.key] || ''}
                      onChange={(e) => setKanbanDrafts((prev) => ({ ...prev, [col.key]: e.target.value }))}
                      placeholder={t('kanban.quickAddPlaceholder')}
                      className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                    />
                  </form>
                )}
              </div>
            );
          })}
              </div>
            </div>
          ))}
          {touchDrag && (
            <div
              className="fixed z-50 pointer-events-none px-3 py-1.5 rounded-lg bg-[#0052FF] text-white text-xs font-bold shadow-xl max-w-[220px] truncate"
              style={{ left: touchDrag.x + 10, top: touchDrag.y - 24 }}
            >
              {touchDrag.title}
            </div>
          )}
        </div>
      ) : viewMode === 'list' ? (
        <LarkTaskTable
          tasks={filtered}
          allTasksMap={allTasksMap}
          users={users}
          currentUserId={currentUserId}
          taskLists={taskLists}
          activeList={activeList}
          todayIso={todayIso}
          canWrite={canWrite}
          canDelete={canDelete}
          prefs={viewPrefs}
          onUpdatePrefs={persistViewPrefs}
          selectedTaskIds={selectedTaskIds}
          onToggleSelectTask={(id) =>
            setSelectedTaskIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
          }
          onToggleSelectAll={(checked) => setSelectedTaskIds(checked ? filtered.map((t) => t.id) : [])}
          onBulkAction={async (action) => {
            try {
              if (action === 'doing') {
                await api.bulkUpdateTasks({ ids: selectedTaskIds, action: 'status', value: 'doing' });
                showToast(t('bulk.movedToInProgress', { count: selectedTaskIds.length }));
              } else if (action === 'done') {
                await api.bulkUpdateTasks({ ids: selectedTaskIds, action: 'status', value: 'done' });
                showToast(t('bulk.completedCount', { count: selectedTaskIds.length }));
              } else {
                await api.bulkUpdateTasks({ ids: selectedTaskIds, action: 'delete' });
                if (selectedTaskId && selectedTaskIds.includes(selectedTaskId)) setSelectedTaskId(null);
                showToast(t('bulk.deletedCount', { count: selectedTaskIds.length }));
              }
              setSelectedTaskIds([]);
            } catch (err: any) {
              showToast(err?.message || t('errors.bulkFailed'), 'err');
            }
          }}
          onClearSelected={() => setSelectedTaskIds([])}
          onOpenTask={(id) => setSelectedTaskId(id)}
          onCompleteTask={handleCompleteTask}
          onPatchTask={handlePatchTaskSafe}
          onAddTaskToList={async (listId, taskId, sectionId) => {
            try {
              await api.addTaskToList(listId, taskId, sectionId);
              await refreshTaskLists();
            } catch (err: any) {
              showToast(err?.message || t('errors.addToList'), 'err');
            }
          }}
          onRemoveTaskFromList={async (listId, taskId) => {
            try {
              await api.removeTaskFromList(listId, taskId);
              await refreshTaskLists();
            } catch (err: any) {
              showToast(err?.message || t('errors.removeFromList'), 'err');
            }
          }}
          onMoveTaskInList={async (listId, taskId, sectionId, pos) => {
            try {
              await api.moveTaskInList(listId, taskId, { section_id: sectionId, position: pos });
              await refreshTaskLists();
            } catch (err: any) {
              showToast(err?.message || t('errors.moveSection'), 'err');
            }
          }}
          onCreateSection={async (listId, name) => {
            try {
              await api.createTaskListSection(listId, name);
              await refreshTaskLists();
              showToast(t('bulk.addedSection', { name }));
            } catch (err: any) {
              showToast(err?.message || t('errors.createSection'), 'err');
            }
          }}
          justCompletedId={justCompletedId}
          getUser={getUser}
        />
      ) : viewMode === 'timeline' ? (
        <TaskGanttView
          tasks={filtered}
          dependencies={allDependencies}
          todayIso={todayIso}
          canWrite={canWrite}
          getUser={getUser}
          onOpenTask={(id) => setSelectedTaskId(id)}
          onUpdateTaskDates={async (task, nextStart, nextDue) => {
            const ok = await handlePatchTaskSafe(task.id, { start_date: nextStart, due_date: nextDue });
            if (ok) showToast(t('gantt.scheduleUpdated', { start: nextStart, due: nextDue }));
          }}
        />
      ) : viewMode === 'workload' ? (
        <div data-testid="tasks-workload-board" className="flex-1 overflow-auto p-4 space-y-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                {t('workload.sprintsHeading', { count: sprints.length })}
              </h3>
              {canWrite && (
                <button
                  type="button"
                  data-testid="tasks-create-sprint-btn"
                  onClick={() => setSprintModalOpen(true)}
                  className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> {t('workload.createSprintBtn')}
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {sprints.map((sp) => (
                <div key={sp.id} className="studio-card rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold truncate">{sp.name}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <StatusBadge
                        tone={sp.status === 'completed' ? 'success' : 'accent'}
                        label={t('workload.sprintProgress', {
                          progress: sp.progress ?? 0,
                          done: sp.done_count,
                          total: sp.task_count,
                        })}
                        tabular
                      />
                      {canWrite && sp.status !== 'completed' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.completeSprint(sp.id, null);
                            await refreshWorkPro();
                          }}
                          className="px-2 py-0.5 rounded border border-[var(--border-hairline)] text-[10.5px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          {t('workload.completeSprint')}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {sp.goal || `${sp.start_date} → ${sp.end_date}`}
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div className="h-full bg-[var(--accent)]" style={{ width: `${Math.min(100, sp.progress || 0)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {t('workload.teamWorkloadHeading')}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {(workload?.members || []).map((m: any) => (
                <div key={m.user_id} className="studio-card rounded-xl p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-bold">{m.name}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{m.department}</div>
                    </div>
                    <StatusBadge
                      tone={m.level === 'overloaded' ? 'danger' : m.level === 'busy' ? 'warning' : 'success'}
                      label={`${m.load_percent}% (${m.assigned_hours}h/${m.capacity_hours}h)`}
                      tabular
                    />
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className="h-full"
                      style={{
                        width: `${Math.min(100, m.load_percent || 0)}%`,
                        background: m.level === 'overloaded' ? 'var(--danger)' : m.level === 'busy' ? 'var(--warning)' : 'var(--success)',
                      }}
                    />
                  </div>
                  <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {t('workload.openTasksCount', { count: (m.tasks || []).length })}
                    {m.leave_days > 0 ? t('workload.leaveDaysSuffix', { days: m.leave_days }) : ''}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Custom Fields Builder */}
          <div className="studio-card rounded-xl p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold">{t('workload.customFieldsHeading', { count: customFields.length })}</div>
              {canWrite && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!cfName.trim()) return;
                    await workExtApi.createTaskCustomField({ name: cfName.trim(), field_type: cfType });
                    setCfName('');
                    await refreshWorkPro();
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={cfName}
                    onChange={(e) => setCfName(e.target.value)}
                    placeholder={t('workload.customFieldPlaceholder')}
                    className="studio-input rounded-lg px-2.5 py-1 text-xs"
                  />
                  <select value={cfType} onChange={(e) => setCfType(e.target.value)} className="studio-input rounded-lg px-2 py-1 text-xs">
                    <option value="text">{t('workload.fieldTypes.text')}</option>
                    <option value="number">{t('workload.fieldTypes.number')}</option>
                    <option value="date">{t('workload.fieldTypes.date')}</option>
                    <option value="checkbox">{t('workload.fieldTypes.checkbox')}</option>
                  </select>
                  <button type="submit" className="studio-btn-primary px-3 py-1 rounded-lg text-xs cursor-pointer">
                    {t('workload.addFieldBtn')}
                  </button>
                </form>
              )}
            </div>
            {customFields.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {customFields.map((cf) => (
                  <span key={cf.id} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-2)]">
                    <span className="font-semibold">{cf.name}</span>
                    <span className="text-[10.5px] text-[var(--text-muted)]">({cf.field_type})</span>
                    {canWrite && (
                      <button
                        type="button"
                        onClick={async () => {
                          await workExtApi.deleteTaskCustomField(cf.id);
                          await refreshWorkPro();
                        }}
                        className="text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          <MotionModal open={sprintModalOpen} onClose={() => setSprintModalOpen(false)} title={t('workload.sprintModalTitle')} size="md">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newSprint.name.trim()) return;
                await api.createSprint({ ...newSprint, name: newSprint.name.trim(), project_id: projectFilter === 'all' ? undefined : projectFilter });
                setNewSprint({ name: '', goal: '', start_date: vnTodayIso(0), end_date: vnTodayIso(13) });
                setSprintModalOpen(false);
                await refreshWorkPro();
              }}
              className="p-5 space-y-3 text-xs"
            >
              <div>
                <label className="block font-semibold mb-1">{t('workload.sprintNameLabel')}</label>
                <input
                  type="text"
                  required
                  value={newSprint.name}
                  onChange={(e) => setNewSprint((p) => ({ ...p, name: e.target.value }))}
                  placeholder={t('workload.sprintNamePlaceholder')}
                  className="studio-input w-full rounded-xl px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('workload.sprintGoalLabel')}</label>
                <input
                  type="text"
                  value={newSprint.goal}
                  onChange={(e) => setNewSprint((p) => ({ ...p, goal: e.target.value }))}
                  className="studio-input w-full rounded-xl px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">{t('workload.startDateLabel')}</label>
                  <input type="date" value={newSprint.start_date} onChange={(e) => setNewSprint((p) => ({ ...p, start_date: e.target.value }))} className="studio-input w-full rounded-xl px-3 py-2 tabular-nums" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{t('workload.endDateLabel')}</label>
                  <input type="date" value={newSprint.end_date} onChange={(e) => setNewSprint((p) => ({ ...p, end_date: e.target.value }))} className="studio-input w-full rounded-xl px-3 py-2 tabular-nums" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setSprintModalOpen(false)} className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] cursor-pointer">{t('workload.cancel')}</button>
                <button type="submit" className="studio-btn-primary px-4 py-2 rounded-xl cursor-pointer">{t('workload.createSprintSubmit')}</button>
              </div>
            </form>
          </MotionModal>
        </div>
      ) : (
        /* Calendar Deadline View */
        <div className="flex-1 overflow-auto p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button onClick={() => shiftMonth(-1)} className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-extrabold font-num">{calMonthLabel}</span>
              <button onClick={() => shiftMonth(1)} className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setCalMonth(todayIso.slice(0, 7))}
                className="px-2.5 py-1 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('calendar.today')}
              </button>
            </div>
          </div>

          <div className="studio-card rounded-xl overflow-hidden w-full">
            <div className="grid grid-cols-7 border-b text-[11px] font-bold uppercase text-center" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)', color: 'var(--text-muted)' }}>
              {weekdayLabels.map((d) => (
                <div key={d} className="py-2 border-r last:border-r-0" style={{ borderColor: 'var(--border-subtle)' }}>
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {calendarCells.map((cell, idx) => {
                const dayTasks = cell.dateStr ? filtered.filter((t) => t.due_date === cell.dateStr) : [];
                const isTodayCell = cell.dateStr === todayIso;
                return (
                  <div
                    key={idx}
                    data-testid={cell.dateStr ? `tasks-cal-day-${cell.dateStr}` : undefined}
                    onClick={() => {
                      if (canWrite && cell.dateStr) openQuickTask({ date: cell.dateStr });
                    }}
                    onDragOver={(e) => {
                      if (canWrite && cell.dateStr) e.preventDefault();
                    }}
                    onDrop={async (e) => {
                      if (!canWrite || !cell.dateStr || !draggedId) return;
                      e.preventDefault();
                      const id = draggedId;
                      setDraggedId(null);
                      await api.patchTask(id, { due_date: cell.dateStr });
                      showToast(t('calendar.dueMoved', { date: formatDateShort(cell.dateStr) }));
                    }}
                    className={`group/day min-h-20 sm:min-h-28 p-1 sm:p-1.5 border-r border-b last:border-r-0 space-y-1 transition min-w-0 ${
                      canWrite && cell.dateStr ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : ''
                    }`}
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: cell.day ? (isTodayCell ? 'var(--accent-soft)' : 'var(--bg-card)') : 'var(--bg-subtle)',
                    }}
                  >
                    {cell.day && (
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`text-[11px] font-num font-bold ${isTodayCell ? 'text-[#0052FF]' : ''}`}
                          style={!isTodayCell ? { color: 'var(--text-muted)' } : undefined}
                        >
                          {cell.day}
                        </span>
                        {canWrite && (
                          <span className="opacity-0 group-hover/day:opacity-100 text-[10px] font-semibold text-[#0052FF] transition-opacity hidden sm:inline">
                            {t('calendar.addQuickTask')}
                          </span>
                        )}
                      </div>
                    )}
                    {dayTasks.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        draggable={canWrite}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          setDraggedId(t.id);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedTaskId(t.id);
                        }}
                        className="w-full text-left px-1.5 py-1 rounded text-[11px] font-semibold truncate cursor-pointer block"
                        style={{
                          background: t.status === 'done' ? 'rgba(14,159,110,0.12)' : 'var(--accent-soft)',
                          color: t.status === 'done' ? '#0E9F6E' : '#0052FF',
                        }}
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Detail Drawer */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#0B101D]/40" onClick={() => setSelectedTaskId(null)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg h-full p-5 overflow-y-auto flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${PRIORITY_STYLE[selectedTask.priority]}`}>
                  {PRIORITY_LABEL_KEYS[selectedTask.priority] ? t(PRIORITY_LABEL_KEYS[selectedTask.priority]) : selectedTask.priority}
                </span>
                {projectMap.get(selectedTask.project_id || 'proj-ekotech') && (
                  <span
                    className="px-2 py-0.5 rounded text-[11px] font-bold text-white"
                    style={{ background: projectMap.get(selectedTask.project_id || 'proj-ekotech')!.color }}
                  >
                    {projectMap.get(selectedTask.project_id || 'proj-ekotech')!.name}
                  </span>
                )}
              </div>
                <div className="flex items-center gap-1">
                {canWrite && (
                  <button
                    type="button"
                    data-testid="drawer-complete-btn"
                    onClick={() => void handleCompleteTask(selectedTask, selectedTask.status === 'done' ? 'todo' : 'done')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-transform ${
                      justCompletedId === selectedTask.id ? 'scale-105' : ''
                    } ${
                      selectedTask.status === 'done'
                        ? 'bg-[#0E9F6E] text-white'
                        : 'border hover:border-[#0E9F6E] hover:text-[#0E9F6E]'
                    }`}
                    style={selectedTask.status === 'done' ? undefined : { borderColor: 'var(--border-subtle)' }}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{selectedTask.status === 'done' ? t('drawer.statusDone') : t('drawer.markDone')}</span>
                  </button>
                )}
                {canWrite && (
                  <button
                    type="button"
                    data-testid="task-duplicate-btn"
                    onClick={async () => {
                      const cloned = await api.duplicateTask(selectedTask.id);
                      if (cloned?.id) setSelectedTaskId(cloned.id);
                      showToast(t('drawer.duplicatedToast'));
                    }}
                    className="px-2.5 py-1 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title={t('drawer.duplicateTitle')}
                  >
                    <Copy className="w-3.5 h-3.5 text-[#0052FF]" />
                    <span>{t('drawer.duplicate')}</span>
                  </button>
                )}
                {canWrite && (
                  <button
                    type="button"
                    data-testid="task-save-template-btn"
                    onClick={() => void handleSaveTaskTemplate(selectedTask)}
                    className="p-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                    title={t('templates.saveTask')}
                    aria-label={t('templates.saveTask')}
                  >
                    <BookmarkPlus className="w-4 h-4 text-[#0052FF]" />
                  </button>
                )}
                {canDelete && (
                  <button
                    data-testid="task-delete-btn"
                    onClick={() => void handleDeleteTask(selectedTask)}
                    title={t('trash.moveTitle')}
                    aria-label={t('trash.moveTitle')}
                    className="p-1.5 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
                <button
                  onClick={() => setSelectedTaskId(null)}
                  aria-label={t('drawer.closeAria')}
                  data-testid="close-task-drawer"
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {canWrite ? (
              <div className="space-y-2">
                <input
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => {
                    const trimmed = titleDraft.trim();
                    if (trimmed && trimmed !== selectedTask.title) {
                      api.patchTask(selectedTask.id, { title: trimmed });
                      showToast(t('drawer.titleUpdatedToast'));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  }}
                  className="w-full bg-transparent outline-none text-base font-extrabold px-1.5 py-1 -mx-1.5 rounded-lg hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-surface-2)] border border-transparent focus:border-[var(--accent)]"
                />
                <textarea
                  rows={2}
                  value={descDraft}
                  onChange={(e) => setDescDraft(e.target.value)}
                  onBlur={() => {
                    if (descDraft.trim() !== (selectedTask.description || '').trim()) {
                      api.patchTask(selectedTask.id, { description: descDraft.trim() });
                    }
                  }}
                  placeholder={t('drawer.descPlaceholder')}
                  className="studio-input w-full rounded-lg p-2 text-xs leading-relaxed resize-none"
                />
              </div>
            ) : (
              <>
                <h3 className="text-base font-extrabold">{selectedTask.title}</h3>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {selectedTask.description || t('drawer.noDescription')}
                </p>
              </>
            )}

            {/* Parent Task Traceability Pill */}
            {selectedTask.parent_task_id && (
              <button
                type="button"
                onClick={() => setSelectedTaskId(selectedTask.parent_task_id!)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0052FF]/10 text-[#0052FF] text-[11px] font-bold hover:opacity-85 cursor-pointer self-start"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                <span>{t('drawer.splitFromParent')}</span>
              </button>
            )}

            {/* Source Chat Message Link (Lark Style) */}
            {selectedTask.source_channel_id && (
              <button
                type="button"
                data-testid="drawer-source-chat-link"
                onClick={() => {
                  onJumpToChannel(selectedTask.source_channel_id!, selectedTask.source_message_id || null);
                  setSelectedTaskId(null);
                }}
                className="py-1.5 px-2.5 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] text-xs font-semibold flex items-center justify-between gap-1.5 hover:opacity-85 cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t('drawer.createdInChat', { channel: selectedTask.source_channel_name || channels.find((c) => c.id === selectedTask.source_channel_id)?.name || 'EkoChat' })}
                  </span>
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            )}

            {/* Multi-List Membership & Sections */}
            <div className="p-2.5 rounded-xl border space-y-1.5 text-xs relative" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>
                  {t('drawer.listsAndSections', { count: (selectedTask.lists || []).length })}
                </span>
                {canWrite && taskLists.length > 0 && (
                  <button
                    type="button"
                    data-testid="drawer-add-list-btn"
                    onClick={() => setDrawerListPickerOpen((v) => !v)}
                    className="text-[11px] font-bold text-[#0052FF] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <FolderPlus className="w-3 h-3" /> {t('drawer.addListBtn')}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(selectedTask.lists || []).map((lr) => {
                  const listObj = taskLists.find((x) => x.id === lr.list_id);
                  const canEditList = listObj ? listObj.my_role === 'owner' || listObj.my_role === 'editor' : false;
                  return (
                    <span
                      key={lr.list_id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-semibold bg-[var(--bg-card)]"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <span className="w-2 h-2 rounded-full" style={{ background: lr.list_color || '#0052FF' }} />
                      <span>{lr.list_name}</span>
                      {listObj && listObj.sections.length > 0 && (
                        <select
                          disabled={!canEditList}
                          value={lr.section_id || ''}
                          onChange={async (e) => {
                            try {
                              await api.moveTaskInList(lr.list_id, selectedTask.id, { section_id: e.target.value || null });
                              await refreshTaskLists();
                            } catch (err: any) {
                              showToast(err?.message || t('errors.changeSection'), 'err');
                            }
                          }}
                          className="bg-transparent outline-none text-[10px] font-bold text-[#0052FF] cursor-pointer"
                        >
                          <option value="">{t('drawer.noSection')}</option>
                          {listObj.sections.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                      )}
                      {canEditList && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.removeTaskFromList(lr.list_id, selectedTask.id);
                              await refreshTaskLists();
                            } catch (err: any) {
                              showToast(err?.message || t('errors.removeFromList'), 'err');
                            }
                          }}
                          className="hover:text-[#DC2626] cursor-pointer ml-0.5"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
              {drawerListPickerOpen && (
                <div className="studio-popover absolute right-2 top-full mt-1 z-40 w-56 rounded-xl p-2.5 space-y-1 shadow-xl">
                  <div className="text-[11px] font-bold pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    {t('drawer.pickTaskList')}
                  </div>
                  {taskLists.map((l) => {
                    const inList = (selectedTask.lists || []).some((lr) => lr.list_id === l.id);
                    const canEdit = l.my_role === 'owner' || l.my_role === 'editor';
                    return (
                      <label key={l.id} className="flex items-center gap-2 py-0.5 text-[11px] cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canEdit}
                          checked={inList}
                          onChange={async () => {
                            try {
                              if (inList) await api.removeTaskFromList(l.id, selectedTask.id);
                              else await api.addTaskToList(l.id, selectedTask.id);
                              await refreshTaskLists();
                            } catch (err: any) {
                              showToast(err?.message || t('errors.updateList'), 'err');
                            }
                          }}
                          className="accent-[#0052FF]"
                        />
                        <span className="w-2 h-2 rounded-full" style={{ background: l.color }} />
                        <span className="truncate">{l.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Metadata Grid */}
            <div className="grid grid-cols-2 gap-2">
              <select
                disabled={!canWrite}
                value={
                  taskCustomStatusId(selectedTask)
                    ? `cs:${taskCustomStatusId(selectedTask)}`
                    : (selectedTask.status as string) === 'doing'
                    ? 'in_progress'
                    : selectedTask.status
                }
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('cs:')) {
                    const st = applicableStatuses.find((x) => x.id === v.slice(3));
                    if (st) void handlePatchTaskSafe(selectedTask.id, { custom_status_id: st.id });
                  } else if (taskCustomStatusId(selectedTask) && v === selectedTask.status) {
                    void handlePatchTaskSafe(selectedTask.id, { custom_status_id: null });
                  } else {
                    void handleCompleteTask(selectedTask, v as TaskItem['status']);
                  }
                }}
                className="studio-input rounded-lg px-2.5 py-2 text-xs font-semibold"
              >
                {boardColumns.map((c) => (
                  <option key={c.key} value={c.customId ? `cs:${c.customId}` : c.id}>
                    {c.customId ? `  · ${c.label}` : c.label}
                  </option>
                ))}
              </select>
              <select
                disabled={!canWrite}
                value={selectedTask.priority}
                onChange={(e) => void handlePatchTaskSafe(selectedTask.id, { priority: e.target.value })}
                className="studio-input rounded-lg px-2.5 py-2 text-xs font-semibold"
              >
                {Object.entries(PRIORITY_LABEL_KEYS).map(([val, key]) => (
                  <option key={val} value={val}>
                    {t('priority.labelWith', { label: t(key) })}
                  </option>
                ))}
              </select>
              <select
                disabled={!canWrite}
                value={selectedTask.project_id || 'proj-ekotech'}
                onChange={(e) => void handlePatchTaskSafe(selectedTask.id, { project_id: e.target.value })}
                className="studio-input rounded-lg px-2.5 py-2 text-xs font-semibold"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('drawer.estimateLabel')}</span>
                <input
                  type="number"
                  min={0.5}
                  max={500}
                  step={0.5}
                  disabled={!canWrite}
                  defaultValue={selectedTask.estimate_hours || 2}
                  onBlur={(e) => {
                    const val = Math.max(0.5, Number(e.target.value) || 2);
                    if (val !== selectedTask.estimate_hours) {
                      api.patchTask(selectedTask.id, { estimate_hours: val });
                    }
                  }}
                  className="bg-transparent outline-none w-12 font-num font-bold"
                />
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('drawer.estimateUnit')}</span>
              </div>
            </div>

            {/* Visibility: private tasks are seen only by the people on them */}
            {(() => {
              const isPrivate = selectedTask.visibility === 'private';
              const onTask =
                selectedTask.created_by === currentUserId ||
                selectedTask.assignee_id === currentUserId ||
                (selectedTask.assignee_ids || []).includes(currentUserId);
              return (
                <div className="flex items-center justify-between gap-2 p-3 rounded-xl border text-xs" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                  <span className="flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                    {isPrivate ? <Lock className="w-3.5 h-3.5 text-[#D97706]" /> : <Globe className="w-3.5 h-3.5 text-[#0052FF]" />}
                    {isPrivate ? t('drawer.visibilityPrivateHint') : t('drawer.visibilityOrgHint')}
                  </span>
                  {onTask && (
                    <button
                      type="button"
                      className="text-[11px] font-semibold px-2 py-0.5 rounded-full border hover:bg-[var(--bg-card)]"
                      onClick={async () => {
                        try {
                          await api.patchTask(selectedTask.id, { visibility: isPrivate ? 'org' : 'private' });
                        } catch (err: any) {
                          showToast(err?.message || 'Error', 'err');
                        }
                      }}
                    >
                      {isPrivate ? t('drawer.visibilityOrg') : t('drawer.visibilityPrivate')}
                    </button>
                  )}
                </div>
              );
            })()}

            {/* Multi-Owner & Completion Mode Block */}
            {(() => {
              const ownerIds = selectedTask.assignee_ids?.length
                ? selectedTask.assignee_ids
                : selectedTask.assignee_id
                ? [selectedTask.assignee_id]
                : [];
              const followerIds = selectedTask.follower_ids || [];
              const completedSet = new Set((selectedTask.completed_by || []).map((c) => c.user_id));
              const isAllMode = selectedTask.completion_mode === 'all' && ownerIds.length > 1;
              const myDone = completedSet.has(currentUserId);
              const amOwner = ownerIds.includes(currentUserId);

              return (
                <div className="p-3 rounded-xl border space-y-2.5 text-xs" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-bold uppercase flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <Users className="w-3.5 h-3.5 text-[#0052FF]" /> {t('drawer.ownersHeading', { count: ownerIds.length })}
                    </span>
                    {ownerIds.length > 1 && (
                      <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-[#0052FF]/10 text-[#0052FF]">
                        {selectedTask.completion_mode === 'all' ? t('drawer.modeAll') : t('drawer.modeAny')}
                      </span>
                    )}
                  </div>

                  <div className="relative flex flex-wrap items-center gap-1.5">
                    {ownerIds.map((uid) => {
                      const u = getUser(uid);
                      if (!u) return null;
                      const uDone = isAllMode && completedSet.has(uid);
                      return (
                        <span
                          key={uid}
                          className={`inline-flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-full border text-[11px] font-semibold ${
                            uDone ? 'border-[#0F9D76] bg-emerald-500/10 text-[#0F9D76]' : 'bg-[var(--bg-card)]'
                          }`}
                          style={!uDone ? { borderColor: 'var(--border-subtle)' } : undefined}
                        >
                          <span
                            className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                            style={{ background: u.avatar_color }}
                          >
                            {uDone ? '✓' : u.avatar_initials}
                          </span>
                          <span>{u.name}</span>
                          {canWrite && ownerIds.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                api.patchTask(selectedTask.id, {
                                  assignee_ids: ownerIds.filter((id) => id !== uid),
                                })
                              }
                              className="hover:text-[#DC2626] cursor-pointer ml-0.5"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </span>
                      );
                    })}

                    {canWrite && (
                      <button
                        type="button"
                        data-testid="drawer-add-owner-btn"
                        onClick={() => {
                          setDrawerOwnerOpen((v) => !v);
                          setDrawerFollowerOpen(false);
                          setDrawerScheduleOpen(false);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-full border border-dashed text-[11px] font-semibold hover:border-[#0052FF] hover:text-[#0052FF] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
                      >
                        <UserPlus className="w-3 h-3" /> {t('drawer.addOwnerBtn')}
                      </button>
                    )}

                    <TaskMemberPickerPopover
                      open={drawerOwnerOpen}
                      onClose={() => setDrawerOwnerOpen(false)}
                      users={users}
                      currentUserId={currentUserId}
                      selectedIds={ownerIds}
                      onChange={(ids) => api.patchTask(selectedTask.id, { assignee_ids: ids })}
                      title={t('drawer.addOwnerTitle')}
                      showCompletionMode
                      completionMode={selectedTask.completion_mode || 'any'}
                      onCompletionModeChange={(mode) => api.patchTask(selectedTask.id, { completion_mode: mode })}
                    />
                  </div>

                  {isAllMode && (
                    <div className="pt-2 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                      <span className="text-[11px] font-semibold font-num">
                        {t('drawer.confirmedProgress', { done: ownerIds.filter((id) => completedSet.has(id)).length, total: ownerIds.length })}
                      </span>
                      {canWrite && amOwner && (
                        <button
                          type="button"
                          data-testid="drawer-toggle-member-done-btn"
                          onClick={async () => {
                            const res = await api.toggleTaskMemberDone(selectedTask.id);
                            if (res?.spawned_next_task) {
                              showToast(t('drawer.allDoneSpawned', { date: res.spawned_next_task.due_date }));
                            } else {
                              showToast(myDone ? t('drawer.myDoneUnchecked') : t('drawer.myDoneChecked'));
                            }
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition ${
                            myDone
                              ? 'bg-emerald-500/15 text-[#0F9D76] border border-[#0F9D76]/30'
                              : 'studio-btn-primary'
                          }`}
                        >
                          {myDone ? t('drawer.myPartDone') : t('drawer.confirmMyPart')}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Followers */}
                  <div className="pt-2 border-t relative flex flex-wrap items-center gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span className="text-[10.5px] font-bold uppercase mr-1" style={{ color: 'var(--text-muted)' }}>
                      {t('drawer.followersLabel')}
                    </span>
                    {followerIds.map((fid) => {
                      const u = getUser(fid);
                      if (!u) return null;
                      return (
                        <span
                          key={fid}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-card)] border text-[10.5px] font-medium"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          {u.name}
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() =>
                                api.patchTask(selectedTask.id, {
                                  follower_ids: followerIds.filter((id) => id !== fid),
                                })
                              }
                              className="hover:text-[#DC2626] cursor-pointer"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </span>
                      );
                    })}
                    {canWrite && (
                      <button
                        type="button"
                        data-testid="drawer-add-follower-btn"
                        onClick={() => {
                          setDrawerFollowerOpen((v) => !v);
                          setDrawerOwnerOpen(false);
                          setDrawerScheduleOpen(false);
                        }}
                        className="px-2 py-0.5 rounded-full border border-dashed text-[10.5px] font-semibold hover:border-[#0052FF] hover:text-[#0052FF] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {t('drawer.addFollowerBtn')}
                      </button>
                    )}
                    <TaskMemberPickerPopover
                      open={drawerFollowerOpen}
                      onClose={() => setDrawerFollowerOpen(false)}
                      users={users}
                      currentUserId={currentUserId}
                      selectedIds={followerIds}
                      onChange={(ids) => api.patchTask(selectedTask.id, { follower_ids: ids })}
                      title={t('drawer.addFollowerTitle')}
                    />
                  </div>
                </div>
              );
            })()}

            {/* Schedule, Reminder, Recurrence & Sprint Block */}
            <div className="p-3 rounded-xl border space-y-2.5 text-xs" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <div className="relative flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={!canWrite}
                  data-testid="drawer-schedule-btn"
                  onClick={() => {
                    setDrawerScheduleOpen((v) => !v);
                    setDrawerOwnerOpen(false);
                    setDrawerFollowerOpen(false);
                  }}
                  className="flex-1 px-3 py-2 rounded-lg border bg-[var(--bg-card)] flex flex-wrap items-center gap-2 text-left hover:border-[#0052FF] cursor-pointer transition"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <CalendarIcon className="w-4 h-4 text-[#0052FF] shrink-0" />
                  <span className="font-bold font-num">
                    {selectedTask.start_date ? `${selectedTask.start_date} → ` : ''}
                    {selectedTask.due_date || t('drawer.noDueDate')}
                    {selectedTask.due_time ? ` · ${selectedTask.due_time}` : ''}
                  </span>
                  {selectedTask.reminder_rule && selectedTask.reminder_rule !== 'none' && (
                    <span className="px-1.5 py-0.5 rounded bg-[#0052FF]/10 text-[#0052FF] text-[10px] font-bold flex items-center gap-1">
                      <Bell className="w-2.5 h-2.5" /> {formatReminderShort(selectedTask.reminder_rule)}
                    </span>
                  )}
                  {selectedTask.recurrence_rule && selectedTask.recurrence_rule !== 'none' && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-[#0F9D76] text-[10px] font-bold flex items-center gap-1">
                      <Repeat className="w-2.5 h-2.5" /> {formatRecurrenceShort(selectedTask.recurrence_rule, selectedTask.recurrence_config)}
                    </span>
                  )}
                </button>

                {canWrite && selectedTask.recurrence_rule && selectedTask.recurrence_rule !== 'none' && (
                  <button
                    type="button"
                    data-testid="drawer-spawn-next-btn"
                    onClick={async () => {
                      try {
                        const nxt = await workExtApi.spawnNextRecurringTask(selectedTask.id);
                        if (nxt?.id) showToast(t('drawer.nextRecurrenceCreated', { date: nxt.due_date }));
                      } catch (err: any) {
                        showToast(err?.message || t('drawer.recurrenceEnded'));
                      }
                    }}
                    title={t('drawer.spawnNextTitle')}
                    className="p-2 rounded-lg border bg-[var(--bg-card)] hover:border-[#0052FF] cursor-pointer shrink-0"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <RefreshCw className="w-4 h-4 text-[#0052FF]" />
                  </button>
                )}

                <TaskSchedulePopover
                  open={drawerScheduleOpen}
                  onClose={() => setDrawerScheduleOpen(false)}
                  value={{
                    start_date: selectedTask.start_date || '',
                    start_time: selectedTask.start_time || '',
                    due_date: selectedTask.due_date || '',
                    due_time: selectedTask.due_time || '',
                    include_time: Boolean(selectedTask.due_time || selectedTask.start_time),
                    reminder_rule: selectedTask.reminder_rule || 'none',
                    recurrence_rule: selectedTask.recurrence_rule || 'none',
                    recurrence_config: selectedTask.recurrence_config || {},
                  }}
                  onChange={(next) =>
                    api.patchTask(selectedTask.id, {
                      start_date: next.start_date || null,
                      start_time: next.include_time && next.start_time ? next.start_time : null,
                      due_date: next.due_date || '',
                      due_time: next.include_time && next.due_time ? next.due_time : null,
                      reminder_rule: next.reminder_rule || 'none',
                      recurrence_rule: next.recurrence_rule || 'none',
                      recurrence_config: next.recurrence_config || {},
                    })
                  }
                />
              </div>

                <div>
                  <label className="block text-[10.5px] font-bold uppercase mb-1" style={{ color: 'var(--text-muted)' }}>{t('drawer.sprintLabel')}</label>
                  <select
                    disabled={!canWrite}
                    value={(selectedTask as any).sprint_id || ''}
                    onChange={(e) =>
                      api.assignTaskSprint(selectedTask.id, {
                        sprint_id: e.target.value || null,
                        story_points: Number((selectedTask as any).story_points || 0),
                      })
                    }
                    className="studio-input w-full rounded-lg px-2 py-1.5 text-xs"
                  >
                    <option value="">{t('drawer.noSprint')}</option>
                    {sprints.map((sp) => (
                      <option key={sp.id} value={sp.id}>{sp.name}</option>
                    ))}
                  </select>
                </div>

                {/* Dependencies */}
                <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-bold uppercase flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <GitMerge className="w-3 h-3" /> {t('drawer.dependenciesHeading')}
                    </span>
                    {selectedDeps.is_blocked && <StatusBadge tone="warning" label={t('drawer.blockedStatus')} />}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedDeps.blocked_by.map((b: any) => (
                      <span key={b.task_id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--status-warning-bg)] text-[var(--status-warning-text)] text-[11px]">
                        {t('drawer.waitingOn', { title: b.title })}
                        {canWrite && (
                          <button
                            type="button"
                            onClick={async () => {
                              const next = await api.removeTaskDependency(selectedTask.id, b.task_id);
                              setSelectedDeps(next);
                            }}
                            className="cursor-pointer ml-1"
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                    {canWrite && (
                      <select
                        value=""
                        onChange={async (e) => {
                          if (!e.target.value) return;
                          setDepError(null);
                          try {
                            const next = await api.addTaskDependency(selectedTask.id, e.target.value);
                            setSelectedDeps(next);
                          } catch (err: any) {
                            setDepError(err?.message || t('errors.addDependency'));
                          }
                        }}
                        className="studio-input rounded px-2 py-0.5 text-[11px]"
                      >
                        <option value="">{t('drawer.addBlockerOption')}</option>
                        {tasks.filter((t) => t.id !== selectedTask.id).map((t) => (
                          <option key={t.id} value={t.id}>{t.title}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  {depError && <div className="text-[11px] text-[var(--status-danger-text)]">{depError}</div>}
                </div>

                {/* Custom Fields Values */}
                {customFields.length > 0 && (
                  <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="text-[10.5px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>{t('drawer.customFieldsHeading')}</div>
                  <div className="grid grid-cols-2 gap-2">
                    {customFields.map((cf) => (
                      <div key={cf.id}>
                        <label className="block text-[10.5px] font-semibold mb-0.5">{cf.name}</label>
                        <input
                          type={cf.field_type === 'number' ? 'number' : cf.field_type === 'date' ? 'date' : 'text'}
                          disabled={!canWrite}
                          value={metaDrafts[cf.id] ?? ''}
                          onChange={(e) => setMetaDrafts((prev) => ({ ...prev, [cf.id]: e.target.value }))}
                          onBlur={(e) => void handleSaveCustomField(selectedTask, cf.id, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          className="studio-input w-full rounded px-2 py-1 text-[11px]"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Time Tracker Pro */}
            <div className="p-3 rounded-xl border space-y-2.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {t('time.trackerHeading')}
                  </div>
                  <div className="text-sm font-extrabold font-num">
                    {t('time.totalLogged', { duration: formatDurationLabel(selectedTask.actual_minutes || 0) })}
                    {selectedTask.active_timer && (
                      <span className="ml-2 text-xs text-[#0052FF]">
                        (+{getRunningSeconds(selectedTask)}s)
                      </span>
                    )}
                  </div>
                </div>
                {canWrite && (
                  <button
                    onClick={(e) => handleToggleTimer(selectedTask, e)}
                    data-testid="task-timer-btn"
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                      selectedTask.active_timer ? 'bg-[#DC2626] text-white' : 'studio-btn-primary'
                    }`}
                  >
                    {selectedTask.active_timer ? (
                      <>
                        <Square className="w-3.5 h-3.5" /> {t('time.stopTimer')}
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" /> {t('time.startTimer')}
                      </>
                    )}
                  </button>
                )}
              </div>

              {canWrite && (
                <form onSubmit={handleManualLog} className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={2400}
                    value={manualMinutes}
                    onChange={(e) => setManualMinutes(e.target.value)}
                    className="studio-input w-20 rounded-lg px-2 py-1 text-xs font-num"
                    placeholder={t('time.minutesPlaceholder')}
                  />
                  <input
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    className="studio-input flex-1 rounded-lg px-2.5 py-1 text-xs"
                    placeholder={t('time.notePlaceholder')}
                  />
                  <button type="submit" className="px-2.5 py-1 rounded-lg border text-xs font-bold hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                    {t('time.addLogBtn')}
                  </button>
                </form>
              )}

              {timeLogs.length > 0 && (
                <div className="space-y-1 max-h-28 overflow-y-auto pt-1">
                  {timeLogs.map((l) => (
                    <div key={l.id} className="flex items-center justify-between text-[11px] px-2 py-1 rounded bg-[var(--bg-card)]">
                      <span className="truncate">{getUser(l.user_id)?.name}: {l.note || t('time.defaultLogLabel')}</span>
                      <span className="font-num font-bold shrink-0 ml-2">
                        {l.ended_at ? t('time.minutesShort', { count: l.duration_minutes }) : t('time.running')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(() => {
              const children = tasks.filter((c) => c.parent_task_id === selectedTask.id);
              if (children.length === 0) return null;
              const prog = taskProgress(selectedTask);
              return (
                <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }} data-testid="task-children-section">
                  <div className="flex items-center gap-2.5">
                    <span className="text-xs font-bold uppercase tracking-wider shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {t('progress.childrenHeading', { count: children.length })}
                    </span>
                    <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                      <div className="h-full rounded-full bg-[#0052FF] transition-all" style={{ width: `${prog.percent}%` }} />
                    </div>
                    <span className="text-[11px] font-num font-bold" style={{ color: 'var(--text-muted)' }} title={t('progress.overallTitle')}>
                      {t('progress.overall', { done: prog.done, total: prog.total })}
                    </span>
                  </div>
                  {children.map((child) => (
                    <button
                      key={child.id}
                      type="button"
                      data-testid={`task-child-${child.id}`}
                      onClick={() => setSelectedTaskId(child.id)}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <CornerDownRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      <span className={`flex-1 truncate ${child.status === 'done' ? 'line-through opacity-60' : 'font-semibold'}`}>{child.title}</span>
                      <StatusBadge tone={child.status === 'done' ? 'success' : child.status === 'todo' ? 'neutral' : 'accent'} label={t(`status.${child.status === 'in_progress' ? 'inProgress' : child.status}`)} />
                    </button>
                  ))}
                </div>
              );
            })()}

            {/* Checklist / Subtasks Pro */}
            <div className="pt-2 border-t space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
              {(() => {
                const doneCnt = selectedTask.subtasks.filter((s) => s.done).length;
                const totalCnt = selectedTask.subtasks.length;
                const pct = totalCnt > 0 ? Math.round((doneCnt / totalCnt) * 100) : 0;
                return (
                  <div className="flex items-center gap-2.5">
                    <span className="text-xs font-bold uppercase tracking-wider shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {t('subtasks.heading', { done: doneCnt, total: totalCnt })}
                    </span>
                    <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                      <div className="h-full rounded-full bg-[#0F9D76] transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })()}

              {selectedTask.subtasks.map((sub) => {
                const subOwners = (sub.assignee_ids || []).map((id) => getUser(id)).filter(Boolean) as User[];
                const priStyle = PRIORITY_STYLE[sub.priority || 'medium'] || PRIORITY_STYLE.medium;
                const priKey = PRIORITY_LABEL_KEYS[sub.priority || 'medium'];
                const priLabel = priKey ? t(priKey) : t('priority.mediumShort');
                return (
                  <div
                    key={sub.id}
                    className="relative p-2.5 rounded-xl border space-y-1.5 hover:border-[#0052FF]/40 transition"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
                  >
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!canWrite}
                        onClick={() => {
                          const next = selectedTask.subtasks.map((s) => (s.id === sub.id ? { ...s, done: !s.done } : s));
                          api.patchTask(selectedTask.id, { subtasks: next });
                        }}
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 cursor-pointer ${
                          sub.done ? 'bg-[#0E9F6E] border-[#0E9F6E] text-white' : 'border-[#0052FF]'
                        }`}
                      >
                        {sub.done && <Check className="w-3 h-3" />}
                      </button>
                      <input
                        type="text"
                        disabled={!canWrite}
                        defaultValue={sub.text}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (v && v !== sub.text) {
                            const next = selectedTask.subtasks.map((s) => (s.id === sub.id ? { ...s, text: v } : s));
                            api.patchTask(selectedTask.id, { subtasks: next });
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                        className={`flex-1 bg-transparent outline-none text-xs font-medium min-w-0 ${
                          sub.done ? 'line-through opacity-50' : ''
                        }`}
                      />
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = selectedTask.subtasks.filter((s) => s.id !== sub.id);
                            api.patchTask(selectedTask.id, { subtasks: next });
                          }}
                          className="p-0.5 text-[#DC2626] hover:opacity-75 cursor-pointer shrink-0"
                          title={t('subtasks.deleteTitle')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pl-6 text-[10.5px]">
                      {/* Subtask Priority Cycle */}
                      <button
                        type="button"
                        disabled={!canWrite}
                        onClick={() => {
                          const order: NonNullable<Subtask['priority']>[] = ['low', 'medium', 'high', 'urgent'];
                          const nxt = order[(order.indexOf(sub.priority || 'medium') + 1) % order.length];
                          const nextSubs = selectedTask.subtasks.map((s) => (s.id === sub.id ? { ...s, priority: nxt } : s));
                          api.patchTask(selectedTask.id, { subtasks: nextSubs });
                        }}
                        className={`px-1.5 py-0.5 rounded font-bold cursor-pointer ${priStyle}`}
                        title={t('subtasks.cyclePriorityTitle')}
                      >
                        {priLabel}
                      </button>

                      {/* Subtask Due Date & Time */}
                      <div className="relative">
                        <button
                          type="button"
                          disabled={!canWrite}
                          onClick={() => {
                            setSubCalPopoverId(subCalPopoverId === sub.id ? null : sub.id);
                            setSubOwnerPopoverId(null);
                          }}
                          className="px-1.5 py-0.5 rounded border hover:border-[#0052FF] flex items-center gap-1 font-num cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: sub.due_date ? '#0052FF' : 'var(--text-muted)' }}
                        >
                          <CalendarIcon className="w-3 h-3" />
                          <span>{sub.due_date ? formatScheduleBadge(sub) : t('subtasks.setDue')}</span>
                        </button>
                        <TaskSchedulePopover
                          open={subCalPopoverId === sub.id}
                          onClose={() => setSubCalPopoverId(null)}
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
                          onChange={(nextVal) => {
                            const nextSubs = selectedTask.subtasks.map((s) =>
                              s.id === sub.id
                                ? {
                                    ...s,
                                    due_date: nextVal.due_date || null,
                                    due_time: nextVal.include_time && nextVal.due_time ? nextVal.due_time : null,
                                  }
                                : s,
                            );
                            api.patchTask(selectedTask.id, { subtasks: nextSubs });
                          }}
                        />
                      </div>

                      {/* Subtask Multi-Owners */}
                      <div className="relative flex items-center gap-1">
                        {subOwners.map((u) => (
                          <span
                            key={u.id}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--bg-subtle)] font-semibold"
                          >
                            <span
                              className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-white text-[8px] font-bold"
                              style={{ background: u.avatar_color }}
                            >
                              {u.avatar_initials}
                            </span>
                            <span>{u.name}</span>
                          </span>
                        ))}
                        {canWrite && (
                          <button
                            type="button"
                            data-testid={`subtask-add-owner-${sub.id}`}
                            onClick={() => {
                              setSubOwnerPopoverId(subOwnerPopoverId === sub.id ? null : sub.id);
                              setSubCalPopoverId(null);
                            }}
                            className="px-1.5 py-0.5 rounded border border-dashed hover:border-[#0052FF] hover:text-[#0052FF] flex items-center gap-0.5 cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                            title={t('subtasks.assignOwnerTitle')}
                          >
                            <UserPlus className="w-3 h-3" />
                            {subOwners.length === 0 && <span>{t('subtasks.assignShort')}</span>}
                          </button>
                        )}
                        <TaskMemberPickerPopover
                          open={subOwnerPopoverId === sub.id}
                          onClose={() => setSubOwnerPopoverId(null)}
                          users={users}
                          currentUserId={currentUserId}
                          selectedIds={sub.assignee_ids || []}
                          onChange={(ids) => {
                            const nextSubs = selectedTask.subtasks.map((s) => (s.id === sub.id ? { ...s, assignee_ids: ids } : s));
                            api.patchTask(selectedTask.id, { subtasks: nextSubs });
                          }}
                          title={t('subtasks.ownerModalTitle')}
                        />
                      </div>

                      {/* Promote Subtask to Standalone Task */}
                      {sub.promoted_task_id ? (
                        <button
                          type="button"
                          onClick={() => setSelectedTaskId(sub.promoted_task_id!)}
                          className="ml-auto px-2 py-0.5 rounded bg-[#0052FF]/10 text-[#0052FF] font-bold inline-flex items-center gap-0.5 hover:opacity-80 cursor-pointer"
                        >
                          <ArrowUpRight className="w-3 h-3" /> {t('subtasks.promotedBadge')}
                        </button>
                      ) : (
                        canWrite && (
                          <button
                            type="button"
                            data-testid={`promote-subtask-${sub.id}`}
                            onClick={async () => {
                              const res = await api.promoteSubtask(selectedTask.id, sub.id);
                              if (res?.task?.id) {
                                showToast(t('subtasks.promotedToast'));
                              }
                            }}
                            className="ml-auto px-2 py-0.5 rounded border hover:border-[#0052FF] hover:text-[#0052FF] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                            title={t('subtasks.promoteTitle')}
                          >
                            <ArrowUpRight className="w-3 h-3" /> {t('subtasks.promoteBtn')}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}

              {canWrite && (
                <div className="space-y-1.5 relative">
                  <div className="flex gap-1.5">
                    <input
                      data-testid="drawer-add-subtask-input"
                      value={newSubtaskText}
                      onChange={(e) => setNewSubtaskText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (!newSubtaskText.trim()) return;
                          const next = [
                            ...selectedTask.subtasks,
                            {
                              id: `sub-${Date.now()}`,
                              text: newSubtaskText.trim(),
                              done: false,
                              assignee_ids: newSubOwners,
                              due_date: newSubDue || null,
                              priority: 'medium',
                            },
                          ];
                          setNewSubtaskText('');
                          setNewSubOwners([]);
                          setNewSubDue('');
                          api.patchTask(selectedTask.id, { subtasks: next });
                        }
                      }}
                      placeholder={t('subtasks.addPlaceholder')}
                      className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setNewSubOwnerOpen((v) => !v)}
                      className="px-2 py-1.5 rounded-lg border text-xs flex items-center gap-1 hover:border-[#0052FF] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      title={t('subtasks.preselectOwnerTitle')}
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      {newSubOwners.length > 0 && <span className="font-bold text-[#0052FF]">{newSubOwners.length}</span>}
                    </button>
                    <input
                      type="date"
                      value={newSubDue}
                      onChange={(e) => setNewSubDue(e.target.value)}
                      className="studio-input w-30 rounded-lg px-2 py-1.5 text-[11px] font-num"
                      title={t('subtasks.dueDateTitle')}
                    />
                    <button
                      type="button"
                      data-testid="drawer-add-subtask-btn"
                      onClick={() => {
                        if (!newSubtaskText.trim()) return;
                        const next = [
                          ...selectedTask.subtasks,
                          {
                            id: `sub-${Date.now()}`,
                            text: newSubtaskText.trim(),
                            done: false,
                            assignee_ids: newSubOwners,
                            due_date: newSubDue || null,
                            priority: 'medium',
                          },
                        ];
                        setNewSubtaskText('');
                        setNewSubOwners([]);
                        setNewSubDue('');
                        api.patchTask(selectedTask.id, { subtasks: next });
                      }}
                      className="studio-btn-primary rounded-lg px-3 py-1.5 text-xs cursor-pointer"
                    >
                      {t('subtasks.addBtn')}
                    </button>
                  </div>
                  <TaskMemberPickerPopover
                    open={newSubOwnerOpen}
                    onClose={() => setNewSubOwnerOpen(false)}
                    users={users}
                    currentUserId={currentUserId}
                    selectedIds={newSubOwners}
                    onChange={setNewSubOwners}
                    title={t('subtasks.assignOwnerTitle')}
                  />
                </div>
              )}
            </div>

            {/* Cloud Attachments */}
            <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  {t('drawer.cloudFilesHeading', { count: selectedTask.cloud_files?.length || 0 })}
                </span>
                {canWrite && (
                  <button
                    onClick={() => setCloudPickerOpen(true)}
                    data-testid="task-attach-cloud-btn"
                    className="text-xs font-bold text-[#0052FF] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Paperclip className="w-3.5 h-3.5" /> {t('drawer.attachFromCloud')}
                  </button>
                )}
              </div>
              <div className="space-y-1">
                {(selectedTask.cloud_files || []).map((cf) => (
                  <div
                    key={cf.id}
                    className="flex items-center justify-between gap-2 p-2 rounded-lg border text-xs"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <button
                      onClick={() => onPreviewFile?.(cloudToPreviewRecord(cf))}
                      className="truncate font-semibold text-left hover:text-[#0052FF] cursor-pointer flex-1"
                    >
                      {cf.name} <span className="text-[10px] font-num opacity-70">({formatBytes(cf.size_bytes)})</span>
                    </button>
                    {canWrite && (
                      <button
                        onClick={() => {
                          const next = (selectedTask.cloud_files || []).filter((x) => x.id !== cf.id);
                          api.patchTask(selectedTask.id, { cloud_files: next });
                        }}
                        className="p-1 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Unified Activity + Comments Timeline (Lark Style) */}
            <EntityLinksPanel entityType="task" entityId={selectedTask.id} canWrite={hasPerm('task:write')} />

            <div className="pt-2 border-t space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <History className="w-3.5 h-3.5" />
                  <span>{t('timeline.heading', { count: comments.length + activities.length })}</span>
                </div>
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1" data-testid="task-timeline-feed">
                {timelineEvents.map((ev) => {
                  if (ev.kind === 'activity') {
                    const act = ev.data;
                    return (
                      <div key={ev.id} className="flex items-start gap-2 text-[11px] px-2 py-1 rounded-lg bg-[var(--bg-subtle)]/70">
                        <span
                          className="w-4 h-4 rounded-full flex items-center justify-center text-white text-[8px] font-bold shrink-0 mt-0.5"
                          style={{ background: act.actor_color || '#64748B' }}
                        >
                          {act.actor_initials || act.actor_name.slice(0, 1)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="font-bold">{act.actor_name}</span>{' '}
                          <span style={{ color: 'var(--text-secondary)' }}>{act.summary}</span>
                        </div>
                        <span className="font-num text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {formatDateShort(act.created_at)}
                        </span>
                      </div>
                    );
                  }
                  const c = ev.data;
                  const author = getUser(c.user_id);
                  const isOwn = c.user_id === currentUserId;
                  const canDel = isOwn || hasPerm('*');
                  const isEditingThis = editingCommentId === c.id;
                  return (
                    <div key={ev.id} className="p-2.5 rounded-lg border space-y-1.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-bold truncate">{c.user_name || author?.name || c.user_id}</span>
                          {c.edited_at && <span className="text-[10px] opacity-60">{t('timeline.edited')}</span>}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-num" style={{ color: 'var(--text-muted)' }}>{formatDateShort(c.created_at)}</span>
                          {isOwn && !isEditingThis && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCommentId(c.id);
                                setEditCommentText(c.content);
                              }}
                              className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                              title={t('timeline.editCommentTitle')}
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                          )}
                          {canDel && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await api.deleteTaskComment(selectedTask.id, c.id);
                                  await loadTaskDetails(selectedTask.id);
                                } catch (err: any) {
                                  showToast(err?.message || t('errors.deleteComment'), 'err');
                                }
                              }}
                              className="p-0.5 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                              title={t('timeline.deleteCommentTitle')}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      {isEditingThis ? (
                        <div className="flex gap-1.5">
                          <input
                            value={editCommentText}
                            onChange={(e) => setEditCommentText(e.target.value)}
                            className="studio-input flex-1 rounded px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.updateTaskComment(selectedTask.id, c.id, { content: editCommentText.trim() });
                                setEditingCommentId(null);
                                await loadTaskDetails(selectedTask.id);
                              } catch (err: any) {
                                showToast(err?.message || t('errors.saveComment'), 'err');
                              }
                            }}
                            className="studio-btn-primary px-2.5 py-1 rounded text-[11px] cursor-pointer"
                          >
                            {t('timeline.save')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingCommentId(null)}
                            className="px-2 py-1 rounded border text-[11px] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            {t('timeline.cancel')}
                          </button>
                        </div>
                      ) : (
                        <div className="text-xs whitespace-pre-wrap">{c.content}</div>
                      )}
                      {Array.isArray(c.attachments) && c.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {c.attachments.map((att) => (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() => onPreviewFile?.(cloudToPreviewRecord(att))}
                              className="px-2 py-0.5 rounded border bg-[var(--bg-card)] text-[10.5px] font-semibold hover:text-[#0052FF] inline-flex items-center gap-1 cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              <Paperclip className="w-2.5 h-2.5" /> {att.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Composer with @mention popover & Cloud attachments */}
              <div className="relative space-y-1.5">
                {commentAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {commentAttachments.map((att) => (
                      <span
                        key={att.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0052FF]/10 text-[#0052FF] text-[10.5px] font-semibold"
                      >
                        <Paperclip className="w-2.5 h-2.5" /> {att.name}
                        <button
                          type="button"
                          onClick={() => setCommentAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                          className="cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {mentionMenuOpen && (
                  <div className="studio-popover absolute left-0 bottom-full mb-1 z-40 w-60 max-h-44 overflow-y-auto rounded-xl p-1.5 shadow-xl">
                    {users
                      .filter(
                        (u) =>
                          u.active !== false &&
                          u.id !== 'u-ekobot' &&
                          (!mentionFilter || u.name.toLowerCase().includes(mentionFilter.toLowerCase())),
                      )
                      .slice(0, 8)
                      .map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => {
                            const updatedText = commentText.replace(/@([^\s@]*)$/, `@${u.name} `);
                            setCommentText(updatedText.includes(`@${u.name}`) ? updatedText : `${commentText}@${u.name} `);
                            setCommentMentions((prev) => Array.from(new Set([...prev, u.id])));
                            setMentionMenuOpen(false);
                            setMentionFilter('');
                          }}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left text-xs cursor-pointer"
                        >
                          <span
                            className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                            style={{ background: u.avatar_color }}
                          >
                            {u.avatar_initials}
                          </span>
                          <span className="truncate font-semibold">{u.name}</span>
                        </button>
                      ))}
                  </div>
                )}
                <form onSubmit={handleAddComment} className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMentionMenuOpen((v) => !v);
                      setMentionFilter('');
                    }}
                    className="px-2 py-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title={t('timeline.mentionTitle')}
                  >
                    <AtSign className="w-3.5 h-3.5 text-[#0052FF]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCommentFilePickerOpen(true)}
                    className="px-2 py-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title={t('timeline.attachCloudTitle')}
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                  </button>
                  <input
                    value={commentText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCommentText(val);
                      const mMatch = val.match(/@([^\s@]{0,20})$/);
                      if (mMatch) {
                        setMentionMenuOpen(true);
                        setMentionFilter(mMatch[1]);
                      } else {
                        setMentionMenuOpen(false);
                      }
                    }}
                    data-testid="task-comment-input"
                    placeholder={t('timeline.commentPlaceholder')}
                    className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <button type="submit" data-testid="task-comment-submit" className="studio-btn-primary rounded-lg px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
                    <Send className="w-3.5 h-3.5" /> {t('timeline.send')}
                  </button>
                </form>
              </div>
            </div>
          </div>
        </div>
      )}

      <QuickTaskModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        users={users}
        projects={projects}
        channels={channels}
        cloudFiles={cloudFiles}
        currentUserId={currentUserId}
        initialDate={createInitialDate}
        initialProjectId={projectFilter !== 'all' ? projectFilter : projects[0]?.id || 'proj-ekotech'}
        initialStatus={createInitialStatus}
        initialListId={selectedListId}
        onCreated={() => {
          refreshTaskLists();
          showToast(t('toasts.taskCreated'));
        }}
      />

      {/* Create Task List Modal */}
      {listModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={() => setListModalOpen(false)}>
          <form onSubmit={handleCreateList} onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-xl p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold">{t('modals.createListTitle')}</h3>
              <button type="button" onClick={() => setListModalOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              required
              value={newListName}
              onChange={(e) => setNewListName(e.target.value)}
              placeholder={t('modals.listNamePlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2"
            />
            <input
              value={newListSections}
              onChange={(e) => setNewListSections(e.target.value)}
              placeholder={t('modals.listSectionsPlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2"
            />
            <select value={newListColor} onChange={(e) => setNewListColor(e.target.value)} className="studio-input w-full rounded-lg px-2.5 py-2">
              <option value="#0052FF">EkoBlue (#0052FF)</option>
              <option value="#0E9F6E">Emerald (#0E9F6E)</option>
              <option value="#D97706">Amber (#D97706)</option>
              <option value="#7C3AED">Violet (#7C3AED)</option>
            </select>
            <button type="submit" className="studio-btn-primary w-full rounded-lg py-2 font-bold cursor-pointer">
              {t('modals.createListSubmit')}
            </button>
          </form>
        </div>
      )}

      {/* List Members Permissions Modal */}
      {trashOpen && (
        <TaskTrashPanel
          canPurge={canDelete}
          onClose={() => setTrashOpen(false)}
          onRestored={(taskId) => {
            showToast(t('trash.restoredShort'));
            setSelectedTaskId(taskId);
          }}
          onError={(msg) => showToast(msg, 'err')}
        />
      )}
      {templatesOpen && (
        <TaskTemplatesPanel
          activeList={activeList}
          currentUserId={currentUserId}
          isAdmin={hasPerm('*')}
          onClose={() => setTemplatesOpen(false)}
          onTaskCreated={(taskId) => setSelectedTaskId(taskId)}
          onListCreated={(listId) => {
            void refreshTaskLists();
            setSelectedListId(listId);
          }}
          onNotice={(msg) => showToast(msg)}
          onError={(msg) => showToast(msg, 'err')}
        />
      )}
      {statusModalOpen && (
        <TaskStatusManager
          statuses={taskStatuses}
          activeList={activeList}
          canManageOrg={canManageOrgStatuses}
          onClose={() => setStatusModalOpen(false)}
          onChanged={() => void refreshTaskStatuses()}
          onError={(msg) => showToast(msg, 'err')}
        />
      )}
      {memberModalListId && (() => {
        const listObj = taskLists.find((l) => l.id === memberModalListId);
        if (!listObj) return null;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={() => setMemberModalListId(null)}>
            <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-md rounded-xl p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold">{t('modals.listMembersTitle', { name: listObj.name })}</h3>
                <button type="button" onClick={() => setMemberModalListId(null)} className="p-1 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {users.filter((u) => u.active !== false && u.id !== 'u-ekobot').map((u) => {
                  const curMem = listObj.members.find((m) => m.user_id === u.id);
                  const isOwner = u.id === listObj.owner_id;
                  return (
                    <div key={u.id} className="flex items-center justify-between gap-2 p-2 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
                      <span className="font-semibold truncate">{u.name}</span>
                      <select
                        disabled={isOwner}
                        value={isOwner ? 'owner' : curMem?.role || 'none'}
                        onChange={async (e) => {
                          const val = e.target.value;
                          const next = listObj.members
                            .filter((m) => m.user_id !== u.id)
                            .map((m) => ({ user_id: m.user_id, role: m.role }));
                          if (val !== 'none') next.push({ user_id: u.id, role: val as any });
                          try {
                            await api.updateTaskListMembers(listObj.id, next);
                            await refreshTaskLists();
                          } catch (err: any) {
                            showToast(err?.message || t('errors.updateListMembers'), 'err');
                          }
                        }}
                        className="studio-input rounded px-2 py-1 text-[11px]"
                      >
                        <option value="none">{t('modals.roleNone')}</option>
                        <option value="viewer">{t('modals.roleViewer')}</option>
                        <option value="editor">{t('modals.roleEditor')}</option>
                        {isOwner && <option value="owner">{t('modals.roleOwner')}</option>}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      {/* New Project Modal */}
      {projectModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={() => setProjectModalOpen(false)}>
          <form onSubmit={handleCreateProject} onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold">{t('modals.createProjectTitle')}</h3>
              <button type="button" onClick={() => setProjectModalOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              required
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
              placeholder={t('modals.projectNamePlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                value={projCode}
                onChange={(e) => setProjCode(e.target.value)}
                placeholder={t('modals.projectCodePlaceholder')}
                maxLength={6}
                className="studio-input rounded-lg px-3 py-2 text-xs uppercase font-bold"
              />
              <select value={projColor} onChange={(e) => setProjColor(e.target.value)} className="studio-input rounded-lg px-2.5 py-2 text-xs">
                <option value="#0052FF">EkoBlue (#0052FF)</option>
                <option value="#0B1F5C">Royal Navy (#0B1F5C)</option>
                <option value="#0E9F6E">Emerald (#0E9F6E)</option>
                <option value="#D97706">Amber (#D97706)</option>
              </select>
            </div>
            <button type="submit" className="studio-btn-primary w-full rounded-lg py-2.5 text-xs cursor-pointer">
              {t('modals.createProjectSubmit')}
            </button>
          </form>
        </div>
      )}

      <CloudPickerModal
        open={cloudPickerOpen}
        onClose={() => setCloudPickerOpen(false)}
        cloudFiles={cloudFiles}
        onConfirm={async (picked) => {
          if (!selectedTask || picked.length === 0) return;
          const existingIds = new Set((selectedTask.cloud_files || []).map((x) => x.id));
          const merged = [...(selectedTask.cloud_files || []), ...picked.filter((p) => !existingIds.has(p.id))];
          await handlePatchTaskSafe(selectedTask.id, { cloud_files: merged });
        }}
      />

      <CloudPickerModal
        open={commentFilePickerOpen}
        onClose={() => setCommentFilePickerOpen(false)}
        cloudFiles={cloudFiles}
        onConfirm={(picked) => {
          setCommentAttachments((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            return [...prev, ...picked.filter((p) => !seen.has(p.id))];
          });
        }}
      />
      </div>
    </div>
  );
};
