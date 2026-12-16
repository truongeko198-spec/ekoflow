import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'motion/react';
import {
  LayoutGrid,
  HardDrive,
  MessageSquare,
  Mail,
  CheckSquare,
  Clock,
  FileText,
  FileSpreadsheet,
  Table2,
  CalendarDays,
  Shield,
  Search,
  Sun,
  Moon,
  Plus,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Building2,
  Bell,
  CheckCheck,
  FileCheck2,
  Target,
  Video,
  Users,
  ChevronDown,
  ChevronRight,
  Keyboard,
  Bookmark,
  Flame,
  BookOpen,
  AlarmClock,
  Circle,
  CheckCircle2,
} from 'lucide-react';
import { api, formatTimeShort } from '../api';
import { vnTodayIso } from '../utils/vnDate';
import { EKO_EASE, EKO_SPRING } from './ui';
import { ProfilePopover } from './ProfilePopover';
import { EkoAppTileIcon, EkoNavIcon } from './icons/EkoAppIcons';
import type {
  NavTab,
  NotificationItem,
  NotificationPreferences,
  Organization,
  OrganizationSummary,
  SavedAccountEntry,
  ThemeMode,
  User,
} from '../types';

interface AppShellProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  openTabs: NavTab[];
  onCloseTab: (tab: NavTab) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  currentUser: User | null;
  organization: Organization | null;
  organizations?: OrganizationSummary[];
  users: User[];
  savedAccounts: SavedAccountEntry[];
  canOpenAdmin: boolean;
  onDemoSwitch: (userId: string) => void;
  onSwitchSavedAccount: (token: string) => Promise<void>;
  onAddAccount: (email: string, password: string) => Promise<void>;
  onProfileUpdated: (user: User) => void;
  onOpenWorkspaceModal?: () => void;
  onLogout: () => void;
  onOpenSearch: () => void;
  onOpenFavorites?: () => void;
  onOpenShortcuts?: () => void;
  onQuickCreate: (kind: 'mail' | 'sheet' | 'base' | 'doc' | 'task' | 'call') => void;
  unreadTotal: number;
  unreadMailCount: number;
  openTasksCount?: number;
  notifications?: NotificationItem[];
  unreadNotificationCount?: number;
  pendingApprovalsCount?: number;
  hasActiveCall?: boolean;
  onMarkNotificationRead?: (id: string, isRead?: boolean) => void | Promise<void>;
  onSnoozeNotification?: (id: string, snoozedUntil: string | null) => void | Promise<void>;
  onMarkAllNotificationsRead?: () => void;
  onNotificationPrefsUpdated?: (prefs: NotificationPreferences) => void;
  onOpenNotificationTarget?: (n: NotificationItem) => void;
  wsConnected: boolean;
  isOnline?: boolean;
  outboxCount?: number;
  children: React.ReactNode;
}

interface NavItemMeta {
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<any>;
}

const VALID_NAV_IDS: Set<NavTab> = new Set([
  'chat',
  'mail',
  'meetings',
  'calendar',
  'notes',
  'base',
  'workplace',
  'contacts',
  'moments',
  'lingo',
  'tasks',
  'sheets',
  'cloud',
  'home',
  'approvals',
  'attendance',
  'goals',
  'admin',
]);

const DEFAULT_MOBILE_BAR_TABS: NavTab[] = ['chat', 'calendar', 'workplace', 'notes', 'contacts'];
const DEFAULT_RECENT_TABS: NavTab[] = ['attendance', 'sheets', 'mail', 'approvals'];
const MOBILE_BAR_STORAGE_KEY = 'ekoflow_mobile_bar_tabs';
const MOBILE_RECENT_STORAGE_KEY = 'ekoflow_recent_nav';

function loadStoredTabs(key: string, fallback: NavTab[], maxLen: number): NavTab[] {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    const filtered = parsed.filter((id): id is NavTab => typeof id === 'string' && VALID_NAV_IDS.has(id as NavTab));
    return filtered.length > 0 ? filtered.slice(0, maxLen) : fallback;
  } catch {
    return fallback;
  }
}

