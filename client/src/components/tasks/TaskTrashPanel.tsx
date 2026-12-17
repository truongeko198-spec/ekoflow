import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import type { TaskTrashItem } from '../../types';
import { formatDate, formatDateTime } from '../../utils/fmt';

interface Props {
  canPurge: boolean;
  onClose: () => void;
  onRestored: (taskId: string | null) => void;
  onError: (msg: string) => void;
}

export default function TaskTrashPanel({ canPurge, onClose, onRestored, onError }: Props) {
  const { t, i18n } = useTranslation('tasks');
  const [items, setItems] = useState<TaskTrashItem[] | null>(null);
  const [days, setDays] = useState(30);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .getTaskTrash()
      .then((r) => {
        setItems(r.items);
        setDays(r.retention_days);
      })
      .catch((err: any) => onError(err?.message || t('trash.loadError')));
  }, [onError, t]);

  useEffect(() => {
    load();
  }, [load]);

  async function restore(item: TaskTrashItem) {
    setBusyId(item.id);
    try {
      const r = await api.restoreTaskTrash(item.id);
      onRestored(r.task?.id || item.task_id);
      load();
    } catch (err: any) {
      onError(err?.message || t('trash.restoreError'));
    } finally {
      setBusyId(null);
    }
  }

  async function purge(item: TaskTrashItem) {
    if (!window.confirm(t('trash.confirmPurge', { title: item.title }))) return;
    setBusyId(item.id);
    try {
      await api.purgeTaskTrash(item.id);
      load();
    } catch (err: any) {
      onError(err?.message || t('trash.purgeError'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        data-testid="task-trash-panel"
        className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-3 text-xs"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold flex items-center gap-1.5">
            <Trash2 className="w-4 h-4" /> {t('trash.title')}
          </h3>
          <button type="button" onClick={onClose} aria-label={t('trash.close')} className="p-1 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p style={{ color: 'var(--text-muted)' }}>{t('trash.hint', { days })}</p>
        {items === null && <div style={{ color: 'var(--text-muted)' }}>{t('trash.loading')}</div>}
        {items && items.length === 0 && <div style={{ color: 'var(--text-muted)' }}>{t('trash.empty')}</div>}
        <div className="space-y-1.5 max-h-[55vh] overflow-y-auto">
          {(items || []).map((item) => (
            <div key={item.id} data-testid={`task-trash-item-${item.task_id}`} className="studio-card rounded-lg p-2.5 flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <div className="font-bold truncate">{item.title}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('trash.deletedMeta', {
                    who: item.deleted_by_name || t('trash.someone'),
                    when: formatDateTime(item.deleted_at, undefined, i18n.language),
                  })}
                  {item.child_count > 0 ? ` · ${t('trash.withChildren', { count: item.child_count })}` : ''}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('trash.purgeOn', { date: formatDate(item.purge_at, { year: 'numeric' }, i18n.language) })}
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => void restore(item)}
                data-testid={`task-trash-restore-${item.task_id}`}
                className="studio-btn-primary rounded-lg px-2.5 py-1.5 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> {t('trash.restore')}
              </button>
              {canPurge && (
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={() => void purge(item)}
                  aria-label={t('trash.purge')}
                  title={t('trash.purge')}
                  className="p-1.5 rounded-lg text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
