import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_MESSAGE_WINDOWS, withinMessageWindow, type MessageWindows } from '../utils/messageWindows';
import { useVirtualizer } from '@tanstack/react-virtual';
import { decorateChatStream } from '../utils/chatTimeline';
import { sortChatChannels } from '../utils/chatList';
import { unreadMentionIds } from '../utils/unreadMentions';
import { Trans, useTranslation } from 'react-i18next';
import { presenceKind, usePresence } from '../store/presence';
import type { TFunction } from 'i18next';
import {
  Archive,
  ArchiveRestore,
  Hash,
  User as UserIcon,
  Bot,
  Lock,
  Search,
  Plus,
  Headphones,
  Pin,
  HardDrive,
  Smile,
  Reply,
  MessageSquare,
  Forward,
  Bookmark,
  CheckSquare,
  Edit3,
  RotateCcw,
  X,
  FileText,
  Download,
  UploadCloud,
  ChevronLeft,
  Users,
  AlertTriangle,
  AlarmClock,
  CheckCheck,
  MailOpen,
  Bell,
  BellOff,
  CheckCircle2,
  Circle,
  FolderOpen,
  Pencil,
  Check,
  Copy,
  Layers,
  Image as ImageIcon,
  CalendarDays,
  Contact2,
  Zap,
  FileSpreadsheet,
  Table2,
  ExternalLink,
  BellRing,
  Megaphone,
  Video,
  FolderPlus,
  BookOpen,
  AtSign,
  Moon,
  History,
  Play,
} from 'lucide-react';
import {
  api,
  compressImageFile,
  imagePreviewUrl,
  makeUploadPreview,
  formatBytes,
  formatDateShort,
  formatTimeShort,
  uploadFilesWithProgress,
  withAuthUrl,
} from '../api';
import { commsExtApi } from '../api/commsExt';
import { vnTodayIso } from '../utils/vnDate';
import type {
  Channel,
  ChannelTabItem,
  ChatFolderItem,
  ChatMessage,
  CloudFile,
  DocItem,
  FileRecord,
  LingoTerm,
  MessageEditHistoryItem,
  NavTab,
  NotificationPreferences,
  SavedMessageItem,
  SkillConfig,
  TaskProject,
  TaskItem,
  ApprovalItem,
  User,
} from '../types';
import { SkillCardMessage } from '../components/SkillCardMessage';
import { QuickTaskModal } from '../components/QuickTaskModal';
import { RichComposerBar } from '../components/chat/RichComposerBar';
import LinkPreviewCard from '../components/chat/LinkPreviewCard';
import { ChatFolderEditor } from '../components/chat/ChatFolderEditor';
import { GroupMembersDrawer } from '../components/chat/GroupMembersDrawer';
import { ChannelWorkRail } from '../components/chat/ChannelWorkRail';
import { ThreadDrawer } from '../components/chat/ThreadDrawer';
import { NewChatModal } from '../components/chat/NewChatModal';
import { ForwardModal } from '../components/chat/ForwardModal';
import { CloudPickerModal } from '../components/chat/CloudPickerModal';
import { ReadReceiptsPopover } from '../components/chat/ReadReceiptsPopover';
import { ChatSponsoredCard } from '../components/ChatSponsoredCard';

const CHANNEL_AVATAR_PALETTE = ['#0B1F5C', '#1D4ED8', '#0F766E', '#334155', '#0369A1', '#1E3A8A'];

function getChannelAvatarColor(channelId: string): string {
  let hash = 0;
  for (let i = 0; i < channelId.length; i++) {
    hash = (hash * 31 + channelId.charCodeAt(i)) | 0;
  }
  return CHANNEL_AVATAR_PALETTE[Math.abs(hash) % CHANNEL_AVATAR_PALETTE.length];
}

function getChannelInitials(name: string): string {
  const clean = String(name || '').replace(/^[^a-zA-Z0-9\p{L}]+/u, '').trim();
  const parts = clean.split(/[\s:·\-_/]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
  }
  return (clean.slice(0, 2) || 'EK').toUpperCase();
}

function cleanChatPreview(raw: string): { text: string; isVideo: boolean } {
  const s = String(raw || '').trim();
  // Match legacy Vietnamese or localized meeting-ended preview strings stored in DB
  const isVideo =
    s.startsWith('📹') ||
    /\u0110\u00e3 k\u1ebft th\u00fac cu\u1ed9c h\u1ecdp|Meeting ended|\u4f1a\u8bae\u5df2\u7ed3\u675f/i.test(s);
  const text = s.replace(/^[📹📌⚡🚀🎉🔥]+\s*/u, '').trim();
  return { text, isVideo };
}

interface ChatViewProps {
  messageWindows?: MessageWindows;
  channels: Channel[];
  activeChannelId: string;
  onSelectChannel: (id: string) => void;
  messages: ChatMessage[];
  users: User[];
  cloudFiles: CloudFile[];
  docs: DocItem[];
  currentUserId: string;
  getUser: (id: string | null | undefined) => User | null;
  hasPerm: (perm: string) => boolean;
  skills: SkillConfig[];
  typingUserIds: string[];
  onSendTyping: (typing: boolean) => void;
  onOpenSkillModal: (key: string) => void;
  onPreviewFile: (f: FileRecord) => void;
  onNavigateTab: (tab: NavTab) => void;
  onStartHuddle: (channelId: string, title: string) => void;
  onRefreshChannels: () => void;
  onMarkUnread?: (channelId: string, messageId?: string) => Promise<unknown>;
  onReloadMessages: (channelId: string) => void;
  hasMoreMessages?: boolean;
  loadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => Promise<void> | void;
  onSendMessageResilient?: (channelId: string, body: any) => Promise<any>;
  activeOrgId?: string;
  onOpenBilling?: () => void;
  draftsByChannel?: Record<string, string>;
  onDraftUpdated?: (channelId: string, content: string) => void;
  onMergeMessages?: (channelId: string, msgs: ChatMessage[]) => void;
  onThreadReadLocal?: (channelId: string, rootId: string) => void;
  onToggleSavedLocal?: (channelId: string, msgId: string, saved: boolean) => void;
  notificationPrefs?: NotificationPreferences | null;
  onNotificationPrefsUpdated?: (prefs: NotificationPreferences) => void;
  projects?: TaskProject[];
  tasks?: TaskItem[];
  approvals?: ApprovalItem[];
  pendingJumpMessageId?: string | null;
  onClearPendingJumpMessage?: () => void;
}

const QUICK_EMOJIS = ['👍', '❤️', '🔥', '🚀', '👏'];

function extractFirstUrl(text: string): string | null {
  const m = text.match(/(https?:\/\/[^\s<>)\]]+)/i);
  return m ? m[1] : null;
}

function formatUrlPreview(
  rawUrl: string,
  t: TFunction<'chat'>,
): { host: string; title: string; desc: string; href: string } | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, '');
    if (host.includes('chromewebstore.google.com')) {
      return {
        host,
        title: 'Chrome Web Store',
        desc: t('urlPreview.chromeWebStoreDesc'),
        href: u.toString(),
      };
    }
    if (host.includes('github.com')) {
      return {
        host,
        title: `GitHub · ${u.pathname.replace(/^\//, '') || 'Repository'}`,
        desc: t('urlPreview.githubDesc'),
        href: u.toString(),
      };
    }
    const cleanPath = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname.replace(/^\//, '')) : '';
    return {
      host,
      title: cleanPath ? `${host} — ${cleanPath.slice(0, 48)}` : host,
      desc: t('urlPreview.externalLinkDesc', { url: u.toString() }),
      href: u.toString(),
    };
  } catch {
    return null;
  }
}

function renderFormattedText(
  text: string,
  lingoTerms: LingoTerm[] = [],
  onClickLingo?: (term: LingoTerm) => void,
) {
  const parts = text.split(
    /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|__[^_]+__|\*[^*\n]+\*|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s<>)\]]+|@(?:all|bot|ekobot|[^\s]+))/gi,
  );

  const lingoLookup = new Map<string, LingoTerm>();
  const lingoKeys: string[] = [];
  for (const t of lingoTerms) {
    if (t.term) {
      lingoLookup.set(t.term.toLowerCase(), t);
      lingoKeys.push(t.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
  }
  const lingoRegex = lingoKeys.length > 0 ? new RegExp(`\\b(${lingoKeys.join('|')})\\b`, 'gi') : null;

  const renderPlainWithLingo = (plain: string, baseKey: number) => {
    if (!lingoRegex || !onClickLingo) return <React.Fragment key={baseKey}>{plain}</React.Fragment>;
    const segs = plain.split(lingoRegex);
    return (
      <React.Fragment key={baseKey}>
        {segs.map((seg, si) => {
          const hit = seg ? lingoLookup.get(seg.toLowerCase()) : undefined;
          if (!hit) return <React.Fragment key={si}>{seg}</React.Fragment>;
          return (
            <button
              key={si}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClickLingo(hit);
              }}
              data-testid={`lingo-inline-${hit.term}`}
              title={`EkoLingo: ${hit.definition}`}
              className="border-b border-dotted border-current font-semibold cursor-help hover:opacity-80 inline"
            >
              {seg}
            </button>
          );
        })}
      </React.Fragment>
    );
  };

  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="px-1.5 py-0.5 rounded bg-black/15 font-mono text-[12px]">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('~~') && part.endsWith('~~') && part.length > 4) {
      return <del key={idx} className="opacity-75">{part.slice(2, -2)}</del>;
    }
    if (part.startsWith('__') && part.endsWith('__') && part.length > 4) {
      return <span key={idx} className="underline">{part.slice(2, -2)}</span>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    const mdLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/i);
    if (mdLink) {
      return (
        <a
          key={idx}
          href={mdLink[2]}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="underline font-semibold break-all"
        >
          {mdLink[1]}
        </a>
      );
    }
    if (/^https?:\/\//i.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="underline break-all"
        >
          {part}
        </a>
      );
    }
    if (part.startsWith('@') && part.length > 1) {
      return (
        <span key={idx} className="font-bold px-1 rounded bg-black/10">
          {part}
        </span>
      );
    }
    return renderPlainWithLingo(part, idx);
  });
}

