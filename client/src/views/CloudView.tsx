import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  HardDrive,
  Folder,
  FolderPlus,
  Star,
  Trash2,
  Link2,
  UploadCloud,
  Search,
  LayoutGrid,
  List,
  FileText,
  Image as ImageIcon,
  Edit3,
  History,
  Download,
  RotateCcw,
  Plus,
  Eye,
  X,
  Check,
  PanelLeft,
  PanelRightClose,
  PanelRightOpen,
  ShieldCheck,
  Laptop,
  Info,
  ChevronRight,
  FolderInput,
  Lock,
} from 'lucide-react';
import { api, formatBytes, formatDateShort, formatTimeShort, publicUrl, uploadToCloudChunked, withAuthUrl, type ChunkUploadProgress } from '../api';
import { detectRuntimePlatform } from '../utils/meshCrypto';
import type { CloudFile, CloudFileVersion, CloudFolder, CloudShare, CloudStats, Department, FileRecord, User } from '../types';
import { FileEditorModal } from '../components/FileEditorModal';
import { ImageEditorModal } from '../components/ImageEditorModal';
import { ShareModal } from '../components/ShareModal';

interface CloudViewProps {
  folders: CloudFolder[];
  files: CloudFile[];
  shares: CloudShare[];
  stats: CloudStats;
  users?: User[];
  departments?: Department[];
  initialFileId?: string | null;
  onClearInitialFileId?: () => void;
  getUser: (id: string | null | undefined) => User | null;
  hasPerm: (perm: string) => boolean;
  onRefresh: () => void;
  onPreviewFile: (f: FileRecord) => void;
}

function isEditableText(f: CloudFile) {
  const n = f.name.toLowerCase();
  return (
    f.mime_type.startsWith('text/') ||
    f.mime_type === 'application/json' ||
    ['.md', '.txt', '.csv', '.json', '.js', '.ts', '.html', '.css'].some((ext) => n.endsWith(ext))
  );
}

function isEditableImage(f: CloudFile) {
  return f.mime_type.startsWith('image/');
}

