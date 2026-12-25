import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRightCircle,
  Bold,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  Edit3,
  Eraser,
  ExternalLink,
  FilePlus2,
  FileText,
  Film,
  HardDrive,
  Heading1,
  Heading2,
  Heading3,
  History,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTree,
  MessageSquare,
  Minus,
  MoreHorizontal,
  MousePointerClick,
  Palette,
  Paperclip,
  Pin,
  Plus,
  Printer,
  Quote,
  RotateCcw,
  Share2,
  Shield,
  Star,
  Table2,
  Trash2,
  Underline,
  Upload,
  X,
  Code2,
  CheckSquare,
  AlertCircle,
} from 'lucide-react';
import { api, formatBytes, formatDateShort, formatTimeShort, formatVnd, getServerBaseUrl, uploadToCloudChunked, withAuthUrl } from '../../api';
import { contentExtApi } from '../../api/contentExt';
import { useCollabRoom } from '../../hooks/useCollabRoom';
import {
  getEntityOutboxItem,
  hasPendingEntityOutbox,
  loadDocCache,
  removeOutbox,
  saveDocCache,
  upsertEntityOutboxItem,
  type OfflineOutboxItem,
} from '../../utils/offlineStore';
import { CloudPickerModal } from '../../components/chat/CloudPickerModal';
import { MotionDrawer, MotionModal, SegmentedTabs, StatusBadge } from '../../components/ui';
import { DOC_STARTER_TEMPLATES, type DocStarterTemplate } from './docTemplates';
import {
  blocksToMarkdown,
  buildPrintableDocHtml,
  computeDocStats,
  extractDocHeadings,
} from '../../utils/docExport';
import {
  DOC_INLINE_COLORS,
  applyInlineMarkToRange,
  clearInlineMarksInRange,
  hasRunFormatting,
  normalizeRuns,
  reconcileRunsWithTextEdit,
  sanitizeHref,
  splitRunsAtOffset,
} from '../../utils/docInline';
import type {
  BaseRecord,
  BaseTable,
  CloudFile,
  Department,
  DocBlock,
  DocBlockType,
  DocInlineRun,
  DocItem,
  DocRevision,
  FileRecord,
  TaskItem,
  User,
} from '../../types';

interface DocEditorCanvasProps {
  doc: DocItem;
  parentDoc: DocItem | null;
  orgName: string;
  cloudFiles: CloudFile[];
  baseTables: BaseTable[];
  users?: User[];
  departments?: Department[];
  tasks?: TaskItem[];
  allDocs?: DocItem[];
  activeChannelId: string;
  canWrite: boolean;
  getUser: (id: string | null | undefined) => User | null;
  onBackToHub: () => void;
  onOpenDoc: (id: string) => void;
  onCreateSubPage: (parent: DocItem) => Promise<void>;
  onDeleteDoc: (doc: DocItem) => Promise<void>;
  onShareToChat: (doc: DocItem) => Promise<void>;
  onPreviewFile?: (file: FileRecord) => void;
  focusBlockId?: string | null;
  onConsumedFocusBlock?: () => void;
}

const BASIC_GRID: { type: DocBlockType; label: string; short: string; icon?: React.ComponentType<any> }[] = [
  { type: 'h1', label: 'H1', short: 'H1', icon: Heading1 },
  { type: 'h2', label: 'H2', short: 'H2', icon: Heading2 },
  { type: 'h3', label: 'H3', short: 'H3', icon: Heading3 },
  { type: 'number', label: '1.', short: '1.', icon: ListOrdered },
  { type: 'bullet', label: '•', short: '•', icon: List },
  { type: 'todo', label: '☑', short: '☑', icon: CheckSquare },
  { type: 'code', label: '{}', short: '{}', icon: Code2 },
  { type: 'quote', label: '“', short: '“', icon: Quote },
  { type: 'callout', label: '!', short: '!', icon: AlertCircle },
  { type: 'toggle', label: '▸', short: '▸', icon: ChevronRight },
  { type: 'divider', label: '—', short: '—', icon: Minus },
  { type: 'p', label: 'Aa', short: 'Aa' },
];

const COMMON_MENU: { type: DocBlockType; labelKey: string; icon: React.ComponentType<any>; color: string }[] = [
  { type: 'todo', labelKey: 'slash.common.todo', icon: CheckSquare, color: '#0052FF' },
  { type: 'image', labelKey: 'slash.common.image', icon: ImageIcon, color: '#F59E0B' },
  { type: 'file', labelKey: 'slash.common.file', icon: Film, color: '#0284C7' },
  { type: 'table', labelKey: 'slash.common.table', icon: Table2, color: '#10B981' },
  { type: 'columns', labelKey: 'slash.common.columns', icon: Columns2, color: '#0EA5E9' },
  { type: 'callout', labelKey: 'slash.common.callout', icon: AlertCircle, color: '#D97706' },
  { type: 'embed_base', labelKey: 'slash.common.embedBase', icon: Table2, color: '#7C3AED' },
  { type: 'button', labelKey: 'slash.common.button', icon: MousePointerClick, color: '#0E9F6E' },
];

function cloudToPreviewRecord(f: CloudFile): FileRecord {
  const mime = f.mime_type || 'application/octet-stream';
  return {
    id: f.id,
    original_name: f.name,
    stored_name: f.name,
    mime_type: mime,
    size_bytes: f.size_bytes || 0,
    category: mime.startsWith('image/') ? 'media' : 'doc',
    url: `/api/cloud/files/${f.id}/raw`,
    created_at: f.updated_at || f.created_at,
  };
}

