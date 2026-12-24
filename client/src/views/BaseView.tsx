import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpDown,
  BarChart3,
  Bot,
  CalendarDays,
  Check,
  ChevronsLeft,
  ChevronsRight,
  ClipboardList,
  Columns3,
  Copy,
  Download,
  Filter,
  GanttChart,
  Group,
  History,
  LayoutGrid,
  Link2,
  PaintBucket,
  PanelLeft,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Settings2,
  Share2,
  Star,
  Table2,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatDateShort, formatTimeShort, formatVnd, publicUrl } from '../api';
import { useCollabRoom } from '../hooks/useCollabRoom';
import { BaseAccessButton } from '../components/BaseShareDialog';
import { BaseGridTable } from './base/BaseGridTable';
import { BaseAutomationDrawer } from './base/BaseAutomationDrawer';
import { BaseDashboardView } from './base/BaseDashboardView';
import { BaseCalendarView } from './base/BaseCalendarView';
import { BaseGanttView } from './base/BaseGanttView';
import { evaluateBaseFormulaClient } from './base/baseFormulaEval';
import { FieldConfigPopover, FieldTypeIcon } from './base/FieldConfigPopover';
import { getPillStyle } from './base/baseFieldMeta';
import type {
  BaseAutomationItem,
  BaseField,
  BasePublicFormItem,
  BaseRecord,
  BaseRecordHistoryItem,
  BaseTable,
  BaseViewConfig,
  BaseViewFilter,
  BaseViewItem,
  Channel,
  Organization,
  User,
} from '../types';

interface BaseViewProps {
  baseTables: BaseTable[];
  users: User[];
  channels?: Channel[];
  activeChannelId?: string;
  organization?: Organization | null;
  getUser: (id: string | null | undefined) => User | null;
}

const BASE_PAGE_SIZE = 500;
const BASE_PAGE_MAX = 1000;

const OPTION_PALETTE = [
  'bg-sky-500/12 text-[#0284C7]',
  'bg-amber-500/12 text-[#D97706]',
  'bg-[#0052FF]/12 text-[#0052FF]',
  'bg-emerald-500/12 text-[#0E9F6E]',
  'bg-slate-500/12 text-[#0B1F5C]',
];

const ROW_COLOR_PRESETS = [
  { key: 'lightBlue', value: 'bg-blue-50/75' },
  { key: 'lightGreen', value: 'bg-emerald-50/75' },
  { key: 'lightAmber', value: 'bg-amber-50/75' },
  { key: 'lightRose', value: 'bg-rose-50/75' },
] as const;

function resolveBgClass(rawBg: string): string {
  if (rawBg.startsWith('bg-')) return rawBg;
  if (rawBg.includes('16, 185, 129')) return 'bg-emerald-50/75';
  if (rawBg.includes('245, 158, 11')) return 'bg-amber-50/75';
  if (rawBg.includes('239, 68, 68')) return 'bg-rose-50/75';
  return 'bg-blue-50/75';
}

