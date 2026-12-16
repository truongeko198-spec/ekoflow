import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: 'Điều hướng chung',
    items: [
      { keys: 'Ctrl / Cmd + K', label: 'Mở Tìm kiếm hợp nhất & Lệnh nhanh' },
      { keys: '?', label: 'Mở bảng phím tắt nhanh' },
      { keys: 'Esc', label: 'Đóng hộp thoại hoặc thoát chế độ nhập ô' },
    ],
  },
  {
    title: 'EkoSheet — Bảng tính',
    items: [
      { keys: 'Ctrl + F / Ctrl + H', label: 'Tìm kiếm & Thay thế trong trang tính' },
      { keys: 'Ctrl + C / X / V', label: 'Sao chép, Cắt & Dán kèm tự dịch tham chiếu' },
      { keys: 'Ctrl + Z / Ctrl + Y', label: 'Hoàn tác & Làm lại thao tác ô' },
      { keys: 'Chuột phải ô', label: 'Mở thực đơn ngữ cảnh (chèn/xóa hàng, cột)' },
      { keys: 'Nhấp đúp vạch cột', label: 'Tự động co giãn độ rộng cột theo nội dung' },
    ],
  },
  {
    title: 'EkoMail & EkoDocs',
    items: [
      { keys: 'Ctrl / Cmd + Enter', label: 'Gửi nhanh thư đang soạn trong EkoMail' },
      { keys: '/ (gõ ở đầu dòng)', label: 'Mở bảng chèn khối nội dung trong EkoDocs' },
      { keys: 'Ctrl + Z / Ctrl + Y', label: 'Hoàn tác & Làm lại khi biên tập tài liệu' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ open, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="shortcuts-modal"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-[#0B101D]/55"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="studio-popover w-full max-w-2xl rounded-2xl p-5 shadow-2xl space-y-4"
        style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#0052FF]/12 text-[#0052FF] flex items-center justify-center">
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold">Phím tắt EkoFlow</h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Thao tác nhanh trên toàn bộ không gian làm việc
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="shortcuts-close-btn"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[65vh] overflow-y-auto pr-1">
          {SHORTCUT_GROUPS.map((grp) => (
            <div
              key={grp.title}
              className="rounded-xl border p-3.5 space-y-2.5"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
            >
              <div className="text-xs font-bold text-[#0052FF]">{grp.title}</div>
              <div className="space-y-2">
                {grp.items.map((it) => (
                  <div key={it.keys} className="flex items-center justify-between gap-2 text-xs">
                    <span style={{ color: 'var(--text-secondary)' }}>{it.label}</span>
                    <kbd
                      className="px-2 py-0.5 rounded-md border text-[10.5px] font-mono font-semibold shrink-0"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        background: 'var(--bg-surface-1)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {it.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
