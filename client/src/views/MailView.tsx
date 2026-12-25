import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Inbox,
  Flag,
  Send,
  FileEdit,
  Archive,
  Trash2,
  Search,
  Plus,
  Share2,
  CheckSquare,
  Paperclip,
  ArrowLeft,
  X,
  MailOpen,
  Mail,
  Reply,
  ReplyAll,
  Forward,
  RefreshCw,
  PanelLeft,
  Settings,
  Layers,
  FileText,
  Globe,
  CheckCircle2,
  AlertTriangle,
  Clock,
  RotateCcw,
  ShieldAlert,
  Folder,
  FolderPlus,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  Bookmark,
  CalendarOff,
  Printer,
  Download,
  Pin,
  PinOff,
  AlarmClock,
  Tag,
  CalendarPlus,
  Check,
  HelpCircle,
  Pencil,
} from 'lucide-react';
import { api, formatBytes, formatDateShort, formatTimeShort, withAuthUrl } from '../api';
import { commsExtApi } from '../api/commsExt';
import { vnTodayIso } from '../utils/vnDate';
import { CloudPickerModal } from '../components/chat/CloudPickerModal';
import { LarkMailComposer, parseFromSender } from '../components/mail/LarkMailComposer';
import { MailAccountModal } from '../components/mail/MailAccountModal';
import { MotionDrawer, SegmentedTabs } from '../components/ui';
import type {
  Channel,
  CloudFile,
  EmailItem,
  FileRecord,
  MailAccountItem,
  MailAttachmentHubItem,
  MailFolderItem,
  MailIdentity,
  MailLabelItem,
  MailOAuthProviderStatus,
  MailProviderPreset,
  NavTab,
  User,
} from '../types';
import { escapeHtml, mailBodyAsHtml, sanitizeMailHtml } from '../utils/mailHtml';

interface MailViewProps {
  users: User[];
  currentUser?: User | null;
  channels: Channel[];
  cloudFiles: CloudFile[];
  activeChannelId: string;
  onUnreadCountChange: (count: number) => void;
  onNavigateTab: (tab: NavTab) => void;
  onPreviewFile?: (file: FileRecord) => void;
  initialEmailId?: string | null;
  onClearInitialEmailId?: () => void;
}

const SYSTEM_FOLDERS = [
  { id: 'inbox', labelKey: 'folders.inbox', icon: Inbox },
  { id: 'starred', labelKey: 'folders.starred', icon: Flag },
  { id: 'snoozed', labelKey: 'folders.snoozed', icon: AlarmClock },
  { id: 'outbox', labelKey: 'folders.outbox', icon: Send },
  { id: 'drafts', labelKey: 'folders.drafts', icon: FileEdit },
  { id: 'scheduled', labelKey: 'folders.scheduled', icon: Clock },
  { id: 'sent', labelKey: 'folders.sent', icon: Send },
  { id: 'archive', labelKey: 'folders.archive', icon: Archive },
  { id: 'attachments', labelKey: 'folders.attachments', icon: Paperclip },
  { id: 'trash', labelKey: 'folders.trash', icon: Trash2 },
  { id: 'spam', labelKey: 'folders.spam', icon: ShieldAlert },
] as const;

const MAIL_PAGE_SIZE = 50;
const MAIL_PAGE_MAX = 200;
const LABEL_COLORS = ['#0052FF', '#0E9F6E', '#D97706', '#DC2626', '#7C3AED', '#0891B2', '#475569'];
const SEARCH_OPERATORS = [
  { token: 'from:', label: 'from:' },
  { token: 'to:', label: 'to:' },
  { token: 'subject:', label: 'subject:' },
  { token: 'has:attachment', label: 'has:attachment' },
  { token: 'is:unread', label: 'is:unread' },
  { token: 'label:', label: 'label:' },
  { token: 'after:', label: 'after:' },
  { token: 'before:', label: 'before:' },
];

const FILTER_OPTIONS = [
  { id: '', labelKey: 'filters.all' },
  { id: 'unread', labelKey: 'filters.unread' },
  { id: 'flagged', labelKey: 'filters.flagged' },
  { id: 'high', labelKey: 'filters.high' },
  { id: 'attachments', labelKey: 'filters.attachments' },
] as const;

function cloudToPreviewRecord(f: CloudFile): FileRecord {
  const mime = f.mime_type || 'application/octet-stream';
  return {
    id: f.id,
    original_name: f.name,
    stored_name: f.name,
    mime_type: mime,
    size_bytes: f.size_bytes || 0,
    category: mime.startsWith('image/') ? 'media' : 'doc',
    url: withAuthUrl(`/api/cloud/files/${f.id}/raw`),
    created_at: f.updated_at || f.created_at,
  };
}

function mergeEmailArrays(base: string[], extra?: string[]): string[] {
  const merged: string[] = [];
  for (const item of [...base, ...(extra || [])]) {
    const clean = String(item || '').trim();
    if (clean && !merged.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      merged.push(clean);
    }
  }
  return merged;
}

