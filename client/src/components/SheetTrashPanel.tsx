import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, RotateCcw, Trash2 } from 'lucide-react';
import { api, formatDateShort, type SheetTrashItem } from '../api';
import i18n from '../i18n';
import viTrash from '../locales/vi/sheetTrash.json';
import enTrash from '../locales/en/sheetTrash.json';
import zhTrash from '../locales/zh/sheetTrash.json';

for (const [lng, bundle] of [
  ['vi', viTrash],
  ['en', enTrash],
  ['zh', zhTrash],
] as const) {
  if (!i18n.hasResourceBundle(lng, 'sheetTrash')) i18n.addResourceBundle(lng, 'sheetTrash', bundle, true, false);
}

interface SheetTrashPanelProps {
  // Bump to reload the list, for example after a sheet is moved to the trash.
  refreshKey: number;
  onRestored: (sheet: any) => void;
  onMessage: (text: string) => void;
}

export const SheetTrashPanel: React.FC<SheetTrashPanelProps> = ({ refreshKey, onRestored, onMessage }) => {
  const { t } = useTranslation('sheetTrash');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SheetTrashItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setItems(await api.getSheetTrash());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function restore(item: SheetTrashItem) {
    setBusyId(item.id);
    try {
      const sheet = await api.restoreSheet(item.id);
      setItems((prev) => prev.filter((s) => s.id !== item.id));
      onRestored(sheet);
      onMessage(t('restored', { title: item.title }));
    } catch (err: any) {
      onMessage(err?.message || t('actionError'));
    } finally {
      setBusyId(null);
    }
  }

  async function purge(item: SheetTrashItem) {
    if (!window.confirm(t('purgeConfirm', { title: item.title }))) return;
    setBusyId(item.id);
    try {
      await api.purgeSheet(item.id);
      setItems((prev) => prev.filter((s) => s.id !== item.id));
      onMessage(t('purged', { title: item.title }));
    } catch (err: any) {
      onMessage(err?.message || t('actionError'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-auto pt-2 border-t" style={{ borderColor: 'var(--border)' }} data-testid="sheet-trash-panel">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-1.5 px-1 py-1 rounded-md hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
        data-testid="sheet-trash-toggle"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <Trash2 className="w-3.5 h-3.5" />
        <span className="font-semibold">{t('title')}</span>
        {items.length > 0 && <span style={{ color: 'var(--text-muted)' }}>({items.length})</span>}
      </button>
      {open && (
        <div className="mt-1 space-y-0.5">
          <p className="px-1 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
            {t('hint')}
          </p>
          {loading && <p className="px-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('loading')}</p>}
          {!loading && error && <p className="px-1 text-[11px] text-rose-600">{t('loadError')}</p>}
          {!loading && !error && items.length === 0 && (
            <p className="px-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('empty')}</p>
          )}
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--bg-hover)]" data-testid={`trash-sheet-${item.id}`}>
              <div className="min-w-0 flex-1">
                <div className="text-[12px] truncate">{item.title}</div>
                <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {t('purgeAt', { date: formatDateShort(item.purge_at) })}
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => restore(item)}
                className="p-1 rounded text-[#0052FF] hover:bg-[var(--accent-soft)] cursor-pointer disabled:opacity-50"
                title={t('restore')}
                data-testid={`restore-sheet-${item.id}`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => purge(item)}
                className="p-1 rounded text-slate-400 hover:text-rose-600 cursor-pointer disabled:opacity-50"
                title={t('purge')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