export const BaseView: React.FC<BaseViewProps> = ({
  baseTables,
  users,
  channels = [],
  activeChannelId = 'ch-general',
  organization,
  getUser,
}) => {
  const { t, i18n } = useTranslation('base');
  const [tables, setTables] = useState<BaseTable[]>(baseTables);
  const [selectedTableId, setSelectedTableId] = useState<string>(baseTables[0]?.id || '');
  const [activeTable, setActiveTable] = useState<BaseTable | null>(null);
  const [records, setRecords] = useState<BaseRecord[]>([]);
  const [views, setViews] = useState<BaseViewItem[]>([]);
  const [activeViewId, setActiveViewId] = useState<string>('');
  const [automations, setAutomations] = useState<BaseAutomationItem[]>([]);

  const [tableSearch, setTableSearch] = useState('');
  const [search, setSearch] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(false);

  const { remotePeers: baseRemotePeers, setActiveCursor: setBaseCursor } = useCollabRoom({
    roomType: 'base',
    entityId: activeTable?.id,
    enabled: Boolean(activeTable?.id),
  });
  const [draggedRecId, setDraggedRecId] = useState<string | null>(null);

  // Undo / Redo Stack
  const [undoStack, setUndoStack] = useState<{ recordId: string; fieldId: string; prev: any; next: any }[]>([]);
  const [redoStack, setRedoStack] = useState<{ recordId: string; fieldId: string; prev: any; next: any }[]>([]);

  // Popovers & Modals
  const [toolPopover, setToolPopover] = useState<'fields' | 'filter' | 'group' | 'sort' | 'color' | 'addView' | null>(null);
  const [autoDrawerOpen, setAutoDrawerOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drawerRecordId, setDrawerRecordId] = useState<string | null>(null);
  const [linkedRecordsByTable, setLinkedRecordsByTable] = useState<Record<string, { id: string; title: string }[]>>({});
  const [fieldConfigModal, setFieldConfigModal] = useState<{
    mode: 'create' | 'edit';
    field?: BaseField;
    insertIndex?: number;
    anchorRect: { left: number; top: number; bottom: number; right: number } | null;
    focusDescription?: boolean;
  } | null>(null);
  const [addTableOpen, setAddTableOpen] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const resizeTimerRef = useRef<number | null>(null);
  const baseCsvInputRef = useRef<HTMLInputElement | null>(null);
  const [newViewName, setNewViewName] = useState('');
  const [newViewType, setNewViewType] = useState<'grid' | 'kanban' | 'gallery' | 'calendar' | 'gantt' | 'form' | 'dashboard'>('grid');
  const [formValues, setFormValues] = useState<Record<string, any>>({});
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashedRecords, setTrashedRecords] = useState<BaseRecord[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [recordHistory, setRecordHistory] = useState<BaseRecordHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [publicForms, setPublicForms] = useState<BasePublicFormItem[]>([]);
  const [publicFormBusy, setPublicFormBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [serverPaging, setServerPaging] = useState(false);
  const [recordTotal, setRecordTotal] = useState(0);
  const [hasMoreRecords, setHasMoreRecords] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const lastServerQueryKey = useRef('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  useEffect(() => {
    setTables(baseTables);
    if (!selectedTableId && baseTables[0]?.id) {
      setSelectedTableId(baseTables[0].id);
    }
  }, [baseTables]);

  const loadTableBundle = async (tableId: string) => {
    if (!tableId) return;
    try {
      const [recRes, viewList, autoList, formRes] = await Promise.all([
        api.queryBaseRecords(tableId, { limit: BASE_PAGE_SIZE }),
        api.getBaseViews(tableId),
        api.getBaseAutomations(tableId),
        api.getBasePublicForms(tableId).catch(() => ({ forms: [] })),
      ]);
      setActiveTable(recRes.table);
      setRecords(recRes.records || []);
      setRecordTotal(recRes.total ?? (recRes.records || []).length);
      setHasMoreRecords(Boolean(recRes.has_more));
      setServerPaging(Boolean(recRes.has_more));
      lastServerQueryKey.current = `${tableId}|initial`;
      setViews(viewList || []);
      setAutomations(autoList || []);
      setPublicForms(formRes?.forms || []);
      setActiveViewId((prev) => (viewList?.some((v) => v.id === prev) ? prev : viewList?.[0]?.id || ''));
      setUndoStack([]);
      setRedoStack([]);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.loadTable'));
    }
  };

  useEffect(() => {
    if (!drawerRecordId) {
      setRecordHistory([]);
      return;
    }
    setHistoryLoading(true);
    api
      .getBaseRecordHistory(drawerRecordId)
      .then((res) => setRecordHistory(res?.history || []))
      .catch((err: unknown) => {
        setRecordHistory([]);
        showToast(err instanceof Error ? err.message : t('errors.loadHistory'));
      })
      .finally(() => setHistoryLoading(false));
  }, [drawerRecordId]);

  async function openTrashDrawer() {
    if (!activeTable) return;
    setTrashOpen(true);
    setTrashLoading(true);
    try {
      const res = await api.getBaseTrash(activeTable.id);
      setTrashedRecords(res?.records || []);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.loadTrash'));
    } finally {
      setTrashLoading(false);
    }
  }

  useEffect(() => {
    if (selectedTableId) {
      setSelectedIds([]);
      setDrawerRecordId(null);
      loadTableBundle(selectedTableId);
    }
  }, [selectedTableId]);

  const fields = activeTable?.fields || [];

  // Preload linked table titles whenever any column uses link_record
  useEffect(() => {
    const targetIds = Array.from(
      new Set(
        fields
          .filter((f) => f.type === 'link_record' && f.linkedTableId)
          .map((f) => f.linkedTableId as string),
      ),
    );
    if (targetIds.length === 0) return;
    let cancelled = false;
    Promise.all(targetIds.map((tid) => api.getBaseRecords(tid).catch((err: unknown) => {
      console.warn('Failed to load linked table:', tid, err);
      return null;
    }))).then((results) => {
      if (cancelled) return;
      const next: Record<string, { id: string; title: string }[]> = {};
      results.forEach((res, i) => {
        if (!res) return;
        const firstFieldId = res.table?.fields?.[0]?.id;
        next[targetIds[i]] = (res.records || []).map((r: BaseRecord) => ({
          id: r.id,
          title: (firstFieldId && r.values?.[firstFieldId]) || r.id,
        }));
      });
      setLinkedRecordsByTable((prev) => ({ ...prev, ...next }));
    });
    return () => {
      cancelled = true;
    };
  }, [fields]);
  const activeView: BaseViewItem = views.find((v) => v.id === activeViewId) || {
    id: 'fallback',
    table_id: selectedTableId,
    name: t('views.allFallback'),
    view_type: 'grid',
    config: { rowHeight: 'medium', hiddenFields: [], filters: [], sorts: [] },
    sort_order: 0,
    created_at: '',
  };
  const cfg: BaseViewConfig = activeView.config || {};
  const rowHeight = cfg.rowHeight || 'medium';
  const hiddenFields = cfg.hiddenFields || [];
  const filters = cfg.filters || [];
  const sorts = cfg.sorts || [];
  const colorRules = cfg.colorRules || [];

  const visibleFields = useMemo(
    () => fields.filter((f) => !hiddenFields.includes(f.id)),
    [fields, hiddenFields],
  );

  const visibleTables = useMemo(() => {
    if (!tableSearch.trim()) return tables;
    const q = tableSearch.toLowerCase();
    return tables.filter((t) => t.name.toLowerCase().includes(q));
  }, [tables, tableSearch]);

  const serverQuery = useMemo(
    () => ({
      q: search.trim() || undefined,
      filters: filters.map((f) => ({ field_id: f.field_id, op: f.op, value: f.value })),
      filterMode: (cfg.filterMode || 'and') as 'and' | 'or',
      sortField: sorts[0]?.field_id,
      sortDir: sorts[0]?.dir,
      lang: i18n.language,
    }),
    [search, filters, cfg.filterMode, sorts, i18n.language],
  );

  async function reloadRecords() {
    if (!activeTable) return;
    const tableId = activeTable.id;
    if (!serverPaging) {
      const res = await api.getBaseRecords(tableId);
      setRecords(res.records || []);
      setRecordTotal((res.records || []).length);
      return;
    }
    const limit = Math.min(BASE_PAGE_MAX, Math.max(BASE_PAGE_SIZE, records.length));
    const res = await api.queryBaseRecords(tableId, { ...serverQuery, limit });
    setRecords(res.records || []);
    setRecordTotal(res.total);
    setHasMoreRecords(res.has_more);
  }

  async function loadMoreRecords() {
    if (!activeTable || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await api.queryBaseRecords(activeTable.id, { ...serverQuery, limit: BASE_PAGE_SIZE, offset: records.length });
      setRecords((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...(res.records || []).filter((r) => !seen.has(r.id))];
      });
      setRecordTotal(res.total);
      setHasMoreRecords(res.has_more);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.loadTable'));
    } finally {
      setLoadingMore(false);
    }
  }

  // The first page of a table is fetched unfiltered; the active view's query is applied here.
  const serverQueryKey = `${activeTable?.id || ''}|${JSON.stringify(serverQuery)}`;
  const serverQueryIsPlain = !serverQuery.q && serverQuery.filters.length === 0 && !serverQuery.sortField;
  useEffect(() => {
    if (!serverPaging || !activeTable) {
      lastServerQueryKey.current = serverQueryKey;
      return;
    }
    if (lastServerQueryKey.current === serverQueryKey) return;
    const fromInitial = lastServerQueryKey.current === `${activeTable.id}|initial`;
    lastServerQueryKey.current = serverQueryKey;
    if (fromInitial && serverQueryIsPlain) return;
    const tableId = activeTable.id;
    const timer = window.setTimeout(() => {
      api
        .queryBaseRecords(tableId, { ...serverQuery, limit: BASE_PAGE_SIZE })
        .then((res) => {
          setRecords(res.records || []);
          setRecordTotal(res.total);
          setHasMoreRecords(res.has_more);
        })
        .catch((err: unknown) => showToast(err instanceof Error ? err.message : t('errors.loadTable')));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [serverQueryKey, serverPaging, activeTable?.id]);

  const processedRecords = useMemo(() => {
    if (serverPaging) return records;
    let list = [...records];
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((r) => JSON.stringify(r.values).toLowerCase().includes(q));
    }
    if (filters.length > 0) {
      const mode = cfg.filterMode || 'and';
      list = list.filter((r) => {
        const check = (flt: BaseViewFilter) => {
          const val = String(r.values[flt.field_id] ?? '').toLowerCase();
          const target = flt.value.toLowerCase();
          if (flt.op === 'is_empty') return !val.trim();
          if (flt.op === 'not_empty') return Boolean(val.trim());
          if (flt.op === 'equals') return val === target;
          if (flt.op === 'not_equals') return val !== target;
          return val.includes(target);
        };
        return mode === 'or' ? filters.some(check) : filters.every(check);
      });
    }
    if (sorts.length > 0) {
      const s = sorts[0];
      list.sort((a, b) => {
        const av = a.values[s.field_id] ?? '';
        const bv = b.values[s.field_id] ?? '';
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av).localeCompare(String(bv), i18n.language || 'vi');
        return s.dir === 'desc' ? -cmp : cmp;
      });
    }
    return list;
  }, [records, serverPaging, search, filters, cfg.filterMode, sorts, i18n.language]);

  const groupedRecords = useMemo(() => {
    if (!cfg.groupBy) {
      return [{ groupKey: '', items: processedRecords }];
    }
    const gField = fields.find((f) => f.id === cfg.groupBy);
    const groups = new Map<string, BaseRecord[]>();
    const uncategorized = t('groupPopover.uncategorized');
    for (const rec of processedRecords) {
      const raw = rec.values[cfg.groupBy];
      let label = uncategorized;
      if (raw !== undefined && raw !== null && raw !== '') {
        if (gField?.type === 'person') {
          label = getUser(String(raw))?.name || String(raw);
        } else if (Array.isArray(raw)) {
          label = raw.length ? raw.join(', ') : uncategorized;
        } else if (typeof raw === 'object' && raw.text) {
          label = raw.text;
        } else {
          label = String(raw);
        }
      }
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(rec);
    }
    return Array.from(groups.entries()).map(([groupKey, items]) => ({ groupKey, items }));
  }, [processedRecords, cfg.groupBy, fields, getUser, t]);

  const rowBgClass = (rec: BaseRecord) => {
    for (const cr of colorRules) {
      if (!cr.field_id || !cr.equals.trim()) continue;
      const val = String(rec.values[cr.field_id] ?? '').toLowerCase();
      if (val === cr.equals.trim().toLowerCase() || val.includes(cr.equals.trim().toLowerCase())) {
        return resolveBgClass(cr.bg);
      }
    }
    return '';
  };

  const kanbanField = useMemo(
    () =>
      fields.find((f) => f.type === 'single_select' && /tr\u1ea1ng th\u00e1i|giai \u0111o\u1ea1n|status/i.test(f.name)) ||
      fields.find((f) => f.type === 'single_select') ||
      null,
    [fields],
  );

  function optionBadgeClass(opt: string, options: string[] = []): string {
    const idx = options.indexOf(opt);
    return idx >= 0 ? OPTION_PALETTE[idx % OPTION_PALETTE.length] : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
  }

  async function saveViewConfig(nextCfg: BaseViewConfig) {
    if (!activeView || activeView.id === 'fallback' || activeTable?.my_access === 'view') return;
    const merged = { ...cfg, ...nextCfg };
    setViews((prev) => prev.map((v) => (v.id === activeView.id ? { ...v, config: merged } : v)));
    try {
      await api.patchBaseView(activeView.id, { config: merged });
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.saveCell'));
    }
  }

  async function updateFieldVal(recordId: string, fieldId: string, value: any, recordUndo = true) {
    if (activeTable?.my_access === 'view') return;
    const prevSnapshot = records;
    const targetRec = records.find((r) => r.id === recordId);
    const prevVal = targetRec?.values?.[fieldId];
    if (recordUndo && prevVal !== value) {
      setUndoStack((s) => [...s.slice(-29), { recordId, fieldId, prev: prevVal, next: value }]);
      setRedoStack([]);
    }
    setRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, values: { ...r.values, [fieldId]: value } } : r)));
    try {
      const updated = await api.patchBaseRecord(recordId, { [fieldId]: value });
      if (updated?.values) {
        setRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, ...updated, values: { ...r.values, ...updated.values } } : r)));
      }
      if (activeTable && fields.some((f) => ['formula', 'lookup', 'rollup'].includes(f.type))) {
        await reloadRecords();
      }
    } catch (err: unknown) {
      setRecords(prevSnapshot);
      showToast(err instanceof Error ? err.message : t('errors.saveCell'));
    }
  }

  async function handleUndo() {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, last]);
    await updateFieldVal(last.recordId, last.fieldId, last.prev, false);
  }

  async function handleRedo() {
    const last = redoStack[redoStack.length - 1];
    if (!last) return;
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, last]);
    await updateFieldVal(last.recordId, last.fieldId, last.next, false);
  }

  async function handleAddRecord() {
    if (!activeTable || activeTable.my_access === 'view') return;
    const defaults: Record<string, any> = {};
    fields.forEach((f, idx) => {
      if (f.defaultValue !== undefined) {
        defaults[f.id] = f.defaultValue;
      } else if (idx === 0) {
        defaults[f.id] = t('records.defaultTitle');
      } else if (f.type === 'single_select' && f.options?.[0]) {
        defaults[f.id] = f.options[0];
      } else if (f.type === 'checkbox') {
        defaults[f.id] = false;
      } else if (f.type === 'currency_vnd' || f.type === 'number' || f.type === 'progress') {
        defaults[f.id] = 0;
      }
    });
    try {
      const rec = await api.createBaseRecord(activeTable.id, defaults);
      setRecords((prev) => [...prev, rec]);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.saveCell'));
    }
  }

  async function handleDuplicateRecord(recordId: string) {
    if (!activeTable) return;
    try {
      const cloned = await api.duplicateBaseRecord(activeTable.id, recordId);
      setRecords((prev) => [...prev, cloned]);
      setDrawerRecordId(cloned.id);
      showToast(t('toast.recordDuplicated'));
    } catch (err: any) {
      showToast(err?.message || t('errors.duplicateRecord'));
    }
  }

  async function handleImportCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeTable) return;
    try {
      const csvText = await file.text();
      const res = await api.importBaseCsv(activeTable.id, csvText);
      if (Array.isArray(res?.records) && res.records.length > 0) {
        setRecords((prev) => [...prev, ...res.records]);
      } else {
        await reloadRecords();
      }
      showToast(t('toast.csvImported', { count: res?.imported ?? 0 }));
    } catch (err: any) {
      showToast(err?.message || t('errors.importCsv'));
    }
  }

  async function handleDeleteRecord(recordId: string) {
    try {
      await api.deleteBaseRecord(recordId);
      setRecords((prev) => prev.filter((r) => r.id !== recordId));
      setSelectedIds((prev) => prev.filter((id) => id !== recordId));
      if (drawerRecordId === recordId) setDrawerRecordId(null);
      showToast(t('toast.recordTrashed'));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.deleteRecord'));
    }
  }

  async function handleDeleteSelected() {
    if (selectedIds.length === 0) return;
    const ids = [...selectedIds];
    try {
      await Promise.all(ids.map((id) => api.deleteBaseRecord(id)));
      setRecords((prev) => prev.filter((r) => !ids.includes(r.id)));
      setSelectedIds([]);
      showToast(t('toast.recordsTrashed', { count: ids.length }));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.deleteSelected'));
    }
  }

  async function handleConfirmFieldConfig(fieldData: Omit<BaseField, 'id'> & { id?: string }) {
    if (!activeTable || !fieldConfigModal) return;
    let nextFields: BaseField[];
    let msg: string;
    if (fieldConfigModal.mode === 'create') {
      const newField: BaseField = {
        ...fieldData,
        id: `f_${Date.now().toString(36)}`,
      };
      const idx = fieldConfigModal.insertIndex;
      if (typeof idx === 'number' && idx >= 0 && idx <= fields.length) {
        nextFields = [...fields.slice(0, idx), newField, ...fields.slice(idx)];
      } else {
        nextFields = [...fields, newField];
      }
      msg = t('toast.fieldAdded', { name: newField.name });
    } else {
      nextFields = fields.map((f) => (f.id === fieldData.id ? { ...f, ...fieldData, id: f.id } : f));
      msg = t('toast.fieldUpdated', { name: fieldData.name });
    }
    try {
      const updatedTable = await api.patchBaseTable(activeTable.id, {
        fields: nextFields,
        expected_version: activeTable.version,
      });
      if (!updatedTable || !Array.isArray(updatedTable.fields)) {
        showToast(t('errors.saveFieldSchema'));
        return;
      }
      setActiveTable(updatedTable);
      setTables((prev) => prev.map((t) => (t.id === updatedTable.id ? updatedTable : t)));
      setFieldConfigModal(null);
      await reloadRecords();
      showToast(msg);
    } catch (err: any) {
      if (err?.status === 409) {
        void loadTableBundle(activeTable.id);
      }
      showToast(err?.message || t('errors.saveNewField'));
    }
  }

  async function handleDuplicateField(field: BaseField) {
    if (!activeTable) return;
    const copyId = `f_${Date.now().toString(36)}`;
    const copyField: BaseField = {
      ...field,
      id: copyId,
      name: t('records.fieldCopySuffix', { name: field.name }),
    };
    const idx = fields.findIndex((f) => f.id === field.id);
    const nextFields =
      idx >= 0 ? [...fields.slice(0, idx + 1), copyField, ...fields.slice(idx + 1)] : [...fields, copyField];
    const updatedTable = await api.patchBaseTable(activeTable.id, { fields: nextFields });
    setActiveTable(updatedTable);

    // Copy values on records that have a value for the original field
    const recsToPatch = records.filter((r) => r.values[field.id] !== undefined && r.values[field.id] !== null && r.values[field.id] !== '');
    if (recsToPatch.length > 0) {
      setRecords((prev) =>
        prev.map((r) =>
          r.values[field.id] !== undefined
            ? { ...r, values: { ...r.values, [copyId]: r.values[field.id] } }
            : r,
        ),
      );
      await Promise.all(recsToPatch.map((r) => api.patchBaseRecord(r.id, { [copyId]: r.values[field.id] })));
    }
    showToast(t('toast.fieldDuplicated', { name: field.name }));
  }

  async function handleHideField(fieldId: string) {
    if (visibleFields.length <= 1) {
      showToast(t('toast.minVisibleField'));
      return;
    }
    if (!hiddenFields.includes(fieldId)) {
      await saveViewConfig({ hiddenFields: [...hiddenFields, fieldId] });
      showToast(t('toast.fieldHidden'));
    }
  }

  async function handleDeleteField(fieldId: string) {
    if (!activeTable || fields.length <= 1) return;
    const nextFields = fields.filter((f) => f.id !== fieldId);
    try {
      const updatedTable = await api.patchBaseTable(activeTable.id, {
        fields: nextFields,
        expected_version: activeTable.version,
      });
      setActiveTable(updatedTable);
      await saveViewConfig({
        hiddenFields: hiddenFields.filter((id) => id !== fieldId),
        filters: filters.filter((flt) => flt.field_id !== fieldId),
        sorts: sorts.filter((s) => s.field_id !== fieldId),
        groupBy: cfg.groupBy === fieldId ? undefined : cfg.groupBy,
        colorRules: colorRules.filter((cr) => cr.field_id !== fieldId),
      });
      showToast(t('toast.fieldDeleted'));
    } catch (err: any) {
      if (err?.status === 409) void loadTableBundle(activeTable.id);
      showToast(err?.message || t('errors.deleteField'));
    }
  }

  async function handleFreezeToField(count: number) {
    const nextFrozen = cfg.frozenCount === count ? 0 : count;
    await saveViewConfig({ frozenCount: nextFrozen });
    showToast(nextFrozen > 0 ? t('toast.columnsFrozen', { count: nextFrozen }) : t('toast.columnsUnfrozen'));
  }

  async function handleQuickRemindFieldChange(field: BaseField) {
    if (!activeTable) return;
    try {
      await api.createBaseAutomation(activeTable.id, {
        name: t('automation.fieldChangedName', { name: field.name }),
        enabled: true,
        trigger: { event: 'field_changed', field_id: field.id },
        action: {
          type: 'chat_message',
          channel_id: activeChannelId,
          template: t('automation.fieldChangedTemplate', {
            fieldName: field.name,
            tableName: activeTable.name,
            record_title: '{{record_title}}',
          }),
        },
      });
      const list = await api.getBaseAutomations(activeTable.id);
      setAutomations(list || []);
      showToast(t('toast.fieldReminderEnabled', { name: field.name }));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.enableFieldAutomation'));
    }
  }

  function handleResizeField(fieldId: string, newWidth: number) {
    if (!activeTable) return;
    const nextFields = activeTable.fields.map((f) => (f.id === fieldId ? { ...f, width: newWidth } : f));
    const expectedVersion = activeTable.version;
    setActiveTable({ ...activeTable, fields: nextFields });
    if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
    const tid = activeTable.id;
    resizeTimerRef.current = window.setTimeout(async () => {
      try {
        const updatedTable = await api.patchBaseTable(tid, {
          fields: nextFields,
          expected_version: expectedVersion,
        });
        if (updatedTable) {
          setActiveTable((cur) => (cur?.id === updatedTable.id ? updatedTable : cur));
        }
      } catch (err: any) {
        if (err?.status === 409) void loadTableBundle(tid);
        showToast(err?.message || t('errors.saveColumnWidth'));
      }
    }, 350);
  }

  async function handleCreateTable(e: React.FormEvent) {
    e.preventDefault();
    if (!newTableName.trim()) return;
    try {
      const created = await api.createBaseTable({ name: newTableName.trim() });
      setTables((prev) => [...prev, created]);
      setSelectedTableId(created.id);
      setNewTableName('');
      setAddTableOpen(false);
      setMobileListOpen(false);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.createTable'));
    }
  }

  async function handleShareTableToChat() {
    if (!activeTable) return;
    try {
      await api.sendMessage(activeChannelId, {
        content: t('shareChat.summaryMessage', {
          tableName: activeTable.name,
          recordCount: serverPaging ? recordTotal : records.length,
          fieldCount: fields.length,
        }),
      });
      showToast(t('toast.sharedToChat'));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.shareToChat'));
    }
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeTable) return;
    try {
      await api.createBaseRecord(activeTable.id, formValues);
      await reloadRecords();
      setFormValues({});
      showToast(t('toast.formSubmitted'));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.submitForm'));
    }
  }

  const sidebarContent = (
    <div className="flex flex-col h-full p-2.5 gap-2.5 overflow-y-auto">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>
          EkoBase ({tables.length})
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setAddTableOpen(true)}
            data-testid="new-base-table-btn"
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
            title={t('sidebar.createTableTitle')}
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            className="hidden md:inline-flex p-1 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title={t('sidebar.collapseTitle')}
          >
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={() => setMobileListOpen(false)} className="md:hidden p-1 rounded cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg" style={{ background: 'var(--bg-subtle)' }}>
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <input
          value={tableSearch}
          onChange={(e) => setTableSearch(e.target.value)}
          placeholder={t('sidebar.searchPlaceholder')}
          className="flex-1 bg-transparent outline-none text-xs min-w-0"
        />
      </div>

      <div className="space-y-0.5">
        {visibleTables.map((tb) => {
          const active = tb.id === selectedTableId;
          return (
            <button
              key={tb.id}
              type="button"
              onClick={() => {
                setSelectedTableId(tb.id);
                setMobileListOpen(false);
              }}
              data-testid={`base-table-${tb.id}`}
              className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center gap-2 cursor-pointer transition text-[13px] ${
                active ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Table2 className="w-4 h-4 shrink-0" />
              <span className="truncate flex-1">{tb.name}</span>
              <span className="text-[10.5px] font-num shrink-0" style={{ color: 'var(--text-muted)' }}>
                {tb.id === activeTable?.id ? (serverPaging ? recordTotal : records.length) : tb.record_count ?? 0}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const viewIcon = (t: BaseViewItem['view_type']) => {
    if (t === 'kanban') return <Columns3 className="w-3.5 h-3.5" />;
    if (t === 'gallery') return <LayoutGrid className="w-3.5 h-3.5" />;
    if (t === 'calendar') return <CalendarDays className="w-3.5 h-3.5" />;
    if (t === 'gantt') return <GanttChart className="w-3.5 h-3.5" />;
    if (t === 'form') return <ClipboardList className="w-3.5 h-3.5" />;
    if (t === 'dashboard') return <BarChart3 className="w-3.5 h-3.5" />;
    return <Table2 className="w-3.5 h-3.5" />;
  };

  return (
    <div className="h-full flex flex-col overflow-hidden relative" style={{ background: 'var(--bg-canvas)' }}>
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-6 z-50 px-3.5 py-2 rounded-lg bg-[#1F2329] text-white text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* Top 48px Breadcrumb Bar matching Image 4 */}
      <header
        className="h-12 shrink-0 px-3 sm:px-4 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}
      >
        <div className="flex items-center gap-2 min-w-0 text-xs">
          <button
            type="button"
            onClick={() => setMobileListOpen(true)}
            className="md:hidden p-1.5 rounded-lg border cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              className="hidden md:inline-flex p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              title={t('sidebar.expandTitle')}
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          )}
          <span className="hidden lg:inline truncate max-w-[130px]" style={{ color: 'var(--text-muted)' }}>
            {organization?.name || 'Eko Tech Agency'}
          </span>
          <span className="hidden lg:inline" style={{ color: 'var(--text-muted)' }}>›</span>
          <span className="hidden sm:inline font-semibold text-[#0B1F5C]">EkoBase</span>
          <span className="hidden sm:inline" style={{ color: 'var(--text-muted)' }}>›</span>
          <span className="font-bold truncate max-w-[180px] sm:max-w-[260px]" style={{ color: 'var(--text-primary)' }}>
            {activeTable?.name || 'EkoBase'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeTable && (
            <BaseAccessButton
              tableId={activeTable.id}
              tableName={activeTable.name}
              users={users}
              myAccess={activeTable.my_access}
              onSaved={() => void loadTableBundle(activeTable.id)}
            />
          )}
          <button
            type="button"
            onClick={handleShareTableToChat}
            className="studio-btn-primary rounded-lg px-2.5 sm:px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('header.share')}</span>
          </button>

          <button
            type="button"
            data-testid="base-automation-btn"
            onClick={() => setAutoDrawerOpen(true)}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Bot className="w-3.5 h-3.5 text-[#0052FF]" />
            <span className="hidden sm:inline">{t('header.automations')}</span>
            {automations.filter((a) => a.enabled).length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#0052FF] text-white text-[10px] font-num">
                {automations.filter((a) => a.enabled).length}
              </span>
            )}
          </button>

          {activeTable && (
            <>
              {baseRemotePeers.length > 0 && (
                <div data-testid="base-collab-peers" className="hidden sm:flex items-center -space-x-1.5 mr-1">
                  {baseRemotePeers.slice(0, 4).map((p) => (
                    <span
                      key={p.peerId}
                      title={`${p.name}${p.activeLabel ? ` · ${p.activeLabel}` : ''}`}
                      className="w-6 h-6 rounded-full border-2 border-white text-[10px] font-bold text-white flex items-center justify-center shadow-sm"
                      style={{ background: p.color }}
                    >
                      {p.name.slice(0, 2).toUpperCase()}
                    </span>
                  ))}
                </div>
              )}
              <input
                ref={baseCsvInputRef}
                type="file"
                accept=".csv,text/csv"
                data-testid="base-import-csv-input"
                className="hidden"
                onChange={handleImportCsvFile}
              />
              {activeTable.my_access !== 'view' && (
                <button
                  type="button"
                  data-testid="base-import-csv-btn"
                  onClick={() => baseCsvInputRef.current?.click()}
                  className="hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border text-xs font-semibold items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                  title={t('header.importCsvTitle')}
                >
                  <Upload className="w-3.5 h-3.5" /> {t('header.importCsv')}
                </button>
              )}
              <button
                type="button"
                onClick={() => api.downloadBaseCsv(activeTable.id)}
                className="hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border text-xs font-semibold items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
                title={t('header.exportCsvTitle')}
              >
                <Download className="w-3.5 h-3.5" /> CSV
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main 2-Pane Split Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {!sidebarCollapsed && (
          <aside className="hidden md:flex w-[220px] shrink-0 flex-col border-r" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}>
            {sidebarContent}
          </aside>
        )}

        {mobileListOpen && (
          <div className="fixed inset-0 z-50 md:hidden flex bg-[#0B101D]/45" onClick={() => setMobileListOpen(false)}>
            <div onClick={(e) => e.stopPropagation()} className="w-64 h-full border-r" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}>
              {sidebarContent}
            </div>
          </div>
        )}

        <section className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {activeTable ? (
            <>
              {/* View Tabs Bar (Image 4: Tất cả | Chờ kiểm tra | +) */}
              <div
                className="px-3 sm:px-4 pt-2 border-b flex items-center gap-1 overflow-x-auto no-scrollbar shrink-0"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
              >
                {views.map((vw) => {
                  const active = vw.id === activeView.id;
                  return (
                    <div
                      key={vw.id}
                      className={`group flex items-center rounded-t-lg border-b-2 shrink-0 transition ${
                        active ? 'border-[#0052FF] bg-[var(--bg-canvas)]' : 'border-transparent hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`base-view-tab-${vw.id}`}
                        onClick={() => {
                          setActiveViewId(vw.id);
                          setToolPopover(null);
                        }}
                        className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                          active ? 'text-[#0052FF] font-semibold' : ''
                        }`}
                      >
                        {viewIcon(vw.view_type)}
                        <span>{vw.name}</span>
                      </button>
                      {active && views.length > 1 && vw.id !== 'fallback' && activeTable.my_access !== 'view' && (
                        <button
                          type="button"
                          data-testid={`base-delete-view-${vw.id}`}
                          title={t('views.deleteViewTitle')}
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await api.deleteBaseView(vw.id);
                              const remaining = views.filter((v) => v.id !== vw.id);
                              setViews(remaining);
                              if (remaining[0]) setActiveViewId(remaining[0].id);
                              showToast(t('toast.viewDeleted', { name: vw.name }));
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.saveCell'));
                            }
                          }}
                          className="pr-2 pl-0.5 py-1 text-[11px] opacity-60 hover:opacity-100 text-[#DC2626] cursor-pointer"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}

                {activeTable.my_access !== 'view' && (
                  <div className="relative">
                    <button
                      type="button"
                      data-testid="base-add-view-btn"
                      onClick={() => setToolPopover(toolPopover === 'addView' ? null : 'addView')}
                      className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                      title={t('views.addViewTitle')}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Crisp 1-Row Icon-First Enterprise Toolbar matching Image 1–4 */}
              <div
                className="px-3 sm:px-4 h-10 border-b flex items-center justify-between gap-2 text-xs relative shrink-0"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
              >
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
                  {activeTable.my_access !== 'view' && (
                    <>
                      <button
                        type="button"
                        data-testid="base-add-record-btn"
                        onClick={handleAddRecord}
                        className="px-2.5 py-1 rounded-md text-[#0052FF] hover:bg-[var(--accent-soft)] font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t('toolbar.addRecord')}</span>
                      </button>

                      <button
                        type="button"
                        data-testid="base-add-field-btn"
                        onClick={(e) => {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          setToolPopover(null);
                          setFieldConfigModal({
                            mode: 'create',
                            anchorRect: {
                              left: rect.left,
                              top: rect.top,
                              bottom: rect.bottom,
                              right: rect.right,
                            },
                          });
                        }}
                        title={t('toolbar.addFieldTitle')}
                        className="px-2 py-1 rounded-md text-[#0052FF] hover:bg-[var(--accent-soft)] font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">{t('toolbar.addField')}</span>
                      </button>
                    </>
                  )}

                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="px-2 py-1 rounded-md bg-rose-50 text-rose-600 hover:bg-rose-100 font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{t('toolbar.deleteSelected', { count: selectedIds.length })}</span>
                    </button>
                  )}

                  <span className="h-3.5 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                  <button
                    type="button"
                    onClick={() => setToolPopover(toolPopover === 'fields' ? null : 'fields')}
                    title={t('toolbar.fieldsTitle', { visible: visibleFields.length, total: fields.length })}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 shrink-0 cursor-pointer ${
                      hiddenFields.length > 0 ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">{t('toolbar.fields', { visible: visibleFields.length, total: fields.length })}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="base-filter-btn"
                    onClick={() => setToolPopover(toolPopover === 'filter' ? null : 'filter')}
                    title={t('toolbar.filterTitle')}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 shrink-0 cursor-pointer ${
                      filters.length > 0 ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">{t('toolbar.filter')}</span>
                    {filters.length > 0 && <span className="text-[11px] font-semibold">({filters.length})</span>}
                  </button>

                  <button
                    type="button"
                    data-testid="base-group-btn"
                    onClick={() => setToolPopover(toolPopover === 'group' ? null : 'group')}
                    title={t('toolbar.groupTitle')}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 shrink-0 cursor-pointer ${
                      cfg.groupBy ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Group className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">{t('toolbar.group')}</span>
                    {cfg.groupBy && <span className="text-[11px] font-semibold">(1)</span>}
                  </button>

                  <button
                    type="button"
                    data-testid="base-sort-btn"
                    onClick={() => setToolPopover(toolPopover === 'sort' ? null : 'sort')}
                    title={t('toolbar.sortTitle')}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 shrink-0 cursor-pointer ${
                      sorts.length > 0 ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">{t('toolbar.sort')}</span>
                    {sorts.length > 0 && <span className="text-[11px] font-semibold">(1)</span>}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = rowHeight === 'medium' ? 'tall' : rowHeight === 'tall' ? 'compact' : 'medium';
                      saveViewConfig({ rowHeight: next });
                    }}
                    className="px-2 py-1 rounded-md flex items-center gap-1 hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                    title={t('toolbar.rowHeightTitle')}
                  >
                    <span className="font-semibold text-[11px] px-1 py-0.2 rounded bg-slate-100 text-slate-600">
                      {rowHeight === 'compact'
                        ? t('toolbar.rowHeightCompact')
                        : rowHeight === 'tall'
                          ? t('toolbar.rowHeightTall')
                          : t('toolbar.rowHeightMedium')}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="base-color-btn"
                    onClick={() => setToolPopover(toolPopover === 'color' ? null : 'color')}
                    title={t('toolbar.colorTitle')}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 shrink-0 cursor-pointer ${
                      colorRules.length > 0 ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <PaintBucket className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">{t('toolbar.color')}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={undoStack.length === 0}
                    onClick={handleUndo}
                    className="p-1.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
                    title={t('toolbar.undoTitle')}
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={redoStack.length === 0}
                    onClick={handleRedo}
                    className="p-1.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
                    title={t('toolbar.redoTitle')}
                  >
                    <Redo2 className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    data-testid="base-trash-btn"
                    onClick={openTrashDrawer}
                    className="p-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer text-[var(--text-secondary)]"
                    title={t('toolbar.trashTitle')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>

                  <div className="flex items-center gap-1 px-2 py-1 rounded-lg" style={{ background: 'var(--bg-subtle)' }}>
                    <Search className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t('toolbar.searchRecordsPlaceholder')}
                      className="bg-transparent outline-none text-xs w-20 sm:w-28"
                    />
                  </div>
                </div>

                {/* Toolbar Popovers */}
                {toolPopover && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setToolPopover(null)} />
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="studio-popover fixed sm:absolute left-3 right-3 sm:right-auto sm:left-4 top-28 sm:top-10 z-40 w-auto sm:w-80 max-w-[calc(100vw-24px)] rounded-xl p-3.5 space-y-2.5 text-xs"
                    >
                      {toolPopover === 'fields' && (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold">{t('fieldsPopover.title')}</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                setToolPopover(null);
                                setFieldConfigModal({
                                  mode: 'create',
                                  anchorRect: {
                                    left: rect.left,
                                    top: rect.top,
                                    bottom: rect.bottom,
                                    right: rect.right,
                                  },
                                });
                              }}
                              className="text-[#0052FF] font-semibold hover:underline flex items-center gap-0.5 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" /> {t('fieldsPopover.addNew')}
                            </button>
                          </div>
                          <div className="space-y-1 max-h-56 overflow-y-auto">
                            {fields.map((f, idx) => {
                              const visible = !hiddenFields.includes(f.id);
                              return (
                                <label key={f.id} className="flex items-center justify-between px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
                                  <span>{f.name}</span>
                                  <input
                                    type="checkbox"
                                    disabled={idx === 0}
                                    checked={visible}
                                    onChange={() => {
                                      const next = visible ? [...hiddenFields, f.id] : hiddenFields.filter((id) => id !== f.id);
                                      saveViewConfig({ hiddenFields: next });
                                    }}
                                    className="accent-[#0052FF]"
                                  />
                                </label>
                              );
                            })}
                          </div>
                        </>
                      )}

                      {toolPopover === 'filter' && (
                        <>
                          <div className="flex items-center justify-between">
                            <span className="font-bold">{t('filterPopover.title')}</span>
                            <button
                              type="button"
                              onClick={() =>
                                saveViewConfig({
                                  filters: [...filters, { id: `flt-${Date.now().toString(36)}`, field_id: fields[0]?.id || '', op: 'contains', value: '' }],
                                })
                              }
                              className="text-[#0052FF] font-semibold cursor-pointer"
                            >
                              {t('filterPopover.addCondition')}
                            </button>
                          </div>
                          {filters.length === 0 ? (
                            <div style={{ color: 'var(--text-muted)' }}>{t('filterPopover.empty')}</div>
                          ) : (
                            <div className="space-y-2">
                              {filters.map((flt) => (
                                <div key={flt.id} className="flex items-center gap-1">
                                  <select
                                    value={flt.field_id}
                                    onChange={(e) => saveViewConfig({ filters: filters.map((x) => (x.id === flt.id ? { ...x, field_id: e.target.value } : x)) })}
                                    className="studio-input rounded px-1.5 py-1 text-[11px] w-24"
                                  >
                                    {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                                  </select>
                                  <select
                                    value={flt.op}
                                    onChange={(e) => saveViewConfig({ filters: filters.map((x) => (x.id === flt.id ? { ...x, op: e.target.value as any } : x)) })}
                                    className="studio-input rounded px-1.5 py-1 text-[11px] w-20"
                                  >
                                    <option value="contains">{t('filterPopover.ops.contains')}</option>
                                    <option value="equals">{t('filterPopover.ops.equals')}</option>
                                    <option value="not_equals">{t('filterPopover.ops.not_equals')}</option>
                                    <option value="is_empty">{t('filterPopover.ops.is_empty')}</option>
                                  </select>
                                  <input
                                    value={flt.value}
                                    onChange={(e) => saveViewConfig({ filters: filters.map((x) => (x.id === flt.id ? { ...x, value: e.target.value } : x)) })}
                                    placeholder={t('filterPopover.valuePlaceholder')}
                                    className="studio-input rounded px-2 py-1 text-[11px] flex-1 min-w-0"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => saveViewConfig({ filters: filters.filter((x) => x.id !== flt.id) })}
                                    className="p-1 text-[#DC2626] cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}

                      {toolPopover === 'group' && (
                        <>
                          <div className="font-bold">{t('groupPopover.title')}</div>
                          <select
                            data-testid="base-group-select"
                            value={cfg.groupBy || ''}
                            onChange={(e) => {
                              saveViewConfig({ groupBy: e.target.value || undefined });
                              setToolPopover(null);
                            }}
                            className="studio-input w-full rounded-lg px-2.5 py-1.5"
                          >
                            <option value="">{t('groupPopover.none')}</option>
                            {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                          </select>
                        </>
                      )}

                      {toolPopover === 'sort' && (
                        <>
                          <div className="font-bold">{t('sortPopover.title')}</div>
                          <div className="flex gap-2">
                            <select
                              value={sorts[0]?.field_id || ''}
                              onChange={(e) => {
                                const fid = e.target.value;
                                saveViewConfig({ sorts: fid ? [{ field_id: fid, dir: sorts[0]?.dir || 'asc' }] : [] });
                              }}
                              className="studio-input flex-1 rounded-lg px-2 py-1.5"
                            >
                              <option value="">{t('sortPopover.default')}</option>
                              {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                            </select>
                            <select
                              value={sorts[0]?.dir || 'asc'}
                              onChange={(e) => {
                                if (!sorts[0]?.field_id) return;
                                saveViewConfig({ sorts: [{ field_id: sorts[0].field_id, dir: e.target.value as 'asc' | 'desc' }] });
                              }}
                              className="studio-input rounded-lg px-2 py-1.5"
                            >
                              <option value="asc">{t('sortPopover.asc')}</option>
                              <option value="desc">{t('sortPopover.desc')}</option>
                            </select>
                          </div>
                        </>
                      )}

                      {toolPopover === 'color' && (
                        <>
                          <div className="flex items-center justify-between">
                            <span className="font-bold">{t('colorRules.title')}</span>
                            <button
                              type="button"
                              onClick={() =>
                                saveViewConfig({
                                  colorRules: [...colorRules, { id: `clr-${Date.now().toString(36)}`, field_id: fields[1]?.id || fields[0]?.id || '', equals: '', bg: ROW_COLOR_PRESETS[0].value }],
                                })
                              }
                              className="text-[#0052FF] font-semibold cursor-pointer"
                            >
                              {t('colorRules.addRule')}
                            </button>
                          </div>
                          {colorRules.map((cr) => (
                            <div key={cr.id} className="flex items-center gap-1">
                              <select
                                value={cr.field_id}
                                onChange={(e) => saveViewConfig({ colorRules: colorRules.map((x) => (x.id === cr.id ? { ...x, field_id: e.target.value } : x)) })}
                                className="studio-input rounded px-1.5 py-1 text-[11px] w-24"
                              >
                                {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                              </select>
                              <input
                                value={cr.equals}
                                onChange={(e) => saveViewConfig({ colorRules: colorRules.map((x) => (x.id === cr.id ? { ...x, equals: e.target.value } : x)) })}
                                placeholder={t('colorRules.valuePlaceholder')}
                                className="studio-input rounded px-2 py-1 text-[11px] flex-1 min-w-0"
                              />
                              <select
                                value={cr.bg}
                                onChange={(e) => saveViewConfig({ colorRules: colorRules.map((x) => (x.id === cr.id ? { ...x, bg: e.target.value } : x)) })}
                                className="studio-input rounded px-1 py-1 text-[11px]"
                              >
                                {ROW_COLOR_PRESETS.map((p) => (
                                  <option key={p.key} value={p.value}>
                                    {p.key === 'lightBlue'
                                      ? t('colorRules.presets.lightBlue')
                                      : p.key === 'lightGreen'
                                        ? t('colorRules.presets.lightGreen')
                                        : p.key === 'lightAmber'
                                          ? t('colorRules.presets.lightAmber')
                                          : t('colorRules.presets.lightRose')}
                                  </option>
                                ))}
                              </select>
                              <button type="button" onClick={() => saveViewConfig({ colorRules: colorRules.filter((x) => x.id !== cr.id) })} className="p-1 text-[#DC2626] cursor-pointer">
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </>
                      )}

                      {toolPopover === 'addView' && (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!newViewName.trim()) return;
                            const created = await api.createBaseView(activeTable.id, { name: newViewName.trim(), view_type: newViewType });
                            setViews((prev) => [...prev, created]);
                            setActiveViewId(created.id);
                            setNewViewName('');
                            setToolPopover(null);
                          }}
                          className="space-y-2.5"
                        >
                          <div className="font-bold">{t('views.createTitle')}</div>
                          <input required value={newViewName} onChange={(e) => setNewViewName(e.target.value)} placeholder={t('views.namePlaceholder')} className="studio-input w-full rounded-lg px-2.5 py-1.5" />
                          <select value={newViewType} onChange={(e) => setNewViewType(e.target.value as any)} className="studio-input w-full rounded-lg px-2.5 py-1.5">
                            <option value="grid">{t('views.types.grid')}</option>
                            <option value="kanban">{t('views.types.kanban')}</option>
                            <option value="gallery">{t('views.types.gallery')}</option>
                            <option value="calendar">{t('views.types.calendar')}</option>
                            <option value="gantt">{t('views.types.gantt')}</option>
                            <option value="form">{t('views.types.form')}</option>
                            <option value="dashboard">{t('views.types.dashboard')}</option>
                          </select>
                          <button type="submit" className="studio-btn-primary w-full py-1.5 rounded-lg cursor-pointer">{t('views.createBtn')}</button>
                        </form>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Active View Content */}
              <div className="flex-1 overflow-auto flex flex-col">
                {activeView.view_type === 'grid' && (
                  <BaseGridTable
                    fields={fields}
                    visibleFields={visibleFields}
                    records={processedRecords}
                    groupedRecords={groupedRecords}
                    viewConfig={cfg}
                    users={users}
                    selectedIds={selectedIds}
                    rowBgClass={rowBgClass}
                    getUser={(id) => getUser(id) || undefined}
                    linkedRecordsByTable={linkedRecordsByTable}
                    remotePeers={baseRemotePeers}
                    onFocusRecord={(rec) => setBaseCursor(rec.id, String(Object.values(rec.values || {})[0] || rec.id).slice(0, 28))}
                    onToggleSelect={(id) =>
                      setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                    }
                    onToggleSelectAll={() =>
                      setSelectedIds((prev) =>
                        prev.length === processedRecords.length ? [] : processedRecords.map((r) => r.id),
                      )
                    }
                    onCellChange={(rid, fid, val) => updateFieldVal(rid, fid, val)}
                    onDeleteRecord={handleDeleteRecord}
                    onOpenRecordDrawer={(rec) => setDrawerRecordId(rec.id)}
                    onAddRecordInline={handleAddRecord}
                    onOpenAddField={(rect, insertIndex) =>
                      setFieldConfigModal({
                        mode: 'create',
                        insertIndex,
                        anchorRect: {
                          left: rect.left,
                          top: rect.top,
                          bottom: rect.bottom,
                          right: rect.right,
                        },
                      })
                    }
                    onEditField={(field, rect, focusDescription) =>
                      setFieldConfigModal({
                        mode: 'edit',
                        field,
                        focusDescription,
                        anchorRect: {
                          left: rect.left,
                          top: rect.top,
                          bottom: rect.bottom,
                          right: rect.right,
                        },
                      })
                    }
                    onDuplicateField={handleDuplicateField}
                    onHideField={handleHideField}
                    onDeleteField={handleDeleteField}
                    onFreezeToField={handleFreezeToField}
                    onSortField={(fieldId, dir) => saveViewConfig({ sorts: [{ field_id: fieldId, dir }] })}
                    onGroupByField={(fieldId) =>
                      saveViewConfig({ groupBy: cfg.groupBy === fieldId ? undefined : fieldId })
                    }
                    onFilterByField={(fieldId) => {
                      if (!filters.some((flt) => flt.field_id === fieldId)) {
                        saveViewConfig({
                          filters: [
                            ...filters,
                            { id: `flt-${Date.now().toString(36)}`, field_id: fieldId, op: 'contains', value: '' },
                          ],
                        });
                      }
                      setToolPopover('filter');
                    }}
                    onOpenColorRuleForField={(fieldId) => {
                      if (!colorRules.some((cr) => cr.field_id === fieldId)) {
                        saveViewConfig({
                          colorRules: [
                            ...colorRules,
                            {
                              id: `clr-${Date.now().toString(36)}`,
                              field_id: fieldId,
                              equals: '',
                              bg: ROW_COLOR_PRESETS[0].value,
                            },
                          ],
                        });
                      }
                      setToolPopover('color');
                    }}
                    onQuickRemindFieldChange={handleQuickRemindFieldChange}
                    onResizeField={handleResizeField}
                    colorRules={colorRules}
                  />
                )}

                {activeView.view_type === 'kanban' && (
                  <div className="p-4 flex gap-3 overflow-x-auto h-full">
                    {!kanbanField ? (
                      <div className="text-xs p-4" style={{ color: 'var(--text-muted)' }}>
                        {t('kanban.missingSingleSelect')}
                      </div>
                    ) : (
                      (kanbanField.options || []).map((opt) => {
                        const colRows = processedRecords.filter((r) => String(r.values[kanbanField.id] || '') === opt);
                        return (
                          <div
                            key={opt}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={() => {
                              if (draggedRecId) {
                                updateFieldVal(draggedRecId, kanbanField.id, opt);
                                setDraggedRecId(null);
                              }
                            }}
                            className="w-72 shrink-0 rounded-xl border p-3 flex flex-col gap-2 max-h-full"
                            style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="flex items-center justify-between">
                              <span className={`px-2 py-0.5 rounded text-xs font-bold ${optionBadgeClass(opt, kanbanField.options)}`}>{opt}</span>
                              <span className="text-xs font-num font-semibold" style={{ color: 'var(--text-muted)' }}>{colRows.length}</span>
                            </div>
                            <div className="space-y-2 overflow-y-auto flex-1">
                              {colRows.map((rec) => (
                                <div
                                  key={rec.id}
                                  draggable
                                  onDragStart={() => setDraggedRecId(rec.id)}
                                  onClick={() => setDrawerRecordId(rec.id)}
                                  className="rounded-xl border p-3 space-y-1.5 cursor-pointer hover:border-[#0052FF] transition"
                                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                                >
                                  <div className="text-xs font-bold">{rec.values[fields[0]?.id] || t('records.fallbackName')}</div>
                                  <div className="space-y-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    {visibleFields.slice(1, 4).map((f) => {
                                      if (f.id === kanbanField.id) return null;
                                      const v = rec.values[f.id];
                                      if (v === undefined || v === '') return null;
                                      return (
                                        <div key={f.id} className="truncate">
                                          <b>{f.name}:</b>{' '}
                                          {f.type === 'currency_vnd' ? formatVnd(Number(v) || 0) : f.type === 'person' ? getUser(v)?.name || '—' : String(v)}
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              ))}
                            </div>
                            <button
                              type="button"
                              data-testid={`base-kanban-add-${opt}`}
                              onClick={async () => {
                                const defaults: Record<string, any> = {};
                                fields.forEach((f, idx) => {
                                  if (f.id === kanbanField.id) {
                                    defaults[f.id] = opt;
                                  } else if (f.defaultValue !== undefined) {
                                    defaults[f.id] = f.defaultValue;
                                  } else if (idx === 0) {
                                    defaults[f.id] = t('records.defaultTitle');
                                  } else if (f.type === 'single_select' && f.options?.[0]) {
                                    defaults[f.id] = f.options[0];
                                  } else if (f.type === 'checkbox') {
                                    defaults[f.id] = false;
                                  } else if (f.type === 'currency_vnd' || f.type === 'number' || f.type === 'progress') {
                                    defaults[f.id] = 0;
                                  }
                                });
                                const rec = await api.createBaseRecord(activeTable.id, defaults);
                                setRecords((prev) => [...prev, rec]);
                                setDrawerRecordId(rec.id);
                              }}
                              className="w-full py-1.5 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer transition"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Plus className="w-3.5 h-3.5" /> {t('kanban.addRecord')}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {activeView.view_type === 'gallery' && (
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {processedRecords.map((rec) => (
                      <div
                        key={rec.id}
                        onClick={() => setDrawerRecordId(rec.id)}
                        className="rounded-xl border p-4 space-y-2 cursor-pointer hover:border-[#0052FF] transition"
                        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="text-sm font-bold">{rec.values[fields[0]?.id] || t('records.fallbackName')}</div>
                        <div className="space-y-1 text-xs">
                          {visibleFields.slice(1).map((f) => {
                            const v = rec.values[f.id];
                            return (
                              <div key={f.id} className="flex justify-between gap-2">
                                <span style={{ color: 'var(--text-muted)' }}>{f.name}</span>
                                <span className="font-semibold truncate font-num">
                                  {f.type === 'currency_vnd'
                                    ? formatVnd(Number(v) || 0)
                                    : f.type === 'person'
                                    ? getUser(v)?.name || '—'
                                    : f.type === 'rating'
                                    ? '★'.repeat(Number(v || 0))
                                    : String(v ?? '—')}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {activeView.view_type === 'calendar' && (
                  <BaseCalendarView
                    fields={fields}
                    records={processedRecords}
                    onOpenRecord={(rec) => setDrawerRecordId(rec.id)}
                    onAddRecordWithDate={async (dfId, iso) => {
                      if (!activeTable) return;
                      try {
                        const created = await api.createBaseRecord(activeTable.id, {
                          [fields[0]?.id || 'f_title']: t('records.newCalendarEvent'),
                          [dfId]: iso,
                        });
                        setRecords((prev) => [...prev, created]);
                        setDrawerRecordId(created.id);
                      } catch (err: unknown) {
                        showToast(err instanceof Error ? err.message : t('errors.addRecord'));
                      }
                    }}
                  />
                )}

                {activeView.view_type === 'gantt' && (
                  <BaseGanttView
                    fields={fields}
                    records={processedRecords}
                    onOpenRecord={(rec) => setDrawerRecordId(rec.id)}
                  />
                )}

                {activeView.view_type === 'form' && (
                  <div className="p-4 sm:p-6 space-y-5">
                    <div className="max-w-lg mx-auto rounded-2xl border p-4 space-y-2.5" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold flex items-center gap-1.5">
                            <Link2 className="w-3.5 h-3.5 text-[#0052FF]" /> {t('publicForm.heading')}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={publicFormBusy}
                          data-testid="base-create-public-form-btn"
                          onClick={async () => {
                            if (!activeTable) return;
                            setPublicFormBusy(true);
                            try {
                              const created = await api.createBasePublicForm(activeTable.id, {
                                title: t('publicForm.defaultTitle', { tableName: activeTable.name }),
                                view_id: activeView.id,
                              });
                              setPublicForms((prev) => [created, ...prev]);
                              showToast(t('toast.publicFormCreated'));
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.createPublicForm'));
                            } finally {
                              setPublicFormBusy(false);
                            }
                          }}
                          className="studio-btn-primary rounded-lg px-3 py-1.5 text-[11px] shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          {t('publicForm.createLinkBtn')}
                        </button>
                      </div>
                      {publicForms.map((pf) => {
                        const shareLink = `${window.location.origin}/?public_form=${pf.token}`;
                        return (
                          <div key={pf.token} className="rounded-lg border p-2.5 flex items-center justify-between gap-2 text-[11px]" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold truncate">{pf.title}</div>
                              <div className="font-mono text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>{shareLink}</div>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const up = await api.patchBasePublicForm(pf.token, { enabled: !pf.enabled });
                                  setPublicForms((prev) => prev.map((x) => (x.token === pf.token ? up : x)));
                                } catch (err: unknown) {
                                  showToast(err instanceof Error ? err.message : t('errors.updatePublicForm'));
                                }
                              }}
                              className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer ${
                                pf.enabled ? 'bg-emerald-500/15 text-[#0E9F6E]' : 'bg-slate-500/15 text-[var(--text-muted)]'
                              }`}
                            >
                              {pf.enabled ? t('publicForm.enabled') : t('publicForm.disabled')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(shareLink).catch(() => { /* ignore clipboard denied */ });
                                showToast(t('toast.publicFormCopied'));
                              }}
                              className="px-2 py-1 rounded bg-[var(--accent-soft)] text-[#0052FF] font-semibold cursor-pointer"
                            >
                              {t('publicForm.copyLink')}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await api.deleteBasePublicForm(pf.token);
                                  setPublicForms((prev) => prev.filter((x) => x.token !== pf.token));
                                } catch (err: unknown) {
                                  showToast(err instanceof Error ? err.message : t('errors.deletePublicForm'));
                                }
                              }}
                              className="p-1 text-rose-500 cursor-pointer"
                              title={t('publicForm.deleteLinkTitle')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    <form onSubmit={handleFormSubmit} className="max-w-lg mx-auto rounded-2xl border p-6 space-y-3" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <h3 className="text-base font-bold">{t('publicForm.formTitle', { tableName: activeTable.name })}</h3>
                      {fields
                        .filter((f) => !['lookup', 'rollup', 'formula', 'auto_number', 'created_by', 'updated_by', 'created_at', 'updated_at'].includes(f.type))
                        .map((f) => (
                        <div key={f.id}>
                          <label className="block text-xs font-semibold mb-1">{f.name}</label>
                          {f.type === 'single_select' ? (
                            <select
                              value={formValues[f.id] || ''}
                              onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))}
                              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                            >
                              <option value="">{t('publicForm.selectPlaceholder')}</option>
                              {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                            </select>
                          ) : f.type === 'person' ? (
                            <select
                              value={formValues[f.id] || ''}
                              onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))}
                              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                            >
                              <option value="">{t('publicForm.selectUserPlaceholder')}</option>
                              {users.filter((u) => u.id !== 'u-ekobot').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </select>
                          ) : f.type === 'date' ? (
                            <input type="date" value={formValues[f.id] || ''} onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))} className="studio-input w-full rounded-lg px-3 py-2 text-xs" />
                          ) : f.type === 'number' || f.type === 'currency_vnd' ? (
                            <input type="number" value={formValues[f.id] ?? ''} onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: Number(e.target.value) }))} className="studio-input w-full rounded-lg px-3 py-2 text-xs" />
                          ) : (
                            <input value={formValues[f.id] || ''} onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))} className="studio-input w-full rounded-lg px-3 py-2 text-xs" />
                          )}
                        </div>
                      ))}
                      <button type="submit" className="studio-btn-primary rounded-lg px-4 py-2 text-xs cursor-pointer">
                        {t('publicForm.submitBtn')}
                      </button>
                    </form>
                  </div>
                )}

                {activeView.view_type === 'dashboard' && (
                  <BaseDashboardView
                    tableId={activeTable.id}
                    tableName={activeTable.name}
                    fields={fields}
                    recordsCount={serverPaging ? recordTotal : records.length}
                  />
                )}
                {serverPaging && activeView.view_type !== 'dashboard' && activeView.view_type !== 'form' && (
                  <div
                    className="sticky bottom-0 flex items-center justify-between gap-3 px-4 py-2 border-t text-[12px]"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
                    data-testid="base-paging-bar"
                  >
                    <span style={{ color: 'var(--text-muted)' }}>
                      {t('paging.loaded', { loaded: records.length, total: recordTotal })}
                    </span>
                    {hasMoreRecords && (
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={() => void loadMoreRecords()}
                        data-testid="base-load-more"
                        className="px-3 py-1 rounded-lg font-semibold text-[#0052FF] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-60"
                      >
                        {loadingMore ? t('paging.loading') : t('paging.loadMore')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <BaseAutomationDrawer
                open={autoDrawerOpen}
                onClose={() => setAutoDrawerOpen(false)}
                tableId={activeTable.id}
                tableName={activeTable.name}
                fields={fields}
                channels={channels}
                automations={automations}
                onReload={async () => {
                  const list = await api.getBaseAutomations(activeTable.id);
                  setAutomations(list || []);
                }}
                onNotice={showToast}
              />
            </>
          ) : null}
        </section>
      </div>

      {/* Dual-Pane 22-Type Field Configurator */}
      {fieldConfigModal && activeTable && (
        <FieldConfigPopover
          key={`${fieldConfigModal.mode}-${fieldConfigModal.field?.id ?? fieldConfigModal.insertIndex ?? 'end'}`}
          mode={fieldConfigModal.mode}
          initialField={fieldConfigModal.field}
          anchorRect={fieldConfigModal.anchorRect}
          focusDescription={fieldConfigModal.focusDescription}
          baseTables={tables}
          currentTableId={activeTable.id}
          users={users}
          onClose={() => setFieldConfigModal(null)}
          onConfirm={handleConfirmFieldConfig}
        />
      )}

      {/* Slide-Over Record Detail Drawer */}
      {drawerRecordId && activeTable && (() => {
        const rec = records.find((r) => r.id === drawerRecordId);
        if (!rec) return null;
        const firstTitle = (fields[0] && rec.values[fields[0].id]) || t('drawer.defaultTitle');
        return (
          <div className="fixed inset-0 z-50 bg-[#0B101D]/45 flex justify-end" onClick={() => setDrawerRecordId(null)}>
            <div
              data-testid="record-detail-drawer"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg h-full border-l shadow-2xl flex flex-col overflow-hidden"
              style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
            >
              <div
                className="px-5 py-3.5 border-b flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {activeTable.name}
                  </div>
                  <h3 className="text-base font-bold truncate" style={{ color: 'var(--text-primary)' }}>{String(firstTitle)}</h3>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid="base-duplicate-record-btn"
                    onClick={() => handleDuplicateRecord(rec.id)}
                    className="px-2.5 py-1 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
                    title={t('drawer.duplicateTitle')}
                  >
                    <Copy className="w-3.5 h-3.5 text-[#0052FF]" />
                    <span>{t('drawer.duplicate')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerRecordId(null)}
                    className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                {fields.map((f) => {
                  const val = rec.values[f.id];
                  const isReadOnly =
                    f.type === 'lookup' ||
                    f.type === 'rollup' ||
                    f.type === 'formula' ||
                    f.type === 'auto_number' ||
                    f.type === 'created_by' ||
                    f.type === 'updated_by' ||
                    f.type === 'created_at' ||
                    f.type === 'updated_at';
                  return (
                    <div key={f.id} className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        <FieldTypeIcon type={f.type} className="w-3.5 h-3.5 opacity-70" />
                        <span>{f.name}</span>
                      </div>

                      {f.type === 'single_select' ? (
                        <div className="flex flex-wrap gap-1.5">
                          {(f.options || []).map((opt) => {
                            const pill = getPillStyle(opt);
                            const active = val === opt;
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => updateFieldVal(rec.id, f.id, active ? '' : opt)}
                                className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium border flex items-center gap-1 ${pill.bg} ${pill.text} ${pill.border} ${
                                  active ? 'ring-2 ring-[#0052FF]/50' : 'opacity-70 hover:opacity-100'
                                }`}
                              >
                                {active && <Check className="w-3 h-3" />}
                                <span>{opt}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : f.type === 'multi_select' ? (
                        <div className="flex flex-wrap gap-1.5">
                          {(f.options || []).map((opt) => {
                            const list: string[] = Array.isArray(val) ? val : [];
                            const active = list.includes(opt);
                            const pill = getPillStyle(opt);
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() =>
                                  updateFieldVal(
                                    rec.id,
                                    f.id,
                                    active ? list.filter((x) => x !== opt) : [...list, opt],
                                  )
                                }
                                className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium border flex items-center gap-1 ${pill.bg} ${pill.text} ${pill.border} ${
                                  active ? 'ring-2 ring-[#0052FF]/50' : 'opacity-70 hover:opacity-100'
                                }`}
                              >
                                {active && <Check className="w-3 h-3" />}
                                <span>{opt}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : f.type === 'person' ? (
                        <select
                          value={val || ''}
                          onChange={(e) => updateFieldVal(rec.id, f.id, e.target.value)}
                          className="studio-input w-full px-2.5 py-2 rounded-lg"
                        >
                          <option value="">{t('drawer.unassigned')}</option>
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      ) : f.type === 'checkbox' ? (
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => updateFieldVal(rec.id, f.id, e.target.checked)}
                            className="rounded border-slate-300 text-[#0052FF]"
                          />
                          <span>{val ? t('drawer.checked') : t('drawer.unchecked')}</span>
                        </label>
                      ) : f.type === 'rating' ? (
                        <div className="flex items-center gap-1">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <button
                              key={star}
                              type="button"
                              onClick={() => updateFieldVal(rec.id, f.id, Number(val) === star ? 0 : star)}
                            >
                              <Star className={`w-4 h-4 ${star <= Number(val || 0) ? 'fill-amber-400 text-amber-400' : 'text-slate-400/50'}`} />
                            </button>
                          ))}
                        </div>
                      ) : f.type === 'progress' ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Number(val) || 0}
                            onChange={(e) => updateFieldVal(rec.id, f.id, Number(e.target.value))}
                            className="flex-1 accent-[#0052FF]"
                          />
                          <span className="tabular-nums font-semibold w-9 text-right">{Number(val) || 0}%</span>
                        </div>
                      ) : f.type === 'currency_vnd' || f.type === 'number' ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            value={val ?? ''}
                            onChange={(e) =>
                              updateFieldVal(rec.id, f.id, e.target.value === '' ? null : Number(e.target.value))
                            }
                            className="studio-input flex-1 px-2.5 py-2 rounded-lg tabular-nums"
                          />
                          {f.type === 'currency_vnd' && val !== undefined && val !== null && val !== '' && (
                            <span className="tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>{formatVnd(Number(val))}</span>
                          )}
                        </div>
                      ) : f.type === 'date' ? (
                        <input
                          type="date"
                          value={typeof val === 'string' ? val.slice(0, 10) : ''}
                          onChange={(e) => updateFieldVal(rec.id, f.id, e.target.value)}
                          className="studio-input w-full px-2.5 py-2 rounded-lg"
                        />
                      ) : f.type === 'url' ? (
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={typeof val === 'object' && val ? val.url || '' : typeof val === 'string' ? val : ''}
                            onChange={(e) =>
                              updateFieldVal(rec.id, f.id, {
                                url: e.target.value,
                                text: typeof val === 'object' && val ? val.text || '' : '',
                              })
                            }
                            placeholder="https://..."
                            className="studio-input px-2.5 py-2 rounded-lg"
                          />
                          <input
                            type="text"
                            value={typeof val === 'object' && val ? val.text || '' : ''}
                            onChange={(e) =>
                              updateFieldVal(rec.id, f.id, {
                                url: typeof val === 'object' && val ? val.url || '' : typeof val === 'string' ? val : '',
                                text: e.target.value,
                              })
                            }
                            placeholder={t('drawer.urlTextPlaceholder')}
                            className="studio-input px-2.5 py-2 rounded-lg"
                          />
                        </div>
                      ) : isReadOnly ? (
                        <div
                          className="px-2.5 py-2 rounded-lg text-xs"
                          style={{ background: 'var(--bg-surface-2)', color: 'var(--text-muted)' }}
                        >
                          {f.type === 'created_at' || f.type === 'updated_at'
                            ? (() => {
                                const iso = f.type === 'created_at' ? val || rec.created_at : val || rec.updated_at || rec.created_at;
                                return iso ? `${formatDateShort(iso)} ${formatTimeShort(iso)}` : '—';
                              })()
                            : f.type === 'created_by' || f.type === 'updated_by'
                              ? (() => {
                                  const uid = String(val || (f.type === 'created_by' ? rec.created_by : rec.updated_by || rec.created_by) || '');
                                  return uid === 'public_form' ? t('publicForm.actorLabel') : getUser(uid)?.name || uid || '—';
                                })()
                              : f.type === 'formula' && (val === undefined || val === null) && f.config?.expression
                                ? String(evaluateBaseFormulaClient(f.config.expression, rec.values, fields) ?? '—')
                                : f.type === 'auto_number' && (val === undefined || val === null)
                                  ? String(rec.auto_number ?? '—')
                                  : String(val ?? '—')}
                        </div>
                      ) : (
                        <input
                          type="text"
                          value={val ?? ''}
                          onChange={(e) => updateFieldVal(rec.id, f.id, e.target.value)}
                          className="studio-input w-full px-2.5 py-2 rounded-lg"
                        />
                      )}
                    </div>
                  );
                })}

                {/* Record History */}
                <div className="pt-4 border-t space-y-2" style={{ borderColor: 'var(--border-hairline)' }}>
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    <History className="w-3.5 h-3.5" /> {t('drawer.historyTitle', { count: recordHistory.length })}
                  </div>
                  {historyLoading ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('drawer.historyLoading')}</div>
                  ) : recordHistory.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('drawer.historyEmpty')}</div>
                  ) : (
                    <div className="space-y-1.5">
                      {recordHistory.slice(0, 15).map((h) => (
                        <div key={h.id} className="rounded-lg border p-2 text-[11px] space-y-0.5" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--text-primary)]">{h.actor_name}</span>
                            <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {formatDateShort(h.created_at)} {formatTimeShort(h.created_at)}
                            </span>
                          </div>
                          <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                            {t('drawer.actionLabel', {
                              action:
                                h.action === 'create'
                                  ? t('drawer.actions.create')
                                  : h.action === 'update'
                                    ? t('drawer.actions.update')
                                    : h.action === 'duplicate'
                                      ? t('drawer.actions.duplicate')
                                      : h.action === 'trash'
                                        ? t('drawer.actions.trash')
                                        : h.action === 'restore'
                                          ? t('drawer.actions.restore')
                                          : h.action === 'public_form_submit'
                                            ? t('drawer.actions.public_form_submit')
                                            : h.action,
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div
                className="px-5 py-3 border-t flex items-center justify-between"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <button
                  type="button"
                  onClick={() => handleDeleteRecord(rec.id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-rose-500 hover:bg-rose-500/10 flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> {t('drawer.deleteRecord')}
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerRecordId(null)}
                  className="px-4 py-1.5 rounded-lg bg-[#0052FF] text-white text-xs font-medium cursor-pointer"
                >
                  {t('drawer.close')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Trash Drawer Modal */}
      {trashOpen && activeTable && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setTrashOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-2xl p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <Trash2 className="w-4 h-4 text-rose-500" /> {t('trash.title', { tableName: activeTable.name })}
              </h3>
              <div className="flex items-center gap-2">
                {trashedRecords.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.emptyBaseTrash(activeTable.id);
                        setTrashedRecords([]);
                        showToast(t('toast.trashEmptied'));
                      } catch (err: unknown) {
                        showToast(err instanceof Error ? err.message : t('errors.emptyTrash'));
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-rose-600 cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {t('trash.emptyBtn')}
                  </button>
                )}
                <button type="button" onClick={() => setTrashOpen(false)} className="p-1 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {trashLoading ? (
                <div className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>{t('trash.loading')}</div>
              ) : trashedRecords.length === 0 ? (
                <div className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>{t('trash.emptyState')}</div>
              ) : (
                trashedRecords.map((tr) => {
                  const title = (fields[0] && tr.values[fields[0].id]) || `#${tr.auto_number || tr.id.slice(0, 6)}`;
                  return (
                    <div key={tr.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{String(title)}</div>
                        <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          {t('trash.deletedAt', {
                            time: tr.deleted_at ? `${formatDateShort(tr.deleted_at)} ${formatTimeShort(tr.deleted_at)}` : '',
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.restoreBaseRecord(tr.id);
                              setTrashedRecords((prev) => prev.filter((x) => x.id !== tr.id));
                              await reloadRecords();
                              showToast(t('toast.recordRestored'));
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.restoreRecord'));
                            }
                          }}
                          className="px-2.5 py-1 rounded bg-[var(--accent-soft)] text-[#0052FF] font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" /> {t('trash.restoreBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteBaseRecord(tr.id, true);
                              setTrashedRecords((prev) => prev.filter((x) => x.id !== tr.id));
                              showToast(t('toast.recordPermanentlyDeleted'));
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.permanentDeleteRecord'));
                            }
                          }}
                          className="p-1 text-rose-500 cursor-pointer"
                          title={t('trash.permanentDeleteTitle')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Table Modal */}
      {addTableOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setAddTableOpen(false)}>
          <form onSubmit={handleCreateTable} onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold">{t('createTableModal.title')}</h3>
            <input required value={newTableName} onChange={(e) => setNewTableName(e.target.value)} placeholder={t('createTableModal.namePlaceholder')} className="studio-input w-full rounded-lg px-3 py-2 text-xs" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAddTableOpen(false)} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">{t('createTableModal.cancel')}</button>
              <button type="submit" className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs cursor-pointer">{t('createTableModal.submit')}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