export const AppShell: React.FC<AppShellProps> = ({
  activeTab,
  onTabChange,
  theme,
  onToggleTheme,
  currentUser,
  organization,
  users,
  savedAccounts,
  canOpenAdmin,
  onDemoSwitch,
  onSwitchSavedAccount,
  onAddAccount,
  onProfileUpdated,
  onOpenWorkspaceModal,
  onLogout,
  onOpenSearch,
  onOpenFavorites,
  onOpenShortcuts,
  onQuickCreate,
  unreadTotal,
  unreadMailCount,
  openTasksCount = 0,
  notifications = [],
  unreadNotificationCount = 0,
  pendingApprovalsCount = 0,
  hasActiveCall = false,
  onMarkNotificationRead,
  onSnoozeNotification,
  onMarkAllNotificationsRead,
  onNotificationPrefsUpdated,
  onOpenNotificationTarget,
  wsConnected,
  isOnline = true,
  outboxCount = 0,
  children,
}) => {
  const { t } = useTranslation('shell');

  const desktopPrimaryNav = useMemo<NavItemMeta[]>(
    () => [
      { id: 'chat', label: t('nav.chat.label'), shortLabel: t('nav.chat.short'), icon: MessageSquare },
      { id: 'mail', label: t('nav.mail.label'), shortLabel: t('nav.mail.short'), icon: Mail },
      { id: 'meetings', label: t('nav.meetings.label'), shortLabel: t('nav.meetings.short'), icon: Video },
      { id: 'calendar', label: t('nav.calendar.label'), shortLabel: t('nav.calendar.short'), icon: CalendarDays },
      { id: 'notes', label: t('nav.notes.label'), shortLabel: t('nav.notes.short'), icon: FileText },
      { id: 'base', label: t('nav.base.label'), shortLabel: t('nav.base.short'), icon: Table2 },
      { id: 'workplace', label: t('nav.workplace.label'), shortLabel: t('nav.workplace.short'), icon: LayoutGrid },
      { id: 'contacts', label: t('nav.contacts.label'), shortLabel: t('nav.contacts.short'), icon: Users },
    ],
    [t],
  );

  const desktopMoreNav = useMemo<NavItemMeta[]>(
    () => [
      { id: 'moments', label: t('nav.moments.label'), shortLabel: t('nav.moments.short'), icon: Flame },
      { id: 'lingo', label: t('nav.lingo.label'), shortLabel: t('nav.lingo.short'), icon: BookOpen },
      { id: 'tasks', label: t('nav.tasks.label'), shortLabel: t('nav.tasks.short'), icon: CheckSquare },
      { id: 'sheets', label: t('nav.sheets.label'), shortLabel: t('nav.sheets.short'), icon: FileSpreadsheet },
      { id: 'cloud', label: t('nav.cloud.label'), shortLabel: t('nav.cloud.short'), icon: HardDrive },
      { id: 'home', label: t('nav.home.label'), shortLabel: t('nav.home.short'), icon: Clock },
    ],
    [t],
  );

  const desktopPinnedApps = useMemo<NavItemMeta[]>(
    () => [
      { id: 'approvals', label: t('nav.approvals.label'), shortLabel: t('nav.approvals.short'), icon: FileCheck2 },
      { id: 'attendance', label: t('nav.attendance.label'), shortLabel: t('nav.attendance.short'), icon: Clock },
      { id: 'goals', label: t('nav.goals.label'), shortLabel: t('nav.goals.short'), icon: Target },
      { id: 'admin', label: t('nav.admin.label'), shortLabel: t('nav.admin.short'), icon: Shield },
    ],
    [t],
  );

  const allNav = useMemo<NavItemMeta[]>(
    () => [...desktopPrimaryNav, ...desktopMoreNav, ...desktopPinnedApps],
    [desktopPrimaryNav, desktopMoreNav, desktopPinnedApps],
  );

  const [collapsed, setCollapsed] = useState(false);
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(true);
  const [userPopover, setUserPopover] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifFilterMode, setNotifFilterMode] = useState<'all' | 'unread' | 'mentions'>('all');
  const [notifModuleFilter, setNotifModuleFilter] = useState<string>('');
  const [notifItems, setNotifItems] = useState<NotificationItem[]>(notifications);
  const [notifHasMore, setNotifHasMore] = useState(false);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);

  const loadNotifs = async (offset = 0, append = false) => {
    setNotifLoading(true);
    setNotifError(null);
    try {
      const res = await api.getNotifications({
        limit: 30,
        offset,
        module: notifModuleFilter || undefined,
        unread: notifFilterMode === 'unread',
        mentions: notifFilterMode === 'mentions',
      });
      const rows = Array.isArray(res?.notifications) ? res.notifications : [];
      setNotifItems((prev) => (append ? [...prev, ...rows.filter((r) => !prev.some((p) => p.id === r.id))] : rows));
      setNotifHasMore(Boolean(res?.has_more));
    } catch (err) {
      setNotifError(err instanceof Error ? err.message : t('notifications.loadError'));
    } finally {
      setNotifLoading(false);
    }
  };

  useEffect(() => {
    if (!notifOpen) {
      if (notifFilterMode === 'all' && !notifModuleFilter) {
        setNotifItems(notifications);
      }
      return;
    }
    void loadNotifs(0, false);
  }, [notifOpen, notifFilterMode, notifModuleFilter]);

  useEffect(() => {
    if (notifOpen && notifFilterMode === 'all' && !notifModuleFilter) {
      setNotifItems((prev) => {
        if (prev.length === 0) return notifications;
        const map = new Map(prev.map((p) => [p.id, p]));
        for (const n of notifications) map.set(n.id, n);
        return Array.from(map.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
      });
    }
  }, [notifications]);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobileEditBar, setMobileEditBar] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const isNarrow = window.innerWidth < 768;
      const diff = window.innerHeight - vv.height;
      setKeyboardOpen(isNarrow && diff > 140);
    };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, []);
  const [mobileBarTabs, setMobileBarTabs] = useState<NavTab[]>(() =>
    loadStoredTabs(MOBILE_BAR_STORAGE_KEY, DEFAULT_MOBILE_BAR_TABS, 5),
  );
  const [recentTabs, setRecentTabs] = useState<NavTab[]>(() =>
    loadStoredTabs(MOBILE_RECENT_STORAGE_KEY, DEFAULT_RECENT_TABS, 6),
  );

  const availableNav = useMemo(
    () => allNav.filter((item) => item.id !== 'admin' || canOpenAdmin),
    [allNav, canOpenAdmin],
  );

  const visiblePinnedApps = useMemo(
    () => desktopPinnedApps.filter((item) => item.id !== 'admin' || canOpenAdmin),
    [desktopPinnedApps, canOpenAdmin],
  );

  const sanitizeMobileBarTabs = useMemo(
    () => mobileBarTabs.filter((id) => id !== 'admin' || canOpenAdmin),
    [mobileBarTabs, canOpenAdmin],
  );

  const mobileMoreGridItems = useMemo(
    () => availableNav.filter((item) => !sanitizeMobileBarTabs.includes(item.id)),
    [availableNav, sanitizeMobileBarTabs],
  );

  const getNavBadge = (id: NavTab): number => {
    if (id === 'chat') return unreadTotal;
    if (id === 'mail') return unreadMailCount;
    if (id === 'tasks') return openTasksCount;
    if (id === 'approvals') return pendingApprovalsCount;
    return 0;
  };

  const mobileMoreAggregatedBadge = useMemo(
    () => mobileMoreGridItems.reduce((sum, item) => sum + getNavBadge(item.id), 0),
    [mobileMoreGridItems, unreadTotal, unreadMailCount, openTasksCount, pendingApprovalsCount],
  );

  const handleSelectTab = (tab: NavTab) => {
    onTabChange(tab);
    setRecentTabs((prev) => {
      const next = [tab, ...prev.filter((t) => t !== tab)].slice(0, 6);
      try {
        window.localStorage.setItem(MOBILE_RECENT_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const updateMobileBarTabs = (next: NavTab[]) => {
    const clean = next.slice(0, 5);
    setMobileBarTabs(clean);
    try {
      window.localStorage.setItem(MOBILE_BAR_STORAGE_KEY, JSON.stringify(clean));
    } catch {}
  };

  useEffect(() => {
    if (!quickOpen && !notifOpen && !mobileMoreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setQuickOpen(false);
        setNotifOpen(false);
        setMobileMoreOpen(false);
        setMobileEditBar(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickOpen, notifOpen, mobileMoreOpen]);

  const activeNavMeta = allNav.find((i) => i.id === activeTab);

  const quickCreateMenu = (
    <AnimatePresence>
      {quickOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setQuickOpen(false)} />
          <motion.div
            data-testid="quick-create-menu"
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={EKO_SPRING}
            className={`studio-popover fixed top-14 right-3 md:right-auto ${
              collapsed ? 'md:left-[74px]' : 'md:left-[214px]'
            } md:top-12 w-56 rounded-xl p-1.5 z-50 space-y-0.5 text-[var(--text-primary)] shadow-2xl`}
          >
            {[
              { id: 'call', label: t('quickCreate.call'), icon: Video },
              { id: 'mail', label: t('quickCreate.mail'), icon: Mail },
              { id: 'sheet', label: t('quickCreate.sheet'), icon: FileSpreadsheet },
              { id: 'base', label: t('quickCreate.base'), icon: Table2 },
              { id: 'doc', label: t('quickCreate.doc'), icon: FileText },
              { id: 'task', label: t('quickCreate.task'), icon: CheckSquare },
            ].map((q) => {
              const Icon = q.icon;
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => {
                    setQuickOpen(false);
                    onQuickCreate(q.id as any);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-semibold hover:bg-[var(--bg-surface-hover)] cursor-pointer text-left transition"
                >
                  <Icon className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.75} />
                  <span>{q.label}</span>
                </button>
              );
            })}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );

  return (
    <div className="h-full w-full flex flex-col md:flex-row overflow-hidden studio-surface">
      {/* Desktop Left Navigation Rail (Lark-ordered + Royal Navy EkoTech Brand v3.0) */}
      <aside
        data-testid="desktop-sidebar-rail"
        className={`hidden md:flex shrink-0 flex-col justify-between py-3 eko-sidebar select-none transition-all duration-200 z-30 ${
          collapsed ? 'w-[66px] px-2' : 'w-[214px] px-2.5'
        }`}
      >
        <div className="flex flex-col gap-2 min-h-0 flex-1">
          {/* Row 1: Official EkoTech Icon Mark + EkoFlow App Name + Compact "+" Quick Create */}
          <div className={`flex items-center ${collapsed ? 'flex-col gap-2 py-0.5' : 'justify-between px-1.5 pt-0.5 pb-0.5'}`}>
            {collapsed ? (
              <img src="/brand/ekotech-mark-white.svg" alt="EkoFlow" className="w-6 h-6 shrink-0" />
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                <img src="/brand/ekotech-mark-white.svg" alt="EkoFlow" className="w-6 h-6 shrink-0" />
                <span className="text-[15.5px] font-bold tracking-tight text-white truncate">EkoFlow</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setQuickOpen((v) => !v)}
              data-testid="quick-create-trigger"
              title={t('sidebar.quickCreateTooltip')}
              className="w-7 h-7 rounded-full bg-white/12 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer transition shrink-0"
            >
              <Plus className="w-4 h-4" strokeWidth={1.85} />
            </button>
          </div>

          {/* Row 2: Avatar & Organization Switcher */}
          <div className={`flex items-center ${collapsed ? 'flex-col gap-2' : 'gap-1.5 px-1'}`}>
            <button
              type="button"
              onClick={() => setUserPopover((v) => !v)}
              data-testid="user-menu-trigger"
              title={`${currentUser?.name} (${currentUser?.role_key?.toUpperCase()})`}
              className="relative flex items-center gap-2 cursor-pointer group shrink-0"
            >
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 ring-2 ring-white/15"
                style={{ background: currentUser?.avatar_color || '#0052FF' }}
              >
                {currentUser?.avatar_initials || 'EK'}
              </div>
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#10B981] border-2 border-[var(--eko-shell)]" />
            </button>

            <button
              type="button"
              data-testid="open-workspace-modal-btn"
              onClick={() => onOpenWorkspaceModal?.()}
              title={t('sidebar.switchWorkspaceTooltip')}
              className={`flex items-center rounded-lg hover:bg-white/10 text-white text-xs transition cursor-pointer ${
                collapsed ? 'w-9 h-9 justify-center p-0 shrink-0' : 'gap-1.5 min-w-0 flex-1 px-2 py-1'
              }`}
            >
              {collapsed ? (
                <Building2 className="w-4 h-4 shrink-0 text-[#80A8FF]" strokeWidth={1.75} />
              ) : (
                <div className="min-w-0 flex-1 text-left">
                  <div className="text-xs font-bold text-white truncate">{currentUser?.name}</div>
                  <div className="text-[10px] text-[#DBE7FF]/75 truncate flex items-center gap-1">
                    <Building2 className="w-2.5 h-2.5 shrink-0 text-[#80A8FF]" />
                    <span className="truncate">{organization?.name || 'Eko Tech Agency'}</span>
                  </div>
                </div>
              )}
            </button>
          </div>

          {/* Row 3: Search (Ctrl+K) + Notification Bell */}
          <div className={`flex items-center gap-1.5 ${collapsed ? 'flex-col' : ''}`}>
            <button
              type="button"
              onClick={onOpenSearch}
              data-testid="open-command-palette"
              title={t('sidebar.searchTooltip')}
              className={`flex items-center rounded-lg bg-white/10 hover:bg-white/16 text-[#DBE7FF]/85 text-xs transition cursor-pointer ${
                collapsed ? 'w-9 h-9 justify-center p-0 shrink-0' : 'flex-1 min-w-0 gap-2 px-2.5 py-1.5'
              }`}
            >
              <Search className="w-4 h-4 shrink-0 text-[#DBE7FF]/80" strokeWidth={1.75} />
              {!collapsed && <span className="truncate text-[11.5px]">{t('sidebar.searchPlaceholder')}</span>}
            </button>
            {!collapsed && onOpenFavorites && (
              <button
                type="button"
                data-testid="open-favorites-btn"
                onClick={onOpenFavorites}
                title={t('sidebar.favoritesTooltip')}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-[#DBE7FF] hover:text-white cursor-pointer shrink-0 transition"
              >
                <Bookmark className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
            <button
              type="button"
              data-testid="notifications-bell-btn"
              onClick={() => setNotifOpen((v) => !v)}
              title={t('sidebar.notificationsTooltip')}
              className={`relative flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/18 text-[#DBE7FF] hover:text-white cursor-pointer shrink-0 transition ${
                collapsed ? 'w-9 h-9 p-0' : 'p-1.5'
              }`}
            >
              <Bell className="w-4 h-4" strokeWidth={1.75} />
              {unreadNotificationCount > 0 && (
                <span
                  data-testid="notifications-unread-badge"
                  className={`absolute ${
                    collapsed ? 'top-0.5 right-0.5' : '-top-1 -right-1'
                  } min-w-[16px] h-[16px] px-1 rounded-full bg-[#F54A45] text-white text-[9.5px] leading-none font-bold tabular-nums flex items-center justify-center ring-2 ring-[var(--eko-shell)] pointer-events-none`}
                >
                  {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                </span>
              )}
            </button>
          </div>

          {/* Lark Primary Nav List */}
          <nav
            className={`flex flex-col overflow-y-auto overflow-x-hidden no-scrollbar flex-1 min-h-0 ${
              collapsed ? 'items-center gap-1 px-0' : 'gap-0.5 pr-0.5'
            }`}
          >
            {desktopPrimaryNav.map((item) => {
              const active = activeTab === item.id;
              const badge = getNavBadge(item.id);
              const badgeText = badge > 99 ? '99+' : badge;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  data-testid={`nav-${item.id}`}
                  title={item.label}
                  className={`relative flex items-center rounded-lg text-[13px] font-medium cursor-pointer transition ${
                    collapsed ? 'w-10 h-9 justify-center p-0 shrink-0' : 'w-full justify-between px-2.5 py-1.5'
                  } ${active ? 'bg-white/16 text-white font-semibold' : 'text-[#DBE7FF]/90 hover:bg-white/9 hover:text-white'}`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <EkoNavIcon name={item.id} active={active} variant="sidebar" className="w-[18px] h-[18px] shrink-0" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {badge > 0 && (
                    <span
                      className={
                        collapsed
                          ? 'absolute top-0.5 right-0.5 min-w-[16px] h-[15px] px-1 rounded-full bg-[#F54A45] text-white text-[9px] leading-none font-bold tabular-nums flex items-center justify-center ring-2 ring-[var(--eko-shell)] pointer-events-none'
                          : 'min-w-[18px] h-[17px] px-1.5 rounded-full bg-[#F54A45] text-white text-[10px] font-bold tabular-nums flex items-center justify-center shrink-0'
                      }
                    >
                      {badgeText}
                    </span>
                  )}
                  {item.id === 'meetings' && hasActiveCall && badge === 0 && (
                    <span
                      className={
                        collapsed
                          ? 'absolute bottom-1 right-1 w-2 h-2 rounded-full bg-[#10B981] ring-2 ring-[var(--eko-shell)] animate-pulse pointer-events-none'
                          : 'w-2 h-2 rounded-full bg-[#10B981] animate-pulse shrink-0'
                      }
                      title={t('sidebar.activeMeetingTooltip')}
                    />
                  )}
                </button>
              );
            })}

            {/* Collapsible "More" Group matching Lark Desktop Rail */}
            {!collapsed && (
              <button
                type="button"
                data-testid="desktop-more-toggle"
                onClick={() => setDesktopMoreOpen((v) => !v)}
                className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 mt-0.5 text-[12px] font-semibold text-[#DBE7FF]/75 hover:bg-white/9 hover:text-white cursor-pointer transition"
              >
                <span className="flex items-center gap-2">
                  {desktopMoreOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{t('sidebar.more')}</span>
                </span>
                {!desktopMoreOpen && openTasksCount > 0 && (
                  <span className="min-w-[18px] h-[16px] px-1 rounded-full bg-[#F54A45] text-white text-[10px] font-bold tabular-nums flex items-center justify-center">
                    {openTasksCount > 99 ? '99+' : openTasksCount}
                  </span>
                )}
              </button>
            )}

            {(desktopMoreOpen || collapsed) &&
              desktopMoreNav.map((item) => {
                const active = activeTab === item.id;
                const badge = getNavBadge(item.id);
                const badgeText = badge > 99 ? '99+' : badge;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectTab(item.id)}
                    data-testid={`nav-${item.id}`}
                    title={item.label}
                    className={`relative flex items-center rounded-lg text-[12.5px] font-medium cursor-pointer transition ${
                      collapsed ? 'w-10 h-9 justify-center p-0 shrink-0' : 'w-full justify-between py-1.5 pl-5 pr-2.5'
                    } ${active ? 'bg-white/16 text-white font-semibold' : 'text-[#DBE7FF]/85 hover:bg-white/9 hover:text-white'}`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <EkoNavIcon name={item.id} active={active} variant="sidebar" className="w-[17px] h-[17px] shrink-0" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </span>
                    {badge > 0 && (
                      <span
                        className={
                          collapsed
                            ? 'absolute top-0.5 right-0.5 min-w-[16px] h-[15px] px-1 rounded-full bg-[#F54A45] text-white text-[9px] leading-none font-bold tabular-nums flex items-center justify-center ring-2 ring-[var(--eko-shell)] pointer-events-none'
                            : 'min-w-[18px] h-[17px] px-1.5 rounded-full bg-[#F54A45] text-white text-[10px] font-bold tabular-nums flex items-center justify-center shrink-0'
                        }
                      >
                        {badgeText}
                      </span>
                    )}
                  </button>
                );
              })}

            {/* Divider + Pinned Enterprise Modules */}
            <div className={`${collapsed ? 'w-7 my-1' : 'my-1.5 w-full'} border-t border-white/12 shrink-0`} />

            {visiblePinnedApps.map((item) => {
              const active = activeTab === item.id;
              const badge = getNavBadge(item.id);
              const badgeText = badge > 99 ? '99+' : badge;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  data-testid={`nav-${item.id}`}
                  title={item.label}
                  className={`relative flex items-center rounded-lg text-[12.5px] font-medium cursor-pointer transition ${
                    collapsed ? 'w-10 h-9 justify-center p-0 shrink-0' : 'w-full justify-between gap-2.5 px-2.5 py-1.5'
                  } ${active ? 'bg-white/16 text-white font-semibold' : 'text-[#DBE7FF]/85 hover:bg-white/9 hover:text-white'}`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <EkoAppTileIcon name={item.id} size={20} />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {badge > 0 && (
                    <span
                      className={
                        collapsed
                          ? 'absolute top-0.5 right-0.5 min-w-[16px] h-[15px] px-1 rounded-full bg-[#F54A45] text-white text-[9px] leading-none font-bold tabular-nums flex items-center justify-center ring-2 ring-[var(--eko-shell)] pointer-events-none'
                          : 'min-w-[18px] h-[17px] px-1.5 rounded-full bg-[#F54A45] text-white text-[10px] font-bold tabular-nums flex items-center justify-center shrink-0'
                      }
                    >
                      {badgeText}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Footer Controls */}
        <div className="shrink-0 pt-2 border-t border-white/10 flex flex-col gap-1.5">
          {!collapsed ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onToggleTheme}
                data-testid="toggle-theme-btn"
                title={theme === 'light' ? t('sidebar.switchToDark') : t('sidebar.switchToLight')}
                className="flex-1 min-w-0 flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold cursor-pointer transition"
              >
                <span className="flex items-center gap-1.5 truncate">
                  {theme === 'light' ? (
                    <Sun className="w-3.5 h-3.5 text-amber-300 shrink-0" strokeWidth={1.75} />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-[#80A8FF] shrink-0" strokeWidth={1.75} />
                  )}
                  <span className="truncate">{theme === 'light' ? t('sidebar.themeLight') : t('sidebar.themeDark')}</span>
                </span>
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${wsConnected ? 'bg-[#10B981]' : 'bg-[#F59E0B]'}`}
                  title={wsConnected ? t('sidebar.wsConnected') : t('sidebar.wsReconnecting')}
                />
              </button>
              {onOpenShortcuts && (
                <button
                  type="button"
                  data-testid="open-shortcuts-btn"
                  onClick={onOpenShortcuts}
                  title={t('sidebar.shortcutsTooltip')}
                  aria-label={t('sidebar.shortcutsAriaLabel')}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-[#DBE7FF]/80 hover:text-white cursor-pointer transition shrink-0"
                >
                  <Keyboard className="w-4 h-4" strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                title={t('sidebar.collapse')}
                aria-label={t('sidebar.collapse')}
                className="p-1.5 rounded-lg hover:bg-white/10 text-[#DBE7FF]/80 hover:text-white cursor-pointer transition shrink-0"
              >
                <PanelLeftClose className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleTheme}
                data-testid="toggle-theme-btn"
                title={theme === 'light' ? t('sidebar.switchToDark') : t('sidebar.switchToLight')}
                className="w-9 h-9 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/18 text-white cursor-pointer transition"
              >
                {theme === 'light' ? (
                  <Sun className="w-4 h-4 text-amber-300" strokeWidth={1.75} />
                ) : (
                  <Moon className="w-4 h-4 text-[#80A8FF]" strokeWidth={1.75} />
                )}
              </button>
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                title={t('sidebar.expand')}
                aria-label={t('sidebar.expand')}
                className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/10 text-[#DBE7FF]/80 hover:text-white cursor-pointer transition"
              >
                <PanelLeftOpen className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Top Header Bar (< 768px) — Lark Clean White/Surface Bar with Safe Area */}
      <header
        data-testid="mobile-top-bar"
        className="md:hidden min-h-[52px] pt-[env(safe-area-inset-top)] shrink-0 px-3.5 py-2 border-b flex items-center justify-between z-30"
        style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setUserPopover((v) => !v)}
            aria-label={t('mobile.accountAriaLabel')}
            className="relative w-8 h-8 rounded-full flex items-center justify-center text-white text-[11px] font-bold cursor-pointer shrink-0"
            style={{ background: currentUser?.avatar_color || '#0052FF' }}
          >
            {currentUser?.avatar_initials || 'EK'}
            <span
              className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#10B981] border-2"
              style={{ borderColor: 'var(--bg-surface-1)' }}
            />
          </button>
          <h1 className="text-[17px] font-extrabold tracking-tight truncate" style={{ color: 'var(--text-primary)' }}>
            {activeNavMeta?.shortLabel || activeNavMeta?.label || 'EkoFlow'}
          </h1>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onOpenSearch}
            aria-label={t('mobile.searchAriaLabel')}
            className="p-2 rounded-lg hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <Search className="w-[19px] h-[19px]" strokeWidth={1.85} />
          </button>
          <button
            type="button"
            onClick={() => setQuickOpen((v) => !v)}
            aria-label={t('mobile.quickCreateAriaLabel')}
            className="p-2 rounded-lg hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <Plus className="w-[19px] h-[19px]" strokeWidth={1.85} />
          </button>
          <button
            type="button"
            onClick={() => setNotifOpen((v) => !v)}
            aria-label={t('mobile.notificationsAriaLabel')}
            className="relative p-2 rounded-lg hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <Bell className="w-[19px] h-[19px]" strokeWidth={1.85} />
            {unreadNotificationCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#F54A45]" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content Stage */}
      <div className="flex-1 min-w-0 min-h-0 flex md:p-2 md:pl-0">
        <main
          className={`flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden md:rounded-xl tactile-stage ${
            keyboardOpen ? 'pb-0' : 'pb-[calc(58px+env(safe-area-inset-bottom))] md:pb-0'
          }`}
        >
          {(!isOnline || outboxCount > 0) && (
            <div
              data-testid="offline-sync-banner"
              className={`px-3 py-1.5 text-[11px] font-semibold flex items-center justify-center gap-2 border-b shrink-0 ${
                !isOnline
                  ? 'bg-[#D97706]/12 text-[#B45309] border-[#D97706]/25'
                  : 'bg-[#0052FF]/10 text-[#0052FF] border-[#0052FF]/20'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${!isOnline ? 'bg-[#D97706]' : 'bg-[#0052FF] animate-pulse'}`} />
              <span>
                {!isOnline
                  ? outboxCount > 0
                    ? t('offline.offlineWithPending', { count: outboxCount })
                    : t('offline.offlineCached')
                  : t('offline.syncing', { count: outboxCount })}
              </span>
            </div>
          )}
          <div className="flex-1 min-h-0 min-w-0 relative overflow-hidden">{children}</div>
        </main>
      </div>

      {/* Mobile Full-Width 6-Tab Anchored Bottom Bar (< 768px) — Lark Architecture */}
      <nav
        data-testid="mobile-bottom-bar"
        className={`${
          keyboardOpen ? 'hidden' : 'flex'
        } md:hidden fixed bottom-0 inset-x-0 z-40 min-h-[58px] pb-[env(safe-area-inset-bottom)] border-t items-stretch px-1 select-none`}
        style={{
          background: 'var(--bg-surface-1)',
          borderColor: 'var(--border-hairline)',
          boxShadow: '0 -4px 18px rgba(11, 31, 92, 0.06)',
        }}
      >
        {sanitizeMobileBarTabs.map((id) => {
          const item = allNav.find((n) => n.id === id);
          if (!item) return null;
          const active = !mobileMoreOpen && activeTab === id;
          const badge = getNavBadge(id);
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setMobileMoreOpen(false);
                setMobileEditBar(false);
                handleSelectTab(id);
              }}
              data-testid={`mobile-nav-${id}`}
              className="relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 pt-1 pb-1 cursor-pointer transition"
              style={{ color: active ? (theme === 'dark' ? '#407DFF' : '#0052FF') : 'var(--text-secondary)' }}
            >
              <div className="relative flex items-center justify-center">
                <EkoNavIcon name={id} active={active} variant="bar" className="w-[21px] h-[21px]" />
                {badge > 0 && (
                  <span
                    className="absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#F54A45] text-white text-[9.5px] font-bold tabular-nums flex items-center justify-center border"
                    style={{ borderColor: 'var(--bg-surface-1)' }}
                  >
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </div>
              <span className={`text-[10px] leading-tight truncate max-w-full px-0.5 ${active ? 'font-bold' : 'font-medium'}`}>
                {item.shortLabel}
              </span>
            </button>
          );
        })}

        {/* 6th Fixed Tab: Xem thêm (More Mosaic + Aggregated Badge) */}
        <button
          type="button"
          onClick={() => setMobileMoreOpen((v) => !v)}
          data-testid="mobile-more-apps"
          className="relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 pt-1 pb-1 cursor-pointer transition"
          style={{
            color:
              mobileMoreOpen || !sanitizeMobileBarTabs.includes(activeTab)
                ? theme === 'dark'
                  ? '#407DFF'
                  : '#0052FF'
                : 'var(--text-secondary)',
          }}
        >
          <div className="relative flex items-center justify-center">
            <EkoNavIcon
              name="more-mosaic"
              active={mobileMoreOpen || !sanitizeMobileBarTabs.includes(activeTab)}
              variant="bar"
              className="w-[21px] h-[21px]"
            />
            {mobileMoreAggregatedBadge > 0 && (
              <span
                data-testid="mobile-more-badge"
                className="absolute -top-1.5 -right-3 min-w-[18px] h-[16px] px-1 rounded-full bg-[#F54A45] text-white text-[9.5px] font-bold tabular-nums flex items-center justify-center border"
                style={{ borderColor: 'var(--bg-surface-1)' }}
              >
                {mobileMoreAggregatedBadge > 999 ? '999+' : mobileMoreAggregatedBadge}
              </span>
            )}
          </div>
          <span
            className={`text-[10px] leading-tight truncate max-w-full px-0.5 ${
              mobileMoreOpen || !sanitizeMobileBarTabs.includes(activeTab) ? 'font-bold' : 'font-medium'
            }`}
          >
            {t('sidebar.more')}
          </span>
        </button>
      </nav>

      {/* Mobile "More" Bottom Sheet (Lark Recent Cards + 4-Col Grid + Bar Customization) */}
      <AnimatePresence>
        {mobileMoreOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14, ease: EKO_EASE }}
            className="fixed inset-0 z-30 md:hidden flex items-end bg-[#0B1F5C]/35"
            onClick={() => {
              setMobileMoreOpen(false);
              setMobileEditBar(false);
            }}
          >
            <motion.div
              data-testid="mobile-more-sheet"
              initial={{ y: 48, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 48, opacity: 0 }}
              transition={EKO_SPRING}
              onClick={(e) => e.stopPropagation()}
              className="w-full rounded-t-[24px] px-4 pt-2.5 pb-[72px] space-y-4 max-h-[82vh] overflow-y-auto shadow-2xl border-t"
              style={{
                background: theme === 'dark' ? '#091638' : '#F5F8FE',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              {/* Drag Handle */}
              <div className="w-9 h-1 rounded-full mx-auto bg-slate-300/80 dark:bg-white/25" />

              {/* Section 1: Recently Used */}
              <div className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[13.5px] font-bold">{t('mobile.recentlyUsed')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectTab('workplace');
                      setMobileMoreOpen(false);
                      setMobileEditBar(false);
                    }}
                    className="text-xs font-semibold flex items-center gap-0.5 text-[#0052FF] dark:text-[#407DFF] cursor-pointer"
                  >
                    <span>{t('mobile.viewAll')}</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div data-testid="mobile-recent-list" className="space-y-1.5">
                  {recentTabs
                    .filter((id) => id !== 'admin' || canOpenAdmin)
                    .slice(0, 4)
                    .map((id) => {
                      const item = allNav.find((n) => n.id === id);
                      if (!item) return null;
                      return (
                        <button
                          key={`recent-${id}`}
                          type="button"
                          onClick={() => {
                            handleSelectTab(id);
                            setMobileMoreOpen(false);
                            setMobileEditBar(false);
                          }}
                          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border text-left cursor-pointer hover:border-[#0052FF]/40 transition"
                          style={{
                            background: theme === 'dark' ? '#112354' : '#FFFFFF',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <EkoAppTileIcon name={id} size={22} />
                          <span className="text-[13px] font-semibold truncate flex-1">{item.label}</span>
                        </button>
                      );
                    })}
                </div>
              </div>

              {/* Section 2: More Grid + Bar Editor */}
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[13.5px] font-bold">{t('sidebar.more')}</span>
                  <div className="flex items-center gap-3">
                    {mobileEditBar && (
                      <button
                        type="button"
                        onClick={() => updateMobileBarTabs(DEFAULT_MOBILE_BAR_TABS)}
                        className="text-xs font-semibold text-[var(--text-muted)] hover:underline cursor-pointer"
                      >
                        {t('mobile.resetDefault')}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="mobile-more-edit-btn"
                      onClick={() => setMobileEditBar((v) => !v)}
                      className="text-xs font-semibold text-[#0052FF] dark:text-[#407DFF] cursor-pointer"
                    >
                      {mobileEditBar ? t('mobile.done') : t('mobile.edit')}
                    </button>
                  </div>
                </div>

                {mobileEditBar && (
                  <div
                    className="rounded-xl p-2.5 border space-y-1.5"
                    style={{
                      background: theme === 'dark' ? '#112354' : '#FFFFFF',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('mobile.editBarHint', { count: sanitizeMobileBarTabs.length, max: 5 })}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {sanitizeMobileBarTabs.map((id) => {
                        const item = allNav.find((n) => n.id === id);
                        if (!item) return null;
                        return (
                          <button
                            key={`pin-${id}`}
                            type="button"
                            disabled={sanitizeMobileBarTabs.length <= 2}
                            onClick={() => updateMobileBarTabs(sanitizeMobileBarTabs.filter((x) => x !== id))}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] dark:text-[#80A8FF] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            <span>{item.shortLabel}</span>
                            {sanitizeMobileBarTabs.length > 2 && <X className="w-3 h-3" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div data-testid="mobile-more-grid" className="grid grid-cols-4 gap-y-4 gap-x-2">
                  {mobileMoreGridItems.map((item) => {
                    const badge = getNavBadge(item.id);
                    const canAddToBar = mobileEditBar && sanitizeMobileBarTabs.length < 5;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`mobile-more-item-${item.id}`}
                        onClick={() => {
                          if (mobileEditBar) {
                            if (sanitizeMobileBarTabs.length < 5) {
                              updateMobileBarTabs([...sanitizeMobileBarTabs, item.id]);
                            }
                            return;
                          }
                          handleSelectTab(item.id);
                          setMobileMoreOpen(false);
                        }}
                        className="relative flex flex-col items-center gap-1.5 cursor-pointer group"
                      >
                        <div
                          className={`relative w-12 h-12 rounded-[14px] border flex items-center justify-center shadow-xs transition group-active:scale-95 ${
                            activeTab === item.id ? 'ring-2 ring-[#0052FF]' : ''
                          }`}
                          style={{
                            background: theme === 'dark' ? '#112354' : '#FFFFFF',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <EkoAppTileIcon name={item.id} size={30} />
                          {badge > 0 && !mobileEditBar && (
                            <span
                              className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F54A45] text-white text-[10px] font-bold tabular-nums flex items-center justify-center border-2"
                              style={{ borderColor: theme === 'dark' ? '#091638' : '#F5F8FE' }}
                            >
                              {badge > 99 ? '99+' : badge}
                            </span>
                          )}
                          {canAddToBar && (
                            <span className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#0052FF] text-white flex items-center justify-center shadow">
                              <Plus className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-medium text-center leading-tight line-clamp-2 px-0.5">
                          {item.shortLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {quickCreateMenu}

      <ProfilePopover
        open={userPopover}
        onClose={() => setUserPopover(false)}
        currentUser={currentUser}
        orgName={organization?.name || 'Eko Tech Agency'}
        users={users}
        savedAccounts={savedAccounts}
        theme={theme}
        onToggleTheme={onToggleTheme}
        wsConnected={wsConnected}
        canOpenAdmin={canOpenAdmin}
        onOpenAdminConsole={() => handleSelectTab('admin')}
        onDemoSwitch={onDemoSwitch}
        onSwitchSavedAccount={onSwitchSavedAccount}
        onAddAccount={onAddAccount}
        onProfileUpdated={onProfileUpdated}
        onNotificationPrefsUpdated={onNotificationPrefsUpdated}
        onOpenWorkspaceModal={onOpenWorkspaceModal}
        onLogout={onLogout}
      />

      {/* Notification Center Popover */}
      <AnimatePresence>
        {notifOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setNotifOpen(false)} />
            <motion.div
              data-testid="notifications-popover"
              initial={{ opacity: 0, y: -4, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.97 }}
              transition={EKO_SPRING}
              className={`studio-popover fixed top-14 right-3 md:right-auto ${
                collapsed ? 'md:left-[74px]' : 'md:left-[220px]'
              } md:top-20 w-[380px] max-w-[calc(100vw-24px)] rounded-2xl overflow-hidden z-50 text-xs shadow-2xl`}
            >
              <div className="px-4 py-3 border-b border-[var(--border-hairline)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm tabular-nums text-[var(--text-primary)]">
                    {unreadNotificationCount > 0
                      ? t('notifications.titleWithCount', { count: unreadNotificationCount })
                      : t('notifications.title')}
                  </span>
                  <button
                    type="button"
                    data-testid="notifications-read-all"
                    onClick={async () => {
                      await onMarkAllNotificationsRead?.();
                      setNotifItems((prev) => prev.map((x) => ({ ...x, is_read: true })));
                    }}
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('notifications.markAllRead')}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="inline-flex items-center gap-1 bg-[var(--bg-surface-2)] p-0.5 rounded-lg">
                    {(
                      [
                        { id: 'all', label: t('notifications.tabs.all') },
                        { id: 'unread', label: t('notifications.tabs.unread') },
                        { id: 'mentions', label: t('notifications.tabs.mentions') },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        data-testid={`notif-filter-${tab.id}`}
                        onClick={() => setNotifFilterMode(tab.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition ${
                          notifFilterMode === tab.id
                            ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-sm'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <select
                    aria-label={t('notifications.moduleFilterAriaLabel')}
                    data-testid="notif-module-select"
                    value={notifModuleFilter}
                    onChange={(e) => setNotifModuleFilter(e.target.value)}
                    className="studio-input rounded-lg px-2 py-1 text-[11px] cursor-pointer"
                  >
                    <option value="">{t('notifications.modules.all')}</option>
                    <option value="chat">{t('notifications.modules.chat')}</option>
                    <option value="tasks">{t('notifications.modules.tasks')}</option>
                    <option value="docs">{t('notifications.modules.docs')}</option>
                    <option value="approvals">{t('notifications.modules.approvals')}</option>
                    <option value="calendar">{t('notifications.modules.calendar')}</option>
                    <option value="mail">{t('notifications.modules.mail')}</option>
                    <option value="cloud">{t('notifications.modules.cloud')}</option>
                  </select>
                </div>
              </div>

              {notifError && (
                <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 text-[11px] border-b border-[var(--border-hairline)]">
                  {notifError}
                </div>
              )}

              <div className="max-h-96 overflow-y-auto divide-y divide-[var(--border-hairline)]">
                {notifLoading && notifItems.length === 0 ? (
                  <div className="p-6 text-center text-[var(--text-muted)]">{t('notifications.loading')}</div>
                ) : notifItems.length === 0 ? (
                  <div className="p-6 text-center text-[var(--text-muted)]">
                    {t('notifications.empty')}
                  </div>
                ) : (
                  notifItems.map((n) => (
                    <div
                      key={n.id}
                      data-testid={`notif-item-${n.id}`}
                      onClick={() => {
                        if (onOpenNotificationTarget) {
                          onOpenNotificationTarget(n);
                        } else {
                          if (!n.is_read) void onMarkNotificationRead?.(n.id, true);
                          if (n.target_tab) handleSelectTab(n.target_tab);
                        }
                        setNotifOpen(false);
                      }}
                      className={`group w-full text-left px-4 py-3 hover:bg-[var(--bg-surface-hover)] flex items-start gap-2.5 cursor-pointer transition ${
                        !n.is_read ? 'bg-[var(--accent-soft)]/50' : ''
                      }`}
                    >
                      <span
                        className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                          !n.is_read ? 'bg-[var(--accent)]' : 'bg-transparent'
                        }`}
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="font-semibold truncate text-[var(--text-primary)]">{n.title}</div>
                        {n.body && (
                          <div className="text-[11px] line-clamp-2 text-[var(--text-muted)]">{n.body}</div>
                        )}
                        <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                          <span className="tabular-nums">
                            {formatTimeShort(n.created_at)}
                            {n.target_tab ? ` · ${n.target_tab}` : ''}
                          </span>
                          <div
                            className="flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              title={n.is_read ? t('notifications.markUnread') : t('notifications.markRead')}
                              data-testid={`notif-toggle-read-${n.id}`}
                              onClick={async () => {
                                const nextRead = !n.is_read;
                                try {
                                  await onMarkNotificationRead?.(n.id, nextRead);
                                  setNotifItems((prev) =>
                                    prev
                                      .map((x) => (x.id === n.id ? { ...x, is_read: nextRead } : x))
                                      .filter((x) => (notifFilterMode === 'unread' ? !x.is_read : true)),
                                  );
                                } catch (err) {
                                  setNotifError(err instanceof Error ? err.message : t('notifications.toggleReadError'));
                                }
                              }}
                              className="p-1 rounded hover:bg-[var(--bg-surface-2)] text-[var(--text-secondary)] cursor-pointer"
                            >
                              {n.is_read ? <Circle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3 text-[var(--accent)]" />}
                            </button>
                            {onSnoozeNotification && (
                              <>
                                <button
                                  type="button"
                                  title={t('notifications.snooze1hTooltip')}
                                  data-testid={`notif-snooze-1h-${n.id}`}
                                  onClick={async () => {
                                    try {
                                      const iso = new Date(Date.now() + 3600_000).toISOString();
                                      await onSnoozeNotification(n.id, iso);
                                      setNotifItems((prev) => prev.filter((x) => x.id !== n.id));
                                    } catch (err) {
                                      setNotifError(err instanceof Error ? err.message : t('notifications.snoozeError'));
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-surface-2)] text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                                >
                                  <AlarmClock className="w-3 h-3" /> 1h
                                </button>
                                <button
                                  type="button"
                                  title={t('notifications.snoozeTomorrowTooltip')}
                                  data-testid={`notif-snooze-tomorrow-${n.id}`}
                                  onClick={async () => {
                                    try {
                                      const iso = new Date(`${vnTodayIso(1)}T08:00:00+07:00`).toISOString();
                                      await onSnoozeNotification(n.id, iso);
                                      setNotifItems((prev) => prev.filter((x) => x.id !== n.id));
                                    } catch (err) {
                                      setNotifError(err instanceof Error ? err.message : t('notifications.snoozeError'));
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-surface-2)] text-[10px] font-medium cursor-pointer"
                                >
                                  {t('notifications.snoozeTomorrowLabel')}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
                {notifHasMore && (
                  <div className="p-2 text-center">
                    <button
                      type="button"
                      disabled={notifLoading}
                      onClick={() => void loadNotifs(notifItems.length, true)}
                      className="text-[11px] font-semibold text-[var(--accent)] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      {notifLoading ? t('notifications.loadingMore') : t('notifications.loadMore')}
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};
