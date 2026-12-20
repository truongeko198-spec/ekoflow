import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  CalendarDays,
  CheckSquare,
  Clock,
  CornerDownLeft,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Flame,
  GitBranch,
  HardDrive,
  Hash,
  LayoutGrid,
  Mail,
  MessageSquare,
  Rocket,
  Search,
  Table2,
  Target,
  User as UserIcon,
  X,
} from 'lucide-react';
import { api, formatTimeShort } from '../api';
import { EKO_EASE, EKO_SPRING, EmptyState, SegmentedTabs } from './ui';
import { popModalStack, pushModalStack } from './ui/motionTokens';
import type { NavTab } from '../types';

export interface UnifiedResultItem {
  type:
    | 'message'
    | 'channel'
    | 'task'
    | 'doc'
    | 'approval'
    | 'file'
    | 'person'
    | 'email'
    | 'sheet'
    | 'base'
    | 'base_table'
    | 'base_record'
    | 'event'
    | 'okr'
    | 'moment'
    | 'lingo';
  id: string;
  title: string;
  subtitle?: string;
  snippet?: string;
  target_tab?: NavTab;
  target_id?: string;
  channel_id?: string;
  topic_id?: string;
  created_at?: string | null;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectChannel: (channelId: string) => void;
  onNavigateTab: (tab: NavTab) => void;
  onOpenTarget?: (item: UnifiedResultItem) => void;
}

type SearchFilterType =
  | 'all'
  | 'message'
  | 'task'
  | 'doc'
  | 'email'
  | 'sheet'
  | 'base'
  | 'approval'
  | 'file'
  | 'event'
  | 'okr'
  | 'moment'
  | 'lingo'
  | 'person';

const RECENT_SEARCH_KEY = 'ekoflow_recent_searches';

