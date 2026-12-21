import React, { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Columns,
  Filter,
  FolderPlus,
  Layers,
  ListTree,
  MessageSquare,
  Plus,
  Repeat,
  Trash2,
} from 'lucide-react';
import { TaskMemberPickerPopover } from './TaskMemberPickerPopover';
import type { TaskItem, TaskList, TaskViewPrefs, User } from '../../types';
import { taskProgress } from '../../utils/taskProgress';
import { useTranslation } from 'react-i18next';

export interface LarkTaskTableProps {
  tasks: TaskItem[];
  allTasksMap: Map<string, TaskItem>;
  users: User[];
  currentUserId: string;
  taskLists: TaskList[];
  activeList: TaskList | null;
  todayIso: string;
  canWrite: boolean;
  canDelete: boolean;
  prefs: TaskViewPrefs;
  onUpdatePrefs: (patch: Partial<TaskViewPrefs>) => void;
  selectedTaskIds: string[];
  onToggleSelectTask: (taskId: string) => void;
  onToggleSelectAll: (checked: boolean) => void;
  onBulkAction: (action: 'doing' | 'done' | 'delete') => void;
  onClearSelected: () => void;
  onOpenTask: (taskId: string) => void;
  onCompleteTask: (task: TaskItem, nextStatus: TaskItem['status']) => void;
  onPatchTask: (taskId: string, patch: Record<string, any>) => Promise<any>;
  onAddTaskToList: (listId: string, taskId: string, sectionId?: string | null) => Promise<any>;
  onRemoveTaskFromList: (listId: string, taskId: string) => Promise<any>;
  onMoveTaskInList: (listId: string, taskId: string, sectionId: string | null, position?: number) => Promise<any>;
  onCreateSection?: (listId: string, name: string) => Promise<any>;
  justCompletedId: string | null;
  getUser: (id: string | null | undefined) => User | null;
}

const ALL_COLUMNS = [
  { id: 'title', labelKey: 'cols.title', required: true },
  { id: 'owners', labelKey: 'cols.owners' },
  { id: 'start_date', labelKey: 'cols.start_date' },
  { id: 'due_date', labelKey: 'cols.due_date' },
  { id: 'lists', labelKey: 'cols.lists' },
  { id: 'status', labelKey: 'cols.status' },
  { id: 'priority', labelKey: 'cols.priority' },
  { id: 'creator', labelKey: 'cols.creator' },
  { id: 'estimate', labelKey: 'cols.estimate' },
];

const DEFAULT_VISIBLE_COLS = ['title', 'owners', 'start_date', 'due_date', 'lists', 'status', 'priority', 'creator'];

const PRIORITY_STYLE: Record<string, string> = {
  urgent: 'bg-red-500/12 text-[#DC2626]',
  high: 'bg-amber-500/12 text-[#D97706]',
  medium: 'bg-[#0052FF]/10 text-[#0052FF]',
  low: 'bg-emerald-500/12 text-[#0E9F6E]',
};

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

const STATUS_OPTIONS: { id: TaskItem['status']; labelKey: string }[] = [
  { id: 'todo', labelKey: 'status.todo' },
  { id: 'in_progress', labelKey: 'status.inProgress' },
  { id: 'review', labelKey: 'status.review' },
  { id: 'done', labelKey: 'status.done' },
];