export const ChatView: React.FC<ChatViewProps> = ({
  messageWindows = DEFAULT_MESSAGE_WINDOWS,
  channels,
  activeChannelId,
  onSelectChannel,
  messages,
  users,
  cloudFiles,
  docs,
  currentUserId,
  getUser,
  hasPerm,
  skills,
  typingUserIds,
  onSendTyping,
  onOpenSkillModal,
  onPreviewFile,
  onNavigateTab,
  onStartHuddle,
  onRefreshChannels,
  onMarkUnread,
  onReloadMessages,
  hasMoreMessages = false,
  loadingOlderMessages = false,
  onLoadOlderMessages,
  onSendMessageResilient,
  activeOrgId = 'org-ekotech',
  onOpenBilling,
  draftsByChannel = {},
  onDraftUpdated,
  onMergeMessages,
  onThreadReadLocal,
  onToggleSavedLocal,
  notificationPrefs = null,
  onNotificationPrefsUpdated,
  projects = [],
  tasks = [],
  approvals = [],
  pendingJumpMessageId = null,
  onClearPendingJumpMessage,
}) => {
  const { t, i18n } = useTranslation('chat');
  const [sidebarTab, setSidebarTab] = useState<'all' | 'unread' | 'groups' | 'dm' | 'saved'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [channelQuery, setChannelQuery] = useState('');
  const [mobileShowStream, setMobileShowStream] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [savedMessages, setSavedMessages] = useState<SavedMessageItem[]>([]);

  // Right drawers & modals
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);
  const [drawerInitialTab, setDrawerInitialTab] = useState<'members' | 'pins' | 'media' | 'settings'>('members');
  const [threadRootId, setThreadRootId] = useState<string | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
  const [remindMenuFor, setRemindMenuFor] = useState<string | null>(null);
  const [notifyMenuFor, setNotifyMenuFor] = useState<string | null>(null);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
  const [readsMsgId, setReadsMsgId] = useState<string | null>(null);
  const [taskFromMsg, setTaskFromMsg] = useState<ChatMessage | null>(null);
  const [channelTaskOpen, setChannelTaskOpen] = useState(false);

  useEffect(() => {
    if (!pendingJumpMessageId) return;
    void jumpToMessage(pendingJumpMessageId).finally(() => {
      onClearPendingJumpMessage?.();
    });
  }, [pendingJumpMessageId, activeChannelId]);

  // Telegram Context Menu, Multi-Select Merge-Forward & Pinned Banner
  const [contextMenu, setContextMenu] = useState<{ msg: ChatMessage; x: number; y: number } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<string[]>([]);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [pinnedBannerIdx, setPinnedBannerIdx] = useState(0);

  // Search & filter in channel (FTS5 server-side)
  const [showInSearch, setShowInSearch] = useState(false);
  const [pinningChannelId, setPinningChannelId] = useState<string | null>(null);
  const [markingReadId, setMarkingReadId] = useState<string | null>(null);
  const [mutingChannelId, setMutingChannelId] = useState<string | null>(null);
  const [inSearchQuery, setInSearchQuery] = useState('');
  const [inSearchSenderId, setInSearchSenderId] = useState('');
  const [inSearchDateFrom, setInSearchDateFrom] = useState('');
  const [inSearchDateTo, setInSearchDateTo] = useState('');
  const [inSearchType, setInSearchType] = useState<'all' | 'file' | 'image' | 'link'>('all');
  const [inSearchResults, setInSearchResults] = useState<ChatMessage[]>([]);
  const [inSearchTotal, setInSearchTotal] = useState(0);
  const [inSearchScanCapped, setInSearchScanCapped] = useState(false);
  const [inSearchHasMore, setInSearchHasMore] = useState(false);
  const [inSearchLoading, setInSearchLoading] = useState(false);
  const [streamFilter, setStreamFilter] = useState<'all' | 'pinned' | 'urgent' | 'files'>('all');

  // Edit history & DND quick schedule UI
  const [historyModalMsg, setHistoryModalMsg] = useState<ChatMessage | null>(null);
  const [historyItems, setHistoryItems] = useState<MessageEditHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [dndOpen, setDndOpen] = useState(false);
  const [dndEnabled, setDndEnabled] = useState(Boolean(notificationPrefs?.dnd_enabled));
  const [dndStart, setDndStart] = useState(notificationPrefs?.dnd_start || '22:00');
  const [dndEnd, setDndEnd] = useState(notificationPrefs?.dnd_end || '07:00');
  const [dndSaving, setDndSaving] = useState(false);

  // Composer state
  const [draft, setDraft] = useState('');
  const skipDraftSyncRef = useRef(false);
  const [isUrgent, setIsUrgent] = useState(false);
  const [isSilent, setIsSilent] = useState(false);

  // Channel Topics & Jump-to-Message
  const [topics, setTopics] = useState<any[]>([]);
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);
  const [topicMessages, setTopicMessages] = useState<ChatMessage[] | null>(null);
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [newTopicTitle, setNewTopicTitle] = useState('');
  const [channelTabs, setChannelTabs] = useState<ChannelTabItem[]>([]);
  const [addTabOpen, setAddTabOpen] = useState(false);
  const [newTabTitle, setNewTabTitle] = useState('');
  const [newTabType, setNewTabType] = useState<'doc' | 'sheet' | 'base' | 'link'>('doc');
  const [newTabUrl, setNewTabUrl] = useState('');
  const [lingoTerms, setLingoTerms] = useState<LingoTerm[]>([]);
  const [activeLingo, setActiveLingo] = useState<LingoTerm | null>(null);
  const [chatFolders, setChatFolders] = useState<ChatFolderItem[]>([]);
  const [activeChatFolderId, setActiveChatFolderId] = useState<string | null>(null);
  const [folderEditor, setFolderEditor] = useState<{ folder: ChatFolderItem | null; initial: string[] } | null>(null);
  const [announceOpen, setAnnounceOpen] = useState(false);
  const [announceDraft, setAnnounceDraft] = useState('');
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [stagedFiles, setStagedFiles] = useState<{ file: File; previewUrl?: string }[]>([]);
  const [stagedCloudFiles, setStagedCloudFiles] = useState<CloudFile[]>([]);
  const [compressMode, setCompressMode] = useState(true);
  const [uploading, setUploading] = useState<{ percent: number; speedBps: number; abort: () => void } | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [emojiMenuFor, setEmojiMenuFor] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Composer Plus-menu Modals
  const [docsPickerOpen, setDocsPickerOpen] = useState(false);
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [eventForm, setEventForm] = useState({
    title: '',
    event_date: vnTodayIso(0),
    start_time: '09:30',
    end_time: '10:30',
    room_or_link: t('eventModal.defaultRoom'),
  });
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const streamScrollRef = useRef<HTMLDivElement | null>(null);
  const prevNewestIdRef = useRef<string | null>(null);
  const prevChannelIdRef = useRef<string>(activeChannelId);

  const activeChannel = channels.find((c) => c.id === activeChannelId) || channels[0];
  const canModerateActive =
    hasPerm('*') || ['owner', 'admin'].includes((activeChannel?.members || []).find((m) => m.user_id === currentUserId)?.member_role || '');
  const canEditOwn = (m: ChatMessage) => withinMessageWindow(m.created_at, messageWindows.editMinutes);
  const canRecallOwn = (m: ChatMessage) => canModerateActive || withinMessageWindow(m.created_at, messageWindows.recallMinutes);
  const seamHold = useRef<{ id: string; lastReadAt: string | null; unreadCount: number; openedAt: string } | null>(null);
  if (activeChannel && seamHold.current?.id !== activeChannel.id) {
    seamHold.current = {
      id: activeChannel.id,
      lastReadAt: activeChannel.last_read_at || null,
      unreadCount: activeChannel.unread_count || 0,
      openedAt: new Date().toISOString(),
    };
  }
  const seam = seamHold.current?.id === activeChannel?.id ? seamHold.current : null;
  const canCreateChannel = hasPerm('channel:create');
  const canDecideApproval = hasPerm('approval:decide');
  const isGlobalAdmin = hasPerm('*');

  const pinnedMsgs = useMemo(() => messages.filter((m) => m.is_pinned && !m.recalled), [messages]);
  // Messages that mention me and arrived since I last read this chat: the "@" button steps
  // through them, oldest first, like Telegram.
  const [visitedMentionIds, setVisitedMentionIds] = useState<string[]>([]);
  useEffect(() => setVisitedMentionIds([]), [activeChannelId]);
  const unreadMentionList = useMemo(
    () =>
      unreadMentionIds(messages, {
        selfId: currentUserId,
        since: seam?.lastReadAt,
        until: seam?.openedAt,
        visited: visitedMentionIds,
      }),
    [messages, seam?.lastReadAt, seam?.openedAt, currentUserId, visitedMentionIds],
  );

  useEffect(() => {
    setSelectMode(false);
    setSelectedMsgIds([]);
    setContextMenu(null);
    setPinnedBannerIdx(0);
    setActiveTopicId(null);
    setTopicMessages(null);
    if (activeChannel && activeChannel.type !== 'dm') {
      api.getChannelTopics(activeChannel.id).then((rows) => setTopics(Array.isArray(rows) ? rows : [])).catch(() => setTopics([]));
    } else {
      setTopics([]);
    }
    if (activeChannel) {
      api.getChannelTabs(activeChannel.id).then((r) => setChannelTabs(r.tabs || [])).catch(() => setChannelTabs([]));
    } else {
      setChannelTabs([]);
    }
    setAddTabOpen(false);
    setAnnounceOpen(false);
    setAnnounceDraft(activeChannel?.announcement_text || '');
    setInSearchQuery('');
    setInSearchSenderId('');
    setInSearchDateFrom('');
    setInSearchDateTo('');
    setInSearchType('all');
    setInSearchResults([]);
    setInSearchTotal(0);
    setInSearchHasMore(false);
    const restoredDraft = draftsByChannel[activeChannelId] ?? activeChannel?.draft_content ?? '';
    skipDraftSyncRef.current = true;
    setDraft(restoredDraft);
  }, [activeChannelId]);

  // Sync draft updates arriving from another session via WS
  useEffect(() => {
    const incoming = draftsByChannel[activeChannelId];
    if (incoming !== undefined && incoming !== draft && document.activeElement?.getAttribute('data-testid') !== 'chat-input') {
      skipDraftSyncRef.current = true;
      setDraft(incoming);
    }
  }, [draftsByChannel, activeChannelId]);

  // Persist draft to server (debounced) so Desktop & Web stay synced
  useEffect(() => {
    if (!activeChannel?.id) return;
    if (skipDraftSyncRef.current) {
      skipDraftSyncRef.current = false;
      return;
    }
    const chId = activeChannel.id;
    const timer = window.setTimeout(async () => {
      try {
        await api.saveChannelDraft(chId, draft, replyTo?.id || null);
        onDraftUpdated?.(chId, draft);
      } catch (err) {
        showNotice(err instanceof Error ? err.message : t('errors.syncDraft'));
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [draft, activeChannel?.id, replyTo?.id]);

  // Keep local DND fields synced when prefs load
  useEffect(() => {
    if (notificationPrefs) {
      setDndEnabled(Boolean(notificationPrefs.dnd_enabled));
      setDndStart(notificationPrefs.dnd_start || '22:00');
      setDndEnd(notificationPrefs.dnd_end || '07:00');
    }
  }, [notificationPrefs?.dnd_enabled, notificationPrefs?.dnd_start, notificationPrefs?.dnd_end]);

  // Debounced server-side FTS5 search + filters
  const hasActiveServerSearch = Boolean(
    showInSearch && (inSearchQuery.trim() || inSearchSenderId || inSearchDateFrom || inSearchDateTo || inSearchType !== 'all'),
  );

  async function runServerSearch(offsetVal = 0, append = false) {
    if (!activeChannel?.id) return;
    setInSearchLoading(true);
    try {
      const res = await api.getChannelMessagesPage(activeChannel.id, {
        q: inSearchQuery.trim() || undefined,
        sender_id: inSearchSenderId || undefined,
        date_from: inSearchDateFrom || undefined,
        date_to: inSearchDateTo || undefined,
        type: inSearchType !== 'all' ? inSearchType : undefined,
        filter: streamFilter !== 'all' ? streamFilter : undefined,
        limit: 20,
        offset: offsetVal,
      });
      setInSearchResults((prev) => (append ? [...prev, ...res.messages] : res.messages));
      setInSearchTotal(res.totalCount);
      if (!append) setInSearchScanCapped(res.scanCapped);
      setInSearchHasMore(res.hasMore);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.searchChannel'));
    } finally {
      setInSearchLoading(false);
    }
  }

  useEffect(() => {
    if (!hasActiveServerSearch || !activeChannel?.id) {
      if (!hasActiveServerSearch) {
        setInSearchResults([]);
        setInSearchTotal(0);
        setInSearchHasMore(false);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      void runServerSearch(0, false);
    }, 260);
    return () => clearTimeout(timer);
  }, [hasActiveServerSearch, activeChannel?.id, inSearchQuery, inSearchSenderId, inSearchDateFrom, inSearchDateTo, inSearchType, streamFilter]);

  useEffect(() => {
    api.getLingoTerms().then((r) => setLingoTerms(r.terms || [])).catch((err) => {
      console.error('Load lingo terms error:', err);
    });
    api.getChatFolders().then((r) => setChatFolders(r.folders || [])).catch((err) => {
      console.error('Load chat folders error:', err);
    });
  }, []);

  useEffect(() => {
    if (!activeTopicId || !activeChannel) {
      setTopicMessages(null);
      return;
    }
    commsExtApi
      .getTopicMessages(activeChannel.id, activeTopicId)
      .then((rows) => setTopicMessages(Array.isArray(rows) ? rows : []))
      .catch((err) => {
        setTopicMessages(null);
        showNotice(err instanceof Error ? err.message : t('errors.loadTopicMessages'));
      });
  }, [activeTopicId, activeChannel?.id, messages.length]);

  async function jumpToMessage(msgId: string) {
    if (!msgId) return;
    try {
      const ctx = await api.getMessageContext(msgId);
      if (ctx?.channel_id && Array.isArray(ctx.messages) && ctx.messages.length > 0) {
        onMergeMessages?.(ctx.channel_id, ctx.messages);
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.loadMessageContext'));
    }
    setActiveTopicId(null);
    setHighlightedMsgId(msgId);
    window.setTimeout(() => {
      const el = document.querySelector(`[data-msg-id="${msgId}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
    window.setTimeout(() => setHighlightedMsgId((cur) => (cur === msgId ? null : cur)), 2600);
  }

  async function openEditHistory(msg: ChatMessage) {
    setHistoryModalMsg(msg);
    setHistoryItems([]);
    setHistoryLoading(true);
    try {
      const data = await api.getMessageHistory(msg.id);
      setHistoryItems(Array.isArray(data?.edits) ? data.edits : []);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.loadEditHistory'));
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (contextMenu) setContextMenu(null);
        else if (selectMode) {
          setSelectMode(false);
          setSelectedMsgIds([]);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [contextMenu, selectMode]);

  useEffect(() => {
    const newestId = messages[messages.length - 1]?.id || null;
    if (prevChannelIdRef.current !== activeChannelId || (newestId && newestId !== prevNewestIdRef.current)) {
      streamEndRef.current?.scrollIntoView({ behavior: prevChannelIdRef.current !== activeChannelId ? 'auto' : 'smooth' });
    }
    prevChannelIdRef.current = activeChannelId;
    prevNewestIdRef.current = newestId;
  }, [activeChannelId, messages]);

  useEffect(() => {
    if (sidebarTab === 'saved') {
      api
        .getSavedMessages()
        .then(setSavedMessages)
        .catch((err) => {
          showNotice(err instanceof Error ? err.message : t('errors.loadSavedMessages'));
        });
    }
  }, [sidebarTab]);

  function showNotice(txt: string) {
    setToast(txt);
    window.setTimeout(() => setToast(null), 2400);
  }

  async function togglePinChat(ch: { id: string; pinned_chat?: boolean }) {
    if (pinningChannelId) return;
    setPinningChannelId(ch.id);
    try {
      await api.updateChannelMember(ch.id, currentUserId, { pinned_chat: !ch.pinned_chat });
      await onRefreshChannels();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.pinChat'));
    } finally {
      setPinningChannelId(null);
    }
  }

  async function toggleArchiveChat(ch: { id: string; archived?: boolean }) {
    try {
      await api.updateChannelMember(ch.id, currentUserId, { archived: !ch.archived });
      await onRefreshChannels();
      showNotice(ch.archived ? t('sidebar.unarchivedNotice') : t('sidebar.archivedNotice'));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.archiveChat'));
    }
  }

  async function markChatUnread(channelId: string, messageId?: string) {
    if (!onMarkUnread) return;
    try {
      await onMarkUnread(channelId, messageId);
      showNotice(t('actions.markUnreadSuccess'));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.markUnread'));
    }
  }

  async function remindAboutMessage(m: ChatMessage, preset: '20m' | '1h' | 'tomorrow') {
    setRemindMenuFor(null);
    const when = new Date();
    if (preset === '20m') when.setMinutes(when.getMinutes() + 20);
    else if (preset === '1h') when.setHours(when.getHours() + 1);
    else {
      when.setDate(when.getDate() + 1);
      when.setHours(9, 0, 0, 0);
    }
    const snippet = (m.content || t('reminder.attachmentFallback')).replace(/\s+/g, ' ').slice(0, 80);
    try {
      await api.createReminder({ message_id: m.id, text: snippet, remind_at: when.toISOString() });
      showNotice(t('reminder.setFor', { time: formatTimeShort(when.toISOString()) }));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('reminder.failed'));
    }
  }

  async function markChatRead(ch: { id: string }) {
    if (markingReadId) return;
    setMarkingReadId(ch.id);
    try {
      await api.markChannelRead(ch.id);
      await onRefreshChannels();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.markRead'));
    } finally {
      setMarkingReadId(null);
    }
  }

  // all / mentions only / mute for a while / mute until turned back on
  async function setChatNotify(ch: { id: string }, choice: 'all' | 'mentions' | 'mute' | number) {
    if (mutingChannelId) return;
    setNotifyMenuFor(null);
    setMutingChannelId(ch.id);
    try {
      await api.updateChannelMember(
        ch.id,
        currentUserId,
        typeof choice === 'number' ? { mute_minutes: choice } : { notification_mode: choice },
      );
      await onRefreshChannels();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : t('errors.muteChat'));
    } finally {
      setMutingChannelId(null);
    }
  }

  const filteredChannels = useMemo(() => {
    const activeFolder = activeChatFolderId ? chatFolders.find((f) => f.id === activeChatFolderId) : null;
    const rows = channels.filter((c) => {
      // Archived chats live in their own list; everything else shows the rest.
      if (Boolean(c.archived) !== showArchived) return false;
      if (sidebarTab === 'unread' && c.unread_count <= 0) return false;
      if (sidebarTab === 'groups' && c.type !== 'channel') return false;
      if (sidebarTab === 'dm' && c.type !== 'dm') return false;
      if (activeFolder && !activeFolder.channel_ids.includes(c.id)) return false;
      if (channelQuery.trim() && !c.name.toLowerCase().includes(channelQuery.toLowerCase())) return false;
      return true;
    });
    return sortChatChannels(rows);
  }, [channels, sidebarTab, channelQuery, activeChatFolderId, chatFolders, showArchived]);
  const archivedCount = useMemo(() => channels.filter((c) => c.archived).length, [channels]);
  useEffect(() => {
    if (showArchived && archivedCount === 0) setShowArchived(false);
  }, [showArchived, archivedCount]);

  // Real presence (who has EkoFlow open) for DM partners in the list and the open DM.
  const dmPeerIdOf = (ch: Channel | undefined | null): string | null => {
    if (!ch || ch.type !== 'dm' || ch.id === 'dm-ekobot') return null;
    return ch.members?.find((m) => m.user_id !== currentUserId)?.user_id || (ch as any).dm_peer?.id || null;
  };
  const activeDmPeerId = dmPeerIdOf(activeChannel);
  const presence = usePresence([activeDmPeerId, ...filteredChannels.slice(0, 80).map((c) => dmPeerIdOf(c))]);
  const activePresenceText = (() => {
    const pk = activeDmPeerId ? presenceKind(presence.get(activeDmPeerId)) : null;
    if (!pk) return null;
    switch (pk.kind) {
      case 'hidden':
        return t('presence.recently');
      case 'online':
        return t('presence.online');
      case 'justNow':
        return t('presence.justNow');
      case 'minutes':
        return t('presence.minutesAgo', { n: pk.n });
      case 'hours':
        return t('presence.hoursAgo', { n: pk.n });
      case 'days':
        return t('presence.daysAgo', { n: pk.n });
      default:
        return t('presence.longAgo');
    }
  })();

  const visibleMessages = useMemo(() => {
    const sourceList = activeTopicId && topicMessages ? topicMessages : messages;
    return sourceList.filter((m) => {
      if (streamFilter === 'pinned' && !m.is_pinned) return false;
      if (streamFilter === 'urgent' && !m.is_urgent) return false;
      if (streamFilter === 'files' && !m.attachments.length && !(m.cloud_files?.length)) return false;
      if (inSearchQuery.trim() && !m.content.toLowerCase().includes(inSearchQuery.toLowerCase())) return false;
      return true;
    });
  }, [messages, topicMessages, activeTopicId, streamFilter, inSearchQuery]);

  const streamDecor = useMemo(() => {
    const showUnread = streamFilter === 'all' && !inSearchQuery.trim() && !activeTopicId;
    return decorateChatStream(
      visibleMessages.map((m) => ({
        id: m.id,
        sender_id: m.sender_id,
        created_at: m.created_at,
        breakBefore: m.msg_type === 'system' || Boolean(m.reply_to_id),
        countsAsUnread: m.msg_type !== 'system' && !m.recalled,
      })),
      {
        locale: i18n.resolvedLanguage || i18n.language,
        unreadCount: showUnread ? seam?.unreadCount || 0 : 0,
        lastReadAt: showUnread ? seam?.lastReadAt || null : null,
        selfId: currentUserId,
      },
    );
  }, [
    visibleMessages,
    streamFilter,
    inSearchQuery,
    activeTopicId,
    activeChannel?.id,
    seam?.lastReadAt,
    seam?.unreadCount,
    currentUserId,
    i18n.language,
    i18n.resolvedLanguage,
  ]);

  const useVirtualStream = visibleMessages.length > 80;
  const messageVirtualizer = useVirtualizer({
    count: useVirtualStream ? visibleMessages.length : 0,
    getScrollElement: () => streamScrollRef.current,
    estimateSize: () => 86,
    overscan: 10,
  });

  async function handleLoadOlderClick() {
    if (!onLoadOlderMessages || loadingOlderMessages) return;
    const scroller = streamScrollRef.current;
    const prevHeight = scroller?.scrollHeight || 0;
    await onLoadOlderMessages();
    if (scroller) {
      window.requestAnimationFrame(() => {
        const delta = scroller.scrollHeight - prevHeight;
        if (delta > 0) scroller.scrollTop += delta;
      });
    }
  }

  // Slash & @mention popovers
  const slashQuery = draft.startsWith('/') && !draft.includes(' ') ? draft.slice(1).toLowerCase() : null;
  const slashMatches = useMemo(() => {
    if (slashQuery === null) return [];
    return skills.filter((s) => s.enabled && (s.slash_cmd.slice(1).includes(slashQuery) || s.name.toLowerCase().includes(slashQuery)));
  }, [slashQuery, skills]);

  const mentionMatch = draft.match(/(?:^|\s)@([^\s]*)$/);
  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch[1].toLowerCase();
    const list = [
      { id: 'all', name: t('mentions.allLabel'), handle: 'all' },
      { id: 'here', name: t('mentions.hereLabel'), handle: 'here' },
      { id: 'u-ekobot', name: t('mentions.botLabel'), handle: 'bot' },
      ...users.filter((u) => u.id !== 'u-ekobot').map((u) => ({ id: u.id, name: u.name, handle: u.name.replace(/\s+/g, '') })),
    ];
    return list.filter((x) => x.name.toLowerCase().includes(q) || x.handle.toLowerCase().includes(q)).slice(0, 6);
  }, [mentionMatch, users, t]);

  function stageIncomingFiles(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    if (!arr.length) return;
    setStagedFiles((prev) => [
      ...prev,
      ...arr.map((file) => ({
        file,
        previewUrl: file.type.startsWith('image/') || file.type.startsWith('audio/') ? URL.createObjectURL(file) : undefined,
      })),
    ]);
  }

  async function sendPayload(customText?: string) {
    if (!activeChannel) return;
    const text = (customText ?? draft).trim();
    if (!text && stagedFiles.length === 0 && stagedCloudFiles.length === 0) return;

    if (!customText && text.startsWith('/') && stagedFiles.length === 0 && stagedCloudFiles.length === 0) {
      const cmd = text.split(' ')[0].toLowerCase();
      const matched = skills.find((s) => s.enabled && s.slash_cmd.toLowerCase() === cmd);
      if (matched) {
        setDraft('');
        if (matched.key === 'vault') onNavigateTab('cloud');
        else if (matched.key === 'checkin') onNavigateTab('attendance');
        else onOpenSkillModal(matched.key);
        return;
      }
    }

    let uploadedAttachments: FileRecord[] = [];
    if (!customText && stagedFiles.length > 0) {
      const prepared: File[] = [];
      for (const item of stagedFiles) {
        prepared.push(compressMode ? await compressImageFile(item.file) : item.file);
      }
      const thumbnails = await Promise.all(prepared.map((f) => makeUploadPreview(f).catch(() => null)));
      const { promise, abort } = uploadFilesWithProgress(
        prepared,
        { channel_id: activeChannel.id, compressed: compressMode, thumbnails },
        (p) => setUploading({ percent: p.percent, speedBps: p.speedBps, abort }),
      );
      try {
        uploadedAttachments = await promise;
      } catch (err: any) {
        setUploading(null);
        showNotice(err.message || t('errors.uploadFileFailed'));
        return;
      } finally {
        setUploading(null);
      }
      stagedFiles.forEach((s) => s.previewUrl && URL.revokeObjectURL(s.previewUrl));
      setStagedFiles([]);
    }

    const cloudAttachments = !customText
      ? stagedCloudFiles.map((cf) => ({
          id: cf.id,
          name: cf.name,
          mime_type: cf.mime_type,
          size_bytes: cf.size_bytes,
          current_version_num: cf.current_version_num,
        }))
      : [];

    if (!customText) {
      skipDraftSyncRef.current = true;
      setDraft('');
      onDraftUpdated?.(activeChannel.id, '');
      setStagedCloudFiles([]);
      setIsUrgent(false);
    }
    const silentFlag = !customText && isSilent;
    if (!customText) setIsSilent(false);
    onSendTyping(false);
    const replyId = !customText ? replyTo?.id || null : null;
    if (!customText) setReplyTo(null);

    const mentions: string[] = [];
    if (/@all\b/i.test(text)) mentions.push('all');
    else if (/(^|\s)@here\b/i.test(text)) mentions.push('here');
    for (const u of users) {
      if (text.toLowerCase().includes(`@${u.name.toLowerCase()}`) || text.toLowerCase().includes(`@${u.name.replace(/\s+/g, '').toLowerCase()}`)) {
        mentions.push(u.id);
      }
    }

    const sendFn = onSendMessageResilient || api.sendMessage;
    try {
      const sent: any = await sendFn(activeChannel.id, {
        content: text,
        reply_to_id: replyId,
        is_urgent: !customText && isUrgent,
        is_silent: silentFlag,
        topic_id: activeTopicId || undefined,
        mentions,
        attachments: uploadedAttachments,
        cloud_files: cloudAttachments,
      });
      if (sent?.mention_all_blocked) showNotice(t('mentions.broadBlocked'));
    } catch (err) {
      if (!customText && text) setDraft(text);
      showNotice(err instanceof Error ? err.message : t('errors.sendMessage'));
      return;
    }
    if (activeTopicId) {
      commsExtApi
        .getTopicMessages(activeChannel.id, activeTopicId)
        .then((rows) => setTopicMessages(Array.isArray(rows) ? rows : []))
        .catch((err) => {
          showNotice(err instanceof Error ? err.message : t('errors.refreshTopicMessages'));
        });
    }
  }

  async function sendSticker(text: string, bg: string) {
    if (!activeChannel) return;
    await api.sendMessage(activeChannel.id, {
      content: `[Sticker: ${text}]`,
      card_type: 'sticker',
      card_payload: { text, bg },
    });
  }

  const totalUnreadChats = useMemo(
    () => channels.reduce((sum, c) => sum + (c.archived ? 0 : c.unread_count || 0), 0),
    [channels],
  );

  return (
    <div className="h-full w-full flex overflow-hidden">
      {/* Eko 46px Vertical Chat Filter Strip (Desktop) */}
      <div
        className="hidden md:flex w-[46px] shrink-0 flex-col items-center justify-between py-3 border-r"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
      >
        <div className="flex flex-col items-center gap-2">
          {([
            { key: 'all', label: t('sidebar.tabs.all'), icon: MessageSquare },
            { key: 'unread', label: t('sidebar.tabs.unread'), icon: CheckCheck, badge: totalUnreadChats },
            { key: 'groups', label: t('sidebar.tabs.groups'), icon: Users },
            { key: 'dm', label: t('sidebar.tabs.dm'), icon: UserIcon },
            { key: 'saved', label: t('sidebar.tabs.saved'), icon: Bookmark },
          ] as const).map((f) => {
            const Icon = f.icon;
            const active = sidebarTab === f.key;
            return (
              <button
                key={f.key}
                onClick={() => setSidebarTab(f.key)}
                data-testid={`chat-filter-${f.key}`}
                title={f.label}
                className={`relative w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer transition ${
                  active ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)] text-[var(--text-muted)]'
                }`}
              >
                <Icon className="w-4 h-4" />
                {'badge' in f && (f.badge || 0) > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-[#F54A45] text-white text-[9px] font-bold font-num flex items-center justify-center">
                    {f.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          onClick={() => setNewChatOpen(true)}
          data-testid="open-new-chat-modal"
          title={t('sidebar.newChatTitle')}
          className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Left Conversation List (278px on Desktop) */}
      <aside
        className={`${
          mobileShowStream ? 'hidden md:flex' : 'flex w-full'
        } md:w-[278px] shrink-0 flex-col border-r studio-sidebar overflow-hidden`}
      >
        <div className="px-3.5 pt-3.5 pb-2.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-bold" style={{ color: 'var(--text-primary)' }}>
              {t('sidebar.title')}
            </h2>
            <div className="relative flex items-center gap-1">
              <button
                type="button"
                data-testid="chat-dnd-btn"
                title={dndEnabled ? t('dnd.tooltipActive', { start: dndStart, end: dndEnd }) : t('dnd.tooltipDefault')}
                onClick={() => setDndOpen((v) => !v)}
                className={`p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer ${
                  dndEnabled ? 'text-[#7C3AED] bg-[#7C3AED]/10' : 'text-[var(--text-muted)] hover:text-[#0052FF]'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="chat-mark-all-read-btn"
                title={t('sidebar.markAllReadTitle')}
                onClick={async () => {
                  try {
                    await api.markAllChannelsRead();
                    onRefreshChannels();
                    showNotice(t('sidebar.markAllReadSuccess'));
                  } catch (err) {
                    showNotice(err instanceof Error ? err.message : t('errors.markAllRead'));
                  }
                }}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[#0052FF] cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setNewChatOpen(true)}
                className="md:hidden flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0052FF] text-white text-[11px] font-bold cursor-pointer"
                title={t('sidebar.newChatTitle')}
              >
                <Plus className="w-3.5 h-3.5" /> {t('sidebar.newChatBtn')}
              </button>
              {dndOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setDndOpen(false)} />
                  <form
                    data-testid="chat-dnd-popover"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setDndSaving(true);
                      try {
                        const updated = await api.updateNotificationPrefs({
                          dnd_enabled: dndEnabled,
                          dnd_start: dndStart,
                          dnd_end: dndEnd,
                        });
                        onNotificationPrefsUpdated?.(updated);
                        setDndOpen(false);
                        showNotice(dndEnabled ? t('dnd.enabledNotice', { start: dndStart, end: dndEnd }) : t('dnd.disabledNotice'));
                      } catch (err) {
                        showNotice(err instanceof Error ? err.message : t('errors.saveDnd'));
                      } finally {
                        setDndSaving(false);
                      }
                    }}
                    className="studio-popover absolute right-0 top-9 z-50 w-64 rounded-2xl p-3 space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-extrabold flex items-center gap-1.5">
                        <Moon className="w-3.5 h-3.5 text-[#7C3AED]" /> {t('dnd.title')}
                      </span>
                      <input
                        type="checkbox"
                        checked={dndEnabled}
                        onChange={(e) => setDndEnabled(e.target.checked)}
                        className="cursor-pointer accent-[#0052FF]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>{t('dnd.startLabel')}</span>
                        <input
                          type="time"
                          value={dndStart}
                          onChange={(e) => setDndStart(e.target.value)}
                          className="studio-input w-full rounded px-2 py-1 text-xs font-num"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>{t('dnd.endLabel')}</span>
                        <input
                          type="time"
                          value={dndEnd}
                          onChange={(e) => setDndEnd(e.target.value)}
                          className="studio-input w-full rounded px-2 py-1 text-xs font-num"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={dndSaving}
                      className="studio-btn-primary w-full rounded-lg py-1.5 text-xs disabled:opacity-50 cursor-pointer"
                    >
                      {dndSaving ? t('dnd.saving') : t('dnd.save')}
                    </button>
                  </form>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg" style={{ background: 'var(--bg-subtle)' }}>
            <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
            <input
              value={channelQuery}
              onChange={(e) => setChannelQuery(e.target.value)}
              placeholder={t('sidebar.searchPlaceholder')}
              className="bg-transparent outline-none text-xs w-full"
            />
          </div>

          {/* Custom Chat Folders Pills (Lark Desktop) */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar text-[11px]" data-testid="chat-folders-bar">
            <button
              type="button"
              onClick={() => setActiveChatFolderId(null)}
              className={`px-2 py-0.5 rounded-[5px] font-semibold shrink-0 cursor-pointer ${
                !activeChatFolderId ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]'
              }`}
              style={activeChatFolderId ? { color: 'var(--text-secondary)' } : undefined}
            >
              {t('folders.all')}
            </button>
            {chatFolders.map((cf) => {
              const folderUnread = channels.filter((c) => cf.channel_ids.includes(c.id) && (c.unread_count || 0) > 0).length;
              const isActive = activeChatFolderId === cf.id;
              return (
                <div key={cf.id} className="group inline-flex items-center shrink-0">
                  <button
                    type="button"
                    data-testid={`chat-folder-${cf.id}`}
                    onClick={() => setActiveChatFolderId(isActive ? null : cf.id)}
                    onDoubleClick={() => setFolderEditor({ folder: cf, initial: [] })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setFolderEditor({ folder: cf, initial: [] });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] font-semibold cursor-pointer ${
                      isActive ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]'
                    }`}
                    style={!isActive ? { color: 'var(--text-secondary)' } : undefined}
                  >
                    {cf.name}
                    {folderUnread > 0 && (
                      <span
                        className={`min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-bold font-num flex items-center justify-center ${
                          isActive ? 'bg-white text-[#0052FF]' : 'bg-[#F54A45] text-white'
                        }`}
                      >
                        {folderUnread}
                      </span>
                    )}
                  </button>
                  {isActive && (
                    <button
                      type="button"
                      data-testid={`chat-folder-edit-${cf.id}`}
                      onClick={() => setFolderEditor({ folder: cf, initial: [] })}
                      title={t('folders.editTitle')}
                      className="ml-0.5 p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              data-testid="chat-add-folder-btn"
              onClick={() => setFolderEditor({ folder: null, initial: activeChannel ? [activeChannel.id] : [] })}
              title={t('folders.createTitle')}
              className="px-1.5 py-0.5 rounded-[5px] text-[var(--text-muted)] hover:text-[#0052FF] hover:bg-[var(--bg-hover)] flex items-center gap-0.5 shrink-0 cursor-pointer"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
          </div>

          {folderEditor && (
            <ChatFolderEditor
              folder={folderEditor.folder}
              channels={sortChatChannels(channels)}
              initialChannelIds={folderEditor.initial}
              onClose={() => setFolderEditor(null)}
              onSaved={(saved) => {
                setChatFolders((prev) =>
                  prev.some((f) => f.id === saved.id) ? prev.map((f) => (f.id === saved.id ? saved : f)) : [...prev, saved],
                );
                setActiveChatFolderId(saved.id);
              }}
              onDeleted={(id) => {
                setChatFolders((prev) => prev.filter((f) => f.id !== id));
                setActiveChatFolderId((cur) => (cur === id ? null : cur));
              }}
            />
          )}

          {/* Mobile filter chips */}
          <div className="flex md:hidden flex-wrap gap-1">
            {([
              ['all', t('sidebar.mobileTabs.all')],
              ['unread', t('sidebar.mobileTabs.unread')],
              ['groups', t('sidebar.mobileTabs.groups')],
              ['dm', t('sidebar.mobileTabs.dm')],
              ['saved', t('sidebar.mobileTabs.saved')],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setSidebarTab(key)}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                  sidebarTab === key ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Channel list OR Saved Messages list */}
        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
          {sidebarTab === 'saved' ? (
            savedMessages.length === 0 ? (
              <div className="text-xs py-8 text-center px-4" style={{ color: 'var(--text-muted)' }}>
                {t('sidebar.savedEmpty')}
              </div>
            ) : (
              savedMessages.map((sm) => (
                <button
                  key={sm.saved_id}
                  onClick={() => {
                    onSelectChannel(sm.channel_id);
                    setSidebarTab('all');
                    setMobileShowStream(true);
                  }}
                  className="w-full studio-card rounded-xl p-2.5 text-left space-y-1 mb-1.5 hover:border-[#0052FF] cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    <span className="font-bold text-[#0052FF]">#{sm.channel_name}</span>
                    <span className="font-num">{formatTimeShort(sm.created_at)}</span>
                  </div>
                  <div className="text-xs font-medium line-clamp-2">{sm.content}</div>
                </button>
              ))
            )
          ) : (
            <>
              {(archivedCount > 0 || showArchived) && (
                <button
                  type="button"
                  data-testid="archived-chats-toggle"
                  onClick={() => setShowArchived((v) => !v)}
                  className="w-full flex items-center gap-2 px-2.5 py-2 mb-1 rounded-lg text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {showArchived ? <ChevronLeft className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                  <span className="flex-1 text-left">
                    {showArchived ? t('sidebar.backFromArchive') : t('sidebar.archivedChats', { count: archivedCount })}
                  </span>
                </button>
              )}
              {filteredChannels.map((ch, idx) => {
                const active = ch.id === activeChannelId;
                const isBot = ch.id === 'dm-ekobot';
                const dmUser = ch.type === 'dm' && !isBot
                  ? users.find((u) => u.id !== currentUserId && ch.members?.some((m) => m.user_id === u.id)) ||
                    (ch.is_personal ? ch.dm_peer : null)
                  : null;
                const avatarBg = isBot
                  ? '#0B1F5C'
                  : dmUser?.avatar_color || getChannelAvatarColor(ch.id);
                const unread = ch.unread_count > 0 && !active;
                const mentionUnread = (ch.mention_count || 0) > 0 && !active;
                const chDraft = (!active && (draftsByChannel[ch.id] ?? ch.draft_content)) || '';
                const chNotifMode = ch.notification_mode || (ch.muted ? 'mute' : 'all');
                const previewInfo = cleanChatPreview(ch.last_message_preview || ch.description || '');
                const renderAdAfterThis = idx === 1 || (filteredChannels.length <= 2 && idx === filteredChannels.length - 1);

                return (
                  <React.Fragment key={ch.id}>
                    <div
                      className={`group w-full flex items-stretch rounded-xl transition ${
                        active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                    <button
                      onClick={() => {
                        onSelectChannel(ch.id);
                        setMobileShowStream(true);
                      }}
                      data-testid={`channel-${ch.id}`}
                      className="min-w-0 flex-1 flex items-center gap-3 px-2.5 py-2 text-left cursor-pointer"
                    >
                      {/* 40px Enterprise Tonal Avatar with Corner Unread / Lock / Online Status Badge */}
                      <div className="relative shrink-0">
                        <div
                          className="w-10 h-10 rounded-full flex items-center justify-center text-white text-xs font-bold tracking-tight"
                          style={{ background: avatarBg }}
                        >
                          {isBot ? (
                            <Bot className="w-5 h-5" />
                          ) : dmUser ? (
                            dmUser.avatar_initials
                          ) : (
                            getChannelInitials(ch.name)
                          )}
                        </div>
                        {!isBot && !dmUser && ch.visibility === 'private' && (
                          <span
                            title={t('sidebar.privateGroupTitle')}
                            className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-white text-[#0B1F5C] border border-[#DBE7FF] flex items-center justify-center shadow-2xs"
                          >
                            <Lock className="w-2.5 h-2.5" strokeWidth={2.2} />
                          </span>
                        )}
                        {dmUser && presence.get(dmUser.id)?.online && (
                          <span
                            title={t('sidebar.onlineTitle')}
                            className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[#0F9D76] ring-2 ring-white"
                          />
                        )}
                        {unread && (
                          <span
                            data-testid={`channel-unread-${ch.id}`}
                            className="absolute -top-0.5 -right-0.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#F54A45] text-white text-[10px] font-bold font-num flex items-center justify-center ring-2 ring-white"
                          >
                            {ch.unread_count}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="text-[13px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {ch.name}
                            </span>
                            {isBot && (
                              <span className="px-1 py-0.2 rounded text-[9px] font-extrabold bg-[#DBE7FF] text-[#0B1F5C] shrink-0">
                                BOT
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {mentionUnread && (
                              <span
                                data-testid={`channel-mention-${ch.id}`}
                                className="px-1 py-0.2 rounded bg-[#FEF2F2] text-[#DC2626] text-[9.5px] font-extrabold font-num"
                              >
                                @{ch.mention_count}
                              </span>
                            )}
                            <span className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                              {ch.last_message_at ? formatTimeShort(ch.last_message_at) : ''}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                          {chDraft.trim() ? (
                            <>
                              <span className="text-[#DC2626] font-bold shrink-0">{t('sidebar.draftBadge')}</span>
                              <span className="truncate">{chDraft}</span>
                            </>
                          ) : (
                            <>
                              {previewInfo.isVideo && <Video className="w-3 h-3 text-[#0052FF] shrink-0" />}
                              <span className="truncate">{previewInfo.text}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                    {(unread || mentionUnread) && (
                      <button
                        type="button"
                        data-testid={`channel-read-${ch.id}`}
                        title={t('sidebar.markRead')}
                        disabled={markingReadId === ch.id}
                        onClick={() => void markChatRead(ch)}
                        className="shrink-0 px-1.5 cursor-pointer text-[#0052FF] disabled:opacity-40"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {!unread && !mentionUnread && onMarkUnread && (
                      <button
                        type="button"
                        data-testid={`channel-unread-${ch.id}`}
                        title={t('sidebar.markUnread')}
                        aria-label={t('sidebar.markUnread')}
                        onClick={() => void markChatUnread(ch.id)}
                        className="shrink-0 px-1.5 cursor-pointer text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100"
                      >
                        <MailOpen className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`channel-archive-${ch.id}`}
                      title={ch.archived ? t('sidebar.unarchiveChat') : t('sidebar.archiveChat')}
                      aria-label={ch.archived ? t('sidebar.unarchiveChat') : t('sidebar.archiveChat')}
                      onClick={() => void toggleArchiveChat(ch)}
                      className="shrink-0 px-1.5 cursor-pointer text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100"
                    >
                      {ch.archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      data-testid={`channel-pin-${ch.id}`}
                      title={ch.pinned_chat ? t('sidebar.unpinChat') : t('sidebar.pinChat')}
                      aria-pressed={Boolean(ch.pinned_chat)}
                      disabled={pinningChannelId === ch.id}
                      onClick={() => void togglePinChat(ch)}
                      className="shrink-0 px-2 cursor-pointer disabled:opacity-40"
                    >
                      <Pin className={`w-3.5 h-3.5 ${ch.pinned_chat ? 'text-[#0052FF]' : 'opacity-35'}`} />
                    </button>
                    <span className="relative inline-flex shrink-0">
                    <button
                      type="button"
                      data-testid={`channel-notify-${ch.id}`}
                      title={
                        chNotifMode === 'mute' && ch.muted_until
                          ? t('sidebar.mutedUntil', { time: formatTimeShort(ch.muted_until) })
                          : t('sidebar.notifyMenu')
                      }
                      aria-haspopup="menu"
                      aria-expanded={notifyMenuFor === ch.id}
                      disabled={mutingChannelId === ch.id}
                      onClick={() => setNotifyMenuFor(notifyMenuFor === ch.id ? null : ch.id)}
                      className="shrink-0 px-1.5 cursor-pointer disabled:opacity-40"
                    >
                      {chNotifMode === 'mute' ? (
                        <BellOff className="w-3.5 h-3.5 opacity-70" />
                      ) : chNotifMode === 'mentions' ? (
                        <AtSign className="w-3.5 h-3.5 text-[#0052FF]" />
                      ) : (
                        <Bell className="w-3.5 h-3.5 opacity-35" />
                      )}
                    </button>
                    {notifyMenuFor === ch.id && (
                      <span
                        role="menu"
                        className="absolute right-0 top-full mt-1 z-30 flex flex-col min-w-[180px] rounded-lg border shadow-lg py-1 text-xs"
                        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                      >
                        {(
                          [
                            ['all', t('sidebar.notifyAll')],
                            ['mentions', t('sidebar.mentionsOnlyAction')],
                            [60, t('sidebar.mute1h')],
                            [480, t('sidebar.mute8h')],
                            [1440, t('sidebar.mute1d')],
                            ['mute', t('sidebar.muteForever')],
                          ] as const
                        ).map(([choice, label]) => (
                          <button
                            key={String(choice)}
                            type="button"
                            role="menuitem"
                            data-testid={`channel-notify-${ch.id}-${choice}`}
                            onClick={() => void setChatNotify(ch, choice)}
                            className="text-left px-3 py-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            {label}
                          </button>
                        ))}
                      </span>
                    )}
                    </span>
                    </div>

                    {renderAdAfterThis && (
                      <ChatSponsoredCard
                        orgId={activeOrgId}
                        onAction={(ad) => {
                          if (ad.cta_action === 'billing') {
                            onOpenBilling?.();
                          } else if (ad.cta_action === 'cloud') {
                            onNavigateTab('cloud');
                          } else if (ad.cta_url) {
                            window.open(ad.cta_url, '_blank', 'noopener,noreferrer');
                          }
                        }}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </>
          )}
        </div>
      </aside>

      {/* Center Chat Stream */}
      <section
        className={`${mobileShowStream ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 flex-col overflow-hidden relative`}
        onDragOver={(e) => {
          e.preventDefault();
          setDraggingOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDraggingOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDraggingOver(false);
          if (e.dataTransfer.files?.length) stageIncomingFiles(e.dataTransfer.files);
        }}
      >
        {draggingOver && (
          <div className="absolute inset-0 z-30 bg-[#0052FF]/10 border-2 border-dashed border-[#0052FF] flex flex-col items-center justify-center gap-2 pointer-events-none">
            <UploadCloud className="w-10 h-10 text-[#0052FF]" />
            <div className="text-sm font-bold text-[#0052FF]">{t('stream.dropToSend')}</div>
          </div>
        )}

        {unreadMentionList.length > 0 && (
          <button
            type="button"
            data-testid="jump-unread-mention"
            onClick={() => {
              const next = unreadMentionList[0];
              setVisitedMentionIds((v) => [...v, next]);
              void jumpToMessage(next);
            }}
            title={t('mentions.jumpNext')}
            aria-label={t('mentions.jumpNext')}
            className="absolute bottom-28 right-4 z-20 w-10 h-10 rounded-full bg-[#0052FF] text-white shadow-lg flex items-center justify-center cursor-pointer"
          >
            <AtSign className="w-4 h-4" />
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F54A45] text-[10px] font-bold font-num flex items-center justify-center">
              {unreadMentionList.length > 99 ? '99+' : unreadMentionList.length}
            </span>
          </button>
        )}

        {toast && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-lg bg-[#0B1F5C] text-white text-xs font-semibold shadow-lg">
            {toast}
          </div>
        )}

        {/* 2-Row Chat Header with Full-Width Inline Tabs Strip */}
        <div className="border-b shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="px-3 sm:px-4 pt-2.5 pb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 overflow-hidden">
              <button
                onClick={() => setMobileShowStream(false)}
                className="md:hidden p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                aria-label={t('sidebar.channelListAria')}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#0052FF] text-white flex items-center justify-center text-xs font-bold shrink-0">
                {activeChannel?.id === 'dm-ekobot' ? (
                  <Bot className="w-4 h-4" />
                ) : (
                  (activeChannel?.name || 'EK').slice(0, 2).toUpperCase()
                )}
              </div>
              <div className="min-w-0 flex-1 flex items-center gap-1.5">
                <div className="min-w-0 flex flex-col gap-0.5">
                  <h2 className="text-[14px] font-bold truncate leading-none">{activeChannel?.name}</h2>
                  {activePresenceText && (
                    <span
                      className={`text-[11px] leading-none truncate ${presence.get(activeDmPeerId || '')?.online ? 'text-[#0F9D76] font-semibold' : ''}`}
                      style={presence.get(activeDmPeerId || '')?.online ? undefined : { color: 'var(--text-muted)' }}
                    >
                      {activePresenceText}
                    </span>
                  )}
                </div>
                {activeChannel?.visibility === 'private' && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {t('header.privateBadge')}
                  </span>
                )}
                {activeChannel?.visibility === 'guest' && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/12 text-[#D97706] shrink-0">
                    {t('header.guestBadge')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0" style={{ color: 'var(--text-secondary)' }}>
              {activeChannel && activeChannel.type !== 'dm' && isGlobalAdmin && (
                <select
                  data-testid="chat-mode-select"
                  value={(activeChannel as any).channel_mode || 'standard'}
                  onChange={async (e) => {
                    const nextMode = e.target.value as 'standard' | 'announcement' | 'forum';
                    try {
                      await commsExtApi.patchChannelMode(activeChannel.id, nextMode);
                      await onRefreshChannels();
                      showNotice(t('header.modeChangedNotice'));
                    } catch (err: any) {
                      showNotice(err?.message || t('errors.changeChannelMode'));
                    }
                  }}
                  className="hidden lg:block studio-input rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer mr-1"
                  title={t('header.modeSelectTitle')}
                >
                  <option value="standard">{t('header.modes.standard')}</option>
                  <option value="forum">{t('header.modes.forum')}</option>
                  <option value="announcement">{t('header.modes.announcement')}</option>
                </select>
              )}
              <button
                onClick={() => setShowInSearch((v) => !v)}
                aria-label={t('header.searchInGroupAria')}
                className="p-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Search className="w-4 h-4" />
              </button>
              <button
                onClick={() => activeChannel && onStartHuddle(activeChannel.id, t('header.huddleTitle', { name: activeChannel.name }))}
                data-testid="start-huddle-btn"
                title={t('header.startHuddleTitle')}
                className="hidden sm:flex p-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Headphones className="w-4 h-4" />
              </button>
              {activeChannel && activeChannel.type !== 'dm' && (isGlobalAdmin || hasPerm('channel:create')) && (
                <button
                  type="button"
                  data-testid="chat-announcement-btn"
                  onClick={() => {
                    setAnnounceDraft(activeChannel.announcement_text || '');
                    setAnnounceOpen((v) => !v);
                  }}
                  title={t('header.announcementTitle')}
                  className="p-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Megaphone className="w-4 h-4" />
                </button>
              )}
              {activeChannel && (
                <button
                  onClick={() => {
                    setThreadRootId(null);
                    setDrawerInitialTab('media');
                    setMembersDrawerOpen(true);
                  }}
                  data-testid="open-media-vault-btn"
                  title={t('header.mediaVaultTitle')}
                  className="p-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <ImageIcon className="w-4 h-4" />
                </button>
              )}
              {activeChannel && (
                <button
                  onClick={() => {
                    setThreadRootId(null);
                    setDrawerInitialTab('members');
                    setMembersDrawerOpen((v) => !v);
                  }}
                  data-testid="open-members-drawer"
                  className="flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs font-semibold cursor-pointer"
                  title={t('header.membersSettingsTitle')}
                >
                  <Users className="w-4 h-4" />
                  <span className="font-num">{activeChannel.member_count || activeChannel.members?.length || 0}</span>
                </button>
              )}
            </div>
          </div>

          {/* Full-width Inline Sub-tabs & Custom Pinned Tabs Row */}
          <div className="px-3 sm:px-4 pb-2 flex items-center flex-wrap gap-1 text-[11px]">
            <button
              onClick={() => setStreamFilter('all')}
              className={`px-2 py-0.5 rounded-md font-semibold flex items-center gap-1 cursor-pointer shrink-0 ${
                streamFilter === 'all' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <MessageSquare className="w-3 h-3" /> {t('tabs.chat')}
            </button>
            <button
              onClick={() => setStreamFilter('files')}
              className={`px-2 py-0.5 rounded-md font-semibold flex items-center gap-1 cursor-pointer shrink-0 ${
                streamFilter === 'files' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <FolderOpen className="w-3 h-3" /> {t('tabs.files')}
            </button>
            <button
              onClick={() => setStreamFilter('pinned')}
              className={`px-2 py-0.5 rounded-md font-semibold flex items-center gap-1 cursor-pointer shrink-0 ${
                streamFilter === 'pinned' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Pin className="w-3 h-3" /> {t('tabs.pinned')}
            </button>
            <button
              onClick={() => onNavigateTab('notes')}
              className="hidden sm:flex px-2 py-0.5 rounded-md font-semibold items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <FileText className="w-3 h-3" /> {t('tabs.docs')}
            </button>
            {channelTabs.map((ct) => (
              <div
                key={ct.id}
                data-testid={`chat-custom-tab-${ct.id}`}
                className="group inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] font-semibold shrink-0"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (ct.tab_type === 'doc') onNavigateTab('notes');
                    else if (ct.tab_type === 'sheet') onNavigateTab('sheets');
                    else if (ct.tab_type === 'base') onNavigateTab('base');
                    else if (ct.url) window.open(ct.url, '_blank', 'noopener,noreferrer');
                  }}
                  className="flex items-center gap-1 cursor-pointer"
                >
                  {ct.tab_type === 'sheet' ? (
                    <FileSpreadsheet className="w-3 h-3 text-[#10B981]" />
                  ) : ct.tab_type === 'base' ? (
                    <Table2 className="w-3 h-3 text-[#0B1F5C]" />
                  ) : ct.tab_type === 'link' ? (
                    <ExternalLink className="w-3 h-3 text-[#0052FF]" />
                  ) : (
                    <FileText className="w-3 h-3 text-[#0052FF]" />
                  )}
                  <span>{ct.title}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!activeChannel) return;
                    await api.deleteChannelTab(activeChannel.id, ct.id);
                    setChannelTabs((prev) => prev.filter((x) => x.id !== ct.id));
                  }}
                  title={t('tabs.removeTabTitle')}
                  className="opacity-0 group-hover:opacity-100 hover:text-[#DC2626] cursor-pointer transition"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              data-testid="chat-add-tab-btn"
              onClick={() => setAddTabOpen((v) => !v)}
              title={t('tabs.pinTabTitle')}
              className="px-1.5 py-0.5 rounded-md text-[var(--text-muted)] hover:text-[#0052FF] hover:bg-[var(--bg-hover)] font-semibold flex items-center gap-0.5 cursor-pointer shrink-0"
            >
              <Plus className="w-3 h-3" /> {t('tabs.addTabBtn')}
            </button>
          </div>
        </div>

        {addTabOpen && activeChannel && (
          <form
            data-testid="chat-add-tab-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newTabTitle.trim()) return;
              try {
                const created = await api.createChannelTab(activeChannel.id, {
                  title: newTabTitle.trim(),
                  tab_type: newTabType,
                  url: newTabType === 'link' ? newTabUrl.trim() : undefined,
                });
                setChannelTabs((prev) => [...prev, created]);
                setNewTabTitle('');
                setNewTabUrl('');
                setAddTabOpen(false);
                showNotice(t('tabs.pinnedNotice', { title: created.title }));
              } catch (err: any) {
                showNotice(err?.message || t('errors.pinTab'));
              }
            }}
            className="px-4 py-2 border-b flex flex-wrap items-center gap-2 text-xs shrink-0"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
          >
            <input
              required
              autoFocus
              data-testid="chat-add-tab-title"
              value={newTabTitle}
              onChange={(e) => setNewTabTitle(e.target.value)}
              placeholder={t('tabs.tabTitlePlaceholder')}
              className="studio-input rounded-[6px] px-2.5 py-1 text-xs w-44"
            />
            <select
              value={newTabType}
              onChange={(e) => setNewTabType(e.target.value as any)}
              className="studio-input rounded-[6px] px-2 py-1 text-xs"
            >
              <option value="doc">{t('tabs.typeDoc')}</option>
              <option value="sheet">{t('tabs.typeSheet')}</option>
              <option value="base">{t('tabs.typeBase')}</option>
              <option value="link">{t('tabs.typeLink')}</option>
            </select>
            {newTabType === 'link' && (
              <input
                required
                value={newTabUrl}
                onChange={(e) => setNewTabUrl(e.target.value)}
                placeholder="https://..."
                className="studio-input rounded-[6px] px-2.5 py-1 text-xs w-48"
              />
            )}
            <button type="submit" data-testid="chat-add-tab-save" className="studio-btn-primary rounded-[6px] px-3 py-1 text-xs cursor-pointer">
              {t('tabs.pinTabSubmit')}
            </button>
            <button type="button" onClick={() => setAddTabOpen(false)} className="px-2 py-1 text-xs cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              {t('tabs.cancel')}
            </button>
          </form>
        )}

        {/* Group Announcement Banner & Editor */}
        {announceOpen && activeChannel && (
          <form
            data-testid="chat-announcement-form"
            onSubmit={async (e) => {
              e.preventDefault();
              await api.updateChannelAnnouncement(activeChannel.id, announceDraft);
              await onRefreshChannels();
              setAnnounceOpen(false);
              showNotice(announceDraft.trim() ? t('announcement.updatedNotice') : t('announcement.clearedNotice'));
            }}
            className="px-4 py-2 border-b flex items-center gap-2 text-xs shrink-0"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
          >
            <Megaphone className="w-4 h-4 text-[#0052FF] shrink-0" />
            <input
              autoFocus
              data-testid="chat-announcement-input"
              value={announceDraft}
              onChange={(e) => setAnnounceDraft(e.target.value)}
              placeholder={t('announcement.placeholder')}
              className="studio-input flex-1 rounded-[6px] px-2.5 py-1 text-xs"
            />
            <button type="submit" data-testid="chat-announcement-save" className="studio-btn-primary rounded-[6px] px-3 py-1 text-xs cursor-pointer">
              {t('announcement.publish')}
            </button>
          </form>
        )}

        {activeChannel?.announcement_text && (
          <div
            data-testid="chat-announcement-banner"
            className="px-4 py-2 border-b flex items-center justify-between gap-2 text-xs shrink-0 bg-[#0052FF]/8"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Megaphone className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
              <span className="font-bold text-[#0052FF] shrink-0">{t('announcement.bannerLabel')}</span>
              <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                {activeChannel.announcement_text}
              </span>
            </div>
            {(isGlobalAdmin || hasPerm('channel:create')) && (
              <button
                type="button"
                onClick={() => {
                  setAnnounceDraft(activeChannel.announcement_text || '');
                  setAnnounceOpen(true);
                }}
                className="text-[11px] font-semibold text-[#0052FF] hover:underline shrink-0 cursor-pointer"
              >
                {t('announcement.edit')}
              </button>
            )}
          </div>
        )}

        {/* Channel Topics Strip (Forum / Sub-topics) */}
        {activeChannel && activeChannel.type !== 'dm' && (topics.length > 0 || (activeChannel as any).channel_mode === 'forum' || isGlobalAdmin) && (
          <div
            data-testid="chat-topics-bar"
            className="px-4 py-1.5 border-b flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
          >
            <button
              type="button"
              onClick={() => setActiveTopicId(null)}
              className="px-2.5 py-1 rounded-full font-semibold shrink-0 cursor-pointer transition"
              style={
                !activeTopicId
                  ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {t('topics.allCount', { count: messages.length })}
            </button>
            {topics.map((tp) => {
              const active = activeTopicId === tp.id;
              return (
                <button
                  key={tp.id}
                  type="button"
                  data-testid={`topic-pill-${tp.id}`}
                  onClick={() => setActiveTopicId(active ? null : tp.id)}
                  className="px-2.5 py-1 rounded-full font-semibold shrink-0 cursor-pointer flex items-center gap-1 transition"
                  style={
                    active
                      ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { background: 'var(--bg-surface-1)', color: 'var(--text-secondary)' }
                  }
                >
                  <span>{tp.icon || '💬'}</span>
                  <span>{tp.title}</span>
                  <span className="tabular-nums opacity-75">({tp.message_count || 0})</span>
                </button>
              );
            })}
            {newTopicOpen ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newTopicTitle.trim() || !activeChannel) return;
                  try {
                    const created = await api.createChannelTopic(activeChannel.id, { title: newTopicTitle.trim() });
                    setTopics((prev) => [created, ...prev]);
                    setNewTopicTitle('');
                    setNewTopicOpen(false);
                    setActiveTopicId(created.id);
                    onRefreshChannels();
                    showNotice(t('topics.createdNotice', { title: created.title }));
                  } catch (err: any) {
                    showNotice(err?.message || t('errors.createTopic'));
                  }
                }}
                className="flex items-center gap-1 shrink-0"
              >
                <input
                  autoFocus
                  value={newTopicTitle}
                  onChange={(e) => setNewTopicTitle(e.target.value)}
                  placeholder={t('topics.newPlaceholder')}
                  className="studio-input rounded-lg px-2 py-0.5 text-[11px] w-36"
                />
                <button type="submit" className="studio-btn-primary px-2 py-0.5 rounded text-[11px] cursor-pointer">
                  {t('topics.create')}
                </button>
                <button type="button" onClick={() => setNewTopicOpen(false)} className="px-1 text-[11px] cursor-pointer">
                  {t('topics.cancel')}
                </button>
              </form>
            ) : (
              <button
                type="button"
                data-testid="chat-add-topic-btn"
                onClick={() => setNewTopicOpen(true)}
                className="px-2 py-1 rounded-full font-semibold shrink-0 cursor-pointer flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--accent)' }}
              >
                <Plus className="w-3 h-3" /> {t('topics.addBtn')}
              </button>
            )}
          </div>
        )}

        {activeChannel && (
          <ChannelWorkRail
            channelId={activeChannel.id}
            tasks={tasks}
            approvals={approvals}
            onCreateTask={() => setChannelTaskOpen(true)}
          />
        )}

        {/* Sticky Pinned Message Banner */}
        {pinnedMsgs.length > 0 && (
          <div
            data-testid="pinned-banner"
            onClick={() => setPinnedBannerIdx((i) => (i + 1) % pinnedMsgs.length)}
            className="px-4 py-1.5 border-b flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[var(--bg-hover)] shrink-0"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Pin className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
              <span className="font-bold text-[#0052FF] shrink-0">
                {pinnedMsgs.length > 1
                  ? t('pinned.labelCount', { current: (pinnedBannerIdx % pinnedMsgs.length) + 1, total: pinnedMsgs.length })
                  : t('pinned.label')}
              </span>
              <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                {pinnedMsgs[pinnedBannerIdx % pinnedMsgs.length]?.content || t('pinned.attachmentFallback')}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="jump-pinned-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const target = pinnedMsgs[pinnedBannerIdx % pinnedMsgs.length];
                  if (target) jumpToMessage(target.id);
                }}
                className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
              >
                {t('pinned.jumpTo')}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerInitialTab('pins');
                  setMembersDrawerOpen(true);
                }}
                className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
              >
                {t('pinned.viewAll')}
              </button>
            </div>
          </div>
        )}

        {/* Inline FTS5 Search & Filters Panel */}
        {showInSearch && (
          <div className="px-4 py-2.5 border-b space-y-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                autoFocus
                data-testid="chat-search-input"
                value={inSearchQuery}
                onChange={(e) => setInSearchQuery(e.target.value)}
                placeholder={t('search.placeholder')}
                className="studio-input flex-1 min-w-[160px] rounded px-2.5 py-1 text-xs"
              />
              <select
                data-testid="chat-search-sender"
                value={inSearchSenderId}
                onChange={(e) => setInSearchSenderId(e.target.value)}
                className="studio-input rounded px-2 py-1 text-[11px]"
              >
                <option value="">{t('search.allSenders')}</option>
                {users
                  .filter((u) => u.active)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </select>
              <select
                data-testid="chat-search-type"
                value={inSearchType}
                onChange={(e) => setInSearchType(e.target.value as any)}
                className="studio-input rounded px-2 py-1 text-[11px]"
              >
                <option value="all">{t('search.types.all')}</option>
                <option value="file">{t('search.types.file')}</option>
                <option value="image">{t('search.types.image')}</option>
                <option value="link">{t('search.types.link')}</option>
              </select>
              <input
                type="date"
                value={inSearchDateFrom}
                onChange={(e) => setInSearchDateFrom(e.target.value)}
                title={t('search.dateFromTitle')}
                className="studio-input rounded px-2 py-1 text-[11px] font-num"
              />
              <input
                type="date"
                value={inSearchDateTo}
                onChange={(e) => setInSearchDateTo(e.target.value)}
                title={t('search.dateToTitle')}
                className="studio-input rounded px-2 py-1 text-[11px] font-num"
              />
              {(['all', 'pinned', 'urgent', 'files'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setStreamFilter(f)}
                  className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                    streamFilter === f ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                  }`}
                >
                  {f === 'all'
                    ? t('search.filters.all')
                    : f === 'pinned'
                      ? t('search.filters.pinned')
                      : f === 'urgent'
                        ? t('search.filters.urgent')
                        : t('search.filters.files')}
                </button>
              ))}
            </div>
            {hasActiveServerSearch && (
              <div data-testid="chat-search-results" className="rounded-xl border p-2 max-h-56 overflow-y-auto space-y-1 bg-[var(--bg-canvas)]" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between text-[10px] font-bold uppercase px-1" style={{ color: 'var(--text-muted)' }}>
                  <span>
                    {inSearchLoading ? t('search.searching') : t('search.resultsCount', { count: inSearchTotal })}
                    {!inSearchLoading && inSearchScanCapped && (
                      <span className="ml-1 normal-case font-medium" title={t('search.scanCappedHint')}>
                        · {t('search.scanCapped')}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setInSearchQuery('');
                      setInSearchSenderId('');
                      setInSearchDateFrom('');
                      setInSearchDateTo('');
                      setInSearchType('all');
                    }}
                    className="text-[#0052FF] hover:underline cursor-pointer normal-case"
                  >
                    {t('search.clearFilters')}
                  </button>
                </div>
                {inSearchResults.length === 0 && !inSearchLoading ? (
                  <div className="text-xs py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                    {t('search.noResults')}
                  </div>
                ) : (
                  inSearchResults.map((resMsg) => {
                    const s = getUser(resMsg.sender_id);
                    return (
                      <button
                        key={resMsg.id}
                        type="button"
                        data-testid={`search-hit-${resMsg.id}`}
                        onClick={() => jumpToMessage(resMsg.id)}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-bold text-[#0052FF] mr-1.5">{s?.name || t('message.memberFallback')}:</span>
                          <span className="truncate">{resMsg.content || t('pinned.attachmentFallback')}</span>
                        </div>
                        <span className="text-[10px] font-num shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {formatDateShort(resMsg.created_at)} {formatTimeShort(resMsg.created_at)}
                        </span>
                      </button>
                    );
                  })
                )}
                {inSearchHasMore && (
                  <button
                    type="button"
                    disabled={inSearchLoading}
                    onClick={() => runServerSearch(inSearchResults.length, true)}
                    className="w-full py-1 text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
                  >
                    {t('search.loadMore')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Messages Stream */}
        <div ref={streamScrollRef} className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
          {hasMoreMessages && !inSearchQuery && streamFilter === 'all' && !activeTopicId && (
            <div className="flex justify-center pb-2">
              <button
                type="button"
                data-testid="chat-load-older-btn"
                disabled={loadingOlderMessages}
                onClick={handleLoadOlderClick}
                className="px-3.5 py-1.5 rounded-full border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent)', background: 'var(--bg-surface-1)' }}
              >
                {loadingOlderMessages ? t('stream.loadingOlder') : t('stream.loadOlder')}
              </button>
            </div>
          )}
          {(() => {
            const renderMessageNode = (m: ChatMessage, idx: number) => {
            const decor = streamDecor.get(m.id);
            const chrome = (
              <>
                {decor?.dateLabel ? (
                  <div className="flex justify-center pt-3 pb-1" data-testid="chat-date-chip">
                    <span
                      className="text-[11px] px-3 py-1 rounded-full bg-[var(--bg-subtle)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {decor.dateLabel}
                    </span>
                  </div>
                ) : null}
                {decor?.unreadBefore ? (
                  <div className="flex items-center gap-3 py-1.5" data-testid="chat-unread-seam">
                    <div className="h-px flex-1" style={{ background: 'rgba(245,74,69,0.45)' }} />
                    <span className="text-[11px] font-semibold text-[#F54A45]">{t('stream.unreadSeam')}</span>
                    <div className="h-px flex-1" style={{ background: 'rgba(245,74,69,0.45)' }} />
                  </div>
                ) : null}
              </>
            );
            if (m.msg_type === 'system') {
              return (
                <div key={m.id}>
                  {chrome}
                  <div className="flex justify-center py-1">
                    <span className="text-[11px] px-3 py-1 rounded-full bg-[var(--bg-subtle)]" style={{ color: 'var(--text-muted)' }}>
                      {m.content}
                    </span>
                  </div>
                </div>
              );
            }

            const sender = getUser(m.sender_id);
            const isMe = m.sender_id === currentUserId;
            const grouped = decor ? !decor.showAvatar : false;
            const replyTarget = m.reply_to_id ? messages.find((x) => x.id === m.reply_to_id) : null;
            const imageFiles = (m.attachments || []).filter((f) => f.mime_type.startsWith('image/'));
            // Videos sent with a still frame show it inline; older videos stay as file rows.
            const videoFiles = (m.attachments || []).filter((f) => f.mime_type.startsWith('video/') && f.thumb_url);
            // Voice notes and other audio play right in the chat.
            const audioFiles = (m.attachments || []).filter((f) => f.mime_type.startsWith('audio/'));
            const otherFiles = (m.attachments || []).filter(
              (f) =>
                !f.mime_type.startsWith('image/') &&
                !f.mime_type.startsWith('audio/') &&
                !(f.mime_type.startsWith('video/') && f.thumb_url),
            );
            const readCount = (m.read_by || []).filter((uid) => uid !== m.sender_id).length;

            const isSelected = selectedMsgIds.includes(m.id);

            return (
              <div key={m.id}>
              {chrome}
              <div
                data-msg-id={m.id}
                onContextMenu={(e) => {
                  if (m.recalled) return;
                  e.preventDefault();
                  setContextMenu({
                    msg: m,
                    x: Math.min(e.clientX, window.innerWidth - 235),
                    y: Math.min(e.clientY, window.innerHeight - 360),
                  });
                }}
                className={`group flex items-start gap-2.5 ${isMe ? 'flex-row-reverse' : ''} ${grouped ? 'mt-0.5' : 'mt-3'} ${
                  isSelected || highlightedMsgId === m.id ? 'bg-[var(--accent-soft)]/50 rounded-xl p-1 -mx-1 transition' : ''
                }`}
              >
                {selectMode && !m.recalled && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedMsgIds((prev) => (prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id]))
                    }
                    data-testid={`select-msg-${m.id}`}
                    className={`mt-2 w-5 h-5 rounded-full border flex items-center justify-center shrink-0 cursor-pointer ${
                      isSelected ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]'
                    }`}
                  >
                    {isSelected && <Check className="w-3 h-3" />}
                  </button>
                )}

                <div className="w-8 shrink-0">
                  {!grouped && (
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-white text-[11px] font-bold"
                      style={{ background: sender?.avatar_color || '#0052FF' }}
                    >
                      {sender?.avatar_initials || 'U'}
                    </div>
                  )}
                </div>

                <div className={`max-w-[78%] min-w-0 flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  {!grouped && (
                    <div className={`flex items-center gap-2 mb-1 ${isMe ? 'flex-row-reverse' : ''}`}>
                      <span className="text-xs font-bold">{sender?.name || t('message.memberFallback')}</span>
                      <span className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                        {formatTimeShort(m.created_at)}
                      </span>
                      {String(m.id).startsWith('pending-') && (
                        <span className="px-1.5 py-0.5 rounded bg-[#D97706]/15 text-[#B45309] text-[9.5px] font-semibold">
                          {t('message.pendingSync')}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="relative max-w-full min-w-0">
                    {/* Hover Action Bar floating cleanly above bubble */}
                    {!m.recalled && (
                      <div
                        className={`hidden group-hover:flex items-center gap-0.5 absolute -top-8 z-20 px-1.5 py-0.5 rounded-lg studio-popover max-w-[calc(100vw-32px)] overflow-x-auto ${
                          isMe ? 'right-0' : 'left-0'
                        }`}
                      >
                        <button onClick={() => setEmojiMenuFor(emojiMenuFor === m.id ? null : m.id)} title={t('actions.react')} className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer">
                          <Smile className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => setReplyTo(m)} title={t('actions.reply')} className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer">
                          <Reply className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            setMembersDrawerOpen(false);
                            setThreadRootId(m.id);
                          }}
                          data-testid={`open-thread-${m.id}`}
                          title={t('actions.openThread')}
                          className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => setForwardingMsg(m)} title={t('actions.forward')} className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer">
                          <Forward className="w-3.5 h-3.5" />
                        </button>
                        {!String(m.id).startsWith('pending-') && (
                          <span className="relative inline-flex">
                            <button
                              data-testid="chat-remind-msg-btn"
                              onClick={() => setRemindMenuFor(remindMenuFor === m.id ? null : m.id)}
                              title={t('reminder.remindMe')}
                              aria-label={t('reminder.remindMe')}
                              className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
                            >
                              <AlarmClock className="w-3.5 h-3.5" />
                            </button>
                            {remindMenuFor === m.id && (
                              <span
                                className="absolute right-0 top-full mt-1 z-30 flex flex-col min-w-[150px] rounded-lg border shadow-lg py-1 text-xs"
                                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                              >
                                {(['20m', '1h', 'tomorrow'] as const).map((p) => (
                                  <button
                                    key={p}
                                    type="button"
                                    onClick={() => void remindAboutMessage(m, p)}
                                    className="text-left px-3 py-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                                  >
                                    {t(`reminder.preset.${p}`)}
                                  </button>
                                ))}
                              </span>
                            )}
                          </span>
                        )}
                        {onMarkUnread && !m.thread_root_id && !String(m.id).startsWith('pending-') && (
                          <button
                            data-testid="chat-mark-unread-btn"
                            onClick={() => void markChatUnread(m.channel_id, m.id)}
                            title={t('actions.markUnreadFromHere')}
                            className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
                          >
                            <MailOpen className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          data-testid="chat-fav-msg-btn"
                          onClick={async () => {
                            const prevSaved = Boolean(m.is_saved);
                            const nextSaved = !prevSaved;
                            onToggleSavedLocal?.(m.channel_id, m.id, nextSaved);
                            try {
                              const res = await api.toggleSavedMessage(m.id);
                              onToggleSavedLocal?.(m.channel_id, m.id, Boolean(res.saved));
                              if (res.saved) {
                                await api.addFavorite({
                                  item_type: 'message',
                                  item_id: m.id,
                                  title: (m.content || t('message.savedFallbackTitle')).slice(0, 90),
                                  preview: m.content || '',
                                  source_label: activeChannel?.name ? `#${activeChannel.name}` : 'EkoChat',
                                  target_tab: 'chat',
                                });
                              }
                              onReloadMessages(m.channel_id);
                              showNotice(res.saved ? t('actions.savedSuccess') : t('actions.unsavedSuccess'));
                            } catch (err) {
                              onToggleSavedLocal?.(m.channel_id, m.id, prevSaved);
                              showNotice(err instanceof Error ? err.message : t('errors.saveMessage'));
                            }
                          }}
                          title={t('actions.saveToFavorites')}
                          className={`p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer ${m.is_saved ? 'text-[#0052FF]' : ''}`}
                        >
                          <Bookmark className="w-3.5 h-3.5" />
                        </button>
                        {hasPerm('task:write') && (
                          <button
                            data-testid="chat-msg-create-task-btn"
                            onClick={() => setTaskFromMsg(m)}
                            title={t('actions.createTask')}
                            className="p-1 hover:bg-[var(--bg-hover)] rounded text-[#0E9F6E] cursor-pointer"
                          >
                            <CheckSquare className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          data-testid="chat-ding-btn"
                          onClick={async () => {
                            try {
                              await api.dingMessage(m.id);
                              onReloadMessages(m.channel_id);
                              showNotice(t('actions.dingSent'));
                            } catch (err) {
                              showNotice(err instanceof Error ? err.message : t('errors.sendDing'));
                            }
                          }}
                          title={t('actions.dingUrgent')}
                          className={`p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer ${m.is_ding ? 'text-[#D97706]' : ''}`}
                        >
                          <BellRing className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            try {
                              await api.patchMessage(m.id, { is_pinned: !m.is_pinned });
                            } catch (err) {
                              showNotice(err instanceof Error ? err.message : t('errors.pinMessage'));
                            }
                          }}
                          title={t('actions.pin')}
                          className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                        {isMe && (
                          <>
                            {canEditOwn(m) && (
                              <button
                                onClick={() => {
                                  setEditingMsg(m);
                                  setEditDraft(m.content);
                                }}
                                title={t('actions.edit')}
                                className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canRecallOwn(m) && (
                              <button
                                onClick={async () => {
                                  try {
                                    await api.recallMessage(m.id);
                                    showNotice(t('actions.recalledSuccess'));
                                  } catch (err) {
                                    showNotice(err instanceof Error ? err.message : t('errors.recallMessage'));
                                  }
                                }}
                                title={t('actions.recall')}
                                className="p-1 hover:bg-red-500/10 rounded text-[#DC2626] cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    {emojiMenuFor === m.id && (
                      <div className={`absolute -top-9 z-30 flex items-center gap-1 px-2 py-1 rounded-lg studio-popover ${isMe ? 'right-0' : 'left-0'}`}>
                        {QUICK_EMOJIS.map((em) => (
                          <button
                            key={em}
                            onClick={() => {
                              api.toggleReaction(m.id, em, currentUserId);
                              setEmojiMenuFor(null);
                            }}
                            className="text-sm px-0.5 cursor-pointer"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Inline Edit Mode */}
                    {editingMsg?.id === m.id ? (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!editDraft.trim()) return;
                          await api.patchMessage(m.id, { content: editDraft.trim() });
                          setEditingMsg(null);
                        }}
                        className="studio-card rounded-xl p-2 flex items-center gap-2 min-w-[260px]"
                      >
                        <input
                          autoFocus
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          className="studio-input flex-1 rounded px-2 py-1 text-xs"
                        />
                        <button type="submit" className="studio-btn-primary rounded px-2.5 py-1 text-xs cursor-pointer">
                          {t('message.saveEdit')}
                        </button>
                        <button type="button" onClick={() => setEditingMsg(null)} className="text-xs cursor-pointer">
                          {t('message.cancelEdit')}
                        </button>
                      </form>
                    ) : (
                      (!['bot', 'sticker', 'contact', 'event'].includes(m.card_type || '') &&
                        (m.content || replyTarget || m.forwarded_from)) && (() => {
                        const firstUrl = !m.recalled ? extractFirstUrl(m.content || '') : null;
                        const previewUrl = firstUrl ? formatUrlPreview(firstUrl, t) : null;
                        return (
                          <div
                            className={`max-w-full overflow-hidden px-3.5 py-2 rounded-xl text-[13px] leading-relaxed ${
                              m.is_urgent && !m.recalled ? 'border border-[#FECACA] border-l-4 border-l-[#DC2626]' : ''
                            } ${m.recalled ? 'italic opacity-60' : ''}`}
                            style={
                              m.is_urgent && !m.recalled
                                ? { background: '#FEF2F2', color: '#7F1D1D' }
                                : {
                                    background: isMe ? 'var(--bubble-me-bg)' : 'var(--bubble-other-bg)',
                                    color: isMe ? 'var(--bubble-me-text)' : 'var(--bubble-other-text)',
                                  }
                            }
                          >
                            {m.is_urgent && !m.recalled && (
                              <div className="flex items-center justify-between gap-2 text-[10px] font-extrabold uppercase tracking-wider mb-1 text-[#DC2626]">
                                <span className="flex items-center gap-1">
                                  <AlertTriangle className="w-3 h-3" /> {m.is_ding ? t('message.dingUrgentBadge') : t('message.buzzUrgentBadge')}
                                </span>
                                {m.is_ding && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-[#92400E] font-bold">
                                    {t('message.dingAckCount', { count: (m.ding_acks || []).length })}
                                  </span>
                                )}
                              </div>
                            )}
                            {m.forwarded_from && (
                              <div className="text-[10px] opacity-80 mb-1">
                                {t('message.forwardedFrom', { channel: m.forwarded_from.channelName, sender: m.forwarded_from.senderName })}
                              </div>
                            )}
                            {replyTarget && (
                              <div className="mb-1 pl-2 border-l-2 border-white/60 text-[11px] opacity-80 truncate max-w-[220px]">
                                {replyTarget.content}
                              </div>
                            )}
                            <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                              {m.recalled ? t('message.recalled') : renderFormattedText(m.content, lingoTerms, (term) => setActiveLingo(term))}
                              {m.edited_at && !m.recalled && (
                                <button
                                  type="button"
                                  data-testid={`msg-edited-btn-${m.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void openEditHistory(m);
                                  }}
                                  title={t('message.viewEditHistoryTitle')}
                                  className="ml-1.5 text-[10px] opacity-75 hover:opacity-100 underline cursor-pointer"
                                >
                                  {t('message.editedLabel')}
                                </button>
                              )}
                            </div>
                            {m.is_ding && !m.recalled && !(m.ding_acks || []).includes(currentUserId) && (
                              <div className="mt-2 pt-1.5 border-t border-red-200 flex justify-end">
                                <button
                                  type="button"
                                  data-testid="chat-ding-ack-btn"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    try {
                                      await api.ackDingMessage(m.id);
                                      onReloadMessages(m.channel_id);
                                      showNotice(t('message.dingAckSuccess'));
                                    } catch (err) {
                                      showNotice(err instanceof Error ? err.message : t('errors.ackDing'));
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded-[5px] bg-[#DC2626] text-white text-[11px] font-bold cursor-pointer"
                                >
                                  {t('message.dingAckBtn')}
                                </button>
                              </div>
                            )}
                            {previewUrl && <LinkPreviewCard fallback={previewUrl} />}
                          </div>
                        );
                      })()
                    )}

                    {/* Attached Cloud CAS Files */}
                    {(m.cloud_files?.length || 0) > 0 && !m.recalled && (
                      <div className="mt-1.5 space-y-1">
                        {m.cloud_files!.map((cf) => (
                          <div
                            key={cf.id}
                            onClick={() =>
                              onPreviewFile({
                                id: cf.id,
                                original_name: cf.name,
                                stored_name: cf.name,
                                mime_type: cf.mime_type,
                                size_bytes: cf.size_bytes,
                                category: cf.mime_type.startsWith('image/') ? 'media' : 'doc',
                                url: withAuthUrl(`/api/cloud/files/${cf.id}/content`),
                              })
                            }
                            className="studio-card rounded-lg p-2.5 flex items-center gap-2.5 cursor-pointer hover:border-[#0052FF]"
                          >
                            <HardDrive className="w-4 h-4 text-[#0052FF] shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold truncate">{cf.name}</div>
                              <div className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                                EkoDrive · v{cf.current_version_num} · {formatBytes(cf.size_bytes)}
                              </div>
                            </div>
                            <a
                              href={withAuthUrl(`/api/cloud/files/${cf.id}/content?download=1`)}
                              download={cf.name}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Download className="w-3.5 h-3.5 text-[#0052FF]" />
                            </a>
                          </div>
                        ))}
                      </div>
                    )}

                    {imageFiles.length > 0 && !m.recalled && (
                      <div className={`mt-1.5 grid gap-1.5 ${imageFiles.length === 1 ? 'grid-cols-1 max-w-xs' : 'grid-cols-2 max-w-sm'}`}>
                        {imageFiles.map((img) => (
                          <button
                            key={img.id}
                            onClick={() => onPreviewFile(img)}
                            className="rounded-lg overflow-hidden border cursor-pointer bg-[#0B1F5C]/5"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <img
                              src={imagePreviewUrl(img)}
                              alt={img.original_name}
                              loading="lazy"
                              decoding="async"
                              onError={(e) => {
                                const el = e.currentTarget;
                                if (el.dataset.fullTried !== '1' && el.getAttribute('src') !== img.url) {
                                  el.dataset.fullTried = '1';
                                  el.src = img.url;
                                }
                              }}
                              className={imageFiles.length === 1 ? 'w-full max-h-52 object-contain' : 'w-full h-36 object-cover'}
                            />
                          </button>
                        ))}
                      </div>
                    )}

                    {videoFiles.length > 0 && !m.recalled && (
                      <div className="mt-1.5 grid gap-1.5 grid-cols-1 max-w-xs">
                        {videoFiles.map((vid) => (
                          <button
                            key={vid.id}
                            onClick={() => onPreviewFile(vid)}
                            className="relative rounded-lg overflow-hidden border cursor-pointer bg-black"
                            style={{ borderColor: 'var(--border-subtle)' }}
                            aria-label={vid.original_name}
                          >
                            <img
                              src={imagePreviewUrl(vid)}
                              alt={vid.original_name}
                              loading="lazy"
                              decoding="async"
                              className="w-full max-h-52 object-contain"
                            />
                            <span className="absolute inset-0 flex items-center justify-center">
                              <span className="w-11 h-11 rounded-full bg-black/55 flex items-center justify-center">
                                <Play className="w-5 h-5 text-white ml-0.5" fill="currentColor" />
                              </span>
                            </span>
                            <span className="absolute bottom-1 right-1.5 text-[10px] font-num text-white bg-black/55 rounded px-1">
                              {formatBytes(vid.size_bytes)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {audioFiles.length > 0 && !m.recalled && (
                      <div className="mt-1.5 space-y-1">
                        {audioFiles.map((f) => (
                          <div key={f.id} className="studio-card rounded-lg p-1.5 flex items-center gap-1.5 max-w-xs">
                            <audio
                              src={f.url}
                              controls
                              preload="metadata"
                              data-testid="msg-voice-player"
                              className="h-8 w-full min-w-0"
                              aria-label={f.original_name}
                            />
                            <a
                              href={`${f.url}?download=1`}
                              download={f.original_name}
                              title={t('voice.download')}
                              aria-label={t('voice.download')}
                              className="shrink-0 p-1"
                            >
                              <Download className="w-3.5 h-3.5 text-[#0052FF]" />
                            </a>
                          </div>
                        ))}
                      </div>
                    )}

                    {otherFiles.length > 0 && !m.recalled && (
                      <div className="mt-1.5 space-y-1">
                        {otherFiles.map((f) => (
                          <div key={f.id} onClick={() => onPreviewFile(f)} className="studio-card rounded-lg p-2.5 flex items-center gap-2.5 cursor-pointer">
                            <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold truncate">{f.original_name}</div>
                              <div className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                                {formatBytes(f.size_bytes)}
                              </div>
                            </div>
                            <a href={`${f.url}?download=1`} download={f.original_name} onClick={(e) => e.stopPropagation()}>
                              <Download className="w-3.5 h-3.5 text-[#0052FF]" />
                            </a>
                          </div>
                        ))}
                      </div>
                    )}

                    <SkillCardMessage
                      message={m}
                      currentUserId={currentUserId}
                      getUser={getUser}
                      canDecideApproval={canDecideApproval}
                      onVotePoll={async (pollId, optionId) => {
                        const res: any = await api.votePoll(pollId, optionId);
                        if (res?.message?.id) onMergeMessages?.(m.channel_id, [res.message]);
                      }}
                      onDecideApproval={async (appId, status, comment) => {
                        try {
                          await api.decideApprovalStep(appId, {
                            decision: status,
                            comment: comment?.trim() || (status === 'approved' ? t('actions.approvedViaChatCard') : ''),
                          });
                          showNotice(status === 'approved' ? t('actions.approvalApproved') : t('actions.approvalRejected'));
                        } catch (err: any) {
                          showNotice(err?.message || t('errors.approvalAction'));
                          throw err;
                        }
                      }}
                      onToggleTaskStatus={(taskId, nextStatus) => api.patchTask(taskId, { status: nextStatus })}
                      onNavigateTab={onNavigateTab}
                      onRunBotCmd={(cmd) => sendPayload(cmd)}
                      onStartDm={async (userId) => {
                        const dm = await api.createDm(userId);
                        await onRefreshChannels();
                        onSelectChannel(dm.id);
                      }}
                    />
                  </div>

                  {/* Reactions + Thread count + Read receipts */}
                  <div className={`flex flex-wrap items-center gap-2 mt-1 ${isMe ? 'justify-end' : ''}`}>
                    {Object.entries(m.reactions || {}).map(([em, uids]) => {
                      const reactedByMe = uids.includes(currentUserId);
                      const names = uids
                        .slice(0, 2)
                        .map((id) => getUser(id)?.name || t('message.memberFallback'))
                        .join(', ');
                      const suffix = uids.length > 2 ? ` +${uids.length - 2}` : '';
                      return (
                        <button
                          key={em}
                          data-testid="reaction-pill"
                          onClick={() => api.toggleReaction(m.id, em, currentUserId)}
                          className="px-2 py-0.5 rounded-full text-[11px] font-semibold border cursor-pointer transition"
                          style={
                            reactedByMe
                              ? { borderColor: '#0052FF', background: 'var(--accent-soft)', color: '#0052FF' }
                              : { borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                          }
                        >
                          {em} {names}
                          {suffix}
                        </button>
                      );
                    })}
                    {(m.thread_reply_count || 0) > 0 && (
                      <button
                        onClick={() => {
                          setMembersDrawerOpen(false);
                          setThreadRootId(m.id);
                        }}
                        className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#0052FF] hover:underline cursor-pointer"
                      >
                        <span>{t('message.threadReplies', { count: m.thread_reply_count })}</span>
                        {(m.thread_unread_count || 0) > 0 && (
                          <span
                            data-testid={`thread-unread-${m.id}`}
                            className="px-1.5 py-0.2 rounded-full bg-[#F54A45] text-white text-[9.5px] font-extrabold font-num"
                          >
                            {t('message.threadUnread', { count: m.thread_unread_count })}
                          </span>
                        )}
                      </button>
                    )}
                    {isMe && !m.recalled && (
                      <button
                        type="button"
                        data-testid="msg-read-receipt-btn"
                        onClick={() => setReadsMsgId(m.id)}
                        className="flex items-center gap-1 text-[10px] font-num hover:underline cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                        title={t('message.readReceiptsTitle')}
                      >
                        {readCount > 0 ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                        ) : (
                          <Circle className="w-3.5 h-3.5 text-[#C2C8D1]" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
              </div>
            );
            };
            if (!useVirtualStream) {
              return visibleMessages.map((m, idx) => renderMessageNode(m, idx));
            }
            const virtualItems = messageVirtualizer.getVirtualItems();
            return (
              <div style={{ height: messageVirtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
                {virtualItems.map((vi) => (
                  <div
                    key={vi.key}
                    data-index={vi.index}
                    ref={messageVirtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vi.start}px)`,
                    }}
                  >
                    {renderMessageNode(visibleMessages[vi.index], vi.index)}
                  </div>
                ))}
              </div>
            );
          })()}
          <div ref={streamEndRef} />
        </div>

        {(() => {
          const names = typingUserIds
            .filter((id) => id !== currentUserId)
            .map((id) => users.find((u) => u.id === id)?.name)
            .filter(Boolean) as string[];
          if (!names.length) return null;
          return (
            <div className="px-6 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }} aria-live="polite">
              {names.length === 1
                ? t('stream.typingOne', { name: names[0] })
                : t('stream.typingMany', { name: names[0], count: names.length - 1 })}
            </div>
          );
        })()}

        {uploading && (
          <div className="mx-4 mb-2 p-2.5 rounded-lg bg-[var(--accent-soft)] text-xs font-semibold text-[#0052FF] flex justify-between">
            <span>{t('stream.uploading', { percent: uploading.percent })}</span>
            <button onClick={uploading.abort} className="text-[#DC2626] cursor-pointer">
              {t('stream.cancel')}
            </button>
          </div>
        )}

        {(stagedFiles.length > 0 || stagedCloudFiles.length > 0) && (
          <div className="mx-4 mb-2 p-2.5 rounded-lg studio-card flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
              <span>{t('stream.stagedCount', { count: stagedFiles.length + stagedCloudFiles.length })}</span>
              {stagedFiles
                .filter((sf) => sf.file.type.startsWith('audio/') && sf.previewUrl)
                .map((sf) => (
                  <audio
                    key={sf.previewUrl}
                    src={sf.previewUrl}
                    controls
                    preload="metadata"
                    data-testid="staged-voice-preview"
                    className="h-8 max-w-[240px]"
                    aria-label={t('voice.preview')}
                  />
                ))}
              {stagedCloudFiles.map((cf) => (
                <span key={cf.id} className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[#0052FF] text-[11px]">
                  {cf.name}
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2">
              {stagedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCompressMode((v) => !v)}
                  className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--bg-subtle)] cursor-pointer"
                >
                  {compressMode ? t('stream.compressFast') : t('stream.sendOriginalHd')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setStagedFiles([]);
                  setStagedCloudFiles([]);
                }}
                className="text-xs text-[#DC2626] cursor-pointer"
              >
                {t('stream.removeStaged')}
              </button>
            </div>
          </div>
        )}

        {replyTo && (
          <div className="mx-4 mb-1 px-3 py-1.5 rounded-lg border-l-4 border-l-[#0052FF] bg-[var(--bg-subtle)] flex items-center justify-between text-xs">
            <span className="truncate">
              {t('stream.replyingTo', { name: getUser(replyTo.sender_id)?.name || t('message.memberFallback'), content: replyTo.content })}
            </span>
            <button onClick={() => setReplyTo(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* @mention Popover */}
        {mentionCandidates.length > 0 && slashQuery === null && (
          <div className="mx-4 mb-2 studio-popover rounded-lg p-1.5 flex flex-wrap gap-1">
            {mentionCandidates.map((mc) => (
              <button
                key={mc.id}
                type="button"
                onClick={() => {
                  setDraft((prev) => prev.replace(/(?:^|\s)@([^\s]*)$/, ` @${mc.handle} `).trimStart());
                }}
                className="px-2.5 py-1 rounded text-xs font-semibold hover:bg-[var(--accent-soft)] text-[#0052FF] cursor-pointer"
              >
                @{mc.name}
              </button>
            ))}
          </div>
        )}

        {/* Slash Skill Popover */}
        {slashQuery !== null && slashMatches.length > 0 && (
          <div className="mx-4 mb-2 studio-popover rounded-lg p-2 grid grid-cols-2 sm:grid-cols-3 gap-1 max-h-48 overflow-y-auto">
            {slashMatches.map((sk) => (
              <button
                key={sk.key}
                type="button"
                onClick={() => {
                  setDraft('');
                  if (sk.key === 'vault') onNavigateTab('cloud');
                  else if (sk.key === 'checkin') onNavigateTab('attendance');
                  else onOpenSkillModal(sk.key);
                }}
                className="px-2.5 py-1.5 rounded hover:bg-[var(--bg-hover)] text-left cursor-pointer"
              >
                <div className="text-xs font-bold text-[#0052FF] font-num">{sk.slash_cmd}</div>
                <div className="text-[11px] truncate">{sk.name}</div>
              </button>
            ))}
          </div>
        )}

        {/* Composer OR Multi-Select Merge-Forward Bar */}
        {selectMode ? (
          <div
            data-testid="merge-forward-bar"
            className="px-4 py-3 border-t flex items-center justify-between gap-3 shrink-0"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
          >
            <div className="text-xs font-bold">
              <Trans
                t={t}
                i18nKey="mergeForward.selectedCount"
                count={selectedMsgIds.length}
                values={{ count: selectedMsgIds.length }}
                components={{ num: <span className="text-[#0052FF] font-num" /> }}
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSelectMode(false);
                  setSelectedMsgIds([]);
                }}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('mergeForward.cancel')}
              </button>
              <button
                type="button"
                disabled={selectedMsgIds.length === 0}
                onClick={() => setMergeModalOpen(true)}
                data-testid="merge-forward-submit"
                className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" /> {t('mergeForward.submit')}
              </button>
            </div>
          </div>
        ) : (
          <>
          {activeChannel && activeChannel.type !== 'dm' && (activeChannel.slow_mode_seconds || 0) > 0 && !isGlobalAdmin &&
            !['owner', 'admin'].includes((activeChannel.members || []).find((m) => m.user_id === currentUserId)?.member_role || '') && (
              <div className="px-4 pt-1 text-[11px]" style={{ color: 'var(--text-muted)' }} data-testid="slow-mode-hint">
                {t('slowMode.hint', {
                  defaultValue: 'Nhóm đang bật chế độ chậm: mỗi tin nhắn cách nhau {{time}}',
                  time: (activeChannel.slow_mode_seconds || 0) >= 60
                    ? t('slowMode.minutes', { defaultValue: '{{n}} phút', n: Math.round((activeChannel.slow_mode_seconds || 0) / 60) })
                    : t('slowMode.seconds', { defaultValue: '{{n}} giây', n: activeChannel.slow_mode_seconds }),
                })}
              </div>
            )}
          <RichComposerBar
            channelId={activeChannel?.id || ''}
            channelName={activeChannel?.name || ''}
            draft={draft}
            setDraft={setDraft}
            isUrgent={isUrgent}
            onToggleUrgent={() => setIsUrgent((v) => !v)}
            isSilent={isSilent}
            onToggleSilent={() => setIsSilent((v) => !v)}
            onOpenCloudPicker={() => setCloudPickerOpen(true)}
            onSendMessage={sendPayload}
            onSendSticker={sendSticker}
            onStageFiles={stageIncomingFiles}
            onTypingChange={(typing) => onSendTyping(typing)}
            onShowNotice={showNotice}
            onOpenDocsPicker={() => setDocsPickerOpen(true)}
            onOpenEventModal={() => setEventModalOpen(true)}
            onOpenContactPicker={() => setContactPickerOpen(true)}
            onOpenTaskSkill={() => onOpenSkillModal('task')}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
          </>
        )}
      </section>

      {/* Right Side Panels: Group Members OR Thread */}
      {activeChannel && (
        <GroupMembersDrawer
          open={membersDrawerOpen}
          initialTab={drawerInitialTab}
          onClose={() => setMembersDrawerOpen(false)}
          channel={activeChannel}
          messages={messages}
          users={users}
          currentUserId={currentUserId}
          isGlobalAdmin={isGlobalAdmin}
          getUser={getUser}
          onChannelUpdated={onRefreshChannels}
          onPreviewFile={onPreviewFile}
        />
      )}

      <ThreadDrawer
        rootMessageId={threadRootId}
        onClose={() => setThreadRootId(null)}
        getUser={getUser}
        onReplySent={() => activeChannel && onReloadMessages(activeChannel.id)}
        onThreadRead={(chId, rootId) => onThreadReadLocal?.(chId, rootId)}
        onShowNotice={showNotice}
      />

      {/* Modals */}
      <NewChatModal
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        users={users}
        currentUserId={currentUserId}
        canCreateChannel={canCreateChannel}
        onCreatedChannel={(chId) => {
          onRefreshChannels();
          onSelectChannel(chId);
        }}
      />

      <ForwardModal
        message={forwardingMsg}
        channels={channels}
        onClose={() => setForwardingMsg(null)}
        onForwarded={(cnt) => showNotice(t('actions.forwardedCount', { count: cnt }))}
      />

      <CloudPickerModal
        open={cloudPickerOpen}
        onClose={() => setCloudPickerOpen(false)}
        cloudFiles={cloudFiles}
        onConfirm={(picked) => setStagedCloudFiles((p) => [...p, ...picked])}
      />

      <ReadReceiptsPopover messageId={readsMsgId} onClose={() => setReadsMsgId(null)} />

      {/* Telegram Right-Click Context Menu */}
      {contextMenu && (
        <>
          <div className="fixed inset-0 z-50" onClick={() => setContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setContextMenu(null); }} />
          <div
            data-testid="chat-context-menu"
            className="studio-popover fixed z-50 w-56 rounded-xl p-1.5 space-y-0.5 text-xs"
            style={{ left: Math.max(8, contextMenu.x), top: Math.max(8, contextMenu.y) }}
          >
            <div className="flex items-center justify-between px-2 py-1 border-b mb-1" style={{ borderColor: 'var(--border-subtle)' }}>
              {QUICK_EMOJIS.map((em) => (
                <button
                  key={em}
                  onClick={() => {
                    api.toggleReaction(contextMenu.msg.id, em, currentUserId);
                    setContextMenu(null);
                  }}
                  className="text-sm hover:scale-125 transition cursor-pointer"
                >
                  {em}
                </button>
              ))}
            </div>
            <button
              onClick={() => {
                setReplyTo(contextMenu.msg);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
            >
              <Reply className="w-3.5 h-3.5" /> {t('actions.reply')}
            </button>
            <button
              onClick={() => {
                setMembersDrawerOpen(false);
                setThreadRootId(contextMenu.msg.id);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
            >
              <MessageSquare className="w-3.5 h-3.5" /> {t('actions.openThreadMenu')}
            </button>
            <button
              onClick={() => {
                setSelectMode(true);
                setSelectedMsgIds([contextMenu.msg.id]);
                setContextMenu(null);
              }}
              data-testid="ctx-select-multi"
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium text-[#0052FF]"
            >
              <Layers className="w-3.5 h-3.5" /> {t('actions.selectMulti')}
            </button>
            <button
              onClick={() => {
                setForwardingMsg(contextMenu.msg);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
            >
              <Forward className="w-3.5 h-3.5" /> {t('actions.forward')}
            </button>
            <button
              onClick={async () => {
                const targetMsg = contextMenu.msg;
                setContextMenu(null);
                try {
                  await api.patchMessage(targetMsg.id, { is_pinned: !targetMsg.is_pinned });
                } catch (err) {
                  showNotice(err instanceof Error ? err.message : t('errors.pinMessage'));
                }
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
            >
              <Pin className="w-3.5 h-3.5" /> {contextMenu.msg.is_pinned ? t('actions.unpin') : t('actions.pinToTop')}
            </button>
            <button
              onClick={() => {
                const txt = contextMenu.msg.content || '';
                setContextMenu(null);
                if (!navigator.clipboard?.writeText) {
                  showNotice(t('errors.clipboardUnsupported'));
                  return;
                }
                navigator.clipboard
                  .writeText(txt)
                  .then(() => showNotice(t('actions.copiedSuccess')))
                  .catch((err) => showNotice(err instanceof Error ? err.message : t('errors.copyFailed')));
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
            >
              <Copy className="w-3.5 h-3.5" /> {t('actions.copyContent')}
            </button>
            {hasPerm('task:write') && (
              <button
                data-testid="chat-ctx-create-task-btn"
                onClick={() => {
                  const targetMsg = contextMenu.msg;
                  setContextMenu(null);
                  setTaskFromMsg(targetMsg);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium text-[#10B981]"
              >
                <CheckSquare className="w-3.5 h-3.5" /> {t('actions.createTask')}
              </button>
            )}
            {contextMenu.msg.sender_id === currentUserId && (
              <>
                {canEditOwn(contextMenu.msg) && (
                  <button
                    onClick={() => {
                      setEditingMsg(contextMenu.msg);
                      setEditDraft(contextMenu.msg.content);
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> {t('actions.editMessage')}
                  </button>
                )}
                {canRecallOwn(contextMenu.msg) && (
                  <button
                    onClick={async () => {
                      const msgId = contextMenu.msg.id;
                      setContextMenu(null);
                      try {
                        await api.recallMessage(msgId);
                        showNotice(t('actions.recalledSuccess'));
                      } catch (err) {
                        showNotice(err instanceof Error ? err.message : t('errors.recallMessage'));
                      }
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-red-500/10 cursor-pointer font-medium text-[#DC2626]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> {t('actions.recallMessage')}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}

      {/* Merge-Forward Channel Picker Modal */}
      {mergeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setMergeModalOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold">{t('mergeForward.modalTitle', { count: selectedMsgIds.length })}</h3>
              <button onClick={() => setMergeModalOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {channels.map((c) => (
                <button
                  key={c.id}
                  onClick={async () => {
                    await api.mergeForwardMessages(
                      selectedMsgIds,
                      c.id,
                      t('mergeForward.defaultNote', { channel: activeChannel?.name || t('mergeForward.chatFallback') }),
                    );
                    setMergeModalOpen(false);
                    setSelectMode(false);
                    setSelectedMsgIds([]);
                    showNotice(t('mergeForward.success', { name: c.name }));
                  }}
                  data-testid={`merge-target-${c.id}`}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--bg-hover)] text-xs font-semibold flex items-center justify-between cursor-pointer"
                >
                  <span>{c.name}</span>
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{t('mergeForward.mergeArrow')}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* EkoDocs Quick Share Modal */}
      {docsPickerOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setDocsPickerOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-md rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-[#0052FF]" /> {t('docsPicker.title')}
              </h3>
              <button onClick={() => setDocsPickerOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
              {docs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={async () => {
                    if (!activeChannel) return;
                    await api.sendMessage(activeChannel.id, {
                      content: `📄 ${doc.title}`,
                      card_type: 'doc',
                      card_payload: { id: doc.id, title: doc.title, emoji: doc.emoji, category: doc.category },
                    });
                    setDocsPickerOpen(false);
                    showNotice(t('docsPicker.sharedNotice', { title: doc.title }));
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">
                      {doc.emoji} {doc.title}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {doc.category} · v{doc.current_version || 1}
                    </div>
                  </div>
                  <span className="text-[11px] font-bold text-[#0052FF] shrink-0">{t('docsPicker.sendArrow')}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Quick Calendar Event Modal */}
      {eventModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setEventModalOpen(false)}>
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!activeChannel || !eventForm.title.trim()) return;
              const created = await api.createCalendarEvent({
                title: eventForm.title.trim(),
                event_date: eventForm.event_date,
                start_time: eventForm.start_time,
                end_time: eventForm.end_time,
                room_or_link: eventForm.room_or_link,
                channel_id: activeChannel.id,
              });
              await api.sendMessage(activeChannel.id, {
                content: t('eventModal.cardContent', { title: created.title, date: created.event_date, time: created.start_time }),
                card_type: 'event',
                card_payload: {
                  id: created.id,
                  title: created.title,
                  event_date: created.event_date,
                  start_time: created.start_time,
                  end_time: created.end_time,
                  room_or_link: created.room_or_link,
                },
              });
              setEventModalOpen(false);
              setEventForm((f) => ({ ...f, title: '' }));
              showNotice(t('eventModal.createdNotice'));
            }}
            className="studio-popover w-full max-w-sm rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold flex items-center gap-1.5">
                <CalendarDays className="w-4 h-4 text-[#059669]" /> {t('eventModal.title')}
              </h3>
              <button type="button" onClick={() => setEventModalOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              required
              value={eventForm.title}
              onChange={(e) => setEventForm((f) => ({ ...f, title: e.target.value }))}
              placeholder={t('eventModal.titlePlaceholder')}
              className="w-full px-3 py-2 rounded-xl border text-xs bg-transparent"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="date"
                value={eventForm.event_date}
                onChange={(e) => setEventForm((f) => ({ ...f, event_date: e.target.value }))}
                className="px-2 py-1.5 rounded-lg border text-xs bg-transparent"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <input
                type="time"
                value={eventForm.start_time}
                onChange={(e) => setEventForm((f) => ({ ...f, start_time: e.target.value }))}
                className="px-2 py-1.5 rounded-lg border text-xs bg-transparent"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <input
                type="time"
                value={eventForm.end_time}
                onChange={(e) => setEventForm((f) => ({ ...f, end_time: e.target.value }))}
                className="px-2 py-1.5 rounded-lg border text-xs bg-transparent"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
            </div>
            <input
              value={eventForm.room_or_link}
              onChange={(e) => setEventForm((f) => ({ ...f, room_or_link: e.target.value }))}
              placeholder={t('eventModal.roomPlaceholder')}
              className="w-full px-3 py-2 rounded-xl border text-xs bg-transparent"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <button type="submit" className="w-full py-2 rounded-xl studio-btn-primary text-xs font-bold cursor-pointer">
              {t('eventModal.submit')}
            </button>
          </form>
        </div>
      )}

      {/* Internal Contact Card Picker */}
      {contactPickerOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setContactPickerOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold flex items-center gap-1.5">
                <Contact2 className="w-4 h-4 text-[#0052FF]" /> {t('contactPicker.title')}
              </h3>
              <button onClick={() => setContactPickerOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 max-h-72 overflow-y-auto">
              {users
                .filter((u) => u.id !== 'u-ekobot')
                .map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    data-testid={`pick-contact-${u.id}`}
                    onClick={async () => {
                      if (!activeChannel) return;
                      await api.sendMessage(activeChannel.id, {
                        content: t('contactPicker.cardContent', { name: u.name }),
                        card_type: 'contact',
                        card_payload: {
                          userId: u.id,
                          name: u.name,
                          role: u.role,
                          department: u.department,
                          email: u.email,
                          avatarInitials: u.avatar_initials,
                          avatarColor: u.avatar_color,
                        },
                      });
                      setContactPickerOpen(false);
                      showNotice(t('contactPicker.sentNotice', { name: u.name }));
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--bg-hover)] flex items-center gap-2.5 cursor-pointer"
                  >
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                      style={{ background: u.avatar_color || '#0052FF' }}
                    >
                      {u.avatar_initials}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold truncate">{u.name}</div>
                      <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {u.role} · {u.department}
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-[#0052FF]">{t('contactPicker.send')}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* App Shortcuts Modal */}
      {shortcutsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setShortcutsOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-[#0052FF]" /> {t('shortcuts.title')}
              </h3>
              <button onClick={() => setShortcutsOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { label: t('shortcuts.approval'), desc: '/approve', act: () => onOpenSkillModal('approval') },
                { label: t('shortcuts.poll'), desc: '/poll', act: () => onOpenSkillModal('poll') },
                { label: t('shortcuts.task'), desc: '/task', act: () => onOpenSkillModal('task') },
                { label: t('shortcuts.standup'), desc: '/standup', act: () => onOpenSkillModal('standup') },
                { label: t('shortcuts.kudos'), desc: '/kudos', act: () => onOpenSkillModal('kudos') },
                { label: t('shortcuts.base'), desc: t('shortcuts.baseDesc'), act: () => onNavigateTab('base') },
                { label: t('shortcuts.sheets'), desc: t('shortcuts.sheetsDesc'), act: () => onNavigateTab('sheets') },
                { label: t('shortcuts.cloud'), desc: t('shortcuts.cloudDesc'), act: () => onNavigateTab('cloud') },
              ].map((sc) => (
                <button
                  key={sc.label}
                  type="button"
                  onClick={() => {
                    setShortcutsOpen(false);
                    sc.act();
                  }}
                  className="p-2.5 rounded-xl border text-left hover:border-[#0052FF] hover:bg-[var(--accent-soft)] cursor-pointer transition"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="font-bold text-xs">{sc.label}</div>
                  <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {sc.desc}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Message Edit History Modal */}
      {historyModalMsg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45"
          onClick={() => setHistoryModalMsg(null)}
        >
          <div
            data-testid="msg-edit-history-modal"
            onClick={(e) => e.stopPropagation()}
            className="studio-popover w-full max-w-md rounded-2xl p-4 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold flex items-center gap-1.5">
                <History className="w-4 h-4 text-[#0052FF]" /> {t('editHistory.title')}
              </h3>
              <button onClick={() => setHistoryModalMsg(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="studio-card rounded-xl p-2.5 space-y-1">
              <div className="text-[10px] font-bold uppercase text-[#0052FF]">{t('editHistory.currentVersion')}</div>
              <div className="whitespace-pre-wrap">{historyModalMsg.content}</div>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-2">
              {historyLoading ? (
                <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                  {t('editHistory.loading')}
                </div>
              ) : historyItems.length === 0 ? (
                <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                  {t('editHistory.empty')}
                </div>
              ) : (
                historyItems.map((h) => (
                  <div key={h.id} className="studio-card rounded-xl p-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      <span className="font-semibold">{h.editor_name || getUser(h.editor_id)?.name || t('message.memberFallback')}</span>
                      <span className="font-num">
                        {formatDateShort(h.edited_at)} {formatTimeShort(h.edited_at)}
                      </span>
                    </div>
                    <div className="line-through opacity-65 whitespace-pre-wrap">{h.previous_content}</div>
                    <div className="whitespace-pre-wrap font-medium">→ {h.new_content}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Live EkoLingo Definition Card */}
      {activeLingo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setActiveLingo(null)}>
          <div
            data-testid="lingo-popover-card"
            onClick={(e) => e.stopPropagation()}
            className="studio-popover w-full max-w-sm rounded-2xl p-4 space-y-2.5 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-[#0052FF]" />
                  <span className="text-base font-extrabold text-[#0052FF]">{activeLingo.term}</span>
                  <span className="px-2 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] text-[10px] font-semibold">
                    {activeLingo.category}
                  </span>
                </div>
                {activeLingo.aliases?.length > 0 && (
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {activeLingo.aliases.join(' · ')}
                  </div>
                )}
              </div>
              <button type="button" onClick={() => setActiveLingo(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
              {activeLingo.definition}
            </p>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => {
                  setActiveLingo(null);
                  onNavigateTab('lingo');
                }}
                className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
              >
                {t('lingo.openDictionary')}
              </button>
            </div>
          </div>
        </div>
      )}

      <QuickTaskModal
        open={Boolean(taskFromMsg) || channelTaskOpen}
        onClose={() => {
          setTaskFromMsg(null);
          setChannelTaskOpen(false);
        }}
        users={users}
        projects={projects}
        channels={channels}
        defaultChannelId={taskFromMsg?.channel_id || (channelTaskOpen ? activeChannelId : undefined)}
        cloudFiles={cloudFiles}
        currentUserId={currentUserId}
        initialTitle={taskFromMsg?.content ? taskFromMsg.content.slice(0, 120) : t('actions.taskFromChatDefault')}
        initialDescription={taskFromMsg?.content || ''}
        sourceMessageId={taskFromMsg?.id || null}
        onCreated={() => {
          showNotice(t('actions.taskCreated'));
        }}
      />
    </div>
  );
};
