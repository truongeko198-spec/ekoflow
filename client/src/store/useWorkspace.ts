import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  apiUrl,
  getAuthToken,
  getSavedAccounts,
  getServerBaseUrl,
  clearMediaTicket,
  ensureMediaTicket,
  onMediaTicketChange,
  setAuthToken,
  upsertSavedAccount,
  wsUrl,
} from '../api';
import i18n, { setAppLocale, type AppLocale } from '../i18n';

// "Typing" indicator: a peer stays listed this long after their last typing:start, and we
// resend our own start at most this often while the user keeps typing.
const TYPING_TTL_MS = 6000;
const TYPING_RESEND_MS = 2500;
import { setAppTimeZone } from '../utils/fmt';
import {
  clearOfflineCaches,
  countOutbox,
  enqueueOutbox,
  listOutbox,
  loadBootstrapCache,
  loadChannelMessagesCache,
  processOutboxQueue,
  removeOutbox,
  saveBootstrapCache,
  saveChannelMessagesCache,
  saveDocCache,
  saveDocsListCache,
  saveSheetCache,
  saveSheetsListCache,
} from '../utils/offlineStore';
import {
  isPrefsMutedNow,
  playNotificationChime,
  setDesktopMutedUntil,
  showBrowserNotificationIfHidden,
} from '../utils/notificationEngine';
import { ensureAndSyncDeviceShards } from '../utils/deviceShardAgent';
import type {
  ApprovalItem,
  BaseTable,
  Channel,
  ChatMessage,
  CheckinItem,
  CloudFile,
  CloudFolder,
  CloudShare,
  CloudStats,
  DealItem,
  Department,
  DocItem,
  FileRecord,
  HuddleItem,
  IncomingCallPayload,
  KudosItem,
  NavTab,
  NotificationItem,
  NotificationPreferences,
  OkrItem,
  Organization,
  OrganizationSummary,
  ReminderItem,
  SavedAccountEntry,
  SkillConfig,
  SpreadsheetDoc,
  StandupItem,
  TaskItem,
  TaskProject,
  ThemeMode,
  User,
} from '../types';
import { CALL_MISSED_EVENT } from '../utils/callEvents';
import { applyPresence } from './presence';

// Anonymous poll broadcasts carry counts only; keep the viewer's own vote marks from their copy.
function keepOwnPollVotes(prev: any, next: any) {
  if (!next?.anonymous || !Array.isArray(next.options)) return next;
  if (next.options.some((o: any) => typeof o?.voted === 'boolean')) return next;
  const mine = new Map<string, boolean>(
    (Array.isArray(prev?.options) ? prev.options : []).map((o: any) => [o?.id, Boolean(o?.voted)]),
  );
  return { ...next, options: next.options.map((o: any) => ({ ...o, voted: mine.get(o?.id) || false })) };
}

const CLOUD_FILES_PAGE = 500;