function loadRecentSearches(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCH_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(q: string): string[] {
  const clean = q.trim();
  if (!clean || typeof window === 'undefined') return loadRecentSearches();
  const next = [clean, ...loadRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
  try {
    window.localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

function highlightMatch(text: string, q: string): React.ReactNode {
  const needle = q.trim();
  if (!needle || !text) return text;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(re);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    part.toLowerCase() === needle.toLowerCase() ? (
      <mark key={idx} className="bg-amber-200/70 dark:bg-amber-500/30 text-inherit rounded px-0.5">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    ),
  );
}

const GROUP_ORDER: UnifiedResultItem['type'][] = [
  'person',
  'channel',
  'message',
  'task',
  'approval',
  'event',
  'okr',
  'doc',
  'file',
  'email',
  'sheet',
  'base',
  'base_table',
  'base_record',
  'moment',
  'lingo',
];

function stripLeadingEmoji(raw: string): string {
  const cleaned = raw
    .replace(/^(?:[\d#*]\uFE0F?\u20E3|[\p{Emoji_Presentation}\p{Extended_Pictographic}]|\uFE0F|\u200D|\s)+/u, '')
    .trim();
  return cleaned || raw;
}

function normalizeLegacySearch(res: any, filter: SearchFilterType, sheetFallbackLabel: string): UnifiedResultItem[] {
  const items: UnifiedResultItem[] = [];
  if (filter === 'all' || filter === 'file') {
    for (const f of res?.cloudFiles || []) {
      items.push({ type: 'file', id: f.id, title: f.name, subtitle: `v${f.current_version_num || 1}` });
    }
  }
  if (filter === 'all' || filter === 'task') {
    for (const t of res?.tasks || []) {
      items.push({ type: 'task', id: t.id, title: t.title, subtitle: t.status });
    }
  }
  if (filter === 'all' || filter === 'doc') {
    for (const d of res?.docs || []) {
      items.push({ type: 'doc', id: d.id, title: d.title, subtitle: d.category });
    }
  }
  if (filter === 'all' || filter === 'message') {
    for (const m of res?.messages || []) {
      items.push({ type: 'message', id: m.id, title: m.content, channel_id: m.channel_id, created_at: m.created_at });
    }
  }
  if (filter === 'all' || filter === 'email') {
    for (const em of res?.emails || []) {
      items.push({ type: 'email', id: em.id, title: em.subject, subtitle: em.from_name });
    }
  }
  if (filter === 'all' || filter === 'sheet') {
    for (const s of res?.spreadsheets || []) {
      items.push({ type: 'sheet', id: s.id, title: s.title, subtitle: s.folder || sheetFallbackLabel });
    }
  }
  if (filter === 'all' || filter === 'base') {
    for (const b of res?.baseTables || []) {
      items.push({ type: 'base', id: b.id, title: b.name, subtitle: 'EkoBase' });
    }
  }
  return items;
}

/** Global quick search & navigation palette querying /api/search/unified. */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onSelectChannel,
  onNavigateTab,
  onOpenTarget,
}) => {
  const { t } = useTranslation('shell');
  const paletteId = useId();
  const [query, setQuery] = useState('');
  const [activeType, setActiveType] = useState<SearchFilterType>('all');
  const [results, setResults] = useState<UnifiedResultItem[]>([]);
  const [scanCapped, setScanCapped] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const filterTabs = useMemo<{ id: SearchFilterType; label: string }[]>(
    () => [
      { id: 'all', label: t('search.filters.all') },
      { id: 'message', label: t('search.filters.message') },
      { id: 'task', label: t('search.filters.task') },
      { id: 'doc', label: t('search.filters.doc') },
      { id: 'email', label: t('search.filters.email') },
      { id: 'event', label: t('search.filters.event') },
      { id: 'approval', label: t('search.filters.approval') },
      { id: 'okr', label: t('search.filters.okr') },
      { id: 'file', label: t('search.filters.file') },
      { id: 'sheet', label: t('search.filters.sheet') },
      { id: 'base', label: t('search.filters.base') },
      { id: 'moment', label: t('search.filters.moment') },
      { id: 'lingo', label: t('search.filters.lingo') },
      { id: 'person', label: t('search.filters.person') },
    ],
    [t],
  );

  const quickShortcuts = useMemo<
    { tab: NavTab; label: string; icon: React.ComponentType<{ className?: string; strokeWidth?: number }> }[]
  >(
    () => [
      { tab: 'home', label: t('search.shortcuts.home'), icon: LayoutGrid },
      { tab: 'chat', label: t('search.shortcuts.chat'), icon: MessageSquare },
      { tab: 'mail', label: t('search.shortcuts.mail'), icon: Mail },
      { tab: 'tasks', label: t('search.shortcuts.tasks'), icon: CheckSquare },
      { tab: 'approvals', label: t('search.shortcuts.approvals'), icon: FileCheck2 },
      { tab: 'notes', label: t('search.shortcuts.notes'), icon: FileText },
      { tab: 'sheets', label: t('search.shortcuts.sheets'), icon: FileSpreadsheet },
      { tab: 'base', label: t('search.shortcuts.base'), icon: Table2 },
      { tab: 'cloud', label: t('search.shortcuts.cloud'), icon: HardDrive },
    ],
    [t],
  );

  const groupMeta = useMemo<
    Record<
      UnifiedResultItem['type'],
      { label: string; icon: React.ComponentType<{ className?: string; strokeWidth?: number }>; color: string }
    >
  >(
    () => ({
      message: { label: t('search.groups.message'), icon: MessageSquare, color: 'var(--accent)' },
      channel: { label: t('search.groups.channel'), icon: Hash, color: 'var(--accent)' },
      task: { label: t('search.groups.task'), icon: CheckSquare, color: 'var(--success)' },
      doc: { label: t('search.groups.doc'), icon: FileText, color: 'var(--warning)' },
      approval: { label: t('search.groups.approval'), icon: FileCheck2, color: 'var(--accent)' },
      event: { label: t('search.groups.event'), icon: CalendarDays, color: 'var(--accent)' },
      okr: { label: t('search.groups.okr'), icon: Target, color: 'var(--success)' },
      file: { label: t('search.groups.file'), icon: HardDrive, color: 'var(--accent)' },
      person: { label: t('search.groups.person'), icon: UserIcon, color: 'var(--text-secondary)' },
      email: { label: t('search.groups.email'), icon: Mail, color: 'var(--accent)' },
      sheet: { label: t('search.groups.sheet'), icon: FileSpreadsheet, color: 'var(--success)' },
      base: { label: t('search.groups.base'), icon: Table2, color: 'var(--accent)' },
      base_table: { label: t('search.groups.baseTable'), icon: Table2, color: 'var(--accent)' },
      base_record: { label: t('search.groups.baseRecord'), icon: Table2, color: 'var(--accent)' },
      moment: { label: t('search.groups.moment'), icon: Flame, color: 'var(--warning)' },
      lingo: { label: t('search.groups.lingo'), icon: BookOpen, color: 'var(--accent)' },
    }),
    [t],
  );

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveType('all');
      setResults([]);
      setSearchError(null);
      setSelectedIdx(0);
      return;
    }
    setRecentSearches(loadRecentSearches());
    pushModalStack(paletteId);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(raf);
      popModalStack(paletteId);
    };
  }, [open, paletteId]);

  useEffect(() => {
    if (!open) return;
    setSelectedIdx(0);
    setSearchError(null);
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        // Queries /api/search/unified via api.unifiedSearch
        const res = await api.unifiedSearch(q, activeType);
        if (!cancelled) {
          const list = Array.isArray(res?.results) ? res.results : [];
          setResults(list);
          setScanCapped(Boolean(res?.message_scan_capped));
          setSelectedIdx(0);
        }
      } catch {
        try {
          const legacy = await api.search(q);
          if (!cancelled) {
            setResults(normalizeLegacySearch(legacy, activeType, t('search.legacySheetFallback')));
            setScanCapped(Boolean(legacy?.message_scan_capped));
            setSelectedIdx(0);
          }
        } catch {
          if (!cancelled) {
            setResults([]);
            setSearchError(t('search.error'));
          }
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 160);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, activeType, t]);

  const groupedResults = useMemo(() => {
    const groups: { type: UnifiedResultItem['type']; items: UnifiedResultItem[] }[] = [];
    for (const type of GROUP_ORDER) {
      const matched = results.filter((r) => r.type === type);
      if (matched.length > 0) groups.push({ type, items: matched });
    }
    return groups;
  }, [results]);

  const flatResults = useMemo(
    () => groupedResults.flatMap((g) => g.items),
    [groupedResults],
  );

  const hasQuery = query.trim().length > 0;
  const activeListLength = hasQuery ? flatResults.length : quickShortcuts.length;

  useEffect(() => {
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  async function activateResult(item: UnifiedResultItem) {
    if (query.trim()) {
      setRecentSearches(saveRecentSearch(query));
    }
    if (onOpenTarget) {
      onOpenTarget(item);
      onClose();
      return;
    }
    if (item.type === 'message' && item.channel_id) {
      onSelectChannel(item.channel_id);
      onClose();
      return;
    }
    if (item.type === 'channel') {
      onSelectChannel(item.target_id || item.id);
      onClose();
      return;
    }
    if (item.type === 'person') {
      try {
        const dm = await api.createDm(item.id);
        if (dm?.id) {
          onSelectChannel(dm.id);
          onClose();
          return;
        }
      } catch {
        // Fallback to chat tab
      }
      onNavigateTab('chat');
      onClose();
      return;
    }
    const tabMap: Record<UnifiedResultItem['type'], NavTab> = {
      message: 'chat',
      channel: 'chat',
      person: 'chat',
      task: 'tasks',
      doc: 'notes',
      approval: 'approvals',
      event: 'calendar',
      okr: 'goals',
      file: 'cloud',
      email: 'mail',
      sheet: 'sheets',
      base: 'base',
      base_table: 'base',
      base_record: 'base',
      moment: 'moments',
      lingo: 'lingo',
    };
    onNavigateTab(item.target_tab || tabMap[item.type] || 'home');
    onClose();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (activeListLength > 0) {
        setSelectedIdx((prev) => (prev + 1) % activeListLength);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (activeListLength > 0) {
        setSelectedIdx((prev) => (prev - 1 + activeListLength) % activeListLength);
      }
      return;
    }
    if (e.key === 'Enter') {
      if ((e.target as HTMLElement | null)?.closest('[role="tablist"]')) return;
      if (activeListLength === 0) return;
      e.preventDefault();
      if (hasQuery) {
        const target = flatResults[selectedIdx];
        if (target) activateResult(target);
      } else {
        const shortcut = quickShortcuts[selectedIdx];
        if (shortcut) {
          onNavigateTab(shortcut.tab);
          onClose();
        }
      }
    }
  }

  let runningFlatIndex = -1;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="cmd-palette-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EKO_EASE }}
          className="fixed inset-0 z-[75] flex items-start justify-center pt-[9vh] px-4 bg-[#0B101D]/45 backdrop-blur-[1px]"
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={t('search.dialogAriaLabel')}
            initial={{ opacity: 0, scale: 0.98, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: -4 }}
            transition={EKO_SPRING}
            onKeyDown={handleKeyDown}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] shadow-[var(--shadow-popover)] overflow-hidden"
          >
            {/* Search Input Header */}
            <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border-hairline)]">
              <Search className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
              <input
                ref={inputRef}
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIdx(0);
                  setSearchError(null);
                }}
                placeholder={t('search.placeholder')}
                className="flex-1 bg-transparent outline-none text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setSelectedIdx(0);
                    setSearchError(null);
                  }}
                  className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 py-0.5 rounded hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                >
                  {t('search.clear')}
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label={t('search.closeAriaLabel')}
                className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer eko-focus"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            {/* Filter Segmented Tabs */}
            <div className="px-3 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-2)]/60 overflow-x-auto no-scrollbar">
              <SegmentedTabs
                items={filterTabs}
                value={activeType}
                onChange={(tabVal) => {
                  setActiveType(tabVal);
                  setSelectedIdx(0);
                }}
                layoutId="cmd-palette-filter"
                ariaLabel={t('search.filterAriaLabel')}
              />
            </div>

            {/* Results / Quick Jump Area */}
            <div className="max-h-[54vh] overflow-y-auto p-2.5 space-y-3">
              {searching && (
                <div className="text-xs px-3 py-2 text-[var(--text-muted)]">
                  {t('search.searching')}
                </div>
              )}

              {hasQuery && !searching && !searchError && scanCapped && (
                <div className="text-[11px] px-3 py-1.5 text-[var(--text-muted)]" role="note">
                  {t('search.messageScanCapped')}
                </div>
              )}

              {hasQuery && !searching && searchError && (
                <div className="flex items-center gap-2 rounded-xl px-3.5 py-3 text-xs bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]">
                  <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span>{searchError}</span>
                </div>
              )}

              {hasQuery && !searching && !searchError && flatResults.length === 0 && (
                <EmptyState
                  compact
                  icon={Search}
                  title={t('search.emptyTitle')}
                  description={t('search.emptyDescription', { query: query.trim() })}
                />
              )}

              {hasQuery &&
                groupedResults.map((group) => {
                  const meta = groupMeta[group.type];
                  const Icon = meta.icon;
                  return (
                    <div key={group.type}>
                      <div className="text-[10.5px] font-bold uppercase tracking-wider px-2.5 py-1 text-[var(--text-muted)] flex items-center justify-between">
                        <span>{meta.label}</span>
                        <span className="tabular-nums">{group.items.length}</span>
                      </div>
                      <div className="space-y-0.5">
                        {group.items.map((item) => {
                          runningFlatIndex += 1;
                          const idx = runningFlatIndex;
                          const isSelected = idx === selectedIdx;
                          const displayTitle =
                            item.type === 'doc' ? stripLeadingEmoji(item.title) : item.title;
                          return (
                            <button
                              key={`${item.type}-${item.id}`}
                              ref={(el) => {
                                itemRefs.current[idx] = el;
                              }}
                              type="button"
                              onMouseEnter={() => setSelectedIdx(idx)}
                              onClick={() => activateResult(item)}
                              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left cursor-pointer transition ${
                                isSelected
                                  ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'hover:bg-[var(--bg-surface-hover)]'
                              }`}
                            >
                              <Icon
                                className="w-4 h-4 shrink-0"
                                strokeWidth={1.75}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                  {highlightMatch(displayTitle, query)}
                                </div>
                                {(item.subtitle || item.snippet) && (
                                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                                    {highlightMatch(item.snippet || item.subtitle || '', query)}
                                  </div>
                                )}
                              </div>
                              {item.created_at && (
                                <span className="text-[10.5px] text-[var(--text-muted)] tabular-nums shrink-0">
                                  {formatTimeShort(item.created_at)}
                                </span>
                              )}
                              {isSelected && (
                                <CornerDownLeft
                                  className="w-3.5 h-3.5 text-[var(--accent)] shrink-0"
                                  strokeWidth={1.75}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

              {!hasQuery && (
                <div className="space-y-3">
                  {recentSearches.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between px-2 pb-1.5">
                        <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                          {t('search.recentTitle')}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            window.localStorage.removeItem(RECENT_SEARCH_KEY);
                            setRecentSearches([]);
                          }}
                          className="text-[11px] text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          {t('search.clear')}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5 px-1">
                        {recentSearches.map((recent) => (
                          <button
                            key={recent}
                            type="button"
                            onClick={() => setQuery(recent)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-[var(--bg-surface-2)] hover:bg-[var(--accent-soft)] text-[var(--text-secondary)] hover:text-[var(--accent)] border border-[var(--border-hairline)] cursor-pointer transition"
                          >
                            <Clock className="w-3 h-3" />
                            <span>{recent}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div>
                    <div className="text-[10.5px] font-bold uppercase tracking-wider px-2 pb-1.5 text-[var(--text-muted)]">
                      {t('search.quickActionsTitle')}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onNavigateTab('home');
                          onClose();
                          window.setTimeout(() => {
                            window.dispatchEvent(new CustomEvent('ekoflow:open-bundle-launcher'));
                          }, 80);
                        }}
                        className="p-2.5 rounded-xl text-xs font-bold text-left flex items-center gap-2 border border-[#0052FF]/30 bg-[#F0F5FF]/70 dark:bg-[#0052FF]/15 text-[#0052FF] hover:bg-[#F0F5FF] cursor-pointer"
                      >
                        <Rocket className="w-4 h-4 shrink-0" />
                        <span className="truncate">{t('search.quickActions.bundleLauncher')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onNavigateTab('approvals');
                          onClose();
                        }}
                        className="p-2.5 rounded-xl text-xs font-semibold text-left flex items-center gap-2 border bg-[var(--bg-surface-2)]/60 border-[var(--border-hairline)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                      >
                        <GitBranch className="w-4 h-4 text-[#0052FF] shrink-0" />
                        <span className="truncate">{t('search.quickActions.approvalBuilder')}</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="text-[10.5px] font-bold uppercase tracking-wider px-2 pb-1.5 text-[var(--text-muted)]">
                      {t('search.jumpToModuleTitle')}
                    </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {quickShortcuts.map((sc, idx) => {
                      const Icon = sc.icon;
                      const isSelected = idx === selectedIdx;
                      return (
                        <button
                          key={sc.tab}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setSelectedIdx(idx)}
                          onClick={() => {
                            onNavigateTab(sc.tab);
                            onClose();
                          }}
                          className={`p-2.5 rounded-xl text-xs font-semibold text-left flex items-center gap-2 border cursor-pointer transition ${
                            isSelected
                              ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]'
                              : 'bg-[var(--bg-surface-2)]/60 border-[var(--border-hairline)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                          <span className="truncate">{sc.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  </div>
                </div>
              )}
            </div>

            {/* Keyboard Footer Hint */}
            <div className="px-4 py-2 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-2)]/50 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <div className="flex items-center gap-3 tabular-nums">
                <span>{t('search.hints.navigate')}</span>
                <span>{t('search.hints.open')}</span>
                <span>{t('search.hints.close')}</span>
              </div>
              <span className="tabular-nums">Ctrl + K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
