import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  CalendarPlus,
  ChevronDown,
  Clock,
  Eraser,
  Eye,
  FileText,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Plus,
  Quote,
  Redo2,
  Send,
  SlidersHorizontal,
  Strikethrough,
  Table2,
  Trash2,
  Type,
  Underline,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes, uploadToCloudChunked, withAuthUrl } from '../../api';
import { vnTodayIso } from '../../utils/vnDate';
import { EkoDropdown } from '../ui';
import type { CloudFile, MailIdentity, MailLabelItem, User } from '../../types';

interface LarkMailComposerProps {
  open: boolean;
  sessionKey: number;
  onClose: () => void;
  users: User[];
  identities: MailIdentity[];
  templates: any[];
  signatures: any[];
  senderAccountId: string;
  onSenderAccountChange: (id: string) => void;
  fromInput?: string;
  onFromInputChange?: (val: string) => void;
  onOpenMailGateway?: () => void;
  onAddAccount?: () => void;
  toList: string[];
  onToListChange: (list: string[]) => void;
  ccList: string[];
  onCcListChange: (list: string[]) => void;
  bccList: string[];
  onBccListChange: (list: string[]) => void;
  subject: string;
  onSubjectChange: (val: string) => void;
  initialBodyHtml: string;
  initialBodyText: string;
  onBodyChange: (text: string, html: string) => void;
  priority: 'normal' | 'high';
  onPriorityChange: (val: 'normal' | 'high') => void;
  separateSend: boolean;
  onSeparateSendChange: (val: boolean) => void;
  readReceipt: boolean;
  onReadReceiptChange: (val: boolean) => void;
  attachedFiles: CloudFile[];
  onRemoveAttachment: (id: string) => void;
  onAttachFiles: (files: CloudFile[]) => void;
  onOpenCloudPicker: () => void;
  onSaveTemplate: () => Promise<void>;
  onSend: (opts: {
    targetFolder: 'sent' | 'drafts';
    scheduledAt?: string | null;
    extraTo?: string[];
    extraCc?: string[];
    extraBcc?: string[];
    latestText?: string;
    latestHtml?: string;
  }) => Promise<void>;
  editingDraftId: string | null;
  composeMode?: 'new' | 'reply' | 'forward';
  composeLabels?: string[];
  availableLabels?: MailLabelItem[];
  onToggleComposeLabel?: (name: string) => void;
  onDiscard: () => void;
  onNotice: (msg: string) => void;
}

const FONT_COLORS = ['#1F2329', '#0B1F5C', '#0052FF', '#0E9F6E', '#D97706', '#DC2626', '#64748B'];
const HIGHLIGHT_COLORS = ['transparent', '#FEF3C7', '#DBEAFE', '#DCFCE7', '#FCE7F3', '#F1F5F9'];

