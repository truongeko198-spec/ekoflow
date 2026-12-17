import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Smile,
  AtSign,
  Scissors,
  PlusCircle,
  Maximize2,
  Minimize2,
  Send,
  ChevronDown,
  Bold,
  Strikethrough,
  Italic,
  Underline,
  ListOrdered,
  List,
  Quote,
  Link2,
  Braces,
  HardDrive,
  AlertTriangle,
  Clock,
  X,
  Languages,
  BellOff,
} from 'lucide-react';
import { api, formatTimeShort, getTomorrowVn9AmUtcIso, vnLocalToUtcIso } from '../../api';
import { VoiceRecorder } from '../VoiceRecorder';
import { EkoEmojiPicker } from './EkoEmojiPicker';
import { EkoPlusMenu } from './EkoPlusMenu';
import type { ScheduledMessage } from '../../types';

interface RichComposerBarProps {
  channelId: string;
  channelName: string;
  draft: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  isUrgent: boolean;
  onToggleUrgent: () => void;
  isSilent?: boolean;
  onToggleSilent?: () => void;
  onOpenCloudPicker: () => void;
  onSendMessage: (customText?: string) => Promise<void>;
  onSendSticker: (text: string, bg: string) => Promise<void>;
  onStageFiles: (files: FileList | File[]) => void;
  onTypingChange: (typing: boolean) => void;
  onShowNotice: (msg: string) => void;
  onOpenDocsPicker: () => void;
  onOpenEventModal: () => void;
  onOpenContactPicker: () => void;
  onOpenTaskSkill: () => void;
  onOpenShortcuts: () => void;
}

