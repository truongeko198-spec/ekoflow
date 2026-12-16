import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  HardDrive,
  Home,
  LayoutGrid,
  List,
  Menu,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  Star,
  Table2,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { formatDateShort, formatTimeShort, uploadToCloudChunked } from '../../api';
import { DOC_STARTER_TEMPLATES, type DocStarterTemplate } from './docTemplates';
import type { DocItem, NavTab, User } from '../../types';

interface DocsHubViewProps {
  docs: DocItem[];
  canWrite: boolean;
  getUser: (id: string | null | undefined) => User | null;
  onOpenDoc: (id: string) => void;
  onCreateBlankDoc: (opts?: { doc_type?: 'wiki' | 'note'; location_space?: 'drive' | 'wiki'; parent_id?: string | null; title?: string }) => Promise<void>;
  onCreateFromTemplate: (tpl: DocStarterTemplate) => Promise<void>;
  onImportDocx?: (file: File) => Promise<void>;
  onToggleStar: (doc: DocItem) => Promise<void>;
  onTogglePin: (doc: DocItem) => Promise<void>;
  onDeleteDoc: (doc: DocItem) => Promise<void>;
  onNavigateTab: (tab: NavTab) => void;
  onQuickCreate: (kind: 'mail' | 'sheet' | 'base' | 'doc' | 'task') => void;
}