export const LarkTaskTable: React.FC<LarkTaskTableProps> = ({
  tasks,
  allTasksMap,
  users,
  currentUserId,
  taskLists,
  activeList,
  todayIso,
  canWrite,
  canDelete,
  prefs,
  onUpdatePrefs,
  selectedTaskIds,
  onToggleSelectTask,
  onToggleSelectAll,
  onBulkAction,
  onClearSelected,
  onOpenTask,
  onCompleteTask,
  onPatchTask,
  onAddTaskToList,
  onRemoveTaskFromList,
  onMoveTaskInList,
  onCreateSection,
  justCompletedId,
  getUser,
}) => {
  const { t: tr } = useTranslation('tasks');
  const [filterOpen, setFilterOpen] = useState(false);
  const [colOpen, setColOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [priorityFilter, setPriorityFilter] = useState<string[]>([]);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [titleEditVal, setTitleEditVal] = useState('');
  const [ownerPopoverTaskId, setOwnerPopoverTaskId] = useState<string | null>(null);
  const [listPopoverTaskId, setListPopoverTaskId] = useState<string | null>(null);
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [newSectionName, setNewSectionName] = useState('');

  const visibleCols = prefs.visibleColumns?.length ? prefs.visibleColumns : DEFAULT_VISIBLE_COLS;
  const colSet = useMemo(() => new Set(visibleCols), [visibleCols]);
  const showSubtasks = prefs.showSubtasks !== false;
  const groupBy = prefs.groupBy || (activeList ? 'section' : 'none');
  const sortBy = prefs.sortBy || 'position';
  const sortDir = prefs.sortDir || 'asc';

  const tableRows = useMemo(() => {
    let arr = tasks.slice();
    if (statusFilter.length > 0) {
      arr = arr.filter((t) => {
        const normStatus = (t.status as string) === 'doing' ? 'in_progress' : t.status;
        return statusFilter.includes(t.status) || statusFilter.includes(normStatus);
      });
    }
    if (priorityFilter.length > 0) {
      arr = arr.filter((t) => priorityFilter.includes(t.priority));
    }
    if (overdueOnly) {
      arr = arr.filter((t) => Boolean(t.due_date && t.due_date < todayIso && t.status !== 'done'));
    }

    const dir = sortDir === 'desc' ? -1 : 1;
    arr.sort((a, b) => {
      if (sortBy === 'due_date') {
        const da = a.due_date || '9999-99-99';
        const db = b.due_date || '9999-99-99';
        return da.localeCompare(db) * dir;
      }
      if (sortBy === 'priority') {
        return ((PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)) * dir;
      }
      if (sortBy === 'title') {
        return a.title.localeCompare(b.title, 'vi') * dir;
      }
      if (sortBy === 'created_at') {
        return String(a.created_at || '').localeCompare(String(b.created_at || '')) * dir;
      }
      return (Number(a.position || 0) - Number(b.position || 0)) * dir;
    });
    return arr;
  }, [tasks, statusFilter, priorityFilter, overdueOnly, todayIso, sortBy, sortDir]);

  const groups = useMemo(() => {
    if (groupBy === 'section' && activeList) {
      const result: { key: string; label: string; sectionId: string | null; items: TaskItem[] }[] = [];
      const itemMap = new Map((activeList.items || []).map((it) => [it.task_id, it]));
      for (const sec of activeList.sections || []) {
        const secTasks = tableRows
          .filter((t) => itemMap.get(t.id)?.section_id === sec.id)
          .sort((a, b) => (itemMap.get(a.id)?.position ?? 0) - (itemMap.get(b.id)?.position ?? 0));
        result.push({ key: `sec:${sec.id}`, label: sec.name, sectionId: sec.id, items: secTasks });
      }
      const ungrouped = tableRows.filter((t) => {
        const secId = itemMap.get(t.id)?.section_id;
        return !secId || !(activeList.sections || []).some((s) => s.id === secId);
      });
      if (ungrouped.length > 0 || result.length === 0) {
        result.push({ key: 'sec:none', label: tr('table.groups.none'), sectionId: null, items: ungrouped });
      }
      return result;
    }

    if (groupBy === 'none') {
      return [{ key: 'all', label: '', sectionId: null, items: tableRows }];
    }

    const bucket = new Map<string, { label: string; items: TaskItem[] }>();
    for (const t of tableRows) {
      let k = 'other';
      let label = tr('table.groups.other');
      if (groupBy === 'status') {
        const norm = (t.status as string) === 'doing' ? 'in_progress' : t.status;
        k = norm;
        const opt = STATUS_OPTIONS.find((s) => s.id === norm);
        label = opt ? tr(opt.labelKey) : t.status;
      } else if (groupBy === 'assignee') {
        const uid = t.assignee_ids?.[0] || t.assignee_id || 'unassigned';
        k = uid;
        label = uid === 'unassigned' ? tr('table.groups.unassigned') : getUser(uid)?.name || uid;
      } else if (groupBy === 'due_date') {
        if (!t.due_date) {
          k = 'no_due';
          label = tr('table.groups.noDue');
        } else if (t.due_date < todayIso && t.status !== 'done') {
          k = 'overdue';
          label = tr('table.groups.overdue');
        } else if (t.due_date === todayIso) {
          k = 'today';
          label = tr('table.groups.today');
        } else {
          k = 'upcoming';
          label = tr('table.groups.upcoming');
        }
      } else if (groupBy === 'list') {
        const firstList = t.lists?.[0];
        k = firstList?.list_id || 'no_list';
        label = firstList?.list_name || tr('table.groups.noList');
      }
      if (!bucket.has(k)) bucket.set(k, { label, items: [] });
      bucket.get(k)!.items.push(t);
    }
    return Array.from(bucket.entries()).map(([key, v]) => ({ key, label: v.label, sectionId: null, items: v.items }));
  }, [tableRows, groupBy, activeList, todayIso, getUser]);

  const activeFilterCount = statusFilter.length + priorityFilter.length + (overdueOnly ? 1 : 0);

  return (
    <div className="flex-1 overflow-auto p-4 space-y-2.5">
      {/* Lark Table Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5 relative">
          {/* Multi Filter Popover */}
          <div className="relative">
            <button
              type="button"
              data-testid="lark-table-filter-btn"
              onClick={() => {
                setFilterOpen((v) => !v);
                setColOpen(false);
              }}
              className={`px-2.5 py-1.5 rounded-lg border font-semibold flex items-center gap-1.5 cursor-pointer ${
                activeFilterCount > 0 ? 'border-[#0052FF] bg-[#0052FF]/10 text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
              }`}
              style={activeFilterCount > 0 ? undefined : { borderColor: 'var(--border-subtle)' }}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>{tr('table.filters.title')}{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>
            {filterOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="studio-popover absolute left-0 top-full mt-1 z-40 w-72 rounded-xl p-3 space-y-3 text-xs shadow-xl"
              >
                <div className="flex items-center justify-between font-bold">
                  <span>{tr('table.filters.advanced')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setStatusFilter([]);
                      setPriorityFilter([]);
                      setOverdueOnly(false);
                    }}
                    className="text-[11px] text-[#0052FF] hover:underline cursor-pointer"
                  >
                    {tr('table.filters.reset')}
                  </button>
                </div>
                <div className="space-y-1">
                  <div className="text-[10.5px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>{tr('table.cols.status')}</div>
                  <div className="flex flex-wrap gap-1">
                    {STATUS_OPTIONS.map((st) => {
                      const on = statusFilter.includes(st.id);
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() =>
                            setStatusFilter((prev) => (on ? prev.filter((x) => x !== st.id) : [...prev, st.id]))
                          }
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer ${
                            on ? 'bg-[#0052FF] text-white border-[#0052FF]' : ''
                          }`}
                          style={on ? undefined : { borderColor: 'var(--border-subtle)' }}
                        >
                          {tr(st.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10.5px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>{tr('table.cols.priority')}</div>
                  <div className="flex flex-wrap gap-1">
                    {(['urgent', 'high', 'medium', 'low'] as const).map((p) => {
                      const on = priorityFilter.includes(p);
                      const lbl = tr(`priority.${p}`);
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setPriorityFilter((prev) => (on ? prev.filter((x) => x !== p) : [...prev, p]))}
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer ${
                            on ? 'bg-[#0052FF] text-white border-[#0052FF]' : ''
                          }`}
                          style={on ? undefined : { borderColor: 'var(--border-subtle)' }}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={overdueOnly}
                    onChange={(e) => setOverdueOnly(e.target.checked)}
                    className="accent-[#0052FF]"
                  />
                  <span>{tr('table.filters.overdueOnly')}</span>
                </label>
              </div>
            )}
          </div>

          {/* Sort */}
          <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
            <ArrowUpDown className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
            <select
              value={sortBy}
              onChange={(e) => onUpdatePrefs({ sortBy: e.target.value as any })}
              className="bg-transparent outline-none font-semibold cursor-pointer"
            >
              <option value="position">{tr('table.sort.position')}</option>
              <option value="due_date">{tr('table.sort.due')}</option>
              <option value="priority">{tr('table.sort.priority')}</option>
              <option value="title">{tr('table.sort.title')}</option>
              <option value="created_at">{tr('table.sort.created')}</option>
            </select>
            <button
              type="button"
              onClick={() => onUpdatePrefs({ sortDir: sortDir === 'asc' ? 'desc' : 'asc' })}
              className="px-1 text-[10px] font-bold text-[#0052FF] cursor-pointer"
              title={tr('table.sort.toggle')}
            >
              {sortDir === 'asc' ? '↑' : '↓'}
            </button>
          </div>

          {/* Group By */}
          <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
            <Layers className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
            <select
              data-testid="lark-table-groupby-select"
              value={groupBy}
              onChange={(e) => onUpdatePrefs({ groupBy: e.target.value as any })}
              className="bg-transparent outline-none font-semibold cursor-pointer"
            >
              <option value="none">{tr('table.group.none')}</option>
              {activeList && <option value="section">{tr('table.group.section')}</option>}
              <option value="status">{tr('table.group.status')}</option>
              <option value="assignee">{tr('table.group.assignee')}</option>
              <option value="due_date">{tr('table.group.due')}</option>
              <option value="list">{tr('table.group.list')}</option>
            </select>
          </div>

          {/* Show/Hide Subtasks */}
          <button
            type="button"
            data-testid="lark-table-toggle-subtasks"
            onClick={() => onUpdatePrefs({ showSubtasks: !showSubtasks })}
            className={`px-2.5 py-1.5 rounded-lg border font-semibold flex items-center gap-1.5 cursor-pointer ${
              showSubtasks ? 'bg-[#0052FF]/10 text-[#0052FF] border-[#0052FF]/40' : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={showSubtasks ? undefined : { borderColor: 'var(--border-subtle)' }}
          >
            <ListTree className="w-3.5 h-3.5" />
            <span>{showSubtasks ? tr('table.subtasksShown') : tr('table.subtasksHidden')}</span>
          </button>

          {/* Customize Columns */}
          <div className="relative">
            <button
              type="button"
              data-testid="lark-table-columns-btn"
              onClick={() => {
                setColOpen((v) => !v);
                setFilterOpen(false);
              }}
              className="px-2.5 py-1.5 rounded-lg border font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Columns className="w-3.5 h-3.5" /> {tr('table.columns', { count: visibleCols.length })}
            </button>
            {colOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="studio-popover absolute left-0 top-full mt-1 z-40 w-56 rounded-xl p-3 space-y-1.5 text-xs shadow-xl"
              >
                <div className="font-bold pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                  {tr('table.columnsTitle')}
                </div>
                {ALL_COLUMNS.map((c) => {
                  const checked = colSet.has(c.id);
                  return (
                    <label key={c.id} className="flex items-center gap-2 py-0.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={c.required}
                        checked={checked}
                        onChange={() => {
                          const next = checked
                            ? visibleCols.filter((x) => x !== c.id)
                            : [...visibleCols, c.id];
                          onUpdatePrefs({ visibleColumns: next });
                        }}
                        className="accent-[#0052FF]"
                      />
                      <span>{tr(`table.${c.labelKey}`)}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Add section inline when viewing a specific Task List */}
        {activeList && canWrite && onCreateSection && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newSectionName.trim()) return;
              await onCreateSection(activeList.id, newSectionName.trim());
              setNewSectionName('');
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={newSectionName}
              onChange={(e) => setNewSectionName(e.target.value)}
              placeholder={tr('table.sectionPlaceholder')}
              className="studio-input rounded-lg px-2.5 py-1 text-xs w-44"
            />
            <button type="submit" className="px-2.5 py-1 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
              {tr('table.addSection')}
            </button>
          </form>
        )}
      </div>

      {/* Bulk Bar */}
      {selectedTaskIds.length > 0 && canWrite && (
        <div data-testid="task-bulk-bar" className="studio-card rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-[#0052FF]">{tr('table.selected', { count: selectedTaskIds.length })}</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" data-testid="task-bulk-doing-btn" onClick={() => onBulkAction('doing')} className="px-2.5 py-1 rounded-lg border font-semibold hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
              {tr('status.inProgress')}
            </button>
            <button type="button" data-testid="task-bulk-done-btn" onClick={() => onBulkAction('done')} className="px-2.5 py-1 rounded-lg bg-[#0E9F6E] text-white font-semibold hover:opacity-90 cursor-pointer">
              {tr('status.done')}
            </button>
            {canDelete && (
              <button type="button" data-testid="task-bulk-delete-btn" onClick={() => onBulkAction('delete')} className="px-2.5 py-1 rounded-lg border text-[#DC2626] font-semibold hover:bg-red-500/10 cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                {tr('table.deleteSelected')}
              </button>
            )}
            <button type="button" onClick={onClearSelected} className="px-2 py-1 rounded-lg text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              {tr('table.clearSelection')}
            </button>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="studio-card rounded-xl overflow-x-auto" data-testid="lark-task-table">
        <table className="w-full text-left border-collapse min-w-[820px] text-xs">
          <thead>
            <tr className="border-b text-[11px] font-bold uppercase" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)', background: 'var(--bg-sidebar)' }}>
              <th className="py-2.5 pl-3 pr-1 w-8">
                <input
                  type="checkbox"
                  data-testid="task-bulk-select-all"
                  checked={tableRows.length > 0 && tableRows.every((t) => selectedTaskIds.includes(t.id))}
                  onChange={(e) => onToggleSelectAll(e.target.checked)}
                  className="cursor-pointer"
                />
              </th>
              <th className="py-2.5 px-3 min-w-[260px]">{tr('table.task')}</th>
              {colSet.has('owners') && <th className="py-2.5 px-3 min-w-[140px]">{tr('table.cols.owners')}</th>}
              {colSet.has('start_date') && <th className="py-2.5 px-3">{tr('table.cols.start_date')}</th>}
              {colSet.has('due_date') && <th className="py-2.5 px-3">{tr('table.cols.due_date')}</th>}
              {colSet.has('lists') && <th className="py-2.5 px-3 min-w-[150px]">{tr('table.cols.lists')}</th>}
              {colSet.has('status') && <th className="py-2.5 px-3">{tr('table.cols.status')}</th>}
              {colSet.has('priority') && <th className="py-2.5 px-3">{tr('table.cols.priority')}</th>}
              {colSet.has('creator') && <th className="py-2.5 px-3">{tr('table.cols.creator')}</th>}
              {colSet.has('estimate') && <th className="py-2.5 px-3">{tr('table.hours')}</th>}
            </tr>
          </thead>
          <tbody>
            {groups.map((grp) => (
              <React.Fragment key={grp.key}>
                {grp.label && (
                  <tr
                    onDragOver={(e) => {
                      if (groupBy === 'section' && activeList) e.preventDefault();
                    }}
                    onDrop={async () => {
                      if (groupBy === 'section' && activeList && draggedTaskId && canWrite) {
                        const targetId = draggedTaskId;
                        setDraggedTaskId(null);
                        await onMoveTaskInList(activeList.id, targetId, grp.sectionId);
                      }
                    }}
                    className="border-b"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                  >
                    <td colSpan={12} className="py-2 px-3 font-extrabold text-[11px] uppercase tracking-wide">
                      <span className="inline-flex items-center gap-2">
                        <span>{grp.label}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-card)] text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                          {grp.items.length}
                        </span>
                      </span>
                    </td>
                  </tr>
                )}
                {grp.items.map((t) => {
                  const isChecked = selectedTaskIds.includes(t.id);
                  const ownerIds = t.assignee_ids?.length ? t.assignee_ids : t.assignee_id ? [t.assignee_id] : [];
                  const ownerUsers = ownerIds.map((id) => getUser(id)).filter(Boolean) as User[];
                  const parentTask = t.parent_task_id ? allTasksMap.get(t.parent_task_id) : null;
                  const isOverdue = Boolean(t.due_date && t.due_date < todayIso && t.status !== 'done');
                  const isExpanded = Boolean(expandedTaskIds[t.id]);
                  const creator = t.created_by ? getUser(t.created_by) : null;
                  const normStatus: TaskItem['status'] = (t.status as string) === 'doing' ? 'in_progress' : t.status;
                  const taskListIds = new Set((t.lists || []).map((l) => l.list_id));
                  const isSpringing = justCompletedId === t.id;

                  return (
                    <React.Fragment key={t.id}>
                      <tr
                        draggable={groupBy === 'section' && Boolean(activeList) && canWrite}
                        onDragStart={() => setDraggedTaskId(t.id)}
                        onClick={() => onOpenTask(t.id)}
                        data-testid={`lark-table-row-${t.id}`}
                        className={`border-b hover:bg-[var(--bg-hover)] cursor-pointer transition-colors ${isChecked ? 'bg-[var(--accent-soft)]/40' : ''}`}
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <td className="py-2 pl-3 pr-1" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            data-testid={`task-bulk-select-${t.id}`}
                            checked={isChecked}
                            onChange={() => onToggleSelectTask(t.id)}
                            className="cursor-pointer"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <div className="flex items-start gap-1.5">
                            {t.subtasks.length > 0 && showSubtasks ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedTaskIds((prev) => ({ ...prev, [t.id]: !isExpanded }));
                                }}
                                className="mt-0.5 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
                                title={isExpanded ? tr('table.collapseSubtasks') : tr('table.expandSubtasks')}
                              >
                                {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              </button>
                            ) : (
                              <span className="w-4 shrink-0" />
                            )}
                            <button
                              type="button"
                              disabled={!canWrite}
                              data-testid={`table-complete-btn-${t.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onCompleteTask(t, t.status === 'done' ? 'todo' : 'done');
                              }}
                              className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-transform ${
                                isSpringing ? 'scale-125' : ''
                              } ${
                                t.status === 'done'
                                  ? 'bg-[#0E9F6E] border-[#0E9F6E] text-white'
                                  : 'border-[var(--border-strong)] hover:border-[#0052FF]'
                              }`}
                            >
                              {t.status === 'done' && <Check className="w-2.5 h-2.5" />}
                            </button>
                            <div className="min-w-0 flex-1 space-y-0.5">
                              {parentTask && (
                                <div
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenTask(parentTask.id);
                                  }}
                                  className="text-[10px] text-[#0052FF] hover:underline truncate"
                                >
                                  {tr('table.parent', { title: parentTask.title })}
                                </div>
                              )}
                              {editingTitleId === t.id ? (
                                <input
                                  autoFocus
                                  value={titleEditVal}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setTitleEditVal(e.target.value)}
                                  onBlur={async () => {
                                    const clean = titleEditVal.trim();
                                    setEditingTitleId(null);
                                    if (clean && clean !== t.title) {
                                      await onPatchTask(t.id, { title: clean });
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                                    if (e.key === 'Escape') setEditingTitleId(null);
                                  }}
                                  className="studio-input w-full rounded px-1.5 py-0.5 text-xs font-bold"
                                />
                              ) : (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    onDoubleClick={(e) => {
                                      if (!canWrite) return;
                                      e.stopPropagation();
                                      setEditingTitleId(t.id);
                                      setTitleEditVal(t.title);
                                    }}
                                    title={canWrite ? tr('table.editTitleHint') : undefined}
                                    className={`font-bold ${t.status === 'done' ? 'line-through opacity-55' : ''}`}
                                  >
                                    {t.title}
                                  </span>
                                  {(() => {
                                    const prog = taskProgress(t);
                                    if (prog.total === 0) return null;
                                    return (
                                      <span data-testid={`lark-progress-${t.id}`} className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] font-num font-bold" style={{ color: 'var(--text-muted)' }}>
                                        {prog.done}/{prog.total}
                                      </span>
                                    );
                                  })()}
                                  {(t.comment_count || 0) > 0 && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                                      <MessageSquare className="w-3 h-3" /> {t.comment_count}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        {colSet.has('owners') && (
                          <td className="py-2 px-3 relative" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              disabled={!canWrite}
                              onClick={() => setOwnerPopoverTaskId(ownerPopoverTaskId === t.id ? null : t.id)}
                              className="flex items-center -space-x-1.5 hover:opacity-85 cursor-pointer"
                            >
                              {ownerUsers.slice(0, 3).map((u) => (
                                <span
                                  key={u.id}
                                  className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold ring-2 ring-[var(--bg-card)]"
                                  style={{ background: u.avatar_color }}
                                  title={u.name}
                                >
                                  {u.avatar_initials}
                                </span>
                              ))}
                              {ownerUsers.length > 3 && (
                                <span className="w-6 h-6 rounded-full flex items-center justify-center bg-[var(--bg-subtle)] text-[9px] font-bold ring-2 ring-[var(--bg-card)]">
                                  +{ownerUsers.length - 3}
                                </span>
                              )}
                              {ownerUsers.length === 0 && <span className="text-[11px] opacity-55">+ Giao</span>}
                            </button>
                            <TaskMemberPickerPopover
                              open={ownerPopoverTaskId === t.id}
                              onClose={() => setOwnerPopoverTaskId(null)}
                              users={users}
                              currentUserId={currentUserId}
                              selectedIds={ownerIds}
                              onChange={(ids) => onPatchTask(t.id, { assignee_ids: ids })}
                              title={tr('table.cols.owners')}
                            />
                          </td>
                        )}

                        {colSet.has('start_date') && (
                          <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="date"
                              disabled={!canWrite}
                              value={t.start_date || ''}
                              onChange={(e) => onPatchTask(t.id, { start_date: e.target.value || null })}
                              className="bg-transparent text-[11px] font-num outline-none hover:bg-[var(--bg-subtle)] rounded px-1 py-0.5 cursor-pointer"
                            />
                          </td>
                        )}

                        {colSet.has('due_date') && (
                          <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                            <div className={`inline-flex items-center gap-1 ${isOverdue ? 'text-[#DC2626] font-bold' : ''}`}>
                              <input
                                type="date"
                                disabled={!canWrite}
                                value={(t.due_date || '').slice(0, 10)}
                                onChange={(e) => onPatchTask(t.id, { due_date: e.target.value || '' })}
                                className="bg-transparent text-[11px] font-num outline-none hover:bg-[var(--bg-subtle)] rounded px-1 py-0.5 cursor-pointer"
                              />
                              {t.reminder_rule && t.reminder_rule !== 'none' && (
                                <Bell className="w-3 h-3 text-[#0052FF] shrink-0" />
                              )}
                              {t.recurrence_rule && t.recurrence_rule !== 'none' && (
                                <Repeat className="w-3 h-3 text-[#0E9F6E] shrink-0" />
                              )}
                            </div>
                          </td>
                        )}

                        {colSet.has('lists') && (
                          <td className="py-2 px-3 relative" onClick={(e) => e.stopPropagation()}>
                            <div className="flex flex-wrap items-center gap-1">
                              {(t.lists || []).map((lr) => (
                                <span
                                  key={lr.list_id}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold text-white"
                                  style={{ background: lr.list_color || '#0052FF' }}
                                >
                                  <span>{lr.list_name}</span>
                                  {lr.section_name && <span className="opacity-75">· {lr.section_name}</span>}
                                </span>
                              ))}
                              {canWrite && taskLists.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setListPopoverTaskId(listPopoverTaskId === t.id ? null : t.id)}
                                  className="px-1.5 py-0.5 rounded border border-dashed text-[10px] font-semibold hover:border-[#0052FF] hover:text-[#0052FF] cursor-pointer"
                                  style={{ borderColor: 'var(--border-subtle)' }}
                                >
                                  <FolderPlus className="w-3 h-3 inline" />
                                </button>
                              )}
                            </div>
                            {listPopoverTaskId === t.id && (
                              <div className="studio-popover absolute left-0 top-full mt-1 z-40 w-52 rounded-xl p-2.5 space-y-1 shadow-xl">
                                <div className="text-[11px] font-bold pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                                  {tr('table.appliedLists')}
                                </div>
                                {taskLists.map((l) => {
                                  const inList = taskListIds.has(l.id);
                                  const canEdit = l.my_role === 'owner' || l.my_role === 'editor';
                                  return (
                                    <label key={l.id} className="flex items-center gap-2 py-0.5 text-[11px] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        disabled={!canEdit}
                                        checked={inList}
                                        onChange={() =>
                                          inList ? onRemoveTaskFromList(l.id, t.id) : onAddTaskToList(l.id, t.id)
                                        }
                                        className="accent-[#0052FF]"
                                      />
                                      <span className="w-2 h-2 rounded-full" style={{ background: l.color }} />
                                      <span className="truncate">{l.name}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                        )}

                        {colSet.has('status') && (
                          <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                            <select
                              disabled={!canWrite}
                              value={normStatus}
                              onChange={(e) => onCompleteTask(t, e.target.value as TaskItem['status'])}
                              className="studio-input rounded px-2 py-1 text-[11px] font-semibold"
                            >
                              {STATUS_OPTIONS.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {tr(c.labelKey)}
                                </option>
                              ))}
                            </select>
                            {t.custom_status && (
                              <span
                                className="ml-1.5 inline-flex items-center gap-1 text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full"
                                style={{ background: `${t.custom_status.color}1f`, color: t.custom_status.color }}
                              >
                                {t.custom_status.name}
                              </span>
                            )}
                          </td>
                        )}

                        {colSet.has('priority') && (
                          <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                            <select
                              disabled={!canWrite}
                              value={t.priority}
                              onChange={(e) => onPatchTask(t.id, { priority: e.target.value })}
                              className={`rounded px-2 py-1 text-[10.5px] font-bold outline-none cursor-pointer ${PRIORITY_STYLE[t.priority] || ''}`}
                            >
                              <option value="urgent">{tr('priority.urgent')}</option>
                              <option value="high">{tr('priority.high')}</option>
                              <option value="medium">{tr('priority.medium')}</option>
                              <option value="low">{tr('priority.low')}</option>
                            </select>
                          </td>
                        )}

                        {colSet.has('creator') && (
                          <td className="py-2 px-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {creator ? creator.name : '—'}
                          </td>
                        )}

                        {colSet.has('estimate') && (
                          <td className="py-2 px-3 text-[11px] font-num">
                            {Math.round((t.actual_minutes || 0) / 60)}h / {t.estimate_hours}h
                          </td>
                        )}
                      </tr>

                      {/* Expanded Subtasks inline */}
                      {showSubtasks && isExpanded && t.subtasks.map((sub) => (
                        <tr
                          key={sub.id}
                          onClick={() => onOpenTask(t.id)}
                          className="border-b hover:bg-[var(--bg-hover)] cursor-pointer text-[11px]"
                          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                        >
                          <td />
                          <td className="py-1.5 px-3 pl-10">
                            <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                disabled={!canWrite}
                                onClick={() => {
                                  const nextSubs = t.subtasks.map((s) => (s.id === sub.id ? { ...s, done: !s.done } : s));
                                  onPatchTask(t.id, { subtasks: nextSubs });
                                }}
                                className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center cursor-pointer ${
                                  sub.done ? 'bg-[#0E9F6E] border-[#0E9F6E] text-white' : 'border-[#0052FF]'
                                }`}
                              >
                                {sub.done && <Check className="w-2.5 h-2.5" />}
                              </button>
                              <span className={sub.done ? 'line-through opacity-55' : 'font-medium'}>{sub.text}</span>
                            </div>
                          </td>
                          {colSet.has('owners') && (
                            <td className="py-1.5 px-3">
                              {(sub.assignee_ids || []).map((uid) => getUser(uid)?.name).filter(Boolean).join(', ') || '—'}
                            </td>
                          )}
                          {colSet.has('start_date') && <td className="py-1.5 px-3">—</td>}
                          {colSet.has('due_date') && <td className="py-1.5 px-3 font-num">{sub.due_date || '—'}</td>}
                          {colSet.has('lists') && <td />}
                          {colSet.has('status') && <td className="py-1.5 px-3">{sub.done ? tr('table.subDone') : tr('table.subOpen')}</td>}
                          {colSet.has('priority') && <td />}
                          {colSet.has('creator') && <td />}
                          {colSet.has('estimate') && <td />}
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
