import React, { useEffect, useState } from 'react';
import { Bookmark, ExternalLink, FileText, HardDrive, Mail, MessageSquare, Search, Trash2 } from 'lucide-react';
import { api, formatDateShort } from '../api';
import { MotionDrawer } from './ui';
import type { FavoriteItem, NavTab } from '../types';

interface FavoritesDrawerProps {
  open: boolean;
  onClose: () => void;
  onNavigateTab: (tab: NavTab) => void;
}

const TYPE_OPTIONS: { id: 'all' | 'message' | 'email' | 'doc' | 'file'; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'message', label: 'Tin nhắn' },
  { id: 'email', label: 'Email' },
  { id: 'doc', label: 'Tài liệu' },
  { id: 'file', label: 'Tệp' },
];

export const FavoritesDrawer: React.FC<FavoritesDrawerProps> = ({ open, onClose, onNavigateTab }) => {
  const [items, setItems] = useState<FavoriteItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [typeFilter, setTypeFilter] = useState<'all' | 'message' | 'email' | 'doc' | 'file'>('all');
  const [query, setQuery] = useState('');

  async function loadFavorites() {
    setLoading(true);
    try {
      const res = await api.getFavorites({ type: typeFilter, q: query.trim() || undefined });
      setItems(res.favorites || []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      loadFavorites();
    }
  }, [open, typeFilter, query]);

  function renderIcon(type: string) {
    if (type === 'email') return <Mail className="w-4 h-4 text-[#0E9F6E] shrink-0" />;
    if (type === 'doc') return <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />;
    if (type === 'file') return <HardDrive className="w-4 h-4 text-[#D97706] shrink-0" />;
    return <MessageSquare className="w-4 h-4 text-[#0052FF] shrink-0" />;
  }

  return (
    <MotionDrawer
      open={open}
      onClose={onClose}
      title="Mục đã lưu & Yêu thích"
      subtitle="Tin nhắn, Email và Tài liệu quan trọng được lưu lại từ không gian làm việc"
      width="md"
    >
      <div className="space-y-3 text-xs" data-testid="favorites-drawer">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
          <input
            value={query}
            data-testid="favorites-search-input"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm trong mục đã lưu..."
            className="studio-input w-full pl-8 pr-3 py-1.5 rounded-[6px] text-xs"
          />
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTypeFilter(opt.id)}
              className={`px-2.5 py-1 rounded-[6px] font-semibold text-[11px] cursor-pointer transition ${
                typeFilter === opt.id
                  ? 'bg-[#0052FF] text-white'
                  : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]'
              }`}
              style={typeFilter !== opt.id ? { color: 'var(--text-secondary)' } : undefined}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {loading && items.length === 0 ? (
          <div className="p-8 text-center" style={{ color: 'var(--text-muted)' }}>
            Đang tải mục đã lưu...
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center rounded-xl border border-dashed space-y-2" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
            <Bookmark className="w-7 h-7 mx-auto opacity-35" />
            <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>Chưa có mục nào được lưu</div>
            <div className="text-[11px]">Bấm biểu tượng đánh dấu trên Tin nhắn Chat hoặc Email để lưu nhanh vào đây.</div>
          </div>
        ) : (
          <div className="space-y-2">
            {items.map((fav) => (
              <div
                key={fav.id}
                data-testid={`favorite-item-${fav.id}`}
                className="rounded-xl border p-3 space-y-1.5 hover:border-[#0052FF]/50 transition"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <div className="mt-0.5">{renderIcon(fav.item_type)}</div>
                    <div className="min-w-0">
                      <div className="font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                        {fav.title}
                      </div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        {fav.source_label || fav.item_type} · {formatDateShort(fav.created_at)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onNavigateTab((fav.target_tab || 'chat') as NavTab);
                        onClose();
                      }}
                      title="Mở nguồn"
                      className="p-1 rounded-[4px] hover:bg-[var(--bg-hover)] text-[#0052FF] cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteFavorite(fav.id);
                        setItems((prev) => prev.filter((x) => x.id !== fav.id));
                      }}
                      title="Xóa khỏi mục đã lưu"
                      className="p-1 rounded-[4px] hover:bg-red-500/10 text-[var(--text-muted)] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {fav.preview && (
                  <p className="text-[11.5px] line-clamp-2 pl-6" style={{ color: 'var(--text-secondary)' }}>
                    {fav.preview}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </MotionDrawer>
  );
};