export const RichComposerBar: React.FC<RichComposerBarProps> = ({
  channelId,
  channelName,
  draft,
  setDraft,
  isUrgent,
  onToggleUrgent,
  isSilent = false,
  onToggleSilent,
  onOpenCloudPicker,
  onSendMessage,
  onSendSticker,
  onStageFiles,
  onTypingChange,
  onShowNotice,
  onOpenDocsPicker,
  onOpenEventModal,
  onOpenContactPicker,
  onOpenTaskSkill,
  onOpenShortcuts,
}) => {
  const { t } = useTranslation('chatExtra');
  const [showFormatBar, setShowFormatBar] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [postTitle, setPostTitle] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [customScheduleAt, setCustomScheduleAt] = useState('');
  const [scheduledList, setScheduledList] = useState<ScheduledMessage[]>([]);
  const [editingSchedId, setEditingSchedId] = useState<string | null>(null);
  const [editingSchedContent, setEditingSchedContent] = useState('');
  const [editingSchedAt, setEditingSchedAt] = useState('');
  const [scheduleBusy, setScheduleBusy] = useState(false);

  // Live Translate-as-you-type
  const [translateEnabled, setTranslateEnabled] = useState(false);
  const [targetLang, setTargetLang] = useState<'en' | 'vi' | 'zh'>('en');
  const [translatedPreview, setTranslatedPreview] = useState('');
  const [translateError, setTranslateError] = useState('');
  const [translateApprox, setTranslateApprox] = useState(false);

  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);

  const loadScheduled = async () => {
    if (!channelId) return;
    try {
      const rows = await api.getScheduledMessages(channelId);
      setScheduledList(rows || []);
    } catch (err) {
      setScheduledList([]);
      onShowNotice(err instanceof Error ? err.message : t('composer.errors.loadScheduled'));
    }
  };

  useEffect(() => {
    loadScheduled();
  }, [channelId]);

  useEffect(() => {
    if (!translateEnabled || !draft.trim()) {
      setTranslatedPreview('');
      setTranslateError('');
      setTranslateApprox(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.translateText(draft, targetLang);
        if (cancelled) return;
        setTranslatedPreview(res.translated || '');
        setTranslateApprox(res.source === 'dictionary');
        setTranslateError('');
      } catch (err) {
        if (cancelled) return;
        setTranslatedPreview('');
        setTranslateApprox(false);
        setTranslateError(err instanceof Error ? err.message : t('composer.errors.translateFailed'));
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [translateEnabled, draft, targetLang]);

  function applyFormat(prefix: string, suffix = '', fallback = t('composer.format.defaultContent')) {
    const el = inputRef.current;
    if (!el) {
      setDraft((d) => `${d}${prefix}${fallback}${suffix}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end) || fallback;
    const next = `${draft.slice(0, start)}${prefix}${selected}${suffix}${draft.slice(end)}`;
    setDraft(next);
    window.setTimeout(() => el.focus(), 10);
  }

  async function handleScreenCapture() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      onShowNotice(t('composer.errors.screenCaptureUnsupported'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const video = document.createElement('video');
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      stream.getTracks().forEach((t) => t.stop());
      canvas.toBlob((blob) => {
        if (blob) {
          onStageFiles([new File([blob], `screenshot-${Date.now()}.png`, { type: 'image/png' })]);
          onShowNotice(t('composer.notices.screenshotAttached'));
        }
      }, 'image/png');
    } catch {
      onShowNotice(t('composer.notices.screenshotCancelled'));
    }
  }

  async function handleSchedule(sendAtIso: string) {
    if (!draft.trim()) {
      onShowNotice(t('composer.errors.scheduleEmpty'));
      return;
    }
    const ms = new Date(sendAtIso).getTime();
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      onShowNotice(t('composer.errors.scheduleFuture'));
      return;
    }
    if (ms > Date.now() + 30 * 86400_000) {
      onShowNotice(t('composer.errors.scheduleMaxDays'));
      return;
    }
    setScheduleBusy(true);
    try {
      await api.createScheduledMessage(channelId, draft.trim(), new Date(ms).toISOString());
      setDraft('');
      setScheduleOpen(false);
      setCustomScheduleAt('');
      onShowNotice(t('composer.notices.scheduledAt', { time: formatTimeShort(sendAtIso) }));
      await loadScheduled();
    } catch (err) {
      onShowNotice(err instanceof Error ? err.message : t('composer.errors.scheduleFailed'));
    } finally {
      setScheduleBusy(false);
    }
  }

  async function handleSubmitForm(e?: React.FormEvent) {
    e?.preventDefault();
    if (expanded && postTitle.trim() && draft.trim()) {
      const combined = `**${postTitle.trim()}**\n${draft.trim()}`;
      setPostTitle('');
      setExpanded(false);
      await onSendMessage(combined);
      setDraft('');
      return;
    }
    await onSendMessage();
  }

  return (
    <div className="px-3 sm:px-4 py-2.5 shrink-0 space-y-1.5 relative">
      {/* Hidden File Pickers for ⊕ Menu */}
      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) onStageFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) onStageFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: '' } as any)}
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) onStageFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Translate-as-you-type Bar */}
      {translateEnabled && (
        <div
          data-testid="translate-bar"
          className="px-3 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Languages className="w-4 h-4 text-[#0052FF] shrink-0" />
            <button
              type="button"
              data-testid="translate-target"
              onClick={() => setTargetLang((l) => (l === 'en' ? 'zh' : l === 'zh' ? 'vi' : 'en'))}
              title={t('composer.translate.switchTargetTitle')}
              className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[#0052FF] font-bold shrink-0 cursor-pointer"
            >
              {targetLang === 'en' ? '→ EN' : targetLang === 'zh' ? '→ 中文' : '→ VI'}
            </button>
            {translateApprox && translatedPreview && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0"
                style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
                title={t('composer.translate.approxTitle')}
              >
                {t('composer.translate.approxBadge')}
              </span>
            )}
            <span
              data-testid="translate-preview"
              className="truncate font-medium"
              style={{ color: translateError ? 'var(--danger, #DC2626)' : 'var(--text-secondary)' }}
              title={translateError || translatedPreview || undefined}
            >
              {translateError || translatedPreview || t('composer.translate.placeholder')}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {translatedPreview && (
              <button
                type="button"
                onClick={() => setDraft(`${draft.trim()}\n🌐 ${translatedPreview}`)}
                className="px-2 py-1 rounded-lg bg-[#0052FF] text-white font-semibold cursor-pointer"
              >
                {t('composer.translate.sendBilingual')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setTranslateEnabled(false)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Pending Scheduled Messages Strip */}
      {scheduledList.length > 0 && (
        <div
          data-testid="scheduled-strip"
          className="px-3 py-1.5 rounded-xl border space-y-1.5 text-xs"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
        >
          {scheduledList.map((sc) =>
            editingSchedId === sc.id ? (
              <div key={sc.id} className="flex flex-wrap items-center gap-1.5 py-0.5">
                <input
                  value={editingSchedContent}
                  onChange={(e) => setEditingSchedContent(e.target.value)}
                  className="studio-input flex-1 min-w-[140px] rounded px-2 py-1 text-xs"
                  placeholder={t('composer.scheduled.contentPlaceholder')}
                />
                <input
                  type="datetime-local"
                  value={editingSchedAt}
                  onChange={(e) => setEditingSchedAt(e.target.value)}
                  className="studio-input rounded px-2 py-1 text-[11px] font-num"
                />
                <button
                  type="button"
                  disabled={scheduleBusy}
                  onClick={async () => {
                    if (!editingSchedContent.trim()) {
                      onShowNotice(t('composer.errors.scheduledContentEmpty'));
                      return;
                    }
                    const nextIso = editingSchedAt ? vnLocalToUtcIso(editingSchedAt) : sc.send_at;
                    const ms = new Date(nextIso).getTime();
                    if (!Number.isFinite(ms) || ms <= Date.now() || ms > Date.now() + 30 * 86400_000) {
                      onShowNotice(t('composer.errors.scheduleRange'));
                      return;
                    }
                    setScheduleBusy(true);
                    try {
                      await api.updateScheduledMessage(sc.id, {
                        content: editingSchedContent.trim(),
                        send_at: new Date(ms).toISOString(),
                      });
                      setEditingSchedId(null);
                      onShowNotice(t('composer.notices.scheduledUpdated'));
                      await loadScheduled();
                    } catch (err) {
                      onShowNotice(err instanceof Error ? err.message : t('composer.errors.scheduledUpdateFailed'));
                    } finally {
                      setScheduleBusy(false);
                    }
                  }}
                  className="text-[11px] font-bold text-[#0052FF] hover:underline cursor-pointer"
                >
                  {t('composer.scheduled.save')}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingSchedId(null)}
                  className="text-[11px] text-[var(--text-muted)] hover:underline cursor-pointer"
                >
                  {t('composer.scheduled.close')}
                </button>
              </div>
            ) : (
              <div key={sc.id} className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Clock className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                  <span className="font-num font-bold text-[#D97706] shrink-0">{formatTimeShort(sc.send_at)}</span>
                  <span className="truncate">{sc.content}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid={`edit-scheduled-${sc.id}`}
                    onClick={() => {
                      const vnMs = new Date(sc.send_at).getTime() + 7 * 3600_000;
                      const vnLocalStr = new Date(vnMs).toISOString().slice(0, 16);
                      setEditingSchedId(sc.id);
                      setEditingSchedContent(sc.content);
                      setEditingSchedAt(vnLocalStr);
                    }}
                    className="text-[11px] font-semibold text-[var(--text-secondary)] hover:underline cursor-pointer"
                  >
                    {t('composer.scheduled.edit')}
                  </button>
                  <button
                    type="button"
                    data-testid={`send-scheduled-now-${sc.id}`}
                    onClick={async () => {
                      try {
                        await api.sendScheduledNow(sc.id);
                        onShowNotice(t('composer.notices.scheduledSentNow'));
                        await loadScheduled();
                      } catch (err) {
                        onShowNotice(err instanceof Error ? err.message : t('composer.errors.scheduledSendNowFailed'));
                      }
                    }}
                    className="text-[11px] font-bold text-[#0052FF] hover:underline cursor-pointer"
                  >
                    {t('composer.scheduled.sendNow')}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.cancelScheduledMessage(sc.id);
                        onShowNotice(t('composer.notices.scheduledCancelled'));
                        await loadScheduled();
                      } catch (err) {
                        onShowNotice(err instanceof Error ? err.message : t('composer.errors.scheduledCancelFailed'));
                      }
                    }}
                    className="text-[11px] text-[#DC2626] hover:underline cursor-pointer"
                  >
                    {t('composer.scheduled.cancel')}
                  </button>
                </div>
              </div>
            ),
          )}
        </div>
      )}

      {/* Main Composer Card (Matches Screenshots 1 & 3) */}
      <form
        onSubmit={handleSubmitForm}
        className={`relative rounded-xl border px-3 py-2 transition ${
          isUrgent ? 'ring-2 ring-[#F54A45] border-[#F54A45]' : ''
        }`}
        style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-strong)' }}
      >
        {expanded && (
          <input
            value={postTitle}
            onChange={(e) => setPostTitle(e.target.value)}
            placeholder={t('composer.postTitlePlaceholder')}
            className="w-full bg-transparent outline-none text-sm font-extrabold pb-1.5 mb-1.5 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}
          />
        )}

        <div className={`flex ${expanded ? 'flex-col gap-2' : 'items-center gap-1.5'}`}>
          {expanded ? (
            <textarea
              ref={inputRef as any}
              rows={4}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                onTypingChange(Boolean(e.target.value.trim()));
                if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                typingTimerRef.current = window.setTimeout(() => onTypingChange(false), 1800);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleSubmitForm();
                }
              }}
              data-testid="chat-input"
              placeholder={t('composer.textareaPlaceholder', { channelName })}
              className="w-full bg-transparent outline-none text-[13.5px] resize-none"
            />
          ) : (
            <input
              ref={inputRef as any}
              value={draft}
              onPaste={(e) => {
                const items = e.clipboardData?.items;
                if (!items) return;
                const imgs: File[] = [];
                for (const it of items) {
                  if (it.type.startsWith('image/')) {
                    const f = it.getAsFile();
                    if (f) imgs.push(f);
                  }
                }
                if (imgs.length) {
                  e.preventDefault();
                  onStageFiles(imgs);
                  onShowNotice(t('composer.notices.pastedImage'));
                }
              }}
              onChange={(e) => {
                setDraft(e.target.value);
                onTypingChange(Boolean(e.target.value.trim()));
                if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                typingTimerRef.current = window.setTimeout(() => onTypingChange(false), 1800);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                  e.preventDefault();
                }
              }}
              data-testid="chat-input"
              spellCheck={false}
              placeholder={t('composer.inputPlaceholder', { channelName })}
              className="flex-1 bg-transparent outline-none text-[13.5px] py-0.5 min-w-0"
            />
          )}

          {/* Right Toolbar Strip (Exact Lark Icon Order + Cloud/Voice/Buzz) */}
          <div className={`flex items-center gap-0.5 shrink-0 ${expanded ? 'justify-between pt-1 border-t' : ''}`} style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setShowFormatBar((v) => !v)}
                data-testid="composer-format-toggle"
                title={t('composer.toolbar.format')}
                className={`px-1.5 py-1 rounded-md text-xs font-extrabold cursor-pointer ${
                  showFormatBar ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                Aa
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlusOpen(false);
                  setScheduleOpen(false);
                  setEmojiOpen((v) => !v);
                }}
                data-testid="composer-emoji-btn"
                title={t('composer.toolbar.emoji')}
                className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Smile className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft((d) => `${d}@`);
                  inputRef.current?.focus();
                }}
                data-testid="composer-mention-btn"
                title={t('composer.toolbar.mention')}
                className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <AtSign className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleScreenCapture}
                data-testid="composer-screenshot-btn"
                title={t('composer.toolbar.screenshot')}
                className="hidden sm:flex p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Scissors className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onOpenCloudPicker}
                data-testid="attach-cloud-btn"
                title={t('composer.toolbar.cloud')}
                className="hidden sm:flex p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[#0052FF] cursor-pointer"
              >
                <HardDrive className="w-4 h-4" />
              </button>
              <VoiceRecorder onRecorded={(f) => onStageFiles([f])} />
              <button
                type="button"
                onClick={onToggleUrgent}
                data-testid="toggle-urgent-btn"
                title={t('composer.toolbar.urgentBuzz')}
                className={`hidden sm:flex p-1.5 rounded-md cursor-pointer ${
                  isUrgent ? 'bg-[#F54A45] text-white' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <AlertTriangle className="w-4 h-4" />
              </button>
              {onToggleSilent && (
                <button
                  type="button"
                  onClick={onToggleSilent}
                  data-testid="chat-silent-toggle"
                  title={t('composer.toolbar.silentSend')}
                  className={`hidden sm:flex p-1.5 rounded-md cursor-pointer ${
                    isSilent ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <BellOff className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setEmojiOpen(false);
                  setScheduleOpen(false);
                  setPlusOpen((v) => !v);
                }}
                data-testid="composer-plus-btn"
                title={t('composer.toolbar.more')}
                className={`p-1.5 rounded-md cursor-pointer ${
                  plusOpen ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <PlusCircle className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                data-testid="composer-expand-btn"
                title={expanded ? t('composer.toolbar.collapse') : t('composer.toolbar.expand')}
                className="hidden sm:flex p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="flex items-center border-l pl-1 ml-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="submit"
                data-testid="chat-send-btn"
                className="p-1.5 rounded-l-md text-[#0052FF] hover:bg-[var(--accent-soft)] cursor-pointer"
                title={t('composer.toolbar.send')}
              >
                <Send className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmojiOpen(false);
                  setPlusOpen(false);
                  setScheduleOpen((v) => !v);
                }}
                data-testid="composer-schedule-btn"
                title={t('composer.toolbar.schedule')}
                className="p-1 rounded-r-md hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* 9-Button Rich Formatting Bar (Matches Screenshot 3 Exact Layout) */}
        {showFormatBar && (
          <div
            data-testid="composer-format-bar"
            className="mt-2 pt-2 border-t flex flex-wrap items-center gap-1"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            {[
              { id: 'bold', title: t('composer.format.boldTitle'), icon: Bold, fn: () => applyFormat('**', '**', t('composer.format.boldSample')) },
              { id: 'strike', title: t('composer.format.strikeTitle'), icon: Strikethrough, fn: () => applyFormat('~~', '~~', t('composer.format.strikeSample')) },
              { id: 'italic', title: t('composer.format.italicTitle'), icon: Italic, fn: () => applyFormat('*', '*', t('composer.format.italicSample')) },
              { id: 'underline', title: t('composer.format.underlineTitle'), icon: Underline, fn: () => applyFormat('__', '__', t('composer.format.underlineSample')) },
              { id: 'num', title: t('composer.format.orderedTitle'), icon: ListOrdered, fn: () => applyFormat('1. ', '', t('composer.format.orderedSample')) },
              { id: 'bullet', title: t('composer.format.bulletTitle'), icon: List, fn: () => applyFormat('- ', '', t('composer.format.bulletSample')) },
              { id: 'quote', title: t('composer.format.quoteTitle'), icon: Quote, fn: () => applyFormat('> ', '', t('composer.format.quoteSample')) },
              { id: 'link', title: t('composer.format.linkTitle'), icon: Link2, fn: () => applyFormat('[', '](https://ekotech.io.vn)', t('composer.format.linkSample')) },
              { id: 'code', title: t('composer.format.codeTitle'), icon: Braces, fn: () => applyFormat('`', '`', t('composer.format.codeSample')) },
            ].map((b) => {
              const Icon = b.icon;
              return (
                <button
                  key={b.id}
                  type="button"
                  data-testid={`fmt-${b.id}`}
                  onClick={b.fn}
                  title={b.title}
                  className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] hover:text-[#0052FF] cursor-pointer"
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}
          </div>
        )}

        {/* Popovers */}
        <EkoEmojiPicker
          open={emojiOpen}
          onClose={() => setEmojiOpen(false)}
          onSelectEmoji={(em) => setDraft((d) => `${d}${em}`)}
          onSendSticker={onSendSticker}
        />

        <EkoPlusMenu
          open={plusOpen}
          translateEnabled={translateEnabled}
          onClose={() => setPlusOpen(false)}
          onPickMedia={() => mediaInputRef.current?.click()}
          onPickFiles={() => fileInputRef.current?.click()}
          onPickFolder={() => folderInputRef.current?.click()}
          onPickDocs={onOpenDocsPicker}
          onCreateEvent={onOpenEventModal}
          onPickContact={onOpenContactPicker}
          onCreateTask={onOpenTaskSkill}
          onToggleTranslate={() => setTranslateEnabled((v) => !v)}
          onOpenShortcuts={onOpenShortcuts}
        />

        {scheduleOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setScheduleOpen(false)} />
            <div
              data-testid="schedule-popover"
              className="studio-popover absolute right-0 bottom-12 z-50 w-64 rounded-2xl p-3 space-y-2 text-xs"
            >
              <div className="font-extrabold flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#0052FF]" /> {t('composer.schedulePopover.title')}
              </div>
              <button
                type="button"
                data-testid="schedule-15m"
                onClick={() => handleSchedule(new Date(Date.now() + 15 * 60000).toISOString())}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] font-semibold cursor-pointer"
              >
                {t('composer.schedulePopover.in15m')}
              </button>
              <button
                type="button"
                onClick={() => handleSchedule(new Date(Date.now() + 60 * 60000).toISOString())}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] font-semibold cursor-pointer"
              >
                {t('composer.schedulePopover.in1h')}
              </button>
              <button
                type="button"
                onClick={() => handleSchedule(getTomorrowVn9AmUtcIso())}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] font-semibold cursor-pointer"
              >
                {t('composer.schedulePopover.tomorrow9am')}
              </button>
              <div className="pt-1 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <input
                  type="datetime-local"
                  value={customScheduleAt}
                  onChange={(e) => setCustomScheduleAt(e.target.value)}
                  className="studio-input w-full rounded-lg px-2 py-1 text-[11px] font-num"
                />
                <button
                  type="button"
                  disabled={!customScheduleAt || scheduleBusy}
                  onClick={() => handleSchedule(vnLocalToUtcIso(customScheduleAt))}
                  className="studio-btn-primary w-full rounded-lg py-1.5 text-xs disabled:opacity-40 cursor-pointer"
                >
                  {t('composer.schedulePopover.customBtn')}
                </button>
              </div>
            </div>
          </>
        )}
      </form>
    </div>
  );
};
