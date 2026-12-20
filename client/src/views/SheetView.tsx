import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownAZ,
  ArrowUpZA,
  BarChart3,
  Bold,
  Calendar,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronUp,
  ClipboardPaste,
  Columns,
  Copy,
  Download,
  Eraser,
  FileSpreadsheet,
  Filter,
  History,
  Italic,
  LayoutGrid,
  List,
  Lock,
  MessageSquare,
  Palette,
  PanelLeft,
  Percent,
  Plus,
  Printer,
  Redo2,
  RefreshCw,
  RotateCcw,
  Rows,
  Scissors,
  Search,
  Share2,
  Shield,
  SlidersHorizontal,
  Table2,
  Trash2,
  Underline,
  Undo2,
  Unlock,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { api, getServerBaseUrl } from '../api';
import {
  getEntityOutboxItem,
  hasPendingEntityOutbox,
  loadSheetCache,
  loadSheetsListCache,
  removeOutbox,
  saveSheetCache,
  saveSheetsListCache,
  upsertEntityOutboxItem,
  type OfflineOutboxItem,
} from '../utils/offlineStore';
import { formatDate, formatNumber, getIntlLocale } from '../utils/fmt';
import { useCollabRoom } from '../hooks/useCollabRoom';
import {
  buildMergeIndex,
  buildPrintableSheetHtml,
  findProtectionForCoord,
  findValidationForCoord,
  rangeOverlaps,
} from '../utils/sheetFormatting';
import {
  COLS,
  ROWS,
  colIndexToLetter,
  computeSheetSpills,
  deleteColAt,
  deleteRowAt,
  evaluateCell,
  formatCellDisplay,
  insertColAt,
  insertRowAt,
  isFormulaError,
  parseCellRef,
  parseCsvToCells,
  parseLocalizedNumber,
  shiftFormulaRefs,
  type SheetEvalOptions,
  type SheetLocale,
} from '../utils/sheetFormula';
import type {
  Department,
  Organization,
  SheetCell,
  SheetCellComment,
  SheetConditionalRule,
  SheetDataValidation,
  SheetMergeRange,
  SheetProtectedRange,
  SheetSnapshot,
  SheetTab,
  SpreadsheetDoc,
  User,
} from '../types';
import { SheetAccessButton } from '../components/SheetShareDialog';
import { SheetTrashPanel } from '../components/SheetTrashPanel';

interface SheetViewProps {
  spreadsheets: SpreadsheetDoc[];
  users?: User[];
  departments?: Department[];
  activeChannelId?: string;
  organization?: Organization | null;
}

const TEXT_COLORS = ['#1F2329', '#0052FF', '#0E9F6E', '#D97706', '#DC2626', '#7C3AED', '#4E5969', '#FFFFFF'];
const FILL_COLORS = ['#FFFFFF', '#F3F4F6', '#F5F8FE', '#ECFDF5', '#FFFBEB', '#FEF2F2', '#F5F3FF', '#E0F2FE'];

interface NormalizedRange {
  c1: number;
  c2: number;
  r1: number;
  r2: number;
  coords: string[];
  label: string;
}

function normalizeRange(anchorCoord: string, endCoord: string): NormalizedRange {
  const a = parseCellRef(anchorCoord) || { col: 0, row: 1 };
  const b = parseCellRef(endCoord) || a;
  const c1 = Math.min(a.col, b.col);
  const c2 = Math.max(a.col, b.col);
  const r1 = Math.min(a.row, b.row);
  const r2 = Math.max(a.row, b.row);
  const coords: string[] = [];
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      coords.push(`${COLS[c]}${r}`);
    }
  }
  const startStr = `${COLS[c1]}${r1}`;
  const endStr = `${COLS[c2]}${r2}`;
  return { c1, c2, r1, r2, coords, label: startStr === endStr ? startStr : `${startStr}:${endStr}` };
}

