import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  CheckSquare,
  Copy,
  Disc,
  FileText,
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  NotebookPen,
  PhoneOff,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Smile,
  UserPlus,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { api, formatTimeShort } from '../api';
import { formatTime } from '../utils/fmt';
import { EKO_SPRING } from './ui';
import { vnTodayIso } from './QuickTaskModal';
import { useWebRtcRoom } from '../hooks/useWebRtcRoom';
import type { DesktopScreenSource, HuddleItem, HuddleMessageItem, User } from '../types';

interface CallRoomModalProps {
  open: boolean;
  huddle: HuddleItem | null;
  users: User[];
  currentUserId: string;
  getUser: (id: string | null | undefined) => User | null;
  onMinimize: () => void;
  onLeave: (id: string) => void | Promise<void>;
  onEnd: (id: string, durationText: string) => void | Promise<void>;
  onOpenDocs: () => void;
}

const REACTION_EMOJIS = ['👍', '👏', '❤️', '😂', '🎉', '🔥'];

const RemoteStreamVideo: React.FC<{ stream: MediaStream; speakerId?: string }> = ({ stream, speakerId }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    if (speakerId && typeof (el as any).setSinkId === 'function') {
      (el as any).setSinkId(speakerId).catch(() => {
        /* Trình duyệt không hỗ trợ chuyển loa */
      });
    }
  }, [stream, speakerId]);

  const hasVideo = stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      className={hasVideo ? 'absolute inset-0 w-full h-full object-cover' : 'hidden'}
    />
  );
};