export const DocsHubView: React.FC<DocsHubViewProps> = ({
  docs,
  canWrite,
  getUser,
  onOpenDoc,
  onCreateBlankDoc,
  onCreateFromTemplate,
  onImportDocx,
  onToggleStar,
  onTogglePin,
  onDeleteDoc,
  onNavigateTab,
  onQuickCreate,
}) => {
  const [space, setSpace] = useState<'home' | 'wiki'>('home');
  const [tab, setTab] = useState<'recent' | 'shared' | 'starred'>('recent');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [search, setSearch] = useState('');
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [hubUploadState, setHubUploadState] = useState<string | null>(null);
  const hubUploadRef = useRef<HTMLInputElement | null>(null);
  const hubDocxImportRef = useRef<HTMLInputElement | null>(null);

  const pinnedDocs = useMemo(() => docs.filter((d) => d.pinned), [docs]);
  const rootDocs = useMemo(() => docs.filter((d) => !d.parent_id), [docs]);
  const childrenByParent = useMemo(() => {
    const m: Record<string, DocItem[]> = {};
    for (const d of docs) {
      if (d.parent_id) (m[d.parent_id] ||= []).push(d);
    }
    return m;
  }, [docs]);

  const visibleDocs = useMemo(() => {
    return docs
      .filter((d) => {
        if (space === 'wiki' && d.doc_type !== 'wiki' && d.location_space !== 'wiki') return false;
        if (tab === 'starred' && !d.starred) return false;
        if (tab === 'shared' && d.location_space !== 'shared' && !d.pinned) return false;
        if (search.trim()) {
          const q = search.toLowerCase();
          const authorName = getUser(d.author_id)?.name?.toLowerCase() || '';
          if (!d.title.toLowerCase().includes(q) && !authorName.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.last_opened_at || b.updated_at).localeCompare(a.last_opened_at || a.updated_at));
  }, [docs, space, tab, search, getUser]);

  const sidebarContent = (
    <div className="h-full flex flex-col p-3 gap-3 overflow-y-auto">
      <div className="flex items-center justify-between px-1">
        <span className="text-[15px] font-bold" style={{ color: 'var(--text-primary)' }}>Docs</span>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Search */}
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg" style={{ background: 'var(--bg-subtle)' }}>
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-testid="docs-hub-search"
          placeholder="Tìm kiếm"
          className="flex-1 bg-transparent outline-none text-xs min-w-0"
        />
      </div>

      {/* Top Spaces matching Image 2 */}
      <div className="space-y-0.5 text-[13px]">
        <button
          type="button"
          onClick={() => { setSpace('home'); setMobileNavOpen(false); }}
          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left cursor-pointer ${
            space === 'home' ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          <Home className="w-4 h-4 shrink-0" />
          <span>Trang chủ</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('cloud')}
          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <HardDrive className="w-4 h-4 shrink-0" />
          <div className="min-w-0">
            <div>EkoDrive</div>
            <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>Kho lưu trữ tệp doanh nghiệp</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setSpace('wiki'); setMobileNavOpen(false); }}
          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left cursor-pointer ${
            space === 'wiki' ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          <BookOpen className="w-4 h-4 shrink-0" />
          <span>Wiki</span>
        </button>
      </div>

      {/* Pinned Docs */}
      <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="px-2 text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
          Tài liệu đã ghim
        </div>
        {pinnedDocs.length === 0 ? (
          <div className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>Chưa ghim tài liệu</div>
        ) : (
          pinnedDocs.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => onOpenDoc(d.id)}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs hover:bg-[var(--bg-hover)] text-left cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
              <span className="truncate">{d.title}</span>
            </button>
          ))
        )}
      </div>

      {/* My Document Library (Nested Tree matching Image 2) */}
      <div className="pt-2 border-t space-y-1 flex-1 min-h-0" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="px-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            Thư viện tài liệu của tôi
          </span>
          {canWrite && (
            <button
              type="button"
              data-testid="hub-sidebar-new"
              onClick={() => onCreateBlankDoc({ doc_type: 'note', location_space: 'drive' })}
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              title="Tạo trang mới"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="space-y-0.5">
          {rootDocs.map((d) => {
            const kids = childrenByParent[d.id] || [];
            const isOpen = expandedIds[d.id] ?? true;
            return (
              <div key={d.id}>
                <div className="flex items-center gap-1 px-1.5 py-1.5 rounded-lg text-xs hover:bg-[var(--bg-hover)]">
                  {kids.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setExpandedIds((p) => ({ ...p, [d.id]: !isOpen }))}
                      className="p-0.5 cursor-pointer shrink-0"
                    >
                      {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                    </button>
                  ) : (
                    <span className="w-4 shrink-0" />
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenDoc(d.id)}
                    className="flex-1 flex items-center gap-1.5 text-left min-w-0 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                    <span className="truncate">{d.title}</span>
                  </button>
                </div>
                {kids.length > 0 && isOpen && (
                  <div className="pl-5 space-y-0.5">
                    {kids.map((kid) => (
                      <button
                        key={kid.id}
                        type="button"
                        onClick={() => onOpenDoc(kid.id)}
                        className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11.5px] hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <FileText className="w-3 h-3 shrink-0" />
                        <span className="truncate">{kid.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-full w-full flex overflow-hidden" style={{ background: 'var(--bg-canvas)' }}>
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:block w-[236px] shrink-0 border-r" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}>
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex bg-[#0B101D]/45" onClick={() => setMobileNavOpen(false)}>
          <aside onClick={(e) => e.stopPropagation()} className="w-64 h-full border-r" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Hub Canvas matching Image 2 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-7 space-y-6">
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden p-1.5 rounded-lg border cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Menu className="w-4 h-4" />
              </button>
              <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
                {space === 'wiki' ? 'Không gian Wiki' : 'Trang chủ'}
              </h1>
            </div>
          </div>

          {/* 3 Clean Top Action Cards (Image 2: Mới ⌄ | Tải lên | Mẫu) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 relative">
            {/* Card 1: Mới ⌄ */}
            <div className="relative">
              <button
                type="button"
                data-testid="docs-hub-new-btn"
                disabled={!canWrite}
                onClick={() => setNewMenuOpen((v) => !v)}
                className="w-full rounded-xl border px-4 py-3.5 flex items-center justify-between hover:border-[#0052FF] cursor-pointer transition text-left disabled:opacity-50"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-[#F5F8FE] text-[#0052FF] flex items-center justify-center shrink-0">
                    <FilePlus2 className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold">Mới</div>
                    <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>Tạo tài liệu mới</div>
                  </div>
                </div>
                <ChevronDown className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              </button>

              {newMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setNewMenuOpen(false)} />
                  <div
                    data-testid="docs-hub-new-menu"
                    className="studio-popover absolute left-0 top-[68px] w-60 rounded-xl p-1.5 z-50 space-y-0.5 text-[13px]"
                  >
                    {[
                      {
                        label: 'Docs',
                        icon: FileText,
                        color: '#0052FF',
                        testId: 'hub-new-docs',
                        act: () => onCreateBlankDoc({ doc_type: 'note', location_space: 'drive', title: '' }),
                      },
                      {
                        label: 'Sheets',
                        icon: FileSpreadsheet,
                        color: '#10B981',
                        act: () => onQuickCreate('sheet'),
                      },
                      {
                        label: 'Base',
                        icon: Table2,
                        color: '#7C3AED',
                        act: () => onQuickCreate('base'),
                      },
                      {
                        label: 'Biểu mẫu (Mẫu sẵn)',
                        icon: ClipboardList,
                        color: '#D97706',
                        act: () => setTemplateModalOpen(true),
                      },
                      {
                        label: 'Wiki SOP',
                        icon: BookOpen,
                        color: '#0284C7',
                        act: () => onCreateBlankDoc({ doc_type: 'wiki', location_space: 'wiki', title: '' }),
                      },
                    ].map((it) => {
                      const Icon = it.icon;
                      return (
                        <button
                          key={it.label}
                          type="button"
                          data-testid={it.testId}
                          onClick={() => {
                            setNewMenuOpen(false);
                            it.act();
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
                        >
                          <Icon className="w-4 h-4 shrink-0" style={{ color: it.color }} />
                          <span>{it.label}</span>
                        </button>
                      );
                    })}
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    {onImportDocx && (
                      <button
                        type="button"
                        data-testid="hub-import-docx-btn"
                        onClick={() => {
                          setNewMenuOpen(false);
                          hubDocxImportRef.current?.click();
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
                      >
                        <UploadCloud className="w-4 h-4 text-[#0052FF]" />
                        <span>Nhập Word (.docx)</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setNewMenuOpen(false);
                        onNavigateTab('cloud');
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
                    >
                      <FolderOpen className="w-4 h-4 text-[#F59E0B]" />
                      <span>Thư mục EkoDrive</span>
                    </button>
                  </div>
                </>
              )}
              <input
                ref={hubDocxImportRef}
                type="file"
                accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                data-testid="hub-import-docx-input"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f && onImportDocx) await onImportDocx(f);
                }}
              />
            </div>

            {/* Card 2: Tải lên trực tiếp từ máy vào EkoDrive */}
            <input
              ref={hubUploadRef}
              type="file"
              multiple
              className="hidden"
              onChange={async (e) => {
                const list = Array.from(e.target.files || []);
                e.target.value = '';
                if (!list.length) return;
                for (let i = 0; i < list.length; i++) {
                  const f = list[i];
                  setHubUploadState(`Đang tải ${f.name} (${i + 1}/${list.length})...`);
                  await uploadToCloudChunked(f, { folder_id: 'fld-root', change_note: 'Tải lên từ Docs Hub' }, (p) =>
                    setHubUploadState(`Đang tải ${f.name}: ${p.percent}%`),
                  );
                }
                setHubUploadState(`Đã lưu ${list.length} tệp lên EkoDrive!`);
                window.setTimeout(() => setHubUploadState(null), 3200);
              }}
            />
            <button
              type="button"
              data-testid="docs-hub-upload-btn"
              onClick={() => hubUploadRef.current?.click()}
              className="w-full rounded-xl border px-4 py-3.5 flex items-center gap-3 hover:border-[#0052FF] cursor-pointer transition text-left"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="w-9 h-9 rounded-lg bg-[#FFF7ED] text-[#EA580C] flex items-center justify-center shrink-0">
                <UploadCloud className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold">Tải lên</div>
                <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {hubUploadState || 'Tải tập tin cục bộ lên'}
                </div>
              </div>
            </button>

            {/* Card 3: Mẫu */}
            <button
              type="button"
              data-testid="docs-hub-templates-btn"
              onClick={() => setTemplateModalOpen(true)}
              className="w-full rounded-xl border px-4 py-3.5 flex items-center gap-3 hover:border-[#0052FF] cursor-pointer transition text-left"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="w-9 h-9 rounded-lg bg-[#F5F8FE] text-[#0052FF] flex items-center justify-center shrink-0">
                <BookOpen className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold">Mẫu</div>
                <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>Đi tới thư viện mẫu</div>
              </div>
            </button>
          </div>

          {/* Sub-Tabs + View Mode Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-4 text-[13px] font-medium">
              {[
                { id: 'recent', label: 'Gần đây', testId: 'hub-filter-recent' },
                { id: 'shared', label: 'Chia sẻ với tôi', testId: 'hub-filter-shared' },
                { id: 'starred', label: 'Ưa thích', testId: 'hub-filter-starred' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  data-testid={t.testId}
                  onClick={() => setTab(t.id as any)}
                  className={`pb-1.5 -mb-2.5 border-b-2 cursor-pointer transition ${
                    tab === t.id ? 'border-[#0052FF] text-[#0052FF] font-semibold' : 'border-transparent hover:text-[var(--text-primary)]'
                  }`}
                  style={tab !== t.id ? { color: 'var(--text-secondary)' } : undefined}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`p-1.5 rounded-lg cursor-pointer ${viewMode === 'list' ? 'bg-[var(--bg-subtle)] text-[#0052FF]' : ''}`}
                title="Dạng danh sách"
              >
                <List className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`p-1.5 rounded-lg cursor-pointer ${viewMode === 'grid' ? 'bg-[var(--bg-subtle)] text-[#0052FF]' : ''}`}
                title="Dạng lưới"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Documents Table / Grid */}
          {visibleDocs.length === 0 ? (
            <div className="rounded-xl border p-10 text-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              Không có tài liệu nào trong mục này. Bấm <b>Mới</b> hoặc <b>Mẫu</b> để bắt đầu.
            </div>
          ) : viewMode === 'list' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px] min-w-[600px]">
                <thead>
                  <tr className="border-b text-[11.5px] font-medium" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3">Tên</th>
                    <th className="py-2.5 px-3">Vị trí</th>
                    <th className="py-2.5 px-3">Chủ sở hữu</th>
                    <th className="py-2.5 px-3">Đã tạo</th>
                    <th className="py-2.5 px-3">Gần đây ↓</th>
                    <th className="py-2.5 px-2 text-right" />
                  </tr>
                </thead>
                <tbody>
                  {visibleDocs.map((d) => {
                    const author = getUser(d.author_id);
                    return (
                      <tr
                        key={d.id}
                        onClick={() => onOpenDoc(d.id)}
                        className="group border-b hover:bg-[var(--bg-hover)] cursor-pointer transition"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />
                            <span className="font-medium truncate max-w-[280px]">{d.title || 'Tài liệu không có tiêu đề'}</span>
                            {d.pinned && <Pin className="w-3 h-3 text-[#0052FF] shrink-0" />}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                          {d.doc_type === 'wiki' ? `Wiki · ${d.folder || 'SOP'}` : `EkoDrive · ${d.folder || 'Chung'}`}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5 text-xs">
                            <span
                              className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                              style={{ background: author?.avatar_color || '#0052FF' }}
                            >
                              {author?.avatar_initials || 'EK'}
                            </span>
                            <span className="truncate max-w-[110px]">{author?.name || 'Thành viên'}</span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs font-num" style={{ color: 'var(--text-muted)' }}>
                          {formatDateShort(d.created_at)}
                        </td>
                        <td className="py-3 px-3 text-xs font-num" style={{ color: 'var(--text-muted)' }}>
                          {formatTimeShort(d.last_opened_at || d.updated_at)} · {formatDateShort(d.last_opened_at || d.updated_at)}
                        </td>
                        <td className="py-3 px-2 text-right relative" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              data-testid={`star-doc-${d.id}`}
                              onClick={() => onToggleStar(d)}
                              title={d.starred ? 'Bỏ ưa thích' : 'Đánh dấu ưa thích'}
                              className="p-1 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                            >
                              <Star className={`w-3.5 h-3.5 ${d.starred ? 'fill-[#F59E0B] text-[#F59E0B]' : 'text-[var(--text-muted)]'}`} />
                            </button>
                            {canWrite && (
                              <button
                                type="button"
                                onClick={() => setRowMenuId(rowMenuId === d.id ? null : d.id)}
                                className="p-1 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                              </button>
                            )}
                          </div>
                          {rowMenuId === d.id && (
                            <div className="studio-popover absolute right-2 top-9 w-40 rounded-xl p-1 z-30 text-xs text-left space-y-0.5">
                              <button
                                type="button"
                                onClick={() => { onTogglePin(d); setRowMenuId(null); }}
                                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                              >
                                <Pin className="w-3.5 h-3.5" /> {d.pinned ? 'Bỏ ghim' : 'Ghim tài liệu'}
                              </button>
                              <button
                                type="button"
                                onClick={() => { onCreateBlankDoc({ doc_type: d.doc_type, parent_id: d.id, title: '' }); setRowMenuId(null); }}
                                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" /> Tạo trang con
                              </button>
                              <button
                                type="button"
                                data-testid={`delete-doc-${d.id}`}
                                onClick={() => { onDeleteDoc(d); setRowMenuId(null); }}
                                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-red-500/10 text-[#DC2626] flex items-center gap-2 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" /> Xóa tài liệu
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {visibleDocs.map((d) => (
                <div
                  key={d.id}
                  onClick={() => onOpenDoc(d.id)}
                  className="rounded-xl border p-4 hover:border-[#0052FF] cursor-pointer transition space-y-2"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <FileText className="w-5 h-5 text-[#0052FF] shrink-0" />
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onToggleStar(d); }}
                      className="p-0.5 cursor-pointer"
                    >
                      <Star className={`w-3.5 h-3.5 ${d.starred ? 'fill-[#F59E0B] text-[#F59E0B]' : 'text-[var(--text-muted)]'}`} />
                    </button>
                  </div>
                  <div className="text-sm font-semibold truncate">{d.title || 'Tài liệu không có tiêu đề'}</div>
                  <div className="text-[11px] flex justify-between" style={{ color: 'var(--text-muted)' }}>
                    <span>{d.doc_type === 'wiki' ? 'Wiki' : 'EkoDrive'}</span>
                    <span className="font-num">{formatDateShort(d.updated_at)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Template Gallery Modal */}
      {templateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setTemplateModalOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-2xl rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Thư viện Mẫu tài liệu EkoDocs</h3>
              <button type="button" onClick={() => setTemplateModalOpen(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {DOC_STARTER_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={async () => {
                    setTemplateModalOpen(false);
                    await onCreateFromTemplate(tpl);
                  }}
                  className="rounded-xl border p-4 text-left hover:border-[#0052FF] cursor-pointer transition space-y-1.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="text-xs font-bold" style={{ color: tpl.accent }}>{tpl.label}</div>
                  <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>{tpl.subtitle}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
