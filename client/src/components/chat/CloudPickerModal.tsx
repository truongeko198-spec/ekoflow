import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, HardDrive, Search, FileText, Image as ImageIcon, Check } from 'lucide-react';
import { formatBytes } from '../../api';
import type { CloudFile } from '../../types';

interface CloudPickerModalProps {
  open: boolean;
  onClose: () => void;
  cloudFiles: CloudFile[];
  onConfirm: (selected: CloudFile[]) => void;
}

export const CloudPickerModal: React.FC<CloudPickerModalProps> = ({ open, onClose, cloudFiles, onConfirm }) => {
  const { t } = useTranslation('chatExtra');
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  if (!open) return null;

  const activeFiles = cloudFiles.filter(
    (f) => !f.trashed && (!query.trim() || f.name.toLowerCase().includes(query.toLowerCase())),
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/55" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold">
            <HardDrive className="w-4 h-4 text-[#0052FF]" /> {t('cloudPicker.title')}
          </div>
          <button onClick={onClose} aria-label={t('cloudPicker.closeAria')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
          <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('cloudPicker.searchPlaceholder')} className="bg-transparent outline-none text-xs w-full" />
        </div>

        <div className="max-h-64 overflow-y-auto space-y-1">
          {activeFiles.map((f) => {
            const picked = selectedIds.includes(f.id);
            return (
              <button
                key={f.id}
                type="button"
                data-testid={`cloud-pick-${f.id}`}
                onClick={() => setSelectedIds((p) => (picked ? p.filter((x) => x !== f.id) : [...p, f.id]))}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-xs cursor-pointer ${
                  picked ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                    picked ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-strong)]'
                  }`}
                >
                  {picked && <Check className="w-3 h-3" />}
                </span>
                {f.mime_type.startsWith('image/') ? (
                  <ImageIcon className="w-4 h-4 text-[#0052FF] shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-[#0E9F6E] shrink-0" />
                )}
                <span className="font-semibold truncate flex-1">{f.name}</span>
                <span className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                  v{f.current_version_num} · {formatBytes(f.size_bytes)}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">
            {t('cloudPicker.cancel')}
          </button>
          <button
            disabled={selectedIds.length === 0}
            data-testid="confirm-cloud-pick"
            onClick={() => {
              onConfirm(activeFiles.filter((f) => selectedIds.includes(f.id)));
              setSelectedIds([]);
              onClose();
            }}
            className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs disabled:opacity-45 cursor-pointer"
          >
            {t('cloudPicker.attachCount', { count: selectedIds.length })}
          </button>
        </div>
      </div>
    </div>
  );
};
