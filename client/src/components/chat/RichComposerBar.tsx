import React, { useEffect, useRef, useState } from 'react';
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
      onShowNotice(err instanceof Error ? err.message : 'Không thể tải danh sách tin hẹn giờ');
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
    const t = window.setTimeout(async () => {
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
        setTranslateError(err instanceof Error ? err.message : 'Không dịch được');
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [translateEnabled, draft, targetLang]);

  function applyFormat(prefix: string, suffix = '', fallback = 'nội dung') {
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
      onShowNotice('Trình duyệt không hỗ trợ chụp màn hình trực tiếp — hãy dùng Ctrl+V dán ảnh!');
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
          onShowNotice('Đã chụp màn hình và đính kèm vào khung chat!');
        }
      }, 'image/png');
    } catch {
      onShowNotice('Đã hủy chụp màn hình (hoặc dùng Ctrl+V dán ảnh).');
    }
  }

  async function handleSchedule(sendAtIso: string) {
    if (!draft.trim()) {
      onShowNotice('Vui lòng nhập nội dung trước khi hẹn giờ gửi!');
      return;
    }
    const ms = new Date(sendAtIso).getTime();
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      onShowNotice('Thời gian hẹn gửi phải ở trong tương lai');
      return;
    }
    if (ms > Date.now() + 30 * 86400_000) {
      onShowNotice('Thời gian hẹn gửi tối đa 30 ngày kể từ hiện tại');
      return;
    }
    setScheduleBusy(true);
    try {
      await api.createScheduledMessage(channelId, draft.trim(), new Date(ms).toISOString());
      setDraft('');
      setScheduleOpen(false);
      setCustomScheduleAt('');
      onShowNotice(`Đã hẹn giờ gửi lúc ${formatTimeShort(sendAtIso)}`);
      await loadScheduled();
    } catch (err) {
      onShowNotice(err instanceof Error ? err.message : 'Không thể đặt lịch gửi tin nhắn');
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
              title="Đổi ngôn ngữ đích"
              className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[#0052FF] font-bold shrink-0 cursor-pointer"
            >
              {targetLang === 'en' ? '→ EN' : targetLang === 'zh' ? '→ 中文' : '→ VI'}
            </button>
            {translateApprox && translatedPreview && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0"
                style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
                title="Bản dịch gần đúng bằng từ điển nội bộ, chưa qua AI"
              >
                Gần đúng
              </span>
            )}
            <span
              data-testid="translate-preview"
              className="truncate font-medium"
              style={{ color: translateError ? 'var(--danger, #DC2626)' : 'var(--text-secondary)' }}
              title={translateError || translatedPreview || undefined}
            >
              {translateError || translatedPreview || 'Gõ tin nhắn bên dưới để dịch tự động...'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {translatedPreview && (
              <button
                type="button"
                onClick={() => setDraft(`${draft.trim()}\n🌐 ${translatedPreview}`)}
                className="px-2 py-1 rounded-lg bg-[#0052FF] text-white font-semibold cursor-pointer"
              >
                Gửi song ngữ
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
                  placeholder="Nội dung tin hẹn giờ"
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
                      onShowNotice('Nội dung không được trống');
                      return;
                    }
                    const nextIso = editingSchedAt ? vnLocalToUtcIso(editingSchedAt) : sc.send_at;
                    const ms = new Date(nextIso).getTime();
                    if (!Number.isFinite(ms) || ms <= Date.now() || ms > Date.now() + 30 * 86400_000) {
                      onShowNotice('Thời gian hẹn gửi phải trong tương lai và không quá 30 ngày');
                      return;
                    }
                    setScheduleBusy(true);
                    try {
                      await api.updateScheduledMessage(sc.id, {
                        content: editingSchedContent.trim(),
                        send_at: new Date(ms).toISOString(),
                      });
                      setEditingSchedId(null);
                      onShowNotice('Đã cập nhật tin hẹn giờ');
                      await loadScheduled();
                    } catch (err) {
                      onShowNotice(err instanceof Error ? err.message : 'Không thể sửa tin hẹn giờ');
                    } finally {
                      setScheduleBusy(false);
                    }
                  }}
                  className="text-[11px] font-bold text-[#0052FF] hover:underline cursor-pointer"
                >
                  Lưu
                </button>
                <button
                  type="button"
                  onClick={() => setEditingSchedId(null)}
                  className="text-[11px] text-[var(--text-muted)] hover:underline cursor-pointer"
                >
                  Đóng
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
                    Sửa
                  </button>
                  <button
                    type="button"
                    data-testid={`send-scheduled-now-${sc.id}`}
                    onClick={async () => {
                      try {
                        await api.sendScheduledNow(sc.id);
                        onShowNotice('Đã gửi tin nhắn hẹn giờ');
                        await loadScheduled();
                      } catch (err) {
                        onShowNotice(err instanceof Error ? err.message : 'Không thể gửi ngay tin hẹn giờ');
                      }
                    }}
                    className="text-[11px] font-bold text-[#0052FF] hover:underline cursor-pointer"
                  >
                    Gửi ngay
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.cancelScheduledMessage(sc.id);
                        onShowNotice('Đã hủy tin hẹn giờ');
                        await loadScheduled();
                      } catch (err) {
                        onShowNotice(err instanceof Error ? err.message : 'Không thể hủy tin hẹn giờ');
                      }
                    }}
                    className="text-[11px] text-[#DC2626] hover:underline cursor-pointer"
                  >
                    Hủy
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
            placeholder="Tiêu đề bài viết (Rich Post)..."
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
              placeholder={`Tin nhắn ${channelName} · (Ctrl+Enter để gửi)`}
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
                  onShowNotice('Đã dán ảnh từ Clipboard — bấm Gửi!');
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
              placeholder={`Tin nhắn ${channelName}`}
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
                title="Định dạng văn bản (Aa)"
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
                title="Biểu tượng cảm xúc & Sticker"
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
                title="Nhắc đồng đội (@)"
                className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <AtSign className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleScreenCapture}
                data-testid="composer-screenshot-btn"
                title="Chụp màn hình gửi ngay"
                className="hidden sm:flex p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Scissors className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onOpenCloudPicker}
                data-testid="attach-cloud-btn"
                title="Đính kèm từ EkoDrive Cloud"
                className="hidden sm:flex p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[#0052FF] cursor-pointer"
              >
                <HardDrive className="w-4 h-4" />
              </button>
              <VoiceRecorder onRecorded={(f) => onStageFiles([f])} />
              <button
                type="button"
                onClick={onToggleUrgent}
                data-testid="toggle-urgent-btn"
                title="Buzz Khẩn cấp"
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
                  title="Gửi im lặng (không gửi thông báo)"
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
                title="Thêm tính năng (+)"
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
                title={expanded ? 'Thu gọn khung soạn' : 'Mở rộng khung soạn thảo'}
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
                title="Gửi tin nhắn"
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
                title="Hẹn giờ gửi tin nhắn"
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
              { id: 'bold', title: 'In đậm (**text**)', icon: Bold, fn: () => applyFormat('**', '**', 'chữ đậm') },
              { id: 'strike', title: 'Gạch ngang (~~text~~)', icon: Strikethrough, fn: () => applyFormat('~~', '~~', 'gạch ngang') },
              { id: 'italic', title: 'In nghiêng (*text*)', icon: Italic, fn: () => applyFormat('*', '*', 'chữ nghiêng') },
              { id: 'underline', title: 'Gạch chân (__text__)', icon: Underline, fn: () => applyFormat('__', '__', 'gạch chân') },
              { id: 'num', title: 'Danh sách số', icon: ListOrdered, fn: () => applyFormat('1. ', '', 'Mục số') },
              { id: 'bullet', title: 'Danh sách chấm', icon: List, fn: () => applyFormat('- ', '', 'Gạch đầu dòng') },
              { id: 'quote', title: 'Trích dẫn', icon: Quote, fn: () => applyFormat('> ', '', 'Trích dẫn') },
              { id: 'link', title: 'Chèn liên kết', icon: Link2, fn: () => applyFormat('[', '](https://ekotech.io.vn)', 'Liên kết') },
              { id: 'code', title: 'Mã nguồn (`code`)', icon: Braces, fn: () => applyFormat('`', '`', 'code') },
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
                <Clock className="w-3.5 h-3.5 text-[#0052FF]" /> Hẹn giờ gửi tin nhắn
              </div>
              <button
                type="button"
                data-testid="schedule-15m"
                onClick={() => handleSchedule(new Date(Date.now() + 15 * 60000).toISOString())}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] font-semibold cursor-pointer"
              >
                Sau 15 phút
              </button>
              <button
                type="button"
                onClick={() => handleSchedule(new Date(Date.now() + 60 * 60000).toISOString())}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] font-semibold cursor-pointer"
              >
                Sau 1 giờ
              </button>
              <button
                type="button"
                onClick={() => handleSchedule(getTomorrowVn9AmUtcIso())}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] font-semibold cursor-pointer"
              >
                09:00 sáng mai (GMT+7)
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
                  Đặt lịch tùy chỉnh (GMT+7)
                </button>
              </div>
            </div>
          </>
        )}
      </form>
    </div>
  );
};