const EmbeddedBaseCard: React.FC<{ tableId: string; tables: BaseTable[]; onChangeTable: (id: string) => void }> = ({
  tableId,
  tables,
  onChangeTable,
}) => {
  const { t } = useTranslation('docs');
  const [rows, setRows] = useState<BaseRecord[]>([]);
  const active = tables.find((t) => t.id === tableId) || tables[0];

  useEffect(() => {
    if (!active?.id) return;
    api
      .getBaseRecords(active.id)
      .then((r) => setRows((r.records || []).slice(0, 5)))
      .catch((err) => {
        console.error('Load embedded base failed:', err);
        setRows([]);
      });
  }, [active?.id]);

  if (!active) {
    return (
      <div className="p-3 rounded-xl border text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
        {t('embeddedBase.empty')}
      </div>
    );
  }
  const cols = active.fields.slice(0, 4);

  return (
    <div className="rounded-xl border overflow-hidden my-1" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
      <div className="px-3 py-2 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0052FF]">
          <Table2 className="w-3.5 h-3.5" /> <span>{active.name}</span>
        </div>
        <select
          value={active.id}
          onChange={(e) => onChangeTable(e.target.value)}
          className="studio-input rounded px-2 py-0.5 text-[11px]"
        >
          {tables.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              {cols.map((c) => <th key={c.id} className="py-1.5 px-3">{c.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-subtle)' }}>
                {cols.map((c) => (
                  <td key={c.id} className="py-1.5 px-3 font-num truncate max-w-[180px]">
                    {c.type === 'currency_vnd' ? formatVnd(Number(r.values[c.id]) || 0) : String(r.values[c.id] ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const DocEditorCanvas: React.FC<DocEditorCanvasProps> = ({
  doc,
  parentDoc,
  orgName,
  cloudFiles,
  baseTables,
  users = [],
  departments = [],
  tasks = [],
  allDocs = [],
  activeChannelId,
  canWrite,
  getUser,
  onBackToHub,
  onOpenDoc,
  onCreateSubPage,
  onDeleteDoc,
  onShareToChat,
  onPreviewFile,
  focusBlockId = null,
  onConsumedFocusBlock,
}) => {
  const { t } = useTranslation('docs');
  const [titleDraft, setTitleDraft] = useState(doc.title);
  const [blocksDraft, setBlocksDraft] = useState<DocBlock[]>(doc.blocks?.length ? doc.blocks : [{ id: 'b0', type: 'p', text: '' }]);
  const [readOnly, setReadOnly] = useState(!canWrite);
  const [titleSaveState, setTitleSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [offlinePending, setOfflinePending] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);
  const [menuOpen, setMenuOpen] = useState<'edit' | 'more' | null>(null);
  const [slashBlockIdx, setSlashBlockIdx] = useState<number | null>(null);
  const [revOpen, setRevOpen] = useState(false);
  const [revisions, setRevisions] = useState<DocRevision[]>([]);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
  const [cloudPickBlockId, setCloudPickBlockId] = useState<string | null>(null);
  const [uploadingBlock, setUploadingBlock] = useState<{ blockId: string; percent: number; name: string } | null>(null);
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);

  // Anchored selection, reply target, comment @mentions & in-editor @mention popup
  const [selectionAnchor, setSelectionAnchor] = useState<{
    blockId: string;
    anchorText: string;
    anchorStart: number;
    anchorEnd: number;
  } | null>(null);
  const [commentAnchorDraft, setCommentAnchorDraft] = useState<{
    blockId: string;
    anchorText?: string | null;
    anchorStart?: number | null;
    anchorEnd?: number | null;
  } | null>(null);
  const [replyParentId, setReplyParentId] = useState<string | null>(null);
  const [commentMentions, setCommentMentions] = useState<string[]>([]);
  const [highlightedBlockId, setHighlightedBlockId] = useState<string | null>(null);
  const [mentionPopup, setMentionPopup] = useState<{
    blockIdx: number;
    blockId: string;
    atPos: number;
    caretPos: number;
    query: string;
  } | null>(null);

  // Document Status, ACL Permissions, Comments & Backlinks
  const [docStatus, setDocStatus] = useState<'draft' | 'in_review' | 'published' | 'archived'>(doc.doc_status || 'published');
  const [aclOpen, setAclOpen] = useState(false);
  const [aclVisibility, setAclVisibility] = useState<'org' | 'restricted' | 'private'>(doc.visibility || 'org');
  const [aclEntries, setAclEntries] = useState<{ subject_type: 'user' | 'department'; subject_id: string; access_level: 'view' | 'comment' | 'edit'; label?: string }[]>([]);
  const [aclAddType, setAclAddType] = useState<'user' | 'department'>('user');
  const [aclAddId, setAclAddId] = useState('');
  const [aclAddLevel, setAclAddLevel] = useState<'view' | 'comment' | 'edit'>('comment');
  const [aclSaving, setAclSaving] = useState(false);

  const [collabOpen, setCollabOpen] = useState(false);
  const [collabTab, setCollabTab] = useState<'comments' | 'links'>('comments');
  const [comments, setComments] = useState<any[]>([]);
  const [commentFilter, setCommentFilter] = useState<'open' | 'all'>('open');
  const [newComment, setNewComment] = useState('');
  const [linkBundle, setLinkBundle] = useState<{ links: any[]; backlinks: any[] }>({ links: [], backlinks: [] });
  const [linkTargetType, setLinkTargetType] = useState<'doc' | 'task'>('task');
  const [linkTargetId, setLinkTargetId] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const [tocOpen, setTocOpen] = useState(false);
  const [offlineConflict, setOfflineConflict] = useState<OfflineOutboxItem | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [linkInputOpen, setLinkInputOpen] = useState(false);
  const [linkUrlDraft, setLinkUrlDraft] = useState('');

  const docHeadings = useMemo(() => extractDocHeadings(blocksDraft), [blocksDraft]);
  const docStats = useMemo(() => computeDocStats(titleDraft, blocksDraft), [titleDraft, blocksDraft]);

  const lastDocIdRef = useRef<string>(doc.id);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<{ id: string; title: string; blocks: DocBlock[] } | null>(null);
  const undoStackRef = useRef<DocBlock[][]>([]);
  const redoStackRef = useRef<DocBlock[][]>([]);
  const isComposingRef = useRef<boolean>(false);
  const pendingFocusBlockRef = useRef<{ id: string; caret: number } | null>(null);
  const lastBlockSplitRef = useRef<{ oldId: string; newId: string; ts: number } | null>(null);
  const blockInputRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | null>>({});

  useLayoutEffect(() => {
    const target = pendingFocusBlockRef.current;
    if (!target) return;
    const el = blockInputRefs.current[target.id];
    if (el) {
      pendingFocusBlockRef.current = null;
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(target.caret, target.caret);
      } catch {}
    }
  }, [blocksDraft]);
  const docxInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadTargetRef = useRef<{ blockId: string; kind: 'image' | 'file' } | null>(null);
  const pendingTitleSaveRef = useRef<{ id: string; title: string } | null>(null);

  async function flushSave() {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingTitleSaveRef.current;
    if (!pending) return;
    pendingTitleSaveRef.current = null;
    const srvKey = getServerBaseUrl() || 'local';
    const cachedDoc = { ...doc, id: pending.id, title: pending.title, blocks: blocksDraft, updated_at: new Date().toISOString() };
    void saveDocCache(srvKey, cachedDoc);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await upsertEntityOutboxItem('doc:patch', pending.id, {
        title: pending.title,
        blocks: blocksDraft,
        expected_version: savedVersion || doc.current_version || 1,
      });
      setOfflinePending(true);
      setTitleSaveState('saved');
      return;
    }
    try {
      await api.patchDoc(pending.id, { title: pending.title });
      setTitleSaveState('saved');
    } catch (err: any) {
      if (!err?.status) {
        await upsertEntityOutboxItem('doc:patch', pending.id, {
          title: pending.title,
          blocks: blocksDraft,
          expected_version: savedVersion || doc.current_version || 1,
        });
        setOfflinePending(true);
        setTitleSaveState('saved');
        return;
      }
      pendingTitleSaveRef.current = pending;
      setTitleSaveState('error');
      flash(err?.message || t('editor.errors.saveTitleFailed'), 'err');
    }
  }

  useEffect(() => {
    const srvKey = getServerBaseUrl() || 'local';
    let cancelled = false;
    (async () => {
      const existingOutbox = await getEntityOutboxItem('doc:patch', doc.id);
      const pending = Boolean(existingOutbox) || (await hasPendingEntityOutbox('doc:patch', doc.id));
      if (cancelled) return;
      setOfflinePending(pending);
      setOfflineConflict(existingOutbox?.conflict ? existingOutbox : null);
      if (pending || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        const cached = await loadDocCache(srvKey, doc.id);
        if (!cancelled && cached) {
          if (typeof cached.title === 'string') setTitleDraft(cached.title);
          if (Array.isArray(cached.blocks) && cached.blocks.length > 0) setBlocksDraft(cached.blocks);
          return;
        }
      }
      void saveDocCache(srvKey, doc);
    })();
    return () => {
      cancelled = true;
    };
  }, [doc.id]);

  useEffect(() => {
    const onSynced = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.kind === 'doc:patch' && detail?.entityId === doc.id) {
        setOfflinePending(false);
        setOfflineConflict(null);
        flash(t('editor.offline.synced'));
      }
    };
    const onConflict = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.kind === 'doc:patch' && detail?.entityId === doc.id && detail?.item) {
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
  }, [doc.id]);

  useEffect(() => {
    if (lastDocIdRef.current !== doc.id) {
      flushSave();
      lastDocIdRef.current = doc.id;
      undoStackRef.current = [];
      redoStackRef.current = [];
      setTitleDraft(doc.title);
      setBlocksDraft(doc.blocks?.length ? doc.blocks : [{ id: 'b0', type: 'p', text: '' }]);
      setDocStatus(doc.doc_status || 'published');
      setAclVisibility(doc.visibility || 'org');
      setSlashBlockIdx(null);
      setMentionPopup(null);
      setSelectionAnchor(null);
      setFocusedBlockId(null);
      setColorMenuOpen(false);
      setLinkInputOpen(false);
      setCommentAnchorDraft(null);
      setReplyParentId(null);
      setTitleSaveState('saved');
    } else {
      setDocStatus(doc.doc_status || 'published');
      setAclVisibility(doc.visibility || 'org');
    }
  }, [doc.id, doc.title, doc.doc_status, doc.visibility]);

  useEffect(() => {
    return () => {
      flushSave();
    };
  }, []);

  async function loadDocCollab() {
    try {
      const [cmtList, backlinksRes] = await Promise.all([
        api.getDocComments(doc.id),
        api.getEntityBacklinks('doc', doc.id),
      ]);
      setComments(Array.isArray(cmtList) ? cmtList : []);
      setLinkBundle(backlinksRes || { links: [], backlinks: [] });
    } catch (err: any) {
      flash(err?.message || t('editor.errors.loadCollabFailed'), 'err');
    }
  }

  async function openAclModal() {
    setAclOpen(true);
    try {
      const perm = await api.getDocPermissions(doc.id);
      setAclVisibility(perm?.visibility || 'org');
      if (perm?.doc_status) setDocStatus(perm.doc_status);
      setAclEntries(Array.isArray(perm?.entries) ? perm.entries : []);
    } catch (err: any) {
      flash(err?.message || t('editor.errors.loadPermissionsFailed'), 'err');
    }
  }

  useEffect(() => {
    loadDocCollab();
  }, [doc.id]);

  // Live WS handler for doc:comment & doc:comment-deleted
  useEffect(() => {
    const onDocCommentEvent = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      const p = detail?.payload;
      if (!p || p.doc_id !== doc.id) return;
      if (detail.type === 'doc:comment-deleted') {
        setComments((prev) => prev.filter((c) => c.id !== p.id && c.parent_comment_id !== p.id));
        return;
      }
      if (detail.type === 'doc:comment') {
        setComments((prev) => {
          const exists = prev.some((c) => c.id === p.id);
          return exists ? prev.map((c) => (c.id === p.id ? p : c)) : [...prev, p];
        });
      }
    };
    window.addEventListener('ekoflow:doc-comment', onDocCommentEvent);
    return () => window.removeEventListener('ekoflow:doc-comment', onDocCommentEvent);
  }, [doc.id]);

  // Jump to & highlight block when navigated from notification
  useEffect(() => {
    if (!focusBlockId) return;
    setHighlightedBlockId(focusBlockId);
    const t = window.setTimeout(() => {
      const el = document.querySelector(`[data-block-id="${focusBlockId}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      onConsumedFocusBlock?.();
    }, 120);
    const clearT = window.setTimeout(() => setHighlightedBlockId(null), 2600);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(clearT);
    };
  }, [focusBlockId, doc.id]);

  function flash(msg: string, tone: 'ok' | 'err' = 'ok') {
    setToast({ msg, tone });
    window.setTimeout(() => setToast(null), tone === 'err' ? 3800 : 2400);
  }

  function scheduleSave(nextTitle: string) {
    if (!canWrite || readOnly) return;
    pendingTitleSaveRef.current = { id: doc.id, title: nextTitle };
    setTitleSaveState('saving');
    try {
      const yMeta = collabYdoc.getMap<string>('meta');
      collabYdoc.transact(() => {
        yMeta.set('title', nextTitle);
      }, 'local');
    } catch {}
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      flushSave();
    }, 500);
  }

  const {
    ydoc: collabYdoc,
    docGeneration,
    remotePeers: docRemotePeers,
    setActiveCursor: setDocCursor,
    syncState,
    savedVersion,
    retrySync,
  } = useCollabRoom({
    roomType: 'doc',
    entityId: doc.id,
    enabled: Boolean(doc.id),
    onReset: ({ title, blocks }) => {
      if (typeof title === 'string') setTitleDraft(title);
      if (Array.isArray(blocks) && blocks.length > 0) setBlocksDraft(blocks);
      setTitleSaveState('saved');
    },
  });

  useEffect(() => {
    const yBlocks = collabYdoc.getMap<string>('blocks');
    const yBlockTexts = collabYdoc.getMap<Y.Text>('blockTexts');
    const yOrder = collabYdoc.getArray<string>('order');
    const applyYjsSnapshotToState = () => {
      const incomingOrder = yOrder.toArray();
      if (incomingOrder.length === 0 && yBlocks.size === 0) return;
      setBlocksDraft((prev) => {
        const byId = new Map(prev.map((b) => [b.id, b]));
        for (const [bid, raw] of yBlocks.entries()) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.id) {
              const yt = yBlockTexts.get(bid);
              if (yt instanceof Y.Text) {
                parsed.text = yt.toString();
              }
              byId.set(parsed.id, parsed);
            }
          } catch {}
        }
        for (const [bid, yt] of yBlockTexts.entries()) {
          if (yt instanceof Y.Text) {
            const cur = byId.get(bid);
            if (cur) byId.set(bid, { ...cur, text: yt.toString() });
          }
        }
        if (incomingOrder.length > 0) {
          const ordered: DocBlock[] = [];
          const seen = new Set<string>();
          for (const id of incomingOrder) {
            const b = byId.get(id);
            if (b) {
              ordered.push(b);
              seen.add(id);
            }
          }
          return ordered.length > 0 ? ordered : prev;
        }
        return prev.map((b) => byId.get(b.id) || b);
      });
    };
    const onRemote = (_events: any, tx: any) => {
      if (tx.origin !== 'remote' && tx.origin !== 'server-reset') return;
      applyYjsSnapshotToState();
    };
    applyYjsSnapshotToState();
    yBlocks.observe(onRemote);
    yBlockTexts.observeDeep(onRemote);
    yOrder.observe(onRemote);
    return () => {
      yBlocks.unobserve(onRemote);
      yBlockTexts.unobserveDeep(onRemote);
      yOrder.unobserve(onRemote);
    };
  }, [collabYdoc, docGeneration]);

  function pushDocUndo(snapshot: DocBlock[]) {
    undoStackRef.current = [...undoStackRef.current.slice(-29), snapshot];
    redoStackRef.current = [];
  }

  function handleDocUndo() {
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    if (!prev) return;
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current, blocksDraft];
    updateBlocks(prev, false);
  }

  function handleDocRedo() {
    const next = redoStackRef.current[redoStackRef.current.length - 1];
    if (!next) return;
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current, blocksDraft];
    updateBlocks(next, false);
  }

  function syncYTextMinimal(yText: Y.Text, nextStr: string) {
    const prevStr = yText.toString();
    if (prevStr === nextStr) return;
    let start = 0;
    const minLen = Math.min(prevStr.length, nextStr.length);
    while (start < minLen && prevStr[start] === nextStr[start]) start++;
    let endPrev = prevStr.length;
    let endNext = nextStr.length;
    while (endPrev > start && endNext > start && prevStr[endPrev - 1] === nextStr[endNext - 1]) {
      endPrev--;
      endNext--;
    }
    if (endPrev > start) yText.delete(start, endPrev - start);
    if (endNext > start) yText.insert(start, nextStr.slice(start, endNext));
  }

  function updateBlocks(next: DocBlock[], recordUndo = false) {
    if (recordUndo) pushDocUndo(blocksDraft);
    setBlocksDraft(next);
    const srvKey = getServerBaseUrl() || 'local';
    void saveDocCache(srvKey, {
      ...doc,
      title: titleDraft,
      blocks: next,
      updated_at: new Date().toISOString(),
    });
    const isOfflineNow = (typeof navigator !== 'undefined' && !navigator.onLine) || !(window as any).__ekoflowWsOpen;
    if (isOfflineNow) {
      void upsertEntityOutboxItem('doc:patch', doc.id, {
        title: titleDraft,
        blocks: next,
        expected_version: savedVersion || doc.current_version || 1,
      }).then(() => {
        setOfflinePending(true);
      });
    }
    try {
      const yBlocks = collabYdoc.getMap<string>('blocks');
      const yBlockTexts = collabYdoc.getMap<Y.Text>('blockTexts');
      const yOrder = collabYdoc.getArray<string>('order');
      const nextIds = new Set(next.map((b) => b.id));
      collabYdoc.transact(() => {
        for (const oldKey of Array.from(yBlocks.keys())) {
          if (!nextIds.has(oldKey)) yBlocks.delete(oldKey);
        }
        for (const oldTextKey of Array.from(yBlockTexts.keys())) {
          if (!nextIds.has(oldTextKey)) yBlockTexts.delete(oldTextKey);
        }
        for (const b of next) {
          let yt = yBlockTexts.get(b.id);
          if (!(yt instanceof Y.Text)) {
            yt = new Y.Text();
            yBlockTexts.set(b.id, yt);
          }
          syncYTextMinimal(yt, b.text || '');
          yBlocks.set(b.id, JSON.stringify(b));
        }
        const curOrder = yOrder.toArray();
        const nextOrder = next.map((b) => b.id);
        if (curOrder.length !== nextOrder.length || curOrder.some((id, i) => id !== nextOrder[i])) {
          yOrder.delete(0, yOrder.length);
          yOrder.insert(0, nextOrder);
        }
      }, 'local');
    } catch (err: any) {
      flash(err?.message || t('editor.errors.yjsSyncFailed'), 'err');
    }
  }

  function applyInlineFormattingToBlock(
    blockId: string,
    start: number,
    end: number,
    mark: Partial<Omit<DocInlineRun, 'text'>>,
    toggle = false,
  ) {
    if (!canWrite || readOnly || end <= start) return;
    const next = blocksDraft.map((blk) => {
      if (blk.id !== blockId) return blk;
      const updatedRuns = applyInlineMarkToRange(blk.text, blk.runs, start, end, mark, toggle);
      if (hasRunFormatting(updatedRuns)) {
        return { ...blk, runs: updatedRuns };
      }
      const copy = { ...blk };
      delete copy.runs;
      return copy;
    });
    updateBlocks(next, true);
    requestAnimationFrame(() => {
      const el = blockInputRefs.current[blockId];
      if (el) {
        el.focus({ preventScroll: true });
        try {
          el.setSelectionRange(start, end);
        } catch {}
      }
    });
  }

  function clearInlineFormattingToBlock(blockId: string, start: number, end: number) {
    if (!canWrite || readOnly || end <= start) return;
    const next = blocksDraft.map((blk) => {
      if (blk.id !== blockId) return blk;
      const updatedRuns = clearInlineMarksInRange(blk.text, blk.runs, start, end);
      if (hasRunFormatting(updatedRuns)) return { ...blk, runs: updatedRuns };
      const copy = { ...blk };
      delete copy.runs;
      return copy;
    });
    updateBlocks(next, true);
    requestAnimationFrame(() => {
      const el = blockInputRefs.current[blockId];
      if (el) {
        el.focus({ preventScroll: true });
        try {
          el.setSelectionRange(start, end);
        } catch {}
      }
    });
  }

  function renderInlineRuns(text: string, runs?: DocInlineRun[]) {
    const norm = normalizeRuns(text, runs);
    return norm.map((r, rIdx) => {
      const href = sanitizeHref(r.href);
      const style: React.CSSProperties = {
        ...(r.color ? { color: r.color } : {}),
        ...(r.bg ? { backgroundColor: r.bg, borderRadius: 3, padding: '0 2px' } : {}),
        textDecoration: [r.underline || href ? 'underline' : '', r.strike ? 'line-through' : '']
          .filter(Boolean)
          .join(' ') || undefined,
        fontWeight: r.bold ? 700 : undefined,
        fontStyle: r.italic ? 'italic' : undefined,
      };
      const inner = r.code ? (
        <code className="px-1 py-0.5 rounded bg-[var(--bg-subtle)] font-mono text-[0.9em]" style={style}>
          {r.text}
        </code>
      ) : (
        <span style={style}>{r.text}</span>
      );
      if (href) {
        return (
          <a
            key={rIdx}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="text-[#0052FF] underline hover:opacity-80"
            style={r.color ? { color: r.color } : undefined}
          >
            {inner}
          </a>
        );
      }
      return <React.Fragment key={rIdx}>{inner}</React.Fragment>;
    });
  }

  async function uploadLocalFileForBlock(blockId: string, file: File, kind: 'image' | 'file') {
    if (!canWrite || readOnly) return;
    setUploadingBlock({ blockId, percent: 5, name: file.name });
    try {
      const completed = await uploadToCloudChunked(
        file,
        { folder_id: 'fld-root', change_note: t('editor.upload.changeNote', { title: doc.title || t('editor.untitledShort') }) },
        (p) => setUploadingBlock({ blockId, percent: p.percent, name: file.name }),
      );
      const cf: CloudFile = completed?.file || completed;
      if (!cf?.id) throw new Error(t('editor.errors.missingCloudFileId'));
      const mime = cf.mime_type || file.type || 'application/octet-stream';
      const next = blocksDraft.map((b) =>
        b.id === blockId
          ? {
              ...b,
              fileId: cf.id,
              fileName: cf.name || file.name,
              mimeType: mime,
              sizeBytes: cf.size_bytes || file.size,
              imageUrl: kind === 'image' ? `/api/cloud/files/${cf.id}/content` : b.imageUrl,
            }
          : b,
      );
      updateBlocks(next, true);
      flash(t('editor.upload.savedAndInserted', { name: cf.name || file.name }));
    } catch (err: any) {
      flash(err?.message || t('editor.errors.uploadFailed'), 'err');
    } finally {
      setUploadingBlock(null);
      pendingUploadTargetRef.current = null;
    }
  }

  function convertOrInsertBlock(idx: number, type: DocBlockType) {
    const newId = `b-${Date.now().toString(36)}`;
    const defaults: Partial<DocBlock> =
      type === 'table'
        ? {
            rows: [
              [
                t('editor.blocks.table.column', { index: 1 }),
                t('editor.blocks.table.column', { index: 2 }),
                t('editor.blocks.table.column', { index: 3 }),
              ],
              ['', '', ''],
            ],
          }
        : type === 'columns'
        ? { columns: [t('editor.blocks.columns.leftPlaceholder'), t('editor.blocks.columns.rightPlaceholder')] }
        : type === 'embed_base'
        ? { baseTableId: baseTables[0]?.id || '' }
        : type === 'toggle'
        ? { open: true, childrenText: '' }
        : type === 'button'
        ? { buttonLabel: t('editor.blocks.button.defaultLabel') }
        : {};

    const cur = blocksDraft[idx];
    const shouldReplace = cur && (cur.text === '/' || cur.text === '') && cur.type === 'p';
    const created: DocBlock = {
      id: shouldReplace ? cur.id : newId,
      type,
      text: shouldReplace ? '' : '',
      ...defaults,
    };

    const next = shouldReplace
      ? blocksDraft.map((b, i) => (i === idx ? created : b))
      : [...blocksDraft.slice(0, idx + 1), created, ...blocksDraft.slice(idx + 1)];
    setSlashBlockIdx(null);
    updateBlocks(next, true);
    window.setTimeout(() => blockInputRefs.current[created.id]?.focus(), 30);
  }

  async function applyTemplate(tpl: DocStarterTemplate) {
    if (!canWrite) return;
    try {
      const updated = await api.applyDocTemplate(doc.id, {
        title: tpl.title,
        blocks: tpl.blocks,
        template_label: tpl.label,
      });
      setTitleDraft(updated.title || tpl.title);
      setBlocksDraft(Array.isArray(updated.blocks) ? updated.blocks : tpl.blocks);
      setTitleSaveState('saved');
      flash(t('editor.templates.applied', { label: tpl.label }));
    } catch (err: any) {
      flash(err?.message || t('editor.errors.applyTemplateFailed'), 'err');
    }
  }

  const author = getUser(doc.author_id);
  const isEmptyCanvas = blocksDraft.every((b) => b.type === 'p' && !b.text.trim());

  return (
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ background: 'var(--bg-canvas)' }}>
      {/* Clean 48px Breadcrumb Top Bar (matching Image 3) */}
      <header
        className="h-12 shrink-0 px-3 sm:px-5 border-b flex items-center justify-between gap-2 overflow-hidden"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
      >
        <div className="flex items-center gap-1.5 sm:gap-2 flex-1 min-w-0 overflow-hidden text-xs">
          <button
            type="button"
            data-testid="doc-back-hub"
            onClick={onBackToHub}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 flex items-center gap-1 font-medium whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title={t('editor.header.backToHubTitle')}
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">{t('editor.header.home')}</span>
          </button>

          <span className="hidden 2xl:inline text-[var(--text-muted)] truncate max-w-[120px]">{orgName}</span>
          <span className="hidden 2xl:inline text-[var(--text-muted)]">›</span>
          {parentDoc && (
            <>
              <button type="button" onClick={() => onOpenDoc(parentDoc.id)} className="hidden xl:inline hover:underline truncate max-w-[110px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                {parentDoc.title}
              </button>
              <span className="hidden xl:inline text-[var(--text-muted)]">›</span>
            </>
          )}
          <span className="font-semibold truncate min-w-0" style={{ color: 'var(--text-primary)' }}>
            {titleDraft || t('editor.untitled')}
          </span>

          <div className="flex items-center gap-1.5 ml-2 shrink-0 whitespace-nowrap" data-testid="doc-save-status">
            {offlinePending ? (
              <span
                data-testid="doc-offline-pending-badge"
                className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300"
              >
                {t('editor.offline.savedPending')}
              </span>
            ) : syncState === 'disconnected' ? (
              <>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#F59E0B]/15 text-[#D97706]">
                  {t('editor.sync.disconnected')}
                </span>
                <button
                  type="button"
                  data-testid="doc-retry-sync-btn"
                  onClick={() => {
                    retrySync();
                    flushSave();
                  }}
                  className="text-[11px] font-semibold px-2 py-0.5 rounded border border-[#D97706]/40 text-[#D97706] hover:bg-[#F59E0B]/10 cursor-pointer"
                >
                  {t('editor.sync.retry')}
                </button>
              </>
            ) : syncState === 'error' || titleSaveState === 'error' ? (
              <>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-red-500/15 text-[#DC2626]">
                  {t('editor.sync.saveError')}
                </span>
                <button
                  type="button"
                  data-testid="doc-retry-sync-btn"
                  onClick={() => {
                    retrySync();
                    flushSave();
                  }}
                  className="text-[11px] font-semibold px-2 py-0.5 rounded border border-red-400/50 text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                >
                  {t('editor.sync.retry')}
                </button>
              </>
            ) : syncState === 'saving' || titleSaveState === 'saving' ? (
              <span className="hidden sm:inline text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                {t('editor.sync.saving')}
              </span>
            ) : (
              <span className="hidden sm:inline text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                {t('editor.sync.savedVersion', { version: savedVersion || doc.current_version || 1 })}
              </span>
            )}
          </div>
          {toast && (
            <span
              className={`hidden sm:inline-block shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded ${
                toast.tone === 'err' ? 'bg-red-500/15 text-[#DC2626]' : 'bg-[#10B981]/12 text-[#10B981]'
              }`}
            >
              {toast.msg}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 relative">
          <select
            data-testid="doc-status-select"
            disabled={!canWrite}
            value={docStatus}
            onChange={async (e) => {
              const nextStatus = e.target.value as 'draft' | 'in_review' | 'published' | 'archived';
              try {
                await contentExtApi.patchDocStatus(doc.id, nextStatus);
                setDocStatus(nextStatus);
                flash(t('editor.status.updated'));
              } catch (err: any) {
                flash(err?.message || t('editor.errors.updateStatusFailed'));
              }
            }}
            className="hidden sm:block studio-input h-8 w-auto rounded-lg px-2 py-1 text-[11.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            title={t('editor.status.selectTitle')}
          >
            <option value="draft">{t('editor.status.draft')}</option>
            <option value="in_review">{t('editor.status.inReview')}</option>
            <option value="published">{t('editor.status.published')}</option>
            <option value="archived">{t('editor.status.archived')}</option>
          </select>

          <button
            type="button"
            data-testid="doc-acl-btn"
            onClick={openAclModal}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('editor.header.permissionsTitle')}
          >
            <Shield className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="hidden lg:inline">{t('editor.header.permissions')}</span>
          </button>

          {docRemotePeers.length > 0 && (
            <div data-testid="doc-collab-peers" className="hidden sm:flex items-center -space-x-1.5 mr-1 shrink-0" title={t('editor.collab.liveEditingTitle')}>
              {docRemotePeers.slice(0, 4).map((p) => (
                <div
                  key={p.peerId}
                  title={t('editor.collab.peerEditing', { name: p.name })}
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
            data-testid="doc-collab-btn"
            onClick={() => {
              loadDocCollab();
              setCollabOpen(true);
            }}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('editor.header.discussionTitle')}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('editor.header.discussion')}</span>
            {comments.filter((c) => !c.resolved).length > 0 && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums font-bold"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {comments.filter((c) => !c.resolved).length}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="doc-toc-btn"
            onClick={() => setTocOpen((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 cursor-pointer ${
              tocOpen ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('editor.header.tocTitle')}
          >
            <ListTree className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('editor.header.toc')}</span>
            {docHeadings.length > 0 && (
              <span className="text-[10px] tabular-nums opacity-75">({docHeadings.length})</span>
            )}
          </button>

          <button
            type="button"
            data-testid="doc-share-chat"
            onClick={() => onShareToChat(doc)}
            className="studio-btn-primary rounded-lg px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" /> <span>{t('editor.header.share')}</span>
          </button>

          {/* Edit dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen(menuOpen === 'edit' ? null : 'edit')}
              className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{readOnly ? t('editor.menu.readOnly') : t('editor.menu.editing')}</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {menuOpen === 'edit' && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(null)} />
                <div className="studio-popover absolute right-0 top-9 w-48 rounded-xl p-1.5 z-50 text-xs space-y-0.5">
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => { setReadOnly((v) => !v); setMenuOpen(null); }}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                    >
                      <span>{readOnly ? t('editor.menu.enableEditing') : t('editor.menu.switchToReadOnly')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      const revs = await api.getDocRevisions(doc.id);
                      setRevisions(revs);
                      setRevOpen(true);
                      setMenuOpen(null);
                    }}
                    className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <History className="w-3.5 h-3.5" /> {t('editor.menu.versionHistory')}
                  </button>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => { setCloudPickerOpen(true); setMenuOpen(null); }}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                    >
                      <Paperclip className="w-3.5 h-3.5" /> {t('editor.menu.attachEkoDrive')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {/* ... More Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen(menuOpen === 'more' ? null : 'more')}
              className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen === 'more' && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(null)} />
                <div className="studio-popover absolute right-0 top-9 w-48 rounded-xl p-1.5 z-50 text-xs space-y-0.5">
                  <button
                    type="button"
                    onClick={async () => { await api.patchDoc(doc.id, { starred: !doc.starred }); setMenuOpen(null); }}
                    className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Star className="w-3.5 h-3.5" /> {doc.starred ? t('editor.menu.unstar') : t('editor.menu.star')}
                  </button>
                  <button
                    type="button"
                    onClick={async () => { await api.patchDoc(doc.id, { pinned: !doc.pinned }); setMenuOpen(null); }}
                    className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Pin className="w-3.5 h-3.5" /> {doc.pinned ? t('editor.menu.unpin') : t('editor.menu.pin')}
                  </button>
                  <button
                    type="button"
                    data-testid="doc-export-md-btn"
                    onClick={() => {
                      const md = blocksToMarkdown(titleDraft, blocksDraft);
                      const blob = new Blob([`\uFEFF${md}`], { type: 'text/markdown;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      const slug = (titleDraft || 'tai-lieu').toLowerCase().replace(/[^a-z0-9\u00c0-\u1ef9]+/gi, '-').replace(/^-|-$/g, '');
                      a.href = url;
                      a.download = `${slug || 'ekodocs'}.md`;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                      setMenuOpen(null);
                      flash(t('editor.export.mdSuccess'));
                    }}
                    className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> {t('editor.menu.exportMd')}
                  </button>
                  <button
                    type="button"
                    data-testid="doc-export-docx-btn"
                    onClick={async () => {
                      setMenuOpen(null);
                      try {
                        await api.downloadDocx(doc.id, titleDraft || 'ekodocs');
                        flash(t('editor.export.docxSuccess'));
                      } catch (err: any) {
                        flash(err?.message || t('editor.errors.exportDocxFailed'), 'err');
                      }
                    }}
                    className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-[#0052FF]" /> {t('editor.menu.exportDocx')}
                  </button>
                  {canWrite && (
                    <button
                      type="button"
                      data-testid="doc-import-docx-btn"
                      onClick={() => {
                        setMenuOpen(null);
                        docxInputRef.current?.click();
                      }}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#0052FF]" /> {t('editor.menu.importDocx')}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="doc-print-btn"
                    onClick={() => {
                      const html = buildPrintableDocHtml(titleDraft, blocksDraft, author?.name || t('editor.print.defaultAuthor'));
                      const win = window.open('', '_blank', 'width=860,height=720');
                      setMenuOpen(null);
                      if (win) {
                        win.document.open();
                        win.document.write(html);
                        win.document.close();
                        win.focus();
                        window.setTimeout(() => win.print(), 250);
                      } else {
                        window.print();
                      }
                    }}
                    className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> {t('editor.menu.printPdf')}
                  </button>
                  {canWrite && (
                    <>
                      <button
                        type="button"
                        onClick={async () => { await api.patchDoc(doc.id, { full_width: !doc.full_width }); setMenuOpen(null); }}
                        className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                      >
                        {doc.full_width ? t('editor.menu.standardWidth') : t('editor.menu.fullWidth')}
                      </button>
                      <button
                        type="button"
                        onClick={async () => { await api.patchDoc(doc.id, { show_cover: !doc.show_cover }); setMenuOpen(null); }}
                        className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                      >
                        {doc.show_cover ? t('editor.menu.hideCover') : t('editor.menu.showCover')}
                      </button>
                      <button
                        type="button"
                        onClick={() => { onCreateSubPage(doc); setMenuOpen(null); }}
                        className="w-full px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                      >
                        <FilePlus2 className="w-3.5 h-3.5" /> {t('editor.menu.createSubPage')}
                      </button>
                      <button
                        type="button"
                        onClick={() => { onDeleteDoc(doc); setMenuOpen(null); }}
                        className="w-full px-2.5 py-2 rounded-lg hover:bg-red-500/10 text-[#DC2626] flex items-center gap-2 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> {t('editor.menu.deleteDoc')}
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {offlineConflict?.conflict && (
        <div
          data-testid="doc-offline-conflict-banner"
          className="shrink-0 px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 border-amber-500/30 text-xs"
        >
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              {offlineConflict.conflict.status === 403
                ? t('editor.offline.conflict403')
                : offlineConflict.conflict.status === 409
                  ? t('editor.offline.conflict409')
                  : t('editor.offline.conflictRejected', { status: offlineConflict.conflict.status })}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="doc-conflict-copy-btn"
              disabled={resolvingConflict}
              onClick={async () => {
                if (!offlineConflict?.id) return;
                setResolvingConflict(true);
                try {
                  const p = offlineConflict.payload || {};
                  const copyTitle = `${String(p.title || titleDraft || doc.title || t('editor.untitled'))} (${t('editor.offline.copySuffix')})`;
                  const created: any = await api.createDoc({
                    title: copyTitle,
                    emoji: doc.emoji,
                    category: doc.category || 'SOP',
                    doc_type: doc.doc_type || 'wiki',
                    location_space: doc.location_space || 'drive',
                    folder: doc.folder || 'SOP',
                    blocks: Array.isArray(p.blocks) ? p.blocks : blocksDraft,
                  });
                  await removeOutbox(offlineConflict.id);
                  setOfflineConflict(null);
                  setOfflinePending(false);
                  window.dispatchEvent(new CustomEvent('ekoflow:offline-conflict-resolved'));
                  flash(t('editor.offline.conflictResolvedCopy'));
                  if (created?.id) onOpenDoc(created.id);
                } catch (err: any) {
                  flash(err?.message || t('editor.offline.conflictResolveError'), 'err');
                } finally {
                  setResolvingConflict(false);
                }
              }}
              className="px-2.5 py-1 rounded-md border border-amber-600/40 bg-white dark:bg-transparent text-amber-900 dark:text-amber-100 font-semibold hover:bg-amber-500/15 cursor-pointer disabled:opacity-50"
            >
              {resolvingConflict ? t('editor.offline.resolving') : t('editor.offline.saveAsCopy')}
            </button>
            {offlineConflict.conflict.status === 409 && (
              <button
                type="button"
                data-testid="doc-conflict-overwrite-btn"
                disabled={resolvingConflict}
                onClick={async () => {
                  if (!offlineConflict?.id) return;
                  setResolvingConflict(true);
                  try {
                    const { expected_version: _omitVer, ...overwriteBody } = offlineConflict.payload || {};
                    const updated: any = await api.patchDoc(doc.id, overwriteBody);
                    const srvKey = getServerBaseUrl() || 'local';
                    if (updated?.id) void saveDocCache(srvKey, updated);
                    await removeOutbox(offlineConflict.id);
                    setOfflineConflict(null);
                    setOfflinePending(false);
                    window.dispatchEvent(new CustomEvent('ekoflow:offline-conflict-resolved'));
                    flash(t('editor.offline.conflictResolvedOverwrite'));
                  } catch (err: any) {
                    flash(err?.message || t('editor.offline.conflictResolveError'), 'err');
                  } finally {
                    setResolvingConflict(false);
                  }
                }}
                className="px-2.5 py-1 rounded-md bg-amber-600 text-white font-semibold hover:bg-amber-700 cursor-pointer disabled:opacity-50"
              >
                {resolvingConflict ? t('editor.offline.resolving') : t('editor.offline.overwrite')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main White Paper Canvas */}
      <div className="flex-1 overflow-y-auto">
        {doc.show_cover && <div className="h-24 sm:h-32 w-full" style={{ background: doc.cover_gradient }} />}

        <div className={`mx-auto px-5 sm:px-10 py-8 sm:py-10 space-y-5 ${doc.full_width ? 'max-w-none' : 'max-w-[780px]'}`}>
          {/* Document Title */}
          <input
            disabled={!canWrite || readOnly}
            value={titleDraft}
            onChange={(e) => {
              setTitleDraft(e.target.value);
              scheduleSave(e.target.value);
            }}
            data-testid="doc-title-input"
            placeholder={t('editor.titlePlaceholder')}
            className="w-full bg-transparent outline-none text-[26px] sm:text-[32px] font-bold tracking-tight placeholder:text-[var(--text-muted)]/60"
          />

          {/* Subtle Author Row matching Image 3 */}
          <div className="flex flex-wrap items-center gap-2 text-xs pb-2" style={{ color: 'var(--text-muted)' }}>
            <span
              className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold"
              style={{ background: author?.avatar_color || '#0052FF' }}
            >
              {author?.avatar_initials || 'EK'}
            </span>
            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>{author?.name || t('editor.memberFallback')}</span>
            <span>·</span>
            <span>{t('editor.meta.modifiedAt', { date: formatDateShort(doc.updated_at) })}</span>
            <span>·</span>
            <span
              data-testid="doc-stats-pill"
              className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-medium tabular-nums"
            >
              {t('editor.stats.summary', { words: docStats.words, minutes: docStats.readingMinutes })}
            </span>
          </div>

          {tocOpen && (
            <div
              data-testid="doc-toc-panel"
              className="rounded-xl border p-3.5 space-y-1.5 text-xs"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
            >
              <div className="flex items-center justify-between gap-2 pb-1 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
                <span className="font-bold flex items-center gap-1.5">
                  <ListTree className="w-3.5 h-3.5 text-[#0052FF]" /> {t('editor.toc.title')}
                </span>
                <button
                  type="button"
                  onClick={() => setTocOpen(false)}
                  className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {docHeadings.length === 0 ? (
                <div className="py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('editor.toc.emptyHint')}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {docHeadings.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => {
                        const target = document.querySelector(`[data-block-id="${h.id}"]`);
                        if (target instanceof HTMLElement) {
                          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                      }}
                      style={{ paddingLeft: `${(h.level - 1) * 14 + 8}px` }}
                      className="w-full text-left py-1 pr-2 rounded-lg hover:bg-[var(--bg-hover)] truncate cursor-pointer text-[12px]"
                    >
                      {h.text}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Attached Cloud Files (if any) */}
          {(doc.cloud_files?.length || 0) > 0 && (
            <div className="flex flex-wrap gap-2">
              {doc.cloud_files!.map((cf) => (
                <div
                  key={cf.id}
                  onClick={() => onPreviewFile?.(cloudToPreviewRecord(cf))}
                  className="rounded-lg border px-3 py-1.5 flex items-center gap-2 text-xs cursor-pointer hover:border-[#0052FF]"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Paperclip className="w-3.5 h-3.5 text-[#0052FF]" />
                  <span className="font-medium">{cf.name}</span>
                  <span className="text-[10.5px] font-num" style={{ color: 'var(--text-muted)' }}>{formatBytes(cf.size_bytes)}</span>
                  <a href={withAuthUrl(`/api/cloud/files/${cf.id}/content?download=1`)} download={cf.name} onClick={(e) => e.stopPropagation()}>
                    <Download className="w-3.5 h-3.5 text-[#0052FF]" />
                  </a>
                </div>
              ))}
            </div>
          )}

          {/* Clean Block Stream with Left-Margin + Trigger */}
          <div className="space-y-1.5 relative">
            {blocksDraft.map((b, idx) => {
              const peerFocusing = docRemotePeers.find((p) => p.activeId === b.id);
              const blockOpenComments = comments.filter((c) => c.block_id === b.id && !c.resolved);
              const isHighlighted = highlightedBlockId === b.id;
              const docRefsInBlock = Array.from(String(b.text || '').matchAll(/@\[([^\]]+)\]/g))
                .map((m) => allDocs.find((d) => (d.title || '').toLowerCase() === m[1].trim().toLowerCase()))
                .filter((d): d is DocItem => Boolean(d && d.id !== doc.id));
              return (
              <div
                key={b.id}
                data-block-id={b.id}
                onFocusCapture={() => setDocCursor(b.id, b.type)}
                className={`group relative flex items-start gap-1.5 rounded-lg transition ${
                  isHighlighted
                    ? 'bg-[#0052FF]/10 ring-2 ring-[#0052FF]/40 px-1.5'
                    : blockOpenComments.length > 0
                      ? 'bg-[#F59E0B]/10 border-r-2 border-r-[#F59E0B] pr-1.5'
                      : ''
                }`}
                style={peerFocusing ? { boxShadow: `inset 3px 0 0 0 ${peerFocusing.color}`, paddingLeft: 6 } : undefined}
              >
                {peerFocusing && (
                  <span
                    className="absolute -top-3 right-1 px-1.5 py-0.5 rounded text-[9.5px] font-bold text-white pointer-events-none z-10"
                    style={{ background: peerFocusing.color }}
                  >
                    {peerFocusing.name}
                  </span>
                )}
                {selectionAnchor?.blockId === b.id && (
                  <div
                    onMouseDown={(e) => e.preventDefault()}
                    className="absolute -top-10 left-8 z-30 flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-[#0B1F5C] text-white shadow-lg border border-white/10"
                  >
                    {canWrite && !readOnly && b.type !== 'code' && (
                      <>
                        <button
                          type="button"
                          data-testid={`inline-bold-${b.id}`}
                          title={t('editor.inline.bold')}
                          onClick={() => applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { bold: true }, true)}
                          className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                        >
                          <Bold className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid={`inline-italic-${b.id}`}
                          title={t('editor.inline.italic')}
                          onClick={() => applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { italic: true }, true)}
                          className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                        >
                          <Italic className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid={`inline-underline-${b.id}`}
                          title={t('editor.inline.underline')}
                          onClick={() => applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { underline: true }, true)}
                          className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                        >
                          <Underline className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid={`inline-code-${b.id}`}
                          title={t('editor.inline.code')}
                          onClick={() => applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { code: true }, true)}
                          className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                        >
                          <Code2 className="w-3.5 h-3.5" />
                        </button>
                        <div className="relative">
                          <button
                            type="button"
                            data-testid={`inline-color-${b.id}`}
                            title={t('editor.inline.color')}
                            onClick={() => {
                              setColorMenuOpen((v) => !v);
                              setLinkInputOpen(false);
                            }}
                            className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                          >
                            <Palette className="w-3.5 h-3.5" />
                          </button>
                          {colorMenuOpen && (
                            <div
                              onMouseDown={(e) => e.preventDefault()}
                              className="absolute top-9 left-0 z-40 p-2 rounded-xl shadow-lg border flex items-center gap-1.5"
                              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                            >
                              <button
                                type="button"
                                title={t('editor.inline.colorDefault')}
                                onClick={() => {
                                  applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { color: '' }, false);
                                  setColorMenuOpen(false);
                                }}
                                className="w-5 h-5 rounded-full border border-slate-300 bg-white flex items-center justify-center text-[10px] text-slate-500 cursor-pointer"
                              >
                                ×
                              </button>
                              {DOC_INLINE_COLORS.map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  title={hex}
                                  onClick={() => {
                                    applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { color: hex }, false);
                                    setColorMenuOpen(false);
                                  }}
                                  className="w-5 h-5 rounded-full border border-black/15 cursor-pointer"
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="relative">
                          <button
                            type="button"
                            data-testid={`inline-link-${b.id}`}
                            title={t('editor.inline.link')}
                            onClick={() => {
                              setLinkUrlDraft('https://');
                              setLinkInputOpen((v) => !v);
                              setColorMenuOpen(false);
                            }}
                            className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                          {linkInputOpen && (
                            <div
                              onMouseDown={(e) => e.stopPropagation()}
                              className="absolute top-9 left-0 z-40 p-2 rounded-xl shadow-lg border flex items-center gap-1.5 w-72"
                              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                            >
                              <input
                                type="url"
                                value={linkUrlDraft}
                                onChange={(e) => setLinkUrlDraft(e.target.value)}
                                placeholder={t('editor.inline.linkPlaceholder')}
                                className="flex-1 min-w-0 px-2 py-1 text-xs rounded-lg border bg-transparent outline-none"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const clean = sanitizeHref(linkUrlDraft);
                                  if (!clean) {
                                    flash(t('editor.toasts.invalidLinkUrl'), 'err');
                                    return;
                                  }
                                  applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { href: clean }, false);
                                  setLinkInputOpen(false);
                                }}
                                className="px-2 py-1 rounded-lg bg-[#0052FF] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                {t('editor.inline.linkApply')}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  applyInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd, { href: '' }, false);
                                  setLinkInputOpen(false);
                                }}
                                className="px-2 py-1 rounded-lg border text-[11px] cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                {t('editor.inline.linkRemove')}
                              </button>
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          data-testid={`inline-clear-${b.id}`}
                          title={t('editor.inline.clear')}
                          onClick={() => clearInlineFormattingToBlock(b.id, selectionAnchor.anchorStart, selectionAnchor.anchorEnd)}
                          className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                        >
                          <Eraser className="w-3.5 h-3.5" />
                        </button>
                        <div className="w-px h-4 bg-white/20 mx-0.5" />
                      </>
                    )}
                    <button
                      type="button"
                      data-testid={`anchor-comment-btn-${b.id}`}
                      onClick={() => {
                        setCommentAnchorDraft({
                          blockId: b.id,
                          anchorText: selectionAnchor.anchorText,
                          anchorStart: selectionAnchor.anchorStart,
                          anchorEnd: selectionAnchor.anchorEnd,
                        });
                        setSelectionAnchor(null);
                        setLinkInputOpen(false);
                        setColorMenuOpen(false);
                        setCollabTab('comments');
                        setCollabOpen(true);
                      }}
                      className="px-2 py-1 rounded-lg hover:bg-white/15 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <MessageSquare className="w-3 h-3" /> {t('editor.comments.commentSelection', { text: selectionAnchor.anchorText.slice(0, 20) })}
                    </button>
                  </div>
                )}
                {canWrite && !readOnly && (
                  <button
                    type="button"
                    data-testid={idx === 0 ? 'block-plus-btn' : `block-plus-${idx}`}
                    onClick={() => setSlashBlockIdx(slashBlockIdx === idx ? null : idx)}
                    title={t('editor.blocks.insertTitle')}
                    className={`mt-1 w-6 h-6 rounded-md flex items-center justify-center shrink-0 cursor-pointer transition ${
                      slashBlockIdx === idx || idx === 0
                        ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                        : 'opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}

                <div className="flex-1 min-w-0">
                  {b.type === 'divider' ? (
                    <hr className="my-3" style={{ borderColor: 'var(--border-subtle)' }} />
                  ) : b.type === 'columns' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 my-1">
                      {[0, 1].map((ci) => (
                        <textarea
                          key={ci}
                          rows={3}
                          disabled={!canWrite || readOnly}
                          value={b.columns?.[ci] || ''}
                          onChange={(e) => {
                            const nextCols: [string, string] = [b.columns?.[0] || '', b.columns?.[1] || ''];
                            nextCols[ci] = e.target.value;
                            updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, columns: nextCols } : x)));
                          }}
                          className="rounded-xl border p-2.5 text-xs bg-transparent outline-none focus:border-[#0052FF]"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        />
                      ))}
                    </div>
                  ) : b.type === 'image' ? (
                    <div className="rounded-xl border p-3 space-y-2 my-1" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
                      {uploadingBlock?.blockId === b.id ? (
                        <div className="py-4 text-center text-xs font-semibold text-[#0052FF]">
                          {t('editor.upload.progress', { name: uploadingBlock.name, percent: uploadingBlock.percent })}
                        </div>
                      ) : b.fileId || b.imageUrl ? (
                        <div className="space-y-2">
                          <div className="relative group/media inline-block max-w-full">
                            <img
                              src={b.fileId ? withAuthUrl(`/api/cloud/files/${b.fileId}/content`) : b.imageUrl}
                              alt={b.text || b.fileName || t('editor.blocks.image.altFallback')}
                              onClick={() => {
                                if (b.fileId && onPreviewFile) {
                                  onPreviewFile({
                                    id: b.fileId,
                                    original_name: b.fileName || 'image.png',
                                    stored_name: b.fileName || 'image.png',
                                    mime_type: b.mimeType || 'image/png',
                                    size_bytes: b.sizeBytes || 0,
                                    category: 'media',
                                    url: `/api/cloud/files/${b.fileId}/content`,
                                  });
                                }
                              }}
                              className="max-h-80 rounded-lg object-contain cursor-pointer border"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            />
                            {canWrite && !readOnly && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    pendingUploadTargetRef.current = { blockId: b.id, kind: 'image' };
                                    imageInputRef.current?.click();
                                  }}
                                  className="px-2 py-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
                                  style={{ borderColor: 'var(--border-subtle)' }}
                                >
                                  {t('editor.blocks.image.replaceLocal')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => updateBlocks(blocksDraft.filter((x) => x.id !== b.id))}
                                  className="px-2 py-1 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer font-medium"
                                >
                                  {t('editor.blocks.deleteBlock')}
                                </button>
                              </div>
                            )}
                          </div>
                          <input
                            disabled={!canWrite || readOnly}
                            value={b.text}
                            onChange={(e) => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, text: e.target.value } : x)))}
                            placeholder={t('editor.blocks.image.captionPlaceholder')}
                            className="w-full bg-transparent outline-none text-xs"
                            style={{ color: 'var(--text-muted)' }}
                          />
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              data-testid={`pick-local-image-${b.id}`}
                              onClick={() => {
                                pendingUploadTargetRef.current = { blockId: b.id, kind: 'image' };
                                imageInputRef.current?.click();
                              }}
                              className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer"
                            >
                              <Upload className="w-3.5 h-3.5" /> {t('editor.blocks.image.pickLocal')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCloudPickBlockId(b.id);
                                setCloudPickerOpen(true);
                              }}
                              className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              <HardDrive className="w-3.5 h-3.5 text-[#0052FF]" /> {t('editor.blocks.pickFromEkoDrive')}
                            </button>
                          </div>
                          <input
                            disabled={!canWrite || readOnly}
                            value={b.imageUrl || ''}
                            onChange={(e) => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, imageUrl: e.target.value } : x)))}
                            placeholder={t('editor.blocks.image.urlPlaceholder')}
                            className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                          />
                        </div>
                      )}
                    </div>
                  ) : b.type === 'file' ? (
                    <div className="rounded-xl border p-3 space-y-2 my-1" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
                      {uploadingBlock?.blockId === b.id ? (
                        <div className="py-4 text-center text-xs font-semibold text-[#0052FF]">
                          {t('editor.upload.progress', { name: uploadingBlock.name, percent: uploadingBlock.percent })}
                        </div>
                      ) : b.fileId ? (
                        <div className="space-y-2">
                          {b.mimeType?.startsWith('video/') && (
                            <video
                              controls
                              preload="metadata"
                              src={withAuthUrl(`/api/cloud/files/${b.fileId}/content`)}
                              className="w-full max-h-[380px] rounded-xl bg-black"
                            />
                          )}
                          {b.mimeType?.startsWith('audio/') && (
                            <audio
                              controls
                              src={withAuthUrl(`/api/cloud/files/${b.fileId}/content`)}
                              className="w-full"
                            />
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}>
                            <div
                              onClick={() =>
                                onPreviewFile?.({
                                  id: b.fileId!,
                                  original_name: b.fileName || 'tep-dinh-kem',
                                  stored_name: b.fileName || 'tep-dinh-kem',
                                  mime_type: b.mimeType || 'application/octet-stream',
                                  size_bytes: b.sizeBytes || 0,
                                  category: b.mimeType?.startsWith('video/') ? 'media' : b.mimeType?.startsWith('audio/') ? 'audio' : 'doc',
                                  url: `/api/cloud/files/${b.fileId}/content`,
                                })
                              }
                              className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                            >
                              {b.mimeType?.startsWith('video/') ? (
                                <Film className="w-4 h-4 text-[#0052FF] shrink-0" />
                              ) : (
                                <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />
                              )}
                              <div className="min-w-0">
                                <div className="text-xs font-semibold truncate">{b.fileName || t('editor.blocks.file.attachmentFallback')}</div>
                                <div className="text-[10.5px] font-num" style={{ color: 'var(--text-muted)' }}>
                                  EkoDrive · {formatBytes(b.sizeBytes || 0)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <a
                                href={withAuthUrl(`/api/cloud/files/${b.fileId}/content?download=1`)}
                                download={b.fileName}
                                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[#0052FF]"
                                title={t('editor.blocks.file.downloadTitle')}
                              >
                                <Download className="w-4 h-4" />
                              </a>
                              {canWrite && !readOnly && (
                                <button
                                  type="button"
                                  onClick={() => updateBlocks(blocksDraft.filter((x) => x.id !== b.id))}
                                  className="p-1.5 rounded-lg text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                                  title={t('editor.blocks.deleteBlock')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-testid={`pick-local-file-${b.id}`}
                            onClick={() => {
                              pendingUploadTargetRef.current = { blockId: b.id, kind: 'file' };
                              mediaInputRef.current?.click();
                            }}
                            className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer"
                          >
                            <Upload className="w-3.5 h-3.5" /> {t('editor.blocks.file.pickLocal')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCloudPickBlockId(b.id);
                              setCloudPickerOpen(true);
                            }}
                            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <HardDrive className="w-3.5 h-3.5 text-[#0052FF]" /> {t('editor.blocks.pickFromEkoDrive')}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : b.type === 'button' ? (
                    <div className="py-1">
                      <button
                        type="button"
                        onClick={() => flash(t('editor.blocks.button.triggered', { label: b.buttonLabel || t('editor.blocks.button.fallbackActionName') }))}
                        className="studio-btn-primary px-4 py-1.5 rounded-lg text-xs cursor-pointer"
                      >
                        {b.buttonLabel || t('editor.blocks.button.defaultLabel')}
                      </button>
                    </div>
                  ) : b.type === 'embed_base' ? (
                    <EmbeddedBaseCard
                      tableId={b.baseTableId || ''}
                      tables={baseTables}
                      onChangeTable={(tid) => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, baseTableId: tid } : x)))}
                    />
                  ) : b.type === 'table' ? (
                    <div className="rounded-xl border overflow-x-auto my-1" style={{ borderColor: 'var(--border-subtle)' }}>
                      <table className="w-full border-collapse text-xs">
                        <tbody>
                          {(b.rows || [[t('editor.blocks.table.column', { index: 1 }), t('editor.blocks.table.column', { index: 2 })]]).map((row, rIdx) => (
                            <tr key={rIdx} className={rIdx === 0 ? 'font-semibold' : ''} style={{ background: rIdx === 0 ? 'var(--bg-subtle)' : undefined }}>
                              {row.map((cell, cIdx) => (
                                <td key={cIdx} className="border p-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                                  <input
                                    disabled={!canWrite || readOnly}
                                    value={cell}
                                    onChange={(e) => {
                                      const nextRows = (b.rows || []).map((rr, ri) =>
                                        ri === rIdx ? rr.map((cc, ci) => (ci === cIdx ? e.target.value : cc)) : rr,
                                      );
                                      updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, rows: nextRows } : x)));
                                    }}
                                    className="w-full bg-transparent outline-none"
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : b.type === 'toggle' ? (
                    <div className="rounded-xl border p-2.5 space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, open: !x.open } : x)))}
                          className="p-0.5 cursor-pointer"
                        >
                          {b.open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </button>
                        <input
                          ref={(el) => { blockInputRefs.current[b.id] = el; }}
                          disabled={!canWrite || readOnly}
                          value={b.text}
                          onChange={(e) => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, text: e.target.value } : x)))}
                          placeholder={t('editor.blocks.toggle.titlePlaceholder')}
                          className="flex-1 bg-transparent outline-none text-sm font-semibold"
                        />
                      </div>
                      {b.open && (
                        <textarea
                          rows={2}
                          disabled={!canWrite || readOnly}
                          value={b.childrenText || ''}
                          onChange={(e) => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, childrenText: e.target.value } : x)))}
                          placeholder={t('editor.blocks.toggle.bodyPlaceholder')}
                          className="w-full pl-5 bg-transparent outline-none text-xs"
                          style={{ color: 'var(--text-secondary)' }}
                        />
                      )}
                    </div>
                  ) : (
                    <div
                      className={`flex items-start gap-2 rounded-lg transition ${
                        b.type === 'callout'
                          ? 'px-3.5 py-2.5 bg-[var(--accent-soft)] border-l-4 border-[#0052FF]'
                          : b.type === 'quote'
                          ? 'pl-3 border-l-2 border-[#D1D5DB] italic'
                          : b.type === 'code'
                          ? 'px-3 py-2 bg-[var(--bg-subtle)] font-mono text-xs'
                          : ''
                      }`}
                    >
                      {b.type === 'todo' && (
                        <input
                          type="checkbox"
                          disabled={!canWrite || readOnly}
                          checked={Boolean(b.checked)}
                          onChange={(e) => updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, checked: e.target.checked } : x)))}
                          className="w-4 h-4 mt-1.5 accent-[#0052FF] cursor-pointer shrink-0"
                        />
                      )}
                      {b.type === 'bullet' && <span className="mt-1 text-sm font-bold text-[#646A73] shrink-0">•</span>}
                      {b.type === 'number' && <span className="mt-1.5 text-xs font-num font-semibold text-[#646A73] shrink-0">{idx + 1}.</span>}

                      {b.type !== 'code' && hasRunFormatting(b.runs) && (focusedBlockId !== b.id || !canWrite || readOnly) ? (
                        <div
                          role={canWrite && !readOnly ? 'textbox' : undefined}
                          tabIndex={canWrite && !readOnly ? 0 : undefined}
                          onClick={() => {
                            if (!canWrite || readOnly) return;
                            setFocusedBlockId(b.id);
                            requestAnimationFrame(() => blockInputRefs.current[b.id]?.focus());
                          }}
                          className={`flex-1 min-w-0 py-1 leading-relaxed whitespace-pre-wrap break-words ${
                            canWrite && !readOnly ? 'cursor-text' : ''
                          } ${
                            b.type === 'h1'
                              ? 'text-2xl font-bold'
                              : b.type === 'h2'
                              ? 'text-lg font-bold'
                              : b.type === 'h3'
                              ? 'text-base font-semibold'
                              : 'text-[14px]'
                          } ${b.type === 'todo' && b.checked ? 'line-through opacity-60' : ''}`}
                        >
                          {renderInlineRuns(b.text, b.runs)}
                        </div>
                      ) : (
                      <textarea
                        rows={1}
                        ref={(el) => {
                          blockInputRefs.current[b.id] = el;
                          if (el) {
                            el.style.height = 'auto';
                            el.style.height = `${el.scrollHeight}px`;
                          }
                        }}
                        disabled={!canWrite || readOnly}
                        value={b.text}
                        onFocus={() => setFocusedBlockId(b.id)}
                        onBlur={() => {
                          if (!linkInputOpen && !colorMenuOpen) {
                            setFocusedBlockId((cur) => (cur === b.id ? null : cur));
                          }
                        }}
                        style={{ fieldSizing: 'content' } as any}
                        onCompositionStart={() => {
                          isComposingRef.current = true;
                        }}
                        onCompositionEnd={() => {
                          isComposingRef.current = false;
                        }}
                        onBeforeInput={(e) => {
                          const inputType = (e.nativeEvent as InputEvent)?.inputType;
                          const guard = lastBlockSplitRef.current;
                          if (
                            inputType === 'insertLineBreak' &&
                            guard &&
                            performance.now() - guard.ts < 150 &&
                            (guard.oldId === b.id || guard.newId === b.id)
                          ) {
                            e.preventDefault();
                          }
                        }}
                        onInput={(e) => {
                          const el = e.currentTarget;
                          el.style.height = 'auto';
                          el.style.height = `${el.scrollHeight}px`;
                        }}
                        onSelect={(e) => {
                          const el = e.currentTarget;
                          const s = el.selectionStart ?? 0;
                          const en = el.selectionEnd ?? 0;
                          if (en > s) {
                            const selected = b.text.slice(s, en).trim();
                            if (selected) {
                              setSelectionAnchor({ blockId: b.id, anchorText: selected.slice(0, 240), anchorStart: s, anchorEnd: en });
                              return;
                            }
                          }
                          if (selectionAnchor?.blockId === b.id) setSelectionAnchor(null);
                        }}
                        onChange={(e) => {
                          const val = e.target.value;
                          const caretPos = e.target.selectionStart ?? val.length;
                          const splitGuard = lastBlockSplitRef.current;
                          if (splitGuard && performance.now() - splitGuard.ts < 150) {
                            if (splitGuard.oldId === b.id && val.endsWith('\n')) {
                              lastBlockSplitRef.current = null;
                              const trimmed = val.slice(0, -1);
                              e.currentTarget.value = trimmed;
                              return;
                            }
                            if (splitGuard.newId === b.id && val.startsWith('\n')) {
                              lastBlockSplitRef.current = null;
                              const trimmed = val.slice(1);
                              e.currentTarget.value = trimmed;
                              try {
                                e.currentTarget.setSelectionRange(0, 0);
                              } catch {}
                              return;
                            }
                          }
                          if (val === '/') {
                            setSlashBlockIdx(idx);
                          } else if (slashBlockIdx === idx && !val.startsWith('/')) {
                            setSlashBlockIdx(null);
                          }

                          // Detect @mention trigger before caret
                          const beforeCaret = val.slice(0, caretPos);
                          const mentionMatch = /(?:^|\s)@([^\s@\[]*)$/.exec(beforeCaret);
                          if (mentionMatch) {
                            const atPos = beforeCaret.lastIndexOf('@');
                            setMentionPopup({ blockIdx: idx, blockId: b.id, atPos, caretPos, query: mentionMatch[1] || '' });
                          } else if (mentionPopup?.blockId === b.id) {
                            setMentionPopup(null);
                          }

                          if (b.type === 'p') {
                            const mdMap: [string, DocBlockType, Partial<DocBlock>][] = [
                              ['### ', 'h3', {}],
                              ['## ', 'h2', {}],
                              ['# ', 'h1', {}],
                              ['- ', 'bullet', {}],
                              ['* ', 'bullet', {}],
                              ['1. ', 'number', {}],
                              ['[] ', 'todo', { checked: false }],
                              ['[ ] ', 'todo', { checked: false }],
                              ['> ', 'callout', {}],
                            ];
                            const matched = mdMap.find(([prefix]) => val.startsWith(prefix));
                            if (matched) {
                              const [prefix, nextType, extra] = matched;
                              const restText = val.slice(prefix.length);
                              setSlashBlockIdx(null);
                              updateBlocks(
                                blocksDraft.map((x, i) =>
                                  i === idx ? { ...x, type: nextType, text: restText, ...extra } : x,
                                ),
                                true,
                              );
                              return;
                            }
                          }
                          updateBlocks(
                            blocksDraft.map((x, i) => {
                              if (i !== idx) return x;
                              const nextRuns = reconcileRunsWithTextEdit(x.text, val, x.runs);
                              const updated: DocBlock = { ...x, text: val };
                              if (nextRuns) updated.runs = nextRuns;
                              else delete updated.runs;
                              return updated;
                            }),
                          );
                        }}
                        onKeyDown={(e) => {
                          const mod = e.ctrlKey || e.metaKey;
                          if (mod && b.type !== 'code') {
                            const keyLow = e.key.toLowerCase();
                            const selS = e.currentTarget.selectionStart ?? 0;
                            const selE = e.currentTarget.selectionEnd ?? 0;
                            if (selE > selS && (keyLow === 'b' || keyLow === 'i' || keyLow === 'u')) {
                              e.preventDefault();
                              applyInlineFormattingToBlock(
                                b.id,
                                selS,
                                selE,
                                keyLow === 'b' ? { bold: true } : keyLow === 'i' ? { italic: true } : { underline: true },
                                true,
                              );
                              return;
                            }
                          }
                          if (mod && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            flushSave().then(() => flash(t('editor.toasts.docSaved')));
                            return;
                          }
                          if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey && undoStackRef.current.length > 0) {
                            e.preventDefault();
                            handleDocUndo();
                            return;
                          }
                          if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) && redoStackRef.current.length > 0) {
                            e.preventDefault();
                            handleDocRedo();
                            return;
                          }

                          if (
                            e.nativeEvent.isComposing ||
                            isComposingRef.current ||
                            e.key === 'Process' ||
                            e.keyCode === 229
                          ) {
                            return;
                          }

                          if (e.key === 'Escape' && slashBlockIdx !== null) {
                            e.preventDefault();
                            setSlashBlockIdx(null);
                            return;
                          }
                          if (e.key === 'Escape' && mentionPopup) {
                            e.preventDefault();
                            setMentionPopup(null);
                            return;
                          }

                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            setSlashBlockIdx(null);
                            const el = e.currentTarget;
                            const pos = el.selectionStart ?? b.text.length;
                            const endPos = el.selectionEnd ?? pos;

                            if ((b.type === 'todo' || b.type === 'bullet' || b.type === 'number') && !b.text.trim()) {
                              updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, type: 'p', text: '' } : x)), true);
                              return;
                            }

                            const before = b.text.slice(0, pos);
                            const after = b.text.slice(endPos);
                            const { beforeRuns, afterRuns } = splitRunsAtOffset(b.text, b.runs, pos, endPos);
                            const nextId = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
                            lastBlockSplitRef.current = { oldId: b.id, newId: nextId, ts: performance.now() };
                            pendingFocusBlockRef.current = { id: nextId, caret: 0 };
                            const created: DocBlock = {
                              id: nextId,
                              type: b.type === 'todo' || b.type === 'bullet' || b.type === 'number' ? b.type : 'p',
                              text: after,
                              ...(afterRuns ? { runs: afterRuns } : {}),
                              ...(b.type === 'todo' ? { checked: false } : {}),
                            };
                            const updatedPrev: DocBlock = { ...b, text: before };
                            if (beforeRuns) updatedPrev.runs = beforeRuns;
                            else delete updatedPrev.runs;
                            const next = [
                              ...blocksDraft.slice(0, idx),
                              updatedPrev,
                              created,
                              ...blocksDraft.slice(idx + 1),
                            ];
                            updateBlocks(next, true);
                          } else if (
                            e.key === 'Backspace' &&
                            e.currentTarget.selectionStart === 0 &&
                            e.currentTarget.selectionEnd === 0
                          ) {
                            if (b.type !== 'p' && !b.text) {
                              e.preventDefault();
                              updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, type: 'p' } : x)), true);
                              return;
                            }
                            if (idx > 0 && blocksDraft.length > 1) {
                              const prev = blocksDraft[idx - 1];
                              const nonMergeTypes = ['image', 'video', 'file', 'divider', 'button', 'embed_base', 'table', 'toggle'];
                              if (prev && !nonMergeTypes.includes(prev.type)) {
                                e.preventDefault();
                                const prevClean = prev.text.replace(/\n$/, '');
                                const curClean = b.text.replace(/^\n/, '');
                                const caretAt = prevClean.length;
                                pendingFocusBlockRef.current = { id: prev.id, caret: caretAt };
                                const mergedRuns =
                                  hasRunFormatting(prev.runs) || hasRunFormatting(b.runs)
                                    ? [
                                        ...(prev.runs || (prevClean ? [{ text: prevClean }] : [])),
                                        ...(b.runs || (curClean ? [{ text: curClean }] : [])),
                                      ]
                                    : undefined;
                                const next = blocksDraft
                                  .map((x, i) => {
                                    if (i !== idx - 1) return x;
                                    const out: DocBlock = { ...x, text: prevClean + curClean };
                                    if (mergedRuns) out.runs = normalizeRuns(prevClean + curClean, mergedRuns);
                                    else delete out.runs;
                                    return out;
                                  })
                                  .filter((_, i) => i !== idx);
                                updateBlocks(next, true);
                              } else if (!b.text) {
                                e.preventDefault();
                                updateBlocks(blocksDraft.filter((_, i) => i !== idx), true);
                              }
                            }
                          } else if (
                            e.key === 'ArrowUp' &&
                            e.currentTarget.selectionStart === 0 &&
                            e.currentTarget.selectionEnd === 0 &&
                            idx > 0
                          ) {
                            const prev = blocksDraft[idx - 1];
                            const prevEl = prev ? blockInputRefs.current[prev.id] : null;
                            if (prevEl) {
                              e.preventDefault();
                              prevEl.focus();
                              const endLen = prev.text.length;
                              try {
                                prevEl.setSelectionRange(endLen, endLen);
                              } catch {}
                            }
                          } else if (
                            e.key === 'ArrowDown' &&
                            e.currentTarget.selectionStart === b.text.length &&
                            idx < blocksDraft.length - 1
                          ) {
                            const nextBlk = blocksDraft[idx + 1];
                            const nextEl = nextBlk ? blockInputRefs.current[nextBlk.id] : null;
                            if (nextEl) {
                              e.preventDefault();
                              nextEl.focus();
                              try {
                                nextEl.setSelectionRange(0, 0);
                              } catch {}
                            }
                          }
                        }}
                        placeholder={
                          b.type === 'h1'
                            ? t('editor.blocks.placeholder.h1')
                            : b.type === 'h2'
                            ? t('editor.blocks.placeholder.h2')
                            : idx === 0
                            ? t('editor.blocks.placeholder.slashHint')
                            : t('editor.blocks.placeholder.body')
                        }
                        className={`flex-1 bg-transparent outline-none min-w-0 py-1 resize-none overflow-hidden leading-relaxed ${
                          b.type === 'h1'
                            ? 'text-2xl font-bold'
                            : b.type === 'h2'
                            ? 'text-lg font-bold'
                            : b.type === 'h3'
                            ? 'text-base font-semibold'
                            : 'text-[14px]'
                        } ${b.type === 'todo' && b.checked ? 'line-through opacity-60' : ''}`}
                      />
                      )}

                      {b.type === 'todo' && b.text.trim() && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.createTask({ title: b.text.trim(), source_channel_id: activeChannelId, priority: 'medium' });
                              flash(t('editor.blocks.todo.pushedToKanban'));
                            } catch (err: any) {
                              flash(err?.message || t('editor.errors.createTaskFailed'), 'err');
                            }
                          }}
                          className="opacity-0 group-hover:opacity-100 px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[#0052FF] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0 transition"
                        >
                          <ArrowRightCircle className="w-3 h-3" /> {t('editor.blocks.todo.pushTaskLabel')}
                        </button>
                      )}
                    </div>
                  )}

                  {docRefsInBlock.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-1 pl-1">
                      {docRefsInBlock.map((refDoc) => (
                        <button
                          key={refDoc.id}
                          type="button"
                          onClick={() => onOpenDoc(refDoc.id)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[#0052FF] text-[11px] font-semibold hover:underline cursor-pointer"
                        >
                          <FileText className="w-3 h-3" />
                          <span>{refDoc.title || t('editor.untitledShort')}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* In-Editor @mention Popup (Users & Docs) */}
                  {mentionPopup?.blockId === b.id && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setMentionPopup(null)} />
                      <div
                        data-testid="doc-mention-popover"
                        className="studio-popover absolute left-7 top-9 z-40 w-72 rounded-xl p-2 space-y-2 text-xs max-h-64 overflow-y-auto"
                      >
                        <div>
                          <div className="px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                            {t('editor.mentions.membersHeading')}
                          </div>
                          {users
                            .filter((u) => u.id !== 'u-ekobot' && (!mentionPopup.query || u.name.toLowerCase().includes(mentionPopup.query.toLowerCase())))
                            .slice(0, 5)
                            .map((u) => (
                              <button
                                key={u.id}
                                type="button"
                                onClick={async () => {
                                  const before = b.text.slice(0, mentionPopup.atPos);
                                  const after = b.text.slice(mentionPopup.caretPos);
                                  const inserted = `@${u.name} `;
                                  const nextText = `${before}${inserted}${after}`;
                                  setMentionPopup(null);
                                  pendingFocusBlockRef.current = { id: b.id, caret: before.length + inserted.length };
                                  updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, text: nextText } : x)), true);
                                  try {
                                    await api.mentionInDoc(doc.id, { user_ids: [u.id], block_id: b.id, excerpt: nextText.slice(0, 140) });
                                    flash(t('editor.mentions.mentionedToast', { name: u.name }));
                                  } catch (err: any) {
                                    flash(err?.message || t('editor.errors.mentionNotifyFailed'), 'err');
                                  }
                                }}
                                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                              >
                                <span
                                  className="w-5 h-5 rounded-full text-white text-[9px] font-bold flex items-center justify-center shrink-0"
                                  style={{ background: u.avatar_color || '#0052FF' }}
                                >
                                  {u.avatar_initials || u.name.slice(0, 2).toUpperCase()}
                                </span>
                                <span className="font-medium truncate">{u.name}</span>
                              </button>
                            ))}
                        </div>
                        <div className="pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          <div className="px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                            {t('editor.mentions.docsHeading')}
                          </div>
                          {allDocs
                            .filter((d) => d.id !== doc.id && (!mentionPopup.query || (d.title || '').toLowerCase().includes(mentionPopup.query.toLowerCase())))
                            .slice(0, 5)
                            .map((d) => (
                              <button
                                key={d.id}
                                type="button"
                                onClick={() => {
                                  const before = b.text.slice(0, mentionPopup.atPos);
                                  const after = b.text.slice(mentionPopup.caretPos);
                                  const inserted = `@[${d.title || t('editor.untitledShort')}] `;
                                  const nextText = `${before}${inserted}${after}`;
                                  setMentionPopup(null);
                                  pendingFocusBlockRef.current = { id: b.id, caret: before.length + inserted.length };
                                  updateBlocks(blocksDraft.map((x, i) => (i === idx ? { ...x, text: nextText } : x)), true);
                                }}
                                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                              >
                                <FileText className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                                <span className="truncate">{d.title || t('editor.untitled')}</span>
                              </button>
                            ))}
                        </div>
                      </div>
                    </>
                  )}

                  {/* Image-3 Dual-Section Slash / + Block Menu */}
                  {slashBlockIdx === idx && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setSlashBlockIdx(null)} />
                      <div
                        data-testid="doc-slash-menu"
                        className="studio-popover absolute left-7 top-8 z-40 w-[264px] rounded-xl p-3 space-y-3"
                      >
                        <div>
                          <div className="text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
                            {t('slash.sections.basic')}
                          </div>
                          <div className="grid grid-cols-6 gap-1">
                            {BASIC_GRID.map((item) => {
                              const Icon = item.icon;
                              return (
                                <button
                                  key={item.label}
                                  type="button"
                                  data-testid={`slash-opt-${item.type}`}
                                  onClick={() => convertOrInsertBlock(idx, item.type)}
                                  title={item.type.toUpperCase()}
                                  className="h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-xs font-semibold cursor-pointer"
                                >
                                  {Icon ? <Icon className="w-3.5 h-3.5" /> : item.short}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          <div className="text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                            {t('slash.sections.common')}
                          </div>
                          <div className="space-y-0.5 text-xs">
                            {COMMON_MENU.map((c) => {
                              const Icon = c.icon;
                              return (
                                <button
                                  key={c.type}
                                  type="button"
                                  onClick={() => convertOrInsertBlock(idx, c.type)}
                                  className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
                                >
                                  <Icon className="w-4 h-4 shrink-0" style={{ color: c.color }} />
                                  <span>{t(c.labelKey)}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Per-block inline comment trigger */}
                <button
                  type="button"
                  data-testid={`block-comment-trigger-${b.id}`}
                  onClick={() => {
                    setCommentAnchorDraft({
                      blockId: b.id,
                      anchorText: b.text ? b.text.slice(0, 120) : null,
                    });
                    setCollabTab('comments');
                    setCollabOpen(true);
                  }}
                  title={t('editor.comments.commentBlockTitle')}
                  className={`mt-1 px-1.5 py-1 rounded-md text-[10.5px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer transition ${
                    blockOpenComments.length > 0
                      ? 'bg-[#F59E0B]/20 text-[#B45309] opacity-100'
                      : 'opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  <MessageSquare className="w-3 h-3" />
                  {blockOpenComments.length > 0 && <span className="tabular-nums">{blockOpenComments.length}</span>}
                </button>
              </div>
              );
            })}
          </div>

          {/* Starter Template Cards Strip matching Image 3 (only shown when empty doc) */}
          {isEmptyCanvas && canWrite && !readOnly && (
            <div className="pt-8 space-y-2.5" data-testid="doc-starter-templates">
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('editor.templates.starterHeading')}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {DOC_STARTER_TEMPLATES.slice(0, 3).map((tpl) => (
                  <button
                    key={tpl.key}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="rounded-xl border p-3 text-left hover:border-[#0052FF] cursor-pointer transition space-y-1.5"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="text-xs font-bold" style={{ color: tpl.accent }}>{tpl.label}</div>
                    <div className="text-[11px] line-clamp-2" style={{ color: 'var(--text-muted)' }}>{tpl.subtitle}</div>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setTemplateGalleryOpen(true)}
                  className="rounded-xl border p-3 flex flex-col items-center justify-center gap-1.5 hover:border-[#0052FF] cursor-pointer transition text-xs font-semibold"
                  style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
                >
                  <Plus className="w-4 h-4 text-[#0052FF]" />
                  <span>{t('editor.templates.moreTemplates')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Revisions Drawer */}
      {revOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#0B101D]/45" onClick={() => setRevOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md h-full p-5 overflow-y-auto space-y-3" style={{ background: 'var(--bg-elevated)' }}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <History className="w-4 h-4 text-[#0052FF]" /> {t('editor.revisions.titleCount', { count: revisions.length })}
              </h3>
              <button type="button" onClick={() => setRevOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2">
              {revisions.map((r) => (
                <div key={r.id} className="rounded-xl border p-3 space-y-1.5 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#0052FF]">v{r.version_num} · {r.title}</span>
                    <span className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                      {formatDateShort(r.created_at)} {formatTimeShort(r.created_at)}
                    </span>
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{r.summary}</div>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const restoredRes: any = await api.restoreDocRevision(doc.id, r.id);
                          const restoredDoc = restoredRes?.doc || restoredRes;
                          if (restoredDoc?.title !== undefined) setTitleDraft(restoredDoc.title);
                          if (Array.isArray(restoredDoc?.blocks)) setBlocksDraft(restoredDoc.blocks);
                          if (Array.isArray(restoredRes?.revisions)) setRevisions(restoredRes.revisions);
                          setTitleSaveState('saved');
                          setRevOpen(false);
                          flash(t('editor.revisions.restored', { version: r.version_num }));
                        } catch (err: any) {
                          flash(err?.message || t('editor.errors.restoreRevisionFailed'), 'err');
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0052FF] hover:underline cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> {t('editor.revisions.restoreBtn')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Hidden Local OS File Pickers for DOCX Import, Image & Video/File Blocks */}
      <input
        ref={docxInputRef}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        data-testid="doc-import-docx-input"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const res: any = await api.importDocxFile(f, doc.id);
            const updatedDoc = res?.doc || res;
            if (updatedDoc?.title !== undefined) setTitleDraft(updatedDoc.title);
            if (Array.isArray(updatedDoc?.blocks)) setBlocksDraft(updatedDoc.blocks);
            flash(t('editor.import.docxSuccess', { name: f.name }));
          } catch (err: any) {
            flash(err?.message || t('editor.errors.importDocxFailed'), 'err');
          }
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        data-testid="doc-image-file-input"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const targetId =
            pendingUploadTargetRef.current?.kind === 'image'
              ? pendingUploadTargetRef.current.blockId
              : [...blocksDraft].reverse().find((x) => x.type === 'image' && !x.fileId)?.id;
          if (targetId) {
            await uploadLocalFileForBlock(targetId, f, 'image');
          }
        }}
      />
      <input
        ref={mediaInputRef}
        type="file"
        data-testid="doc-media-file-input"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const targetId =
            pendingUploadTargetRef.current?.kind === 'file'
              ? pendingUploadTargetRef.current.blockId
              : [...blocksDraft].reverse().find((x) => x.type === 'file' && !x.fileId)?.id;
          if (targetId) {
            await uploadLocalFileForBlock(targetId, f, 'file');
          }
        }}
      />

      {/* Cloud Picker */}
      <CloudPickerModal
        open={cloudPickerOpen}
        onClose={() => {
          setCloudPickerOpen(false);
          setCloudPickBlockId(null);
        }}
        cloudFiles={cloudFiles}
        onConfirm={async (picked) => {
          if (cloudPickBlockId && picked[0]) {
            const cf = picked[0];
            const next = blocksDraft.map((b) =>
              b.id === cloudPickBlockId
                ? {
                    ...b,
                    fileId: cf.id,
                    fileName: cf.name,
                    mimeType: cf.mime_type,
                    sizeBytes: cf.size_bytes,
                    imageUrl: b.type === 'image' ? `/api/cloud/files/${cf.id}/content` : b.imageUrl,
                  }
                : b,
            );
            setCloudPickBlockId(null);
            updateBlocks(next);
            flash(t('editor.upload.insertedFromDrive', { name: cf.name }));
            return;
          }
          const merged = [...(doc.cloud_files || [])];
          for (const p of picked) {
            if (!merged.some((x) => x.id === p.id)) merged.push(p);
          }
          await api.patchDoc(doc.id, { cloud_files: merged });
          flash(t('editor.upload.attachedFromDrive'));
        }}
      />

      {/* Template Picker Modal */}
      {templateGalleryOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setTemplateGalleryOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{t('editor.templates.modalTitle')}</h3>
              <button type="button" onClick={() => setTemplateGalleryOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {DOC_STARTER_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={async () => {
                    setTemplateGalleryOpen(false);
                    await applyTemplate(tpl);
                  }}
                  className="rounded-xl border p-3 text-left hover:border-[#0052FF] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="text-xs font-bold" style={{ color: tpl.accent }}>{tpl.label}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tpl.subtitle}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ACL / Permissions Modal */}
      <MotionModal
        open={aclOpen}
        onClose={() => setAclOpen(false)}
        title={t('editor.acl.modalTitle')}
        subtitle={titleDraft || t('editor.untitled')}
        size="lg"
      >
        <div data-testid="doc-acl-modal" className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>{t('editor.acl.defaultVisibility')}</div>
            <SegmentedTabs
              value={aclVisibility}
              onChange={(v) => setAclVisibility(v as 'org' | 'restricted' | 'private')}
              items={[
                { id: 'org', label: t('editor.acl.visibilityOrg') },
                { id: 'restricted', label: t('editor.acl.visibilityRestricted') },
                { id: 'private', label: t('editor.acl.visibilityPrivate') },
              ]}
            />
          </div>

          <div
            className="rounded-xl border p-3 space-y-2"
            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
          >
            <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>{t('editor.acl.grantSectionTitle')}</div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-1.5">
              <select
                value={aclAddType}
                onChange={(e) => {
                  setAclAddType(e.target.value as 'user' | 'department');
                  setAclAddId('');
                }}
                className="studio-input rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="user">{t('editor.acl.subjectUser')}</option>
                <option value="department">{t('editor.acl.subjectDepartment')}</option>
              </select>
              <select
                value={aclAddId}
                onChange={(e) => setAclAddId(e.target.value)}
                className="studio-input sm:col-span-2 rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="">{t('editor.acl.selectTarget')}</option>
                {aclAddType === 'user'
                  ? users.filter((u) => u.id !== 'u-ekobot').map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))
                  : departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
              </select>
              <select
                value={aclAddLevel}
                onChange={(e) => setAclAddLevel(e.target.value as 'view' | 'comment' | 'edit')}
                className="studio-input rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="view">{t('editor.acl.levelView')}</option>
                <option value="comment">{t('editor.acl.levelComment')}</option>
                <option value="edit">{t('editor.acl.levelEdit')}</option>
              </select>
            </div>
            <button
              type="button"
              disabled={!aclAddId}
              onClick={() => {
                if (!aclAddId) return;
                const label =
                  aclAddType === 'user'
                    ? users.find((u) => u.id === aclAddId)?.name || aclAddId
                    : departments.find((d) => d.id === aclAddId)?.name || aclAddId;
                setAclEntries((prev) => {
                  const filtered = prev.filter((x) => !(x.subject_type === aclAddType && x.subject_id === aclAddId));
                  return [...filtered, { subject_type: aclAddType, subject_id: aclAddId, access_level: aclAddLevel, label }];
                });
                setAclAddId('');
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              {t('editor.acl.addEntry')}
            </button>
          </div>

          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            <div className="font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('editor.acl.entriesCount', { count: aclEntries.length })}
            </div>
            {aclEntries.length === 0 ? (
              <div className="rounded-lg border p-3 text-center" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                {t('editor.acl.noEntries')}
              </div>
            ) : (
              aclEntries.map((ent) => (
                <div
                  key={`${ent.subject_type}-${ent.subject_id}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {ent.label || (ent.subject_type === 'user' ? getUser(ent.subject_id)?.name : ent.subject_id)}
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      {ent.subject_type === 'department' ? t('editor.acl.subjectDepartment') : t('editor.acl.subjectUser')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge
                      tone="accent"
                      label={ent.access_level === 'edit' ? t('editor.acl.levelEdit') : ent.access_level === 'comment' ? t('editor.acl.levelComment') : t('editor.acl.levelViewOnly')}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setAclEntries((prev) =>
                          prev.filter((x) => !(x.subject_type === ent.subject_type && x.subject_id === ent.subject_id)),
                        )
                      }
                      className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
            <button
              type="button"
              onClick={() => setAclOpen(false)}
              className="px-3.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {t('editor.acl.cancel')}
            </button>
            <button
              type="button"
              data-testid="doc-acl-save-btn"
              disabled={aclSaving}
              onClick={async () => {
                setAclSaving(true);
                try {
                  await api.updateDocPermissions(doc.id, {
                    visibility: aclVisibility,
                    entries: aclEntries.map(({ subject_type, subject_id, access_level }) => ({
                      subject_type,
                      subject_id,
                      access_level,
                    })),
                  });
                  setAclOpen(false);
                  flash(t('editor.acl.updated'));
                } catch (err: any) {
                  flash(err?.message || t('editor.errors.savePermissionsFailed'));
                } finally {
                  setAclSaving(false);
                }
              }}
              className="studio-btn-primary px-4 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              {aclSaving ? t('editor.acl.saving') : t('editor.acl.save')}
            </button>
          </div>
        </div>
      </MotionModal>

      {/* Comments & Cross-Module Backlinks Drawer */}
      <MotionDrawer
        open={collabOpen}
        onClose={() => setCollabOpen(false)}
        title={t('editor.collabDrawer.title')}
        subtitle={titleDraft || t('editor.untitled')}
        width="md"
      >
        <div data-testid="doc-collab-drawer" className="space-y-4 text-xs">
          <SegmentedTabs
            value={collabTab}
            onChange={(v) => setCollabTab(v as 'comments' | 'links')}
            items={[
              { id: 'comments', label: t('editor.collabDrawer.tabComments'), count: comments.length, icon: MessageSquare },
              {
                id: 'links',
                label: t('editor.collabDrawer.tabLinks'),
                count: linkBundle.links.length + linkBundle.backlinks.length,
                icon: Link2,
              },
            ]}
          />

          {collabTab === 'comments' ? (
            <div className="space-y-3">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newComment.trim()) return;
                  try {
                    const created = await api.addDocComment(doc.id, {
                      content: newComment.trim(),
                      block_id: commentAnchorDraft?.blockId || null,
                      anchor_text: commentAnchorDraft?.anchorText || null,
                      anchor_start: commentAnchorDraft?.anchorStart ?? null,
                      anchor_end: commentAnchorDraft?.anchorEnd ?? null,
                      parent_comment_id: replyParentId || null,
                      mentions: commentMentions,
                    });
                    setComments((prev) => (prev.some((c) => c.id === created.id) ? prev : [...prev, created]));
                    setNewComment('');
                    setCommentAnchorDraft(null);
                    setReplyParentId(null);
                    setCommentMentions([]);
                    flash(t('editor.comments.sent'));
                  } catch (err: any) {
                    flash(err?.message || t('editor.errors.postCommentFailed'), 'err');
                  }
                }}
                className="space-y-2 rounded-xl border p-3"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                {commentAnchorDraft && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#F59E0B]/15 text-[#B45309] text-[11px]">
                    <span className="truncate">
                      {t('editor.comments.attachedTarget', {
                        target: commentAnchorDraft.anchorText ? `“${commentAnchorDraft.anchorText}”` : `#${commentAnchorDraft.blockId}`,
                      })}
                    </span>
                    <button type="button" onClick={() => setCommentAnchorDraft(null)} className="cursor-pointer shrink-0">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
                {replyParentId && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] text-[11px]">
                    <span>{t('editor.comments.replyingBanner')}</span>
                    <button type="button" onClick={() => setReplyParentId(null)} className="cursor-pointer shrink-0">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
                <textarea
                  rows={2}
                  data-testid="doc-comment-input"
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  placeholder={t('editor.comments.inputPlaceholder')}
                  className="studio-input w-full rounded-lg p-2 text-xs resize-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <select
                    value=""
                    onChange={(e) => {
                      const uid = e.target.value;
                      if (!uid) return;
                      if (!commentMentions.includes(uid)) {
                        setCommentMentions((prev) => [...prev, uid]);
                        const u = getUser(uid);
                        if (u && !newComment.includes(`@${u.name}`)) {
                          setNewComment((prev) => `${prev ? `${prev} ` : ''}@${u.name} `);
                        }
                      }
                      e.target.value = '';
                    }}
                    className="studio-input rounded-lg px-2 py-1 text-[11px]"
                  >
                    <option value="">{t('editor.comments.mentionSelectPlaceholder')}</option>
                    {users
                      .filter((u) => u.id !== 'u-ekobot')
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                  </select>
                  <button type="submit" data-testid="doc-comment-submit" className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
                    {t('editor.comments.submit')}
                  </button>
                </div>
                {commentMentions.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {commentMentions.map((uid) => (
                      <span key={uid} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[#0052FF] text-[10.5px] font-semibold">
                        @{getUser(uid)?.name || uid}
                        <button type="button" onClick={() => setCommentMentions((prev) => prev.filter((x) => x !== uid))} className="cursor-pointer">
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </form>

              <div className="flex items-center justify-between">
                <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                  {t('editor.comments.listHeading')}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCommentFilter('open')}
                    className={`px-2 py-0.5 rounded cursor-pointer ${commentFilter === 'open' ? 'font-bold' : ''}`}
                    style={commentFilter === 'open' ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : { color: 'var(--text-muted)' }}
                  >
                    {t('editor.comments.filterOpen')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCommentFilter('all')}
                    className={`px-2 py-0.5 rounded cursor-pointer ${commentFilter === 'all' ? 'font-bold' : ''}`}
                    style={commentFilter === 'all' ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : { color: 'var(--text-muted)' }}
                  >
                    {t('editor.comments.filterAll')}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {comments
                  .filter((c) => !c.parent_comment_id && (commentFilter === 'all' || !c.resolved))
                  .map((c) => {
                    const replies = comments.filter((r) => r.parent_comment_id === c.id);
                    return (
                    <div
                      key={c.id}
                      className="rounded-xl border p-3 space-y-2"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold" style={{ color: 'var(--text-primary)' }}>{c.user_name || t('editor.memberFallback')}</span>
                        <span className="text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          {formatDateShort(c.created_at)} {formatTimeShort(c.created_at)}
                        </span>
                      </div>
                      {(c.anchor_text || c.block_id) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!c.block_id) return;
                            setHighlightedBlockId(c.block_id);
                            const el = document.querySelector(`[data-block-id="${c.block_id}"]`);
                            if (el instanceof HTMLElement) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            window.setTimeout(() => setHighlightedBlockId(null), 2200);
                          }}
                          className="w-full text-left px-2 py-1 rounded bg-[#F59E0B]/12 border-l-2 border-[#F59E0B] text-[11px] text-[#92400E] truncate cursor-pointer"
                        >
                          {c.anchor_text ? `“${c.anchor_text}”` : t('editor.comments.blockRef', { id: c.block_id })}
                        </button>
                      )}
                      <p className="text-xs whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>{c.content}</p>
                      {replies.length > 0 && (
                        <div className="pl-3 border-l space-y-1.5 pt-1" style={{ borderColor: 'var(--border-hairline)' }}>
                          {replies.map((rp) => (
                            <div key={rp.id} className="text-[11.5px] space-y-0.5">
                              <div className="flex items-center justify-between">
                                <span className="font-semibold">{rp.user_name || t('editor.memberFallback')}</span>
                                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{formatTimeShort(rp.created_at)}</span>
                              </div>
                              <p className="whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>{rp.content}</p>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const updated = await api.resolveDocComment(doc.id, c.id, !c.resolved);
                                setComments((prev) => prev.map((x) => (x.id === c.id ? updated : x)));
                              } catch (err: any) {
                                flash(err?.message || t('editor.errors.updateCommentStatusFailed'), 'err');
                              }
                            }}
                            className="text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                            style={{ color: c.resolved ? 'var(--status-success-text)' : 'var(--accent)' }}
                          >
                            <Check className="w-3 h-3" />
                            <span>{c.resolved ? t('editor.comments.resolved') : t('editor.comments.markResolved')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyParentId(c.id);
                              setCommentAnchorDraft(c.block_id ? { blockId: c.block_id, anchorText: c.anchor_text } : null);
                            }}
                            className="text-[11px] font-semibold text-[var(--text-muted)] hover:text-[#0052FF] cursor-pointer"
                          >
                            {t('editor.comments.reply')}
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await contentExtApi.deleteDocComment(doc.id, c.id);
                              setComments((prev) => prev.filter((x) => x.id !== c.id && x.parent_comment_id !== c.id));
                            } catch (err: any) {
                              flash(err?.message || t('editor.errors.deleteCommentFailed'), 'err');
                            }
                          }}
                          className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer"
                          title={t('editor.comments.deleteTitle')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    );
                  })}
                {comments.filter((c) => !c.parent_comment_id && (commentFilter === 'all' || !c.resolved)).length === 0 && (
                  <div className="rounded-xl border p-6 text-center" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                    {t('editor.comments.empty')}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!linkTargetId) return;
                  try {
                    await api.createEntityLink({
                      source_type: 'doc',
                      source_id: doc.id,
                      target_type: linkTargetType,
                      target_id: linkTargetId,
                      label: linkLabel.trim(),
                    });
                    setLinkTargetId('');
                    setLinkLabel('');
                    await loadDocCollab();
                    flash(t('editor.links.created'));
                  } catch (err: any) {
                    flash(err?.message || t('editor.errors.createLinkFailed'));
                  }
                }}
                className="space-y-2 rounded-xl border p-3"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>{t('editor.links.formTitle')}</div>
                <div className="grid grid-cols-3 gap-1.5">
                  <select
                    value={linkTargetType}
                    onChange={(e) => {
                      setLinkTargetType(e.target.value as 'doc' | 'task');
                      setLinkTargetId('');
                    }}
                    className="studio-input rounded-lg px-2 py-1.5 text-xs"
                  >
                    <option value="task">{t('editor.links.typeTask')}</option>
                    <option value="doc">{t('editor.links.typeDoc')}</option>
                  </select>
                  <select
                    value={linkTargetId}
                    onChange={(e) => setLinkTargetId(e.target.value)}
                    className="studio-input col-span-2 rounded-lg px-2 py-1.5 text-xs"
                  >
                    <option value="">{t('editor.links.selectItem')}</option>
                    {linkTargetType === 'task'
                      ? tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)
                      : allDocs.filter((d) => d.id !== doc.id).map((d) => <option key={d.id} value={d.id}>{d.title || t('editor.untitledShort')}</option>)}
                  </select>
                </div>
                <div className="flex gap-1.5">
                  <input
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    placeholder={t('editor.links.notePlaceholder')}
                    className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <button type="submit" disabled={!linkTargetId} className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-50">
                    {t('editor.links.submit')}
                  </button>
                </div>
              </form>

              <div className="space-y-1.5">
                <div className="font-semibold" style={{ color: 'var(--text-muted)' }}>{t('editor.links.outgoingCount', { count: linkBundle.links.length })}</div>
                {linkBundle.links.map((lk) => (
                  <div
                    key={lk.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border"
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                  >
                    <button
                      type="button"
                      onClick={() => lk.entity_type === 'doc' && onOpenDoc(lk.entity_id)}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{lk.title}</div>
                      {lk.label && <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{lk.label}</div>}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await contentExtApi.deleteEntityLink(lk.id);
                        await loadDocCollab();
                      }}
                      className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {linkBundle.links.length === 0 && (
                  <div className="text-[11px] py-2" style={{ color: 'var(--text-muted)' }}>{t('editor.links.noOutgoing')}</div>
                )}
              </div>

              <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="font-semibold" style={{ color: 'var(--text-muted)' }}>{t('editor.links.backlinksCount', { count: linkBundle.backlinks.length })}</div>
                {linkBundle.backlinks.map((bk) => (
                  <div
                    key={bk.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border"
                    style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                  >
                    <button
                      type="button"
                      onClick={() => bk.entity_type === 'doc' && onOpenDoc(bk.entity_id)}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{bk.title}</div>
                      {bk.label && <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{bk.label}</div>}
                    </button>
                  </div>
                ))}
                {linkBundle.backlinks.length === 0 && (
                  <div className="text-[11px] py-2" style={{ color: 'var(--text-muted)' }}>{t('editor.links.noBacklinks')}</div>
                )}
              </div>
            </div>
          )}
        </div>
      </MotionDrawer>
    </div>
  );
};