export const CloudView: React.FC<CloudViewProps> = ({
  folders,
  files,
  shares,
  stats,
  users = [],
  departments = [],
  initialFileId,
  onClearInitialFileId,
  getUser,
  hasPerm,
  onRefresh,
  onPreviewFile,
}) => {
  const { t } = useTranslation('drive');
  const [navFilter, setNavFilter] = useState<'all' | 'starred' | 'shared' | 'trash'>('all');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const runtimePlatform = useMemo(() => detectRuntimePlatform(), []);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'image' | 'doc' | 'sheet'>('all');
  const [layout, setLayout] = useState<'table' | 'grid'>('table');
  const [selectedFileId, setSelectedFileId] = useState<string | null>(files[0]?.id || null);
  const [showInspector, setShowInspector] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true,
  );
  const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false);
  const [versions, setVersions] = useState<CloudFileVersion[]>([]);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newTextOpen, setNewTextOpen] = useState(false);
  const [newTextName, setNewTextName] = useState(() => t('cloud.newText.defaultFileName'));
  const [newTextBody, setNewTextBody] = useState(() => t('cloud.newText.defaultBody'));

  const [editingTextFile, setEditingTextFile] = useState<CloudFile | null>(null);
  const [editingImageFile, setEditingImageFile] = useState<CloudFile | null>(null);
  const [sharingFile, setSharingFile] = useState<CloudFile | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [folderRenameDraft, setFolderRenameDraft] = useState('');
  const [movingFolderId, setMovingFolderId] = useState<string | null>(null);
  const [draggedFileId, setDraggedFileId] = useState<string | null>(null);
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);

  const [uploadState, setUploadState] = useState<{ name: string; progress: ChunkUploadProgress } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedFile = files.find((f) => f.id === selectedFileId) || null;
  const canUpload = hasPerm('cloud:upload');
  const canEdit = hasPerm('cloud:edit');
  const canDelete = hasPerm('cloud:delete');
  const canShare = hasPerm('cloud:share');
  const canEditFile = (f: CloudFile | null | undefined) => Boolean(f && canEdit && f.access_level !== 'view');
  const canDeleteFile = (f: CloudFile | null | undefined) => Boolean(f && canDelete && f.access_level !== 'view');
  const canShareFile = (f: CloudFile | null | undefined) => Boolean(f && canShare && f.access_level !== 'view');

  function notify(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  }

  useEffect(() => {
    if (!initialFileId) return;
    const match = files.find((f) => f.id === initialFileId);
    if (match) {
      if (match.trashed) {
        setNavFilter('trash');
        setSelectedFolderId(null);
      } else {
        setNavFilter('all');
        setSelectedFolderId(match.folder_id && match.folder_id !== 'fld-root' ? match.folder_id : null);
      }
      setSelectedFileId(match.id);
      setShowInspector(true);
      onClearInitialFileId?.();
    }
  }, [initialFileId, files]);

  useEffect(() => {
    setRenaming(false);
    if (!selectedFileId) {
      setVersions([]);
      return;
    }
    api
      .getCloudVersions(selectedFileId)
      .then((res) => setVersions(res.versions || []))
      .catch(() => setVersions([]));
  }, [selectedFileId, selectedFile?.current_version_num]);

  const sharedFileIds = useMemo(() => new Set(shares.map((s) => s.file_id)), [shares]);

  const visibleFiles = useMemo(() => {
    return files.filter((f) => {
      if (navFilter === 'trash') {
        if (!f.trashed) return false;
      } else {
        if (f.trashed) return false;
        if (navFilter === 'starred' && !f.starred) return false;
        if (navFilter === 'shared' && !sharedFileIds.has(f.id)) return false;
        if (navFilter === 'all' && selectedFolderId && f.folder_id !== selectedFolderId) return false;
      }
      if (query.trim() && !f.name.toLowerCase().includes(query.toLowerCase()) && !f.full_hash.includes(query.toLowerCase())) {
        return false;
      }
      if (typeFilter === 'image' && !f.mime_type.startsWith('image/')) return false;
      if (typeFilter === 'doc') {
        const lower = f.name.toLowerCase();
        const isDoc =
          f.mime_type.startsWith('text/') ||
          f.mime_type.includes('pdf') ||
          f.mime_type.includes('word') ||
          ['.md', '.txt', '.doc', '.docx', '.pdf'].some((ext) => lower.endsWith(ext));
        if (!isDoc) return false;
      }
      if (typeFilter === 'sheet') {
        const lower = f.name.toLowerCase();
        const isSheet =
          f.mime_type.includes('csv') ||
          f.mime_type.includes('spreadsheet') ||
          f.mime_type.includes('excel') ||
          ['.csv', '.xlsx', '.xls', '.json'].some((ext) => lower.endsWith(ext));
        if (!isSheet) return false;
      }
      return true;
    });
  }, [files, navFilter, selectedFolderId, sharedFileIds, query, typeFilter]);

  async function handleChunkUpload(fileList: FileList | null) {
    if (!fileList?.length || !canUpload) return;
    const targetFolder = selectedFolderId || 'fld-root';
    for (const file of Array.from(fileList)) {
      try {
        const res = await uploadToCloudChunked(
          file,
          { folder_id: targetFolder, change_note: t('cloud.upload.changeNote') },
          (progress) => setUploadState({ name: file.name, progress }),
        );
        setSelectedFileId(res.file.id);
        notify(t('cloud.upload.savedToast', { name: file.name, version: res.file.current_version_num }));
      } catch (e: any) {
        notify(e.message || t('cloud.upload.error'));
      }
    }
    setUploadState(null);
    onRefresh();
  }

  const folderById = useMemo(() => {
    const map = new Map<string, CloudFolder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const breadcrumbFolders = useMemo(() => {
    const chain: CloudFolder[] = [];
    const seen = new Set<string>();
    let curId: string | null = selectedFolderId;
    while (curId && curId !== 'fld-root' && !seen.has(curId)) {
      seen.add(curId);
      const node = folderById.get(curId);
      if (!node) break;
      chain.unshift(node);
      curId = node.parent_id || null;
    }
    return chain;
  }, [selectedFolderId, folderById]);

  const descendantFolderIds = useMemo(() => {
    const fn = (rootId: string): Set<string> => {
      const out = new Set<string>([rootId]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const f of folders) {
          if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) {
            out.add(f.id);
            changed = true;
          }
        }
      }
      return out;
    };
    return fn;
  }, [folders]);

  async function handleDropFileToFolder(fileId: string, targetFolderId: string) {
    if (!fileId || !targetFolderId) return;
    try {
      await api.patchCloudFile(fileId, { folder_id: targetFolderId });
      const targetName =
        targetFolderId === 'fld-root' ? t('cloud.folder.root') : folderById.get(targetFolderId)?.name || t('cloud.folder.targetFallback');
      notify(t('cloud.folder.movedFileToast', { target: targetName }));
      onRefresh();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : t('cloud.folder.moveFileError'));
    } finally {
      setDraggedFileId(null);
      setDropTargetFolderId(null);
    }
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    try {
      const created: any = await api.createCloudFolder({
        name: newFolderName.trim(),
        parent_id: selectedFolderId || 'fld-root',
      });
      setNewFolderName('');
      setNewFolderOpen(false);
      setSelectedFolderId(created.id);
      setNavFilter('all');
      onRefresh();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : t('cloud.folder.createError'));
    }
  }

  async function handleCreateTextFile(e: React.FormEvent) {
    e.preventDefault();
    if (!newTextName.trim()) return;
    const lower = newTextName.toLowerCase();
    const mime = lower.endsWith('.csv')
      ? 'text/csv'
      : lower.endsWith('.json')
      ? 'application/json'
      : lower.endsWith('.md')
      ? 'text/markdown'
      : 'text/plain';
    const res: any = await api.createCloudTextFile({
      name: newTextName.trim(),
      folder_id: selectedFolderId || 'fld-root',
      content: newTextBody,
      mime_type: mime,
    });
    setNewTextOpen(false);
    setSelectedFileId(res.file.id);
    onRefresh();
    notify(t('cloud.newText.createdToast', { name: res.file.name }));
  }

  function openPreview(f: CloudFile) {
    onPreviewFile({
      id: f.id,
      original_name: f.name,
      stored_name: f.name,
      mime_type: f.mime_type,
      size_bytes: f.size_bytes,
      category: f.mime_type.startsWith('image/') ? 'media' : 'doc',
      url: withAuthUrl(`/api/cloud/files/${f.id}/content`),
    });
  }

  const quotaBytes = Math.max(1, stats.quota_bytes || 5 * 1024 * 1024 * 1024);
  const usedBytes = stats.total_used_bytes ?? stats.logical_bytes;
  const quotaLabelGb = (quotaBytes / (1024 * 1024 * 1024)).toFixed(quotaBytes % (1024 * 1024 * 1024) === 0 ? 0 : 2);
  const usedPct = Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10);

  const cloudSidebarBody = (onItemPicked?: () => void) => (
    <>
      {/* Storage Summary Card */}
      <div className="studio-card rounded-lg p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#0052FF]">
            EkoDrive · {quotaLabelGb} GB
          </span>
          <span className="text-[11px] font-num font-bold text-[#0E9F6E]">
            {t('cloud.sidebar.percentUsed', { pct: usedPct })}
          </span>
        </div>

        <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-subtle)' }}>
          <div
            className="h-full bg-[#0052FF] transition-all"
            style={{ width: `${Math.min(100, Math.max(usedBytes > 0 ? 2 : 0, Math.round((usedBytes / quotaBytes) * 100)))}%` }}
          />
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div>
            <div style={{ color: 'var(--text-muted)' }}>{t('cloud.sidebar.used')}</div>
            <div className="font-num font-bold" style={{ color: 'var(--text-primary)' }}>
              {formatBytes(usedBytes)}
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)' }}>{t('cloud.sidebar.quota')}</div>
            <div className="font-num font-bold text-[#0E9F6E]">{formatBytes(quotaBytes)}</div>
          </div>
        </div>
      </div>

      {/* Navigation Views */}
      <div className="space-y-0.5">
        {([
          ['all', t('cloud.nav.all'), HardDrive],
          ['starred', t('cloud.nav.starred'), Star],
          ['shared', t('cloud.nav.shared'), Link2],
          ['trash', t('cloud.nav.trash'), Trash2],
        ] as const).map(([key, label, Icon]) => {
          const active = navFilter === key && !selectedFolderId;
          return (
            <button
              key={key}
              data-testid={`cloud-nav-${key}`}
              onClick={() => {
                setNavFilter(key);
                setSelectedFolderId(null);
                onItemPicked?.();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer transition ${
                active ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
              }`}
              style={!active ? { color: 'var(--text-secondary)' } : undefined}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Folder Tree */}
      <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between px-1">
          <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            {t('cloud.sidebar.foldersHeading')}
          </span>
          {canUpload && (
            <button
              onClick={() => setNewFolderOpen((v) => !v)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
              title={t('cloud.folder.newTitle')}
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {newFolderOpen && (
          <form onSubmit={handleCreateFolder} className="flex gap-1 px-1">
            <input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t('cloud.folder.namePlaceholder')}
              className="studio-input flex-1 rounded px-2 py-1 text-xs min-w-0"
            />
            <button type="submit" className="px-2 py-1 rounded bg-[#0052FF] text-white text-xs font-bold cursor-pointer">
              <Check className="w-3 h-3" />
            </button>
          </form>
        )}

        {folders
          .filter((f) => f.id !== 'fld-root' && (!f.parent_id || f.parent_id === 'fld-root' || !folderById.has(f.parent_id)))
          .map((rootFld) => {
            const renderNode = (fld: CloudFolder, depth: number): React.ReactNode => {
              const active = selectedFolderId === fld.id && navFilter === 'all';
              const isDrop = dropTargetFolderId === fld.id;
              const children = folders.filter((c) => c.id !== fld.id && c.parent_id === fld.id);
              const excludedMoveTargets = descendantFolderIds(fld.id);
              return (
                <div key={fld.id} className="space-y-0.5">
                  {renamingFolderId === fld.id ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!folderRenameDraft.trim()) return;
                        try {
                          await api.patchCloudFolder(fld.id, { name: folderRenameDraft.trim() });
                          setRenamingFolderId(null);
                          notify(t('cloud.folder.renamedToast'));
                          onRefresh();
                        } catch (err: unknown) {
                          notify(err instanceof Error ? err.message : t('cloud.folder.renameError'));
                        }
                      }}
                      className="flex gap-1 px-1 py-0.5"
                      style={{ paddingLeft: `${8 + depth * 12}px` }}
                    >
                      <input
                        autoFocus
                        value={folderRenameDraft}
                        onChange={(e) => setFolderRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setRenamingFolderId(null);
                        }}
                        className="studio-input flex-1 rounded px-2 py-1 text-xs min-w-0"
                      />
                      <button type="submit" className="px-1.5 py-1 rounded bg-[#0052FF] text-white cursor-pointer">
                        <Check className="w-3 h-3" />
                      </button>
                      <button type="button" onClick={() => setRenamingFolderId(null)} className="px-1 rounded cursor-pointer">
                        <X className="w-3 h-3" />
                      </button>
                    </form>
                  ) : (
                    <div
                      onDragOver={(e) => {
                        if (!canEdit) return;
                        e.preventDefault();
                        setDropTargetFolderId(fld.id);
                      }}
                      onDragLeave={() => {
                        if (dropTargetFolderId === fld.id) setDropTargetFolderId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const fId = e.dataTransfer.getData('text/plain') || draggedFileId || '';
                        void handleDropFileToFolder(fId, fld.id);
                      }}
                      className={`group flex items-center gap-1 pr-1 rounded-lg transition ${
                        isDrop
                          ? 'ring-2 ring-[#0052FF] bg-[var(--accent-soft)]'
                          : active
                          ? 'bg-[var(--accent-soft)] text-[#0052FF]'
                          : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setNavFilter('all');
                          setSelectedFolderId(fld.id);
                          onItemPicked?.();
                        }}
                        style={{
                          paddingLeft: `${10 + depth * 14}px`,
                          ...(!active ? { color: 'var(--text-secondary)' } : undefined),
                        }}
                        className={`flex-1 flex items-center gap-2 py-1.5 pr-1 text-xs text-left cursor-pointer min-w-0 ${
                          active ? 'font-semibold text-[#0052FF]' : 'font-medium'
                        }`}
                      >
                        <Folder className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate flex-1">{fld.name}</span>
                      </button>
                      {(canEdit || canDelete) && (
                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                title={t('cloud.folder.renameTitle')}
                                onClick={() => {
                                  setRenamingFolderId(fld.id);
                                  setFolderRenameDraft(fld.name);
                                }}
                                className="p-1 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                title={t('cloud.folder.moveTitle')}
                                onClick={() => setMovingFolderId((cur) => (cur === fld.id ? null : fld.id))}
                                className="p-1 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                              >
                                <FolderInput className="w-3 h-3" />
                              </button>
                            </>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              title={t('cloud.folder.deleteTitle')}
                              onClick={async () => {
                                try {
                                  await api.deleteCloudFolder(fld.id);
                                  if (selectedFolderId === fld.id) setSelectedFolderId(null);
                                  notify(t('cloud.folder.deletedToast', { name: fld.name }));
                                  onRefresh();
                                } catch (err: unknown) {
                                  notify(err instanceof Error ? err.message : t('cloud.folder.deleteError'));
                                }
                              }}
                              className="p-1 rounded text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {movingFolderId === fld.id && (
                    <div className="px-2 pb-1" style={{ paddingLeft: `${12 + depth * 14}px` }}>
                      <select
                        value={fld.parent_id || 'fld-root'}
                        onChange={async (e) => {
                          try {
                            await api.patchCloudFolder(fld.id, { parent_id: e.target.value });
                            setMovingFolderId(null);
                            notify(t('cloud.folder.movedToast'));
                            onRefresh();
                          } catch (err: unknown) {
                            notify(err instanceof Error ? err.message : t('cloud.folder.moveError'));
                          }
                        }}
                        className="studio-input w-full rounded px-1.5 py-1 text-[11px]"
                      >
                        <option value="fld-root">{t('cloud.folder.rootOption')}</option>
                        {folders
                          .filter((c) => c.id !== 'fld-root' && !excludedMoveTargets.has(c.id))
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              ↳ {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  {children.map((child) => renderNode(child, depth + 1))}
                </div>
              );
            };
            return renderNode(rootFld, 0);
          })}
      </div>
    </>
  );

  return (
    <div className="h-full w-full flex overflow-hidden relative">
      {/* Left Cloud Sidebar (256px desktop) */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r studio-sidebar p-3 gap-4 overflow-y-auto">
        {cloudSidebarBody()}
      </aside>

      {/* Mobile Folder & Nav Drawer (< 1024px) */}
      {mobileFoldersOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex bg-[#0B1F5C]/45"
          onClick={() => setMobileFoldersOpen(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[85vw] h-full border-r studio-sidebar p-3 gap-4 flex flex-col overflow-y-auto"
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-extrabold text-[#0052FF] uppercase tracking-wider">{t('cloud.mobileDrawer.title')}</span>
              <button
                type="button"
                onClick={() => setMobileFoldersOpen(false)}
                className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                aria-label={t('cloud.mobileDrawer.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {cloudSidebarBody(() => setMobileFoldersOpen(false))}
          </aside>
        </div>
      )}

      {/* Center File Drive */}
      <section
        className="flex-1 min-w-0 flex flex-col overflow-hidden relative"
        onDragOver={(e) => {
          e.preventDefault();
          if (canUpload) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleChunkUpload(e.dataTransfer.files);
        }}
      >
        {dragging && (
          <div className="absolute inset-0 z-30 bg-[#0052FF]/10 border-2 border-dashed border-[#0052FF] flex flex-col items-center justify-center gap-2 pointer-events-none">
            <UploadCloud className="w-10 h-10 text-[#0052FF]" />
            <div className="text-sm font-bold text-[#0052FF]">{t('cloud.dropzone')}</div>
          </div>
        )}

        {toast && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-lg bg-[#0B1F5C] text-white text-xs font-semibold shadow-lg">
            {toast}
          </div>
        )}

        {/* Dismissible Desktop App Sync Hint Bar */}
        {runtimePlatform === 'web' && !bannerDismissed && (
          <div
            data-testid="cloud-web-readonly-banner"
            className="mx-4 mt-3 px-3.5 py-2 rounded-xl border bg-blue-50/60 border-blue-200/70 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
          >
            <div className="flex items-center gap-2 text-slate-700 min-w-0">
              <Laptop className="w-4 h-4 text-[#0052FF] shrink-0" />
              <span className="truncate">
                {t('cloud.webBanner.message')}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <a
                href="ekoflow://cloud"
                className="px-2.5 py-1 rounded-lg bg-[#0052FF] text-white font-semibold hover:bg-[#245ce0]"
              >
                {t('cloud.webBanner.openApp')}
              </a>
              <button
                type="button"
                aria-label={t('cloud.webBanner.dismiss')}
                onClick={() => setBannerDismissed(true)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-blue-100/60 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Drive Header Bar */}
        <div className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              data-testid="cloud-mobile-drawer-btn"
              onClick={() => setMobileFoldersOpen(true)}
              aria-label={t('cloud.header.openMenu')}
              className="lg:hidden p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            <h1 className="text-sm font-extrabold truncate" style={{ color: 'var(--text-primary)' }}>
              {selectedFolderId
                ? folders.find((f) => f.id === selectedFolderId)?.name
                : navFilter === 'starred'
                ? t('cloud.header.starredTitle')
                : navFilter === 'shared'
                ? t('cloud.header.sharedTitle')
                : navFilter === 'trash'
                ? t('cloud.header.trashTitle')
                : 'EkoDrive'}
            </h1>
            <span className="text-[11px] font-num px-2 py-0.5 rounded bg-[var(--bg-subtle)]" style={{ color: 'var(--text-muted)' }}>
              {t('cloud.header.fileCount', { count: visibleFiles.length })}
            </span>
            {navFilter === 'trash' && visibleFiles.length > 0 && canEdit && (
              <button
                type="button"
                data-testid="cloud-restore-all-btn"
                onClick={async () => {
                  try {
                    const res = await api.restoreAllCloudTrash();
                    notify(t('cloud.trash.restoredAllToast', { count: res?.restored_count ?? 0 }));
                    onRefresh();
                  } catch (err: unknown) {
                    notify(err instanceof Error ? err.message : t('cloud.trash.restoreAllError'));
                  }
                }}
                className="px-2.5 py-1 rounded-lg border text-[11px] font-bold text-[#0052FF] hover:bg-[var(--accent-soft)] flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <RotateCcw className="w-3 h-3" /> {t('cloud.trash.restoreAll')}
              </button>
            )}
            {navFilter === 'trash' && visibleFiles.length > 0 && canDelete && (
              <button
                type="button"
                data-testid="cloud-empty-trash-btn"
                onClick={async () => {
                  const res = await api.emptyCloudTrash();
                  setSelectedFileId(null);
                  notify(t('cloud.trash.emptiedToast', { count: res?.deleted_count ?? 0 }));
                  onRefresh();
                }}
                className="px-2.5 py-1 rounded-lg border text-[11px] font-bold text-[#DC2626] hover:bg-red-500/10 flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Trash2 className="w-3 h-3" /> {t('cloud.trash.emptyTrash')}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('cloud.header.searchPlaceholder')}
                className="bg-transparent outline-none text-xs w-36 sm:w-44"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>

            <div className="flex items-center p-0.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <button
                onClick={() => setLayout('table')}
                aria-label={t('cloud.header.tableView')}
                className={`p-1.5 rounded cursor-pointer ${layout === 'table' ? 'bg-[#0052FF] text-white' : ''}`}
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setLayout('grid')}
                aria-label={t('cloud.header.gridView')}
                className={`p-1.5 rounded cursor-pointer ${layout === 'grid' ? 'bg-[#0052FF] text-white' : ''}`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>

            {canUpload && (
              <>
                <button
                  onClick={() => setNewTextOpen(true)}
                  data-testid="cloud-new-text-btn"
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  <Plus className="w-3.5 h-3.5" /> {t('cloud.header.createFile')}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handleChunkUpload(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  data-testid="cloud-upload-btn"
                  className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <UploadCloud className="w-3.5 h-3.5" /> {t('cloud.header.uploadFile')}
                </button>
              </>
            )}

            {selectedFile && (
              <button
                type="button"
                data-testid="cloud-inspector-toggle"
                onClick={() => setShowInspector((v) => !v)}
                aria-label={t('cloud.header.toggleInspector')}
                className="flex p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                {showInspector ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
              </button>
            )}
          </div>
        </div>

        {/* Breadcrumb & 30-day Trash Notice */}
        {navFilter === 'all' && (
          <div
            data-testid="cloud-breadcrumb"
            className="px-4 py-1.5 border-b flex items-center gap-1 text-[11.5px] overflow-x-auto no-scrollbar shrink-0"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
          >
            <button
              type="button"
              onClick={() => setSelectedFolderId(null)}
              onDragOver={(e) => {
                if (!canEdit) return;
                e.preventDefault();
                setDropTargetFolderId('fld-root');
              }}
              onDragLeave={() => {
                if (dropTargetFolderId === 'fld-root') setDropTargetFolderId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const fId = e.dataTransfer.getData('text/plain') || draggedFileId || '';
                void handleDropFileToFolder(fId, 'fld-root');
              }}
              className={`px-2 py-0.5 rounded font-semibold cursor-pointer transition ${
                !selectedFolderId ? 'text-[#0052FF]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              } ${dropTargetFolderId === 'fld-root' ? 'ring-2 ring-[#0052FF]' : ''}`}
            >
              {t('cloud.breadcrumb.root')}
            </button>
            {breadcrumbFolders.map((bf, idx) => {
              const isLast = idx === breadcrumbFolders.length - 1;
              return (
                <React.Fragment key={bf.id}>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId(bf.id)}
                    onDragOver={(e) => {
                      if (!canEdit) return;
                      e.preventDefault();
                      setDropTargetFolderId(bf.id);
                    }}
                    onDragLeave={() => {
                      if (dropTargetFolderId === bf.id) setDropTargetFolderId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const fId = e.dataTransfer.getData('text/plain') || draggedFileId || '';
                      void handleDropFileToFolder(fId, bf.id);
                    }}
                    className={`px-2 py-0.5 rounded font-semibold shrink-0 cursor-pointer transition ${
                      isLast ? 'text-[#0052FF]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    } ${dropTargetFolderId === bf.id ? 'ring-2 ring-[#0052FF]' : ''}`}
                  >
                    {bf.name}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {navFilter === 'trash' && (
          <div
            data-testid="cloud-trash-retention-banner"
            className="px-4 py-2 border-b text-[11px] flex items-center justify-between gap-2 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span>{t('cloud.trash.retentionBanner')}</span>
          </div>
        )}

        {/* File Type Quick Filter Bar */}
        <div
          className="px-4 py-1.5 border-b flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
        >
          {([
            ['all', t('cloud.typeFilter.all')],
            ['image', t('cloud.typeFilter.image')],
            ['doc', t('cloud.typeFilter.doc')],
            ['sheet', t('cloud.typeFilter.sheet')],
          ] as const).map(([key, label]) => {
            const active = typeFilter === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`cloud-type-filter-${key}`}
                onClick={() => setTypeFilter(key)}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer transition"
                style={
                  active
                    ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--text-muted)' }
                }
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Mobile Folder & Dedup Strip */}
        <div className="lg:hidden px-3 py-2 border-b flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <span className="text-[10px] font-num font-bold px-2 py-1 rounded bg-[#0E9F6E]/12 text-[#0E9F6E] shrink-0">
            {t('cloud.mobileStrip.quotaBadge', { gb: quotaLabelGb })}
          </span>
          <button
            onClick={() => {
              setNavFilter('all');
              setSelectedFolderId(null);
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer ${
              !selectedFolderId && navFilter === 'all' ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
            }`}
          >
            {t('cloud.mobileStrip.all')}
          </button>
          <button
            onClick={() => {
              setNavFilter('starred');
              setSelectedFolderId(null);
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer ${
              navFilter === 'starred' ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
            }`}
          >
            {t('cloud.mobileStrip.starred')}
          </button>
          <button
            onClick={() => {
              setNavFilter('shared');
              setSelectedFolderId(null);
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer ${
              navFilter === 'shared' ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
            }`}
          >
            {t('cloud.mobileStrip.shared')}
          </button>
          <button
            onClick={() => {
              setNavFilter('trash');
              setSelectedFolderId(null);
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer ${
              navFilter === 'trash' ? 'bg-[#DC2626] text-white' : 'bg-[var(--bg-subtle)]'
            }`}
          >
            {t('cloud.mobileStrip.trash')}
          </button>
          {folders.map((fld) => (
            <button
              key={fld.id}
              onClick={() => {
                setNavFilter('all');
                setSelectedFolderId(fld.id);
              }}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 ${
                selectedFolderId === fld.id ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
              }`}
            >
              {fld.name}
            </button>
          ))}
        </div>

        {/* Live Chunked Upload Progress */}
        {uploadState && (
          <div className="mx-4 mt-3 p-3 rounded-lg border border-[#0052FF]/30 bg-[var(--accent-soft)] shrink-0">
            <div className="flex items-center justify-between text-xs font-bold text-[#0052FF] mb-1">
              <span className="truncate">
                {uploadState.progress.phase === 'hashing'
                  ? t('cloud.upload.hashing', { name: uploadState.name })
                  : t('cloud.upload.chunkProgress', {
                      current: uploadState.progress.currentChunk,
                      total: uploadState.progress.totalChunks,
                      name: uploadState.name,
                    })}
              </span>
              <span className="font-num shrink-0">
                {uploadState.progress.percent}%
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#0052FF]/20 overflow-hidden">
              <div className="h-full bg-[#0052FF] transition-all" style={{ width: `${uploadState.progress.percent}%` }} />
            </div>
          </div>
        )}

        {/* Files List / Grid */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4">
          {visibleFiles.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-2 py-12">
              <HardDrive className="w-10 h-10 opacity-35" />
              <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                {t('cloud.empty.title')}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('cloud.empty.subtitle')}
              </div>
            </div>
          ) : layout === 'table' ? (
            <>
              {/* Mobile Touch-Friendly Card List (< 640px) */}
              <div className="sm:hidden space-y-2" data-testid="cloud-mobile-list">
                {visibleFiles.map((f) => {
                  const active = f.id === selectedFileId;
                  const editableTxt = isEditableText(f);
                  const editableImg = isEditableImage(f);
                  return (
                    <div
                      key={`m-${f.id}`}
                      onClick={() => {
                        setSelectedFileId(f.id);
                        setShowInspector(true);
                      }}
                      className={`studio-card rounded-xl p-3 flex items-center justify-between gap-2.5 cursor-pointer ${
                        active ? 'ring-1 ring-[#0052FF]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {editableImg ? (
                          <ImageIcon className="w-5 h-5 text-[#0052FF] shrink-0" />
                        ) : (
                          <FileText className="w-5 h-5 text-[#0E9F6E] shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                              {f.name}
                            </span>
                            {f.starred && <Star className="w-3 h-3 fill-amber-400 text-amber-400 shrink-0" />}
                          </div>
                          <div className="text-[10.5px] font-num truncate" style={{ color: 'var(--text-muted)' }}>
                            v{f.current_version_num} · {formatBytes(f.size_bytes)} · {formatDateShort(f.updated_at)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => openPreview(f)}
                          className="p-2 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                          title={t('cloud.actions.view')}
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {(editableTxt || editableImg) && canEditFile(f) && (
                          <button
                            type="button"
                            onClick={() => (editableImg ? setEditingImageFile(f) : setEditingTextFile(f))}
                            className="p-2 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] cursor-pointer"
                            title={t('cloud.actions.edit')}
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFileId(f.id);
                            setShowInspector(true);
                          }}
                          className="p-2 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                          title={t('cloud.actions.details')}
                        >
                          <Info className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop & Tablet Table (>= 640px) */}
              <div className="hidden sm:block studio-card rounded-lg overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[640px]">
                <thead>
                  <tr className="border-b text-[11px] font-bold uppercase tracking-wider" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)', background: 'var(--bg-sidebar)' }}>
                    <th className="py-2.5 px-3">{t('cloud.table.name')}</th>
                    <th className="py-2.5 px-3">{t('cloud.table.version')}</th>
                    <th className="py-2.5 px-3">{t('cloud.table.hash')}</th>
                    <th className="py-2.5 px-3">{t('cloud.table.size')}</th>
                    <th className="py-2.5 px-3">{t('cloud.table.updated')}</th>
                    <th className="py-2.5 px-3 text-right">{t('cloud.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleFiles.map((f) => {
                    const active = f.id === selectedFileId;
                    const editableTxt = isEditableText(f);
                    const editableImg = isEditableImage(f);
                    return (
                      <tr
                        key={f.id}
                        draggable={!f.trashed && canEditFile(f)}
                        onDragStart={(e) => {
                          setDraggedFileId(f.id);
                          e.dataTransfer.setData('text/plain', f.id);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragEnd={() => {
                          setDraggedFileId(null);
                          setDropTargetFolderId(null);
                        }}
                        onClick={() => setSelectedFileId(f.id)}
                        data-testid={`cloud-file-${f.id}`}
                        className={`border-b cursor-pointer transition ${
                          active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                        }`}
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {editableImg ? (
                              <ImageIcon className="w-4 h-4 text-[#0052FF] shrink-0" />
                            ) : (
                              <FileText className="w-4 h-4 text-[#0E9F6E] shrink-0" />
                            )}
                            <span className="text-xs font-semibold truncate max-w-[220px]" style={{ color: 'var(--text-primary)' }}>
                              {f.name}
                            </span>
                            {f.starred && <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />}
                            {f.access_level === 'view' && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-500/15 text-[10px] font-semibold shrink-0" style={{ color: 'var(--text-muted)' }}>
                                {t('cloud.badge.viewOnly')}
                              </span>
                            )}
                            {f.visibility && f.visibility !== 'workspace' && (
                              <span title={f.visibility === 'private' ? t('cloud.badge.private') : t('cloud.badge.restricted')} className="shrink-0 text-[var(--text-muted)]">
                                <Lock className="w-3 h-3" />
                              </span>
                            )}
                            {f.trashed && typeof f.trash_days_left === 'number' && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-300 text-[10px] font-num shrink-0">
                                {t('cloud.badge.trashDaysLeft', { count: f.trash_days_left })}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="text-[11px] font-num font-bold px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[#0052FF]">
                            v{f.current_version_num}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {f.full_hash.slice(0, 10)}…
                        </td>
                        <td className="py-2.5 px-3 font-num text-xs" style={{ color: 'var(--text-secondary)' }}>
                          {formatBytes(f.size_bytes)}
                        </td>
                        <td className="py-2.5 px-3 font-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {formatDateShort(f.updated_at)} {formatTimeShort(f.updated_at)}
                        </td>
                        <td className="py-2.5 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => openPreview(f)}
                              className="p-1.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                              title={t('cloud.actions.view')}
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            {canEditFile(f) && (editableTxt || editableImg) && (
                              <button
                                onClick={() => (editableImg ? setEditingImageFile(f) : setEditingTextFile(f))}
                                data-testid={`edit-cloud-file-${f.id}`}
                                className="px-2 py-1 rounded bg-[var(--accent-soft)] text-[#0052FF] text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" /> {t('cloud.actions.edit')}
                              </button>
                            )}
                            {canShareFile(f) && (
                              <button
                                onClick={() => setSharingFile(f)}
                                className="p-1.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                                title={t('cloud.actions.shareTitle')}
                              >
                                <Link2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <a
                              href={withAuthUrl(`/api/cloud/files/${f.id}/content?download=1`)}
                              download={f.name}
                              className="p-1.5 rounded hover:bg-[var(--bg-subtle)]"
                              title={t('cloud.actions.download')}
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {visibleFiles.map((f) => {
                const editableImg = isEditableImage(f);
                const editableTxt = isEditableText(f);
                return (
                  <div
                    key={f.id}
                    draggable={!f.trashed && canEditFile(f)}
                    onDragStart={(e) => {
                      setDraggedFileId(f.id);
                      e.dataTransfer.setData('text/plain', f.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => {
                      setDraggedFileId(null);
                      setDropTargetFolderId(null);
                    }}
                    onClick={() => setSelectedFileId(f.id)}
                    className={`studio-card rounded-lg overflow-hidden cursor-pointer ${
                      f.id === selectedFileId ? 'ring-2 ring-[#0052FF]' : ''
                    }`}
                  >
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        openPreview(f);
                      }}
                      className="h-32 flex items-center justify-center overflow-hidden"
                      style={{ background: 'var(--bg-subtle)' }}
                    >
                      {editableImg ? (
                        <img src={withAuthUrl(`/api/cloud/files/${f.id}/content`)} alt={f.name} className="w-full h-full object-cover" />
                      ) : (
                        <FileText className="w-9 h-9 text-[#0052FF]" />
                      )}
                    </div>
                    <div className="p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                          {f.name}
                        </span>
                        <span className="text-[10px] font-num font-bold text-[#0052FF]">v{f.current_version_num}</span>
                      </div>
                      <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        <span className="font-num">{formatBytes(f.size_bytes)}</span>
                        {canEditFile(f) && (editableImg || editableTxt) && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              editableImg ? setEditingImageFile(f) : setEditingTextFile(f);
                            }}
                            className="font-bold text-[#0052FF] cursor-pointer"
                          >
                            {t('cloud.actions.editFile')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Right File Inspector & Version History (330px desktop + Mobile Drawer) */}
      {showInspector && selectedFile && (
        <>
          <div
            className="fixed inset-0 z-40 xl:hidden bg-[#0B1F5C]/45"
            onClick={() => setShowInspector(false)}
          />
          <aside className="fixed inset-y-0 right-0 z-50 w-[min(336px,92vw)] shadow-2xl xl:static xl:z-auto xl:w-84 xl:shadow-none shrink-0 border-l studio-sidebar flex flex-col overflow-y-auto p-4 gap-4">
            <div className="flex items-center justify-between xl:hidden pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#0052FF]">{t('cloud.inspector.title')}</span>
              <button
                type="button"
                onClick={() => setShowInspector(false)}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                aria-label={t('cloud.inspector.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              {renaming ? (
                <div className="flex items-center gap-1">
                  <input
                    value={renameDraft}
                    data-testid="cloud-rename-input"
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={async (e) => {
                      if (e.key === 'Enter' && renameDraft.trim()) {
                        await api.patchCloudFile(selectedFile.id, { name: renameDraft.trim() });
                        setRenaming(false);
                        notify(t('cloud.inspector.renamedToast'));
                        onRefresh();
                      } else if (e.key === 'Escape') {
                        setRenaming(false);
                      }
                    }}
                    autoFocus
                    className="studio-input flex-1 rounded-md px-2 py-1 text-xs min-w-0"
                  />
                  <button
                    type="button"
                    data-testid="cloud-rename-save-btn"
                    onClick={async () => {
                      if (!renameDraft.trim()) return;
                      await api.patchCloudFile(selectedFile.id, { name: renameDraft.trim() });
                      setRenaming(false);
                      notify(t('cloud.inspector.renamedToast'));
                      onRefresh();
                    }}
                    className="p-1.5 rounded-md bg-[#0052FF] text-white cursor-pointer"
                    title={t('cloud.inspector.saveRenameTitle')}
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenaming(false)}
                    className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="text-sm font-extrabold break-words min-w-0" style={{ color: 'var(--text-primary)' }}>
                    {selectedFile.name}
                  </div>
                  {canEditFile(selectedFile) && !selectedFile.trashed && (
                    <button
                      type="button"
                      data-testid="cloud-rename-btn"
                      onClick={() => {
                        setRenameDraft(selectedFile.name);
                        setRenaming(true);
                      }}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                      title={t('cloud.inspector.renameTitle')}
                    >
                      <Edit3 className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                    </button>
                  )}
                </div>
              )}
              <div className="text-[11px] font-num mt-0.5 flex items-center gap-2 flex-wrap" style={{ color: 'var(--text-muted)' }}>
                <span>{formatBytes(selectedFile.size_bytes)} · {t('cloud.inspector.versionLabel', { version: selectedFile.current_version_num })}</span>
                {selectedFile.access_level === 'view' && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-500/15 text-[10px] font-semibold">{t('cloud.badge.viewOnly')}</span>
                )}
              </div>
            </div>
            <button
              onClick={() => api.patchCloudFile(selectedFile.id, { starred: !selectedFile.starred }).then(onRefresh)}
              className="p-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              title={t('cloud.inspector.starTitle')}
            >
              <Star className={`w-4 h-4 ${selectedFile.starred ? 'fill-amber-400 text-amber-400' : ''}`} />
            </button>
          </div>

          {!selectedFile.trashed && canEditFile(selectedFile) && folders.length > 0 && (
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="shrink-0 font-semibold" style={{ color: 'var(--text-muted)' }}>
                {t('cloud.inspector.folderLabel')}
              </span>
              <select
                data-testid="cloud-move-folder-select"
                value={selectedFile.folder_id || 'fld-root'}
                onChange={async (e) => {
                  await api.patchCloudFile(selectedFile.id, { folder_id: e.target.value });
                  notify(t('cloud.inspector.movedFolderToast'));
                  onRefresh();
                }}
                className="studio-input flex-1 rounded-lg px-2 py-1 text-[11px] min-w-0"
              >
                {!folders.some((f) => f.id === 'fld-root') && <option value="fld-root">{t('cloud.folder.root')}</option>}
                {folders.map((fld) => (
                  <option key={fld.id} value={fld.id}>
                    {fld.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {isEditableImage(selectedFile) && (
            <div className="rounded-lg overflow-hidden border" style={{ borderColor: 'var(--border-subtle)' }}>
              <img
                src={withAuthUrl(`/api/cloud/files/${selectedFile.id}/content?v=${selectedFile.current_version_num}`)}
                alt={selectedFile.name}
                className="w-full h-40 object-cover cursor-pointer"
                onClick={() => openPreview(selectedFile)}
              />
            </div>
          )}

          {/* Action Buttons */}
          <div className="grid grid-cols-2 gap-2">
            {selectedFile.trashed && canEditFile(selectedFile) && (
              <button
                type="button"
                data-testid="cloud-restore-file-btn"
                onClick={async () => {
                  await api.patchCloudFile(selectedFile.id, { trashed: false });
                  notify(t('cloud.inspector.restoredToast', { name: selectedFile.name }));
                  onRefresh();
                }}
                className="col-span-2 studio-btn-primary rounded-lg py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> {t('cloud.inspector.restoreFile')}
              </button>
            )}
            {(isEditableText(selectedFile) || isEditableImage(selectedFile)) && canEditFile(selectedFile) && !selectedFile.trashed && (
              <button
                onClick={() =>
                  isEditableImage(selectedFile)
                    ? setEditingImageFile(selectedFile)
                    : setEditingTextFile(selectedFile)
                }
                data-testid="inspector-edit-btn"
                className="studio-btn-primary rounded-lg py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" /> {t('cloud.actions.editFile')}
              </button>
            )}
            <a
              href={withAuthUrl(`/api/cloud/files/${selectedFile.id}/content?download=1`)}
              download={selectedFile.name}
              className="studio-card rounded-lg py-2 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[var(--bg-hover)]"
            >
              <Download className="w-3.5 h-3.5" /> {t('cloud.actions.download')}
            </a>
            {canShareFile(selectedFile) && (
              <button
                onClick={() => setSharingFile(selectedFile)}
                className="studio-card rounded-lg py-2 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" /> {t('cloud.inspector.shareAcl')}
              </button>
            )}
            {canDeleteFile(selectedFile) && (
              <button
                onClick={async () => {
                  if (selectedFile.trashed) {
                    await api.deleteCloudFile(selectedFile.id);
                    setSelectedFileId(null);
                  } else {
                    await api.patchCloudFile(selectedFile.id, { trashed: true });
                  }
                  onRefresh();
                }}
                className="studio-card rounded-lg py-2 px-3 text-xs font-semibold text-[#DC2626] flex items-center justify-center gap-1.5 hover:bg-red-500/10 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> {selectedFile.trashed ? t('cloud.inspector.deleteForever') : t('cloud.inspector.moveToTrash')}
              </button>
            )}
          </div>

          <div className="studio-card rounded-lg p-3 space-y-1.5 text-[11px]">
            <div className="font-bold uppercase tracking-wider text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {t('cloud.inspector.storageInfo')}
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{t('cloud.inspector.owner')}</span>
              <span className="font-semibold">{getUser(selectedFile.owner_id)?.name || t('cloud.inspector.teamFallback')}</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{t('cloud.inspector.chunkCountLabel')}</span>
              <span className="font-num font-semibold">{t('cloud.inspector.chunkCountValue', { count: versions[0]?.chunk_hashes?.length || 1 })}</span>
            </div>
            <div>
              <div style={{ color: 'var(--text-muted)' }}>{t('cloud.inspector.fileHashLabel')}</div>
              <div className="font-mono text-[10px] break-all mt-0.5 p-1.5 rounded" style={{ background: 'var(--bg-subtle)' }}>
                {selectedFile.full_hash}
              </div>
            </div>
          </div>

          {/* Active Share Links Summary */}
          {(() => {
            const fileShares = shares.filter((s) => s.file_id === selectedFile.id);
            if (fileShares.length === 0) return null;
            return (
              <div className="studio-card rounded-lg p-3 space-y-2 text-[11px]" data-testid="cloud-active-shares">
                <div className="font-bold uppercase tracking-wider text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {t('cloud.inspector.activeShares', { total: fileShares.length })}
                </div>
                {fileShares.map((s) => {
                  const shareUrl = publicUrl(`/api/share/${s.token}`);
                  return (
                    <div
                      key={s.token}
                      className="rounded-lg border p-2 flex items-center justify-between gap-2"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                            style={
                              s.has_password
                                ? { background: 'var(--status-warning-bg)', color: 'var(--status-warning-text)' }
                                : { background: 'var(--status-success-bg)', color: 'var(--status-success-text)' }
                            }
                          >
                            {s.has_password ? t('cloud.inspector.shareHasPassword') : t('cloud.inspector.sharePublic')}
                          </span>
                          <span className="tabular-nums text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {t('cloud.inspector.shareDownloads', { count: s.download_count })}
                          </span>
                        </div>
                        <div className="text-[10px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                          {s.expires_at ? t('cloud.inspector.shareExpiresAt', { date: formatDateShort(s.expires_at) }) : t('cloud.inspector.shareNoExpiry')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(shareUrl).catch(() => { /* Trình duyệt từ chối clipboard */ });
                          notify(t('cloud.inspector.copiedShareToast'));
                        }}
                        className="px-2 py-1 rounded text-[10.5px] font-semibold shrink-0 cursor-pointer"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {t('cloud.inspector.copyLink')}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {/* Version History */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              <History className="w-3.5 h-3.5" /> {t('cloud.inspector.versionHistory', { total: versions.length })}
            </div>
            <div className="space-y-2">
              {versions.map((v) => {
                const isHead = v.id === selectedFile.current_version_id;
                return (
                  <div key={v.id} className="studio-card rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-num font-bold text-[#0052FF]">
                        v{v.version_num} {isHead ? t('cloud.inspector.currentVersionTag') : ''}
                      </span>
                      <span className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                        {formatBytes(v.size_bytes)}
                      </span>
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      {v.change_note || t('cloud.inspector.defaultChangeNote')}
                    </div>
                    <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      <span>{getUser(v.editor_id)?.name} · {formatTimeShort(v.created_at)}</span>
                      {!isHead && canEditFile(selectedFile) && (
                        <button
                          onClick={async () => {
                            await api.restoreCloudVersion(selectedFile.id, v.id);
                            onRefresh();
                            notify(t('cloud.inspector.restoredVersionToast', { version: v.version_num }));
                          }}
                          data-testid={`restore-version-${v.version_num}`}
                          className="flex items-center gap-1 font-bold text-[#0052FF] cursor-pointer hover:underline"
                        >
                          <RotateCcw className="w-3 h-3" /> {t('cloud.inspector.restoreVersion')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>
        </>
      )}

      {/* New Text File Modal */}
      {newTextOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={() => setNewTextOpen(false)}>
          <form onSubmit={handleCreateTextFile} onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{t('cloud.newText.modalTitle')}</h3>
              <button type="button" onClick={() => setNewTextOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              required
              value={newTextName}
              onChange={(e) => setNewTextName(e.target.value)}
              placeholder={t('cloud.newText.namePlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <textarea
              rows={6}
              value={newTextBody}
              onChange={(e) => setNewTextBody(e.target.value)}
              className="studio-input w-full rounded-lg p-3 text-xs font-mono"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNewTextOpen(false)} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">
                {t('cloud.newText.cancel')}
              </button>
              <button type="submit" className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs cursor-pointer">
                {t('cloud.newText.save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modals */}
      <FileEditorModal
        file={editingTextFile}
        canEdit={canEditFile(editingTextFile)}
        onClose={() => setEditingTextFile(null)}
        onSaved={() => {
          onRefresh();
          notify(t('cloud.newVersionSavedToast'));
        }}
      />

      <ImageEditorModal
        file={editingImageFile}
        canEdit={canEditFile(editingImageFile)}
        onClose={() => setEditingImageFile(null)}
        onSaved={() => {
          onRefresh();
          notify(t('cloud.newImageVersionSavedToast'));
        }}
      />

      <ShareModal
        file={sharingFile}
        users={users}
        departments={departments}
        onClose={() => setSharingFile(null)}
        onCreated={onRefresh}
        onUpdated={onRefresh}
      />
    </div>
  );
};