export const MailView: React.FC<MailViewProps> = ({
  users,
  currentUser,
  channels,
  cloudFiles,
  activeChannelId,
  onUnreadCountChange,
  onNavigateTab,
  onPreviewFile,
  initialEmailId,
  onClearInitialEmailId,
}) => {
  const { t } = useTranslation('mail');
  const [folder, setFolder] = useState<string>('inbox');
  const [listFilter, setListFilter] = useState<string>('');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [emails, setEmails] = useState<EmailItem[]>([]);
  const [counts, setCounts] = useState<any>({});
  const [customFolders, setCustomFolders] = useState<MailFolderItem[]>([]);
  const [customFoldersOpen, setCustomFoldersOpen] = useState(true);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [identities, setIdentities] = useState<MailIdentity[]>([]);
  const [mailAccounts, setMailAccounts] = useState<MailAccountItem[]>([]);
  const [mailProviders, setMailProviders] = useState<MailProviderPreset[]>([]);
  const [mailOAuthStatus, setMailOAuthStatus] = useState<Record<string, MailOAuthProviderStatus>>({});
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [accountsOpen, setAccountsOpen] = useState(true);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<MailAccountItem | null>(null);
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false);

  const [mailLabels, setMailLabels] = useState<MailLabelItem[]>([]);
  const [labelsOpen, setLabelsOpen] = useState(true);
  const [creatingLabel, setCreatingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState('#0052FF');
  const [editingLabel, setEditingLabel] = useState<MailLabelItem | null>(null);
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false);

  const [searchHelpOpen, setSearchHelpOpen] = useState(false);
  const [snoozePopoverOpen, setSnoozePopoverOpen] = useState(false);
  const [snoozeCustomDt, setSnoozeCustomDt] = useState('');
  const [undoSendSeconds, setUndoSendSeconds] = useState<number>(10);
  const [pendingUndoMail, setPendingUndoMail] = useState<{ email: EmailItem; remaining: number } | null>(null);
  const [composeMode, setComposeMode] = useState<'new' | 'reply' | 'forward'>('new');
  const [composeLabels, setComposeLabels] = useState<string[]>([]);

  // Composer state
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeSessionKey, setComposeSessionKey] = useState(0);
  const [senderAccountId, setSenderAccountId] = useState<string>('self');
  const [fromInput, setFromInput] = useState<string>('');
  const [toList, setToList] = useState<string[]>([]);
  const [ccList, setCcList] = useState<string[]>([]);
  const [bccList, setBccList] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [priority, setPriority] = useState<'normal' | 'high'>('normal');
  const [separateSend, setSeparateSend] = useState(false);
  const [readReceipt, setReadReceipt] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<CloudFile[]>([]);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);

  // Thread grouping, Rules, Signatures, Templates
  const [threadGrouped, setThreadGrouped] = useState(false);
  const [templates, setTemplates] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]);
  const [signatures, setSignatures] = useState<any[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'rules' | 'signatures' | 'templates' | 'ooo'>('rules');
  const [oooEnabled, setOooEnabled] = useState(false);
  const [oooStartDate, setOooStartDate] = useState('');
  const [oooEndDate, setOooEndDate] = useState('');
  const [oooSubject, setOooSubject] = useState(() => t('settings.ooo.defaultSubject'));
  const [oooMessageHtml, setOooMessageHtml] = useState('');
  const [ruleName, setRuleName] = useState('');
  const [ruleMatchMode, setRuleMatchMode] = useState<'all' | 'any'>('all');
  const [ruleConditions, setRuleConditions] = useState<
    Array<{
      field: 'subject' | 'sender' | 'to' | 'body' | 'has_attachment' | 'attachment_name';
      operator: 'contains' | 'not_contains' | 'equals' | 'is';
      value: string;
    }>
  >([{ field: 'subject', operator: 'contains', value: '' }]);
  const [ruleActions, setRuleActions] = useState<
    Array<{
      type: 'label' | 'archive' | 'star' | 'mark_read' | 'pin' | 'spam' | 'folder';
      value: string;
    }>
  >(() => [{ type: 'label', value: t('settings.rules.defaultLabelValue') }]);
  const [sigName, setSigName] = useState('');
  const [sigContent, setSigContent] = useState('');
  const [sigDefault, setSigDefault] = useState(true);
  const [sigAccountId, setSigAccountId] = useState('');
  const [sigApplyReply, setSigApplyReply] = useState(true);
  const [sigApplyForward, setSigApplyForward] = useState(true);
  const [tplName, setTplName] = useState('');
  const [tplSubject, setTplSubject] = useState('');
  const [tplBody, setTplBody] = useState('');

  // Inline Reply + Thread/Forward context + Bulk select + Share
  const [replyText, setReplyText] = useState('');
  const [composeThreadId, setComposeThreadId] = useState<string | null>(null);
  const [composeInReplyTo, setComposeInReplyTo] = useState<string | null>(null);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [threadMessages, setThreadMessages] = useState<EmailItem[]>([]);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [retryingOutboxId, setRetryingOutboxId] = useState<string | null>(null);
  const [attachmentsHub, setAttachmentsHub] = useState<MailAttachmentHubItem[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [mailCursor, setMailCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const mailLoadSeqRef = useRef(0);
  const mailViewKeyRef = useRef('');
  const emailsRef = useRef<EmailItem[]>([]);
  emailsRef.current = emails;

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  };

  const loadMail = async (
    targetFolder = folder,
    targetQ = search,
    targetFilter = listFilter,
    targetAccount = selectedAccountId,
  ) => {
    if (targetFolder === 'attachments') {
      setAttachmentsLoading(true);
      try {
        const res = await api.getMailAttachments(targetQ);
        setAttachmentsHub(res.attachments || []);
      } finally {
        setAttachmentsLoading(false);
      }
      return;
    }
    const viewKey = `${targetFolder}|${targetFilter}|${targetAccount}`;
    const keepLoaded = !targetQ && mailViewKeyRef.current === viewKey;
    const limit = targetQ ? undefined : Math.min(MAIL_PAGE_MAX, Math.max(MAIL_PAGE_SIZE, keepLoaded ? emailsRef.current.length : 0));
    const seq = ++mailLoadSeqRef.current;
    setLoading(true);
    try {
      const res = await api.getEmails(targetFolder, targetQ, targetFilter, targetAccount, limit ? { limit } : undefined);
      if (seq !== mailLoadSeqRef.current) return;
      mailViewKeyRef.current = targetQ ? '' : viewKey;
      setEmails(res.emails || []);
      setMailCursor(res.next_cursor || null);
      setCounts(res.counts || {});
      onUnreadCountChange(res.counts?.unread || 0);
      if (selectedId && !(res.emails || []).some((e: EmailItem) => e.id === selectedId)) {
        setSelectedId(null);
      }
    } finally {
      if (seq === mailLoadSeqRef.current) setLoading(false);
    }
  };

  const loadMoreMail = async () => {
    if (!mailCursor || loadingMore || search) return;
    const seq = mailLoadSeqRef.current;
    setLoadingMore(true);
    try {
      const res = await api.getEmails(folder, '', listFilter, selectedAccountId, { limit: MAIL_PAGE_SIZE, before: mailCursor });
      if (seq !== mailLoadSeqRef.current) return;
      setEmails((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...(res.emails || []).filter((e: EmailItem) => !seen.has(e.id))];
      });
      setMailCursor(res.next_cursor || null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('list.loadMoreFailed'));
    } finally {
      setLoadingMore(false);
    }
  };

  const onMailListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (mailCursor && !loadingMore && el.scrollHeight - el.scrollTop - el.clientHeight < 240) void loadMoreMail();
  };

  function printEmailMessage(em: EmailItem) {
    const esc = (s: any) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const win = window.open('', '_blank', 'width=820,height=700');
    if (!win) return;
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(em.subject)}</title>
      <style>body{font-family:Inter,Arial,sans-serif;padding:32px;color:#0F172A;line-height:1.6}
      .hdr{border-bottom:1px solid #CBD5E1;padding-bottom:14px;margin-bottom:20px}
      h1{font-size:20px;margin:0 0 8px 0;color:#0B1F5C} .meta{font-size:12px;color:#475569}</style></head><body>
      <div class="hdr"><h1>${esc(em.subject)}</h1>
      <div class="meta"><b>${esc(t('print.from'))}</b> ${esc(em.from_name)} &lt;${esc(em.from_email)}&gt;</div>
      <div class="meta"><b>${esc(t('print.to'))}</b> ${esc((em.to_emails || []).join(', '))}</div>
      <div class="meta"><b>${esc(t('print.time'))}</b> ${esc(formatDateShort(em.created_at))} ${esc(formatTimeShort(em.created_at))}</div></div>
      <div>${em.body_html ? em.body_html.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '') : `<pre style="white-space:pre-wrap;font-family:inherit">${esc(em.body)}</pre>`}</div>
      <script>window.onload=()=>window.print();</script></body></html>`);
    win.document.close();
  }

  useEffect(() => {
    setCheckedIds([]);
    const t = window.setTimeout(() => {
      loadMail(folder, search, listFilter, selectedAccountId);
    }, 100);
    return () => clearTimeout(t);
  }, [folder, search, listFilter, selectedAccountId]);

  useEffect(() => {
    if (!initialEmailId) return;
    const found = emails.find((e) => e.id === initialEmailId);
    if (found) {
      void selectEmail(found);
      onClearInitialEmailId?.();
      return;
    }
    if (loading) return;
    let cancelled = false;
    api
      .patchEmail(initialEmailId, { is_read: true })
      .then((em) => {
        if (cancelled || !em) return;
        if (em.folder && em.folder !== folder) {
          setFolder(em.folder);
        } else {
          setEmails((prev) => (prev.some((x) => x.id === em.id) ? prev : [em, ...prev]));
        }
        setSelectedId(em.id);
        onClearInitialEmailId?.();
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          showToast(err instanceof Error ? err.message : t('errors.openSelectedFailed'));
          onClearInitialEmailId?.();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialEmailId, emails, loading]);

  useEffect(() => {
    const onMailEvent = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      const { type, payload } = detail;
      if (!payload) return;
      if (type === 'mail:created') {
        if (payload.folder === folder) {
          setEmails((prev) => (prev.some((em) => em.id === payload.id) ? prev : [payload, ...prev]));
        }
      } else if (type === 'mail:updated') {
        setEmails((prev) => {
          const exists = prev.some((em) => em.id === payload.id);
          if (payload.folder && payload.folder !== folder) {
            return prev.filter((em) => em.id !== payload.id);
          }
          if (!exists && payload.folder === folder) {
            return [payload, ...prev];
          }
          return prev.map((em) => (em.id === payload.id ? payload : em));
        });
      } else if (type === 'mail:deleted') {
        setEmails((prev) => prev.filter((em) => em.id !== payload.id));
      }
    };
    window.addEventListener('ekoflow:mail-event', onMailEvent);
    return () => window.removeEventListener('ekoflow:mail-event', onMailEvent);
  }, [folder]);

  async function loadMailExtras() {
    try {
      const [tpls, rls, sigs, flds, lbls, prefs, idns, accs, provs, oauthSt] = await Promise.all([
        api.getMailTemplates(),
        commsExtApi.getMailRules(),
        commsExtApi.getMailSignatures(),
        api.getMailFolders(),
        api.getMailLabels(),
        api.getMailPreferences(),
        api.getMailIdentities(),
        api.getMailAccounts(),
        api.getMailProviders(),
        api.getMailOAuthStatus(),
      ]);
      setTemplates(Array.isArray(tpls) ? tpls : []);
      setRules(Array.isArray(rls) ? rls : []);
      setSignatures(Array.isArray(sigs) ? sigs : []);
      setCustomFolders(Array.isArray(flds?.folders) ? flds.folders : []);
      setMailLabels(Array.isArray(lbls?.labels) ? lbls.labels : []);
      if (typeof prefs?.undo_send_seconds === 'number') setUndoSendSeconds(prefs.undo_send_seconds);
      setMailAccounts(Array.isArray(accs?.accounts) ? accs.accounts : []);
      setMailProviders(Array.isArray(provs?.providers) ? provs.providers : []);
      setMailOAuthStatus(oauthSt?.providers || {});
      if (Array.isArray(idns?.identities) && idns.identities.length > 0) {
        setIdentities(idns.identities);
        setFromInput((prev) => prev || idns.identities[0].label);
      } else if (currentUser) {
        const defIdn = {
          id: 'self',
          name: currentUser.name,
          email: currentUser.email,
          label: `${currentUser.name} <${currentUser.email}>`,
          is_default: true,
        };
        setIdentities([defIdn]);
        setFromInput((prev) => prev || defIdn.label);
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.loadExtrasFailed'));
    }
  }

  function pickSignatureForContext(accountId: string, mode: 'new' | 'reply' | 'forward', sigList = signatures) {
    const targetAcc = accountId === 'self' || accountId === 'custom' ? null : accountId;
    const eligible = sigList.filter((s) => {
      if (mode === 'reply' && s.apply_on_reply === false) return false;
      if (mode === 'forward' && s.apply_on_forward === false) return false;
      return true;
    });
    const matched =
      eligible.find((s) => (targetAcc ? s.account_id === targetAcc && s.is_default : !s.account_id && s.is_default)) ||
      eligible.find((s) => (targetAcc ? s.account_id === targetAcc : !s.account_id)) ||
      eligible.find((s) => !s.account_id && s.is_default) ||
      eligible[0];
    if (!matched?.content) return { text: '', html: '' };
    const txt = `\n\n--\n${matched.content}`;
    const esc = String(matched.content)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
    const html = `<div data-eko-sig="1" style="margin-top:16px;padding-top:10px;border-top:1px solid #e2e8f0;color:#5B6785;font-size:12px;">${esc}</div>`;
    return { text: txt, html };
  }

  useEffect(() => {
    if (!pendingUndoMail) return;
    const iv = window.setInterval(() => {
      setPendingUndoMail((prev) => {
        if (!prev) return null;
        if (prev.remaining <= 1) {
          window.setTimeout(() => loadMail(folder, search, listFilter, selectedAccountId), 350);
          return null;
        }
        return { ...prev, remaining: prev.remaining - 1 };
      });
    }, 1000);
    return () => clearInterval(iv);
  }, [Boolean(pendingUndoMail), pendingUndoMail?.email?.id]);

  function resolveSenderIdentity(em?: EmailItem | null): MailIdentity | null {
    if (em) {
      const byAccId = identities.find((i) => i.id === (em.account_id || em.sender_account_id));
      if (byAccId) return byAccId;
      const toLower = (em.to_emails || []).map((a) => String(a || '').toLowerCase());
      const byRecipient = identities.find((i) => toLower.includes(i.email.toLowerCase()));
      if (byRecipient) return byRecipient;
    }
    if (selectedAccountId && selectedAccountId !== 'internal') {
      const selectedIdn = identities.find((i) => i.id === selectedAccountId);
      if (selectedIdn) return selectedIdn;
    }
    return identities[0] || null;
  }

  useEffect(() => {
    loadMailExtras();
  }, [currentUser?.id]);

  function openNewCompose() {
    setEditingDraftId(null);
    setComposeThreadId(null);
    setComposeInReplyTo(null);
    setComposeMode('new');
    setComposeLabels([]);
    const chosenIdn = resolveSenderIdentity(null);
    const chosenId = chosenIdn?.id || 'self';
    setSenderAccountId(chosenId);
    setFromInput(chosenIdn?.label || (currentUser ? `${currentUser.name} <${currentUser.email}>` : ''));
    setToList([]);
    setCcList([]);
    setBccList([]);
    setSubject('');
    const sig = pickSignatureForContext(chosenId, 'new');
    setBodyText(sig.text);
    setBodyHtml(sig.html ? `<p><br/></p>${sig.html}` : '');
    setPriority('normal');
    setSeparateSend(false);
    setReadReceipt(false);
    setAttachedFiles([]);
    setComposeSessionKey((k) => k + 1);
    setComposeOpen(true);
    setMobileFoldersOpen(false);
  }

  const threadGroups = useMemo(() => {
    if (!threadGrouped) return emails.map((em) => ({ email: em, count: 1 }));
    const byThread = new Map<string, EmailItem[]>();
    for (const em of emails) {
      const key = em.thread_id || em.subject.replace(/^Re:\s*/i, '');
      const list = byThread.get(key) || [];
      list.push(em);
      byThread.set(key, list);
    }
    return Array.from(byThread.values()).map((items) => ({
      email: items[0],
      count: items.length,
    }));
  }, [emails, threadGrouped]);

  const selectedEmail = emails.find((e) => e.id === selectedId) || null;
  const selectedThreadMessages = useMemo(() => {
    if (!selectedEmail) return [];
    if (!threadGrouped) return [selectedEmail];
    if (threadMessages.length > 0 && threadMessages.some((m) => m.thread_id === selectedEmail.thread_id)) {
      return threadMessages;
    }
    const key = selectedEmail.thread_id || selectedEmail.subject.replace(/^Re:\s*/i, '');
    return emails
      .filter((e) => (e.thread_id || e.subject.replace(/^Re:\s*/i, '')) === key)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [selectedEmail, threadGrouped, emails, threadMessages]);

  useEffect(() => {
    let active = true;
    if (!selectedEmail?.thread_id || !threadGrouped) {
      setThreadMessages([]);
      return;
    }
    api
      .getEmailThread(selectedEmail.thread_id)
      .then((res) => {
        if (active && Array.isArray(res?.messages)) setThreadMessages(res.messages);
      })
      .catch(() => {
        if (active) setThreadMessages([]);
      });
    return () => {
      active = false;
    };
  }, [selectedEmail?.id, selectedEmail?.thread_id, threadGrouped]);

  async function selectEmail(em: EmailItem) {
    setSelectedId(em.id);
    if (!em.is_read) {
      const updated = await api.patchEmail(em.id, { is_read: true });
      setEmails((prev) => prev.map((x) => (x.id === em.id ? updated : x)));
      const nextUnread = Math.max(0, (counts.unread || 1) - 1);
      setCounts((c: any) => ({ ...c, unread: nextUnread }));
      onUnreadCountChange(nextUnread);
    }
  }

  async function handleComposerSend(opts: {
    targetFolder: 'sent' | 'drafts';
    scheduledAt?: string | null;
    extraTo?: string[];
    extraCc?: string[];
    extraBcc?: string[];
    latestText?: string;
    latestHtml?: string;
  }) {
    const finalTo = mergeEmailArrays(toList, opts.extraTo);
    const finalCc = mergeEmailArrays(ccList, opts.extraCc);
    const finalBcc = mergeEmailArrays(bccList, opts.extraBcc);
    const finalText = opts.latestText ?? bodyText;
    const finalHtml = opts.latestHtml ?? bodyHtml;
    if (!subject.trim() && opts.targetFolder === 'sent') {
      showToast(t('composer.subjectRequired'));
      return;
    }

    const parsedFrom = parseFromSender(fromInput);
    const matchedIdentity = identities.find(
      (idn) =>
        idn.id === senderAccountId ||
        idn.label.toLowerCase() === fromInput.trim().toLowerCase() ||
        (parsedFrom.email && idn.email.toLowerCase() === parsedFrom.email.toLowerCase()),
    );
    if (!matchedIdentity && parsedFrom.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsedFrom.email)) {
      showToast(t('composer.invalidFromEmail'));
      return;
    }

    const resolvedSenderId =
      matchedIdentity && matchedIdentity.id !== 'self' ? matchedIdentity.id : null;
    const resolvedFromEmail = matchedIdentity ? matchedIdentity.email : parsedFrom.email || undefined;
    const resolvedFromName = matchedIdentity
      ? matchedIdentity.name
      : parsedFrom.name || (parsedFrom.email ? currentUser?.name : undefined);

    let sent: any = null;
    try {
      if (opts.targetFolder === 'drafts' && editingDraftId) {
        sent = await api.patchEmail(editingDraftId, {
          subject: subject.trim() || t('composer.noSubject'),
          body: finalText,
          body_html: finalHtml,
          priority,
          folder: 'drafts',
          labels: composeLabels,
          cloud_files: attachedFiles,
        });
      } else {
        sent = await api.sendEmail({
          to_emails: finalTo,
          cc_emails: finalCc,
          bcc_emails: finalBcc,
          subject: subject.trim() || t('composer.noSubject'),
          body: finalText,
          body_html: finalHtml,
          priority,
          folder: opts.targetFolder,
          scheduled_at: opts.scheduledAt || null,
          undo_delay_sec: opts.targetFolder === 'sent' && !opts.scheduledAt ? undoSendSeconds : 0,
          separate_send: separateSend,
          read_receipt: readReceipt,
          sender_account_id: resolvedSenderId,
          from_email: resolvedFromEmail,
          from_name: resolvedFromName,
          labels: composeLabels,
          cloud_files: attachedFiles,
          thread_id: composeThreadId || undefined,
          in_reply_to: composeInReplyTo || undefined,
          draft_id: opts.targetFolder === 'sent' && editingDraftId ? editingDraftId : undefined,
        });
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.sendFailed'));
      return;
    }

    setComposeOpen(false);
    setEditingDraftId(null);
    setComposeThreadId(null);
    setComposeInReplyTo(null);
    setComposeLabels([]);
    if (opts.scheduledAt) {
      showToast(t('toasts.scheduled'));
    } else if (sent?.folder === 'outbox') {
      setPendingUndoMail({ email: sent, remaining: sent.undo_delay_sec || undoSendSeconds || 10 });
    } else if (sent?.delivery_status === 'failed') {
      showToast(sent.external_error || t('errors.sendExternalFailed'));
    } else if (sent?.delivery_status === 'sent_external') {
      showToast(t('toasts.sentExternal'));
    } else {
      showToast(opts.targetFolder === 'sent' ? t('toasts.sent') : t('toasts.savedDraft'));
    }
    loadMail(folder, search, listFilter);
  }

  async function handleQuickReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEmail || !replyText.trim()) return;
    try {
      const replyIdentity = resolveSenderIdentity(selectedEmail);
      const replyAccId = replyIdentity?.id || 'self';
      const sig = pickSignatureForContext(replyAccId, 'reply');
      const fullReplyText = sig.text ? `${replyText.trim()}${sig.text}` : replyText.trim();
      const sent = await api.sendEmail({
        to_emails: [selectedEmail.from_email],
        subject: selectedEmail.subject.startsWith('Re:') ? selectedEmail.subject : `Re: ${selectedEmail.subject}`,
        body: fullReplyText,
        folder: 'sent',
        undo_delay_sec: undoSendSeconds,
        sender_account_id: replyIdentity && replyIdentity.id !== 'self' ? replyIdentity.id : null,
        from_email: replyIdentity?.email,
        from_name: replyIdentity?.name,
        thread_id: selectedEmail.thread_id,
        in_reply_to: selectedEmail.message_id || undefined,
        labels: [],
      });
      setReplyText('');
      if (sent?.folder === 'outbox') {
        setPendingUndoMail({ email: sent, remaining: sent.undo_delay_sec || undoSendSeconds || 10 });
      } else {
        showToast(
          sent?.delivery_status === 'failed'
            ? sent.external_error || t('errors.replyExternalFailed')
            : t('toasts.repliedTo', { name: selectedEmail.from_name }),
        );
      }
      loadMail(folder, search, listFilter);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : t('errors.replyFailed'));
    }
  }

  function openReplyAll(em: EmailItem) {
    const uniqueRecipients = Array.from(
      new Set([em.from_email, ...(em.to_emails || []), ...(em.cc_emails || [])].filter(Boolean)),
    );
    const replyIdentity = resolveSenderIdentity(em);
    const replyAccId = replyIdentity?.id || 'self';
    setComposeMode('reply');
    setComposeLabels([]);
    setEditingDraftId(null);
    setSenderAccountId(replyAccId);
    setFromInput(replyIdentity?.label || (currentUser ? `${currentUser.name} <${currentUser.email}>` : ''));
    setToList([em.from_email].filter(Boolean));
    setCcList(uniqueRecipients.filter((a) => a.toLowerCase() !== em.from_email.toLowerCase()));
    setBccList([]);
    setSubject(em.subject.startsWith('Re:') ? em.subject : `Re: ${em.subject}`);
    setComposeThreadId(em.thread_id);
    setComposeInReplyTo(em.message_id || null);
    const sig = pickSignatureForContext(replyAccId, 'reply');
    const quoteText = `${sig.text}\n\n${t('composer.originalMessageHeader', { name: em.from_name })}\n${em.body}`;
    setBodyText(quoteText);
    setBodyHtml(`<p><br/></p>${sig.html}<blockquote data-eko-quote="1" style="border-left:2px solid #0052FF;padding-left:10px;color:#5B6785;"><div><b>${t('composer.quotedFrom', { name: escapeHtml(em.from_name) })}</b></div><div>${mailBodyAsHtml(em)}</div></blockquote>`);
    setComposeSessionKey((k) => k + 1);
    setComposeOpen(true);
  }

  function openForward(em: EmailItem) {
    const fwdIdentity = resolveSenderIdentity(em);
    const fwdAccId = fwdIdentity?.id || 'self';
    setComposeMode('forward');
    setComposeLabels([]);
    setEditingDraftId(null);
    setSenderAccountId(fwdAccId);
    setFromInput(fwdIdentity?.label || (currentUser ? `${currentUser.name} <${currentUser.email}>` : ''));
    setToList([]);
    setCcList([]);
    setBccList([]);
    setSubject(em.subject.startsWith('Fwd:') ? em.subject : `Fwd: ${em.subject}`);
    setComposeThreadId(null);
    setComposeInReplyTo(null);
    setAttachedFiles(em.cloud_files || []);
    const sig = pickSignatureForContext(fwdAccId, 'forward');
    const fwdText = `${sig.text}\n\n${t('composer.forwardedHeader')}\n${t('print.from')} ${em.from_name} <${em.from_email}>\n${t('composer.forwardedSubject', { subject: em.subject })}\n\n${em.body}`;
    setBodyText(fwdText);
    setBodyHtml(`<p><br/></p>${sig.html}<div data-eko-quote="1" style="border-top:1px solid #e2e8f0;padding-top:10px;color:#5B6785;font-size:12px;"><div><b>${t('composer.forwardedHeader')}</b></div><div>${t('print.from')} ${escapeHtml(em.from_name)} &lt;${escapeHtml(em.from_email)}&gt;</div><div>${t('composer.forwardedSubject', { subject: escapeHtml(em.subject) })}</div><br/>${mailBodyAsHtml(em)}</div>`);
    setComposeSessionKey((k) => k + 1);
    setComposeOpen(true);
  }

  function openResumeDraft(em: EmailItem) {
    setEditingDraftId(em.id);
    const matchedIdn = identities.find(
      (i) => i.id === (em.sender_account_id || 'self') || i.email.toLowerCase() === String(em.from_email || '').toLowerCase(),
    );
    setSenderAccountId(matchedIdn ? matchedIdn.id : 'custom');
    setFromInput(
      matchedIdn?.label ||
        (em.from_email ? `${em.from_name || ''} <${em.from_email}>`.trim() : identities[0]?.label || ''),
    );
    setToList(em.to_emails || []);
    setCcList(em.cc_emails || []);
    setBccList(em.bcc_emails || []);
    setSubject(em.subject || '');
    setBodyText(em.body || '');
    setBodyHtml(em.body_html ? sanitizeMailHtml(em.body_html) : '');
    setPriority(em.priority || 'normal');
    setSeparateSend(Boolean(em.separate_send));
    setReadReceipt(Boolean(em.read_receipt));
    setAttachedFiles(em.cloud_files || []);
    setComposeThreadId(em.thread_id || null);
    setComposeInReplyTo(em.in_reply_to || null);
    setComposeSessionKey((k) => k + 1);
    setComposeOpen(true);
  }

  async function handleRetryOutbox(outboxId: string) {
    if (!outboxId || retryingOutboxId) return;
    setRetryingOutboxId(outboxId);
    try {
      const res = await api.retryMailOutbox(outboxId);
      showToast(res?.ok ? t('toasts.retryOutboxSuccess') : res?.error || t('errors.retryOutboxFailed'));
      await loadMail(folder, search, listFilter);
      if (selectedEmail?.thread_id && threadGrouped) {
        const thr = await api.getEmailThread(selectedEmail.thread_id).catch(() => null);
        if (thr?.messages) setThreadMessages(thr.messages);
      }
    } catch (err: any) {
      showToast(err?.message || t('errors.retryOutboxError'));
    } finally {
      setRetryingOutboxId(null);
    }
  }

  async function runBulkAction(action: 'read' | 'archive' | 'spam' | 'delete') {
    if (checkedIds.length === 0) return;
    const targets = [...checkedIds];
    if (action === 'read') {
      await Promise.all(targets.map((id) => api.patchEmail(id, { is_read: true })));
      showToast(t('toasts.bulkMarkedRead', { count: targets.length }));
    } else if (action === 'archive') {
      await Promise.all(targets.map((id) => api.patchEmail(id, { folder: 'archive' })));
      if (selectedId && targets.includes(selectedId)) setSelectedId(null);
      showToast(t('toasts.bulkArchived', { count: targets.length }));
    } else if (action === 'spam') {
      await Promise.all(targets.map((id) => api.patchEmail(id, { folder: 'spam' })));
      if (selectedId && targets.includes(selectedId)) setSelectedId(null);
      showToast(t('toasts.bulkMovedToSpam', { count: targets.length }));
    } else {
      await Promise.all(targets.map((id) => api.deleteEmail(id)));
      if (selectedId && targets.includes(selectedId)) setSelectedId(null);
      showToast(t('toasts.bulkDeleted', { count: targets.length }));
    }
    setCheckedIds([]);
    await loadMail(folder, search, listFilter);
  }

  async function handleCreateCustomFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    const created = await api.createMailFolder({ name: newFolderName.trim() });
    setCustomFolders((prev) => [...prev, created]);
    setNewFolderName('');
    setCreatingFolder(false);
    showToast(t('toasts.folderCreated', { name: created.name }));
  }

  const activeFolderLabel = useMemo(() => {
    if (folder.startsWith('custom:')) {
      const id = folder.slice(7);
      return customFolders.find((f) => f.id === id)?.name || t('customFolders.fallbackName');
    }
    if (folder.startsWith('label:')) {
      return t('labels.activeFilterTitle', { name: folder.slice(6) });
    }
    const matched = SYSTEM_FOLDERS.find((f) => f.id === folder);
    return matched ? t(matched.labelKey) : t('folders.inbox');
  }, [folder, customFolders, t]);

  const folderSidebar = (
    <div className="flex flex-col h-full px-3 py-3 gap-2.5 overflow-y-auto">
      {/* Header Row: Email + Settings */}
      <div className="flex items-start justify-between gap-2 px-0.5">
        <div className="min-w-0">
          <div className="text-[15px] font-extrabold leading-tight">{t('header.title')}</div>
          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {currentUser?.email || 'minhanh@ekotech.io.vn'}
          </div>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="mail-settings-btn"
            onClick={() => {
              setSettingsOpen(true);
              setMobileFoldersOpen(false);
              api
                .getMailOoo()
                .then((ooo) => {
                  setOooEnabled(Boolean(ooo.enabled));
                  setOooStartDate(ooo.start_date || '');
                  setOooEndDate(ooo.end_date || '');
                  setOooSubject(ooo.subject || t('settings.ooo.defaultSubject'));
                  setOooMessageHtml(
                    String(ooo.message_html || '')
                      .replace(/<\/p>\s*<p>/gi, '\n')
                      .replace(/<[^>]+>/g, '')
                      .trim(),
                  );
                })
                .catch((err: unknown) => {
                  const msg = err instanceof Error ? err.message : t('errors.loadOooFailed');
                  showToast(msg);
                });
            }}
            title={t('header.settingsTooltip')}
            className="p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMobileFoldersOpen(false)}
            className="md:hidden p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Left Rail Search Box matching Lark Screenshot #1 */}
      <div className="space-y-1">
        <div
          className="flex items-center gap-1.5 px-2.5 h-8 rounded-[6px] border"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="mail-search-input"
            placeholder={t('search.placeholder')}
            className="bg-transparent outline-none text-xs w-full"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            data-testid="mail-search-operators-btn"
            onClick={() => setSearchHelpOpen((v) => !v)}
            className={`p-0.5 rounded-[4px] cursor-pointer ${searchHelpOpen ? 'text-[#0052FF]' : 'text-[var(--text-muted)]'}`}
            title={t('search.operatorsTooltip')}
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
        {searchHelpOpen && (
          <div className="flex flex-wrap gap-1 px-0.5 py-1" data-testid="mail-search-operators-bar">
            {SEARCH_OPERATORS.map((op) => (
              <button
                key={op.token}
                type="button"
                onClick={() => setSearch((prev) => (prev.trim() ? `${prev.trim()} ${op.token}` : op.token))}
                className="px-1.5 py-0.5 rounded-[4px] border text-[10px] font-medium hover:border-[#0052FF] hover:text-[#0052FF] cursor-pointer"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
              >
                {op.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Crisp 6px Primary "+ Soạn" Button */}
      <button
        type="button"
        onClick={openNewCompose}
        data-testid="mail-compose-btn"
        className="w-full h-[34px] rounded-[6px] bg-[#0052FF] hover:bg-[#0345D6] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs transition shrink-0"
      >
        <Plus className="w-4 h-4" /> {t('actions.compose')}
      </button>

      {/* System Folders */}
      <div className="space-y-0.5 pt-0.5">
        {SYSTEM_FOLDERS.map((f) => {
          const Icon = f.icon;
          const active = folder === f.id;
          const badge = f.id === 'inbox' ? counts.unread || counts.inbox : counts[f.id];
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setFolder(f.id);
                setSelectedId(null);
                setMobileFoldersOpen(false);
              }}
              data-testid={`mail-folder-${f.id}`}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[6px] text-[12.5px] font-medium cursor-pointer ${
                active ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
              style={!active ? { color: 'var(--text-primary)' } : undefined}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate">{t(f.labelKey)}</span>
              </span>
              {badge > 0 && (
                <span className="text-[11px] font-num tabular-nums" style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }}>
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Connected Mailboxes (Outlook-style Unified Inbox + Per-Account Switcher) */}
      <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="flex items-center justify-between px-1">
          <button
            type="button"
            onClick={() => setAccountsOpen((v) => !v)}
            className="flex items-center gap-1 text-[11.5px] font-bold cursor-pointer py-1"
            style={{ color: 'var(--text-secondary)' }}
          >
            {accountsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>{t('accounts.sectionTitle')}</span>
          </button>
          <button
            type="button"
            data-testid="mail-add-account-btn"
            onClick={() => {
              setEditingAccount(null);
              setAccountModalOpen(true);
            }}
            className="p-1 rounded-[4px] hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
            title={t('accounts.addTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {accountsOpen && (
          <div className="space-y-0.5">
            <button
              type="button"
              data-testid="mail-account-all"
              onClick={() => {
                setSelectedAccountId('');
                setSelectedId(null);
                setMobileFoldersOpen(false);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[6px] text-[12px] cursor-pointer ${
                selectedAccountId === '' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
              style={selectedAccountId !== '' ? { color: 'var(--text-primary)' } : undefined}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('accounts.allAccounts')}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="mail-account-internal"
              onClick={() => {
                setSelectedAccountId('internal');
                setSelectedId(null);
                setMobileFoldersOpen(false);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[6px] text-[12px] cursor-pointer ${
                selectedAccountId === 'internal' ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
              style={selectedAccountId !== 'internal' ? { color: 'var(--text-primary)' } : undefined}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-[#0B1F5C] shrink-0" />
                <span className="truncate">{t('accounts.internalMailbox')}</span>
              </span>
              {(counts.by_account?.internal || 0) > 0 && (
                <span className="text-[10.5px] font-num tabular-nums opacity-75">{counts.by_account.internal}</span>
              )}
            </button>

            {mailAccounts.map((acc) => {
              const active = selectedAccountId === acc.id;
              const accUnread = counts.by_account?.[acc.id] ?? acc.unread_count ?? 0;
              return (
                <div
                  key={acc.id}
                  data-testid={`mail-account-${acc.id}`}
                  onClick={() => {
                    setSelectedAccountId(acc.id);
                    setSelectedId(null);
                    setMobileFoldersOpen(false);
                  }}
                  className={`group flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-[6px] text-[12px] cursor-pointer ${
                    active ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  style={!active ? { color: 'var(--text-primary)' } : undefined}
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: acc.color || '#0052FF' }} />
                    <span className="truncate" title={acc.email_address}>
                      {acc.email_address}
                    </span>
                    {acc.status === 'reauth_required' ? (
                      <span className="px-1 py-0.2 rounded bg-amber-500/15 text-[#D97706] text-[9px] font-bold shrink-0">
                        {t('accounts.reauthRequired')}
                      </span>
                    ) : acc.auth_type === 'oauth2' ? (
                      <span className="px-1 py-0.2 rounded bg-emerald-500/15 text-[#0E9F6E] text-[9px] font-bold shrink-0">
                        OAuth2
                      </span>
                    ) : null}
                  </span>
                  <span className="flex items-center gap-0.5 shrink-0">
                    {accUnread > 0 && (
                      <span className="text-[10.5px] font-num tabular-nums opacity-75 mr-0.5">{accUnread}</span>
                    )}
                    <button
                      type="button"
                      data-testid={`mail-sync-account-${acc.id}`}
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (syncingAccountId) return;
                        setSyncingAccountId(acc.id);
                        try {
                          const res = await api.syncMailAccount(acc.id);
                          showToast(
                            res.ok
                              ? t('toasts.accountSynced', { count: res.synced || 0, email: acc.email_address })
                              : res.error || t('toasts.syncCompleted'),
                          );
                          await Promise.all([loadMail(folder, search, listFilter, selectedAccountId), loadMailExtras()]);
                        } catch (err: any) {
                          showToast(err?.message || t('errors.imapSyncFailed'));
                        } finally {
                          setSyncingAccountId(null);
                        }
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded-[4px] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                      title={t('accounts.syncNowTooltip')}
                    >
                      <RefreshCw className={`w-3 h-3 ${syncingAccountId === acc.id ? 'animate-spin' : ''}`} />
                    </button>
                    {acc.can_edit && (
                      <button
                        type="button"
                        data-testid={`mail-edit-account-${acc.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingAccount(acc);
                          setAccountModalOpen(true);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded-[4px] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                        title={t('accounts.settingsTooltip')}
                      >
                        <Settings className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible Custom "Thư mục" Section matching Lark Mail Screenshot #1 */}
      <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="flex items-center justify-between px-1">
          <button
            type="button"
            onClick={() => setCustomFoldersOpen((v) => !v)}
            className="flex items-center gap-1 text-[11.5px] font-bold cursor-pointer py-1"
            style={{ color: 'var(--text-secondary)' }}
          >
            {customFoldersOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>{t('customFolders.sectionTitle')}</span>
          </button>
          <button
            type="button"
            data-testid="mail-new-folder-btn"
            onClick={() => {
              setCustomFoldersOpen(true);
              setCreatingFolder((v) => !v);
            }}
            className="p-1 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title={t('customFolders.createTooltip')}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>

        {creatingFolder && (
          <form onSubmit={handleCreateCustomFolder} className="flex items-center gap-1 px-1 pb-1">
            <input
              autoFocus
              value={newFolderName}
              data-testid="mail-new-folder-input"
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t('customFolders.namePlaceholder')}
              className="studio-input flex-1 px-2 py-1 text-xs min-w-0"
            />
            <button type="submit" data-testid="mail-new-folder-save" className="studio-btn-primary px-2 py-1 text-[11px] cursor-pointer">
              {t('actions.save')}
            </button>
          </form>
        )}

        {customFoldersOpen && (
          <div className="space-y-0.5">
            {customFolders.map((cf) => {
              const targetKey = `custom:${cf.id}`;
              const active = folder === targetKey;
              const cfCount = counts.custom?.[cf.id] ?? cf.count ?? 0;
              return (
                <div
                  key={cf.id}
                  className={`group flex items-center justify-between rounded-[6px] px-2.5 py-1.5 text-[12px] cursor-pointer ${
                    active ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  style={!active ? { color: 'var(--text-primary)' } : undefined}
                  onClick={() => {
                    setFolder(targetKey);
                    setSelectedId(null);
                    setMobileFoldersOpen(false);
                  }}
                  data-testid={`mail-custom-folder-${cf.id}`}
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <Folder className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{cf.name}</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {cfCount > 0 && <span className="text-[10.5px] font-num opacity-75">{cfCount}</span>}
                    <button
                      type="button"
                      data-testid={`mail-delete-folder-${cf.id}`}
                      onClick={async (e) => {
                        e.stopPropagation();
                        await api.deleteMailFolder(cf.id);
                        setCustomFolders((prev) => prev.filter((x) => x.id !== cf.id));
                        if (folder === targetKey) setFolder('inbox');
                        showToast(t('toasts.folderDeleted', { name: cf.name }));
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded-[4px] hover:bg-red-500/10 text-[#DC2626] cursor-pointer"
                      title={t('customFolders.deleteTooltip')}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                </div>
              );
            })}
            {customFolders.length === 0 && !creatingFolder && (
              <div className="px-2.5 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('customFolders.empty')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Labels Manager Section */}
      <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="flex items-center justify-between px-1">
          <button
            type="button"
            onClick={() => setLabelsOpen((v) => !v)}
            className="flex items-center gap-1 text-[11.5px] font-bold cursor-pointer py-1"
            style={{ color: 'var(--text-secondary)' }}
          >
            {labelsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>{t('labels.sectionTitle')}</span>
          </button>
          <button
            type="button"
            data-testid="mail-new-label-btn"
            onClick={() => {
              setLabelsOpen(true);
              setEditingLabel(null);
              setNewLabelName('');
              setNewLabelColor('#0052FF');
              setCreatingLabel((v) => !v);
            }}
            className="p-1 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title={t('labels.createTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {(creatingLabel || editingLabel) && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const clean = newLabelName.trim();
              if (!clean) return;
              try {
                if (editingLabel) {
                  const updated = await api.patchMailLabel(editingLabel.id, { name: clean, color: newLabelColor });
                  setMailLabels((prev) => prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
                  if (folder === `label:${editingLabel.name}`) setFolder(`label:${updated.name}`);
                  setEditingLabel(null);
                  await loadMail(folder, search, listFilter, selectedAccountId);
                  showToast(t('toasts.labelUpdated', { name: updated.name }));
                } else {
                  const created = await api.createMailLabel({ name: clean, color: newLabelColor });
                  setMailLabels((prev) => [...prev, created]);
                  setCreatingLabel(false);
                  showToast(t('toasts.labelCreated', { name: created.name }));
                }
                setNewLabelName('');
              } catch (err: unknown) {
                showToast(err instanceof Error ? err.message : t('errors.saveLabelFailed'));
              }
            }}
            className="space-y-1.5 px-1 pb-1"
          >
            <input
              autoFocus
              value={newLabelName}
              data-testid="mail-label-name-input"
              onChange={(e) => setNewLabelName(e.target.value)}
              placeholder={t('labels.namePlaceholder')}
              className="studio-input w-full px-2 py-1 text-xs"
            />
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                {LABEL_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setNewLabelColor(c)}
                    className={`w-3.5 h-3.5 rounded-full cursor-pointer ${newLabelColor === c ? 'ring-2 ring-offset-1 ring-[#0052FF]' : ''}`}
                    style={{ background: c }}
                  />
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setCreatingLabel(false);
                    setEditingLabel(null);
                  }}
                  className="px-1.5 py-0.5 rounded-[4px] border text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {t('actions.cancel')}
                </button>
                <button type="submit" data-testid="mail-label-save-btn" className="studio-btn-primary px-2 py-0.5 text-[10.5px] cursor-pointer">
                  {t('actions.save')}
                </button>
              </div>
            </div>
          </form>
        )}

        {labelsOpen && (
          <div className="space-y-0.5">
            {mailLabels.map((lbl) => {
              const targetKey = `label:${lbl.name}`;
              const active = folder === targetKey;
              const lblCount = counts.labels?.[lbl.name] ?? lbl.count ?? 0;
              return (
                <div
                  key={lbl.id}
                  className={`group flex items-center justify-between rounded-[6px] px-2.5 py-1.5 text-[12px] cursor-pointer ${
                    active ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  style={!active ? { color: 'var(--text-primary)' } : undefined}
                  onClick={() => {
                    setFolder(targetKey);
                    setSelectedId(null);
                    setMobileFoldersOpen(false);
                  }}
                  data-testid={`mail-label-filter-${lbl.id}`}
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: lbl.color || '#0052FF' }} />
                    <span className="truncate">{lbl.name}</span>
                  </span>
                  <span className="flex items-center gap-0.5 shrink-0">
                    {lblCount > 0 && <span className="text-[10.5px] font-num opacity-75 mr-0.5">{lblCount}</span>}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCreatingLabel(false);
                        setEditingLabel(lbl);
                        setNewLabelName(lbl.name);
                        setNewLabelColor(lbl.color || '#0052FF');
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded-[4px] hover:bg-black/10 cursor-pointer"
                      title={t('labels.editTooltip')}
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          await api.deleteMailLabel(lbl.id);
                          setMailLabels((prev) => prev.filter((x) => x.id !== lbl.id));
                          if (folder === targetKey) setFolder('inbox');
                          await loadMail(folder === targetKey ? 'inbox' : folder, search, listFilter, selectedAccountId);
                          showToast(t('toasts.labelDeleted', { name: lbl.name }));
                        } catch (err: unknown) {
                          showToast(err instanceof Error ? err.message : t('errors.deleteLabelFailed'));
                        }
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded-[4px] hover:bg-red-500/10 text-[#DC2626] cursor-pointer"
                      title={t('labels.deleteTooltip')}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                </div>
              );
            })}
            {mailLabels.length === 0 && !creatingLabel && (
              <div className="px-2.5 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('labels.empty')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="h-full flex overflow-hidden relative" style={{ background: 'var(--bg-canvas)', color: 'var(--text-primary)' }}>
      {pendingUndoMail && (
        <div
          data-testid="mail-undo-send-toast"
          className="fixed bottom-20 md:bottom-6 left-6 z-50 px-3.5 py-2.5 rounded-[8px] bg-[#0B1F5C] text-white text-xs font-medium shadow-xl flex items-center gap-3"
        >
          <span>{t('undo.sendingCountdown', { seconds: pendingUndoMail.remaining })}</span>
          <button
            type="button"
            data-testid="mail-undo-send-btn"
            onClick={async () => {
              const target = pendingUndoMail.email;
              setPendingUndoMail(null);
              try {
                const res = await api.cancelSendEmail(target.id);
                showToast(t('toasts.undoSuccess'));
                if (res?.email) openResumeDraft(res.email);
                loadMail(folder, search, listFilter, selectedAccountId);
              } catch (err: unknown) {
                showToast(err instanceof Error ? err.message : t('errors.undoFailed'));
              }
            }}
            className="px-2.5 py-1 rounded-[4px] bg-[#0052FF] hover:bg-[#1E66FF] text-white font-bold cursor-pointer"
          >
            {t('undo.undoAction')}
          </button>
          <button
            type="button"
            onClick={async () => {
              const target = pendingUndoMail.email;
              setPendingUndoMail(null);
              try {
                await api.sendScheduledEmailNow(target.id);
                showToast(t('toasts.sentNow'));
                loadMail(folder, search, listFilter, selectedAccountId);
              } catch (err: unknown) {
                showToast(err instanceof Error ? err.message : t('errors.sendNowFailed'));
              }
            }}
            className="text-white/80 hover:text-white underline cursor-pointer"
          >
            {t('undo.sendNowAction')}
          </button>
        </div>
      )}
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-6 z-50 px-3.5 py-2 rounded-[6px] bg-[#0B1F5C] text-white text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* Left Folder Pane (Desktop) */}
      <aside
        className="hidden lg:block w-[216px] shrink-0 border-r"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}
      >
        {folderSidebar}
      </aside>

      {/* Mobile Folder Drawer */}
      {mobileFoldersOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex bg-[#0B1F5C]/40" onClick={() => setMobileFoldersOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="w-64 h-full border-r" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}>
            {folderSidebar}
          </div>
        </div>
      )}

      {/* Middle Email List Pane */}
      <section
        className={`w-full md:w-[348px] shrink-0 border-r flex flex-col overflow-hidden ${selectedEmail ? 'hidden md:flex' : 'flex'}`}
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
      >
        {/* Clean Lark 44px List Header */}
        <div className="h-11 px-3 border-b flex items-center justify-between gap-2 shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setMobileFoldersOpen(true)}
              className="lg:hidden p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer"
              aria-label={t('list.openFoldersAria')}
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            <input
              type="checkbox"
              data-testid="mail-select-all-checkbox"
              checked={threadGroups.length > 0 && checkedIds.length === threadGroups.length}
              onChange={(e) => {
                if (e.target.checked) setCheckedIds(threadGroups.map((g) => g.email.id));
                else setCheckedIds([]);
              }}
              className="cursor-pointer shrink-0"
              title={t('list.selectAllTooltip')}
            />
            <span className="text-[13px] font-bold truncate">{activeFolderLabel}</span>
            <button
              type="button"
              data-testid="mail-refresh-btn"
              onClick={() => {
                loadMail(folder, search, listFilter);
                showToast(t('toasts.synced'));
              }}
              className="p-1 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              style={{ color: 'var(--text-secondary)' }}
              title={t('list.refreshTooltip')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0 relative">
            <button
              type="button"
              data-testid="mail-thread-toggle"
              onClick={() => setThreadGrouped((v) => !v)}
              className={`px-2 py-1 rounded-[6px] text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                threadGrouped ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'hover:bg-[var(--bg-hover)]'
              }`}
              title={t('list.threadGroupTooltip')}
            >
              <Layers className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('list.threadLabel')}</span>
            </button>

            <button
              type="button"
              data-testid="mail-filter-btn"
              onClick={() => setFilterMenuOpen((v) => !v)}
              className={`p-1.5 rounded-[6px] cursor-pointer ${
                listFilter ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'hover:bg-[var(--bg-hover)]'
              }`}
              title={t('list.filterTooltip')}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              data-testid="mail-quick-compose-btn"
              onClick={openNewCompose}
              className="lg:hidden px-2 py-1 rounded-[6px] bg-[#0052FF] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              aria-label={t('actions.composeAria')}
              title={t('actions.composeNewTooltip')}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            {filterMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setFilterMenuOpen(false)} />
                <div className="studio-popover absolute right-0 top-8 w-44 rounded-[6px] p-1 z-50 text-xs shadow-xl space-y-0.5">
                  {FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.id || 'all'}
                      type="button"
                      onClick={() => {
                        setListFilter(opt.id);
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-[4px] text-left cursor-pointer ${
                        listFilter === opt.id ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Bulk Action Bar */}
        {checkedIds.length > 0 && (
          <div
            data-testid="mail-bulk-bar"
            className="px-3 py-1.5 border-b flex items-center justify-between gap-1 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
          >
            <span className="font-bold text-[#0052FF]">{t('bulk.selectedCount', { count: checkedIds.length })}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="mail-bulk-read-btn"
                onClick={() => runBulkAction('read')}
                className="px-2 py-1 rounded-[6px] border hover:bg-[var(--bg-hover)] cursor-pointer font-semibold"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('bulk.markRead')}
              </button>
              <button
                type="button"
                data-testid="mail-bulk-archive-btn"
                onClick={() => runBulkAction('archive')}
                className="px-2 py-1 rounded-[6px] border hover:bg-[var(--bg-hover)] cursor-pointer font-semibold"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('bulk.archive')}
              </button>
              <button
                type="button"
                data-testid="mail-bulk-delete-btn"
                onClick={() => runBulkAction('delete')}
                className="px-2 py-1 rounded-[6px] border text-[#DC2626] hover:bg-red-500/10 cursor-pointer font-semibold"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('bulk.delete')}
              </button>
            </div>
          </div>
        )}

        {/* Email Row Stream OR Attachments Hub */}
        <div
          className="flex-1 overflow-y-auto divide-y"
          style={{ borderColor: 'var(--border-hairline)' }}
          onScroll={folder === 'attachments' ? undefined : onMailListScroll}
        >
          {folder === 'attachments' ? (
            attachmentsLoading && attachmentsHub.length === 0 ? (
              <div className="p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('attachments.loading')}
              </div>
            ) : attachmentsHub.length === 0 ? (
              <div className="p-8 text-center text-xs" data-testid="mail-attachments-hub" style={{ color: 'var(--text-muted)' }}>
                {t('attachments.empty')}
              </div>
            ) : (
              <div data-testid="mail-attachments-hub" className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {attachmentsHub.map((att) => (
                  <div key={att.key} className="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                        {att.name}
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {att.from_name || att.from_email} · {att.email_subject}
                      </div>
                      <div className="text-[10.5px] font-num" style={{ color: 'var(--text-muted)' }}>
                        {formatBytes(att.size)} · {formatDateShort(att.created_at)}
                      </div>
                    </div>
                    {att.file_id && (
                      <a
                        href={withAuthUrl(`/api/cloud/files/${att.file_id}/raw`)}
                        target="_blank"
                        rel="noreferrer"
                        className="p-1.5 rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85 shrink-0"
                        title={t('attachments.downloadTooltip')}
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : loading && emails.length === 0 ? (
            <div className="p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('list.loading')}
            </div>
          ) : threadGroups.length === 0 ? (
            <div className="p-8 text-center text-xs space-y-3" style={{ color: 'var(--text-muted)' }}>
              <div className="font-semibold text-[var(--text-primary)]">
                {mailAccounts.length === 0 ? t('empty.noAccountsTitle') : t('empty.noEmailsTitle')}
              </div>
              {mailAccounts.length === 0 && (
                <button
                  type="button"
                  data-testid="mail-empty-connect-btn"
                  onClick={() => {
                    setEditingAccount(null);
                    setAccountModalOpen(true);
                  }}
                  className="studio-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> {t('empty.connectAccountBtn')}
                </button>
              )}
            </div>
          ) : (
            threadGroups.map(({ email: em, count: threadCount }) => {
              const active = em.id === selectedEmail?.id;
              const isChecked = checkedIds.includes(em.id);
              return (
                <div
                  key={em.id}
                  onClick={() => selectEmail(em)}
                  data-testid={`mail-item-${em.id}`}
                  className={`group relative px-3.5 py-2.5 cursor-pointer space-y-0.5 ${
                    active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-4 h-4 flex items-center justify-center shrink-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          data-testid={`mail-checkbox-${em.id}`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            setCheckedIds((prev) =>
                              e.target.checked ? [...prev, em.id] : prev.filter((x) => x !== em.id),
                            );
                          }}
                          className={`${isChecked ? 'block' : 'hidden group-hover:block'} cursor-pointer`}
                        />
                        {!isChecked && !em.is_read && (
                          <span className="w-2 h-2 rounded-full bg-[#0052FF] group-hover:hidden" />
                        )}
                      </div>
                      <span
                        className={`text-[12.5px] truncate ${!em.is_read ? 'font-bold' : 'font-medium'}`}
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {em.folder === 'sent' || em.folder === 'scheduled'
                          ? t('list.toRecipient', { recipient: (em.to_emails || [])[0] || em.from_name })
                          : em.from_name}
                      </span>
                      {threadGrouped && threadCount > 1 && (
                        <span className="px-1.5 py-0.2 rounded-[4px] text-[10px] font-bold tabular-nums bg-[var(--accent-soft)] text-[#0052FF] shrink-0">
                          {threadCount}
                        </span>
                      )}
                    </div>

                    {/* Time badge (swaps to Hover Quick Actions matching Lark Mail) */}
                    <span className="text-[11px] font-num shrink-0 group-hover:hidden" style={{ color: 'var(--text-muted)' }}>
                      {formatDateShort(em.created_at)}
                    </span>
                    <div className="hidden group-hover:flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        data-testid={`mail-row-archive-${em.id}`}
                        onClick={async () => {
                          await api.patchEmail(em.id, { folder: 'archive' });
                          if (selectedId === em.id) setSelectedId(null);
                          showToast(t('toasts.archived'));
                          loadMail(folder, search, listFilter);
                        }}
                        className="p-1 rounded-[4px] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                        title={t('actions.archive')}
                      >
                        <Archive className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        data-testid={`mail-row-delete-${em.id}`}
                        onClick={async () => {
                          await api.deleteEmail(em.id);
                          if (selectedId === em.id) setSelectedId(null);
                          showToast(t('toasts.deleted'));
                          loadMail(folder, search, listFilter);
                        }}
                        className="p-1 rounded-[4px] hover:bg-red-500/15 text-[#DC2626] cursor-pointer"
                        title={t('actions.delete')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        data-testid={`mail-row-read-${em.id}`}
                        onClick={async () => {
                          const up = await api.patchEmail(em.id, { is_read: !em.is_read });
                          setEmails((prev) => prev.map((x) => (x.id === em.id ? up : x)));
                        }}
                        className="p-1 rounded-[4px] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                        title={em.is_read ? t('actions.markUnread') : t('actions.markRead')}
                      >
                        {em.is_read ? <Mail className="w-3.5 h-3.5" /> : <MailOpen className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                    {/* Row 2: Subject + Pin/Calendar + Right-edge Flag */}
                    <div className="flex items-center justify-between gap-2 pl-6">
                      <div
                        className={`text-[12.5px] truncate flex items-center gap-1 ${!em.is_read ? 'font-bold' : 'font-medium'}`}
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {em.is_pinned && <Pin className="w-3 h-3 text-[#0052FF] shrink-0" />}
                        {em.ics_event && <CalendarPlus className="w-3 h-3 text-[#0E9F6E] shrink-0" />}
                        {em.priority === 'high' && <span className="text-[#DC2626] font-bold">!</span>}
                        <span className="truncate">{em.subject}</span>
                      </div>
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          const up = await api.patchEmail(em.id, { is_starred: !em.is_starred });
                          setEmails((prev) => prev.map((x) => (x.id === em.id ? up : x)));
                        }}
                        className="p-0.5 rounded-[4px] hover:bg-black/5 cursor-pointer shrink-0"
                        title={em.is_starred ? t('actions.unflag') : t('actions.flag')}
                      >
                        <Flag className={`w-3.5 h-3.5 ${em.is_starred ? 'fill-[#F54A45] text-[#F54A45]' : 'text-[var(--text-muted)]'}`} />
                      </button>
                    </div>

                    {/* Row 3: Snippet + Labels/Snooze + Unified Inbox Account Pill */}
                    <div className="flex items-center justify-between gap-2 pl-6">
                      <div className="text-[11.5px] truncate min-w-0 flex-1" style={{ color: 'var(--text-muted)' }}>
                        {em.folder === 'outbox' && em.send_after
                          ? t('list.outboxSendingAt', { time: formatTimeShort(em.send_after), snippet: em.snippet || '' })
                          : em.snoozed_until
                            ? t('list.snoozedUntil', {
                                date: formatDateShort(em.snoozed_until),
                                time: formatTimeShort(em.snoozed_until),
                                snippet: em.snippet || '',
                              })
                            : em.folder === 'scheduled' && em.scheduled_at
                              ? t('list.scheduledAt', {
                                  date: formatDateShort(em.scheduled_at),
                                  time: formatTimeShort(em.scheduled_at),
                                  snippet: em.snippet || '',
                                })
                              : em.snippet || t('list.noContent')}
                      </div>
                      {(em.labels || []).slice(0, 2).map((lb) => {
                        const matchedLbl = mailLabels.find((x) => x.name.toLowerCase() === String(lb).toLowerCase());
                        return (
                          <span
                            key={lb}
                            className="shrink-0 px-1.5 py-0.2 rounded-[4px] text-[9.5px] font-semibold max-w-[80px] truncate"
                            style={{
                              background: matchedLbl ? `${matchedLbl.color}18` : 'var(--bg-subtle)',
                              color: matchedLbl ? matchedLbl.color : 'var(--text-secondary)',
                            }}
                          >
                            {lb}
                          </span>
                        );
                      })}
                    {selectedAccountId === '' && (em.account_id || em.sender_account_id) && (() => {
                      const matchedAcc = mailAccounts.find((a) => a.id === (em.account_id || em.sender_account_id));
                      if (!matchedAcc) return null;
                      return (
                        <span
                          className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.2 rounded-[4px] text-[9.5px] font-semibold max-w-[115px] truncate"
                          style={{ background: 'var(--bg-surface-2)', color: 'var(--text-secondary)' }}
                          title={matchedAcc.email_address}
                        >
                          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: matchedAcc.color || '#0052FF' }} />
                          <span className="truncate">{matchedAcc.email_address}</span>
                        </span>
                      );
                    })()}
                  </div>
                </div>
              );
            })
          )}
          {folder !== 'attachments' && mailCursor && threadGroups.length > 0 && (
            <div className="p-3 text-center">
              <button
                type="button"
                data-testid="mail-load-more-btn"
                disabled={loadingMore}
                onClick={() => void loadMoreMail()}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer disabled:opacity-60"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                {loadingMore ? t('list.loadingMore') : t('list.loadMore')}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Right Reading Pane */}
      <section
        className={`flex-1 flex flex-col overflow-hidden ${selectedEmail ? 'flex' : 'hidden md:flex'}`}
        style={{ background: 'var(--bg-canvas)' }}
      >
        {selectedEmail ? (
          <>
            <header
              className="px-4 sm:px-6 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  onClick={() => setSelectedId(null)}
                  className="md:hidden p-1.5 rounded-[6px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={async () => {
                    const up = await api.patchEmail(selectedEmail.id, { is_read: !selectedEmail.is_read });
                    setEmails((prev) => prev.map((x) => (x.id === selectedEmail.id ? up : x)));
                  }}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <MailOpen className="w-3.5 h-3.5" /> {selectedEmail.is_read ? t('reading.markUnreadShort') : t('reading.markReadShort')}
                </button>
                <button
                  onClick={async () => {
                    await api.patchEmail(selectedEmail.id, { folder: 'archive' });
                    showToast(t('toasts.archived'));
                    setSelectedId(null);
                    loadMail(folder, search, listFilter);
                  }}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Archive className="w-3.5 h-3.5" /> {t('actions.archive')}
                </button>
                <button
                  type="button"
                  data-testid="mail-spam-btn"
                  onClick={async () => {
                    await api.patchEmail(selectedEmail.id, { folder: 'spam' });
                    showToast(t('toasts.movedToSpam'));
                    setSelectedId(null);
                    loadMail(folder, search, listFilter);
                  }}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> {t('actions.spam')}
                </button>
                <button
                  type="button"
                  data-testid="mail-pin-btn"
                  onClick={async () => {
                    try {
                      const up = await api.patchEmail(selectedEmail.id, { is_pinned: !selectedEmail.is_pinned });
                      setEmails((prev) => prev.map((x) => (x.id === selectedEmail.id ? up : x)));
                      showToast(up.is_pinned ? t('toasts.pinned') : t('toasts.unpinned'));
                    } catch (err: unknown) {
                      showToast(err instanceof Error ? err.message : t('errors.pinFailed'));
                    }
                  }}
                  className={`px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 cursor-pointer ${
                    selectedEmail.is_pinned ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {selectedEmail.is_pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                  {selectedEmail.is_pinned ? t('actions.unpin') : t('actions.pin')}
                </button>

                <div className="relative">
                  <button
                    type="button"
                    data-testid="mail-snooze-btn"
                    onClick={() => {
                      const tmrDate = vnTodayIso(1);
                      setSnoozeCustomDt(`${tmrDate}T08:00`);
                      setSnoozePopoverOpen((v) => !v);
                    }}
                    className={`px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 cursor-pointer ${
                      selectedEmail.snoozed_until ? 'bg-amber-500/12 text-[#D97706]' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <AlarmClock className="w-3.5 h-3.5" /> {t('actions.snooze')}
                  </button>
                  {snoozePopoverOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setSnoozePopoverOpen(false)} />
                      <div
                        data-testid="mail-snooze-popover"
                        className="studio-popover absolute left-0 top-9 w-60 rounded-[8px] p-2.5 z-50 shadow-xl space-y-2 text-xs"
                      >
                        <div className="font-bold">{t('snooze.title')}</div>
                        <button
                          type="button"
                          onClick={async () => {
                            const target = `${vnTodayIso(0)}T14:00:00+07:00`;
                            const targetIso = new Date(target).getTime() > Date.now() ? target : `${vnTodayIso(1)}T08:00:00+07:00`;
                            try {
                              await api.snoozeEmail(selectedEmail.id, new Date(targetIso).toISOString());
                              setSnoozePopoverOpen(false);
                              setSelectedId(null);
                              showToast(t('toasts.snoozedPreset'));
                              loadMail(folder, search, listFilter, selectedAccountId);
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.snoozeFailed'));
                            }
                          }}
                          className="w-full text-left px-2 py-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          {t('snooze.todayAfternoon')}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const target = `${vnTodayIso(1)}T08:00:00+07:00`;
                            try {
                              await api.snoozeEmail(selectedEmail.id, new Date(target).toISOString());
                              setSnoozePopoverOpen(false);
                              setSelectedId(null);
                              showToast(t('toasts.snoozedTomorrow'));
                              loadMail(folder, search, listFilter, selectedAccountId);
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.snoozeFailed'));
                            }
                          }}
                          className="w-full text-left px-2 py-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          {t('snooze.tomorrowMorning')}
                        </button>
                        <div className="pt-1 border-t space-y-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <input
                            type="datetime-local"
                            value={snoozeCustomDt}
                            onChange={(e) => setSnoozeCustomDt(e.target.value)}
                            className="studio-input w-full px-2 py-1 text-[11px]"
                          />
                          <div className="flex gap-1">
                            <button
                              type="button"
                              disabled={!snoozeCustomDt}
                              onClick={async () => {
                                try {
                                  await api.snoozeEmail(selectedEmail.id, new Date(snoozeCustomDt).toISOString());
                                  setSnoozePopoverOpen(false);
                                  setSelectedId(null);
                                  showToast(t('toasts.snoozed'));
                                  loadMail(folder, search, listFilter, selectedAccountId);
                                } catch (err: unknown) {
                                  showToast(err instanceof Error ? err.message : t('errors.snoozeInvalidTime'));
                                }
                              }}
                              className="studio-btn-primary flex-1 py-1 text-[11px] cursor-pointer"
                            >
                              {t('actions.confirm')}
                            </button>
                            {selectedEmail.snoozed_until && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await api.snoozeEmail(selectedEmail.id, null);
                                    setSnoozePopoverOpen(false);
                                    showToast(t('toasts.unsnoozed'));
                                    loadMail(folder, search, listFilter, selectedAccountId);
                                  } catch (err: unknown) {
                                    showToast(err instanceof Error ? err.message : t('errors.unsnoozeFailed'));
                                  }
                                }}
                                className="px-2 py-1 rounded-[4px] border text-[11px] cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                {t('snooze.unsnooze')}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                <div className="relative">
                  <button
                    type="button"
                    data-testid="mail-assign-labels-btn"
                    onClick={() => setLabelPopoverOpen((v) => !v)}
                    className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <Tag className="w-3.5 h-3.5" /> {t('actions.labels')}
                  </button>
                  {labelPopoverOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setLabelPopoverOpen(false)} />
                      <div
                        data-testid="mail-assign-labels-popover"
                        className="studio-popover absolute left-0 top-9 w-52 rounded-[8px] p-2 z-50 shadow-xl space-y-1 text-xs"
                      >
                        <div className="font-bold px-1 pb-1">{t('labels.assignTitle')}</div>
                        {mailLabels.length === 0 ? (
                          <div className="px-1 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {t('labels.assignEmpty')}
                          </div>
                        ) : (
                          mailLabels.map((lbl) => {
                            const has = (selectedEmail.labels || []).some((l) => l.toLowerCase() === lbl.name.toLowerCase());
                            return (
                              <button
                                key={lbl.id}
                                type="button"
                                onClick={async () => {
                                  const cur = selectedEmail.labels || [];
                                  const next = has
                                    ? cur.filter((l) => l.toLowerCase() !== lbl.name.toLowerCase())
                                    : [...cur, lbl.name];
                                  try {
                                    const up = await api.patchEmail(selectedEmail.id, { labels: next });
                                    setEmails((prev) => prev.map((x) => (x.id === selectedEmail.id ? up : x)));
                                    loadMailExtras();
                                  } catch (err: unknown) {
                                    showToast(err instanceof Error ? err.message : t('errors.updateLabelsFailed'));
                                  }
                                }}
                                className="w-full px-2 py-1.5 rounded-[4px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: lbl.color }} />
                                  <span className="truncate">{lbl.name}</span>
                                </span>
                                {has && <Check className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </>
                  )}
                </div>

                {customFolders.length > 0 && (
                  <select
                    data-testid="mail-move-folder-select"
                    value={selectedEmail.custom_folder_id || ''}
                    onChange={async (e) => {
                      const nextId = e.target.value || null;
                      const up = await api.patchEmail(selectedEmail.id, { custom_folder_id: nextId });
                      setEmails((prev) => prev.map((x) => (x.id === selectedEmail.id ? up : x)));
                      showToast(nextId ? t('toasts.movedToFolder') : t('toasts.removedFromFolder'));
                    }}
                    className="studio-input px-2 py-1.5 text-xs max-w-[130px]"
                  >
                    <option value="">{t('customFolders.movePlaceholder')}</option>
                    {customFolders.map((cf) => (
                      <option key={cf.id} value={cf.id}>
                        {cf.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {selectedEmail.folder === 'drafts' && (
                  <button
                    type="button"
                    data-testid="mail-resume-draft-btn"
                    onClick={() => openResumeDraft(selectedEmail)}
                    className="px-3 py-1.5 rounded-[6px] bg-[#0052FF] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#0345D6] cursor-pointer"
                  >
                    <FileEdit className="w-3.5 h-3.5" /> {t('actions.resumeDraft')}
                  </button>
                )}
                {selectedEmail.folder === 'outbox' && (
                  <>
                    <button
                      type="button"
                      data-testid="mail-outbox-cancel-btn"
                      onClick={async () => {
                        try {
                          const res = await api.cancelSendEmail(selectedEmail.id);
                          setPendingUndoMail(null);
                          showToast(t('toasts.undoOutboxSuccess'));
                          if (res?.email) openResumeDraft(res.email);
                          loadMail(folder, search, listFilter, selectedAccountId);
                        } catch (err: unknown) {
                          showToast(err instanceof Error ? err.message : t('errors.undoThisFailed'));
                        }
                      }}
                      className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {t('actions.undoSend')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.sendScheduledEmailNow(selectedEmail.id);
                          setPendingUndoMail(null);
                          showToast(t('toasts.sentOutboxNow'));
                          loadMail(folder, search, listFilter, selectedAccountId);
                        } catch (err: unknown) {
                          showToast(err instanceof Error ? err.message : t('errors.sendOutboxNowFailed'));
                        }
                      }}
                      className="px-3 py-1.5 rounded-[6px] bg-[#0052FF] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#0345D6] cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" /> {t('actions.sendNow')}
                    </button>
                  </>
                )}
                {selectedEmail.folder === 'scheduled' && (
                  <button
                    type="button"
                    data-testid="mail-send-scheduled-now-btn"
                    onClick={async () => {
                      await api.sendScheduledEmailNow(selectedEmail.id);
                      showToast(t('toasts.sentScheduledNow'));
                      setSelectedId(null);
                      loadMail(folder, search, listFilter);
                    }}
                    className="px-3 py-1.5 rounded-[6px] bg-[#0052FF] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#0345D6] cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" /> {t('actions.sendNow')}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="mail-reply-all-btn"
                  onClick={() => openReplyAll(selectedEmail)}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <ReplyAll className="w-3.5 h-3.5" /> {t('actions.replyAll')}
                </button>
                <button
                  type="button"
                  data-testid="mail-forward-btn"
                  onClick={() => openForward(selectedEmail)}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Forward className="w-3.5 h-3.5" /> {t('actions.forward')}
                </button>
                <button
                  type="button"
                  data-testid="mail-fav-btn"
                  onClick={async () => {
                    await api.addFavorite({
                      item_type: 'email',
                      item_id: selectedEmail.id,
                      title: selectedEmail.subject || t('composer.noSubject'),
                      preview: selectedEmail.snippet || selectedEmail.body || '',
                      source_label: selectedEmail.from_name || selectedEmail.from_email,
                      target_tab: 'mail',
                    });
                    showToast(t('toasts.savedToFavorites'));
                  }}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Bookmark className="w-3.5 h-3.5" /> {t('actions.bookmark')}
                </button>
                <button
                  type="button"
                  data-testid="mail-print-btn"
                  onClick={() => printEmailMessage(selectedEmail)}
                  title={t('actions.printTooltip')}
                  className="px-2.5 py-1.5 rounded-[6px] border text-xs font-medium flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Printer className="w-3.5 h-3.5" /> {t('actions.printPdf')}
                </button>
                <button
                  onClick={() => setShareModalOpen(true)}
                  data-testid="mail-share-chat-btn"
                  className="px-2.5 py-1.5 rounded-[6px] bg-[var(--accent-soft)] text-[#0052FF] text-xs font-semibold flex items-center gap-1.5 hover:bg-[#0052FF] hover:text-white cursor-pointer transition"
                >
                  <Share2 className="w-3.5 h-3.5" /> {t('actions.shareToChat')}
                </button>
                <button
                  onClick={async () => {
                    await api.emailToTask(selectedEmail.id);
                    showToast(t('toasts.convertedToTask'));
                  }}
                  data-testid="mail-to-task-btn"
                  className="studio-btn-primary px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5" /> {t('actions.createTask')}
                </button>
                <button
                  onClick={async () => {
                    await api.deleteEmail(selectedEmail.id);
                    showToast(t('toasts.deleted'));
                    setSelectedId(null);
                    loadMail(folder, search, listFilter);
                  }}
                  className="p-1.5 rounded-[6px] text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                  title={t('actions.delete')}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </header>

            <div className="flex-1 overflow-y-auto p-5 sm:p-7 space-y-5 max-w-4xl">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedEmail.priority === 'high' && (
                    <span className="px-2 py-0.5 rounded-[4px] text-[11px] font-bold bg-red-500/12 text-[#DC2626]">
                      {t('badges.highPriority')}
                    </span>
                  )}
                  {selectedEmail.separate_send && (
                    <span className="px-2 py-0.5 rounded-[4px] text-[11px] font-bold bg-[#0052FF]/12 text-[#0052FF]">
                      {t('badges.separateSend')}
                    </span>
                  )}
                  {selectedEmail.direction === 'inbound_external' && (
                    <span className="px-2 py-0.5 rounded-[4px] text-[11px] font-bold bg-[#0052FF]/12 text-[#0052FF] inline-flex items-center gap-1">
                      <Globe className="w-3 h-3" /> {t('badges.inboundExternal')}
                    </span>
                  )}
                  {selectedEmail.delivery_status === 'sent_external' && (
                    <span className="px-2 py-0.5 rounded-[4px] text-[11px] font-bold bg-[#10B981]/12 text-[#10B981] inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> {t('badges.sentExternal')}
                    </span>
                  )}
                  {selectedEmail.delivery_status === 'queued' && (
                    <span className="px-2 py-0.5 rounded-[4px] text-[11px] font-bold bg-amber-500/12 text-[#D97706] inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {selectedEmail.folder === 'scheduled' ? t('badges.scheduled') : t('badges.sending')}
                    </span>
                  )}
                  {selectedEmail.delivery_status === 'failed' && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="px-2 py-0.5 rounded-[4px] text-[11px] font-bold bg-red-500/12 text-[#DC2626] inline-flex items-center gap-1"
                        title={selectedEmail.external_error || ''}
                      >
                        <AlertTriangle className="w-3 h-3" /> {t('badges.externalFailed')}
                      </span>
                      {selectedEmail.outbox_id && (
                        <button
                          type="button"
                          data-testid="mail-retry-outbox-btn"
                          disabled={retryingOutboxId === selectedEmail.outbox_id}
                          onClick={() => handleRetryOutbox(selectedEmail.outbox_id!)}
                          className="px-2 py-0.5 rounded-[4px] border text-[11px] font-bold text-[#0052FF] hover:bg-[var(--accent-soft)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--accent)' }}
                        >
                          <RotateCcw className="w-3 h-3" />
                          {retryingOutboxId === selectedEmail.outbox_id ? t('actions.retrying') : t('actions.retrySend')}
                        </button>
                      )}
                    </span>
                  )}
                  {selectedEmail.labels.map((lb) => (
                    <span key={lb} className="px-2 py-0.5 rounded-[4px] text-[11px] font-medium bg-[var(--bg-subtle)]">
                      {lb}
                    </span>
                  ))}
                </div>

                <h2 className="text-lg font-extrabold leading-snug">{selectedEmail.subject}</h2>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[#0B1F5C] text-white flex items-center justify-center text-xs font-bold shrink-0">
                      {selectedEmail.from_name.slice(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="text-xs font-bold">{selectedEmail.from_name}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {selectedEmail.from_email} → {selectedEmail.to_emails.join(', ') || 'team@ekotech.io.vn'}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs font-num" style={{ color: 'var(--text-muted)' }}>
                    {formatDateShort(selectedEmail.created_at)} · {formatTimeShort(selectedEmail.created_at)}
                  </span>
                </div>
              </div>

              {selectedEmail.ics_event && (
                <div
                  data-testid="mail-ics-invite-card"
                  className="rounded-[8px] border p-4 space-y-2.5"
                  style={{ borderColor: '#0052FF33', background: 'var(--accent-soft)' }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-[#0052FF] flex items-center gap-1">
                        <CalendarPlus className="w-3.5 h-3.5" /> {t('ics.inviteTitle')}
                      </div>
                      <div className="text-sm font-extrabold">{selectedEmail.ics_event.title}</div>
                      <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {formatDateShort(selectedEmail.ics_event.start_at)} · {formatTimeShort(selectedEmail.ics_event.start_at)} – {formatTimeShort(selectedEmail.ics_event.end_at)}
                        {selectedEmail.ics_event.room_or_link ? ` · ${selectedEmail.ics_event.room_or_link}` : ''}
                      </div>
                      {selectedEmail.ics_event.organizer && (
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('ics.organizer', { name: selectedEmail.ics_event.organizer })}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid="mail-ics-add-cal-btn"
                      onClick={async () => {
                        try {
                          const res = await api.addMailIcsToCalendar(selectedEmail.id);
                          setEmails((prev) => prev.map((x) => (x.id === selectedEmail.id ? res.email : x)));
                          showToast(res.created ? t('toasts.icsAdded') : t('toasts.icsAlreadyExists'));
                        } catch (err: unknown) {
                          showToast(err instanceof Error ? err.message : t('errors.icsAddFailed'));
                        }
                      }}
                      className="px-3 py-1.5 rounded-[6px] bg-[#0052FF] hover:bg-[#0345D6] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      {selectedEmail.linked_calendar_event_id ? t('ics.addedToCalendar') : t('ics.addToCalendar')}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t" style={{ borderColor: '#0052FF22' }}>
                    <span className="text-[11px] font-semibold mr-1" style={{ color: 'var(--text-secondary)' }}>{t('ics.rsvpLabel')}</span>
                    {([
                      ['accepted', t('ics.rsvp.accepted')],
                      ['tentative', t('ics.rsvp.tentative')],
                      ['declined', t('ics.rsvp.declined')],
                    ] as const).map(([stKey, stLabel]) => {
                      const active = selectedEmail.ics_event?.rsvp_status === stKey;
                      return (
                        <button
                          key={stKey}
                          type="button"
                          data-testid={`mail-ics-rsvp-${stKey}`}
                          onClick={async () => {
                            try {
                              const res = await api.rsvpMailIcs(selectedEmail.id, stKey);
                              setEmails((prev) => prev.map((x) => (x.id === selectedEmail.id ? res.email : x)));
                              showToast(
                                res.reply?.sent && res.reply.to
                                  ? t('toasts.icsRsvpReplied', { status: stLabel, to: res.reply.to })
                                  : t('toasts.icsRsvpSent', { status: stLabel }),
                              );
                            } catch (err: unknown) {
                              showToast(err instanceof Error ? err.message : t('errors.icsRsvpFailed'));
                            }
                          }}
                          className={`px-2.5 py-1 rounded-[5px] border text-xs font-semibold cursor-pointer ${
                            active
                              ? 'bg-[#0B1F5C] text-white border-[#0B1F5C]'
                              : 'bg-white/80 dark:bg-black/20 hover:bg-white cursor-pointer'
                          }`}
                          style={!active ? { borderColor: 'var(--border-subtle)' } : undefined}
                        >
                          {stLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {selectedThreadMessages.map((msg) => {
                  const safeHtml = msg.body_html ? sanitizeMailHtml(msg.body_html) : '';
                  const folderTag =
                    msg.folder === 'sent'
                      ? t('folders.sent')
                      : msg.folder === 'archive'
                      ? t('folders.archive')
                      : msg.folder === 'drafts'
                      ? t('thread.folderTagDraft')
                      : msg.folder === 'scheduled'
                      ? t('thread.folderTagScheduled')
                      : msg.folder === 'spam'
                      ? t('folders.spam')
                      : t('folders.inbox');
                  return (
                    <div
                      key={msg.id}
                      data-testid={`mail-thread-msg-${msg.id}`}
                      className="p-5 rounded-[8px] border text-sm leading-relaxed space-y-2"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                    >
                      {selectedThreadMessages.length > 1 && (
                        <div className="flex items-center justify-between text-[11px] pb-2 border-b gap-2" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-bold truncate" style={{ color: 'var(--text-primary)' }}>{msg.from_name}</span>
                            <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] text-[10px] font-semibold">{folderTag}</span>
                            {msg.delivery_status === 'failed' && msg.outbox_id && (
                              <button
                                type="button"
                                onClick={() => handleRetryOutbox(msg.outbox_id!)}
                                className="px-1.5 py-0.5 rounded-[4px] border text-[10px] font-bold text-[#DC2626] hover:bg-red-500/10 inline-flex items-center gap-1 cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                <RotateCcw className="w-2.5 h-2.5" /> {t('actions.retrySend')}
                              </button>
                            )}
                          </div>
                          <span className="tabular-nums shrink-0">{formatDateShort(msg.created_at)} · {formatTimeShort(msg.created_at)}</span>
                        </div>
                      )}
                      {safeHtml ? (
                        <div
                          className="prose prose-sm max-w-none break-words [&_a]:text-[#0052FF] [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
                          dangerouslySetInnerHTML={{ __html: safeHtml }}
                        />
                      ) : (
                        <div className="whitespace-pre-wrap break-words">{msg.body}</div>
                      )}
                    </div>
                  );
                })}
              </div>

              {selectedEmail.cloud_files?.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {t('reading.attachmentsCount', { count: selectedEmail.cloud_files.length })}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {selectedEmail.cloud_files.map((cf) => (
                      <button
                        key={cf.id}
                        onClick={() => onPreviewFile?.(cloudToPreviewRecord(cf))}
                        className="px-3 py-2 rounded-[6px] border text-xs font-semibold flex items-center gap-2 hover:border-[#0052FF] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <Paperclip className="w-3.5 h-3.5 text-[#0052FF]" />
                        <span>{cf.name}</span>
                        <span className="text-[10px] font-num opacity-70">({formatBytes(cf.size_bytes)})</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Quick Inline Reply */}
              <form
                onSubmit={handleQuickReply}
                className="rounded-[8px] border p-4 space-y-2.5"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
                  <Reply className="w-3.5 h-3.5" /> {t('reply.quickReplyTo', { email: selectedEmail.from_email })}
                </div>
                <textarea
                  rows={3}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={t('reply.placeholder')}
                  className="studio-input w-full p-2.5 text-xs resize-none"
                />
                <div className="flex justify-end">
                  <button type="submit" className="studio-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer">
                    <Send className="w-3.5 h-3.5" /> {t('reply.sendButton')}
                  </button>
                </div>
              </form>
            </div>
          </>
        ) : (
          /* Clean Architectural Lark Empty State (Screenshot #1) */
          <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center select-none">
            <svg width="96" height="80" viewBox="0 0 96 80" fill="none" aria-hidden="true">
              <rect x="20" y="18" width="44" height="32" rx="6" fill="#0052FF" fillOpacity="0.14" stroke="#0052FF" strokeWidth="1.8" />
              <path d="M22 21 42 36l20-15" stroke="#0052FF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <rect x="52" y="34" width="24" height="28" rx="5" fill="#0B1F5C" />
              <rect x="57" y="42" width="14" height="2.4" rx="1.2" fill="#FFFFFF" />
              <rect x="57" y="48" width="9" height="2.4" rx="1.2" fill="#80A8FF" />
              <circle cx="24" cy="54" r="7" fill="#10B981" fillOpacity="0.2" stroke="#10B981" strokeWidth="1.8" />
              <path d="m21 54 2 2 4-4" stroke="#10B981" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <button
              type="button"
              onClick={openNewCompose}
              className="studio-btn-primary px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {t('actions.composeNew')}
            </button>
          </div>
        )}
      </section>

      {/* Rich Full-Feature Lark Composer */}
      <LarkMailComposer
        open={composeOpen}
        sessionKey={composeSessionKey}
        onClose={() => setComposeOpen(false)}
        users={users}
        identities={identities}
        templates={templates}
        signatures={signatures}
        senderAccountId={senderAccountId}
        onSenderAccountChange={setSenderAccountId}
        fromInput={fromInput}
        onFromInputChange={setFromInput}
        onOpenMailGateway={() => {
          setComposeOpen(false);
          onNavigateTab('admin');
        }}
        onAddAccount={() => {
          setEditingAccount(null);
          setAccountModalOpen(true);
        }}
        toList={toList}
        onToListChange={setToList}
        ccList={ccList}
        onCcListChange={setCcList}
        bccList={bccList}
        onBccListChange={setBccList}
        subject={subject}
        onSubjectChange={setSubject}
        initialBodyHtml={bodyHtml}
        initialBodyText={bodyText}
        onBodyChange={(t, h) => {
          setBodyText(t);
          setBodyHtml(h);
        }}
        priority={priority}
        onPriorityChange={setPriority}
        separateSend={separateSend}
        onSeparateSendChange={setSeparateSend}
        readReceipt={readReceipt}
        onReadReceiptChange={setReadReceipt}
        attachedFiles={attachedFiles}
        onRemoveAttachment={(id) => setAttachedFiles((prev) => prev.filter((x) => x.id !== id))}
        onAttachFiles={(picked) => {
          const seen = new Set(attachedFiles.map((x) => x.id));
          setAttachedFiles((prev) => [...prev, ...picked.filter((p) => !seen.has(p.id))]);
        }}
        onOpenCloudPicker={() => setCloudPickerOpen(true)}
        onSaveTemplate={async () => {
          const created = await api.createMailTemplate({
            name: subject.trim().slice(0, 40),
            category: t('settings.templates.categoryPersonal'),
            subject: subject.trim(),
            body: bodyText,
          });
          setTemplates((prev) => [...prev, created]);
          showToast(t('toasts.templateSaved'));
        }}
        onSend={handleComposerSend}
        editingDraftId={editingDraftId}
        composeMode={composeMode}
        composeLabels={composeLabels}
        availableLabels={mailLabels}
        onToggleComposeLabel={(lblName) =>
          setComposeLabels((prev) => (prev.includes(lblName) ? prev.filter((x) => x !== lblName) : [...prev, lblName]))
        }
        onDiscard={() => {
          setComposeOpen(false);
          setEditingDraftId(null);
          showToast(t('toasts.draftDiscarded'));
        }}
        onNotice={showToast}
      />

      <MailAccountModal
        open={accountModalOpen}
        onClose={() => {
          setAccountModalOpen(false);
          setEditingAccount(null);
        }}
        providers={mailProviders}
        oauthStatus={mailOAuthStatus}
        editingAccount={editingAccount}
        defaultDisplayName={currentUser?.name || ''}
        onSaved={async (acc, _mode, msg) => {
          await loadMailExtras();
          setSenderAccountId(acc.id);
          setFromInput(`${acc.display_name} <${acc.email_address}>`);
          showToast(msg);
        }}
        onDeleted={async (deletedId) => {
          if (selectedAccountId === deletedId) setSelectedAccountId('');
          await loadMailExtras();
          showToast(t('toasts.accountDisconnected'));
        }}
      />

      {/* Share to Chat Channel Modal */}
      {shareModalOpen && selectedEmail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B1F5C]/40" onClick={() => setShareModalOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-sm rounded-[8px] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold">{t('share.modalTitle')}</h3>
              <button onClick={() => setShareModalOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {channels.map((c) => (
                <button
                  key={c.id}
                  onClick={async () => {
                    await api.shareEmailToChat(selectedEmail.id, c.id);
                    setShareModalOpen(false);
                    showToast(t('toasts.sharedToChat', { channel: c.name }));
                    if (c.id === activeChannelId) onNavigateTab('chat');
                  }}
                  data-testid={`share-mail-ch-${c.id}`}
                  className="w-full text-left px-3 py-2 rounded-[6px] hover:bg-[var(--bg-hover)] text-xs font-semibold flex items-center justify-between cursor-pointer"
                >
                  <span>{c.name}</span>
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{t('share.sendButton')}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <CloudPickerModal
        open={cloudPickerOpen}
        onClose={() => setCloudPickerOpen(false)}
        cloudFiles={cloudFiles}
        onConfirm={(picked) => {
          const seen = new Set(attachedFiles.map((x) => x.id));
          setAttachedFiles((prev) => [...prev, ...picked.filter((p) => !seen.has(p.id))]);
        }}
      />

      {/* Mail Rules, Signatures & Templates Drawer */}
      <MotionDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={t('settings.title')}
        width="md"
      >
        <div data-testid="mail-settings-drawer" className="space-y-4 text-xs">
          <SegmentedTabs
            value={settingsTab}
            onChange={(v) => setSettingsTab(v as 'rules' | 'signatures' | 'templates' | 'ooo')}
            items={[
              { id: 'rules', label: t('settings.tabs.rules'), count: rules.length, icon: Settings },
              { id: 'signatures', label: t('settings.tabs.signatures'), count: signatures.length, icon: FileEdit },
              { id: 'templates', label: t('settings.tabs.templates'), count: templates.length, icon: FileText },
              { id: 'ooo', label: t('settings.tabs.ooo'), icon: CalendarOff, dataTestId: 'mail-settings-tab-ooo' },
            ]}
          />

          {settingsTab === 'rules' && (
            <div className="space-y-3">
              <div
                className="rounded-[8px] border p-3 flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <div className="font-bold">{t('settings.undo.title')}</div>
                <select
                  data-testid="mail-undo-delay-select"
                  value={undoSendSeconds}
                  onChange={async (e) => {
                    const sec = Number(e.target.value);
                    try {
                      const res = await api.updateMailPreferences({ undo_send_seconds: sec });
                      setUndoSendSeconds(res.undo_send_seconds);
                      showToast(
                        sec > 0 ? t('toasts.undoDelayUpdated', { seconds: sec }) : t('toasts.undoDelayDisabled'),
                      );
                    } catch (err: unknown) {
                      showToast(err instanceof Error ? err.message : t('errors.saveUndoFailed'));
                    }
                  }}
                  className="studio-input px-2.5 py-1.5 text-xs"
                >
                  <option value={0}>{t('settings.undo.off')}</option>
                  <option value={5}>{t('settings.undo.secondsOption', { count: 5 })}</option>
                  <option value={10}>{t('settings.undo.secondsOption', { count: 10 })}</option>
                  <option value={20}>{t('settings.undo.secondsOption', { count: 20 })}</option>
                  <option value={30}>{t('settings.undo.secondsOption', { count: 30 })}</option>
                </select>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const validConds = ruleConditions.filter((c) => c.field === 'has_attachment' || c.value.trim());
                  if (!ruleName.trim() || validConds.length === 0 || ruleActions.length === 0) return;
                  try {
                    const created = await commsExtApi.createMailRule({
                      name: ruleName.trim(),
                      match_mode: ruleMatchMode,
                      conditions: validConds.map((c) => ({
                        field: c.field,
                        operator: c.field === 'has_attachment' ? 'is' : c.operator,
                        value: c.field === 'has_attachment' ? (c.value || 'true') : c.value.trim(),
                      })),
                      actions: ruleActions.map((a) => ({ type: a.type, value: a.value.trim() })),
                    });
                    setRules((prev) => [created, ...prev]);
                    setRuleName('');
                    setRuleMatchMode('all');
                    setRuleConditions([{ field: 'subject', operator: 'contains', value: '' }]);
                    setRuleActions([{ type: 'label', value: t('settings.rules.defaultLabelValue') }]);
                    showToast(t('toasts.ruleCreated'));
                  } catch (err: unknown) {
                    showToast(err instanceof Error ? err.message : t('errors.createRuleFailed'));
                  }
                }}
                className="rounded-[8px] border p-3 space-y-2"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="font-bold">{t('settings.rules.createTitle')}</div>
                  <div className="flex items-center gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>{t('settings.rules.matchModeLabel')}</span>
                    <select
                      data-testid="mail-rule-match-mode"
                      value={ruleMatchMode}
                      onChange={(e) => setRuleMatchMode(e.target.value as 'all' | 'any')}
                      className="studio-input px-2 py-1 text-[11px]"
                    >
                      <option value="all">{t('settings.rules.matchModeAll')}</option>
                      <option value="any">{t('settings.rules.matchModeAny')}</option>
                    </select>
                  </div>
                </div>
                <input
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder={t('settings.rules.namePlaceholder')}
                  className="studio-input w-full px-2.5 py-1.5"
                />
                <div className="space-y-1.5">
                  {ruleConditions.map((cond, cIdx) => (
                    <div key={cIdx} className="grid grid-cols-12 gap-1.5 items-center">
                      <select
                        value={cond.field}
                        onChange={(e) => {
                          const nextField = e.target.value as any;
                          setRuleConditions((prev) =>
                            prev.map((x, i) =>
                              i === cIdx
                                ? {
                                    ...x,
                                    field: nextField,
                                    operator: nextField === 'has_attachment' ? 'is' : x.operator === 'is' ? 'contains' : x.operator,
                                    value: nextField === 'has_attachment' ? 'true' : x.field === 'has_attachment' ? '' : x.value,
                                  }
                                : x,
                            ),
                          );
                        }}
                        className="studio-input col-span-4 px-2 py-1.5"
                      >
                        <option value="subject">{t('settings.rules.fields.subject')}</option>
                        <option value="sender">{t('settings.rules.fields.sender')}</option>
                        <option value="to">{t('settings.rules.fields.to')}</option>
                        <option value="body">{t('settings.rules.fields.body')}</option>
                        <option value="has_attachment">{t('settings.rules.fields.has_attachment')}</option>
                        <option value="attachment_name">{t('settings.rules.fields.attachment_name')}</option>
                      </select>
                      {cond.field === 'has_attachment' ? (
                        <select
                          value={cond.value || 'true'}
                          onChange={(e) =>
                            setRuleConditions((prev) => prev.map((x, i) => (i === cIdx ? { ...x, value: e.target.value } : x)))
                          }
                          className="studio-input col-span-7 px-2 py-1.5"
                        >
                          <option value="true">{t('settings.rules.attachmentYes')}</option>
                          <option value="false">{t('settings.rules.attachmentNo')}</option>
                        </select>
                      ) : (
                        <>
                          <select
                            value={cond.operator}
                            onChange={(e) =>
                              setRuleConditions((prev) =>
                                prev.map((x, i) => (i === cIdx ? { ...x, operator: e.target.value as any } : x)),
                              )
                            }
                            className="studio-input col-span-3 px-1.5 py-1.5"
                          >
                            <option value="contains">{t('settings.rules.operators.contains')}</option>
                            <option value="not_contains">{t('settings.rules.operators.not_contains')}</option>
                            <option value="equals">{t('settings.rules.operators.equals')}</option>
                          </select>
                          <input
                            required
                            value={cond.value}
                            onChange={(e) =>
                              setRuleConditions((prev) => prev.map((x, i) => (i === cIdx ? { ...x, value: e.target.value } : x)))
                            }
                            placeholder={t('settings.rules.valuePlaceholder')}
                            className="studio-input col-span-4 px-2 py-1.5"
                          />
                        </>
                      )}
                      {ruleConditions.length > 1 && (
                        <button
                          type="button"
                          title={t('settings.rules.removeRow')}
                          onClick={() => setRuleConditions((prev) => prev.filter((_, i) => i !== cIdx))}
                          className="col-span-1 p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer flex justify-center"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                  {ruleConditions.length < 10 && (
                    <button
                      type="button"
                      data-testid="mail-rule-add-cond-btn"
                      onClick={() =>
                        setRuleConditions((prev) => [...prev, { field: 'subject', operator: 'contains', value: '' }])
                      }
                      className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
                    >
                      {t('settings.rules.addCondition')}
                    </button>
                  )}
                </div>
                <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                  {ruleActions.map((act, aIdx) => (
                    <div key={aIdx} className="grid grid-cols-12 gap-1.5 items-center">
                      <select
                        value={act.type}
                        onChange={(e) =>
                          setRuleActions((prev) =>
                            prev.map((x, i) => (i === aIdx ? { ...x, type: e.target.value as any } : x)),
                          )
                        }
                        className="studio-input col-span-5 px-2 py-1.5"
                      >
                        <option value="label">{t('settings.rules.actions.label')}</option>
                        <option value="archive">{t('settings.rules.actions.archive')}</option>
                        <option value="star">{t('settings.rules.actions.star')}</option>
                        <option value="pin">{t('settings.rules.actions.pin')}</option>
                        <option value="mark_read">{t('settings.rules.actions.markRead')}</option>
                        <option value="spam">{t('settings.rules.actions.spam')}</option>
                        {customFolders.length > 0 && <option value="folder">{t('settings.rules.actions.folder')}</option>}
                      </select>
                      {act.type === 'folder' ? (
                        <select
                          value={act.value}
                          onChange={(e) =>
                            setRuleActions((prev) => prev.map((x, i) => (i === aIdx ? { ...x, value: e.target.value } : x)))
                          }
                          className="studio-input col-span-6 px-2 py-1.5"
                        >
                          <option value="">{t('settings.rules.selectFolderPlaceholder')}</option>
                          {customFolders.map((cf) => (
                            <option key={cf.id} value={cf.id}>{cf.name}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={act.value}
                          onChange={(e) =>
                            setRuleActions((prev) => prev.map((x, i) => (i === aIdx ? { ...x, value: e.target.value } : x)))
                          }
                          placeholder={t('settings.rules.labelNamePlaceholder')}
                          disabled={act.type !== 'label'}
                          className="studio-input col-span-6 px-2.5 py-1.5"
                        />
                      )}
                      {ruleActions.length > 1 && (
                        <button
                          type="button"
                          title={t('settings.rules.removeRow')}
                          onClick={() => setRuleActions((prev) => prev.filter((_, i) => i !== aIdx))}
                          className="col-span-1 p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer flex justify-center"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                  {ruleActions.length < 10 && (
                    <button
                      type="button"
                      data-testid="mail-rule-add-action-btn"
                      onClick={() => setRuleActions((prev) => [...prev, { type: 'star', value: '' }])}
                      className="text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
                    >
                      {t('settings.rules.addAction')}
                    </button>
                  )}
                </div>
                <button type="submit" className="studio-btn-primary w-full py-1.5 font-semibold cursor-pointer">
                  {t('settings.rules.saveButton')}
                </button>
              </form>

              {rules.some((r) => r.enabled) && (
                <button
                  type="button"
                  data-testid="mail-apply-rules-btn"
                  onClick={async () => {
                    try {
                      const res = await commsExtApi.applyMailRules();
                      await Promise.all([loadMail(folder, search, listFilter, selectedAccountId), loadMailExtras()]);
                      showToast(
                        res.updated > 0
                          ? t('toasts.rulesApplied', { updated: res.updated, scanned: res.scanned })
                          : t('toasts.rulesAlreadyMatched'),
                      );
                    } catch (err: unknown) {
                      showToast(err instanceof Error ? err.message : t('errors.applyRulesFailed'));
                    }
                  }}
                  className="w-full py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition"
                  style={{ borderColor: 'var(--border-hairline)', color: 'var(--accent)' }}
                >
                  {t('settings.rules.applyNowButton')}
                </button>
              )}

              <div className="space-y-2">
                {rules.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-[8px] border p-3 flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-bold truncate">{r.name}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {Array.isArray(r.conditions) && r.conditions.length > 0
                          ? `${r.conditions
                              .map((c: any) =>
                                c.field === 'has_attachment'
                                  ? c.value === 'false'
                                    ? t('settings.rules.attachmentNo')
                                    : t('settings.rules.attachmentYes')
                                  : `${t(`settings.rules.fields.${c.field}`)} ${t(`settings.rules.operators.${c.operator || 'contains'}`)} “${c.value}”`,
                              )
                              .join(r.match_mode === 'any' ? ' OR ' : ' AND ')} → ${(Array.isArray(r.actions) && r.actions.length > 0
                              ? r.actions
                              : [{ type: r.action_type, value: r.action_value }]
                            )
                              .map((a: any) =>
                                a.type === 'label'
                                  ? t('settings.rules.actionSummary.label', { value: a.value })
                                  : a.type === 'archive'
                                    ? t('settings.rules.actionSummary.archive')
                                    : t(`settings.rules.actions.${a.type === 'mark_read' ? 'markRead' : a.type}`),
                              )
                              .join(', ')}`
                          : t('settings.rules.summary', {
                              field:
                                r.match_field === 'sender'
                                  ? t('settings.rules.fieldShort.sender')
                                  : t('settings.rules.fieldShort.subject'),
                              value: r.match_value,
                              action:
                                r.action_type === 'archive'
                                  ? t('settings.rules.actionSummary.archive')
                                  : t('settings.rules.actionSummary.label', { value: r.action_value }),
                            })}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await commsExtApi.deleteMailRule(r.id);
                        setRules((prev) => prev.filter((x) => x.id !== r.id));
                      }}
                      className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded-[4px] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {rules.length === 0 && (
                  <div className="text-center py-6" style={{ color: 'var(--text-muted)' }}>{t('settings.rules.empty')}</div>
                )}
              </div>
            </div>
          )}

          {settingsTab === 'signatures' && (
            <div className="space-y-3">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!sigName.trim() || !sigContent.trim()) return;
                  try {
                    const created = await commsExtApi.createMailSignature({
                      name: sigName.trim(),
                      content: sigContent.trim(),
                      is_default: sigDefault,
                      account_id: sigAccountId || null,
                      apply_on_reply: sigApplyReply,
                      apply_on_forward: sigApplyForward,
                    });
                    await loadMailExtras();
                    setSigName('');
                    setSigContent('');
                    showToast(t('toasts.signatureSaved', { name: created.name }));
                  } catch (err: unknown) {
                    showToast(err instanceof Error ? err.message : t('errors.saveSignatureFailed'));
                  }
                }}
                className="rounded-[8px] border p-3 space-y-2"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <div className="font-bold">{t('settings.signatures.createTitle')}</div>
                <input
                  required
                  value={sigName}
                  onChange={(e) => setSigName(e.target.value)}
                  placeholder={t('settings.signatures.namePlaceholder')}
                  className="studio-input w-full px-2.5 py-1.5"
                />
                <select
                  value={sigAccountId}
                  onChange={(e) => setSigAccountId(e.target.value)}
                  className="studio-input w-full px-2.5 py-1.5 text-xs"
                >
                  <option value="">{t('settings.signatures.allAccountsOption')}</option>
                  {mailAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {t('settings.signatures.accountOnlyOption', { email: acc.email_address })}
                    </option>
                  ))}
                </select>
                <textarea
                  required
                  rows={3}
                  value={sigContent}
                  onChange={(e) => setSigContent(e.target.value)}
                  placeholder={t('settings.signatures.contentPlaceholder')}
                  className="studio-input w-full p-2 resize-none"
                />
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={sigDefault} onChange={(e) => setSigDefault(e.target.checked)} />
                  <span>{t('settings.signatures.defaultCheckbox')}</span>
                </label>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={sigApplyReply} onChange={(e) => setSigApplyReply(e.target.checked)} />
                    <span>{t('settings.signatures.applyReplyCheckbox')}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={sigApplyForward} onChange={(e) => setSigApplyForward(e.target.checked)} />
                    <span>{t('settings.signatures.applyForwardCheckbox')}</span>
                  </label>
                </div>
                <button type="submit" className="studio-btn-primary w-full py-1.5 font-semibold cursor-pointer">
                  {t('settings.signatures.saveButton')}
                </button>
              </form>

              <div className="space-y-2">
                {signatures.map((s) => {
                  const matchedAcc = s.account_id ? mailAccounts.find((a) => a.id === s.account_id) : null;
                  return (
                    <div
                      key={s.id}
                      className="rounded-[8px] border p-3 space-y-1"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold truncate">
                          {s.name} {s.is_default ? t('settings.signatures.defaultBadge') : ''} {matchedAcc ? `(${matchedAcc.email_address})` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await commsExtApi.deleteMailSignature(s.id);
                            setSignatures((prev) => prev.filter((x) => x.id !== s.id));
                          }}
                          className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded-[4px] cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <pre className="text-[11px] font-sans whitespace-pre-wrap" style={{ color: 'var(--text-muted)' }}>
                        {s.content}
                      </pre>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {settingsTab === 'templates' && (
            <div className="space-y-3">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!tplName.trim() || !tplSubject.trim()) return;
                  const created = await api.createMailTemplate({
                    name: tplName.trim(),
                    category: t('settings.templates.categoryGeneral'),
                    subject: tplSubject.trim(),
                    body: tplBody,
                  });
                  setTemplates((prev) => [...prev, created]);
                  setTplName('');
                  setTplSubject('');
                  setTplBody('');
                  showToast(t('toasts.templateCreated'));
                }}
                className="rounded-[8px] border p-3 space-y-2"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <div className="font-bold">{t('settings.templates.createTitle')}</div>
                <input
                  required
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder={t('settings.templates.namePlaceholder')}
                  className="studio-input w-full px-2.5 py-1.5"
                />
                <input
                  required
                  value={tplSubject}
                  onChange={(e) => setTplSubject(e.target.value)}
                  placeholder={t('settings.templates.subjectPlaceholder')}
                  className="studio-input w-full px-2.5 py-1.5"
                />
                <textarea
                  rows={3}
                  value={tplBody}
                  onChange={(e) => setTplBody(e.target.value)}
                  placeholder={t('settings.templates.bodyPlaceholder')}
                  className="studio-input w-full p-2 resize-none"
                />
                <button type="submit" className="studio-btn-primary w-full py-1.5 font-semibold cursor-pointer">
                  {t('settings.templates.saveButton')}
                </button>
              </form>

              <div className="space-y-2">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="rounded-[8px] border p-3 flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-bold truncate">{tpl.name}</div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {tpl.subject}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await commsExtApi.deleteMailTemplate(tpl.id);
                        setTemplates((prev) => prev.filter((x) => x.id !== tpl.id));
                      }}
                      className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded-[4px] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {settingsTab === 'ooo' && (
            <form
              data-testid="mail-ooo-section"
              onSubmit={async (e) => {
                e.preventDefault();
                await api.updateMailOoo({
                  enabled: oooEnabled,
                  start_date: oooStartDate,
                  end_date: oooEndDate,
                  subject: oooSubject,
                  message_html: oooMessageHtml,
                });
                showToast(oooEnabled ? t('toasts.oooEnabled') : t('toasts.oooDisabled'));
              }}
              className="rounded-[8px] border p-3.5 space-y-3"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <div className="font-bold">{t('settings.ooo.title')}</div>
                <input
                  type="checkbox"
                  data-testid="mail-ooo-toggle"
                  checked={oooEnabled}
                  onChange={(e) => setOooEnabled(e.target.checked)}
                  className="w-4 h-4 accent-[#0052FF] cursor-pointer"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('settings.ooo.startDate')}
                  </label>
                  <input
                    type="date"
                    value={oooStartDate}
                    onChange={(e) => setOooStartDate(e.target.value)}
                    className="studio-input w-full px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('settings.ooo.endDate')}
                  </label>
                  <input
                    type="date"
                    value={oooEndDate}
                    onChange={(e) => setOooEndDate(e.target.value)}
                    className="studio-input w-full px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.ooo.subjectLabel')}
                </label>
                <input
                  value={oooSubject}
                  onChange={(e) => setOooSubject(e.target.value)}
                  placeholder={t('settings.ooo.subjectPlaceholder')}
                  className="studio-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.ooo.messageLabel')}
                </label>
                <textarea
                  rows={3}
                  value={oooMessageHtml}
                  onChange={(e) => setOooMessageHtml(e.target.value)}
                  placeholder={t('settings.ooo.messagePlaceholder')}
                  className="studio-input w-full p-2 text-xs resize-none"
                />
              </div>

              <button
                type="submit"
                data-testid="mail-ooo-save"
                className="studio-btn-primary w-full py-1.5 rounded-[6px] font-semibold cursor-pointer"
              >
                {t('settings.ooo.saveButton')}
              </button>
            </form>
          )}
        </div>
      </MotionDrawer>
    </div>
  );
};