export function useWorkspace() {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState<boolean>(() => Boolean(getAuthToken()));
  const [error, setError] = useState<string | null>(null);
  const [mediaTicketRev, setMediaTicketRev] = useState(0);
  useEffect(() => onMediaTicketChange(() => setMediaTicketRev((n) => n + 1)), []);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('ekoflow-v2-theme') as ThemeMode | null;
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [activeTab, setActiveTabState] = useState<NavTab>(() => {
    try {
      const p = new URLSearchParams(window.location.search).get('tab');
      const allowed: NavTab[] = [
        'home',
        'chat',
        'mail',
        'meetings',
        'calendar',
        'notes',
        'base',
        'sheets',
        'tasks',
        'cloud',
        'attendance',
        'approvals',
        'goals',
        'workplace',
        'contacts',
        'moments',
        'lingo',
        'admin',
      ];
      if (p && allowed.includes(p as NavTab)) return p as NavTab;
    } catch {}
    return 'chat';
  });
  const [openTabs, setOpenTabs] = useState<NavTab[]>(['chat', 'mail', 'notes', 'sheets', 'base']);
  const [unreadMailCount, setUnreadMailCount] = useState<number>(0);
  const [spreadsheets, setSpreadsheets] = useState<SpreadsheetDoc[]>([]);
  const [baseTables, setBaseTables] = useState<BaseTable[]>([]);

  const setActiveTab = useCallback((tab: NavTab) => {
    setActiveTabState(tab);
    setOpenTabs((prev) => (prev.includes(tab) ? prev : [...prev.slice(-6), tab]));
  }, []);

  const closeOpenTab = useCallback((tab: NavTab) => {
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t !== tab);
      if (next.length === 0) return ['home'];
      return next;
    });
    setActiveTabState((curr) => (curr === tab ? 'home' : curr));
  }, []);

  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [twoFactorPending, setTwoFactorPending] = useState(false);
  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  useEffect(() => {
    setAppTimeZone(currentUser?.timezone);
  }, [currentUser?.timezone]);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountEntry[]>(() => getSavedAccounts());
  const [permissions, setPermissions] = useState<string[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string>('ch-general');
  const [messagesByChannel, setMessagesByChannel] = useState<Record<string, ChatMessage[]>>({});
  const [draftsByChannel, setDraftsByChannel] = useState<Record<string, string>>({});
  const [channelPaging, setChannelPaging] = useState<
    Record<string, { hasMore: boolean; nextCursor: string | null; loadingMore: boolean }>
  >({});
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [outboxCount, setOutboxCount] = useState<number>(0);

  // Local Chunked Cloud state
  const [cloudFolders, setCloudFolders] = useState<CloudFolder[]>([]);
  const [cloudFiles, setCloudFiles] = useState<CloudFile[]>([]);
  const [cloudShares, setCloudShares] = useState<CloudShare[]>([]);
  const [cloudFilesCursor, setCloudFilesCursor] = useState<string | null>(null);
  const cloudFilesLoadedRef = useRef(0);
  const [cloudStats, setCloudStats] = useState<CloudStats>({
    logical_bytes: 0,
    physical_bytes: 0,
    saved_bytes: 0,
    dedup_ratio_pct: 0,
    chunk_count: 0,
    file_count: 0,
    version_count: 0,
  });

  const [skills, setSkills] = useState<SkillConfig[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [approvalsHasMore, setApprovalsHasMore] = useState(false);
  const [tasksDoneCursor, setTasksDoneCursor] = useState<string | null>(null);
  const [projects, setProjects] = useState<TaskProject[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [tasksMeta, setTasksMeta] = useState<{ total: number; loaded: number; limit: number; has_more: boolean; next_offset: number }>({
    total: 0,
    loaded: 0,
    limit: 200,
    has_more: false,
    next_offset: 0,
  });
  const [loadingMoreTasks, setLoadingMoreTasks] = useState(false);
  const [docs, setDocs] = useState<DocItem[]>([]);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [standups, setStandups] = useState<StandupItem[]>([]);
  const [checkins, setCheckins] = useState<CheckinItem[]>([]);
  const [kudos, setKudos] = useState<KudosItem[]>([]);
  const [deals, setDeals] = useState<DealItem[]>([]);
  const [okrs, setOkrs] = useState<OkrItem[]>([]);
  const [activeHuddle, setActiveHuddle] = useState<HuddleItem | null>(null);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPreferences | null>(null);
  const [liveToasts, setLiveToasts] = useState<NotificationItem[]>([]);
  const [incomingCall, setIncomingCall] = useState<IncomingCallPayload | null>(null);
  const [typingByChannel, setTypingByChannel] = useState<Record<string, string[]>>({});
  // Who is typing where. A typing:start keeps someone listed for TYPING_TTL_MS; a typing:stop,
  // a message from them, or the timer removes them (a lost "stop" never leaves them stuck).
  const typingTimersRef = useRef<Map<string, number>>(new Map());
  const lastTypingSentRef = useRef<{ channelId: string; at: number; active: boolean } | null>(null);
  const setTyping = useCallback((channelId: string, userId: string, active: boolean) => {
    const key = `${channelId}|${userId}`;
    const timers = typingTimersRef.current;
    const prevTimer = timers.get(key);
    if (prevTimer) window.clearTimeout(prevTimer);
    timers.delete(key);
    if (active) {
      timers.set(
        key,
        window.setTimeout(() => {
          timers.delete(key);
          setTypingByChannel((prev) => ({ ...prev, [channelId]: (prev[channelId] || []).filter((id) => id !== userId) }));
        }, TYPING_TTL_MS),
      );
    }
    setTypingByChannel((prev) => {
      const list = prev[channelId] || [];
      const has = list.includes(userId);
      if (active === has) return prev;
      return { ...prev, [channelId]: active ? [...list, userId] : list.filter((id) => id !== userId) };
    });
  }, []);
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const activeChannelRef = useRef(activeChannelId);
  activeChannelRef.current = activeChannelId;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const currentUserRef = useRef<User | null>(null);
  currentUserRef.current = currentUser;
  const channelsRef = useRef<Channel[]>([]);
  channelsRef.current = channels;
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const prefsRef = useRef<NotificationPreferences | null>(null);
  prefsRef.current = notificationPrefs;

  const dismissToast = useCallback((id: string) => {
    setLiveToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushLiveToast = useCallback((item: NotificationItem) => {
    setLiveToasts((prev) => (prev.some((t) => t.id === item.id) ? prev : [item, ...prev].slice(0, 4)));
    const ttl = item.urgent ? 10000 : 6000;
    window.setTimeout(() => {
      setLiveToasts((prev) => prev.filter((t) => t.id !== item.id));
    }, ttl);
  }, []);

  const notifyErrorToast = useCallback(
    (title: string, err: unknown, fallback = i18n.t('common:workspace.actionFailed')) => {
      const body = err instanceof Error && err.message ? err.message : fallback;
      pushLiveToast({
        id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        user_id: currentUserRef.current?.id || '',
        type: 'chat',
        title,
        body,
        target_tab: 'chat',
        is_read: true,
        urgent: false,
        created_at: new Date().toISOString(),
      });
    },
    [pushLiveToast],
  );

  const dismissIncomingCall = useCallback((huddleId?: string) => {
    setIncomingCall((prev) => (!huddleId || prev?.huddle_id === huddleId ? null : prev));
  }, []);

  // Chats the person just marked unread: don't auto-read them again until they leave and come back.
  const suppressAutoReadRef = useRef<Set<string>>(new Set());

  const markChannelAsReadOptimized = useCallback(
    async (channelId: string, visibleMessages?: ChatMessage[]) => {
      if (!getAuthToken() || !channelId) return;
      if (suppressAutoReadRef.current.has(channelId)) return;
      const targetChannel = channelsRef.current.find((c) => c.id === channelId);
      const prevUnread = targetChannel?.unread_count || 0;
      const prevMention = targetChannel?.mention_count || 0;
      const visibleIds = (visibleMessages || [])
        .slice(-30)
        .filter((m) => m.id && !String(m.id).startsWith('pending-') && m.sender_id !== currentUserRef.current?.id)
        .map((m) => m.id);

      setChannels((prev) =>
        prev.map((c) => (c.id === channelId ? { ...c, unread_count: 0, mention_count: 0 } : c)),
      );
      try {
        const res = await api.markRead(channelId, visibleIds);
        if (res?.last_read_at) {
          setChannels((prev) =>
            prev.map((c) => (c.id === channelId ? { ...c, last_read_at: res.last_read_at, unread_count: 0, mention_count: 0 } : c)),
          );
        }
      } catch (err) {
        setChannels((prev) =>
          prev.map((c) =>
            c.id === channelId ? { ...c, unread_count: prevUnread, mention_count: prevMention } : c,
          ),
        );
        notifyErrorToast(i18n.t('common:workspace.markReadFailed'), err);
      }
    },
    [notifyErrorToast],
  );

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme-switching', '1');
    root.setAttribute('data-theme', theme);
    void root.offsetHeight;
    localStorage.setItem('ekoflow-v2-theme', theme);
    const raf = window.requestAnimationFrame(() => {
      root.removeAttribute('data-theme-switching');
    });
    return () => window.cancelAnimationFrame(raf);
  }, [theme]);

  const mergeChannelMessages = useCallback((channelId: string, incoming: ChatMessage[]) => {
    if (!channelId || !incoming.length) return;
    if (seenMessageIdsRef.current.size > 5000) seenMessageIdsRef.current.clear();
    for (const item of incoming) {
      if (item?.id) seenMessageIdsRef.current.add(item.id);
    }
    setMessagesByChannel((prev) => {
      const existing = prev[channelId] || [];
      const map = new Map(existing.map((m) => [m.id, m]));
      for (const item of incoming) {
        const cur = map.get(item.id);
        map.set(item.id, cur ? { ...cur, ...item } : item);
      }
      const merged = Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
      return { ...prev, [channelId]: merged };
    });
  }, []);

  const loadMessages = useCallback(
    async (channelId: string, markRead = true) => {
      if (!getAuthToken() || !channelId) return;
      const serverKey = getServerBaseUrl() || 'local';
      loadChannelMessagesCache(serverKey, channelId)
        .then((cached) => {
          if (cached && cached.length > 0) {
            setMessagesByChannel((prev) => (prev[channelId]?.length ? prev : { ...prev, [channelId]: cached }));
          }
        })
        .catch((err) => {
          console.error('Load cached messages error:', err);
        });
      try {
        const page = await api.getChannelMessagesPage(channelId, { limit: 60 });
        if (!getAuthToken()) return;
        if (seenMessageIdsRef.current.size > 5000) seenMessageIdsRef.current.clear();
        for (const m of page.messages) {
          if (m?.id) seenMessageIdsRef.current.add(m.id);
        }
        setMessagesByChannel((prev) => {
          const pending = (prev[channelId] || []).filter((m) => String(m.id).startsWith('pending-'));
          const existingIds = new Set(page.messages.map((m: ChatMessage) => m.id));
          const merged = [...page.messages, ...pending.filter((p) => !existingIds.has(p.id))];
          void saveChannelMessagesCache(serverKey, channelId, page.messages);
          return { ...prev, [channelId]: merged };
        });
        setChannelPaging((prev) => ({
          ...prev,
          [channelId]: { hasMore: page.hasMore, nextCursor: page.nextCursor, loadingMore: false },
        }));
        if (markRead && activeTabRef.current === 'chat') {
          await markChannelAsReadOptimized(channelId, page.messages);
        }
      } catch (err) {
        notifyErrorToast(i18n.t('common:workspace.loadMessagesFailed'), err);
      }
    },
    [markChannelAsReadOptimized, notifyErrorToast],
  );

  const loadOlderMessages = useCallback(async (channelId: string) => {
    const info = channelPaging[channelId];
    if (!channelId || !info?.hasMore || !info.nextCursor || info.loadingMore) return;
    setChannelPaging((prev) => ({ ...prev, [channelId]: { ...info, loadingMore: true } }));
    try {
      const page = await api.getChannelMessagesPage(channelId, { limit: 60, before: info.nextCursor });
      setMessagesByChannel((prev) => {
        const existing = prev[channelId] || [];
        const existingIds = new Set(existing.map((m) => m.id));
        const olderUnique = page.messages.filter((m: ChatMessage) => !existingIds.has(m.id));
        return { ...prev, [channelId]: [...olderUnique, ...existing] };
      });
      setChannelPaging((prev) => ({
        ...prev,
        [channelId]: { hasMore: page.hasMore, nextCursor: page.nextCursor, loadingMore: false },
      }));
    } catch {
      setChannelPaging((prev) => ({ ...prev, [channelId]: { ...info, loadingMore: false } }));
    }
  }, [channelPaging]);

  const refreshChannels = useCallback(async () => {
    if (!getAuthToken()) return;
    try {
      const list = await api.getChannels();
      setChannels(list);
      const draftMap: Record<string, string> = {};
      for (const ch of list || []) {
        if (ch?.draft_content) draftMap[ch.id] = ch.draft_content;
      }
      setDraftsByChannel((prev) => ({ ...prev, ...draftMap }));
    } catch (err) {
      notifyErrorToast(i18n.t('common:workspace.refreshChannelsFailed'), err);
    }
  }, [notifyErrorToast]);

  const loadOlderDoneTasks = useCallback(async () => {
    if (!tasksDoneCursor) return;
    const page = await api.getDoneTaskHistory(tasksDoneCursor);
    setTasks((prev) => {
      const known = new Set(prev.map((t) => t.id));
      return [...prev, ...page.items.filter((t: TaskItem) => !known.has(t.id))];
    });
    setTasksDoneCursor(page.next_cursor || null);
  }, [tasksDoneCursor]);

  const loadOlderApprovals = useCallback(async () => {
    const oldestClosed = approvals
      .filter((a) => a.status !== 'pending' && a.status !== 'cancel_pending')
      .reduce<string | null>((min, a) => (!min || a.created_at < min ? a.created_at : min), null);
    const page = await api.getApprovalHistory(oldestClosed);
    setApprovals((prev) => {
      const known = new Set(prev.map((a) => a.id));
      return [...prev, ...page.items.filter((a: ApprovalItem) => !known.has(a.id))];
    });
    setApprovalsHasMore(Boolean(page.has_more));
  }, [approvals]);

  const ensureApprovalLoaded = useCallback(
    async (id: string): Promise<ApprovalItem | null> => {
      const known = approvals.find((a) => a.id === id);
      if (known) return known;
      const flow = await api.getApprovalFlow(id);
      const item = flow?.approval as ApprovalItem | undefined;
      if (!item) return null;
      setApprovals((prev) => (prev.some((a) => a.id === item.id) ? prev : [...prev, item]));
      return item;
    },
    [approvals],
  );

  const refreshCloud = useCallback(async () => {
    if (!getAuthToken()) return;
    try {
      const c = await api.cloudOverview(Math.min(Math.max(CLOUD_FILES_PAGE, cloudFilesLoadedRef.current), 2000));
      setCloudFolders(c.folders || []);
      const firstPage: CloudFile[] = c.files || [];
      cloudFilesLoadedRef.current = firstPage.length;
      setCloudFiles(firstPage);
      setCloudFilesCursor(c.files_next_cursor || null);
      setCloudShares(c.shares || []);
      if (c.stats) setCloudStats(c.stats);
    } catch (err) {
      console.error('Refresh cloud error:', err);
    }
  }, []);

  const mergeCloudFiles = useCallback((items: CloudFile[]) => {
    setCloudFiles((prev) => {
      const byId = new Map(prev.map((f) => [f.id, f]));
      for (const f of items) byId.set(f.id, f);
      const next = Array.from(byId.values());
      cloudFilesLoadedRef.current = next.length;
      return next;
    });
  }, []);

  const loadMoreCloudFiles = useCallback(async () => {
    if (!cloudFilesCursor) return;
    const page = await api.getCloudFilesPage({ before: cloudFilesCursor, limit: CLOUD_FILES_PAGE });
    mergeCloudFiles(page.items || []);
    setCloudFilesCursor(page.next_cursor || null);
  }, [cloudFilesCursor, mergeCloudFiles]);

  const loadCloudFilesMatching = useCallback(
    async (filter: { folder_id?: string; q?: string }) => {
      let before: string | null = null;
      for (let i = 0; i < 5; i += 1) {
        const page = await api.getCloudFilesPage({ ...filter, before, limit: 2000 });
        mergeCloudFiles(page.items || []);
        before = page.next_cursor || null;
        if (!before) break;
      }
    },
    [mergeCloudFiles],
  );

  const applyBootstrapPayload = useCallback((data: any) => {
    setAuthenticated(true);
    const bootUser = data.auth?.user || null;
    if (bootUser?.locale) {
      setAppLocale(bootUser.locale);
    }
    setAppTimeZone(bootUser?.timezone);
    setCurrentUser(bootUser);
    setOrganization(data.organization || null);
    setOrganizations(data.organizations || (data.organization ? [data.organization] : []));
    setDepartments(data.departments || []);
    setPermissions(data.auth?.permissions || []);
    setUsers(data.users || []);
    const incomingChannels: Channel[] = data.channels || [];
    setChannels(incomingChannels);
    const initialDrafts: Record<string, string> = {};
    for (const ch of incomingChannels) {
      if (ch.draft_content) initialDrafts[ch.id] = ch.draft_content;
    }
    setDraftsByChannel(initialDrafts);
    setSkills(data.skills || []);
    setApprovals(data.approvals || []);
    setApprovalsHasMore(Boolean(data.approvals_has_more));
    setProjects(data.projects || []);
    const bootTasks: TaskItem[] = data.tasks || [];
    setTasks(bootTasks);
    setTasksDoneCursor(data.tasks_done_cursor || null);
    if (data.tasks_meta) {
      setTasksMeta(data.tasks_meta);
    } else {
      setTasksMeta({
        total: bootTasks.length,
        loaded: bootTasks.length,
        limit: 200,
        has_more: Boolean(data.tasks_done_cursor),
        next_offset: bootTasks.length,
      });
    }
    setDocs(data.docs || []);
    setFiles(data.files || []);
    setStandups(data.standups || []);
    setCheckins(data.checkins || []);
    setKudos(data.kudos || []);
    setDeals(data.deals || []);
    setOkrs(data.okrs || []);
    setActiveHuddle(data.activeHuddle || null);
    setReminders(data.reminders || []);
    setUnreadMailCount(data.unreadMailCount || 0);
    setSpreadsheets(data.spreadsheets || []);
    setBaseTables(data.baseTables || []);
    if (data.cloudStats) setCloudStats(data.cloudStats);
  }, []);

  const refreshBootstrap = useCallback(async (opts?: { silent?: boolean }) => {
    if (!getAuthToken()) {
      setAuthenticated(false);
      setLoading(false);
      return;
    }
    const serverKey = getServerBaseUrl() || 'local';
    let hadCached = false;
    if (!opts?.silent) {
      const cached = await loadBootstrapCache(serverKey).catch(() => null);
      if (cached && cached.auth?.user) {
        hadCached = true;
        applyBootstrapPayload(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
    }
    try {
      const [data] = await Promise.all([api.bootstrap(), ensureMediaTicket()]);
      if (data?.security?.two_factor_pending) {
        setCurrentUser(data.auth?.user || null);
        setTwoFactorPending(true);
        return;
      }
      setTwoFactorPending(false);
      setTwoFactorRequired(Boolean(data?.security?.two_factor_required));
      applyBootstrapPayload(data);
      if (data.auth?.user && getAuthToken()) {
        setSavedAccounts(upsertSavedAccount(getAuthToken()!, data.auth.user));
      }
      void saveBootstrapCache(serverKey, data);
      if (Array.isArray(data.docs)) void saveDocsListCache(serverKey, data.docs);
      if (Array.isArray(data.spreadsheets)) void saveSheetsListCache(serverKey, data.spreadsheets);

      const firstCh = data.channels?.[0]?.id;
      if (firstCh) {
        const nextCh = data.channels.some((c: Channel) => c.id === activeChannelRef.current)
          ? activeChannelRef.current
          : firstCh;
        setActiveChannelId(nextCh);
        await loadMessages(nextCh);
      }
      await refreshCloud();
      api
        .getNotifications()
        .then((n) => setNotifications(n.notifications || []))
        .catch((err) => {
          console.error('Get notifications error:', err);
        });
      api
        .getNotificationPrefs()
        .then((p) => {
          if (p?.user_id) setNotificationPrefs(p);
        })
        .catch((err) => {
          console.error('Get notification prefs error:', err);
        });
      setError(null);
    } catch (e: any) {
      const status = e?.status;
      if (status === 401 || status === 403 || !hadCached) {
        setAuthToken(null);
        setAuthenticated(false);
        setError(e?.message || null);
      }
    } finally {
      setLoading(false);
    }
  }, [applyBootstrapPayload, loadMessages, refreshCloud]);

  useEffect(() => {
    refreshBootstrap();
    const onUnauth = () => {
      setAuthToken(null);
      setAuthenticated(false);
      setCurrentUser(null);
    };
    window.addEventListener('ekoflow:unauthorized', onUnauth);
    window.ekoflowDesktop
      ?.getMuteState?.()
      .then((res) => setDesktopMutedUntil(res?.mutedUntil || 0))
      .catch((err: unknown) => console.warn('desktop notification mute read failed', err));
    const offMute = window.ekoflowDesktop?.onMuteChanged?.((res) => {
      setDesktopMutedUntil(res?.mutedUntil || 0);
    });
    return () => {
      window.removeEventListener('ekoflow:unauthorized', onUnauth);
      offMute?.();
    };
  }, [refreshBootstrap]);

  useEffect(() => {
    if (authenticated && activeChannelId && channels.some((c) => c.id === activeChannelId) && !messagesByChannel[activeChannelId]) {
      loadMessages(activeChannelId);
    }
  }, [authenticated, activeChannelId, channels, messagesByChannel, loadMessages]);

  useEffect(() => {
    // Leaving a chat ends its "keep unread" hold; opening it again reads it as usual.
    suppressAutoReadRef.current.forEach((id) => {
      if (id !== activeChannelId) suppressAutoReadRef.current.delete(id);
    });
  }, [activeChannelId]);

  useEffect(() => {
    if (authenticated && activeTab === 'chat' && activeChannelId) {
      const ch = channelsRef.current.find((c) => c.id === activeChannelId);
      if (ch && ((ch.unread_count || 0) > 0 || (ch.mention_count || 0) > 0)) {
        void markChannelAsReadOptimized(activeChannelId, messagesByChannel[activeChannelId]);
      }
    }
  }, [authenticated, activeTab, activeChannelId, messagesByChannel, markChannelAsReadOptimized]);

  // WebSocket live sync
  useEffect(() => {
    if (!authenticated || !currentUser || twoFactorPending) return;
    let closed = false;
    let reconnectTimer: number | undefined;

    function connect() {
      const ws = new WebSocket(wsUrl('/ws'));
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        (window as any).__ekoflowWsOpen = true;
        window.dispatchEvent(new CustomEvent('ekoflow:ws-status', { detail: { connected: true } }));
        ws.send(JSON.stringify({ type: 'hello', token: getAuthToken() }));
      };

      ws.onclose = () => {
        setWsConnected(false);
        (window as any).__ekoflowWsOpen = false;
        window.dispatchEvent(new CustomEvent('ekoflow:ws-status', { detail: { connected: false } }));
        if (!closed) reconnectTimer = window.setTimeout(connect, 2500);
      };

      ws.onmessage = (ev) => {
        try {
          const { type, payload } = JSON.parse(ev.data);
          switch (type) {
            case 'cloud:updated':
              refreshCloud();
              break;
            case 'typing:start':
            case 'typing:stop': {
              const chId = payload?.channel_id;
              const uid = payload?.userId;
              if (chId && uid && uid !== currentUserRef.current?.id) setTyping(chId, uid, type === 'typing:start');
              break;
            }
            case 'message:created': {
              const msg: ChatMessage = payload;
              if (msg?.channel_id && msg.sender_id) setTyping(msg.channel_id, msg.sender_id, false);
              const meId = currentUserRef.current?.id;
              const isMine = Boolean(meId && msg.sender_id === meId);
              const isSystemMsg = msg.msg_type === 'system';
              const wasDuplicate = Boolean(msg.id && seenMessageIdsRef.current.has(msg.id));
              if (msg.id) {
                if (seenMessageIdsRef.current.size > 5000) seenMessageIdsRef.current.clear();
                seenMessageIdsRef.current.add(msg.id);
              }

              setMessagesByChannel((prev) => {
                const existing = prev[msg.channel_id] || [];
                if (existing.some((m) => m.id === msg.id)) return prev;
                if (msg.thread_root_id && !isMine) {
                  const updated = existing.map((m) =>
                    m.id === msg.thread_root_id
                      ? {
                          ...m,
                          thread_reply_count: (m.thread_reply_count || 0) + 1,
                          thread_unread_count: (m.thread_unread_count || 0) + 1,
                        }
                      : m,
                  );
                  return { ...prev, [msg.channel_id]: [...updated, msg] };
                }
                return { ...prev, [msg.channel_id]: [...existing, msg] };
              });

              if (!msg.thread_root_id) {
                const isViewingChannel =
                  activeChannelRef.current === msg.channel_id && activeTabRef.current === 'chat';
                // Only what the server kept in mentions: a blocked broad mention (big group,
                // regular member) has no "all" there and must not bump the mention badge.
                const mentionsMe =
                  Boolean(meId) && ((msg.mentions || []).includes(meId!) || (msg.mentions || []).includes('all'));

                setChannels((prev) =>
                  prev.map((c) => {
                    if (c.id !== msg.channel_id) return c;
                    const incUnread = !wasDuplicate && !isMine && !isSystemMsg && !isViewingChannel;
                    const incMention = incUnread && mentionsMe;
                    return {
                      ...c,
                      unread_count: incUnread ? (c.unread_count || 0) + 1 : c.unread_count,
                      mention_count: incMention ? (c.mention_count || 0) + 1 : c.mention_count,
                      last_message_preview: msg.recalled
                        ? i18n.t('common:workspace.recalled')
                        : msg.content || i18n.t('common:workspace.sentAttachment'),
                      last_message_at: msg.created_at,
                      // A new message brings an archived chat back, unless it is muted (as the server does).
                      archived:
                        c.archived && !isMine && !isSystemMsg && !(msg as any).is_silent && c.notification_mode !== 'mute'
                          ? false
                          : c.archived,
                    };
                  }),
                );

                if (!wasDuplicate && !isMine && !isSystemMsg && isViewingChannel) {
                  void markChannelAsReadOptimized(msg.channel_id, [msg]);
                }
              } else if (!wasDuplicate && !isMine) {
                setChannels((prev) =>
                  prev.map((c) =>
                    c.id === msg.channel_id
                      ? { ...c, thread_unread_count: (c.thread_unread_count || 0) + 1 }
                      : c,
                  ),
                );
              }
              break;
            }
            case 'message:updated': {
              const msg: ChatMessage = payload;
              setMessagesByChannel((prev) => {
                const existing = prev[msg.channel_id];
                if (!existing) return prev;
                return {
                  ...prev,
                  [msg.channel_id]: existing.map((m) =>
                    m.id === msg.id
                      ? {
                          ...m,
                          ...msg,
                          // Preserve client-local per-user flags missing from neutral broadcast
                          is_saved: msg.is_saved !== undefined ? msg.is_saved : m.is_saved,
                          card_payload: keepOwnPollVotes(m.card_payload, msg.card_payload),
                          thread_unread_count:
                            msg.thread_unread_count !== undefined ? msg.thread_unread_count : m.thread_unread_count,
                        }
                      : m,
                  ),
                };
              });
              break;
            }
            case 'draft:updated': {
              if (payload?.channel_id !== undefined) {
                const chId = String(payload.channel_id);
                const nextContent = String(payload.content || '');
                setDraftsByChannel((prev) => ({ ...prev, [chId]: nextContent }));
                setChannels((prev) =>
                  prev.map((c) => (c.id === chId ? { ...c, draft_content: nextContent } : c)),
                );
              }
              break;
            }
            case 'message:expired':
              if (payload?.channel_id && Array.isArray(payload?.ids)) {
                const gone = new Set<string>(payload.ids);
                setMessagesByChannel((prev) => {
                  const existing = prev[payload.channel_id];
                  if (!existing) return prev;
                  return { ...prev, [payload.channel_id]: existing.filter((m) => !gone.has(m.id)) };
                });
              }
              break;
            case 'message:deleted':
              setMessagesByChannel((prev) => {
                const existing = prev[payload.channel_id];
                if (!existing) return prev;
                return { ...prev, [payload.channel_id]: existing.filter((m) => m.id !== payload.id) };
              });
              break;
            case 'channel:created':
              refreshChannels();
              break;
            case 'channel:updated':
              refreshChannels();
              break;
            case 'channel:join_requests_updated':
              window.dispatchEvent(new CustomEvent('ekoflow:ws', { detail: { type, payload } }));
              break;
            case 'channel:reads_updated':
              if (payload?.channel_id && payload?.user_id && payload.user_id !== currentUser?.id) {
                // Mark the reader on the messages we already hold instead of reloading the whole
                // chat: in a big group every member's read used to refetch it for everyone.
                const readerId: string = payload.user_id;
                const readUntil: string | null = payload.last_read_at || null;
                const directIds = new Set<string>(Array.isArray(payload.message_ids) ? payload.message_ids : []);
                if (!readUntil && !directIds.size) {
                  if (payload.channel_id === activeChannelRef.current) loadMessages(payload.channel_id, false);
                  break;
                }
                setMessagesByChannel((prev) => {
                  const existing = prev[payload.channel_id];
                  if (!existing) return prev;
                  let changed = false;
                  const next = existing.map((m) => {
                    const covered = directIds.has(m.id) || (!m.thread_root_id && readUntil && m.created_at <= readUntil);
                    if (!covered || (m.read_by || []).includes(readerId)) return m;
                    changed = true;
                    return { ...m, read_by: [...(m.read_by || []), readerId] };
                  });
                  return changed ? { ...prev, [payload.channel_id]: next } : prev;
                });
              }
              break;
            case 'user:updated':
              setUsers((prev) => {
                const exists = prev.some((u) => u.id === payload.id);
                return exists ? prev.map((u) => (u.id === payload.id ? payload : u)) : [...prev, payload];
              });
              if (payload.id === currentUser?.id) setCurrentUser(payload);
              break;
            case 'project:created':
              setProjects((prev) => (prev.some((p) => p.id === payload.id) ? prev : [...prev, payload]));
              break;
            case 'task:created':
              setTasks((prev) => (prev.some((t) => t.id === payload.id) ? prev : [payload, ...prev]));
              break;
            case 'task:updated':
              setTasks((prev) => prev.map((t) => (t.id === payload.id ? payload : t)));
              break;
            case 'task_status:updated':
              window.dispatchEvent(new CustomEvent('ekoflow:task-statuses-changed'));
              break;
            case 'task:deleted':
              setTasks((prev) => prev.filter((t) => t.id !== payload.id));
              break;
            case 'doc:created':
            case 'doc:updated':
              api.getDocs().then(setDocs).catch((err: unknown) => console.error('Refresh docs error:', err));
              break;
            case 'doc:deleted':
              setDocs((prev) => prev.filter((d) => d.id !== payload.id));
              break;
            case 'approval:created':
              setApprovals((prev) => (prev.some((a) => a.id === payload.id) ? prev : [payload, ...prev]));
              break;
            case 'approval:updated':
              setApprovals((prev) => prev.map((a) => (a.id === payload.id ? payload : a)));
              break;
            case 'checkin:updated':
              setCheckins((prev) => [payload, ...prev.filter((c) => c.id !== payload.id)]);
              break;
            case 'kudos:created':
              setKudos((prev) => (prev.some((k) => k.id === payload.id) ? prev : [payload, ...prev]));
              break;
            case 'huddle:updated': {
              if (!payload) break;
              const meId = currentUserRef.current?.id;
              if (payload.ended || payload.active === false) {
                setActiveHuddle((prev) => (prev && prev.id === payload.id ? null : prev));
                break;
              }
              const parts: string[] = Array.isArray(payload.participants) ? payload.participants : [];
              if (meId && parts.includes(meId)) {
                setActiveHuddle(payload);
              } else {
                setActiveHuddle((prev) => (prev && prev.id === payload.id ? null : prev));
              }
              break;
            }
            case 'huddle:message':
            case 'huddle:reaction':
              window.dispatchEvent(new CustomEvent('ekoflow:huddle-event', { detail: { type, payload } }));
              break;
            case 'huddle:notes':
              setActiveHuddle((prev) =>
                prev && prev.id === payload?.huddle_id ? { ...prev, notes_md: payload.notes_md } : prev,
              );
              window.dispatchEvent(new CustomEvent('ekoflow:huddle-event', { detail: { type, payload } }));
              break;
            case 'rtc:peers':
            case 'rtc:peer-joined':
            case 'rtc:peer-left':
            case 'rtc:offer':
            case 'rtc:answer':
            case 'rtc:ice-candidate':
            case 'rtc:media-state':
            case 'rtc:room-full':
              window.dispatchEvent(new CustomEvent('ekoflow:rtc-event', { detail: { type, payload } }));
              break;
            case 'huddle:expired':
              setActiveHuddle((prev) => (prev && prev.id === payload?.huddle_id ? null : prev));
              window.dispatchEvent(new CustomEvent('ekoflow:huddle-event', { detail: { type, payload } }));
              window.dispatchEvent(new CustomEvent('ekoflow:rtc-event', { detail: { type, payload } }));
              break;
            case 'collab:sync':
            case 'collab:update':
            case 'collab:peers':
            case 'collab:denied':
            case 'collab:reset':
            case 'collab:saved':
            case 'collab:ack':
              window.dispatchEvent(new CustomEvent('ekoflow:collab-event', { detail: { type, payload } }));
              break;
            case 'doc:comment':
            case 'doc:comment-deleted':
              window.dispatchEvent(new CustomEvent('ekoflow:doc-comment', { detail: { type, payload } }));
              break;
            case 'mail:created':
              if (payload?.folder === 'inbox' && !payload?.is_read) {
                setUnreadMailCount((c) => c + 1);
              }
              window.dispatchEvent(new CustomEvent('ekoflow:mail-event', { detail: { type, payload } }));
              break;
            case 'mail:updated': {
              const wasUnread = Boolean(payload?.was_unread);
              const nowUnread = payload?.folder === 'inbox' && !payload?.is_read;
              if (wasUnread !== nowUnread) {
                setUnreadMailCount((c) => Math.max(0, c + (nowUnread ? 1 : -1)));
              }
              window.dispatchEvent(new CustomEvent('ekoflow:mail-event', { detail: { type, payload } }));
              break;
            }
            case 'mail:deleted':
              if (payload?.was_unread) {
                setUnreadMailCount((c) => Math.max(0, c - 1));
              }
              window.dispatchEvent(new CustomEvent('ekoflow:mail-event', { detail: { type, payload } }));
              break;
            case 'sheet:created':
            case 'sheet:updated':
            case 'sheet:deleted':
              api.getSheets().then(setSpreadsheets).catch((err: unknown) => console.error('Refresh sheets error:', err));
              break;
            case 'base:updated':
              api.getBaseTables().then(setBaseTables).catch((err: unknown) => console.error('Refresh base tables error:', err));
              break;
            case 'task_template:changed':
              window.dispatchEvent(new CustomEvent('ekoflow:task-templates-changed'));
              break;
            case 'contacts:changed':
              window.dispatchEvent(new CustomEvent('ekoflow:contacts-changed', { detail: payload }));
              break;
            case 'moments:updated':
              window.dispatchEvent(new CustomEvent('ekoflow:moments-updated'));
              break;
            case 'lingo:updated':
              window.dispatchEvent(new CustomEvent('ekoflow:lingo-updated'));
              break;
            case 'presence:update':
              if (payload?.user_id) applyPresence([payload]);
              break;
            case 'notifications:read':
              if (Array.isArray(payload?.ids) && payload.ids.length) {
                const readIds = new Set<string>(payload.ids);
                setNotifications((prev) => prev.map((n) => (readIds.has(n.id) ? { ...n, is_read: true } : n)));
              }
              break;
            case 'notification:created':
              if (payload?.user_id === currentUser?.id) {
                // A grouped chat notification comes back with the same id: move it to the top, updated.
                setNotifications((prev) => [payload, ...prev.filter((n) => n.id !== payload.id)]);
                const prefs = prefsRef.current;
                const muted = isPrefsMutedNow(
                  prefs,
                  payload.type,
                  Boolean(payload.urgent),
                  currentUserRef.current?.dnd_until,
                );
                if (!muted) {
                  pushLiveToast(payload);
                  if (prefs?.sound_enabled !== false) {
                    playNotificationChime(Boolean(payload.urgent));
                  }
                  if (prefs?.desktop_enabled !== false) {
                    const isMention = payload.type === 'mention';
                    const hidePreview = prefs?.show_preview === false;
                    showBrowserNotificationIfHidden({
                      title: hidePreview ? 'EkoFlow' : payload.title,
                      body: hidePreview ? i18n.t('settings:notifications.hiddenPreviewBody') : payload.body,
                      target_tab: payload.target_tab,
                      target_id: payload.target_id,
                      target_type: payload.target_type,
                      channel_id: payload.meta?.channel_id,
                      meta: payload.meta,
                      urgent: Boolean(payload.urgent),
                      mention: isMention,
                    });
                    if (isMention || payload.urgent) {
                      void window.ekoflowDesktop
                        ?.flashTaskbar?.(true)
                        .catch((err: unknown) => console.warn('taskbar flash failed', err));
                    }
                  }
                }
              }
              break;
            case 'call:incoming':
              if (payload?.user_id === currentUser?.id && payload?.caller_id !== currentUser?.id) {
                const prefs = prefsRef.current;
                if (!prefs?.mute_calls) {
                  setIncomingCall(payload);
                  if (prefs?.desktop_enabled !== false) {
                    const hideCaller = prefs?.show_preview === false;
                    showBrowserNotificationIfHidden({
                      title: hideCaller ? 'EkoFlow' : i18n.t('common:workspace.incomingCall', { name: payload.caller_name }),
                      body: hideCaller ? i18n.t('settings:notifications.hiddenCallBody') : payload.title,
                      target_tab: 'meetings',
                      target_id: payload.huddle_id,
                      urgent: true,
                    });
                  }
                }
              }
              break;
            case 'call:dismissed':
              if (!payload?.user_id || payload.user_id === currentUser?.id) {
                setIncomingCall((prev) =>
                  prev && (!payload?.huddle_id || prev.huddle_id === payload.huddle_id) ? null : prev,
                );
              }
              break;
            case 'call:missed':
              if (payload?.user_id === currentUser?.id) {
                setIncomingCall((prev) => (prev && prev.huddle_id === payload.huddle_id ? null : prev));
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent(CALL_MISSED_EVENT, { detail: payload }));
                }
              }
              break;
            case 'call:declined':
              if (payload?.user_id === currentUser?.id) {
                pushLiveToast({
                  id: `declined-${Date.now()}`,
                  user_id: currentUser?.id || '',
                  type: 'call',
                  title: i18n.t('common:workspace.declined', { name: payload.declined_by_name || i18n.t('common:workspace.colleague') }),
                  body: payload.title || i18n.t('common:workspace.videoMeeting'),
                  target_tab: 'meetings',
                  target_id: payload.huddle_id || null,
                  is_read: true,
                  created_at: new Date().toISOString(),
                });
              }
              break;
          }
        } catch {}
      };
    }

    const onWsSend = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail?.type && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: detail.type, payload: detail.payload || {} }));
      }
    };
    const onWsReconnect = () => {
      if (closed) return;
      if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED || wsRef.current.readyState === WebSocket.CLOSING) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        connect();
      }
    };
    window.addEventListener('ekoflow:ws-send', onWsSend);
    window.addEventListener('ekoflow:ws-reconnect', onWsReconnect);

    connect();
    return () => {
      window.removeEventListener('ekoflow:ws-send', onWsSend);
      window.removeEventListener('ekoflow:ws-reconnect', onWsReconnect);
      closed = true;
      (window as any).__ekoflowWsOpen = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [authenticated, currentUser?.id, refreshCloud, twoFactorPending]);

  const login = useCallback(
    async (email: string, password: string, totpCode?: string) => {
      const res = await api.login(email, password, totpCode);
      setAuthToken(res.token);
      if (res.user?.locale) setAppLocale(res.user.locale);
      if (res.user) setSavedAccounts(upsertSavedAccount(res.token, res.user));
      setMessagesByChannel({});
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const changeLocale = useCallback(
    async (next: AppLocale) => {
      setAppLocale(next);
      if (!getAuthToken()) return { ok: true, locale: next };
      const res = await api.updateMyLocale(next);
      if (res?.user) {
        setCurrentUser(res.user);
        setSavedAccounts(upsertSavedAccount(getAuthToken()!, res.user));
      }
      return res;
    },
    [],
  );

  const demoSwitch = useCallback(
    async (userId: string) => {
      const res = await api.demoSwitch(userId);
      setAuthToken(res.token);
      if (res.user) setSavedAccounts(upsertSavedAccount(res.token, res.user));
      setActiveChannelId('');
      setMessagesByChannel({});
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const completeTokenLogin = useCallback(
    async (token: string, user?: User, onboarding = false) => {
      setAuthToken(token);
      if (user) setSavedAccounts(upsertSavedAccount(token, user));
      if (onboarding) setNeedsOnboarding(true);
      setActiveChannelId('');
      setMessagesByChannel({});
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const createOrganization = useCallback(
    async (name: string, plan?: string) => {
      const res = await api.createOrg({ name, plan });
      setOrganization(res.organization);
      setOrganizations(res.organizations || []);
      setNeedsOnboarding(false);
      await refreshBootstrap();
      return res.organization;
    },
    [refreshBootstrap],
  );

  const markChannelUnread = useCallback(async (channelId: string, messageId?: string) => {
    suppressAutoReadRef.current.add(channelId);
    try {
      const res = await api.markChannelUnread(channelId, messageId);
      setChannels((prev) =>
        prev.map((c) =>
          c.id === channelId ? { ...c, unread_count: res.unread_count, mention_count: res.mention_count } : c,
        ),
      );
      return res;
    } catch (err) {
      suppressAutoReadRef.current.delete(channelId);
      throw err;
    }
  }, []);

  const joinOrganization = useCallback(
    async (orgCode: string) => {
      const res = await api.joinOrg(orgCode);
      // The code only asked the company's admin; nothing changes until they approve.
      if (res.pending) return { pending: true as const, orgName: res.organization?.name || res.request?.org_name || '' };
      setOrganization(res.organization);
      setOrganizations(res.organizations || []);
      setNeedsOnboarding(false);
      await refreshBootstrap();
      return res.organization;
    },
    [refreshBootstrap],
  );

  const acceptOrgInvite = useCallback(
    async (inviteId: string) => {
      const res = await api.acceptOrgInvite(inviteId);
      setOrganization(res.organization);
      setOrganizations(res.organizations || []);
      setNeedsOnboarding(false);
      await refreshBootstrap();
      return res.organization;
    },
    [refreshBootstrap],
  );

  const switchOrganization = useCallback(
    async (orgId: string) => {
      const res = await api.switchOrg(orgId);
      clearMediaTicket();
      setOrganization(res.organization);
      setOrganizations(res.organizations || []);
      await refreshBootstrap();
      return res.organization;
    },
    [refreshBootstrap],
  );

  const switchSavedAccount = useCallback(
    async (token: string) => {
      setAuthToken(token);
      setActiveChannelId('');
      setMessagesByChannel({});
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const addAccount = useCallback(
    async (email: string, password: string) => {
      const res = await api.login(email, password);
      setAuthToken(res.token);
      if (res.user) setSavedAccounts(upsertSavedAccount(res.token, res.user));
      setActiveChannelId('');
      setMessagesByChannel({});
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const logout = useCallback(async () => {
    const tok = getAuthToken();
    setAuthToken(null);
    setAuthenticated(false);
    setCurrentUser(null);
    setPermissions([]);
    setChannels([]);
    setActiveChannelId('');
    setMessagesByChannel({});
    setChannelPaging({});
    void clearOfflineCaches();
    if (tok) {
      fetch(apiUrl('/api/auth/logout'), { method: 'POST', headers: { Authorization: `Bearer ${tok}` } }).catch(() => {
        /* session cleared locally; ignore logout network errors */
      });
    }
  }, []);

  const outboxRetryTimer = useRef<number | null>(null);
  const flushOutboxRef = useRef<(() => Promise<void>) | null>(null);
  const scheduleOutboxRetry = (retryAfterSeconds: number) => {
    const waitSeconds = Math.min(Math.max(retryAfterSeconds || 5, 1), 300);
    if (outboxRetryTimer.current) window.clearTimeout(outboxRetryTimer.current);
    outboxRetryTimer.current = window.setTimeout(() => {
      outboxRetryTimer.current = null;
      void flushOutboxRef.current?.();
    }, waitSeconds * 1000);
  };
  const flushOutbox = useCallback(async () => {
    if (!getAuthToken() || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    await processOutboxQueue({
      listItems: listOutbox,
      removeItem: removeOutbox,
      execItem: async (item) => {
        if (item.kind === 'chat:send' && item.channel_id) {
          let sent: any;
          try {
            sent = await api.sendMessage(item.channel_id, item.payload);
          } catch (err: any) {
            if (err?.status === 429) {
              scheduleOutboxRetry(Number(err.retry_after));
            } else if (err?.status >= 400 && err.status < 500 && err.status !== 401 && item.temp_id) {
              setMessagesByChannel((prev) => ({
                ...prev,
                [item.channel_id!]: (prev[item.channel_id!] || []).filter((m) => m.id !== item.temp_id),
              }));
            }
            throw err;
          }
          if (item.temp_id) {
            setMessagesByChannel((prev) => ({
              ...prev,
              [item.channel_id!]: (prev[item.channel_id!] || []).map((m) => (m.id === item.temp_id ? sent : m)),
            }));
          }
        } else if (item.kind === 'attendance:toggle') {
          await api.toggleCheckin(item.payload);
        } else if (item.kind === 'doc:patch' && item.entity_id) {
          const updated: any = await api.patchDoc(item.entity_id, item.payload);
          const srvKey = getServerBaseUrl() || 'local';
          if (updated?.id) {
            setDocs((prev) => prev.map((d) => (d.id === updated.id ? { ...d, ...updated } : d)));
            void saveDocCache(srvKey, updated);
          }
          window.dispatchEvent(new CustomEvent('ekoflow:offline-synced', { detail: { kind: 'doc:patch', entityId: item.entity_id, data: updated } }));
        } else if (item.kind === 'sheet:patch' && item.entity_id) {
          const updated: any = await api.patchSheet(item.entity_id, item.payload);
          const srvKey = getServerBaseUrl() || 'local';
          if (updated?.id) {
            setSpreadsheets((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)));
            void saveSheetCache(srvKey, updated);
          }
          window.dispatchEvent(new CustomEvent('ekoflow:offline-synced', { detail: { kind: 'sheet:patch', entityId: item.entity_id, data: updated } }));
        }
      },
      onConflict: (item, conflict) => {
        window.dispatchEvent(
          new CustomEvent('ekoflow:offline-conflict', {
            detail: {
              kind: item.kind,
              entityId: item.entity_id,
              conflict,
              item: { ...item, conflict },
            },
          }),
        );
      },
    });
    setOutboxCount(await countOutbox());
  }, []);
  flushOutboxRef.current = flushOutbox;

  const sendMessageResilient = useCallback(
    async (channelId: string, body: any) => {
      const tryOfflineQueue = async () => {
        const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const optimistic: ChatMessage = {
          id: tempId,
          channel_id: channelId,
          sender_id: currentUser?.id || '',
          content: body.content || '',
          reply_to_id: body.reply_to_id || null,
          card_type: body.card_type || null,
          card_payload: body.card_payload || null,
          attachments: body.attachments || [],
          cloud_files: body.cloud_files || [],
          reactions: {},
          is_pinned: false,
          is_urgent: Boolean(body.is_urgent),
          is_silent: Boolean(body.is_silent),
          recalled: false,
          mentions: body.mentions || [],
          topic_id: body.topic_id || null,
          msg_type: 'user',
          created_at: new Date().toISOString(),
          edited_at: null,
          read_by: [],
        } as any;
        setMessagesByChannel((prev) => ({
          ...prev,
          [channelId]: [...(prev[channelId] || []), optimistic],
        }));
        await enqueueOutbox({
          kind: 'chat:send',
          channel_id: channelId,
          payload: body,
          temp_id: tempId,
          created_at: new Date().toISOString(),
          retries: 0,
        });
        setOutboxCount(await countOutbox());
        return optimistic;
      };

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return tryOfflineQueue();
      }
      try {
        return await api.sendMessage(channelId, body);
      } catch (err: any) {
        if (!err?.status) {
          return tryOfflineQueue();
        }
        throw err;
      }
    },
    [currentUser?.id],
  );

  useEffect(() => {
    countOutbox().then(setOutboxCount).catch(() => { /* IndexedDB blocked in private mode */ });
    const onOnline = () => {
      setIsOnline(true);
      void flushOutbox();
    };
    const onOffline = () => setIsOnline(false);
    const onOfflineResolved = () => {
      countOutbox().then(setOutboxCount).catch(() => {});
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('ekoflow:offline-conflict-resolved', onOfflineResolved);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('ekoflow:offline-conflict-resolved', onOfflineResolved);
    };
  }, [flushOutbox]);

  useEffect(() => {
    if (wsConnected && isOnline) {
      void flushOutbox();
    }
  }, [wsConnected, isOnline, flushOutbox]);

  // Real Device Shard Sync Agent: pull encrypted shards to local laptop disk or mobile IndexedDB
  useEffect(() => {
    if (!authenticated || !currentUser?.id || !organization?.id || !isOnline) return;
    let cancelled = false;
    const runSync = () => {
      if (cancelled) return;
      void ensureAndSyncDeviceShards({
        orgId: organization.id,
        userId: currentUser.id,
        userName: currentUser.name,
      });
    };
    const initialTimer = window.setTimeout(runSync, 3500);
    const intervalId = window.setInterval(runSync, 180000);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [authenticated, currentUser?.id, currentUser?.name, organization?.id, isOnline]);

  const markNotificationRead = useCallback(async (id: string, isRead = true) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: isRead } : n)));
    try {
      await api.markNotificationRead(id, isRead);
    } catch (err) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: !isRead } : n)));
      notifyErrorToast(i18n.t('common:workspace.notifUpdateFailed'), err);
    }
  }, [notifyErrorToast]);

  const snoozeNotification = useCallback(async (id: string, snoozedUntil: string | null) => {
    const prevSnapshot = notifications;
    setNotifications((prev) =>
      snoozedUntil ? prev.filter((n) => n.id !== id) : prev.map((n) => (n.id === id ? { ...n, snoozed_until: null, is_read: false } : n)),
    );
    try {
      await api.snoozeNotification(id, snoozedUntil);
    } catch (err) {
      setNotifications(prevSnapshot);
      notifyErrorToast(i18n.t('common:workspace.snoozeFailed'), err);
    }
  }, [notifications, notifyErrorToast]);

  const markAllNotificationsRead = useCallback(async () => {
    let snapshot: NotificationItem[] = [];
    setNotifications((prev) => {
      snapshot = prev;
      return prev.map((n) => ({ ...n, is_read: true }));
    });
    try {
      await api.markAllNotificationsRead();
    } catch (err) {
      setNotifications(snapshot);
      notifyErrorToast(i18n.t('common:workspace.markAllFailed'), err);
    }
  }, [notifyErrorToast]);

  const hasPerm = useCallback(
    (perm: string) => {
      if (permissions.includes('*')) return true;
      return permissions.includes(perm);
    },
    [permissions],
  );

  const getUser = useCallback((id: string | null | undefined) => users.find((u) => u.id === id) || null, [users]);

  const selectChannel = useCallback(
    (id: string) => {
      setActiveChannelId(id);
      setActiveTab('chat');
      loadMessages(id);
    },
    [loadMessages],
  );

  const sendTyping = useCallback(
    (channelId: string, typing: boolean) => {
      if (wsRef.current?.readyState === 1 && currentUser && channelId) {
        // The composer reports on every keystroke; send a start at most every TYPING_RESEND_MS
        // (the server drops faster ones anyway) and a stop only after a start.
        const now = Date.now();
        const last = lastTypingSentRef.current;
        const sameChannel = last?.channelId === channelId;
        if (typing && sameChannel && last!.active && now - last!.at < TYPING_RESEND_MS) return;
        if (!typing && !(sameChannel && last!.active)) return;
        lastTypingSentRef.current = { channelId, at: now, active: typing };
        wsRef.current.send(
          JSON.stringify({
            type: typing ? 'typing:start' : 'typing:stop',
            payload: { channel_id: channelId },
          }),
        );
      }
    },
    [currentUser],
  );

  const loadMoreTasks = useCallback(async () => {
    if (loadingMoreTasks || !tasksMeta.has_more) return;
    setLoadingMoreTasks(true);
    try {
      const page = await api.getTasksPage({
        limit: tasksMeta.limit || 100,
        offset: tasksMeta.next_offset || tasks.length,
      });
      setTasks((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        const extra = (page.items || []).filter((t) => !seen.has(t.id));
        return [...prev, ...extra];
      });
      setTasksMeta({
        total: page.total,
        loaded: Math.min(page.total, page.next_offset ?? tasks.length + (page.items?.length || 0)),
        limit: page.limit,
        has_more: Boolean(page.has_more),
        next_offset: page.next_offset,
      });
    } catch (err) {
      console.error('Load more tasks error:', err);
    } finally {
      setLoadingMoreTasks(false);
    }
  }, [loadingMoreTasks, tasksMeta, tasks.length]);

  return {
    loading,
    mediaTicketRev,
    authenticated,
    twoFactorPending,
    twoFactorRequired,
    error,
    theme,
    setTheme,
    activeTab,
    setActiveTab,
    openTabs,
    closeOpenTab,
    unreadMailCount,
    setUnreadMailCount,
    spreadsheets,
    baseTables,
    currentUser,
    setCurrentUser,
    organization,
    organizations,
    needsOnboarding,
    setNeedsOnboarding,
    createOrganization,
    joinOrganization,
    markChannelUnread,
    acceptOrgInvite,
    switchOrganization,
    departments,
    savedAccounts,
    currentUserId: currentUser?.id || '',
    permissions,
    hasPerm,
    login,
    demoSwitch,
    completeTokenLogin,
    switchSavedAccount,
    addAccount,
    logout,
    users,
    getUser,
    channels,
    activeChannelId,
    selectChannel,
    messagesByChannel,
    setMessagesByChannel,
    mergeChannelMessages,
    draftsByChannel,
    setDraftsByChannel,
    setChannels,
    cloudFolders,
    cloudFiles,
    cloudShares,
    cloudStats,
    refreshCloud,
    skills,
    approvals,
    approvalsHasMore,
    hasOlderDoneTasks: Boolean(tasksDoneCursor),
    hasMoreCloudFiles: Boolean(cloudFilesCursor),
    loadMoreCloudFiles,
    loadCloudFilesMatching,
    loadOlderDoneTasks,
    loadOlderApprovals,
    ensureApprovalLoaded,
    projects,
    tasks,
    tasksMeta,
    loadingMoreTasks,
    loadMoreTasks,
    docs,
    files,
    standups,
    checkins,
    kudos,
    deals,
    okrs,
    activeHuddle,
    reminders,
    notifications,
    unreadNotificationCount: notifications.filter((n) => !n.is_read).length,
    pendingApprovalsCount: approvals.filter((a) => a.status === 'pending').length,
    markNotificationRead,
    snoozeNotification,
    markAllNotificationsRead,
    notificationPrefs,
    setNotificationPrefs,
    liveToasts,
    dismissToast,
    incomingCall,
    dismissIncomingCall,
    typingByChannel,
    wsConnected,
    sendTyping,
    refreshChannels,
    loadMessages,
    loadOlderMessages,
    channelPaging,
    sendMessageResilient,
    isOnline,
    outboxCount,
    flushOutbox,
    refreshBootstrap,
    changeLocale,
  };
}