function isFormulaPointContext(draft: string): boolean {
  const trimmed = draft.trimStart();
  if (!trimmed.startsWith('=')) return false;
  return /[=+\-*/(,:\s]$/.test(draft) || trimmed === '=';
}

const ALL_ROW_NUMBERS = Array.from({ length: ROWS }, (_, idx) => idx + 1);

function matchesCondRule(rawVal: string | number, rule: SheetConditionalRule): boolean {
  const strVal = String(rawVal ?? '').trim();
  if (!strVal) return false;
  if (rule.op === 'contains') return strVal.toLowerCase().includes(rule.value.toLowerCase());
  const numCell = Number(String(rawVal).replace(/[,\s₫%]/g, ''));
  const numTarget = Number(rule.value);
  if (rule.op === 'gt') return Number.isFinite(numCell) && Number.isFinite(numTarget) && numCell > numTarget;
  if (rule.op === 'lt') return Number.isFinite(numCell) && Number.isFinite(numTarget) && numCell < numTarget;
  if (rule.op === 'eq') {
    if (Number.isFinite(numCell) && Number.isFinite(numTarget) && rule.value.trim() !== '') return numCell === numTarget;
    return strVal.toLowerCase() === rule.value.trim().toLowerCase();
  }
  return false;
}

export const SheetView: React.FC<SheetViewProps> = ({
  spreadsheets,
  users = [],
  departments = [],
  activeChannelId = 'ch-general',
  organization,
}) => {
  const { t } = useTranslation('sheets');
  const defaultTabs = useMemo<SheetTab[]>(
    () => [
      {
        id: 'tab-1',
        name: t('defaults.tabName'),
        cells: {
          A1: { v: t('defaults.itemHeader'), bold: true, bg: '#F3F2EE' },
          B1: { v: t('defaults.qtyHeader'), bold: true, bg: '#F3F2EE', align: 'right' },
          C1: { v: t('defaults.unitPriceHeader'), bold: true, bg: '#F3F2EE', align: 'right' },
          D1: { v: t('defaults.amountHeader'), bold: true, bg: '#F3F2EE', align: 'right' },
          A2: { v: t('defaults.sampleItem') },
          B2: { v: '10', align: 'right', fmt: 'number' },
          C2: { v: '150000', fmt: 'vnd', align: 'right' },
          D2: { v: '=B2*C2', fmt: 'vnd', align: 'right', bold: true },
          A3: { v: t('defaults.totalRow'), bold: true, bg: '#F5F8FE' },
          D3: { v: '=SUM(D2:D2)', fmt: 'vnd', align: 'right', bold: true, bg: '#F5F8FE', color: '#0052FF' },
        },
      },
    ],
    [t],
  );
  const fxPresets = useMemo(
    () => [
      { label: 'SUM', snippet: '=SUM(B2:B10)', desc: t('fx.presets.sum.desc') },
      { label: 'SUMIF', snippet: t('fx.presets.sumif.snippet'), desc: t('fx.presets.sumif.desc') },
      { label: 'SUMIFS', snippet: t('fx.presets.sumifs.snippet'), desc: t('fx.presets.sumifs.desc') },
      { label: 'COUNTIF', snippet: '=COUNTIF(B2:B10,">0")', desc: t('fx.presets.countif.desc') },
      { label: 'AVERAGE', snippet: '=AVERAGE(B2:B10)', desc: t('fx.presets.average.desc') },
      { label: 'COUNT', snippet: '=COUNT(B2:B10)', desc: t('fx.presets.count.desc') },
      { label: 'SUMPRODUCT', snippet: '=SUMPRODUCT(B2:B5,C2:C5)', desc: t('fx.presets.sumproduct.desc') },
      { label: 'IF', snippet: t('fx.presets.if.snippet'), desc: t('fx.presets.if.desc') },
      { label: 'IFERROR', snippet: '=IFERROR(B2/C2,0)', desc: t('fx.presets.iferror.desc') },
      { label: 'ROUND', snippet: '=ROUND(B2/3, 2)', desc: t('fx.presets.round.desc') },
      { label: 'VLOOKUP', snippet: '=VLOOKUP(A2,A1:D10,3,FALSE)', desc: t('fx.presets.vlookup.desc') },
      { label: 'XLOOKUP', snippet: '=XLOOKUP(A2,A1:A10,C1:C10,"")', desc: t('fx.presets.xlookup.desc') },
      { label: 'INDEX/MATCH', snippet: '=INDEX(C2:C10,MATCH(A2,A2:A10,0))', desc: t('fx.presets.indexMatch.desc') },
      { label: 'TEXTJOIN', snippet: '=TEXTJOIN(", ",TRUE,A2:A5)', desc: t('fx.presets.textjoin.desc') },
      { label: 'UNIQUE', snippet: '=UNIQUE(A2:A10)', desc: t('fx.presets.unique.desc') },
      { label: 'FILTER', snippet: '=FILTER(A2:C10,C2:C10>0)', desc: t('fx.presets.filter.desc') },
      { label: 'SORT', snippet: '=SORT(A2:C10,2,-1)', desc: t('fx.presets.sort.desc') },
      { label: 'TODAY', snippet: '=TODAY()', desc: t('fx.presets.today.desc') },
      { label: 'EOMONTH', snippet: '=EOMONTH(TODAY(),0)', desc: t('fx.presets.eomonth.desc') },
      { label: 'NETWORKDAYS', snippet: '=NETWORKDAYS(A2,B2)', desc: t('fx.presets.networkdays.desc') },
      { label: 'LEFT', snippet: '=LEFT(A2,3)', desc: t('fx.presets.left.desc') },
    ],
    [t],
  );
  const ruleToneStyles = useMemo<Record<SheetConditionalRule['tone'], { label: string; bg: string; color: string }>>(
    () => ({
      success: { label: t('cond.tones.success'), bg: 'var(--status-success-bg)', color: 'var(--status-success-text)' },
      warning: { label: t('cond.tones.warning'), bg: 'var(--status-warning-bg)', color: 'var(--status-warning-text)' },
      danger: { label: t('cond.tones.danger'), bg: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' },
      info: { label: t('cond.tones.info'), bg: 'var(--accent-soft)', color: 'var(--accent)' },
    }),
    [t],
  );
  const [list, setList] = useState<SpreadsheetDoc[]>(spreadsheets);
  const [selectedSheetId, setSelectedSheetId] = useState<string>(spreadsheets[0]?.id || '');
  const [doc, setDoc] = useState<SpreadsheetDoc | null>(null);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [selectedCoord, setSelectedCoord] = useState<string>('A1');
  const [selectionAnchor, setSelectionAnchor] = useState<string>('A1');
  const [selectionEnd, setSelectionEnd] = useState<string>('A1');
  const [formulaDraft, setFormulaDraft] = useState<string>('');
  const [editingCoord, setEditingCoord] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<string>('');
  const [editOriginalValue, setEditOriginalValue] = useState<string>('');
  const [fillPreviewRange, setFillPreviewRange] = useState<{ r1: number; r2: number; c1: number; c2: number } | null>(null);
  const [metaSaveState, setMetaSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [offlinePending, setOfflinePending] = useState(false);
  const [loadedFromOffline, setLoadedFromOffline] = useState(false);
  const [offlineConflict, setOfflineConflict] = useState<OfflineOutboxItem | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<SheetSnapshot[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [creatingSnap, setCreatingSnap] = useState(false);
  const [restoringSnapId, setRestoringSnapId] = useState<string | null>(null);

  const [sheetSearch, setSheetSearch] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const [ribbonMenu, setRibbonMenu] = useState<
    'textColor' | 'fillColor' | 'fx' | 'cond' | 'comment' | 'filter' | 'date' | 'borders' | 'validation' | 'protect' | null
  >(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [tabNameDraft, setTabNameDraft] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<{ id: string; name: string; role_key?: string } | null>(null);
  const [valOptionsDraft, setValOptionsDraft] = useState('');
  const [lockNoteDraft, setLockNoteDraft] = useState('');

  // Conditional Formatting, Comments, Column Filter & Quick SVG Chart
  const [condCol, setCondCol] = useState<string>('B');
  const [condOp, setCondOp] = useState<SheetConditionalRule['op']>('gt');
  const [condVal, setCondVal] = useState<string>('0');
  const [condTone, setCondTone] = useState<SheetConditionalRule['tone']>('success');
  const [commentDraft, setCommentDraft] = useState<string>('');
  const [filterCol, setFilterCol] = useState<string>('');
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [chartOpen, setChartOpen] = useState(false);
  const [chartLabelCol, setChartLabelCol] = useState<string>('A');
  const [chartValueCol, setChartValueCol] = useState<string>('D');
  const [chartType, setChartType] = useState<'bar' | 'line'>('bar');
  const [findOpen, setFindOpen] = useState(false);
  const [findIncludeReplace, setFindIncludeReplace] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [findMatchIdx, setFindMatchIdx] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; coord: string } | null>(null);

  const [undoStack, setUndoStack] = useState<Record<string, SheetCell>[]>([]);
  const [redoStack, setRedoStack] = useState<Record<string, SheetCell>[]>([]);

  const saveTimerRef = useRef<number | null>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const xlsxInputRef = useRef<HTMLInputElement>(null);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const pendingSaveDocRef = useRef<SpreadsheetDoc | null>(null);
  const expectedVersionRef = useRef<number>(1);
  const editingCoordRef = useRef<string | null>(null);
  const editDraftRef = useRef<string>('');
  const lastStartKeyRef = useRef<{ key: string; ts: number } | null>(null);
  const inputReceivedKeydownRef = useRef<boolean>(false);
  const isComposingRef = useRef<boolean>(false);
  const cancellingEditRef = useRef<boolean>(false);
  const isSelectingRangeRef = useRef<boolean>(false);
  const isDraggingFillRef = useRef<boolean>(false);
  const formulaBarOrigRef = useRef<string>('');
  const clipboardRef = useRef<{
    mode: 'copy' | 'cut';
    originCol: number;
    originRow: number;
    width: number;
    height: number;
    cells: Record<string, SheetCell>;
  } | null>(null);

  const [trashVersion, setTrashVersion] = useState(0);
  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  };

  useEffect(() => {
    const srvKey = getServerBaseUrl() || 'local';
    if (spreadsheets.length > 0) {
      setList(spreadsheets);
      void saveSheetsListCache(srvKey, spreadsheets);
      if (!selectedSheetId && spreadsheets[0]?.id) {
        setSelectedSheetId(spreadsheets[0].id);
      }
      return;
    }
    loadSheetsListCache(srvKey)
      .then((cached) => {
        if (Array.isArray(cached) && cached.length > 0) {
          setList(cached);
          if (!selectedSheetId && cached[0]?.id) {
            setSelectedSheetId(cached[0].id);
          }
        }
      })
      .catch(() => { /* IndexedDB fallback unavailable */ });
  }, [spreadsheets, selectedSheetId]);

  const applyLoadedSpreadsheet = (loaded: SpreadsheetDoc, fromOffline = false) => {
    expectedVersionRef.current = Number(loaded.version || 1);
    pendingSaveDocRef.current = null;
    setMetaSaveState('saved');
    setLoadedFromOffline(fromOffline);
    setDoc(loaded);
    const firstTab = loaded.tabs?.[0]?.id || 'tab-1';
    setActiveTabId(firstTab);
    const initialCells = loaded.tabs?.[0]?.cells || {};
    const defaultCoord = initialCells['E6'] ? 'E6' : 'A1';
    setSelectedCoord(defaultCoord);
    setSelectionAnchor(defaultCoord);
    setSelectionEnd(defaultCoord);
    setEditingCoord(null);
    setFormulaDraft(initialCells[defaultCoord]?.v || '');
    setUndoStack([]);
    setRedoStack([]);
  };

  const loadSelectedSheet = (sheetId: string) => {
    if (!sheetId) return;
    setLoadError(null);
    const srvKey = getServerBaseUrl() || 'local';
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    Promise.all([
      hasPendingEntityOutbox('sheet:patch', sheetId),
      getEntityOutboxItem('sheet:patch', sheetId),
    ])
      .then(async ([hasPending, outboxItem]) => {
        setOfflinePending(hasPending);
        setOfflineConflict(outboxItem?.conflict ? outboxItem : null);
        if (isOffline || hasPending) {
          const cached = await loadSheetCache(srvKey, sheetId);
          if (cached) {
            applyLoadedSpreadsheet(cached, true);
            return;
          }
          if (isOffline) {
            setLoadError(t('errors.loadError'));
            return;
          }
        }
        try {
          const loaded: SpreadsheetDoc = await api.getSheet(sheetId);
          void saveSheetCache(srvKey, loaded);
          applyLoadedSpreadsheet(loaded, false);
        } catch (err: any) {
          if (!err?.status) {
            const cached = await loadSheetCache(srvKey, sheetId);
            if (cached) {
              applyLoadedSpreadsheet(cached, true);
              return;
            }
          }
          setLoadError(err?.message || t('errors.loadError'));
        }
      })
      .catch((err: any) => {
        setLoadError(err?.message || t('errors.loadError'));
      });
  };

  useEffect(() => {
    const onSynced = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.kind === 'sheet:patch' && detail?.entityId === doc?.id) {
        setOfflinePending(false);
        setLoadedFromOffline(false);
        setOfflineConflict(null);
        if (detail?.data?.version) {
          expectedVersionRef.current = Number(detail.data.version);
        }
        showToast(t('offline.synced'));
      }
    };
    const onConflict = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.kind === 'sheet:patch' && detail?.entityId === doc?.id && detail?.item) {
        setOfflinePending(true);
        setOfflineConflict(detail.item);
      }
    };
    window.addEventListener('ekoflow:offline-synced', onSynced);
    window.addEventListener('ekoflow:offline-conflict', onConflict);
    return () => {
      window.removeEventListener('ekoflow:offline-synced', onSynced);
      window.removeEventListener('ekoflow:offline-conflict', onConflict);
    };
  }, [doc?.id]);

  useEffect(() => {
    if (!selectedSheetId) return;
    loadSelectedSheet(selectedSheetId);
  }, [selectedSheetId]);

  useEffect(() => {
    api
      .me()
      .then((res: any) => {
        if (res?.user) setCurrentUser(res.user);
      })
      .catch(() => {
        /* optional user lookup */
      });
  }, []);

  const tabs = doc?.tabs?.length ? doc.tabs : defaultTabs;
  const currentTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const cells = currentTab?.cells || {};
  const colWidths = currentTab?.colWidths || {};
  const frozenRows = currentTab?.frozenRows || 0;
  const frozenCols = currentTab?.frozenCols || 0;
  const conditionalRules = currentTab?.conditionalRules || [];
  const cellComments = currentTab?.comments || {};
  const tabMerges: SheetMergeRange[] = currentTab?.merges || [];
  const tabValidations: SheetDataValidation[] = currentTab?.validations || [];
  const tabProtectedRanges: SheetProtectedRange[] = currentTab?.protectedRanges || [];
  const mergeIndex = useMemo(() => buildMergeIndex(tabMerges), [tabMerges]);
  const sheetLocale: SheetLocale = doc?.locale === 'en' ? 'en' : 'vi';

  const sheetsByName = useMemo(() => {
    const map: Record<string, Record<string, SheetCell>> = {};
    for (const t of tabs) {
      if (t?.name) map[t.name] = t.cells || {};
    }
    return map;
  }, [tabs]);

  const spillMap = useMemo(
    () =>
      computeSheetSpills(cells, {
        sheetsByName,
        currentSheetName: currentTab?.name || '',
        locale: sheetLocale,
      }),
    [cells, sheetsByName, currentTab?.name, sheetLocale],
  );

  const evalOptions = useMemo<SheetEvalOptions>(
    () => ({
      sheetsByName,
      currentSheetName: currentTab?.name || '',
      locale: sheetLocale,
      spillMap,
    }),
    [sheetsByName, currentTab?.name, sheetLocale, spillMap],
  );

  const selectedSpill = spillMap.spilledCells[selectedCoord] || null;
  const activeSpillBox = useMemo(() => {
    const anchor = spillMap.anchors[selectedCoord]
      ? selectedCoord
      : spillMap.spilledCells[selectedCoord]?.anchor || null;
    if (!anchor) return null;
    const info = spillMap.anchors[anchor];
    if (!info || info.error) return null;
    const aRef = parseCellRef(anchor);
    const eRef = parseCellRef(info.endCoord);
    if (!aRef || !eRef) return null;
    return { anchor, r1: aRef.row, r2: eRef.row, c1: aRef.col, c2: eRef.col };
  }, [spillMap, selectedCoord]);

  const visibleRowNumbers = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q || !filterCol) return ALL_ROW_NUMBERS;
    const populatedRows = new Set<number>([1]);
    for (const coord of Object.keys(cells)) {
      const p = parseCellRef(coord);
      if (p) populatedRows.add(p.row);
    }
    for (const coord of Object.keys(spillMap.spilledCells)) {
      const p = parseCellRef(coord);
      if (p) populatedRows.add(p.row);
    }
    return Array.from(populatedRows)
      .sort((a, b) => a - b)
      .filter((r) => {
        if (r === 1) return true;
        const v = String(evaluateCell(`${filterCol}${r}`, cells, evalOptions) ?? '').toLowerCase();
        return v.includes(q);
      });
  }, [cells, filterCol, filterQuery, evalOptions]);

  const rowVirtualizer = useVirtualizer({
    count: visibleRowNumbers.length,
    getScrollElement: () => gridContainerRef.current,
    estimateSize: () => 28,
    overscan: 10,
  });

  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: COLS.length,
    getScrollElement: () => gridContainerRef.current,
    estimateSize: (idx) => colWidths[COLS[idx]] || 120,
    overscan: 4,
  });

  useEffect(() => {
    colVirtualizer.measure();
  }, [colWidths, colVirtualizer]);

  const selectionRange = useMemo(
    () => normalizeRange(selectionAnchor, selectionEnd),
    [selectionAnchor, selectionEnd],
  );
  const selectedCoordSet = useMemo(() => new Set(selectionRange.coords), [selectionRange.coords]);

  useEffect(() => {
    setFormulaDraft(cells[selectedCoord]?.v || '');
    setCommentDraft(cellComments[selectedCoord]?.text || '');
  }, [selectedCoord, activeTabId, doc?.id]);

  const {
    ydoc: sheetYdoc,
    docGeneration,
    remotePeers: sheetRemotePeers,
    setActiveCursor: setSheetCursor,
    syncState: collabSyncState,
    deniedError: collabDeniedError,
    retrySync,
  } = useCollabRoom({
    roomType: 'sheet',
    entityId: doc?.id || null,
    enabled: Boolean(doc?.id),
    onReset: (payload) => {
      if (Array.isArray(payload.tabs) && payload.tabs.length > 0) {
        if (payload.version) expectedVersionRef.current = Number(payload.version);
        pendingSaveDocRef.current = null;
        setMetaSaveState('saved');
        setDoc((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            title: typeof payload.title === 'string' && payload.title ? payload.title : prev.title,
            locale: payload.locale === 'en' ? 'en' : payload.locale === 'vi' ? 'vi' : prev.locale,
            version: payload.version ? Number(payload.version) : prev.version,
            tabs: payload.tabs as SheetTab[],
          };
        });
        showToast(t('toasts.remoteUpdated'));
      }
    },
  });

  useEffect(() => {
    if (!doc?.id || !currentTab?.id) return;
    setSheetCursor(`${currentTab.id}:${selectedCoord}`, selectedCoord);
  }, [doc?.id, currentTab?.id, selectedCoord, setSheetCursor]);

  useEffect(() => {
    if (collabDeniedError) {
      showToast(collabDeniedError);
    }
  }, [collabDeniedError]);

  useEffect(() => {
    const yCells = sheetYdoc.getMap<string>('cells');
    const yTabsMeta = sheetYdoc.getMap<string>('tabsMeta');
    const yMeta = sheetYdoc.getMap<string>('meta');
    const onRemote = (_ev: any, tx: any) => {
      if (tx.origin !== 'remote') return;
      const cellsByTab: Record<string, Record<string, SheetCell>> = {};
      for (const [k, raw] of yCells.entries()) {
        const sep = k.indexOf(':');
        if (sep <= 0) continue;
        const tId = k.slice(0, sep);
        const coord = k.slice(sep + 1);
        try {
          const parsed = JSON.parse(raw);
          if (!cellsByTab[tId]) cellsByTab[tId] = {};
          cellsByTab[tId][coord] = parsed;
        } catch {}
      }
      const metaByTab: Record<string, Partial<SheetTab>> = {};
      for (const [tId, raw] of yTabsMeta.entries()) {
        try {
          metaByTab[tId] = JSON.parse(raw);
        } catch {}
      }
      const rawOrder = yMeta.get('tabOrder');
      let tabOrder: string[] | null = null;
      if (typeof rawOrder === 'string') {
        try {
          const arr = JSON.parse(rawOrder);
          if (Array.isArray(arr)) tabOrder = arr.map(String);
        } catch {}
      }
      const remoteTitle = yMeta.get('title');
      const remoteLocale = yMeta.get('locale');

      setDoc((prev) => {
        if (!prev) return prev;
        const baseTabs = prev.tabs?.length ? prev.tabs : defaultTabs;
        const byId: Record<string, SheetTab> = {};
        for (const t of baseTabs) byId[t.id] = t;
        const orderedIds = tabOrder && tabOrder.length > 0 ? tabOrder : baseTabs.map((t) => t.id);
        const nextTabs: SheetTab[] = orderedIds.map((tid) => {
          const existingTab = byId[tid] || { id: tid, name: t('defaults.fallbackTabName'), cells: {} };
          return {
            ...existingTab,
            ...(metaByTab[tid] || {}),
            cells: cellsByTab[tid] || existingTab.cells || {},
          };
        });
        return {
          ...prev,
          title: typeof remoteTitle === 'string' && remoteTitle ? remoteTitle : prev.title,
          locale: remoteLocale === 'en' ? 'en' : remoteLocale === 'vi' ? 'vi' : prev.locale,
          tabs: nextTabs,
        };
      });
    };
    yCells.observe(onRemote);
    yTabsMeta.observe(onRemote);
    yMeta.observe(onRemote);
    return () => {
      yCells.unobserve(onRemote);
      yTabsMeta.unobserve(onRemote);
      yMeta.unobserve(onRemote);
    };
  }, [sheetYdoc, docGeneration]);

  // Focus inline cell input synchronously on mount when editingCoord changes
  useLayoutEffect(() => {
    if (!editingCoord) return;
    const el = cellInputRef.current;
    if (el) {
      if (document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {}
    }
  }, [editingCoord]);

  // Flush any pending metadata save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pending = pendingSaveDocRef.current;
      if (pending) {
        pendingSaveDocRef.current = null;
        const tabsMeta = (pending.tabs || []).map(({ cells: _omitCells, ...meta }) => meta);
        api
          .patchSheet(pending.id, {
            title: pending.title,
            locale: pending.locale || 'vi',
            tabs_meta: tabsMeta,
            expected_version: expectedVersionRef.current,
          })
          .catch((err) => {
            console.error('Failed to flush sheet metadata on unmount:', err);
          });
      }
    };
  }, []);

  // Auto-pick best numeric value column for quick chart from populated rows
  const chartPoints = useMemo(() => {
    const rowSet = new Set<number>();
    for (const coord of Object.keys(cells)) {
      const p = parseCellRef(coord);
      if (p && p.row >= 2 && (COLS[p.col] === chartLabelCol || COLS[p.col] === chartValueCol)) {
        rowSet.add(p.row);
      }
    }
    const pts: { row: number; label: string; value: number }[] = [];
    for (const r of Array.from(rowSet).sort((a, b) => a - b)) {
      const lblRaw = evaluateCell(`${chartLabelCol}${r}`, cells, evalOptions);
      const valRaw = evaluateCell(`${chartValueCol}${r}`, cells, evalOptions);
      const label = String(lblRaw ?? '').trim();
      const num = typeof valRaw === 'number' ? valRaw : parseLocalizedNumber(valRaw, sheetLocale);
      if (label && num !== null && Number.isFinite(num) && String(valRaw ?? '').trim() !== '') {
        pts.push({ row: r, label, value: num });
      }
    }
    return pts;
  }, [cells, chartLabelCol, chartValueCol, evalOptions, sheetLocale]);

  const filteredList = useMemo(() => {
    if (!sheetSearch.trim()) return list;
    const q = sheetSearch.toLowerCase();
    return list.filter((s) => s.title.toLowerCase().includes(q));
  }, [list, sheetSearch]);

  // Live range telemetry when multi-cell selected, else active column stats (iterating populated cells only)
  const colStats = useMemo(() => {
    if (selectionRange.coords.length > 1) {
      const nums: number[] = [];
      if (selectionRange.coords.length <= 2000) {
        for (const coord of selectionRange.coords) {
          const val = evaluateCell(coord, cells, evalOptions);
          if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
        }
      } else {
        const seenCoords = new Set<string>(Object.keys(cells));
        for (const sc of Object.keys(spillMap.spilledCells)) seenCoords.add(sc);
        for (const coord of seenCoords) {
          const p = parseCellRef(coord);
          if (!p) continue;
          if (p.col >= selectionRange.c1 && p.col <= selectionRange.c2 && p.row >= selectionRange.r1 && p.row <= selectionRange.r2) {
            const val = evaluateCell(coord, cells, evalOptions);
            if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
          }
        }
      }
      if (nums.length === 0) return null;
      const sum = nums.reduce((a, b) => a + b, 0);
      return {
        label: t('footer.rangeLabel', { range: selectionRange.label }),
        count: nums.length,
        sum,
        avg: sum / nums.length,
      };
    }
    const parsed = parseCellRef(selectedCoord);
    if (!parsed) return null;
    const colLetter = COLS[parsed.col];
    const nums: number[] = [];
    const seenCoords = new Set<string>(Object.keys(cells));
    for (const sc of Object.keys(spillMap.spilledCells)) seenCoords.add(sc);
    for (const coord of seenCoords) {
      const p = parseCellRef(coord);
      if (!p || p.col !== parsed.col) continue;
      const val = evaluateCell(coord, cells, evalOptions);
      if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
    }
    if (nums.length === 0) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    return {
      label: t('footer.colLabel', { col: colLetter }),
      count: nums.length,
      sum,
      avg: sum / nums.length,
    };
  }, [selectedCoord, selectionRange, cells, spillMap, evalOptions, t]);

  function syncTabOrderAndMetaToYjs(nextDoc: SpreadsheetDoc) {
    try {
      const yTabsMeta = sheetYdoc.getMap<string>('tabsMeta');
      const yMeta = sheetYdoc.getMap<string>('meta');
      const yCells = sheetYdoc.getMap<string>('cells');
      const nextTabs = nextDoc.tabs || [];
      const nextIds = new Set(nextTabs.map((t) => t.id));
      sheetYdoc.transact(() => {
        for (const key of Array.from(yTabsMeta.keys())) {
          if (!nextIds.has(String(key))) yTabsMeta.delete(key);
        }
        for (const key of Array.from(yCells.keys())) {
          const sep = String(key).indexOf(':');
          if (sep > 0 && !nextIds.has(String(key).slice(0, sep))) yCells.delete(key);
        }
        for (const t of nextTabs) {
          const { cells: _omit, ...metaOnly } = t as any;
          yTabsMeta.set(t.id, JSON.stringify(metaOnly));
        }
        yMeta.set('tabOrder', JSON.stringify(nextTabs.map((t) => t.id)));
        yMeta.set('title', nextDoc.title || '');
        yMeta.set('locale', nextDoc.locale === 'en' ? 'en' : 'vi');
      }, 'local');
    } catch {}
  }

  async function flushMetaSave(): Promise<boolean> {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveDocRef.current;
    if (!pending) return true;
    pendingSaveDocRef.current = null;
    const srvKey = getServerBaseUrl() || 'local';
    void saveSheetCache(srvKey, pending);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await upsertEntityOutboxItem('sheet:patch', pending.id, {
        title: pending.title,
        locale: pending.locale || 'vi',
        tabs: pending.tabs,
        expected_version: expectedVersionRef.current,
      });
      setOfflinePending(true);
      setMetaSaveState('saved');
      return true;
    }
    setMetaSaveState('saving');
    try {
      const tabsMeta = (pending.tabs || []).map(({ cells: _omitCells, ...meta }) => meta);
      const updated = await api.patchSheet(pending.id, {
        title: pending.title,
        locale: pending.locale || 'vi',
        tabs_meta: tabsMeta,
        expected_version: expectedVersionRef.current,
      });
      expectedVersionRef.current = Number(updated.version || expectedVersionRef.current + 1);
      void saveSheetCache(srvKey, updated);
      setMetaSaveState('saved');
      return true;
    } catch (err: any) {
      if (!err?.status) {
        await upsertEntityOutboxItem('sheet:patch', pending.id, {
          title: pending.title,
          locale: pending.locale || 'vi',
          tabs: pending.tabs,
          expected_version: expectedVersionRef.current,
        });
        setOfflinePending(true);
        setMetaSaveState('saved');
        return true;
      }
      if (err?.status === 409 && err?.latest) {
        expectedVersionRef.current = Number(err.latest.version || err.current_version || expectedVersionRef.current);
        setDoc(err.latest);
        setMetaSaveState('saved');
        showToast(t('toasts.conflictUpdated'));
        return false;
      }
      pendingSaveDocRef.current = pending;
      setMetaSaveState('error');
      showToast(err?.message || t('toasts.saveError'));
      return false;
    }
  }

  function scheduleMetaSave(nextDoc: SpreadsheetDoc) {
    setDoc(nextDoc);
    setList((prev) => prev.map((s) => (s.id === nextDoc.id ? { ...s, title: nextDoc.title, locale: nextDoc.locale } : s)));
    syncTabOrderAndMetaToYjs(nextDoc);
    pendingSaveDocRef.current = nextDoc;
    setMetaSaveState('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      flushMetaSave();
    }, 350);
  }

  function commitTabCells(nextCells: Record<string, SheetCell>, recordUndo = true) {
    if (!doc || !currentTab) return;
    if (recordUndo) {
      setUndoStack((prev) => [...prev.slice(-29), cells]);
      setRedoStack([]);
    }
    try {
      const yCells = sheetYdoc.getMap<string>('cells');
      sheetYdoc.transact(() => {
        for (const coord of Object.keys(cells)) {
          if (!(coord in nextCells)) {
            yCells.delete(`${currentTab.id}:${coord}`);
          }
        }
        for (const [coord, val] of Object.entries(nextCells)) {
          const prevVal = cells[coord];
          if (JSON.stringify(prevVal) !== JSON.stringify(val)) {
            yCells.set(`${currentTab.id}:${coord}`, JSON.stringify(val));
          }
        }
      }, 'local');
    } catch {}
    const nextTabs = tabs.map((t) => (t.id === currentTab.id ? { ...t, cells: nextCells } : t));
    const nextDoc = { ...doc, tabs: nextTabs, updated_at: new Date().toISOString() };
    setDoc(nextDoc);
    const srvKey = getServerBaseUrl() || 'local';
    void saveSheetCache(srvKey, nextDoc);
    if ((typeof navigator !== 'undefined' && !navigator.onLine) || !(window as any).__ekoflowWsOpen) {
      void upsertEntityOutboxItem('sheet:patch', doc.id, {
        title: doc.title,
        locale: doc.locale || 'vi',
        tabs: nextTabs,
        expected_version: expectedVersionRef.current,
      }).then(() => setOfflinePending(true));
    }
  }

  function updateTabMeta(patch: Partial<SheetTab>) {
    if (!doc || !currentTab) return;
    const nextTab = { ...currentTab, ...patch };
    const nextTabs = tabs.map((t) => (t.id === currentTab.id ? nextTab : t));
    scheduleMetaSave({ ...doc, tabs: nextTabs });
  }

  async function openHistoryDrawer() {
    if (!doc) return;
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const items = await api.getSheetSnapshots(doc.id);
      setSnapshots(Array.isArray(items) ? items : []);
    } catch (err: any) {
      setHistoryError(err?.message || t('history.loadError'));
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleCreateSnapshot() {
    if (!doc || creatingSnap) return;
    setCreatingSnap(true);
    try {
      const snap = await api.createSheetSnapshot(doc.id, t('history.manualSummary'));
      setSnapshots((prev) => [snap, ...prev]);
      showToast(t('history.createdToast'));
    } catch (err: any) {
      showToast(err?.message || t('history.createError'));
    } finally {
      setCreatingSnap(false);
    }
  }

  async function handleRestoreSnapshot(snap: SheetSnapshot) {
    if (!doc || restoringSnapId) return;
    setRestoringSnapId(snap.id);
    try {
      const res = await api.restoreSheetSnapshot(doc.id, snap.id);
      if (res?.sheet) {
        expectedVersionRef.current = Number(res.sheet.version || expectedVersionRef.current + 1);
        pendingSaveDocRef.current = null;
        setMetaSaveState('saved');
        setDoc(res.sheet);
        if (res.sheet.tabs?.[0]?.id && !res.sheet.tabs.some((t: SheetTab) => t.id === activeTabId)) {
          setActiveTabId(res.sheet.tabs[0].id);
        }
      }
      const refreshed = await api.getSheetSnapshots(doc.id);
      setSnapshots(Array.isArray(refreshed) ? refreshed : []);
      showToast(t('history.restoredToast', { version: snap.version_num }));
    } catch (err: any) {
      showToast(err?.message || t('history.restoreError'));
    } finally {
      setRestoringSnapId(null);
    }
  }

  const effectiveSaveStatus = useMemo(() => {
    if (collabSyncState === 'disconnected') return 'disconnected' as const;
    if (collabSyncState === 'error' || metaSaveState === 'error') return 'error' as const;
    if (collabSyncState === 'saving' || metaSaveState === 'saving') return 'saving' as const;
    return 'saved' as const;
  }, [collabSyncState, metaSaveState]);

  function isCoordLockedForMe(coord: string): SheetProtectedRange | null {
    const lock = findProtectionForCoord(coord, tabProtectedRanges);
    if (!lock) return null;
    if (!currentUser) return null;
    if (lock.ownerId === currentUser.id || doc?.owner_id === currentUser.id || currentUser.role_key === 'admin') {
      return null;
    }
    return lock;
  }

  function updateCell(coord: string, patch: Partial<SheetCell>, recordUndo = true) {
    const lock = isCoordLockedForMe(coord);
    if (lock) {
      showToast(t('toasts.cellLocked', { range: lock.range, owner: lock.lockedByName || 'Owner' }));
      return;
    }
    const prevCell = cells[coord] || { v: '' };
    const nextCell: SheetCell = { ...prevCell, ...patch };
    commitTabCells({ ...cells, [coord]: nextCell }, recordUndo);
  }

  function updateRangeFormat(patch: Partial<SheetCell>) {
    const nextCells = { ...cells };
    for (const coord of selectionRange.coords) {
      const lock = isCoordLockedForMe(coord);
      if (lock) {
        showToast(t('toasts.cellLocked', { range: lock.range, owner: lock.lockedByName || 'Owner' }));
        return;
      }
      const prev = nextCells[coord] || { v: '' };
      nextCells[coord] = { ...prev, ...patch };
    }
    commitTabCells(nextCells);
  }

  function adjustDecimals(delta: number) {
    const nextCells = { ...cells };
    for (const coord of selectionRange.coords) {
      const lock = isCoordLockedForMe(coord);
      if (lock) {
        showToast(t('toasts.cellLocked', { range: lock.range, owner: lock.lockedByName || 'Owner' }));
        return;
      }
      const prev = nextCells[coord] || { v: '' };
      const curDec = typeof prev.decimals === 'number' ? prev.decimals : prev.fmt === 'pct' ? 1 : 2;
      const nextDec = Math.min(6, Math.max(0, curDec + delta));
      const nextFmt = prev.fmt && ['number', 'pct'].includes(prev.fmt) ? prev.fmt : 'number';
      nextCells[coord] = { ...prev, fmt: nextFmt, decimals: nextDec };
    }
    commitTabCells(nextCells);
  }

  function handleMergeToggle() {
    if (!currentTab) return;
    const rangeStart = `${COLS[selectionRange.c1]}${selectionRange.r1}`;
    const rangeEnd = `${COLS[selectionRange.c2]}${selectionRange.r2}`;
    const existingIdx = tabMerges.findIndex(
      (m) =>
        (m.start === rangeStart && m.end === rangeEnd) ||
        rangeOverlaps(`${m.start}:${m.end}`, selectionRange.label),
    );
    if (existingIdx >= 0) {
      const target = tabMerges[existingIdx];
      const nextMerges = tabMerges.filter((_, i) => i !== existingIdx);
      updateTabMeta({ merges: nextMerges });
      showToast(t('toasts.unmergedRange', { range: `${target.start}:${target.end}` }));
      return;
    }
    if (selectionRange.c1 === selectionRange.c2 && selectionRange.r1 === selectionRange.r2) {
      showToast(t('toasts.mergeNeedsMultiCell'));
      return;
    }
    const nextMerges = [...tabMerges, { start: rangeStart, end: rangeEnd }];
    updateTabMeta({ merges: nextMerges });
    showToast(t('toasts.mergedRange', { range: selectionRange.label }));
  }

  function applyRangeBorder(mode: 'all' | 'outer' | 'bottom' | 'header' | 'clear') {
    const thin = '1px solid #94A3B8';
    const thick = '2px solid #1F2329';
    const nextCells = { ...cells };
    for (let r = selectionRange.r1; r <= selectionRange.r2; r += 1) {
      for (let c = selectionRange.c1; c <= selectionRange.c2; c += 1) {
        const coord = `${COLS[c]}${r}`;
        const lock = isCoordLockedForMe(coord);
        if (lock) {
          showToast(t('toasts.cellLocked', { range: lock.range, owner: lock.lockedByName || 'Owner' }));
          return;
        }
        const prev = nextCells[coord] || { v: '' };
        if (mode === 'clear') {
          const copy = { ...prev };
          delete copy.border;
          nextCells[coord] = copy;
        } else if (mode === 'all') {
          nextCells[coord] = { ...prev, border: { top: thin, right: thin, bottom: thin, left: thin } };
        } else if (mode === 'bottom') {
          nextCells[coord] = { ...prev, border: { ...(prev.border || {}), bottom: thin } };
        } else if (mode === 'header') {
          nextCells[coord] = { ...prev, border: { ...(prev.border || {}), bottom: thick } };
        } else if (mode === 'outer') {
          const b = { ...(prev.border || {}) };
          if (r === selectionRange.r1) b.top = thin;
          if (r === selectionRange.r2) b.bottom = thin;
          if (c === selectionRange.c1) b.left = thin;
          if (c === selectionRange.c2) b.right = thin;
          nextCells[coord] = { ...prev, border: b };
        }
      }
    }
    commitTabCells(nextCells);
    setRibbonMenu(null);
  }

  function saveValidationRule(clear = false) {
    if (!currentTab) return;
    const filtered = tabValidations.filter((v) => !rangeOverlaps(v.range, selectionRange.label));
    if (clear) {
      updateTabMeta({ validations: filtered });
      setRibbonMenu(null);
      showToast(t('toasts.validationCleared', { range: selectionRange.label }));
      return;
    }
    const opts = valOptionsDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (opts.length === 0) return;
    updateTabMeta({
      validations: [...filtered, { range: selectionRange.label, type: 'list', options: opts }],
    });
    setRibbonMenu(null);
    showToast(t('toasts.validationSaved', { range: selectionRange.label }));
  }

  function toggleProtectRange(enable: boolean) {
    if (!currentTab) return;
    if (!enable) {
      const next = tabProtectedRanges.filter((p) => !rangeOverlaps(p.range, selectionRange.label));
      updateTabMeta({ protectedRanges: next });
      setRibbonMenu(null);
      showToast(t('toasts.rangeUnlocked', { range: selectionRange.label }));
      return;
    }
    const newLock: SheetProtectedRange = {
      id: `lock-${Date.now().toString(36)}`,
      range: selectionRange.label,
      label: lockNoteDraft.trim() || undefined,
      ownerId: currentUser?.id,
      lockedByName: currentUser?.name,
    };
    const next = [...tabProtectedRanges.filter((p) => p.range !== selectionRange.label), newLock];
    updateTabMeta({ protectedRanges: next });
    setRibbonMenu(null);
    showToast(t('toasts.rangeLocked', { range: selectionRange.label }));
  }

  function handleUndo() {
    const prevCells = undoStack[undoStack.length - 1];
    if (!prevCells) return;
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, cells]);
    commitTabCells(prevCells, false);
  }

  function handleRedo() {
    const nextCells = redoStack[redoStack.length - 1];
    if (!nextCells) return;
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, cells]);
    commitTabCells(nextCells, false);
  }

  function handleClearFormat() {
    const nextCells = { ...cells };
    let changed = false;
    for (const coord of selectionRange.coords) {
      const prev = nextCells[coord];
      if (prev) {
        nextCells[coord] = { v: prev.v || '' };
        changed = true;
      }
    }
    if (changed) commitTabCells(nextCells);
  }

  function focusGrid() {
    gridContainerRef.current?.focus({ preventScroll: true });
    queueMicrotask(() => {
      if (!editingCoordRef.current) {
        gridContainerRef.current?.focus({ preventScroll: true });
      }
    });
  }

  function setSingleSelection(coord: string) {
    setSelectedCoord(coord);
    setSelectionAnchor(coord);
    setSelectionEnd(coord);
  }

  function startEditing(coord: string, initialValue?: string, startedByKey?: string) {
    const lock = isCoordLockedForMe(coord);
    if (lock) {
      setSingleSelection(coord);
      showToast(t('toasts.cellLocked', { range: lock.range, owner: lock.lockedByName || 'Owner' }));
      return;
    }
    setSingleSelection(coord);
    const orig = cells[coord]?.v || '';
    const nextVal = initialValue !== undefined ? initialValue : orig;
    cancellingEditRef.current = false;
    editingCoordRef.current = coord;
    editDraftRef.current = nextVal;
    if (startedByKey) {
      lastStartKeyRef.current = { key: startedByKey, ts: performance.now() };
      inputReceivedKeydownRef.current = false;
    } else {
      lastStartKeyRef.current = null;
      inputReceivedKeydownRef.current = true;
    }
    setEditOriginalValue(orig);
    setEditDraft(nextVal);
    setFormulaDraft(nextVal);
    setEditingCoord(coord);
  }

  function commitEdit(
    coord: string,
    valueToSave: string,
    opts: { moveCol?: number; moveRow?: number; restoreFocus?: boolean } = {},
  ) {
    if (cancellingEditRef.current) {
      cancellingEditRef.current = false;
      editingCoordRef.current = null;
      lastStartKeyRef.current = null;
      setEditingCoord(null);
      return;
    }
    if (editingCoordRef.current !== coord) return;
    editingCoordRef.current = null;
    lastStartKeyRef.current = null;
    setEditingCoord(null);
    const prevVal = cells[coord]?.v || '';
    if (valueToSave !== prevVal) {
      updateCell(coord, { v: valueToSave });
    }
    setFormulaDraft(valueToSave);
    if (opts.moveCol || opts.moveRow) {
      moveSelection(opts.moveCol || 0, opts.moveRow || 0);
    }
    if (opts.restoreFocus) {
      focusGrid();
    }
  }

  function cancelEdit() {
    cancellingEditRef.current = true;
    editingCoordRef.current = null;
    lastStartKeyRef.current = null;
    editDraftRef.current = editOriginalValue;
    setEditingCoord(null);
    setEditDraft(editOriginalValue);
    setFormulaDraft(editOriginalValue);
    focusGrid();
  }

  function clearSelectedRange() {
    const nextCells = { ...cells };
    let changed = false;
    for (const coord of selectionRange.coords) {
      const lock = isCoordLockedForMe(coord);
      if (lock) {
        showToast(t('toasts.cellLocked', { range: lock.range, owner: lock.lockedByName || 'Owner' }));
        return;
      }
      if (nextCells[coord]?.v) {
        nextCells[coord] = { ...nextCells[coord], v: '' };
        changed = true;
      }
    }
    if (changed) commitTabCells(nextCells);
    setFormulaDraft('');
  }

  function copySelection(mode: 'copy' | 'cut') {
    const copiedCells: Record<string, SheetCell> = {};
    const tsvLines: string[] = [];
    for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
      const rowTexts: string[] = [];
      for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
        const coord = `${COLS[c]}${r}`;
        const cellObj = cells[coord];
        if (cellObj) {
          copiedCells[`${c - selectionRange.c1},${r - selectionRange.r1}`] = { ...cellObj };
        }
        const ev = evaluateCell(coord, cells, evalOptions);
        rowTexts.push(ev === undefined || ev === null ? '' : String(ev));
      }
      tsvLines.push(rowTexts.join('\t'));
    }
    clipboardRef.current = {
      mode,
      originCol: selectionRange.c1,
      originRow: selectionRange.r1,
      width: selectionRange.c2 - selectionRange.c1 + 1,
      height: selectionRange.r2 - selectionRange.r1 + 1,
      cells: copiedCells,
    };
    try {
      navigator.clipboard?.writeText(tsvLines.join('\n')).catch(() => { /* Browser denied clipboard access */ });
    } catch {}
    showToast(mode === 'cut' ? t('toasts.cutRange', { range: selectionRange.label }) : t('toasts.copiedRange', { range: selectionRange.label }));
  }

  async function pasteFromClipboard() {
    const destParsed = parseCellRef(selectedCoord);
    if (!destParsed) return;

    const clip = clipboardRef.current;
    if (clip) {
      const nextCells = { ...cells };
      const dCol = destParsed.col - clip.originCol;
      const dRow = destParsed.row - clip.originRow;

      if (clip.mode === 'cut') {
        for (let dr = 0; dr < clip.height; dr++) {
          for (let dc = 0; dc < clip.width; dc++) {
            const sc = clip.originCol + dc;
            const sr = clip.originRow + dr;
            if (sc >= 0 && sc < COLS.length && sr >= 1 && sr <= ROWS) {
              const sCoord = `${COLS[sc]}${sr}`;
              if (nextCells[sCoord]) nextCells[sCoord] = { v: '' };
            }
          }
        }
      }

      for (let dr = 0; dr < clip.height; dr++) {
        for (let dc = 0; dc < clip.width; dc++) {
          const tc = destParsed.col + dc;
          const tr = destParsed.row + dr;
          if (tc >= COLS.length || tr > ROWS) continue;
          const srcCell = clip.cells[`${dc},${dr}`];
          const tCoord = `${COLS[tc]}${tr}`;
          if (srcCell) {
            const nextV = srcCell.v?.startsWith('=') ? shiftFormulaRefs(srcCell.v, dCol, dRow) : srcCell.v || '';
            nextCells[tCoord] = { ...srcCell, v: nextV };
          } else {
            nextCells[tCoord] = { v: '' };
          }
        }
      }

      if (clip.mode === 'cut') clipboardRef.current = null;
      commitTabCells(nextCells);
      const endC = Math.min(COLS.length - 1, destParsed.col + clip.width - 1);
      const endR = Math.min(ROWS, destParsed.row + clip.height - 1);
      setSelectionAnchor(selectedCoord);
      setSelectionEnd(`${COLS[endC]}${endR}`);
      setFormulaDraft(nextCells[selectedCoord]?.v || '');
      return;
    }

    try {
      const text = await navigator.clipboard?.readText();
      if (!text) return;
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      const nextCells = { ...cells };
      lines.forEach((line, dr) => {
        const cols = line.split('\t');
        cols.forEach((val, dc) => {
          const tc = destParsed.col + dc;
          const tr = destParsed.row + dr;
          if (tc < COLS.length && tr <= ROWS) {
            const tCoord = `${COLS[tc]}${tr}`;
            nextCells[tCoord] = { ...(nextCells[tCoord] || {}), v: val };
          }
        });
      });
      commitTabCells(nextCells);
      setFormulaDraft(nextCells[selectedCoord]?.v || '');
    } catch {}
  }

  function applyFillHandle(src: NormalizedRange, preview: { r1: number; r2: number; c1: number; c2: number }) {
    const srcH = src.r2 - src.r1 + 1;
    const srcW = src.c2 - src.c1 + 1;
    const nextCells = { ...cells };
    let changed = false;

    const isVertical = preview.r1 < src.r1 || preview.r2 > src.r2;
    for (let r = preview.r1; r <= preview.r2; r++) {
      for (let c = preview.c1; c <= preview.c2; c++) {
        if (r >= src.r1 && r <= src.r2 && c >= src.c1 && c <= src.c2) continue;
        const srcRow = src.r1 + ((((r - src.r1) % srcH) + srcH) % srcH);
        const srcCol = src.c1 + ((((c - src.c1) % srcW) + srcW) % srcW);
        const srcCell = cells[`${COLS[srcCol]}${srcRow}`];
        if (!srcCell) continue;

        let nextVal = srcCell.v || '';
        if (nextVal.startsWith('=')) {
          nextVal = shiftFormulaRefs(nextVal, c - srcCol, r - srcRow);
        } else if (isVertical && srcH >= 2) {
          const series: number[] = [];
          for (let sr = src.r1; sr <= src.r2; sr++) {
            const raw = cells[`${COLS[srcCol]}${sr}`]?.v?.trim() || '';
            const num = Number(raw);
            if (raw !== '' && !raw.startsWith('=') && Number.isFinite(num)) series.push(num);
          }
          if (series.length === srcH) {
            const step = series[series.length - 1] - series[series.length - 2];
            nextVal = String(series[0] + (r - src.r1) * step);
          }
        } else if (!isVertical && srcW >= 2) {
          const series: number[] = [];
          for (let sc = src.c1; sc <= src.c2; sc++) {
            const raw = cells[`${COLS[sc]}${srcRow}`]?.v?.trim() || '';
            const num = Number(raw);
            if (raw !== '' && !raw.startsWith('=') && Number.isFinite(num)) series.push(num);
          }
          if (series.length === srcW) {
            const step = series[series.length - 1] - series[series.length - 2];
            nextVal = String(series[0] + (c - src.c1) * step);
          }
        }

        nextCells[`${COLS[c]}${r}`] = { ...srcCell, v: nextVal };
        changed = true;
      }
    }

    if (changed) {
      commitTabCells(nextCells);
      setSelectionAnchor(`${COLS[preview.c1]}${preview.r1}`);
      setSelectionEnd(`${COLS[preview.c2]}${preview.r2}`);
    }
  }

  useEffect(() => {
    const onWindowMouseUp = () => {
      if (isSelectingRangeRef.current) {
        isSelectingRangeRef.current = false;
      }
      if (isDraggingFillRef.current) {
        isDraggingFillRef.current = false;
        setFillPreviewRange((curPreview) => {
          if (curPreview) {
            applyFillHandle(selectionRange, curPreview);
          }
          return null;
        });
      }
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  });

  function handleSortSelectedCol(dir: 'asc' | 'desc') {
    const parsed = parseCellRef(selectedCoord);
    if (!parsed) return;
    const targetCol = COLS[parsed.col];
    // Collect populated data rows (row >= 2) without scanning 1M empty cells
    const rowCellsMap = new Map<number, Record<string, SheetCell>>();
    const rowHasValue = new Set<number>();
    const row1Cells: Record<string, SheetCell> = {};
    for (const [coord, cellObj] of Object.entries(cells)) {
      const p = parseCellRef(coord);
      if (!p) continue;
      const colLetter = COLS[p.col];
      if (p.row === 1) {
        row1Cells[coord] = cellObj;
        continue;
      }
      if (!rowCellsMap.has(p.row)) rowCellsMap.set(p.row, {});
      rowCellsMap.get(p.row)![colLetter] = cellObj;
      if (cellObj?.v) rowHasValue.add(p.row);
    }
    const rowData: { rowNum: number; rowCells: Record<string, SheetCell>; keyVal: string | number }[] = [];
    for (const r of Array.from(rowHasValue).sort((a, b) => a - b)) {
      rowData.push({
        rowNum: r,
        rowCells: rowCellsMap.get(r) || {},
        keyVal: evaluateCell(`${targetCol}${r}`, cells, evalOptions),
      });
    }
    rowData.sort((a, b) => {
      const av = a.keyVal;
      const bv = b.keyVal;
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av ?? '').localeCompare(String(bv ?? ''), getIntlLocale());
      return dir === 'desc' ? -cmp : cmp;
    });
    const nextCells: Record<string, SheetCell> = { ...row1Cells };
    rowData.forEach((item, idx) => {
      const destRow = idx + 2;
      for (const [c, cellObj] of Object.entries(item.rowCells)) {
        nextCells[`${c}${destRow}`] = cellObj;
      }
    });
    commitTabCells(nextCells);
    showToast(dir === 'asc' ? t('toasts.sortedAsc', { col: targetCol }) : t('toasts.sortedDesc', { col: targetCol }));
  }

  function handleStartColResize(e: React.MouseEvent, colLetter: string) {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startW = colWidths[colLetter] || 120;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(70, Math.min(420, startW + (ev.clientX - startX)));
      updateTabMeta({ colWidths: { ...colWidths, [colLetter]: nextW } });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function handleAutoFitCol(colLetter: string) {
    let maxLen = 4;
    const seenCoords = new Set<string>(Object.keys(cells));
    for (const sc of Object.keys(spillMap.spilledCells)) seenCoords.add(sc);
    for (const coord of seenCoords) {
      const p = parseCellRef(coord);
      if (!p || COLS[p.col] !== colLetter) continue;
      const val = evaluateCell(coord, cells, evalOptions);
      const disp = formatCellDisplay(val, cells[coord]?.fmt, sheetLocale);
      if (disp.length > maxLen) maxLen = disp.length;
    }
    const fitted = Math.max(85, Math.min(360, Math.round(maxLen * 8.2 + 28)));
    updateTabMeta({ colWidths: { ...colWidths, [colLetter]: fitted } });
    showToast(t('toasts.autoFitCol', { col: colLetter, width: fitted }));
  }

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!findOpen || !q) return [] as string[];
    const entries: { coord: string; row: number; col: number }[] = [];
    const seenCoords = new Set<string>(Object.keys(cells));
    for (const sc of Object.keys(spillMap.spilledCells)) seenCoords.add(sc);
    for (const coord of seenCoords) {
      const p = parseCellRef(coord);
      if (!p) continue;
      const raw = String(cells[coord]?.v ?? '');
      const evaled = String(evaluateCell(coord, cells, evalOptions) ?? '');
      if (raw.toLowerCase().includes(q) || evaled.toLowerCase().includes(q)) {
        entries.push({ coord, row: p.row, col: p.col });
      }
    }
    entries.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col));
    return entries.map((e) => e.coord);
  }, [findOpen, findQuery, cells, spillMap, evalOptions]);

  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches]);

  function scrollToCoord(coord: string) {
    const p = parseCellRef(coord);
    if (!p) return;
    const visRowIdx = visibleRowNumbers.indexOf(p.row);
    if (visRowIdx >= 0) {
      rowVirtualizer.scrollToIndex(visRowIdx, { align: 'auto' });
    }
    colVirtualizer.scrollToIndex(p.col, { align: 'auto' });
  }

  function jumpToFindMatch(delta: number) {
    if (findMatches.length === 0) return;
    const nextIdx = (findMatchIdx + delta + findMatches.length) % findMatches.length;
    setFindMatchIdx(nextIdx);
    const coord = findMatches[nextIdx];
    setSingleSelection(coord);
    scrollToCoord(coord);
  }

  function handleReplaceOne() {
    const q = findQuery.trim();
    if (!q || findMatches.length === 0) return;
    const targetCoord = findMatches[findMatchIdx % findMatches.length] || findMatches[0];
    const orig = String(cells[targetCoord]?.v ?? '');
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const replaced = orig.replace(new RegExp(escaped, 'i'), replaceQuery);
    if (replaced !== orig) {
      commitTabCells({ ...cells, [targetCoord]: { ...(cells[targetCoord] || { v: '' }), v: replaced } });
      showToast(t('find.replacedOneToast', { coord: targetCoord }));
    }
  }

  function handleReplaceAll() {
    const q = findQuery.trim();
    if (!q || findMatches.length === 0) return;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    const nextCells = { ...cells };
    let changedCount = 0;
    for (const coord of findMatches) {
      const orig = String(nextCells[coord]?.v ?? '');
      const updated = orig.replace(re, replaceQuery);
      if (updated !== orig) {
        nextCells[coord] = { ...(nextCells[coord] || { v: '' }), v: updated };
        changedCount += 1;
      }
    }
    if (changedCount > 0) {
      commitTabCells(nextCells);
      showToast(t('find.replacedAllToast', { count: changedCount }));
    }
  }

  function moveSelection(dCol: number, dRow: number, extend = false) {
    const baseCoord = extend ? selectionEnd : selectedCoord;
    const ref = parseCellRef(baseCoord);
    if (!ref) return;
    const nc = Math.max(0, Math.min(COLS.length - 1, ref.col + dCol));
    const nr = Math.max(1, Math.min(ROWS, ref.row + dRow));
    const nextCoord = `${COLS[nc]}${nr}`;
    if (extend) {
      setSelectionEnd(nextCoord);
    } else {
      setSingleSelection(nextCoord);
    }
    scrollToCoord(nextCoord);
  }

  function handleGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
    const isMod = e.ctrlKey || e.metaKey;

    if (editingCoordRef.current) {
      if (document.activeElement === cellInputRef.current) return;
      const activeCoord = editingCoordRef.current;
      if (e.key === 'Enter') {
        e.preventDefault();
        commitEdit(activeCoord, editDraftRef.current, { moveRow: e.shiftKey ? -1 : 1, restoreFocus: true });
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        commitEdit(activeCoord, editDraftRef.current, { moveCol: e.shiftKey ? -1 : 1, restoreFocus: true });
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit();
        return;
      }
      if (e.key.length === 1 && !isMod && !e.altKey) {
        e.preventDefault();
        const next = editDraftRef.current + e.key;
        editDraftRef.current = next;
        lastStartKeyRef.current = null;
        setEditDraft(next);
        setFormulaDraft(next);
        cellInputRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (isMod) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (k === 's') {
        e.preventDefault();
        flushMetaSave().then((ok) => {
          if (ok) showToast(t('toasts.saved'));
        });
        return;
      }
      if (k === 'c') {
        e.preventDefault();
        copySelection('copy');
        return;
      }
      if (k === 'x') {
        e.preventDefault();
        copySelection('cut');
        return;
      }
      if (k === 'v') {
        e.preventDefault();
        pasteFromClipboard();
        return;
      }
      if (k === 'f') {
        e.preventDefault();
        setFindOpen(true);
        setFindIncludeReplace(false);
        requestAnimationFrame(() => findInputRef.current?.focus());
        return;
      }
      if (k === 'h') {
        e.preventDefault();
        setFindOpen(true);
        setFindIncludeReplace(true);
        requestAnimationFrame(() => findInputRef.current?.focus());
        return;
      }
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(0, -1, e.shiftKey);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSelection(0, 1, e.shiftKey);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      moveSelection(-1, 0, e.shiftKey);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      moveSelection(1, 0, e.shiftKey);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      moveSelection(e.shiftKey ? -1 : 1, 0, false);
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      startEditing(selectedCoord);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      clearSelectedRange();
    } else if (e.key.length === 1 && !isMod && !e.altKey) {
      e.preventDefault();
      startEditing(selectedCoord, e.key, e.key);
    }
  }

  function exportCsv() {
    if (!doc) return;
    let maxRow = 1;
    let maxCol = 0;
    const seenCoords = new Set<string>(Object.keys(cells));
    for (const sc of Object.keys(spillMap.spilledCells)) seenCoords.add(sc);
    for (const coord of seenCoords) {
      const p = parseCellRef(coord);
      if (!p) continue;
      if (p.row > maxRow) maxRow = p.row;
      if (p.col > maxCol) maxCol = p.col;
    }
    const lines: string[] = [];
    for (let r = 1; r <= maxRow; r++) {
      const rowVals: string[] = [];
      for (let c = 0; c <= maxCol; c++) {
        const coord = `${colIndexToLetter(c)}${r}`;
        const val = formatCellDisplay(evaluateCell(coord, cells, evalOptions), cells[coord]?.fmt, sheetLocale);
        rowVals.push(`"${String(val).replace(/"/g, '""')}"`);
      }
      if (rowVals.some((x) => x !== '""')) lines.push(rowVals.join(','));
    }
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.title || 'sheet'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportXlsx() {
    if (!doc) return;
    const a = document.createElement('a');
    a.href = api.exportSheetXlsxUrl(doc.id);
    a.download = `${doc.title || 'sheet'}.xlsx`;
    a.click();
  }

  async function handleImportXlsx(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const importedDoc = await api.importSheetXlsx(file, doc?.id);
      if (importedDoc?.id) {
        expectedVersionRef.current = Number(importedDoc.version || 1);
        setDoc(importedDoc);
        setList((prev) => {
          const exists = prev.some((s) => s.id === importedDoc.id);
          return exists ? prev.map((s) => (s.id === importedDoc.id ? importedDoc : s)) : [importedDoc, ...prev];
        });
        setSelectedSheetId(importedDoc.id);
        const importedLastTab = importedDoc.tabs?.[importedDoc.tabs.length - 1];
        if (importedLastTab?.id) setActiveTabId(importedLastTab.id);
        showToast(t('toasts.importedXlsx', { file: file.name, tabs: importedDoc.tabs?.length || 1 }));
      }
    } catch (err: any) {
      showToast(err?.message || t('toasts.importXlsxError'));
    } finally {
      e.target.value = '';
    }
  }

  function handlePrintPdf() {
    if (!doc || !currentTab) return;
    const html = buildPrintableSheetHtml(doc.title, currentTab, {
      locale: sheetLocale,
      evalOptions,
      generatedAtLabel: formatDate(new Date().toISOString()),
    });
    const w = window.open('', '_blank', 'width=1024,height=740');
    if (w) {
      w.document.open();
      w.document.write(html);
      w.document.close();
      window.setTimeout(() => {
        w.focus();
        w.print();
      }, 250);
    } else {
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${doc.title || 'sheet'}.html`;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  async function handleImportCsv(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !doc) return;
    try {
      const text = await file.text();
      const parsedCells = parseCsvToCells(text);
      const newTab: SheetTab = {
        id: `tab-${Date.now()}`,
        name: file.name.replace(/\.[^.]+$/, '').slice(0, 24) || t('defaults.csvTabName'),
        cells: parsedCells,
      };
      const nextTabs = [...tabs, newTab];
      const updated = await api.patchSheet(doc.id, {
        title: doc.title,
        locale: sheetLocale,
        tabs: nextTabs,
        expected_version: expectedVersionRef.current,
      });
      expectedVersionRef.current = Number(updated.version || expectedVersionRef.current + 1);
      setDoc(updated);
      setActiveTabId(newTab.id);
      showToast(t('toasts.importedCsv', { count: Object.keys(parsedCells).length, file: file.name }));
    } catch (err: any) {
      showToast(err?.message || t('toasts.importCsvError'));
    } finally {
      e.target.value = '';
    }
  }

  async function handleCreateSheet() {
    try {
      const created = await api.createSheet({ title: t('defaults.newSheetTitle', { index: list.length + 1 }), tabs: defaultTabs, locale: 'vi' });
      setList((prev) => [created, ...prev]);
      setSelectedSheetId(created.id);
      setMobileListOpen(false);
      showToast(t('toasts.createdSheet', { title: created.title }));
    } catch (err: any) {
      showToast(err?.message || t('toasts.createSheetError'));
    }
  }

  async function handleDeleteSheet(id: string) {
    if (list.length <= 1) return;
    try {
      await api.deleteSheet(id);
      const next = list.filter((s) => s.id !== id);
      setList(next);
      if (selectedSheetId === id && next[0]) {
        setSelectedSheetId(next[0].id);
      }
      setTrashVersion((v) => v + 1);
      showToast(t('toasts.deletedSheet'));
    } catch (err: any) {
      showToast(err?.message || t('toasts.deleteSheetError'));
    }
  }

  async function handleShareSheet() {
    if (!doc) return;
    try {
      await api.sendMessage(activeChannelId, {
        content: t('toasts.shareMessage', { title: doc.title, tabCount: tabs.length, tabName: currentTab?.name || '' }),
      });
      showToast(t('toasts.sharedSheet'));
    } catch (err: any) {
      showToast(err?.message || t('toasts.shareSheetError'));
    }
  }

  const selectedCell = cells[selectedCoord] || { v: '' };
  const evaluatedSelected = evaluateCell(selectedCoord, cells, evalOptions);
  const selParsed = parseCellRef(selectedCoord);

  const sidebarContent = (
    <div className="flex flex-col h-full p-2.5 gap-2.5 overflow-y-auto">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>
          EkoSheet ({list.length})
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={handleCreateSheet}
            data-testid="new-sheet-btn"
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
            title={t('sidebar.createTitle')}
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
          value={sheetSearch}
          onChange={(e) => setSheetSearch(e.target.value)}
          placeholder={t('sidebar.searchPlaceholder')}
          className="flex-1 bg-transparent outline-none text-xs min-w-0"
        />
      </div>

      <div className="space-y-0.5">
        {filteredList.map((s) => {
          const active = s.id === selectedSheetId;
          return (
            <div
              key={s.id}
              className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 transition ${
                active ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  flushMetaSave();
                  setHistoryOpen(false);
                  setSelectedSheetId(s.id);
                  setMobileListOpen(false);
                }}
                data-testid={`sheet-item-${s.id}`}
                className="flex-1 min-w-0 text-left flex items-start gap-2 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] truncate">{s.title}</div>
                  <div className="text-[10.5px] truncate font-normal" style={{ color: 'var(--text-muted)' }}>
                    {formatDate(s.updated_at)}
                  </div>
                </div>
              </button>
              {list.length > 1 && (
                <button
                  type="button"
                  data-testid={`delete-sheet-${s.id}`}
                  onClick={() => handleDeleteSheet(s.id)}
                  className="p-1 rounded opacity-0 group-hover:opacity-100 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                  title={t('sidebar.deleteTitle')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <SheetTrashPanel
        refreshKey={trashVersion}
        onRestored={(sheet) => setList((prev) => [sheet, ...prev.filter((s) => s.id !== sheet.id)])}
        onMessage={showToast}
      />
    </div>
  );

  return (
    <div className="h-full flex flex-col overflow-hidden relative" style={{ background: 'var(--bg-canvas)' }}>
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-6 z-50 px-3.5 py-2 rounded-lg bg-[#1F2329] text-white text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}

      <input ref={csvInputRef} type="file" accept=".csv,.tsv,.txt" onChange={handleImportCsv} className="hidden" />
      <input ref={xlsxInputRef} type="file" accept=".xlsx" onChange={handleImportXlsx} className="hidden" />

      {/* Top 48px Breadcrumb Bar */}
      <header
        className="h-12 shrink-0 px-3 sm:px-4 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}
      >
        <div className="flex items-center gap-2 min-w-0 text-xs flex-1">
          <button
            type="button"
            onClick={() => setMobileListOpen(true)}
            className="md:hidden p-1.5 rounded-lg border cursor-pointer shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              className="hidden md:inline-flex p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              title={t('sidebar.expandTitle')}
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          )}
          <span className="hidden lg:inline truncate max-w-[130px]" style={{ color: 'var(--text-muted)' }}>
            {organization?.name || 'Eko Tech Agency'}
          </span>
          <span className="hidden lg:inline" style={{ color: 'var(--text-muted)' }}>›</span>
          <span className="hidden sm:inline font-semibold text-[#0E9F6E] shrink-0">EkoSheet</span>
          <span className="hidden sm:inline" style={{ color: 'var(--text-muted)' }}>›</span>
          {doc ? (
            <>
              <input
                value={doc.title}
                onChange={(e) => scheduleMetaSave({ ...doc, title: e.target.value })}
                className="bg-transparent outline-none text-[13px] font-bold min-w-[100px] max-w-[240px] truncate"
                style={{ color: 'var(--text-primary)' }}
              />
              <div className="hidden sm:flex items-center gap-1.5 shrink-0">
                {offlinePending ? (
                  <span
                    data-testid="sheet-save-status"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  >
                    <WifiOff className="w-3 h-3" /> {t('offline.savedPending')}
                  </span>
                ) : loadedFromOffline ? (
                  <span
                    data-testid="sheet-save-status"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  >
                    <WifiOff className="w-3 h-3" /> {t('offline.viewingCached')}
                  </span>
                ) : effectiveSaveStatus === 'disconnected' ? (
                  <span
                    data-testid="sheet-save-status"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  >
                    <WifiOff className="w-3 h-3" /> {t('header.status.disconnected')}
                  </span>
                ) : effectiveSaveStatus === 'error' ? (
                  <span
                    data-testid="sheet-save-status"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-rose-500/15 text-rose-600"
                  >
                    <AlertTriangle className="w-3 h-3" /> {t('header.status.error')}
                  </span>
                ) : effectiveSaveStatus === 'saving' ? (
                  <span
                    data-testid="sheet-save-status"
                    className="text-[11px] font-medium px-2 py-0.5 rounded bg-[var(--bg-subtle)]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t('header.status.saving')}
                  </span>
                ) : (
                  <span
                    data-testid="sheet-save-status"
                    className="text-[11px] font-medium px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[#0E9F6E]"
                  >
                    {t('header.status.saved')}
                  </span>
                )}
                {(effectiveSaveStatus === 'disconnected' || effectiveSaveStatus === 'error') && (
                  <button
                    type="button"
                    data-testid="sheet-retry-save-btn"
                    onClick={() => {
                      retrySync();
                      flushMetaSave();
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border border-rose-300 text-rose-600 hover:bg-rose-50 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" /> {t('header.status.retry')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <span className="font-bold">EkoSheet</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {sheetRemotePeers.length > 0 && (
            <div data-testid="sheet-collab-peers" className="hidden sm:flex items-center -space-x-1.5 mr-1 shrink-0" title={t('header.collabPeersTitle')}>
              {sheetRemotePeers.slice(0, 4).map((p) => (
                <div
                  key={p.peerId}
                  title={`${p.name}${p.activeLabel ? ` (${p.activeLabel})` : ''}`}
                  className="w-6 h-6 rounded-full border-2 border-white flex items-center justify-center text-[10px] font-bold text-white"
                  style={{ background: p.color }}
                >
                  {p.name.slice(0, 2).toUpperCase()}
                </div>
              ))}
            </div>
          )}
          <button
            type="button"
            data-testid="sheet-locale-toggle-btn"
            disabled={!doc}
            onClick={() => {
              if (!doc) return;
              const nextLocale: SheetLocale = sheetLocale === 'vi' ? 'en' : 'vi';
              scheduleMetaSave({ ...doc, locale: nextLocale });
              showToast(nextLocale === 'vi' ? t('header.localeSwitchedVi') : t('header.localeSwitchedEn'));
            }}
            className="hidden md:inline-flex px-2 py-1.5 rounded-lg border text-[11px] font-bold hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('header.localeToggleTitle')}
          >
            {sheetLocale === 'vi' ? 'VN' : 'US'}
          </button>
          <button
            type="button"
            data-testid="sheet-history-btn"
            disabled={!doc}
            onClick={() => (historyOpen ? setHistoryOpen(false) : openHistoryDrawer())}
            className={`px-2 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
              historyOpen ? 'bg-[var(--accent-soft)] text-[#0052FF] border-[#0052FF]/30' : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={historyOpen ? undefined : { borderColor: 'var(--border-subtle)' }}
            title={t('header.historyTitle')}
          >
            <History className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('header.history')}</span>
          </button>
          <SheetAccessButton sheetId={doc?.id || ''} sheetTitle={doc?.title || ''} users={users} departments={departments} disabled={!doc} />
          <button
            type="button"
            onClick={handleShareSheet}
            disabled={!doc}
            className="studio-btn-primary rounded-lg px-2.5 sm:px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('header.share')}</span>
          </button>
          <button
            type="button"
            onClick={() => csvInputRef.current?.click()}
            disabled={!doc}
            className="hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border text-xs font-semibold items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('header.importCsvTitle')}
          >
            <Upload className="w-3.5 h-3.5" /> {t('header.importCsv')}
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!doc}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('header.exportCsvTitle')}
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">CSV</span>
          </button>
          <button
            type="button"
            data-testid="sheet-import-xlsx-btn"
            onClick={() => xlsxInputRef.current?.click()}
            disabled={!doc}
            className="hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border text-xs font-semibold items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('header.importXlsxTitle')}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{t('header.importXlsx')}</span>
          </button>
          <button
            type="button"
            data-testid="sheet-export-xlsx-btn"
            onClick={exportXlsx}
            disabled={!doc}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('header.exportXlsxTitle')}
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#0E9F6E]" />
            <span className="hidden sm:inline">{t('header.exportXlsx')}</span>
          </button>
          <button
            type="button"
            data-testid="sheet-print-pdf-btn"
            onClick={handlePrintPdf}
            disabled={!doc}
            className="hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border text-xs font-semibold items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('header.printPdfTitle')}
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{t('header.printPdf')}</span>
          </button>
        </div>
      </header>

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

        <section className="flex-1 flex flex-col overflow-hidden min-w-0">
          {doc ? (
            <>
              {offlineConflict?.conflict && (
                <div
                  data-testid="sheet-offline-conflict-banner"
                  className="shrink-0 px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 border-amber-500/30 text-xs"
                >
                  <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 font-medium">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>
                      {offlineConflict.conflict.status === 403
                        ? t('offline.conflict403')
                        : offlineConflict.conflict.status === 409
                          ? t('offline.conflict409')
                          : t('offline.conflictRejected', { status: offlineConflict.conflict.status })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="sheet-conflict-copy-btn"
                      disabled={resolvingConflict}
                      onClick={async () => {
                        if (!offlineConflict?.id) return;
                        setResolvingConflict(true);
                        try {
                          const p = offlineConflict.payload || {};
                          const copyTitle = `${String(p.title || doc.title)} (${t('offline.copySuffix')})`;
                          const created: any = await api.createSheet({
                            title: copyTitle,
                            folder: doc.folder,
                            tabs: Array.isArray(p.tabs) ? p.tabs : doc.tabs,
                            locale: (p.locale || doc.locale || 'vi') as 'vi' | 'en',
                          });
                          await removeOutbox(offlineConflict.id);
                          setOfflineConflict(null);
                          setOfflinePending(false);
                          setLoadedFromOffline(false);
                          window.dispatchEvent(new CustomEvent('ekoflow:offline-conflict-resolved'));
                          if (created?.id) {
                            setList((prev) => [created, ...prev]);
                            setDoc(created);
                            expectedVersionRef.current = Number(created.version || 1);
                            setSelectedSheetId(created.id);
                          }
                          showToast(t('offline.conflictResolvedCopy'));
                        } catch (err: any) {
                          showToast(err?.message || t('offline.conflictResolveError'));
                        } finally {
                          setResolvingConflict(false);
                        }
                      }}
                      className="px-2.5 py-1 rounded-md border border-amber-600/40 bg-white dark:bg-transparent text-amber-900 dark:text-amber-100 font-semibold hover:bg-amber-500/15 cursor-pointer disabled:opacity-50"
                    >
                      {resolvingConflict ? t('offline.resolving') : t('offline.saveAsCopy')}
                    </button>
                    {offlineConflict.conflict.status === 409 && (
                      <button
                        type="button"
                        data-testid="sheet-conflict-overwrite-btn"
                        disabled={resolvingConflict}
                        onClick={async () => {
                          if (!offlineConflict?.id) return;
                          setResolvingConflict(true);
                          try {
                            const { expected_version: _omitVer, ...overwriteBody } = offlineConflict.payload || {};
                            const updated: any = await api.patchSheet(doc.id, overwriteBody);
                            const srvKey = getServerBaseUrl() || 'local';
                            if (updated?.id) {
                              setDoc(updated);
                              setList((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                              expectedVersionRef.current = Number(updated.version || expectedVersionRef.current + 1);
                              void saveSheetCache(srvKey, updated);
                            }
                            await removeOutbox(offlineConflict.id);
                            setOfflineConflict(null);
                            setOfflinePending(false);
                            setLoadedFromOffline(false);
                            window.dispatchEvent(new CustomEvent('ekoflow:offline-conflict-resolved'));
                            showToast(t('offline.conflictResolvedOverwrite'));
                          } catch (err: any) {
                            showToast(err?.message || t('offline.conflictResolveError'));
                          } finally {
                            setResolvingConflict(false);
                          }
                        }}
                        className="px-2.5 py-1 rounded-md bg-amber-600 text-white font-semibold hover:bg-amber-700 cursor-pointer disabled:opacity-50"
                      >
                        {resolvingConflict ? t('offline.resolving') : t('offline.overwrite')}
                      </button>
                    )}
                  </div>
                </div>
              )}
              {/* Single-Row Enterprise Formatting Ribbon */}
              <div
                data-testid="sheet-formatting-ribbon"
                className="h-10 shrink-0 min-w-0 px-3 border-b flex items-center gap-1 overflow-x-auto no-scrollbar text-xs relative"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
              >
                <button
                  type="button"
                  data-testid="sheet-undo-btn"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 shrink-0 cursor-pointer"
                  title={t('ribbon.undo')}
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="sheet-redo-btn"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 shrink-0 cursor-pointer"
                  title={t('ribbon.redo')}
                >
                  <Redo2 className="w-3.5 h-3.5" />
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                <button
                  type="button"
                  data-testid="sheet-bold-btn"
                  onClick={() => updateRangeFormat({ bold: !selectedCell.bold })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${selectedCell.bold ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'}`}
                  title={t('ribbon.bold')}
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateRangeFormat({ italic: !selectedCell.italic })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${selectedCell.italic ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'}`}
                  title={t('ribbon.italic')}
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateRangeFormat({ underline: !selectedCell.underline })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${selectedCell.underline ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'}`}
                  title={t('ribbon.underline')}
                >
                  <Underline className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setRibbonMenu(ribbonMenu === 'textColor' ? null : 'textColor')}
                  className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] flex items-center gap-1 shrink-0 cursor-pointer font-bold"
                  title={t('ribbon.textColor')}
                >
                  <span style={{ color: selectedCell.color || 'var(--text-primary)', borderBottom: `2px solid ${selectedCell.color || '#0052FF'}` }}>
                    A
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setRibbonMenu(ribbonMenu === 'fillColor' ? null : 'fillColor')}
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                  title={t('ribbon.fillColor')}
                >
                  <Palette className="w-3.5 h-3.5" />
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                <button
                  type="button"
                  onClick={() => updateRangeFormat({ align: 'left' })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${selectedCell.align === 'left' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'}`}
                  title={t('ribbon.alignLeft')}
                >
                  <AlignLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateRangeFormat({ align: 'center' })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${selectedCell.align === 'center' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'}`}
                  title={t('ribbon.alignCenter')}
                >
                  <AlignCenter className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateRangeFormat({ align: 'right' })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${selectedCell.align === 'right' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'}`}
                  title={t('ribbon.alignRight')}
                >
                  <AlignRight className="w-3.5 h-3.5" />
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                <button
                  type="button"
                  onClick={() => updateRangeFormat({ fmt: selectedCell.fmt === 'number' ? 'text' : 'number' })}
                  className={`px-1.5 py-1 rounded text-[11px] font-num font-semibold shrink-0 cursor-pointer ${
                    selectedCell.fmt === 'number' ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.formatNumber')}
                >
                  0,000
                </button>
                <button
                  type="button"
                  onClick={() => updateRangeFormat({ fmt: selectedCell.fmt === 'vnd' ? 'text' : 'vnd' })}
                  className={`px-1.5 py-1 rounded text-[11px] font-semibold shrink-0 cursor-pointer ${
                    selectedCell.fmt === 'vnd' ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.formatCurrency')}
                >
                  ₫ VND
                </button>
                <button
                  type="button"
                  onClick={() => updateRangeFormat({ fmt: selectedCell.fmt === 'pct' ? 'text' : 'pct' })}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${
                    selectedCell.fmt === 'pct' ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.formatPercent')}
                >
                  <Percent className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="sheet-dec-minus-btn"
                  onClick={() => adjustDecimals(-1)}
                  className="px-1.5 py-1 rounded text-[11px] font-num font-semibold hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                  title={t('ribbon.decDecreaseTitle')}
                >
                  .0←
                </button>
                <button
                  type="button"
                  data-testid="sheet-dec-plus-btn"
                  onClick={() => adjustDecimals(1)}
                  className="px-1.5 py-1 rounded text-[11px] font-num font-semibold hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                  title={t('ribbon.decIncreaseTitle')}
                >
                  .00→
                </button>
                <button
                  type="button"
                  data-testid="sheet-date-fmt-btn"
                  onClick={() => setRibbonMenu(ribbonMenu === 'date' ? null : 'date')}
                  className={`px-1.5 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    selectedCell.fmt === 'date' || ribbonMenu === 'date' ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.formatDateTitle')}
                >
                  <Calendar className="w-3 h-3" />
                  <span className="hidden xl:inline">{t('ribbon.formatDateLabel')}</span>
                </button>
                <button
                  type="button"
                  data-testid="sheet-borders-btn"
                  onClick={() => setRibbonMenu(ribbonMenu === 'borders' ? null : 'borders')}
                  className={`p-1.5 rounded shrink-0 cursor-pointer ${
                    ribbonMenu === 'borders' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.bordersTitle')}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="sheet-merge-btn"
                  onClick={handleMergeToggle}
                  className={`px-1.5 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    tabMerges.some((m) => rangeOverlaps(`${m.start}:${m.end}`, selectionRange.label))
                      ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.mergeCellsTitle')}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">
                    {tabMerges.some((m) => rangeOverlaps(`${m.start}:${m.end}`, selectionRange.label))
                      ? t('ribbon.unmergeLabel')
                      : t('ribbon.mergeLabel')}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="sheet-validation-btn"
                  onClick={() => {
                    const existing = findValidationForCoord(selectedCoord, tabValidations);
                    setValOptionsDraft(existing ? existing.options.join(', ') : '');
                    setRibbonMenu(ribbonMenu === 'validation' ? null : 'validation');
                  }}
                  className={`px-1.5 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    findValidationForCoord(selectedCoord, tabValidations) || ribbonMenu === 'validation'
                      ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.validationTitle')}
                >
                  <List className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{t('ribbon.validationLabel')}</span>
                </button>
                <button
                  type="button"
                  data-testid="sheet-protect-btn"
                  onClick={() => {
                    const existing = findProtectionForCoord(selectedCoord, tabProtectedRanges);
                    setLockNoteDraft(existing?.label || '');
                    setRibbonMenu(ribbonMenu === 'protect' ? null : 'protect');
                  }}
                  className={`px-1.5 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    findProtectionForCoord(selectedCoord, tabProtectedRanges) || ribbonMenu === 'protect'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.lockRangeTitle')}
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{t('ribbon.lockRangeLabel')}</span>
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                <button
                  type="button"
                  onClick={() => selParsed && commitTabCells(insertRowAt(cells, selParsed.row))}
                  className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] flex items-center gap-0.5 text-[11px] shrink-0 cursor-pointer"
                  title={t('ribbon.insertRowAbove')}
                >
                  <Rows className="w-3 h-3" /> {t('ribbon.addRowShort')}
                </button>
                <button
                  type="button"
                  onClick={() => selParsed && commitTabCells(deleteRowAt(cells, selParsed.row))}
                  className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-[11px] shrink-0 cursor-pointer"
                  title={t('ribbon.deleteRow')}
                >
                  {t('ribbon.delRowShort')}
                </button>
                <button
                  type="button"
                  onClick={() => selParsed && commitTabCells(insertColAt(cells, selParsed.col))}
                  className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] flex items-center gap-0.5 text-[11px] shrink-0 cursor-pointer"
                  title={t('ribbon.insertColLeft')}
                >
                  <Columns className="w-3 h-3" /> {t('ribbon.addColShort')}
                </button>
                <button
                  type="button"
                  onClick={() => selParsed && commitTabCells(deleteColAt(cells, selParsed.col))}
                  className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-[11px] shrink-0 cursor-pointer"
                  title={t('ribbon.deleteCol')}
                >
                  {t('ribbon.delColShort')}
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                <button
                  type="button"
                  data-testid="sheet-freeze-row-btn"
                  onClick={() => updateTabMeta({ frozenRows: frozenRows >= 1 ? 0 : 1 })}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    frozenRows >= 1 ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.freezeRow1Title')}
                >
                  <Lock className="w-3 h-3" /> {t('ribbon.freezeRow1Label')}
                </button>
                <button
                  type="button"
                  onClick={() => updateTabMeta({ frozenCols: frozenCols >= 1 ? 0 : 1 })}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    frozenCols >= 1 ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.freezeColATitle')}
                >
                  <Lock className="w-3 h-3" /> {t('ribbon.freezeColALabel')}
                </button>

                <button
                  type="button"
                  onClick={() => handleSortSelectedCol('asc')}
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                  title={t('ribbon.sortAscTitle')}
                >
                  <ArrowDownAZ className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleSortSelectedCol('desc')}
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                  title={t('ribbon.sortDescTitle')}
                >
                  <ArrowUpZA className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={handleClearFormat}
                  className="p-1.5 rounded hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
                  title={t('ribbon.clearFormat')}
                >
                  <Eraser className="w-3.5 h-3.5" />
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                <button
                  type="button"
                  data-testid="sheet-cond-btn"
                  onClick={() => {
                    const colIdx = selParsed?.col ?? 1;
                    setCondCol(COLS[colIdx] || 'B');
                    setRibbonMenu(ribbonMenu === 'cond' ? null : 'cond');
                  }}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    conditionalRules.length > 0 || ribbonMenu === 'cond'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.condFormatTitle')}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">{t('ribbon.condFormatLabel')}</span>
                  {conditionalRules.length > 0 && (
                    <span className="tabular-nums text-[10px]">({conditionalRules.length})</span>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="sheet-comment-btn"
                  onClick={() => {
                    setCommentDraft(cellComments[selectedCoord]?.text || '');
                    setRibbonMenu(ribbonMenu === 'comment' ? null : 'comment');
                  }}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    cellComments[selectedCoord] || ribbonMenu === 'comment'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.commentTitle', { coord: selectedCoord })}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">{t('ribbon.commentLabel')}</span>
                </button>

                <button
                  type="button"
                  data-testid="sheet-filter-btn"
                  onClick={() => {
                    if (!filterCol) setFilterCol(COLS[selParsed?.col ?? 0] || 'A');
                    setRibbonMenu(ribbonMenu === 'filter' ? null : 'filter');
                  }}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    filterQuery.trim() || ribbonMenu === 'filter'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.filterTitle')}
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">{filterQuery.trim() ? t('ribbon.filterActiveLabel', { col: filterCol }) : t('ribbon.filterLabel')}</span>
                </button>

                <button
                  type="button"
                  data-testid="sheet-chart-btn"
                  onClick={() => setChartOpen((v) => !v)}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    chartOpen ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.chartTitle')}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">{t('ribbon.chartLabel')}</span>
                </button>
                <button
                  type="button"
                  data-testid="sheet-find-btn"
                  onClick={() => {
                    setFindOpen((prev) => !prev);
                    setFindIncludeReplace(true);
                    requestAnimationFrame(() => findInputRef.current?.focus());
                  }}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] shrink-0 cursor-pointer ${
                    findOpen ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  title={t('ribbon.findTitle')}
                >
                  <Search className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">{t('ribbon.findLabel')}</span>
                </button>
              </div>

              {/* Swatch, Fx, Conditional Formatting, Comments & Filter Popovers */}
              {ribbonMenu && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setRibbonMenu(null)} />
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="studio-popover fixed left-4 sm:left-64 top-24 z-40 rounded-xl p-3 shadow-xl text-xs"
                  >
                    {(ribbonMenu === 'textColor' || ribbonMenu === 'fillColor') && (
                      <div className="space-y-2">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {ribbonMenu === 'textColor' ? t('ribbon.chooseTextColor') : t('ribbon.chooseFillColor')}
                        </div>
                        <div className="grid grid-cols-4 gap-1.5">
                          {(ribbonMenu === 'textColor' ? TEXT_COLORS : FILL_COLORS).map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              onClick={() => {
                                updateRangeFormat(
                                  ribbonMenu === 'textColor' ? { color: hex } : { bg: hex },
                                );
                                setRibbonMenu(null);
                              }}
                              className="w-6 h-6 rounded-md border cursor-pointer"
                              style={{ backgroundColor: hex, borderColor: 'var(--border-hairline)' }}
                              title={hex}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {ribbonMenu === 'fx' && (
                      <div className="w-60 space-y-1">
                        <div className="px-1.5 py-0.5 font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('fx.popoverTitle')}
                        </div>
                        {fxPresets.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            onClick={() => {
                              setFormulaDraft(p.snippet);
                              updateCell(selectedCoord, { v: p.snippet });
                              setRibbonMenu(null);
                            }}
                            className="w-full px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-between text-left cursor-pointer"
                          >
                            <span className="font-bold text-[#0052FF]">{p.label}</span>
                            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              {p.desc}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {ribbonMenu === 'cond' && (
                      <div className="w-80 max-w-[calc(100vw-24px)] space-y-2.5" data-testid="sheet-cond-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('cond.header', { count: conditionalRules.length })}
                        </div>
                        <div className="grid grid-cols-4 gap-1.5">
                          <select value={condCol} onChange={(e) => setCondCol(e.target.value)} className="studio-input rounded px-2 py-1 text-xs">
                            {COLS.map((c) => <option key={c} value={c}>{t('cond.colOption', { col: c })}</option>)}
                          </select>
                          <select value={condOp} onChange={(e) => setCondOp(e.target.value as any)} className="studio-input rounded px-2 py-1 text-xs">
                            <option value="gt">&gt;</option>
                            <option value="lt">&lt;</option>
                            <option value="eq">=</option>
                            <option value="contains">{t('cond.opContains')}</option>
                          </select>
                          <input
                            value={condVal}
                            onChange={(e) => setCondVal(e.target.value)}
                            placeholder={t('cond.valuePlaceholder')}
                            className="studio-input col-span-2 rounded px-2 py-1 text-xs"
                          />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select value={condTone} onChange={(e) => setCondTone(e.target.value as any)} className="studio-input flex-1 rounded px-2 py-1 text-xs">
                            {Object.entries(ruleToneStyles).map(([k, v]) => (
                              <option key={k} value={k}>{v.label}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            data-testid="sheet-cond-add"
                            onClick={() => {
                              if (!condVal.trim()) return;
                              const next: SheetConditionalRule[] = [
                                ...conditionalRules,
                                { id: `cr-${Date.now().toString(36)}`, col: condCol, op: condOp, value: condVal.trim(), tone: condTone },
                              ];
                              updateTabMeta({ conditionalRules: next });
                              showToast(t('cond.addedToast', { col: condCol }));
                            }}
                            className="studio-btn-primary px-3 py-1 rounded-lg text-xs cursor-pointer"
                          >
                            {t('cond.add')}
                          </button>
                        </div>
                        {conditionalRules.length > 0 && (
                          <div className="space-y-1 max-h-40 overflow-y-auto pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                            {conditionalRules.map((rule) => (
                              <div key={rule.id} className="flex items-center justify-between gap-2 px-2 py-1 rounded-md" style={{ background: ruleToneStyles[rule.tone].bg, color: ruleToneStyles[rule.tone].color }}>
                                <span className="truncate font-medium">
                                  {t('cond.colOption', { col: rule.col })} {rule.op === 'gt' ? '>' : rule.op === 'lt' ? '<' : rule.op === 'eq' ? '=' : t('cond.opContains')} &ldquo;{rule.value}&rdquo;
                                </span>
                                <button
                                  type="button"
                                  onClick={() => updateTabMeta({ conditionalRules: conditionalRules.filter((r) => r.id !== rule.id) })}
                                  className="hover:opacity-75 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {ribbonMenu === 'comment' && (
                      <div className="w-72 max-w-[calc(100vw-24px)] space-y-2" data-testid="sheet-comment-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('comment.title', { coord: selectedCoord })}
                        </div>
                        <textarea
                          rows={3}
                          value={commentDraft}
                          onChange={(e) => setCommentDraft(e.target.value)}
                          placeholder={t('comment.placeholder')}
                          className="studio-input w-full rounded-lg p-2 text-xs resize-none"
                        />
                        <div className="flex items-center justify-between gap-2">
                          {cellComments[selectedCoord] ? (
                            <button
                              type="button"
                              onClick={() => {
                                const next = { ...cellComments };
                                delete next[selectedCoord];
                                updateTabMeta({ comments: next });
                                setCommentDraft('');
                                setRibbonMenu(null);
                              }}
                              className="text-[#DC2626] font-semibold hover:underline cursor-pointer"
                            >
                              {t('comment.delete')}
                            </button>
                          ) : <span />}
                          <button
                            type="button"
                            data-testid="sheet-comment-save"
                            onClick={() => {
                              const trimmed = commentDraft.trim();
                              const next: Record<string, SheetCellComment> = { ...cellComments };
                              if (trimmed) {
                                next[selectedCoord] = { text: trimmed, updated_at: new Date().toISOString() };
                              } else {
                                delete next[selectedCoord];
                              }
                              updateTabMeta({ comments: next });
                              setRibbonMenu(null);
                              showToast(t('comment.savedToast', { coord: selectedCoord }));
                            }}
                            className="studio-btn-primary px-3 py-1 rounded-lg text-xs cursor-pointer"
                          >
                            {t('comment.save')}
                          </button>
                        </div>
                      </div>
                    )}
                    {ribbonMenu === 'filter' && (
                      <div className="w-72 max-w-[calc(100vw-24px)] space-y-2" data-testid="sheet-filter-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('filter.header')}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            value={filterCol || 'A'}
                            onChange={(e) => setFilterCol(e.target.value)}
                            className="studio-input rounded px-2 py-1.5 text-xs"
                          >
                            {COLS.map((c) => <option key={c} value={c}>{t('cond.colOption', { col: c })}</option>)}
                          </select>
                          <input
                            value={filterQuery}
                            onChange={(e) => setFilterQuery(e.target.value)}
                            placeholder={t('filter.placeholder')}
                            className="studio-input flex-1 rounded px-2.5 py-1.5 text-xs"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          {filterQuery.trim() && (
                            <button
                              type="button"
                              onClick={() => {
                                setFilterQuery('');
                                setRibbonMenu(null);
                              }}
                              className="px-2.5 py-1 rounded border text-xs cursor-pointer"
                              style={{ borderColor: 'var(--border-hairline)' }}
                            >
                              {t('filter.clear')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setRibbonMenu(null)}
                            className="studio-btn-primary px-3 py-1 rounded-lg text-xs cursor-pointer"
                          >
                            {t('filter.apply')}
                          </button>
                        </div>
                      </div>
                    )}
                    {ribbonMenu === 'date' && (
                      <div className="w-60 space-y-1.5" data-testid="sheet-date-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('ribbon.formatDateTitle')}
                        </div>
                        {(
                          [
                            ['dd/MM/yyyy', t('ribbon.datePresetDmy')],
                            ['yyyy-MM-dd', t('ribbon.datePresetYmd')],
                            ['dd/MM/yyyy HH:mm', t('ribbon.datePresetDmyTime')],
                          ] as const
                        ).map(([fmtKey, label]) => (
                          <button
                            key={fmtKey}
                            type="button"
                            onClick={() => {
                              updateRangeFormat({ fmt: 'date', dateFormat: fmtKey });
                              setRibbonMenu(null);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-num"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    {ribbonMenu === 'borders' && (
                      <div className="w-52 space-y-1" data-testid="sheet-borders-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('ribbon.bordersTitle')}
                        </div>
                        {(
                          [
                            ['all', t('ribbon.borderAll')],
                            ['outer', t('ribbon.borderOuter')],
                            ['bottom', t('ribbon.borderBottom')],
                            ['header', t('ribbon.borderHeader')],
                            ['clear', t('ribbon.borderClear')],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => applyRangeBorder(mode)}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    {ribbonMenu === 'validation' && (
                      <div className="w-72 max-w-[calc(100vw-24px)] space-y-2" data-testid="sheet-validation-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('ribbon.validationHeader', { range: selectionRange.label })}
                        </div>
                        <input
                          value={valOptionsDraft}
                          onChange={(e) => setValOptionsDraft(e.target.value)}
                          placeholder={t('ribbon.validationPlaceholder')}
                          className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                        />
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('ribbon.validationHint')}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => saveValidationRule(true)}
                            className="text-[#DC2626] font-semibold hover:underline cursor-pointer"
                          >
                            {t('ribbon.validationClear')}
                          </button>
                          <button
                            type="button"
                            onClick={() => saveValidationRule(false)}
                            className="studio-btn-primary px-3 py-1 rounded-lg text-xs cursor-pointer"
                          >
                            {t('ribbon.validationSave')}
                          </button>
                        </div>
                      </div>
                    )}
                    {ribbonMenu === 'protect' && (
                      <div className="w-72 max-w-[calc(100vw-24px)] space-y-2" data-testid="sheet-protect-popover">
                        <div className="font-bold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('ribbon.lockHeader', { range: selectionRange.label })}
                        </div>
                        {(() => {
                          const existingLock = tabProtectedRanges.find((p) => rangeOverlaps(p.range, selectionRange.label));
                          if (existingLock) {
                            return (
                              <div className="space-y-2">
                                <div className="text-[11px] text-amber-700 dark:text-amber-300">
                                  {t('ribbon.lockActiveHint', { owner: existingLock.lockedByName || 'Owner' })}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => toggleProtectRange(false)}
                                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                                  style={{ borderColor: 'var(--border-hairline)' }}
                                >
                                  <Unlock className="w-3.5 h-3.5" /> {t('ribbon.lockDisable')}
                                </button>
                              </div>
                            );
                          }
                          return (
                            <>
                              <input
                                value={lockNoteDraft}
                                onChange={(e) => setLockNoteDraft(e.target.value)}
                                placeholder={t('ribbon.lockNotePlaceholder')}
                                className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => toggleProtectRange(true)}
                                className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer"
                              >
                                <Lock className="w-3.5 h-3.5" /> {t('ribbon.lockEnable')}
                              </button>
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Formula Bar */}
              <div
                className="h-9 shrink-0 px-3 border-b flex items-center gap-2"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
              >
                <span className="min-w-12 px-1.5 text-center py-0.5 rounded bg-[var(--bg-subtle)] text-xs font-num font-bold text-[#0052FF] shrink-0">
                  {selectionRange.label}
                </span>
                <button
                  type="button"
                  onClick={() => setRibbonMenu(ribbonMenu === 'fx' ? null : 'fx')}
                  className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] text-xs font-serif italic font-bold shrink-0 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                  title={t('fx.insertTitle')}
                >
                  fx
                </button>
                <input
                  value={formulaDraft}
                  data-testid="sheet-formula-input"
                  onFocus={() => {
                    formulaBarOrigRef.current = cells[selectedCoord]?.v || '';
                  }}
                  onChange={(e) => {
                    setFormulaDraft(e.target.value);
                    if (editingCoord === selectedCoord) {
                      setEditDraft(e.target.value);
                    } else {
                      updateCell(selectedCoord, { v: e.target.value }, false);
                    }
                  }}
                  onBlur={() => {
                    const orig = formulaBarOrigRef.current;
                    if (editingCoord !== selectedCoord && formulaDraft !== orig) {
                      commitTabCells({ ...cells, [selectedCoord]: { ...(cells[selectedCoord] || { v: '' }), v: formulaDraft } }, true);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitTabCells({ ...cells, [selectedCoord]: { ...(cells[selectedCoord] || { v: '' }), v: formulaDraft } }, true);
                      moveSelection(0, 1);
                      focusGrid();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      const orig = formulaBarOrigRef.current;
                      setFormulaDraft(orig);
                      updateCell(selectedCoord, { v: orig }, false);
                      focusGrid();
                    }
                  }}
                  placeholder={
                    !cells[selectedCoord]?.v && selectedSpill
                      ? cells[selectedSpill.anchor]?.v || t('formulaBar.placeholder')
                      : t('formulaBar.placeholder')
                  }
                  className="flex-1 bg-transparent outline-none text-xs font-num min-w-0"
                />
                <span
                  className={`hidden sm:inline text-[11px] font-num px-2 py-0.5 rounded bg-[var(--bg-subtle)] shrink-0 ${
                    isFormulaError(evaluatedSelected) ? 'text-rose-600 font-bold' : ''
                  }`}
                  style={isFormulaError(evaluatedSelected) ? undefined : { color: 'var(--text-muted)' }}
                >
                  {t('formulaBar.result', { value: formatCellDisplay(evaluatedSelected, selectedCell.fmt, sheetLocale) || '—' })}
                </span>
              </div>

              {findOpen && (
                <div
                  data-testid="sheet-find-bar"
                  className="shrink-0 px-3 py-1.5 border-b flex flex-wrap items-center gap-2 text-xs"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
                >
                  <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg border bg-[var(--bg-canvas)]" style={{ borderColor: 'var(--border-subtle)' }}>
                    <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                    <input
                      ref={findInputRef}
                      data-testid="sheet-find-input"
                      value={findQuery}
                      onChange={(e) => {
                        setFindQuery(e.target.value);
                        setFindMatchIdx(0);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          jumpToFindMatch(e.shiftKey ? -1 : 1);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setFindOpen(false);
                          focusGrid();
                        }
                      }}
                      placeholder={t('find.placeholder')}
                      className="bg-transparent outline-none text-xs w-40"
                    />
                    <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {findMatches.length > 0 ? `${(findMatchIdx % findMatches.length) + 1}/${findMatches.length}` : '0/0'}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="sheet-find-prev-btn"
                    onClick={() => jumpToFindMatch(-1)}
                    className="p-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title={t('find.prevTitle')}
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid="sheet-find-next-btn"
                    onClick={() => jumpToFindMatch(1)}
                    className="p-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title={t('find.nextTitle')}
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  {findIncludeReplace && (
                    <>
                      <input
                        data-testid="sheet-replace-input"
                        value={replaceQuery}
                        onChange={(e) => setReplaceQuery(e.target.value)}
                        placeholder={t('find.replacePlaceholder')}
                        className="studio-input rounded-lg px-2 py-1 text-xs w-36"
                      />
                      <button
                        type="button"
                        data-testid="sheet-replace-one-btn"
                        onClick={handleReplaceOne}
                        disabled={findMatches.length === 0}
                        className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {t('find.replaceOne')}
                      </button>
                      <button
                        type="button"
                        data-testid="sheet-replace-all-btn"
                        onClick={handleReplaceAll}
                        disabled={findMatches.length === 0}
                        className="px-2 py-1 rounded bg-[#0052FF] text-white text-[11px] font-semibold hover:opacity-90 cursor-pointer disabled:opacity-40"
                      >
                        {t('find.replaceAll')}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setFindOpen(false);
                      focusGrid();
                    }}
                    className="ml-auto p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                    title={t('find.closeTitle')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Virtualized Sticky Resizable 200x5000 Grid Stage + History / Quick Chart Panels */}
              <div className="flex-1 min-h-0 flex overflow-hidden">
                <div
                  ref={gridContainerRef}
                  tabIndex={0}
                  onKeyDown={handleGridKeyDown}
                  className="flex-1 overflow-auto outline-none relative"
                  style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}
                >
                  {(() => {
                    const effectiveFrozenCols = Math.min(frozenCols, COLS.length);
                    const effectiveFrozenRows = Math.min(frozenRows, visibleRowNumbers.length);
                    const frozenColIndices = Array.from({ length: effectiveFrozenCols }, (_, i) => i);
                    const frozenLeftOffsets: number[] = [];
                    let accFrozenW = 42;
                    for (let i = 0; i < effectiveFrozenCols; i += 1) {
                      frozenLeftOffsets.push(accFrozenW);
                      accFrozenW += colWidths[COLS[i]] || 120;
                    }

                    const virtualColItems = colVirtualizer.getVirtualItems();
                    const scrollableColItems = virtualColItems.filter((vc) => vc.index >= effectiveFrozenCols);
                    const totalColsW = colVirtualizer.getTotalSize();
                    const leftSpacerW =
                      scrollableColItems.length > 0 ? Math.max(0, scrollableColItems[0].start - accFrozenW + 42) : 0;
                    const rightSpacerW =
                      scrollableColItems.length > 0
                        ? Math.max(0, totalColsW - scrollableColItems[scrollableColItems.length - 1].end)
                        : Math.max(0, totalColsW - (accFrozenW - 42));

                    const virtualRowItems = rowVirtualizer.getVirtualItems();
                    const frozenRowItems = Array.from({ length: effectiveFrozenRows }, (_, idx) => ({
                      visIdx: idx,
                      rowNum: visibleRowNumbers[idx],
                    }));
                    const frozenRowsH = effectiveFrozenRows * 28;
                    const scrollableRowItems = virtualRowItems.filter((vr) => vr.index >= effectiveFrozenRows);
                    const totalRowsH = rowVirtualizer.getTotalSize();
                    const topSpacerH =
                      scrollableRowItems.length > 0 ? Math.max(0, scrollableRowItems[0].start - frozenRowsH) : 0;
                    const bottomSpacerH =
                      scrollableRowItems.length > 0
                        ? Math.max(0, totalRowsH - scrollableRowItems[scrollableRowItems.length - 1].end)
                        : Math.max(0, totalRowsH - frozenRowsH);

                    const renderedColSpan =
                      1 +
                      frozenColIndices.length +
                      (leftSpacerW > 0 ? 1 : 0) +
                      scrollableColItems.length +
                      (rightSpacerW > 0 ? 1 : 0);

                    const renderCellTd = (
                      r: number,
                      colIdx: number,
                      isFrozenRow: boolean,
                      isFrozenCol: boolean,
                      frozenLeft: number | undefined,
                      frozenTop: number | undefined,
                    ) => {
                      const c = COLS[colIdx];
                      const coord = `${c}${r}`;
                      if (mergeIndex.covered.has(coord)) return null;
                      const mergeAnchor = mergeIndex.anchors.get(coord);
                      const cell = cells[coord];
                      const isSel = selectedCoord === coord;
                      const isEdit = editingCoord === coord;
                      const w = mergeAnchor
                        ? Array.from({ length: mergeAnchor.colSpan }, (_, offset) => colWidths[COLS[colIdx + offset]] || 120).reduce((a, b) => a + b, 0)
                        : colWidths[c] || 120;
                      const cellH = mergeAnchor ? mergeAnchor.rowSpan * 28 : 28;
                      const rawEval = evaluateCell(coord, cells, evalOptions);
                      const hasFormulaErr = isFormulaError(rawEval);
                      const displayVal = formatCellDisplay(rawEval, cell?.fmt, sheetLocale, {
                        decimals: cell?.decimals,
                        dateFormat: cell?.dateFormat,
                      });
                      const cellValRule = findValidationForCoord(coord, tabValidations);
                      const cellLock = findProtectionForCoord(coord, tabProtectedRanges);
                      const stickyZ = isFrozenRow && isFrozenCol ? 'z-20' : isFrozenRow || isFrozenCol ? 'z-10' : mergeAnchor ? 'z-[5]' : '';
                      const condMatch =
                        r >= 2 && !hasFormulaErr
                          ? conditionalRules.find((rule) => rule.col === c && matchesCondRule(rawEval, rule))
                          : undefined;
                      const bgLower = (cell?.bg || '').toLowerCase();
                      const colorLower = (cell?.color || '').toLowerCase();
                      const isNeutralWhite = !bgLower || bgLower === '#ffffff' || bgLower === '#fff';
                      const isNeutralGray = bgLower === '#f3f2ee' || bgLower === '#f3f4f6' || bgLower === '#f8fafc';
                      const isSoftBlue = bgLower === '#eef4ff' || bgLower === '#f5f8fe';
                      const isInRange = selectedCoordSet.has(coord);
                      const isInActiveSpill = activeSpillBox
                        ? r >= activeSpillBox.r1 &&
                          r <= activeSpillBox.r2 &&
                          colIdx >= activeSpillBox.c1 &&
                          colIdx <= activeSpillBox.c2
                        : false;
                      const isFillAnchor = !isEdit && r === selectionRange.r2 && colIdx === selectionRange.c2;
                      const isInFillPreview = fillPreviewRange
                        ? r >= fillPreviewRange.r1 &&
                          r <= fillPreviewRange.r2 &&
                          colIdx >= fillPreviewRange.c1 &&
                          colIdx <= fillPreviewRange.c2
                        : false;
                      const hasExplicitBg = !isNeutralWhite && !isNeutralGray && !isSoftBlue;
                      const resolvedBg = hasExplicitBg
                        ? cell.bg
                        : condMatch
                        ? ruleToneStyles[condMatch.tone].bg
                        : isSoftBlue
                        ? 'var(--accent-soft)'
                        : isNeutralGray
                        ? 'var(--bg-surface-2)'
                        : 'var(--bg-surface-1)';
                      const hasExplicitColor = Boolean(colorLower && colorLower !== '#1f2329');
                      const lightHexMatch =
                        hasExplicitBg && ['#ecfdf5', '#fffbeb', '#fef2f2', '#f5f3ff', '#e0f2fe'].includes(bgLower);
                      const resolvedColor = hasFormulaErr
                        ? '#DC2626'
                        : hasExplicitColor
                        ? cell.color
                        : condMatch
                        ? ruleToneStyles[condMatch.tone].color
                        : lightHexMatch
                        ? '#1F2329'
                        : 'var(--text-primary)';
                      const comment = cellComments[coord];

                      return (
                        <td
                          key={coord}
                          data-testid={`cell-${coord}`}
                          colSpan={mergeAnchor && mergeAnchor.colSpan > 1 ? mergeAnchor.colSpan : undefined}
                          rowSpan={mergeAnchor && mergeAnchor.rowSpan > 1 ? mergeAnchor.rowSpan : undefined}
                          title={hasFormulaErr ? t('grid.formulaErrorTitle', { error: displayVal }) : comment ? t('comment.cellTooltip', { text: comment.text }) : undefined}
                          onMouseDown={(e) => {
                            if (
                              editingCoordRef.current &&
                              editingCoordRef.current !== coord &&
                              isFormulaPointContext(editDraftRef.current)
                            ) {
                              e.preventDefault();
                              const nextVal = editDraftRef.current + coord;
                              editDraftRef.current = nextVal;
                              setEditDraft(nextVal);
                              setFormulaDraft(nextVal);
                              requestAnimationFrame(() => cellInputRef.current?.focus({ preventScroll: true }));
                              return;
                            }
                            if (editingCoord === coord) return;
                            e.preventDefault();
                            if (editingCoordRef.current && editingCoordRef.current !== coord) {
                              commitEdit(editingCoordRef.current, editDraftRef.current);
                            }
                            if (e.shiftKey) {
                              setSelectionEnd(coord);
                            } else {
                              setSingleSelection(coord);
                              isSelectingRangeRef.current = true;
                            }
                            focusGrid();
                          }}
                          onMouseEnter={() => {
                            if (isSelectingRangeRef.current) {
                              setSelectionEnd(coord);
                            } else if (isDraggingFillRef.current) {
                              const dRow =
                                r > selectionRange.r2
                                  ? r - selectionRange.r2
                                  : r < selectionRange.r1
                                  ? selectionRange.r1 - r
                                  : 0;
                              const dCol =
                                colIdx > selectionRange.c2
                                  ? colIdx - selectionRange.c2
                                  : colIdx < selectionRange.c1
                                  ? selectionRange.c1 - colIdx
                                  : 0;
                              if (dRow >= dCol) {
                                setFillPreviewRange({
                                  r1: Math.min(selectionRange.r1, r),
                                  r2: Math.max(selectionRange.r2, r),
                                  c1: selectionRange.c1,
                                  c2: selectionRange.c2,
                                });
                              } else {
                                setFillPreviewRange({
                                  r1: selectionRange.r1,
                                  r2: selectionRange.r2,
                                  c1: Math.min(selectionRange.c1, colIdx),
                                  c2: Math.max(selectionRange.c2, colIdx),
                                });
                              }
                            }
                          }}
                          onDoubleClick={() => startEditing(coord)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (!selectedCoordSet.has(coord)) setSingleSelection(coord);
                            setContextMenu({ x: e.clientX, y: e.clientY, coord });
                          }}
                          className={`relative px-2 py-1 border-b cursor-cell select-none overflow-hidden ${
                            isFrozenRow || isFrozenCol ? `sticky ${stickyZ}` : ''
                          } ${isFrozenCol ? 'border-r-2' : 'border-r'} ${
                            isFrozenRow ? 'border-b-2' : ''
                          } ${isSel ? 'ring-2 ring-inset ring-[#0052FF]' : ''}`}
                          style={{
                            width: w,
                            minWidth: w,
                            maxWidth: w,
                            height: cellH,
                            ...(isFrozenRow && frozenTop !== undefined ? { top: frozenTop } : {}),
                            ...(isFrozenCol && frozenLeft !== undefined ? { left: frozenLeft } : {}),
                            borderColor: 'var(--border-hairline)',
                            ...(cell?.border?.top ? { borderTop: cell.border.top } : {}),
                            ...(cell?.border?.right ? { borderRight: cell.border.right } : {}),
                            ...(cell?.border?.bottom ? { borderBottom: cell.border.bottom } : {}),
                            ...(cell?.border?.left ? { borderLeft: cell.border.left } : {}),
                            background: resolvedBg,
                            color: resolvedColor,
                            fontWeight: hasFormulaErr || cell?.bold ? 700 : 400,
                            fontStyle: cell?.italic ? 'italic' : 'normal',
                            textDecoration: cell?.underline ? 'underline' : 'none',
                            textAlign: cell?.align || 'left',
                            boxShadow:
                              findOpen && findMatchSet.has(coord) && !isSel
                                ? 'inset 0 0 0 2px rgba(245, 158, 11, 0.75)'
                                : isInRange && !isSel && selectedCoordSet.size > 1
                                ? 'inset 0 0 0 9999px rgba(0, 82, 255, 0.08)'
                                : isInActiveSpill && !isSel
                                ? 'inset 0 0 0 1px rgba(0, 82, 255, 0.28)'
                                : isInFillPreview && !isInRange
                                ? 'inset 0 0 0 1px rgba(0, 82, 255, 0.7)'
                                : undefined,
                          }}
                        >
                          {cellLock && (
                            <Lock
                              className="w-2.5 h-2.5 absolute top-0.5 left-0.5 text-amber-600/80 pointer-events-none"
                              aria-label={cellLock.range}
                            />
                          )}
                          {comment && (
                            <span
                              aria-label={t('comment.hasCommentAria')}
                              className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full"
                              style={{ background: 'var(--accent)' }}
                            />
                          )}
                          {(() => {
                            const peer = sheetRemotePeers.find((p) => p.activeId === `${currentTab?.id}:${coord}`);
                            if (!peer) return null;
                            return (
                              <span
                                className="pointer-events-none absolute inset-0 border-2 z-20"
                                style={{ borderColor: peer.color }}
                                title={t('header.peerSelectingCell', { name: peer.name, coord })}
                              >
                                <span
                                  className="absolute -top-3.5 left-0 px-1 rounded-t text-[9px] font-bold text-white whitespace-nowrap"
                                  style={{ background: peer.color }}
                                >
                                  {peer.name}
                                </span>
                              </span>
                            );
                          })()}
                          {isEdit ? (
                            cellValRule ? (
                              <select
                                autoFocus
                                value={editDraft}
                                onChange={(e) => commitEdit(coord, e.target.value, { restoreFocus: true })}
                                onBlur={() => {
                                  if (editingCoordRef.current === coord) cancelEdit();
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    cancelEdit();
                                  }
                                }}
                                className="w-full bg-transparent outline-none text-xs cursor-pointer"
                              >
                                <option value="">—</option>
                                {cellValRule.options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                ref={cellInputRef}
                                value={editDraft}
                                onCompositionStart={() => {
                                  isComposingRef.current = true;
                                }}
                                onCompositionEnd={(e) => {
                                  isComposingRef.current = false;
                                  const val = (e.target as HTMLInputElement).value;
                                  editDraftRef.current = val;
                                  setEditDraft(val);
                                  setFormulaDraft(val);
                                }}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  const starter = lastStartKeyRef.current;
                                  if (
                                    !inputReceivedKeydownRef.current &&
                                    starter &&
                                    performance.now() - starter.ts < 120 &&
                                    val === starter.key + starter.key
                                  ) {
                                    lastStartKeyRef.current = null;
                                    e.target.value = starter.key;
                                    try {
                                      e.target.setSelectionRange(starter.key.length, starter.key.length);
                                    } catch {}
                                    return;
                                  }
                                  lastStartKeyRef.current = null;
                                  editDraftRef.current = val;
                                  setEditDraft(val);
                                  setFormulaDraft(val);
                                }}
                                onBlur={() => {
                                  if (editingCoordRef.current === coord && !cancellingEditRef.current) {
                                    commitEdit(coord, editDraftRef.current);
                                  }
                                }}
                                onKeyDown={(e) => {
                                  inputReceivedKeydownRef.current = true;
                                  if (
                                    e.nativeEvent.isComposing ||
                                    isComposingRef.current ||
                                    e.key === 'Process' ||
                                    e.keyCode === 229
                                  ) {
                                    return;
                                  }
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitEdit(coord, editDraftRef.current, {
                                      moveRow: e.shiftKey ? -1 : 1,
                                      restoreFocus: true,
                                    });
                                  } else if (e.key === 'Tab') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitEdit(coord, editDraftRef.current, {
                                      moveCol: e.shiftKey ? -1 : 1,
                                      restoreFocus: true,
                                    });
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    cancelEdit();
                                  }
                                }}
                                className="w-full bg-transparent outline-none text-xs font-num"
                              />
                            )
                          ) : (
                            <div className="flex items-center justify-between gap-1 min-h-[18px]">
                              <span className="truncate font-num flex-1">{displayVal}</span>
                              {cellValRule && (
                                <ChevronDown
                                  className="w-3 h-3 shrink-0 opacity-60 cursor-pointer"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startEditing(coord);
                                  }}
                                />
                              )}
                            </div>
                          )}
                          {isFillAnchor && (
                            <div
                              data-testid="sheet-fill-handle"
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                                isDraggingFillRef.current = true;
                                setFillPreviewRange({
                                  r1: selectionRange.r1,
                                  r2: selectionRange.r2,
                                  c1: selectionRange.c1,
                                  c2: selectionRange.c2,
                                });
                              }}
                              className="absolute bottom-0 right-0 w-2 h-2 bg-[#0052FF] border border-white cursor-crosshair z-20"
                              title={t('grid.fillHandleTitle')}
                            />
                          )}
                        </td>
                      );
                    };

                    const renderRowTr = (
                      r: number,
                      visRowIdx: number,
                      isFrozenRow: boolean,
                      frozenTop: number | undefined,
                    ) => {
                      const isSelRow = selParsed?.row === r;
                      return (
                        <tr key={r} data-row-index={visRowIdx} className="h-[28px]">
                          <td
                            style={{
                              width: 42,
                              minWidth: 42,
                              maxWidth: 42,
                              height: 28,
                              ...(isFrozenRow && frozenTop !== undefined ? { top: frozenTop } : {}),
                              background: isSelRow ? 'var(--accent-soft)' : 'var(--bg-surface-2)',
                              color: isSelRow ? 'var(--accent)' : 'var(--text-muted)',
                              borderColor: 'var(--border-hairline)',
                            }}
                            className={`sticky left-0 ${isFrozenRow ? 'z-30' : 'z-10'} border-r border-b text-center text-[11px] font-num ${
                              isSelRow ? 'font-bold' : ''
                            }`}
                          >
                            {r}
                          </td>
                          {frozenColIndices.map((colIdx) =>
                            renderCellTd(r, colIdx, isFrozenRow, true, frozenLeftOffsets[colIdx], frozenTop),
                          )}
                          {leftSpacerW > 0 && (
                            <td
                              aria-hidden="true"
                              style={{ width: leftSpacerW, minWidth: leftSpacerW, maxWidth: leftSpacerW, padding: 0, border: 0 }}
                            />
                          )}
                          {scrollableColItems.map((vc) => renderCellTd(r, vc.index, isFrozenRow, false, undefined, frozenTop))}
                          {rightSpacerW > 0 && (
                            <td
                              aria-hidden="true"
                              style={{ width: rightSpacerW, minWidth: rightSpacerW, maxWidth: rightSpacerW, padding: 0, border: 0 }}
                            />
                          )}
                        </tr>
                      );
                    };

                    const renderHeaderCol = (colIdx: number, isFrozenCol: boolean, frozenLeft?: number) => {
                      const c = COLS[colIdx];
                      const w = colWidths[c] || 120;
                      const isSelCol = selParsed?.col === colIdx;
                      return (
                        <th
                          key={c}
                          style={{
                            width: w,
                            minWidth: w,
                            maxWidth: w,
                            ...(isFrozenCol && frozenLeft !== undefined ? { left: frozenLeft } : {}),
                            background: isSelCol ? 'var(--accent-soft)' : 'var(--bg-surface-2)',
                            color: isSelCol ? 'var(--accent)' : 'var(--text-muted)',
                            borderColor: 'var(--border-hairline)',
                          }}
                          className={`relative py-1 px-2 border-b text-[11px] font-num font-bold ${
                            isFrozenCol ? 'sticky z-30 border-r-2' : 'border-r'
                          }`}
                        >
                          {c}
                          <div
                            onMouseDown={(e) => handleStartColResize(e, c)}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              handleAutoFitCol(c);
                            }}
                            title={t('grid.colResizeTitle')}
                            className="absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize hover:bg-[#0052FF]/70"
                          />
                        </th>
                      );
                    };

                    return (
                      <table
                        className="border-separate border-spacing-0 table-fixed text-xs"
                        style={{ width: 42 + totalColsW }}
                      >
                        <thead className="sticky top-0 z-20 select-none">
                          <tr className="h-[30px]">
                            <th
                              style={{
                                width: 42,
                                minWidth: 42,
                                maxWidth: 42,
                                background: 'var(--bg-surface-2)',
                                borderColor: 'var(--border-hairline)',
                                color: 'var(--text-muted)',
                              }}
                              className="sticky left-0 z-30 border-r border-b text-[11px] font-num"
                            >
                              #
                            </th>
                            {frozenColIndices.map((colIdx) => renderHeaderCol(colIdx, true, frozenLeftOffsets[colIdx]))}
                            {leftSpacerW > 0 && (
                              <th
                                aria-hidden="true"
                                style={{ width: leftSpacerW, minWidth: leftSpacerW, maxWidth: leftSpacerW, padding: 0, border: 0 }}
                              />
                            )}
                            {scrollableColItems.map((vc) => renderHeaderCol(vc.index, false))}
                            {rightSpacerW > 0 && (
                              <th
                                aria-hidden="true"
                                style={{ width: rightSpacerW, minWidth: rightSpacerW, maxWidth: rightSpacerW, padding: 0, border: 0 }}
                              />
                            )}
                          </tr>
                        </thead>

                        <tbody>
                          {frozenRowItems.map(({ visIdx, rowNum }) =>
                            renderRowTr(rowNum, visIdx, true, 30 + visIdx * 28),
                          )}
                          {topSpacerH > 0 && (
                            <tr aria-hidden="true" style={{ height: topSpacerH }}>
                              <td colSpan={renderedColSpan} style={{ padding: 0, border: 0, height: topSpacerH }} />
                            </tr>
                          )}
                          {scrollableRowItems.map((vr) =>
                            renderRowTr(visibleRowNumbers[vr.index], vr.index, false, undefined),
                          )}
                          {bottomSpacerH > 0 && (
                            <tr aria-hidden="true" style={{ height: bottomSpacerH }}>
                              <td colSpan={renderedColSpan} style={{ padding: 0, border: 0, height: bottomSpacerH }} />
                            </tr>
                          )}
                        </tbody>
                      </table>
                    );
                  })()}
                </div>

                {historyOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40 bg-[#0B1F5C]/35 lg:hidden"
                      onClick={() => setHistoryOpen(false)}
                    />
                    <aside
                      data-testid="sheet-history-drawer"
                      className="fixed inset-y-0 right-0 z-50 w-[min(340px,92vw)] shadow-2xl lg:static lg:z-auto lg:w-80 lg:shadow-none shrink-0 border-l p-4 flex flex-col gap-3 overflow-y-auto text-xs"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-bold flex items-center gap-1.5">
                            <History className="w-4 h-4 text-[#0052FF]" />
                            <span>{t('history.title')}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setHistoryOpen(false)}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                          title={t('history.closeTitle')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <button
                        type="button"
                        data-testid="sheet-create-snapshot-btn"
                        onClick={handleCreateSnapshot}
                        disabled={creatingSnap}
                        className="studio-btn-primary w-full rounded-lg px-3 py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <History className="w-3.5 h-3.5" />
                        {creatingSnap ? t('history.savingSnapshot') : t('history.saveSnapshot')}
                      </button>

                      {historyError && (
                        <div className="rounded-lg border border-rose-300 bg-rose-500/10 p-2.5 text-rose-600 flex items-center justify-between gap-2">
                          <span>{historyError}</span>
                          <button
                            type="button"
                            onClick={openHistoryDrawer}
                            className="font-semibold underline shrink-0 cursor-pointer"
                          >
                            {t('header.status.retry')}
                          </button>
                        </div>
                      )}

                      {historyLoading ? (
                        <div className="py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                          {t('history.loading')}
                        </div>
                      ) : snapshots.length === 0 ? (
                        <div className="rounded-xl border p-6 text-center" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                          {t('history.empty')}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {snapshots.map((snap) => (
                            <div
                              key={snap.id}
                              data-testid={`sheet-snapshot-${snap.id}`}
                              className="rounded-xl border p-2.5 space-y-1.5"
                              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-[#0052FF]">{t('history.versionLabel', { version: snap.version_num })}</span>
                                <span className="text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                                  {formatDate(snap.created_at)}
                                </span>
                              </div>
                              <div className="text-[11px] font-medium truncate">{snap.summary || t('history.defaultSummary')}</div>
                              <div className="flex items-center justify-between text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                                <span>
                                  {t('history.metaCounts', { tabs: snap.tab_count, cells: snap.cell_count })}
                                  {snap.editor_name ? ` · ${snap.editor_name}` : ''}
                                </span>
                                <button
                                  type="button"
                                  data-testid={`sheet-restore-snapshot-${snap.id}`}
                                  disabled={restoringSnapId === snap.id}
                                  onClick={() => handleRestoreSnapshot(snap)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold text-[#0052FF] border-[#0052FF]/35 hover:bg-[var(--accent-soft)] cursor-pointer disabled:opacity-50"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  {restoringSnapId === snap.id ? t('history.restoring') : t('history.restore')}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </aside>
                  </>
                )}

                {chartOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40 bg-[#0B1F5C]/35 lg:hidden"
                    onClick={() => setChartOpen(false)}
                  />
                  <aside
                    data-testid="sheet-chart-panel"
                    className="fixed inset-y-0 right-0 z-50 w-[min(320px,92vw)] shadow-2xl lg:static lg:z-auto lg:w-80 lg:shadow-none shrink-0 border-l p-4 flex flex-col gap-3 overflow-y-auto text-xs"
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}
                  >
                  <div className="flex items-center justify-between">
                    <div className="font-bold flex items-center gap-1.5">
                      <BarChart3 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                      <span>{t('chart.title')}</span>
                    </div>
                    <button type="button" onClick={() => setChartOpen(false)} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    <div>
                      <label className="block text-[10px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('chart.labelCol')}</label>
                      <select value={chartLabelCol} onChange={(e) => setChartLabelCol(e.target.value)} className="studio-input w-full rounded px-2 py-1 text-xs">
                        {COLS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('chart.valueCol')}</label>
                      <select value={chartValueCol} onChange={(e) => setChartValueCol(e.target.value)} className="studio-input w-full rounded px-2 py-1 text-xs">
                        {COLS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('chart.typeLabel')}</label>
                      <select value={chartType} onChange={(e) => setChartType(e.target.value as 'bar' | 'line')} className="studio-input w-full rounded px-2 py-1 text-xs">
                        <option value="bar">{t('chart.typeBar')}</option>
                        <option value="line">{t('chart.typeLine')}</option>
                      </select>
                    </div>
                  </div>

                  {chartPoints.length === 0 ? (
                    <div className="rounded-xl border p-6 text-center" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                      {t('chart.empty', { labelCol: chartLabelCol, valueCol: chartValueCol })}
                    </div>
                  ) : (() => {
                    const maxVal = Math.max(1, ...chartPoints.map((p) => Math.abs(p.value)));
                    const width = 270;
                    const height = 160;
                    const pad = 20;
                    const stepX = chartPoints.length > 1 ? (width - pad * 2) / (chartPoints.length - 1) : 0;
                    const polyPts = chartPoints
                      .map((p, idx) => {
                        const x = chartPoints.length === 1 ? width / 2 : pad + idx * stepX;
                        const y = height - pad - (Math.max(0, p.value) / maxVal) * (height - pad * 2);
                        return `${x},${y}`;
                      })
                      .join(' ');
                    return (
                      <div className="space-y-3">
                        {chartType === 'line' ? (
                          <div className="rounded-xl border p-2" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
                            <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-40">
                              <polyline
                                fill="none"
                                stroke="var(--accent)"
                                strokeWidth="2.5"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                points={polyPts}
                              />
                              {chartPoints.map((p, idx) => {
                                const x = chartPoints.length === 1 ? width / 2 : pad + idx * stepX;
                                const y = height - pad - (Math.max(0, p.value) / maxVal) * (height - pad * 2);
                                return (
                                  <circle key={p.row} cx={x} cy={y} r="3.5" fill="var(--accent)">
                                    <title>{`${p.label}: ${formatNumber(p.value, undefined, sheetLocale)}`}</title>
                                  </circle>
                                );
                              })}
                            </svg>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {chartPoints.slice(0, 10).map((p) => {
                              const pct = Math.max(4, Math.round((Math.abs(p.value) / maxVal) * 100));
                              return (
                                <div key={p.row} className="space-y-0.5">
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="truncate" style={{ color: 'var(--text-secondary)' }}>{p.label}</span>
                                    <span className="tabular-nums font-semibold shrink-0">{formatNumber(p.value, { maximumFractionDigits: 2 }, sheetLocale)}</span>
                                  </div>
                                  <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--bg-surface-2)' }}>
                                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'var(--accent)' }} />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </aside>
                </>
              )}
              </div>

              {/* Bottom Sheet Tabs + Live Status Summary */}
              <footer
                className="h-9 shrink-0 px-3 border-t flex items-center justify-between gap-2 overflow-x-auto no-scrollbar"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
              >
                <div className="flex items-center gap-1 shrink-0">
                  {tabs.map((tab) => {
                    const active = tab.id === currentTab?.id;
                    return editingTabId === tab.id ? (
                      <input
                        key={tab.id}
                        autoFocus
                        value={tabNameDraft}
                        onChange={(e) => setTabNameDraft(e.target.value)}
                        onBlur={() => {
                          if (tabNameDraft.trim()) {
                            scheduleMetaSave({
                              ...doc,
                              tabs: tabs.map((x) => (x.id === tab.id ? { ...x, name: tabNameDraft.trim() } : x)),
                            });
                          }
                          setEditingTabId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur();
                        }}
                        className="px-2 py-0.5 rounded border border-[#0052FF] text-xs w-28 outline-none"
                        style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}
                      />
                    ) : (
                      <div key={tab.id} className="group flex items-center">
                        <button
                          type="button"
                          onClick={() => setActiveTabId(tab.id)}
                          onDoubleClick={() => {
                            setEditingTabId(tab.id);
                            setTabNameDraft(tab.name);
                          }}
                          data-testid={`sheet-tab-${tab.id}`}
                          className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer shrink-0 ${
                            active ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                          }`}
                          title={t('tabs.renameTitle')}
                        >
                          {tab.name}
                        </button>
                        {active && (
                          <button
                            type="button"
                            onClick={() => {
                              const dupId = `tab-${Date.now()}`;
                              const dup: SheetTab = {
                                ...tab,
                                id: dupId,
                                name: `${tab.name} (2)`,
                                cells: { ...(tab.cells || {}) },
                              };
                              try {
                                const yCells = sheetYdoc.getMap<string>('cells');
                                sheetYdoc.transact(() => {
                                  for (const [coord, val] of Object.entries(dup.cells)) {
                                    yCells.set(`${dupId}:${coord}`, JSON.stringify(val));
                                  }
                                }, 'local');
                              } catch {}
                              scheduleMetaSave({ ...doc, tabs: [...tabs, dup] });
                              setActiveTabId(dup.id);
                            }}
                            className="p-0.5 text-slate-400 hover:text-[#0052FF] cursor-pointer"
                            title={t('tabs.duplicateTitle')}
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                        )}
                        {tabs.length > 1 && active && (
                          <button
                            type="button"
                            onClick={() => {
                              const nextTabs = tabs.filter((x) => x.id !== tab.id);
                              scheduleMetaSave({ ...doc, tabs: nextTabs });
                              setActiveTabId(nextTabs[0].id);
                            }}
                            className="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title={t('tabs.deleteTitle')}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    data-testid="sheet-add-tab-btn"
                    onClick={() => {
                      const newTab: SheetTab = { id: `tab-${Date.now()}`, name: t('defaults.newTabName', { index: tabs.length + 1 }), cells: {} };
                      scheduleMetaSave({ ...doc, tabs: [...tabs, newTab] });
                      setActiveTabId(newTab.id);
                    }}
                    className="px-2 py-1 rounded-md text-xs font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('tabs.addSheet')}
                  </button>
                </div>

                {colStats && (
                  <div className="hidden sm:flex items-center gap-3 text-[11px] font-num shrink-0" style={{ color: 'var(--text-muted)' }}>
                    <span>{colStats.label}</span>
                    <span>{t('footer.stats.count', { count: colStats.count })}</span>
                    <span>{t('footer.stats.sum', { value: formatNumber(colStats.sum, { maximumFractionDigits: 2 }, sheetLocale) })}</span>
                    <span>{t('footer.stats.avg', { value: formatNumber(colStats.avg, { maximumFractionDigits: 2 }, sheetLocale) })}</span>
                  </div>
                )}
              </footer>
            </>
          ) : loadError ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <AlertTriangle className="w-5 h-5 text-rose-500" />
              <span>{loadError}</span>
              <button
                type="button"
                onClick={() => loadSelectedSheet(selectedSheetId)}
                className="px-3 py-1 rounded-lg border text-xs font-semibold text-[#0052FF] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('header.status.retry')}
              </button>
            </div>
          ) : (
            <div className="h-full flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('grid.loading')}
            </div>
          )}
        </section>
      </div>

      {contextMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => {
              setContextMenu(null);
              focusGrid();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu(null);
              focusGrid();
            }}
          />
          <div
            data-testid="sheet-context-menu"
            style={{
              left: Math.min(contextMenu.x, typeof window !== 'undefined' ? window.innerWidth - 210 : contextMenu.x),
              top: Math.min(contextMenu.y, typeof window !== 'undefined' ? window.innerHeight - 300 : contextMenu.y),
            }}
            className="studio-popover fixed z-50 w-48 rounded-xl p-1.5 shadow-xl text-xs space-y-0.5"
          >
            <button
              type="button"
              onClick={() => {
                copySelection('copy');
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-2"><Copy className="w-3.5 h-3.5" /> {t('contextMenu.copy')}</span>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Ctrl+C</span>
            </button>
            <button
              type="button"
              onClick={() => {
                copySelection('cut');
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-2"><Scissors className="w-3.5 h-3.5" /> {t('contextMenu.cut')}</span>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Ctrl+X</span>
            </button>
            <button
              type="button"
              onClick={() => {
                pasteFromClipboard();
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-2"><ClipboardPaste className="w-3.5 h-3.5" /> {t('contextMenu.paste')}</span>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Ctrl+V</span>
            </button>
            <div className="my-1 border-t" style={{ borderColor: 'var(--border-hairline)' }} />
            <button
              type="button"
              onClick={() => {
                const ref = parseCellRef(contextMenu.coord);
                if (ref) commitTabCells(insertRowAt(cells, ref.row));
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Rows className="w-3.5 h-3.5" /> {t('ribbon.insertRowAbove')}
            </button>
            <button
              type="button"
              onClick={() => {
                const ref = parseCellRef(contextMenu.coord);
                if (ref) commitTabCells(deleteRowAt(cells, ref.row));
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> {t('ribbon.deleteRow')}
            </button>
            <button
              type="button"
              onClick={() => {
                const ref = parseCellRef(contextMenu.coord);
                if (ref) commitTabCells(insertColAt(cells, ref.col));
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Columns className="w-3.5 h-3.5" /> {t('ribbon.insertColLeft')}
            </button>
            <button
              type="button"
              onClick={() => {
                const ref = parseCellRef(contextMenu.coord);
                if (ref) commitTabCells(deleteColAt(cells, ref.col));
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> {t('ribbon.deleteCol')}
            </button>
            <div className="my-1 border-t" style={{ borderColor: 'var(--border-hairline)' }} />
            <button
              type="button"
              onClick={() => {
                clearSelectedRange();
                setContextMenu(null);
                focusGrid();
              }}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5" /> {t('contextMenu.clearContent')}
            </button>
          </div>
        </>
      )}
    </div>
  );
};