function parseEmailsInput(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function parseFromSender(raw: string): { email: string; name: string } {
  const s = String(raw || '').trim();
  if (!s) return { email: '', name: '' };
  const angleMatch = s.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>$/);
  if (angleMatch) {
    return {
      name: angleMatch[1].replace(/^["']|["']$/g, '').trim(),
      email: angleMatch[2].trim(),
    };
  }
  return { name: '', email: s };
}

interface ChipInputProps {
  label: string;
  list: string[];
  onChange: (next: string[]) => void;
  draft: string;
  onDraftChange: (v: string) => void;
  users: User[];
  testId: string;
  placeholder?: string;
  rightSlot?: React.ReactNode;
}

const RecipientChipField: React.FC<ChipInputProps> = ({
  label,
  list,
  onChange,
  draft,
  onDraftChange,
  users,
  testId,
  placeholder,
  rightSlot,
}) => {
  const { t } = useTranslation('mailTasks');
  const [focused, setFocused] = useState(false);

  const suggestions = useMemo(() => {
    const q = draft.trim().toLowerCase();
    if (!q || !focused) return [];
    const existing = new Set(list.map((e) => e.toLowerCase()));
    return users
      .filter(
        (u) =>
          u.email &&
          !existing.has(u.email.toLowerCase()) &&
          (u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)),
      )
      .slice(0, 6);
  }, [draft, focused, list, users]);

  const commitDraft = (rawText = draft) => {
    const tokens = parseEmailsInput(rawText);
    if (tokens.length === 0) return;
    const next = [...list];
    for (const t of tokens) {
      if (!next.some((x) => x.toLowerCase() === t.toLowerCase())) {
        next.push(t);
      }
    }
    onChange(next);
    onDraftChange('');
  };

  return (
    <div
      className="relative flex items-center gap-2 px-4 py-1.5 border-b text-xs min-h-[38px]"
      style={{ borderColor: 'var(--border-hairline)' }}
    >
      <span className="w-12 shrink-0 font-medium" style={{ color: 'var(--text-muted)' }}>
        {label}:
      </span>
      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1.5">
        {list.map((email) => {
          const matchedUser = users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
          return (
            <span
              key={email}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium border"
              style={{
                background: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <span>{matchedUser ? matchedUser.name : email}</span>
              <button
                type="button"
                onClick={() => onChange(list.filter((x) => x !== email))}
                className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                aria-label={t('composer.removeRecipientAria', { email })}
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          );
        })}
        <input
          value={draft}
          data-testid={testId}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            window.setTimeout(() => {
              setFocused(false);
              if (draft.trim()) commitDraft(draft);
            }, 140);
          }}
          onChange={(e) => {
            const val = e.target.value;
            if (val.endsWith(',')) {
              commitDraft(val.slice(0, -1));
            } else {
              onDraftChange(val);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Tab') {
              if (draft.trim()) {
                e.preventDefault();
                commitDraft(draft);
              }
            } else if (e.key === 'Backspace' && !draft && list.length > 0) {
              onChange(list.slice(0, -1));
            }
          }}
          placeholder={list.length === 0 ? placeholder : t('composer.addRecipientPlaceholder')}
          className="flex-1 min-w-[140px] bg-transparent outline-none py-1 text-xs"
        />
      </div>
      {rightSlot && <div className="shrink-0 flex items-center gap-2">{rightSlot}</div>}

      {suggestions.length > 0 && (
        <div
          className="studio-popover absolute left-16 top-full mt-0.5 w-72 rounded-[6px] p-1 z-50 shadow-xl"
        >
          {suggestions.map((u) => (
            <button
              key={u.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commitDraft(u.email);
              }}
              className="w-full px-2.5 py-1.5 rounded-[4px] flex items-center gap-2 hover:bg-[var(--bg-hover)] text-left cursor-pointer"
            >
              <span
                className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                style={{ background: u.avatar_color || '#0052FF' }}
              >
                {u.avatar_initials || u.name.slice(0, 2).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-xs truncate">{u.name}</div>
                <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {u.email}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const LarkMailComposer: React.FC<LarkMailComposerProps> = ({
  open,
  sessionKey,
  onClose,
  users,
  identities,
  templates,
  signatures,
  senderAccountId,
  onSenderAccountChange,
  fromInput,
  onFromInputChange,
  onOpenMailGateway,
  onAddAccount,
  toList,
  onToListChange,
  ccList,
  onCcListChange,
  bccList,
  onBccListChange,
  subject,
  onSubjectChange,
  initialBodyHtml,
  initialBodyText,
  onBodyChange,
  priority,
  onPriorityChange,
  separateSend,
  onSeparateSendChange,
  readReceipt,
  onReadReceiptChange,
  attachedFiles,
  onRemoveAttachment,
  onAttachFiles,
  onOpenCloudPicker,
  onSaveTemplate,
  onSend,
  editingDraftId,
  composeMode = 'new',
  composeLabels = [],
  availableLabels = [],
  onToggleComposeLabel,
  onDiscard,
  onNotice,
}) => {
  const { t } = useTranslation('mailTasks');
  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [showCc, setShowCc] = useState(ccList.length > 0);
  const [showBcc, setShowBcc] = useState(bccList.length > 0);
  const [toDraft, setToDraft] = useState('');
  const [ccDraft, setCcDraft] = useState('');
  const [bccDraft, setBccDraft] = useState('');

  const [formatBarOpen, setFormatBarOpen] = useState(true);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [fromMenuOpen, setFromMenuOpen] = useState(false);
  const [advancedMenuOpen, setAdvancedMenuOpen] = useState(false);
  const [colorPickerOpen, setColorPickerOpen] = useState<'fore' | 'hilite' | null>(null);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkLabel, setLinkLabel] = useState('');
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [eventTitle, setEventTitle] = useState('');
  const [eventDate, setEventDate] = useState(() => vnTodayIso(0));
  const [eventStart, setEventStart] = useState('09:00');
  const [eventEnd, setEventEnd] = useState('10:00');

  const [previewOpen, setPreviewOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleDatetime, setScheduleDatetime] = useState('');
  const [sending, setSending] = useState(false);
  const [fontName, setFontName] = useState('Be Vietnam Pro');
  const [fontSize, setFontSize] = useState('3');

  const editorRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setMinimized(false);
    setShowCc(ccList.length > 0);
    setShowBcc(bccList.length > 0);
    setToDraft('');
    setCcDraft('');
    setBccDraft('');
    setScheduleOpen(false);
    setPreviewOpen(false);
    setFromMenuOpen(false);
    window.requestAnimationFrame(() => {
      if (editorRef.current) {
        if (initialBodyHtml) {
          editorRef.current.innerHTML = initialBodyHtml;
        } else if (initialBodyText) {
          const escaped = initialBodyText
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n/g, '<br/>');
          editorRef.current.innerHTML = escaped;
        } else {
          editorRef.current.innerHTML = '';
        }
      }
    });
  }, [open, sessionKey]);

  const lastAccountForSigRef = useRef<string>(senderAccountId);
  useEffect(() => {
    lastAccountForSigRef.current = senderAccountId;
  }, [open, sessionKey]);

  useEffect(() => {
    if (!open || !editorRef.current) return;
    if (lastAccountForSigRef.current === senderAccountId) return;
    lastAccountForSigRef.current = senderAccountId;

    const targetAcc = senderAccountId === 'self' || senderAccountId === 'custom' ? null : senderAccountId;
    const eligible = signatures.filter((s) => {
      if (composeMode === 'reply' && s.apply_on_reply === false) return false;
      if (composeMode === 'forward' && s.apply_on_forward === false) return false;
      return true;
    });
    const matchedSig =
      eligible.find((s) => (targetAcc ? s.account_id === targetAcc && s.is_default : !s.account_id && s.is_default)) ||
      eligible.find((s) => (targetAcc ? s.account_id === targetAcc : !s.account_id)) ||
      eligible.find((s) => !s.account_id && s.is_default) ||
      eligible[0];

    const sigBlock = editorRef.current.querySelector('[data-eko-sig="1"]');
    if (matchedSig?.content) {
      const esc = String(matchedSig.content)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br/>');
      if (sigBlock) {
        sigBlock.innerHTML = esc;
      } else {
        const div = document.createElement('div');
        div.setAttribute('data-eko-sig', '1');
        div.style.cssText = 'margin-top:16px;padding-top:10px;border-top:1px solid #e2e8f0;color:#5B6785;font-size:12px;';
        div.innerHTML = esc;
        const quoteNode = editorRef.current.querySelector('blockquote,[data-eko-quote="1"]');
        if (quoteNode) editorRef.current.insertBefore(div, quoteNode);
        else editorRef.current.appendChild(div);
      }
      const text = (editorRef.current.innerText || editorRef.current.textContent || '').replace(/\u00A0/g, ' ').trimEnd();
      onBodyChange(text, editorRef.current.innerHTML);
    } else if (sigBlock) {
      sigBlock.remove();
      const text = (editorRef.current.innerText || editorRef.current.textContent || '').replace(/\u00A0/g, ' ').trimEnd();
      onBodyChange(text, editorRef.current.innerHTML);
    }
  }, [senderAccountId, open, composeMode, signatures]);

  if (!open) return null;

  const syncEditorContent = () => {
    const el = editorRef.current;
    if (!el) return { text: initialBodyText, html: initialBodyHtml };
    const text = (el.innerText || el.textContent || '').replace(/\u00A0/g, ' ').trimEnd();
    const html = el.innerHTML;
    onBodyChange(text, html);
    return { text, html };
  };

  const execFmt = (cmd: string, value?: string) => {
    editorRef.current?.focus();
    try {
      document.execCommand(cmd, false, value);
    } catch {}
    syncEditorContent();
  };

  const insertHtmlAtCursor = (snippetHtml: string) => {
    editorRef.current?.focus();
    try {
      const ok = document.execCommand('insertHTML', false, snippetHtml);
      if (!ok && editorRef.current) {
        editorRef.current.innerHTML += snippetHtml;
      }
    } catch {
      if (editorRef.current) editorRef.current.innerHTML += snippetHtml;
    }
    syncEditorContent();
  };

  const handleLocalImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const done = await uploadToCloudChunked(file, { folder_id: 'fld-root', change_note: t('composer.cloudImageChangeNote') });
      const cf = done?.file;
      if (cf?.id) {
        const src = withAuthUrl(`/api/cloud/files/${cf.id}/content`);
        insertHtmlAtCursor(`<p><img src="${src}" alt="${cf.name}" style="max-width:100%;border-radius:6px;margin:6px 0;" /></p>`);
        onNotice(t('composer.imageInserted', { name: cf.name }));
      }
    } catch (err: any) {
      onNotice(err?.message || t('composer.imageUploadFailed'));
    }
  };

  const handleLocalAttachmentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    e.target.value = '';
    if (!files?.length) return;
    const uploaded: CloudFile[] = [];
    for (const f of Array.from(files)) {
      try {
        const done = await uploadToCloudChunked(f, { folder_id: 'fld-root', change_note: t('composer.cloudAttachmentChangeNote') });
        if (done?.file) uploaded.push(done.file);
      } catch (err: any) {
        onNotice(err?.message || t('composer.fileUploadFailed', { name: f.name }));
      }
    }
    if (uploaded.length > 0) {
      onAttachFiles(uploaded);
      onNotice(t('composer.filesAttached', { count: uploaded.length }));
    }
  };

  const handleInsertSignature = (sigId: string) => {
    let raw = '';
    if (sigId === '__default_ekotech__') {
      const idn = identities.find((x) => x.id === senderAccountId) || identities[0];
      const parsedFrom = parseFromSender(fromInput || '');
      const dispName = parsedFrom.name || idn?.name || 'EkoTech Agency';
      const dispEmail = parsedFrom.email || idn?.email || 'minhanh@ekotech.io.vn';
      raw = t('composer.defaultSigBody', { name: dispName, email: dispEmail });
    } else {
      const sig = signatures.find((s) => s.id === sigId);
      if (!sig) return;
      raw = String(sig.content || '');
    }
    const safeLines = raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
    insertHtmlAtCursor(`<div data-eko-sig="1" style="margin-top:16px;padding-top:10px;border-top:1px solid #cbd5e1;color:#5B6785;font-size:12px;">${safeLines}</div>`);
    onNotice(t('composer.signatureInserted'));
  };

  const handleApplyTemplate = (tplId: string) => {
    const tpl = templates.find((t) => t.id === tplId);
    if (!tpl) return;
    onSubjectChange(tpl.subject || '');
    const safeHtml = String(tpl.body || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
    if (editorRef.current) {
      editorRef.current.innerHTML = safeHtml;
      syncEditorContent();
    }
    onNotice(t('composer.templateApplied', { name: tpl.name }));
  };

  const handleInsertCalendarEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventTitle.trim()) return;
    try {
      await api.createCalendarEvent({
        title: eventTitle.trim(),
        event_date: eventDate,
        start_time: eventStart,
        end_time: eventEnd,
        event_type: 'meeting',
        description: t('composer.eventCreatedDesc', { subject: subject || eventTitle.trim() }),
      });
      insertHtmlAtCursor(
        `<div style="margin:10px 0;padding:10px 12px;border:1px solid #DBE7FF;background:#F5F8FE;border-radius:6px;">
          <div style="font-weight:700;color:#0B1F5C;font-size:13px;">${t('composer.eventCardTitle', { title: eventTitle.trim() })}</div>
          <div style="font-size:12px;color:#5B6785;margin-top:2px;">${t('composer.eventCardTime', { date: eventDate, start: eventStart, end: eventEnd })}</div>
        </div>`,
      );
      setEventModalOpen(false);
      setEventTitle('');
      onNotice(t('composer.eventInserted'));
    } catch (err: any) {
      onNotice(err?.message || t('composer.eventCreateFailed'));
    }
  };

  const triggerSend = async (targetFolder: 'sent' | 'drafts', scheduledAt?: string | null) => {
    if (sending) return;
    setSending(true);
    try {
      const { text, html } = syncEditorContent();
      await onSend({
        targetFolder,
        scheduledAt: scheduledAt || null,
        extraTo: parseEmailsInput(toDraft),
        extraCc: parseEmailsInput(ccDraft),
        extraBcc: parseEmailsInput(bccDraft),
        latestText: text,
        latestHtml: html,
      });
      setToDraft('');
      setCcDraft('');
      setBccDraft('');
      setScheduleOpen(false);
    } finally {
      setSending(false);
    }
  };

  if (minimized) {
    return (
      <div
        data-testid="mail-composer-minimized"
        className="fixed bottom-4 right-5 z-50 w-72 rounded-[8px] border shadow-xl flex items-center justify-between px-3.5 py-2.5"
        style={{ background: '#0B1F5C', color: '#FFFFFF', borderColor: 'rgba(255,255,255,0.15)' }}
      >
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="text-xs font-semibold truncate text-left flex-1 cursor-pointer"
        >
          {subject.trim() || t('composer.noSubject')}
        </button>
        <div className="flex items-center gap-1 shrink-0">
          <button type="button" onClick={() => setMinimized(false)} className="p-1 hover:bg-white/15 rounded-[4px] cursor-pointer">
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={onClose} className="p-1 hover:bg-white/15 rounded-[4px] cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="mail-composer-dialog"
      className={`fixed inset-0 z-50 flex items-center justify-center ${maximized ? 'p-0' : 'p-2 sm:p-5'} bg-[#0B1F5C]/40`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex flex-col border shadow-2xl overflow-hidden ${
          maximized ? 'w-full h-full rounded-none' : 'w-full max-w-5xl h-[88vh] max-h-[820px] rounded-[8px]'
        }`}
        style={{
          background: 'var(--bg-surface-1)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Top Window Bar (Lark Mail Composer Header) */}
        <div
          className="h-10 px-4 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <div className="text-xs font-bold truncate" style={{ color: 'var(--text-primary)' }}>
            {subject.trim() || t('composer.noSubject')}
            {editingDraftId && (
              <span className="ml-2 px-1.5 py-0.5 rounded-[4px] bg-amber-500/15 text-amber-600 text-[10px] font-semibold">
                {t('composer.editingDraft')}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setMinimized(true)}
              className="p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer"
              title={t('composer.minimize')}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMaximized((v) => !v)}
              className="p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer"
              title={maximized ? t('composer.restoreSize') : t('composer.maximize')}
            >
              {maximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer"
              title={t('composer.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Hairline Header Rows: Từ / Đến / Cc / Bcc / Tiêu đề */}
        <div className="shrink-0">
          {/* Row 1: Từ (Editable Combobox + Identity Picker) + Cc/Bcc/Gửi riêng */}
          <div
            className="flex items-center justify-between gap-2 px-4 py-1.5 border-b text-xs min-h-[38px]"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="relative flex items-center gap-2 min-w-0 flex-1">
              <span className="w-12 shrink-0 font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('composer.fromLabel')}:
              </span>
              <input
                type="text"
                data-testid="mail-from-input"
                value={fromInput ?? (identities.find((i) => i.id === senderAccountId)?.label || identities[0]?.label || '')}
                onChange={(e) => {
                  const val = e.target.value;
                  onFromInputChange?.(val);
                  const parsed = parseFromSender(val);
                  const matched = identities.find(
                    (idn) =>
                      idn.label.toLowerCase() === val.trim().toLowerCase() ||
                      (parsed.email && idn.email.toLowerCase() === parsed.email.toLowerCase()),
                  );
                  onSenderAccountChange(matched ? matched.id : 'custom');
                }}
                placeholder={t('composer.fromPlaceholder')}
                className="flex-1 min-w-[200px] bg-transparent outline-none text-xs font-medium py-0.5 pr-1"
              />
              <button
                type="button"
                data-testid="mail-from-picker-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setFromMenuOpen((v) => !v)}
                title={t('composer.pickFromTitle')}
                className="p-1 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>

              {fromMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setFromMenuOpen(false)} />
                  <div
                    data-testid="mail-from-menu"
                    className="studio-popover absolute left-14 top-full mt-1 w-80 max-w-[calc(100vw-48px)] rounded-[8px] p-1.5 z-50 shadow-xl space-y-1"
                  >
                    <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                      {t('composer.availableIdentities')}
                    </div>
                    {identities.map((idn) => {
                      const activeIdn = idn.id === senderAccountId;
                      return (
                        <button
                          key={idn.id}
                          type="button"
                          onClick={() => {
                            onSenderAccountChange(idn.id);
                            onFromInputChange?.(idn.label);
                            setFromMenuOpen(false);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-[5px] text-left flex items-center justify-between gap-2 text-xs cursor-pointer transition ${
                            activeIdn ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0 flex-1">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ background: idn.color || '#0B1F5C' }}
                            />
                            <span className="truncate">{idn.label}</span>
                          </span>
                          <span className="flex items-center gap-1 shrink-0">
                            {idn.provider && idn.provider !== 'internal' && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)] text-[9.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                                {idn.provider}
                              </span>
                            )}
                            {idn.is_default && (
                              <span className="px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-[10px]">
                                {t('composer.defaultBadge')}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                    <div className="border-t pt-1.5 mt-1 px-1 space-y-1" style={{ borderColor: 'var(--border-hairline)' }}>
                      {onAddAccount && (
                        <button
                          type="button"
                          data-testid="mail-composer-add-account-btn"
                          onClick={() => {
                            setFromMenuOpen(false);
                            onAddAccount();
                          }}
                          className="w-full px-2 py-1.5 rounded-[5px] text-left text-[11.5px] font-semibold text-[#0052FF] hover:bg-[var(--accent-soft)] flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 shrink-0" />
                          <span>{t('composer.addAccountBtn')}</span>
                        </button>
                      )}
                      {onOpenMailGateway && (
                        <button
                          type="button"
                          data-testid="mail-open-smtp-settings-btn"
                          onClick={() => {
                            setFromMenuOpen(false);
                            onOpenMailGateway();
                          }}
                          className="w-full px-2 py-1.5 rounded-[5px] text-left text-[11px] font-medium hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                          <span>{t('composer.manageGatewayBtn')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0 text-[11.5px] font-medium">
              {!showCc && (
                <button
                  type="button"
                  data-testid="mail-cc-toggle"
                  onClick={() => setShowCc(true)}
                  className="px-1.5 py-0.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Cc
                </button>
              )}
              {!showBcc && (
                <button
                  type="button"
                  data-testid="mail-bcc-toggle"
                  onClick={() => setShowBcc(true)}
                  className="px-1.5 py-0.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Bcc
                </button>
              )}
              <button
                type="button"
                data-testid="mail-separate-send-toggle"
                onClick={() => onSeparateSendChange(!separateSend)}
                className={`px-2 py-0.5 rounded-[4px] cursor-pointer transition ${
                  separateSend ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={separateSend ? undefined : { color: 'var(--text-secondary)' }}
                title={t('composer.separateSendTooltip')}
              >
                {t('composer.separateSend')}
              </button>
            </div>
          </div>

          {/* Row 2: Đến (Chip Input + Autocomplete) */}
          <RecipientChipField
            label={t('composer.toLabel')}
            list={toList}
            onChange={onToListChange}
            draft={toDraft}
            onDraftChange={setToDraft}
            users={users}
            testId="mail-to-input"
            placeholder={t('composer.toPlaceholder')}
          />

          {showCc && (
            <RecipientChipField
              label="Cc"
              list={ccList}
              onChange={onCcListChange}
              draft={ccDraft}
              onDraftChange={setCcDraft}
              users={users}
              testId="mail-cc-input"
              placeholder={t('composer.ccPlaceholder')}
            />
          )}

          {showBcc && (
            <RecipientChipField
              label="Bcc"
              list={bccList}
              onChange={onBccListChange}
              draft={bccDraft}
              onDraftChange={setBccDraft}
              users={users}
              testId="mail-bcc-input"
              placeholder={t('composer.bccPlaceholder')}
            />
          )}

          {/* Row 3: Tiêu đề */}
          <div
            className="flex items-center gap-2 px-4 py-1.5 border-b text-xs min-h-[38px]"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <span className="w-12 shrink-0 font-medium" style={{ color: 'var(--text-muted)' }}>
              {t('composer.subjectLabel')}:
            </span>
            <input
              value={subject}
              onChange={(e) => onSubjectChange(e.target.value)}
              data-testid="mail-subject-input"
              placeholder={t('composer.subjectPlaceholder')}
              className="flex-1 bg-transparent outline-none text-xs font-semibold py-1"
            />
            {priority === 'high' && (
              <span className="px-2 py-0.5 rounded-[4px] bg-red-500/12 text-[#DC2626] text-[10.5px] font-bold shrink-0">
                {t('composer.highPriorityBadge')}
              </span>
            )}
            {separateSend && (
              <span className="px-2 py-0.5 rounded-[4px] bg-[#0052FF]/12 text-[#0052FF] text-[10.5px] font-bold shrink-0">
                {t('composer.separateSend')}
              </span>
            )}
          </div>
        </div>

        {/* Dual-Row Lark Toolbar */}
        <div className="shrink-0 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
          {/* Action Strip Row 1 */}
          <div className="px-3 py-1.5 flex items-center gap-1 flex-wrap text-xs">
            <button
              type="button"
              data-testid="mail-toggle-format-bar"
              onClick={() => setFormatBarOpen((v) => !v)}
              className={`px-2 py-1 rounded-[6px] flex items-center gap-1.5 font-medium cursor-pointer ${
                formatBarOpen ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Type className="w-3.5 h-3.5" />
              <span>{t('composer.toolbar.format')}</span>
            </button>

            <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5" />

            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleLocalImageUpload}
            />
            <button
              type="button"
              data-testid="mail-insert-image-btn"
              onClick={() => imageInputRef.current?.click()}
              className="px-2 py-1 rounded-[6px] flex items-center gap-1.5 font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>{t('composer.toolbar.image')}</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleLocalAttachmentUpload}
            />
            <div className="relative">
              <button
                type="button"
                data-testid="mail-attach-menu-btn"
                onClick={() => setAttachMenuOpen((v) => !v)}
                className="px-2 py-1 rounded-[6px] flex items-center gap-1.5 font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>{t('composer.toolbar.attachments')}</span>
              </button>
              {attachMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setAttachMenuOpen(false)} />
                  <div className="studio-popover absolute left-0 top-8 w-52 rounded-[6px] p-1 z-50 text-xs shadow-xl space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-[4px] flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#0052FF]" /> {t('composer.toolbar.uploadFromComputer')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        onOpenCloudPicker();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-[4px] flex items-center gap-2 hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-[#0052FF]" /> {t('composer.toolbar.pickFromDrive')}
                    </button>
                  </div>
                </>
              )}
            </div>

            <EkoDropdown
              dataTestId="mail-signature-picker"
              variant="toolbar"
              preserveFocus
              value=""
              displayLabel={t('composer.toolbar.signature')}
              menuWidthClass="min-w-[200px]"
              options={[
                ...signatures.map((s) => ({ value: s.id, label: s.name })),
                { value: '__default_ekotech__', label: t('composer.toolbar.defaultSignature') },
              ]}
              onChange={(val) => {
                if (val) handleInsertSignature(val);
              }}
            />

            <div className="flex items-center gap-1">
              <EkoDropdown
                dataTestId="mail-template-picker"
                variant="toolbar"
                preserveFocus
                value=""
                displayLabel={t('composer.toolbar.template')}
                menuWidthClass="min-w-[200px]"
                options={templates.map((tpl) => ({ value: tpl.id, label: tpl.name }))}
                onChange={(val) => {
                  if (val) handleApplyTemplate(val);
                }}
              />
              {subject.trim() && (
                <button
                  type="button"
                  onClick={onSaveTemplate}
                  className="px-2 py-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                  title={t('composer.toolbar.saveTemplateTooltip')}
                >
                  <FileText className="w-3 h-3" /> {t('composer.toolbar.saveTemplate')}
                </button>
              )}
            </div>

            <button
              type="button"
              data-testid="mail-insert-event-btn"
              onClick={() => setEventModalOpen(true)}
              className="px-2 py-1 rounded-[6px] flex items-center gap-1.5 font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <CalendarPlus className="w-3.5 h-3.5" />
              <span>{t('composer.toolbar.event')}</span>
            </button>

            <div className="relative">
              <button
                type="button"
                data-testid="mail-advanced-btn"
                onClick={() => setAdvancedMenuOpen((v) => !v)}
                className={`px-2 py-1 rounded-[6px] flex items-center gap-1.5 font-medium cursor-pointer ${
                  priority === 'high' || readReceipt ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>{t('composer.toolbar.advanced')}</span>
              </button>
              {advancedMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setAdvancedMenuOpen(false)} />
                  <div className="studio-popover absolute left-0 top-8 w-60 rounded-[6px] p-2.5 z-50 text-xs shadow-xl space-y-2">
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <span>{t('composer.toolbar.markHighPriority')}</span>
                      <input
                        type="checkbox"
                        checked={priority === 'high'}
                        onChange={(e) => onPriorityChange(e.target.checked ? 'high' : 'normal')}
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <span>{t('composer.toolbar.requestReadReceipt')}</span>
                      <input
                        type="checkbox"
                        checked={readReceipt}
                        onChange={(e) => onReadReceiptChange(e.target.checked)}
                      />
                    </label>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Formatting Toolbar Row 2 */}
          {formatBarOpen && (
            <div
              className="px-3 py-1 border-t flex items-center gap-0.5 flex-wrap text-xs"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('undo')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.undo')}>
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('redo')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.redo')}>
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('removeFormat')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.clearFormat')}>
                <Eraser className="w-3.5 h-3.5" />
              </button>

              <span className="h-4 w-px bg-[var(--border-subtle)] mx-1" />

              <EkoDropdown
                dataTestId="mail-font-picker"
                variant="toolbar"
                preserveFocus
                value={fontName}
                menuWidthClass="min-w-[140px]"
                triggerClassName="text-[11px]"
                options={[
                  { value: 'Be Vietnam Pro', label: t('composer.fmt.defaultFont') },
                  { value: 'Inter', label: 'Inter' },
                  { value: 'Georgia', label: 'Serif' },
                  { value: 'monospace', label: 'Monospace' },
                ]}
                onChange={(val) => {
                  setFontName(val);
                  execFmt('fontName', val);
                }}
              />

              <EkoDropdown
                dataTestId="mail-size-picker"
                variant="toolbar"
                preserveFocus
                value={fontSize}
                menuWidthClass="min-w-[90px]"
                triggerClassName="text-[11px]"
                options={[
                  { value: '2', label: '12' },
                  { value: '3', label: '14' },
                  { value: '4', label: '16' },
                  { value: '5', label: '20' },
                  { value: '6', label: '24' },
                ]}
                onChange={(val) => {
                  setFontSize(val);
                  execFmt('fontSize', val);
                }}
              />

              <span className="h-4 w-px bg-[var(--border-subtle)] mx-1" />

              <div className="relative">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setColorPickerOpen(colorPickerOpen === 'fore' ? null : 'fore')}
                  className="px-1.5 py-1 rounded-[4px] hover:bg-[var(--bg-hover)] text-[11px] font-bold flex items-center gap-0.5 cursor-pointer"
                  title={t('composer.fmt.textColor')}
                >
                  <span className="underline decoration-[#0052FF] decoration-2">A</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
                {colorPickerOpen === 'fore' && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setColorPickerOpen(null)} />
                    <div className="studio-popover absolute left-0 top-7 p-1.5 rounded-[6px] flex gap-1 z-50 shadow-lg">
                      {FONT_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            execFmt('foreColor', hex);
                            setColorPickerOpen(null);
                          }}
                          className="w-4 h-4 rounded-[4px] border cursor-pointer"
                          style={{ background: hex, borderColor: 'var(--border-subtle)' }}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>

              <div className="relative">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setColorPickerOpen(colorPickerOpen === 'hilite' ? null : 'hilite')}
                  className="px-1.5 py-1 rounded-[4px] hover:bg-[var(--bg-hover)] text-[11px] font-bold flex items-center gap-0.5 cursor-pointer"
                  title={t('composer.fmt.highlightColor')}
                >
                  <span className="px-1 rounded-[2px] bg-amber-200 text-[#1F2329]">A</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
                {colorPickerOpen === 'hilite' && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setColorPickerOpen(null)} />
                    <div className="studio-popover absolute left-0 top-7 p-1.5 rounded-[6px] flex gap-1 z-50 shadow-lg">
                      {HIGHLIGHT_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            execFmt('hiliteColor', hex);
                            setColorPickerOpen(null);
                          }}
                          className="w-4 h-4 rounded-[4px] border cursor-pointer"
                          style={{ background: hex === 'transparent' ? '#FFFFFF' : hex, borderColor: 'var(--border-subtle)' }}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>

              <span className="h-4 w-px bg-[var(--border-subtle)] mx-1" />

              <button type="button" data-testid="mail-fmt-bold" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('bold')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.bold')}>
                <Bold className="w-3.5 h-3.5" />
              </button>
              <button type="button" data-testid="mail-fmt-italic" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('italic')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.italic')}>
                <Italic className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('underline')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.underline')}>
                <Underline className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('strikeThrough')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.strikethrough')}>
                <Strikethrough className="w-3.5 h-3.5" />
              </button>

              <span className="h-4 w-px bg-[var(--border-subtle)] mx-1" />

              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('justifyLeft')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.alignLeft')}>
                <AlignLeft className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('justifyCenter')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.alignCenter')}>
                <AlignCenter className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('justifyRight')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.alignRight')}>
                <AlignRight className="w-3.5 h-3.5" />
              </button>

              <span className="h-4 w-px bg-[var(--border-subtle)] mx-1" />

              <button type="button" data-testid="mail-fmt-list" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('insertUnorderedList')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.bulletList')}>
                <List className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('insertOrderedList')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.numberedList')}>
                <ListOrdered className="w-3.5 h-3.5" />
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execFmt('formatBlock', 'blockquote')} className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer" title={t('composer.fmt.quote')}>
                <Quote className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="mail-fmt-link"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setLinkLabel('');
                  setLinkUrl('https://ekotech.io.vn');
                  setLinkModalOpen(true);
                }}
                className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
                title={t('composer.fmt.insertLink')}
              >
                <Link2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="mail-fmt-table"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const c1 = t('composer.fmt.tableCol', { index: 1 });
                  const c2 = t('composer.fmt.tableCol', { index: 2 });
                  const c3 = t('composer.fmt.tableCol', { index: 3 });
                  const cell = t('composer.fmt.tableCell');
                  insertHtmlAtCursor(
                    `<table style="width:100%;border-collapse:collapse;margin:8px 0;font-size:12px;"><thead><tr><th style="border:1px solid #cbd5e1;padding:6px 8px;background:#f8fafc;text-align:left;color:#0B1F5C;">${c1}</th><th style="border:1px solid #cbd5e1;padding:6px 8px;background:#f8fafc;text-align:left;color:#0B1F5C;">${c2}</th><th style="border:1px solid #cbd5e1;padding:6px 8px;background:#f8fafc;text-align:left;color:#0B1F5C;">${c3}</th></tr></thead><tbody><tr><td style="border:1px solid #cbd5e1;padding:6px 8px;">${cell}</td><td style="border:1px solid #cbd5e1;padding:6px 8px;">${cell}</td><td style="border:1px solid #cbd5e1;padding:6px 8px;">${cell}</td></tr></tbody></table><p><br/></p>`,
                  );
                }}
                className="p-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
                title={t('composer.fmt.insertTable')}
              >
                <Table2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Rich WYSIWYG Editor Canvas */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-3">
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            data-testid="mail-body-input"
            onInput={syncEditorContent}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                triggerSend('sent');
              }
            }}
            className="min-h-[240px] outline-none text-[13.5px] leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-[#0052FF] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--text-muted)] [&_a]:text-[#0052FF] [&_a]:underline"
          />

          {attachedFiles.length > 0 && (
            <div className="pt-2 border-t flex flex-wrap gap-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
              {attachedFiles.map((f) => (
                <span
                  key={f.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] border text-[11px] font-medium"
                  style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
                >
                  <Paperclip className="w-3 h-3 text-[#0052FF]" />
                  <span>{f.name}</span>
                  <span className="text-[10px] opacity-70 tabular-nums">({formatBytes(f.size_bytes)})</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(f.id)}
                    className="text-[#DC2626] hover:bg-red-500/10 rounded-[4px] p-0.5 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Crisp Lark Bottom Action Footer */}
        <div
          className="px-4 py-2.5 border-t flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              data-testid="mail-save-draft-btn"
              disabled={sending}
              onClick={() => triggerSend('drafts')}
              className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {editingDraftId ? t('composer.updateDraft') : t('composer.saveDraft')}
            </button>
            {availableLabels.length > 0 && onToggleComposeLabel && (
              <div className="flex items-center gap-1 flex-wrap">
                {availableLabels.slice(0, 6).map((lbl) => {
                  const selected = composeLabels.includes(lbl.name);
                  return (
                    <button
                      key={lbl.id}
                      type="button"
                      onClick={() => onToggleComposeLabel(lbl.name)}
                      className={`px-2 py-0.5 rounded-[4px] border text-[10.5px] font-semibold cursor-pointer inline-flex items-center gap-1 ${
                        selected ? 'ring-1 ring-[#0052FF]' : 'opacity-70 hover:opacity-100'
                      }`}
                      style={{
                        borderColor: selected ? lbl.color : 'var(--border-subtle)',
                        background: selected ? `${lbl.color}18` : 'transparent',
                        color: selected ? lbl.color : 'var(--text-secondary)',
                      }}
                    >
                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: lbl.color }} />
                      {lbl.name}
                    </button>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              onClick={onDiscard}
              className="p-1.5 rounded-[6px] border hover:bg-red-500/10 text-[var(--text-muted)] hover:text-[#DC2626] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
              title={t('composer.discardTooltip')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-2 relative">
            <button
              type="button"
              data-testid="mail-preview-btn"
              onClick={() => {
                syncEditorContent();
                setPreviewOpen(true);
              }}
              className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Eye className="w-3.5 h-3.5" /> {t('composer.preview')}
            </button>

            {/* Split Send + Gửi sau Button (rounded-6px Lark Craft) */}
            <div className="inline-flex rounded-[6px] overflow-hidden shadow-xs">
              <button
                type="button"
                disabled={sending}
                onClick={() => triggerSend('sent')}
                data-testid="mail-send-btn"
                className="bg-[#0052FF] hover:bg-[#0345D6] text-white px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{t('composer.send')}</span>
              </button>
              <button
                type="button"
                data-testid="mail-schedule-toggle"
                onClick={() => {
                  const inTwoHours = new Date(Date.now() + 2 * 3600_000);
                  const pad = (n: number) => String(n).padStart(2, '0');
                  setScheduleDatetime(
                    `${inTwoHours.getFullYear()}-${pad(inTwoHours.getMonth() + 1)}-${pad(inTwoHours.getDate())}T${pad(inTwoHours.getHours())}:${pad(inTwoHours.getMinutes())}`,
                  );
                  setScheduleOpen((v) => !v);
                }}
                className="bg-[#0052FF] hover:bg-[#0345D6] border-l border-white/25 text-white px-2 py-1.5 flex items-center cursor-pointer"
                title={t('composer.scheduleOptionsTooltip')}
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>

            {scheduleOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setScheduleOpen(false)} />
                <div
                  data-testid="mail-schedule-popover"
                  className="studio-popover absolute right-0 bottom-11 w-64 rounded-[8px] p-3 z-50 shadow-2xl space-y-2.5 text-xs"
                >
                  <div className="font-bold flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#0052FF]" /> {t('composer.scheduleTitle')}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      data-testid="mail-schedule-2h-btn"
                      onClick={() => triggerSend('sent', new Date(Date.now() + 2 * 3600_000).toISOString())}
                      className="px-2 py-1.5 rounded-[6px] border hover:bg-[var(--bg-hover)] text-[11px] font-semibold cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {t('composer.inTwoHours')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const tmr = new Date();
                        tmr.setDate(tmr.getDate() + 1);
                        tmr.setHours(8, 0, 0, 0);
                        triggerSend('sent', tmr.toISOString());
                      }}
                      className="px-2 py-1.5 rounded-[6px] border hover:bg-[var(--bg-hover)] text-[11px] font-semibold cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {t('composer.tomorrowMorning')}
                    </button>
                  </div>
                  <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                    <input
                      type="datetime-local"
                      value={scheduleDatetime}
                      onChange={(e) => setScheduleDatetime(e.target.value)}
                      className="studio-input w-full px-2 py-1.5 text-[11px]"
                    />
                    <button
                      type="button"
                      data-testid="mail-schedule-confirm-btn"
                      disabled={!scheduleDatetime}
                      onClick={() => triggerSend('sent', new Date(scheduleDatetime).toISOString())}
                      className="w-full py-1.5 rounded-[6px] bg-[#0052FF] hover:bg-[#0345D6] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {t('composer.scheduleSendBtn')}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Insert Link Mini-Modal */}
      {linkModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[#0B1F5C]/40" onClick={() => setLinkModalOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-[8px] p-4 space-y-3 text-xs">
            <div className="font-bold text-sm">{t('composer.linkModal.title')}</div>
            <input
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
              placeholder={t('composer.linkModal.labelPlaceholder')}
              className="studio-input w-full px-3 py-1.5 text-xs"
            />
            <input
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://..."
              className="studio-input w-full px-3 py-1.5 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLinkModalOpen(false)} className="px-3 py-1.5 rounded-[6px] border cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                {t('composer.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const safeUrl = linkUrl.trim();
                  if (/^https?:\/\//i.test(safeUrl)) {
                    const txt = linkLabel.trim() || safeUrl;
                    insertHtmlAtCursor(`<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${txt}</a>`);
                  }
                  setLinkModalOpen(false);
                }}
                className="studio-btn-primary px-3 py-1.5 text-xs cursor-pointer"
              >
                {t('composer.linkModal.insertBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Insert Event Mini-Modal */}
      {eventModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[#0B1F5C]/40" onClick={() => setEventModalOpen(false)}>
          <form onSubmit={handleInsertCalendarEvent} onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-[8px] p-4 space-y-3 text-xs">
            <div className="font-bold text-sm">{t('composer.eventModal.title')}</div>
            <input
              required
              value={eventTitle}
              onChange={(e) => setEventTitle(e.target.value)}
              placeholder={t('composer.eventModal.titlePlaceholder')}
              className="studio-input w-full px-3 py-1.5 text-xs"
            />
            <div className="grid grid-cols-3 gap-2">
              <input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} className="studio-input px-2 py-1.5 text-xs" />
              <input type="time" value={eventStart} onChange={(e) => setEventStart(e.target.value)} className="studio-input px-2 py-1.5 text-xs" />
              <input type="time" value={eventEnd} onChange={(e) => setEventEnd(e.target.value)} className="studio-input px-2 py-1.5 text-xs" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEventModalOpen(false)} className="px-3 py-1.5 rounded-[6px] border cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                {t('composer.cancel')}
              </button>
              <button type="submit" className="studio-btn-primary px-3 py-1.5 text-xs cursor-pointer">
                {t('composer.eventModal.submitBtn')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Email Preview Overlay */}
      {previewOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[#0B1F5C]/45" onClick={() => setPreviewOpen(false)}>
          <div
            data-testid="mail-preview-modal"
            onClick={(e) => e.stopPropagation()}
            className="studio-popover w-full max-w-2xl max-h-[82vh] rounded-[8px] flex flex-col overflow-hidden"
          >
            <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-hairline)' }}>
              <span className="text-sm font-bold">{t('composer.previewModal.title')}</span>
              <button type="button" onClick={() => setPreviewOpen(false)} className="p-1 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3 text-xs">
              <div className="text-base font-extrabold">{subject.trim() || t('composer.noSubject')}</div>
              <div className="space-y-0.5 pb-3 border-b" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                <div>{t('composer.fromLabel')}: {identities.find((i) => i.id === senderAccountId)?.label || identities[0]?.label}</div>
                <div>{t('composer.toLabel')}: {[...toList, ...parseEmailsInput(toDraft)].join(', ') || '—'}</div>
              </div>
              <div
                className="text-sm leading-relaxed"
                dangerouslySetInnerHTML={{ __html: editorRef.current?.innerHTML || initialBodyHtml || `<p>${t('composer.previewModal.emptyBody')}</p>` }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