export const CallRoomModal: React.FC<CallRoomModalProps> = ({
  open,
  huddle,
  users,
  currentUserId,
  getUser,
  onMinimize,
  onLeave,
  onEnd,
  onOpenDocs,
}) => {
  const { t } = useTranslation('calls');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [remainingSec, setRemainingSec] = useState(2700);
  const warned10mRef = useRef(false);
  const warned5mRef = useRef(false);
  const [sideTab, setSideTab] = useState<'chat' | 'notes' | 'members'>('chat');
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);

  const [handRaised, setHandRaised] = useState(false);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const screenPreviewRef = useRef<HTMLVideoElement | null>(null);

  // In-call chat
  const [messages, setMessages] = useState<HuddleMessageItem[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [unreadChat, setUnreadChat] = useState(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Collaborative Notes
  const [notesDraft, setNotesDraft] = useState('');
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSavedAt, setNotesSavedAt] = useState<string | null>(null);
  const [quickTaskTitle, setQuickTaskTitle] = useState('');
  const notesDirtyRef = useRef(false);

  // Invites & reactions
  const [inviteQuery, setInviteQuery] = useState('');
  const [invitedIds, setInvitedIds] = useState<string[]>([]);
  const [reactionOpen, setReactionOpen] = useState(false);
  const [floatingReactions, setFloatingReactions] = useState<{ id: string; emoji: string; name: string }[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [screenPickerOpen, setScreenPickerOpen] = useState(false);
  const [screenSources, setScreenSources] = useState<DesktopScreenSource[]>([]);
  const [loadingSources, setLoadingSources] = useState(false);
  const [shareSystemAudio, setShareSystemAudio] = useState(false);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 3200);
  }, []);

  const handleRoomClosed = useCallback(() => {
    if (huddle?.id) onMinimize();
  }, [huddle?.id, onMinimize]);

  const rtc = useWebRtcRoom({
    open,
    huddleId: huddle?.id || null,
    onNotice: showNotice,
    onRoomClosed: handleRoomClosed,
  });

  // Timer + plan room duration cap countdown (10m and 5m warnings)
  useEffect(() => {
    if (!huddle?.active) return;
    warned10mRef.current = false;
    warned5mRef.current = false;
    const maxMins = Number(huddle.max_duration_minutes || 45);
    const expiresMs = huddle.expires_at
      ? new Date(huddle.expires_at).getTime()
      : new Date(huddle.started_at).getTime() + maxMins * 60 * 1000;

    const tick = () => {
      const now = Date.now();
      setElapsedSec(Math.max(0, Math.floor((now - new Date(huddle.started_at).getTime()) / 1000)));
      const rem = Math.max(0, Math.ceil((expiresMs - now) / 1000));
      setRemainingSec(rem);
      if (rem <= 600 && rem > 300 && !warned10mRef.current) {
        warned10mRef.current = true;
        showNotice(t('warn10m', { minutes: maxMins }));
      } else if (rem <= 300 && rem > 0 && !warned5mRef.current) {
        warned5mRef.current = true;
        showNotice(t('warn5m', { minutes: maxMins }));
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [huddle?.id, huddle?.active, huddle?.started_at, huddle?.expires_at, huddle?.max_duration_minutes, showNotice, t]);

  // Load initial chat messages & notes when huddle opens/changes
  useEffect(() => {
    if (!huddle?.id || !open) return;
    setNotesDraft(huddle.notes_md || '');
    notesDirtyRef.current = false;
    setUnreadChat(0);
    api
      .getHuddleMessages(huddle.id)
      .then((rows) => setMessages(Array.isArray(rows) ? rows : []))
      .catch((err: unknown) => {
        showNotice(err instanceof Error ? err.message : t('modal.loadMessagesFailed'));
      });
  }, [huddle?.id, open, showNotice]);

  useEffect(() => {
    if (!huddle?.participant_states || !currentUserId) return;
    const st = huddle.participant_states[currentUserId];
    if (st) {
      setHandRaised(Boolean(st.handRaised));
    }
  }, [huddle?.participant_states, currentUserId]);

  // Real-time huddle events listener
  useEffect(() => {
    if (!huddle?.id) return;
    const onHuddleEvent = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const { type, payload } = detail;
      if (!payload || payload.huddle_id !== huddle.id) return;

      if (type === 'huddle:message' && payload.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === payload.message.id) ? prev : [...prev, payload.message],
        );
        if (sideTab !== 'chat' && payload.message.user_id !== currentUserId) {
          setUnreadChat((c) => c + 1);
        }
      } else if (type === 'huddle:notes' && payload.updated_by !== currentUserId && !notesDirtyRef.current) {
        setNotesDraft(payload.notes_md || '');
      } else if (type === 'huddle:reaction') {
        const sender = getUser(payload.user_id)?.name || t('modal.memberFallback');
        const rid = `${payload.ts}-${Math.random().toString(36).slice(2, 6)}`;
        setFloatingReactions((prev) => [...prev.slice(-8), { id: rid, emoji: payload.emoji, name: sender }]);
        window.setTimeout(() => {
          setFloatingReactions((prev) => prev.filter((r) => r.id !== rid));
        }, 2200);
      }
    };
    window.addEventListener('ekoflow:huddle-event', onHuddleEvent);
    return () => window.removeEventListener('ekoflow:huddle-event', onHuddleEvent);
  }, [huddle?.id, sideTab, currentUserId, getUser]);

  // Auto scroll chat
  useEffect(() => {
    if (sideTab === 'chat' && open) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, sideTab, open]);

  // Attach reactive camera & screen streams to video elements
  useEffect(() => {
    const el = videoPreviewRef.current;
    if (!el) return;
    if (rtc.localVideoStream && rtc.hasRealCam) {
      el.srcObject = rtc.localVideoStream;
      el.play().catch(() => {
        /* Bỏ qua chặn autoplay video preview */
      });
    } else {
      el.srcObject = null;
    }
  }, [rtc.localVideoStream, rtc.hasRealCam, rtc.camOn, open]);

  useEffect(() => {
    const el = screenPreviewRef.current;
    if (!el) return;
    if (rtc.localScreenStream && rtc.hasRealScreen) {
      el.srcObject = rtc.localScreenStream;
      el.play().catch(() => {
        /* Bỏ qua chặn autoplay screen preview */
      });
    } else {
      el.srcObject = null;
    }
  }, [rtc.localScreenStream, rtc.hasRealScreen, rtc.screenOn, open]);

  async function handleShareScreenClick() {
    if (rtc.screenOn) {
      rtc.stopScreenShare();
      return;
    }
    if (window.ekoflowDesktop?.getScreenSources) {
      setScreenPickerOpen(true);
      setLoadingSources(true);
      try {
        const list = await window.ekoflowDesktop.getScreenSources();
        setScreenSources(list || []);
      } catch {
        setScreenSources([]);
      } finally {
        setLoadingSources(false);
      }
    } else {
      await rtc.startScreenShare();
    }
  }

  // Debounced auto-save for Notes
  useEffect(() => {
    if (!huddle?.id || !open || !notesDirtyRef.current) return;
    const timer = window.setTimeout(async () => {
      try {
        setNotesSaving(true);
        await api.saveHuddleNotes(huddle.id, notesDraft);
        notesDirtyRef.current = false;
        setNotesSavedAt(formatTime(new Date()));
      } catch (err: unknown) {
        showNotice(err instanceof Error ? err.message : t('modal.autoSaveNotesFailed'));
      } finally {
        setNotesSaving(false);
      }
    }, 900);
    return () => clearTimeout(timer);
  }, [notesDraft, huddle?.id, open]);

  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const secs = String(elapsedSec % 60).padStart(2, '0');
  const durationText = `${mins}:${secs}`;

  const recMins = String(Math.floor(rtc.recordingSec / 60)).padStart(2, '0');
  const recSecs = String(rtc.recordingSec % 60).padStart(2, '0');

  const toggleHand = async () => {
    if (!huddle) return;
    const next = !handRaised;
    setHandRaised(next);
    api.patchHuddleState(huddle.id, { handRaised: next }).catch((err: unknown) => {
      setHandRaised(!next);
      showNotice(err instanceof Error ? err.message : t('modal.handRaiseFailed'));
    });
  };

  const triggerReaction = async (emoji: string) => {
    if (!huddle) return;
    setReactionOpen(false);
    const me = getUser(currentUserId)?.name || t('modal.youFallback');
    const rid = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setFloatingReactions((prev) => [...prev.slice(-8), { id: rid, emoji, name: me }]);
    window.setTimeout(() => {
      setFloatingReactions((prev) => prev.filter((r) => r.id !== rid));
    }, 2200);
    api.sendHuddleReaction(huddle.id, emoji).catch((err: unknown) => {
      setFloatingReactions((prev) => prev.filter((r) => r.id !== rid));
      showNotice(err instanceof Error ? err.message : t('modal.reactionFailed'));
    });
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!huddle || !chatDraft.trim() || sendingChat) return;
    const txt = chatDraft.trim();
    setChatDraft('');
    setSendingChat(true);
    try {
      const msg = await api.sendHuddleMessage(huddle.id, txt, 'text');
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    } catch (err: any) {
      setChatDraft(txt);
      showNotice(err?.message || t('modal.sendChatFailed'));
    } finally {
      setSendingChat(false);
    }
  };

  const appendToNotes = async (line: string) => {
    if (!huddle) return;
    const next = notesDraft.trimEnd() ? `${notesDraft.trimEnd()}\n${line}` : line;
    setNotesDraft(next);
    notesDirtyRef.current = false;
    setNotesSaving(true);
    try {
      await api.saveHuddleNotes(huddle.id, next);
      setNotesSavedAt(formatTime(new Date()));
      showNotice(t('modal.appendedToNotes'));
    } finally {
      setNotesSaving(false);
    }
  };

  const saveNotesNow = async () => {
    if (!huddle) return;
    setNotesSaving(true);
    notesDirtyRef.current = false;
    try {
      await api.saveHuddleNotes(huddle.id, notesDraft);
      setNotesSavedAt(formatTime(new Date()));
      showNotice(t('modal.savedToDocs'));
    } catch (err: any) {
      showNotice(err?.message || t('modal.saveNotesFailed'));
    } finally {
      setNotesSaving(false);
    }
  };

  const createTaskFromText = async (taskTitle: string) => {
    const clean = taskTitle.trim();
    if (!clean) return;
    try {
      await api.createTask({
        title: clean.slice(0, 140),
        description: t('modal.taskFromMeetingDesc', { title: huddle?.title || '' }),
        assignee_id: currentUserId || null,
        due_date: vnTodayIso(0),
        priority: 'medium',
        status: 'todo',
        tags: [t('modal.taskTagMeeting')],
      });
      setQuickTaskTitle('');
      showNotice(t('modal.taskCreated', { title: clean.slice(0, 40) }));
    } catch (err: any) {
      showNotice(err?.message || t('modal.taskCreateFailed'));
    }
  };

  const invitableUsers = useMemo(() => {
    if (!huddle) return [];
    const q = inviteQuery.trim().toLowerCase();
    return users.filter(
      (u) =>
        u.id !== 'u-ekobot' &&
        !huddle.participants.includes(u.id) &&
        (!q || u.name.toLowerCase().includes(q) || (u.department || '').toLowerCase().includes(q)),
    );
  }, [users, huddle, inviteQuery]);

  if (!open || !huddle) return null;

  const participantIds = huddle.participants.length > 0 ? huddle.participants : [currentUserId];
  const gridColsClass =
    participantIds.length <= 1
      ? 'grid-cols-1 max-w-2xl mx-auto'
      : participantIds.length === 2
      ? 'grid-cols-1 sm:grid-cols-2 max-w-4xl mx-auto'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';

  const sidePanelContent = (
    <div className="h-full flex flex-col bg-[#0D1E4B] border-l border-[#DBE7FF]/12 text-[#F5F8FE]">
      {/* Side Panel Tabs */}
      <div className="p-2 border-b border-[#DBE7FF]/12 flex items-center gap-1 shrink-0">
        <button
          type="button"
          data-testid="call-tab-chat"
          onClick={() => {
            setSideTab('chat');
            setUnreadChat(0);
          }}
          className={`flex-1 py-2 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
            sideTab === 'chat' ? 'bg-[#0052FF] text-white' : 'text-[#DBE7FF]/75 hover:bg-white/10 hover:text-white'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>{t('modal.tabs.chat')}</span>
          {unreadChat > 0 && sideTab !== 'chat' && (
            <span className="px-1.5 py-0.2 rounded-full bg-[#D13438] text-white text-[10px] font-bold">
              {unreadChat}
            </span>
          )}
        </button>
        <button
          type="button"
          data-testid="call-tab-notes"
          onClick={() => setSideTab('notes')}
          className={`flex-1 py-2 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
            sideTab === 'notes' ? 'bg-[#0052FF] text-white' : 'text-[#DBE7FF]/75 hover:bg-white/10 hover:text-white'
          }`}
        >
          <NotebookPen className="w-3.5 h-3.5" />
          <span>{t('modal.tabs.notes')}</span>
        </button>
        <button
          type="button"
          data-testid="call-tab-members"
          onClick={() => setSideTab('members')}
          className={`flex-1 py-2 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
            sideTab === 'members' ? 'bg-[#0052FF] text-white' : 'text-[#DBE7FF]/75 hover:bg-white/10 hover:text-white'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>{t('modal.tabs.members')}</span>
        </button>
      </div>

      {/* Tab: In-Call Chat */}
      {sideTab === 'chat' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {messages.length === 0 ? (
              <div className="text-center py-10 px-4 space-y-2 text-[#DBE7FF]/60 text-xs">
                <MessageSquare className="w-7 h-7 mx-auto opacity-55" />
                <div>{t('modal.chat.emptyTitle')}</div>
                <div className="text-[11px] text-[#DBE7FF]/45">
                  {t('modal.chat.emptyDesc')}
                </div>
              </div>
            ) : (
              messages.map((m) => {
                const sender = getUser(m.user_id);
                const isMe = m.user_id === currentUserId;
                return (
                  <div
                    key={m.id}
                    className="group rounded-xl p-2.5 bg-[#112354] border border-[#DBE7FF]/12 hover:border-[#80A8FF]/45 space-y-1.5 transition"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-white truncate">
                        {sender?.name || t('modal.memberFallback')} {isMe && <span className="text-[#B2CBFF] font-normal">{t('modal.youTag')}</span>}
                      </span>
                      <span className="text-[10px] text-[#B2CBFF]/70 shrink-0 font-num">{formatTimeShort(m.created_at)}</span>
                    </div>
                    <div className="text-xs text-[#F5F8FE] leading-relaxed break-words whitespace-pre-wrap">{m.content}</div>
                    <div className="flex items-center gap-1.5 pt-0.5 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition">
                      <button
                        type="button"
                        onClick={() => appendToNotes(`- ${sender?.name || t('modal.memberFallback')}: ${m.content}`)}
                        className="px-2 py-0.5 rounded bg-white/10 hover:bg-[#0052FF] text-[10px] font-semibold text-white cursor-pointer flex items-center gap-1 transition"
                      >
                        <Plus className="w-3 h-3" /> {t('modal.chat.addToNotes')}
                      </button>
                      <button
                        type="button"
                        onClick={() => createTaskFromText(m.content)}
                        className="px-2 py-0.5 rounded bg-white/10 hover:bg-[#0F9D76] text-[10px] font-semibold text-white cursor-pointer flex items-center gap-1 transition"
                      >
                        <CheckSquare className="w-3 h-3" /> {t('modal.chat.createTask')}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={chatEndRef} />
          </div>

          <form onSubmit={handleSendChat} className="p-2.5 border-t border-[#DBE7FF]/12 flex items-center gap-1.5 shrink-0">
            <input
              data-testid="call-chat-input"
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              placeholder={t('modal.chat.placeholder')}
              className="flex-1 min-w-0 rounded-xl bg-[#162B63] border border-[#DBE7FF]/18 px-3 py-2 text-xs text-white placeholder-[#B2CBFF]/50 focus:outline-none focus:border-[#407DFF]"
            />
            <button
              type="submit"
              data-testid="call-chat-send"
              disabled={!chatDraft.trim() || sendingChat}
              className="p-2 rounded-xl bg-[#0052FF] text-white disabled:opacity-40 cursor-pointer hover:bg-[#0345D6] transition shrink-0"
              title={t('modal.chat.sendTitle')}
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {/* Tab: Collaborative Call Notes synced to EkoDocs */}
      {sideTab === 'notes' && (
        <div className="flex-1 flex flex-col min-h-0 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-[#DBE7FF]/75">
            <span>{t('modal.notes.autoSync')}</span>
            <span>{notesSaving ? t('modal.notes.saving') : notesSavedAt ? t('modal.notes.savedAt', { time: notesSavedAt }) : t('modal.notes.ready')}</span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              { label: t('modal.notes.chipTopic'), line: '- ' },
              { label: t('modal.notes.chipDecision'), line: `${t('modal.notes.decisionHeading')}\n- ` },
              { label: t('modal.notes.chipTodo'), line: '- [ ] ' },
            ].map((chip, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  const next = notesDraft.trimEnd() ? `${notesDraft.trimEnd()}\n${chip.line}` : chip.line;
                  setNotesDraft(next);
                  notesDirtyRef.current = true;
                }}
                className="px-2 py-1 rounded-lg bg-[#162B63] hover:bg-[#1D3678] text-[11px] font-semibold text-[#F5F8FE] cursor-pointer transition"
              >
                {chip.label}
              </button>
            ))}
          </div>

          <textarea
            data-testid="call-notes-textarea"
            value={notesDraft}
            onChange={(e) => {
              setNotesDraft(e.target.value);
              notesDirtyRef.current = true;
            }}
            placeholder={t('modal.notes.placeholder')}
            className="flex-1 w-full rounded-xl bg-[#112354] border border-[#DBE7FF]/18 p-3 text-xs text-white placeholder-[#B2CBFF]/45 focus:outline-none focus:border-[#407DFF] resize-none leading-relaxed font-mono"
          />

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="call-notes-save-btn"
              onClick={saveNotesNow}
              disabled={notesSaving}
              className="py-2 px-2.5 rounded-xl bg-[#0052FF] hover:bg-[#0345D6] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
            >
              <Check className="w-3.5 h-3.5" /> {t('modal.notes.saveToDocs')}
            </button>
            <button
              type="button"
              data-testid="call-notes-open-docs-btn"
              onClick={() => {
                saveNotesNow();
                onMinimize();
                onOpenDocs();
              }}
              className="py-2 px-2.5 rounded-xl bg-[#162B63] hover:bg-[#1D3678] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
            >
              <FileText className="w-3.5 h-3.5" /> {t('modal.notes.openDocs')}
            </button>
          </div>

          {/* Quick Inline Action Item to Tasks */}
          <div className="pt-2 border-t border-[#DBE7FF]/12 space-y-1.5">
            <div className="text-[11px] font-semibold text-[#DBE7FF]/80">{t('modal.notes.quickTaskHeading')}</div>
            <div className="flex items-center gap-1.5">
              <input
                value={quickTaskTitle}
                onChange={(e) => setQuickTaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    createTaskFromText(quickTaskTitle);
                  }
                }}
                placeholder={t('modal.notes.quickTaskPlaceholder')}
                className="flex-1 min-w-0 rounded-lg bg-[#162B63] border border-[#DBE7FF]/18 px-2.5 py-1.5 text-xs text-white placeholder-[#B2CBFF]/45 focus:outline-none focus:border-[#0F9D76]"
              />
              <button
                type="button"
                onClick={() => createTaskFromText(quickTaskTitle)}
                className="px-2.5 py-1.5 rounded-lg bg-[#0F9D76] text-white text-xs font-bold cursor-pointer hover:opacity-90"
              >
                {t('modal.notes.quickTaskCreate')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Participants & Invite */}
      {sideTab === 'members' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          <div className="space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#B2CBFF]/70">
              {t('modal.members.inRoom', { count: participantIds.length })}
            </div>
            {participantIds.map((uid) => {
              const u = getUser(uid);
              const st = huddle.participant_states?.[uid] || {};
              const isMe = uid === currentUserId;
              const isMuted = isMe ? rtc.muted : Boolean(st.muted);
              const isCam = isMe ? rtc.camOn : Boolean(st.camOn);
              const isHand = isMe ? handRaised : Boolean(st.handRaised);
              return (
                <div
                  key={uid}
                  className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[#112354] border border-[#DBE7FF]/12"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0"
                      style={{ background: u?.avatar_color || '#0052FF' }}
                    >
                      {u?.avatar_initials || 'EK'}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate">
                        {u?.name || uid} {isMe && <span className="text-[#B2CBFF] font-normal">{t('modal.youTag')}</span>}
                      </div>
                      <div className="text-[10px] text-[#B2CBFF]/65 truncate">{u?.role || t('modal.memberFallback')}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isHand && <span className="text-xs" title={t('modal.members.handRaisedTitle')}>✋</span>}
                    {isCam ? <Video className="w-3.5 h-3.5 text-[#34D399]" /> : <VideoOff className="w-3.5 h-3.5 text-[#B2CBFF]/40" />}
                    {isMuted ? <MicOff className="w-3.5 h-3.5 text-[#F87171]" /> : <Mic className="w-3.5 h-3.5 text-[#34D399]" />}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="space-y-2 pt-2 border-t border-[#DBE7FF]/12">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#B2CBFF]/70">{t('modal.members.inviteHeading')}</div>
            <input
              value={inviteQuery}
              onChange={(e) => setInviteQuery(e.target.value)}
              placeholder={t('modal.members.invitePlaceholder')}
              className="w-full rounded-xl bg-[#162B63] border border-[#DBE7FF]/18 px-3 py-1.5 text-xs text-white placeholder-[#B2CBFF]/45 focus:outline-none focus:border-[#407DFF]"
            />
            <div className="space-y-1.5">
              {invitableUsers.slice(0, 8).map((u) => {
                const alreadyInvited = invitedIds.includes(u.id);
                return (
                  <div
                    key={u.id}
                    className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[#112354] hover:bg-[#162B63] transition"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0"
                        style={{ background: u.avatar_color || '#0052FF' }}
                      >
                        {u.avatar_initials}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{u.name}</div>
                        <div className="text-[10px] text-[#B2CBFF]/60 truncate">{u.department || u.role}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={alreadyInvited}
                      onClick={async () => {
                        await api.inviteToHuddle(huddle.id, [u.id]);
                        setInvitedIds((prev) => [...prev, u.id]);
                        showNotice(t('modal.members.invitedNotice', { name: u.name }));
                      }}
                      className={`px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition ${
                        alreadyInvited
                          ? 'bg-[#0F9D76]/25 text-[#34D399]'
                          : 'bg-[#0052FF] text-white hover:bg-[#0345D6]'
                      }`}
                    >
                      <UserPlus className="w-3 h-3" /> {alreadyInvited ? t('modal.members.invited') : t('modal.members.invite')}
                    </button>
                  </div>
                );
              })}
              {invitableUsers.length === 0 && (
                <div className="text-[11px] text-[#B2CBFF]/55 py-2 text-center">{t('modal.members.noInvitable')}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={EKO_SPRING}
      data-testid="call-room-modal"
      className="fixed inset-0 z-[70] bg-[#07143D] text-[#F5F8FE] flex flex-col overflow-hidden"
    >
      {/* Top Bar */}
      <header className="h-14 px-4 border-b border-[#DBE7FF]/12 flex items-center justify-between gap-3 shrink-0 bg-[#0B1F5C] z-30">
        <div className="flex items-center gap-3 min-w-0">
          <img src="/brand/ekotech-mark-white.svg" alt="EkoTech" className="w-5 h-5 shrink-0 hidden sm:block" />
          <span className="w-2.5 h-2.5 rounded-full bg-[#10B981] animate-pulse shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-extrabold truncate text-white">{huddle.title}</h2>
              <span className="px-2 py-0.5 rounded-full bg-white/12 text-[11px] font-num text-[#DBE7FF] shrink-0">
                {durationText}
              </span>
              <span
                data-testid="call-remaining-timer"
                className={`px-2 py-0.5 rounded-full text-[11px] font-num font-semibold shrink-0 ${
                  remainingSec <= 300
                    ? 'bg-[#D13438]/90 text-white animate-pulse'
                    : remainingSec <= 600
                      ? 'bg-[#D97706]/85 text-white'
                      : 'bg-white/10 text-[#B2CBFF]'
                }`}
                title={t('timeLimitTitle', { minutes: Number(huddle?.max_duration_minutes || 45) })}
              >
                {t('timeLeft', {
                  time: `${String(Math.floor(remainingSec / 60)).padStart(2, '0')}:${String(remainingSec % 60).padStart(2, '0')}`,
                })}
              </span>
              {rtc.isRecording && (
                <span className="px-2 py-0.5 rounded-full bg-[#D13438] text-white text-[10.5px] font-num font-bold flex items-center gap-1 shrink-0 animate-pulse">
                  REC {recMins}:{recSecs}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[#DBE7FF]/75">
              <button
                type="button"
                data-testid="call-copy-code-btn"
                onClick={() => {
                  if (huddle.meeting_code) {
                    if (!navigator.clipboard?.writeText) {
                      showNotice(t('modal.header.clipboardUnsupported'));
                      return;
                    }
                    navigator.clipboard
                      .writeText(huddle.meeting_code)
                      .then(() => {
                        setCopiedCode(true);
                        window.setTimeout(() => setCopiedCode(false), 1800);
                      })
                      .catch((err: unknown) => {
                        showNotice(err instanceof Error ? err.message : t('modal.header.copyFailed'));
                      });
                  }
                }}
                className="flex items-center gap-1 hover:text-white cursor-pointer"
                title={t('modal.header.copyTitle')}
              >
                <Copy className="w-3 h-3" />
                <span className="font-num">{t('modal.header.roomCode', { code: huddle.meeting_code || huddle.id })}</span>
                {copiedCode && <span className="text-[#34D399] font-semibold">{t('modal.header.copied')}</span>}
              </button>
              <span data-testid="call-participant-cap" className="font-num">
                {t('modal.header.participantCap', { current: participantIds.length, max: huddle.max_participants || 5 })}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {notice && (
            <span className="hidden md:inline-flex px-3 py-1 rounded-full bg-[#162B63] border border-[#80A8FF]/35 text-[11px] font-semibold text-[#F5F8FE]">
              {notice}
            </span>
          )}
          <button
            type="button"
            onClick={() => setMobilePanelOpen((v) => !v)}
            className="lg:hidden px-2.5 py-1.5 rounded-xl bg-white/12 hover:bg-white/20 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" /> {t('modal.header.chatAndNotes')}
          </button>
          <button
            type="button"
            data-testid="call-minimize-btn"
            onClick={onMinimize}
            className="px-3 py-1.5 rounded-xl bg-white/12 hover:bg-white/20 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer transition"
            title={t('modal.header.minimizeTitle')}
          >
            <Minimize2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('modal.header.minimize')}</span>
          </button>
        </div>
      </header>

      {/* Main Content: Stage + Side Panel */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative bg-[#08153E]">
        {/* Video Stage */}
        <div className="flex-1 min-w-0 p-4 sm:p-6 flex flex-col justify-center gap-4 overflow-y-auto relative">
          {rtc.lastError && (
            <div
              data-testid="call-hardware-error-banner"
              className="rounded-xl border border-[#F59E0B]/40 bg-[#112354] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-white"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span className="truncate">{rtc.lastError}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => rtc.requestHardwarePermissions()}
                  className="px-2.5 py-1 rounded-lg bg-[#0052FF] hover:bg-[#0345D6] text-[11px] font-bold cursor-pointer"
                >
                  {t('modal.stage.retryHardware')}
                </button>
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('ekoflow:open-permissions'))}
                  className="px-2.5 py-1 rounded-lg bg-white/12 hover:bg-white/20 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" /> {t('modal.stage.permissionSettings')}
                </button>
                <button
                  type="button"
                  onClick={rtc.clearError}
                  className="p-1 rounded-lg hover:bg-white/10 text-[#DBE7FF] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {rtc.screenOn && (
            <div className="rounded-2xl border border-[#407DFF]/50 bg-[#0D1E4B] overflow-hidden max-h-[340px] flex flex-col">
              <div className="px-3 py-1.5 bg-[#0052FF]/25 text-[11px] font-bold flex items-center justify-between text-white">
                <span>{t('modal.stage.sharingScreen')}</span>
                <button type="button" onClick={rtc.toggleScreen} className="text-[#DBE7FF] hover:text-white cursor-pointer">
                  {t('modal.stage.stopSharing')}
                </button>
              </div>
              {rtc.hasRealScreen ? (
                <video ref={screenPreviewRef} autoPlay playsInline muted className="w-full h-64 object-contain bg-[#07143D]" />
              ) : (
                <div className="h-44 flex items-center justify-center text-xs text-[#DBE7FF]/75">
                  {t('modal.stage.screenActiveFallback')}
                </div>
              )}
            </div>
          )}

          <div className={`grid gap-3 sm:gap-4 w-full ${gridColsClass}`}>
            {participantIds.map((uid) => {
              const u = getUser(uid);
              const isMe = uid === currentUserId;
              const remotePeer = !isMe ? rtc.remoteStreams.find((r) => r.userId === uid) : undefined;
              const st = huddle.participant_states?.[uid] || {};
              const tileMuted = isMe ? rtc.muted : remotePeer?.muted ?? Boolean(st.muted);
              const tileCam = isMe ? rtc.camOn : remotePeer?.camOn ?? Boolean(st.camOn);
              const tileHand = isMe ? handRaised : Boolean(st.handRaised);
              const showLiveVideo = isMe && tileCam && rtc.hasRealCam;
              const speaking = isMe && !tileMuted && rtc.audioLevel > 12;

              return (
                <div
                  key={uid}
                  className={`relative rounded-2xl border overflow-hidden aspect-video flex flex-col items-center justify-center p-4 transition ${
                    speaking
                      ? 'border-[#10B981] shadow-[0_0_0_2px_rgba(16,185,129,0.35)]'
                      : !tileMuted
                      ? 'border-[#407DFF]/45'
                      : 'border-[#DBE7FF]/12'
                  }`}
                  style={{
                    background: 'linear-gradient(155deg, #112354 0%, #091638 100%)',
                  }}
                >
                  {showLiveVideo ? (
                    <video
                      ref={videoPreviewRef}
                      autoPlay
                      playsInline
                      muted
                      className="absolute inset-0 w-full h-full object-cover scale-x-[-1]"
                    />
                  ) : remotePeer ? (
                    <RemoteStreamVideo stream={remotePeer.stream} speakerId={rtc.selectedSpeakerId} />
                  ) : null}

                  {!showLiveVideo && !(remotePeer && remotePeer.stream.getVideoTracks().some((t) => t.enabled)) && (
                    <div className="flex flex-col items-center gap-2.5 z-10">
                      <div className="relative">
                        <div
                          className={`w-16 h-16 sm:w-20 sm:h-20 rounded-full flex items-center justify-center text-xl font-extrabold text-white shadow-lg transition-transform ${
                            speaking ? 'ring-4 ring-[#10B981]/50 scale-105' : !tileMuted ? 'ring-2 ring-[#407DFF]/50' : ''
                          }`}
                          style={{ background: u?.avatar_color || '#0052FF' }}
                        >
                          {u?.avatar_initials || 'EK'}
                        </div>
                        {tileCam && (
                          <span className="absolute -bottom-1 -right-1 px-1.5 py-0.5 rounded-full bg-[#0052FF] text-white text-[9px] font-bold">
                            CAM
                          </span>
                        )}
                      </div>
                      <div className="text-center">
                        <div className="text-xs sm:text-sm font-bold text-white">
                          {u?.name || uid} {isMe && <span className="text-[#DBE7FF]/70 font-normal">{t('modal.youTag')}</span>}
                        </div>
                        <div className="text-[11px] text-[#B2CBFF]/75">{u?.role || t('modal.memberFallback')}</div>
                      </div>
                    </div>
                  )}

                  {tileHand && (
                    <div className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-amber-400 text-[#0B1F5C] text-[11px] font-bold shadow z-10">
                      {t('modal.stage.handRaisedBadge')}
                    </div>
                  )}

                  <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2 z-10">
                    <span className="px-2 py-0.5 rounded-lg bg-[#07143D]/80 border border-[#DBE7FF]/15 text-[11px] font-semibold text-white truncate">
                      {u?.name || uid}
                    </span>
                    <span
                      className={`p-1.5 rounded-full ${
                        tileMuted ? 'bg-[#D13438] text-white' : 'bg-[#07143D]/80 text-[#34D399]'
                      }`}
                    >
                      {tileMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Floating live emoji reactions */}
          <div className="pointer-events-none fixed bottom-24 left-8 flex flex-col gap-1.5 z-20">
            <AnimatePresence>
              {floatingReactions.map((r) => (
                <motion.div
                  key={r.id}
                  initial={{ opacity: 0, y: 16, scale: 0.85 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -14 }}
                  className="px-3 py-1.5 rounded-full bg-[#112354]/90 border border-[#DBE7FF]/25 text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg"
                >
                  <span className="text-base">{r.emoji}</span>
                  <span>{r.name}</span>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>

        {/* Desktop Side Panel */}
        <aside className="hidden lg:block w-[360px] shrink-0 h-full">{sidePanelContent}</aside>

        {/* Mobile / Narrow Drawer Side Panel (contained inside stage so header & footer stay accessible) */}
        {mobilePanelOpen && (
          <div className="lg:hidden absolute inset-0 z-20 bg-[#07143D]/70 flex justify-end" onClick={() => setMobilePanelOpen(false)}>
            <div
              className="w-full max-w-sm h-full flex flex-col bg-[#0D1E4B] border-l border-[#DBE7FF]/15 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-10 px-3 border-b border-[#DBE7FF]/12 bg-[#0B1F5C] flex items-center justify-between shrink-0">
                <span className="text-xs font-bold text-white">{t('modal.drawer.title')}</span>
                <button
                  type="button"
                  data-testid="call-drawer-close-btn"
                  onClick={() => setMobilePanelOpen(false)}
                  className="p-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-white cursor-pointer"
                  aria-label={t('modal.drawer.closeLabel')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">{sidePanelContent}</div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Control Dock */}
      <footer className="min-h-[64px] py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] px-3 sm:px-6 border-t border-[#DBE7FF]/12 bg-[#0B1F5C] flex items-center justify-between gap-2 shrink-0 z-30 relative">
        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            data-testid="call-toggle-mic"
            onClick={rtc.toggleMic}
            className={`min-h-[40px] min-w-[40px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
              rtc.muted ? 'bg-[#D13438] text-white' : 'bg-white/12 hover:bg-white/20 text-white'
            }`}
          >
            {rtc.muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span className="hidden sm:inline">{rtc.muted ? t('modal.controls.unmuteMic') : t('modal.controls.muteMic')}</span>
            {!rtc.muted && rtc.hasRealMic && (
              <span className="w-5 h-1.5 rounded-full bg-white/20 overflow-hidden hidden sm:inline-block">
                <span
                  className="block h-full bg-[#34D399] transition-all duration-75"
                  style={{ width: `${Math.max(12, rtc.audioLevel)}%` }}
                />
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="call-toggle-cam"
            onClick={rtc.toggleCam}
            className={`min-h-[40px] min-w-[40px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
              rtc.camOn ? 'bg-[#0052FF] text-white' : 'bg-white/12 hover:bg-white/20 text-white'
            }`}
          >
            {rtc.camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
            <span className="hidden sm:inline">{rtc.camOn ? t('modal.controls.camOff') : t('modal.controls.camOn')}</span>
          </button>

          {rtc.camOn && rtc.cameras.length > 1 && (
            <button
              type="button"
              data-testid="call-switch-cam"
              onClick={() => {
                const idx = rtc.cameras.findIndex((c) => c.deviceId === rtc.selectedCamId);
                const next = rtc.cameras[(idx + 1) % rtc.cameras.length];
                if (next?.deviceId) rtc.selectCamera(next.deviceId);
              }}
              className="sm:hidden min-h-[40px] min-w-[40px] px-2.5 py-2 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-semibold flex items-center justify-center cursor-pointer transition"
              title={t('modal.controls.switchCamTitle')}
              aria-label={t('modal.controls.switchCamLabel')}
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            data-testid="call-toggle-screen"
            onClick={handleShareScreenClick}
            className={`hidden sm:flex px-3 py-2 rounded-xl text-xs font-semibold items-center gap-1.5 cursor-pointer transition ${
              rtc.screenOn ? 'bg-[#0F9D76] text-white' : 'bg-white/12 hover:bg-white/20 text-white'
            }`}
          >
            <MonitorUp className="w-4 h-4" />
            <span>{rtc.screenOn ? t('modal.controls.stopShare') : t('modal.controls.share')}</span>
          </button>

          {/* Hardware Device Selector */}
          <div className="relative">
            <button
              type="button"
              data-testid="call-device-btn"
              onClick={() => {
                rtc.refreshDevices();
                setDeviceMenuOpen((v) => !v);
              }}
              className={`px-2.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                deviceMenuOpen ? 'bg-[#0052FF] text-white' : 'bg-white/12 hover:bg-white/20 text-white'
              }`}
              title={t('modal.controls.devicesTitle')}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden md:inline">{t('modal.controls.devices')}</span>
            </button>

            {deviceMenuOpen && (
              <div
                data-testid="call-device-popover"
                className="fixed inset-x-3 bottom-20 sm:absolute sm:inset-x-auto sm:bottom-13 sm:left-0 w-auto sm:w-72 rounded-2xl bg-[#0D1E4B] border border-[#DBE7FF]/20 p-3.5 shadow-2xl space-y-3 text-xs z-40"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">{t('modal.devices.heading')}</span>
                  <button
                    type="button"
                    onClick={() => rtc.refreshDevices()}
                    className="p-1 rounded-lg hover:bg-white/10 text-[#DBE7FF] cursor-pointer"
                    title={t('modal.devices.rescanTitle')}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-[#B2CBFF]">{t('modal.devices.cameraLabel')}</label>
                  <select
                    value={rtc.selectedCamId}
                    onChange={(e) => rtc.selectCamera(e.target.value)}
                    className="w-full rounded-xl bg-[#162B63] border border-[#DBE7FF]/18 px-2.5 py-1.5 text-xs text-white"
                  >
                    {rtc.cameras.length === 0 ? (
                      <option value="">{t('modal.devices.noCamera')}</option>
                    ) : (
                      rtc.cameras.map((c) => (
                        <option key={c.deviceId} value={c.deviceId}>
                          {c.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-[#B2CBFF]">{t('modal.devices.micLabel')}</label>
                  <select
                    value={rtc.selectedMicId}
                    onChange={(e) => rtc.selectMicrophone(e.target.value)}
                    className="w-full rounded-xl bg-[#162B63] border border-[#DBE7FF]/18 px-2.5 py-1.5 text-xs text-white"
                  >
                    {rtc.microphones.length === 0 ? (
                      <option value="">{t('modal.devices.noMic')}</option>
                    ) : (
                      rtc.microphones.map((m) => (
                        <option key={m.deviceId} value={m.deviceId}>
                          {m.label}
                        </option>
                      ))
                    )}
                  </select>
                  {/* Live Mic Meter Bar */}
                  <div className="h-1.5 rounded-full bg-[#162B63] overflow-hidden mt-1">
                    <div
                      className="h-full bg-[#10B981] transition-all duration-75"
                      style={{ width: `${rtc.muted ? 0 : Math.max(4, rtc.audioLevel)}%` }}
                    />
                  </div>
                </div>

                {rtc.speakers.length > 0 && (
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-[#B2CBFF]">{t('modal.devices.speakerLabel')}</label>
                    <select
                      value={rtc.selectedSpeakerId}
                      onChange={(e) => rtc.setSelectedSpeakerId(e.target.value)}
                      className="w-full rounded-xl bg-[#162B63] border border-[#DBE7FF]/18 px-2.5 py-1.5 text-xs text-white"
                    >
                      {rtc.speakers.map((s) => (
                        <option key={s.deviceId} value={s.deviceId}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            data-testid="call-record-btn"
            onClick={() => (rtc.isRecording ? rtc.stopRecording() : rtc.startRecording())}
            className={`hidden sm:flex px-3 py-2 rounded-xl text-xs font-semibold items-center gap-1.5 cursor-pointer transition ${
              rtc.isRecording ? 'bg-[#D13438] text-white' : 'bg-white/12 hover:bg-white/20 text-white'
            }`}
            title={rtc.isRecording ? t('modal.controls.stopRecordingTitle') : t('modal.controls.startRecordingTitle')}
          >
            <Disc className="w-4 h-4" />
            <span className="hidden md:inline">{rtc.isRecording ? t('modal.controls.stopRecording') : t('modal.controls.startRecording')}</span>
          </button>

          <button
            type="button"
            data-testid="call-toggle-hand"
            onClick={toggleHand}
            className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
              handRaised ? 'bg-amber-400 text-[#0B1F5C]' : 'bg-white/12 hover:bg-white/20 text-white'
            }`}
          >
            <Hand className="w-4 h-4" />
            <span className="hidden md:inline">{handRaised ? t('modal.controls.lowerHand') : t('modal.controls.raiseHand')}</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setReactionOpen((v) => !v)}
              className="px-2.5 py-2 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
              title={t('modal.controls.reactionsTitle')}
            >
              <Smile className="w-4 h-4" />
            </button>
            {reactionOpen && (
              <div className="absolute bottom-12 left-0 p-1.5 rounded-2xl bg-[#112354] border border-[#DBE7FF]/20 shadow-xl flex items-center gap-1 z-40">
                {REACTION_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => triggerReaction(em)}
                    className="w-8 h-8 rounded-xl hover:bg-white/15 text-lg flex items-center justify-center cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={async () => {
              rtc.cleanupAllMedia();
              await onLeave(huddle.id);
            }}
            data-testid="call-leave-btn"
            className="px-3 py-2 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-bold cursor-pointer transition"
          >
            {t('modal.controls.leave')}
          </button>
          <button
            type="button"
            onClick={async () => {
              rtc.cleanupAllMedia();
              await onEnd(huddle.id, durationText);
            }}
            data-testid="call-end-btn"
            className="px-3.5 py-2 rounded-xl bg-[#D13438] hover:opacity-90 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
          >
            <PhoneOff className="w-4 h-4" />
            <span>{t('modal.controls.end')}</span>
          </button>
        </div>
      </footer>

      {/* Electron Screen / Window Source Picker Modal */}
      {screenPickerOpen && (
        <div
          className="fixed inset-0 z-[70] bg-[#07143D]/80 flex items-center justify-center p-4"
          onClick={() => setScreenPickerOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl bg-[#0D1E4B] border border-[#DBE7FF]/20 shadow-2xl overflow-hidden text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#DBE7FF]/12 flex items-center justify-between gap-3">
              <div className="font-bold text-sm flex items-center gap-2">
                <MonitorUp className="w-4 h-4 text-[#407DFF]" />
                {t('screenPickerTitle')}
              </div>
              <div className="flex items-center gap-3">
                {window.ekoflowDesktop?.platform === 'win32' && (
                  <label className="flex items-center gap-1.5 text-[11px] text-[#B2CBFF] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={shareSystemAudio}
                      onChange={(e) => setShareSystemAudio(e.target.checked)}
                      className="rounded border-[#DBE7FF]/30 bg-[#112354]"
                    />
                    <span>{t('shareSystemAudio')}</span>
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => setScreenPickerOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-[#DBE7FF] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 max-h-[60vh] overflow-y-auto">
              {loadingSources ? (
                <div className="py-10 text-center text-xs text-[#DBE7FF]/70">{t('screenPickerLoading')}</div>
              ) : screenSources.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#DBE7FF]/70 space-y-2">
                  <div>{t('screenPickerEmpty')}</div>
                  <button
                    type="button"
                    onClick={async () => {
                      setScreenPickerOpen(false);
                      await rtc.startScreenShare(undefined, { withAudio: shareSystemAudio });
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#0052FF] text-white font-semibold cursor-pointer"
                  >
                    {t('screenPickerPrimary')}
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {screenSources.map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      onClick={async () => {
                        setScreenPickerOpen(false);
                        await rtc.startScreenShare(src.id, { withAudio: shareSystemAudio });
                      }}
                      className="rounded-xl border border-[#DBE7FF]/18 bg-[#112354] hover:border-[#407DFF] p-2 text-left space-y-2 cursor-pointer transition"
                    >
                      {src.thumbnailDataUrl ? (
                        <img src={src.thumbnailDataUrl} alt={src.name} className="w-full h-24 object-cover rounded-lg bg-[#07143D]" />
                      ) : (
                        <div className="w-full h-24 rounded-lg bg-[#07143D] flex items-center justify-center">
                          <MonitorUp className="w-6 h-6 text-[#407DFF]" />
                        </div>
                      )}
                      <div className="text-[11px] font-semibold truncate">{src.name}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
};
