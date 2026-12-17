import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import type { TaskList, TaskStatusDef } from '../../types';

const CATEGORIES: { id: TaskStatusDef['category']; key: string }[] = [
  { id: 'todo', key: 'status.todo' },
  { id: 'in_progress', key: 'status.inProgress' },
  { id: 'review', key: 'status.review' },
  { id: 'done', key: 'status.done' },
];

interface Props {
  statuses: TaskStatusDef[];
  activeList: TaskList | null;
  canManageOrg: boolean;
  onClose: () => void;
  onChanged: () => void;
  onError: (msg: string) => void;
}

function StatusGroup({
  title,
  rows,
  editable,
  listId,
  onChanged,
  onError,
}: {
  title: string;
  rows: TaskStatusDef[];
  editable: boolean;
  listId: string | null;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const { t } = useTranslation('tasks');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<TaskStatusDef['category']>('in_progress');
  const [color, setColor] = useState('#0052FF');
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      onChanged();
    } catch (err: any) {
      onError(err?.message || 'Error');
    }
  };
  return (
    <div className="space-y-2">
      <div className="text-[10.5px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>
        {title}
      </div>
      {rows.length === 0 && (
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t('statuses.empty')}
        </div>
      )}
      {rows.map((st) => (
        <div key={st.id} className="flex items-center gap-2 text-xs" data-testid={`task-status-row-${st.id}`}>
          <input
            type="color"
            disabled={!editable}
            defaultValue={st.color}
            onBlur={(e) => e.target.value !== st.color && run(() => api.updateTaskStatus(st.id, { color: e.target.value }))}
            className="w-6 h-6 rounded border-0 bg-transparent p-0"
          />
          <input
            disabled={!editable}
            defaultValue={st.name}
            maxLength={40}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== st.name) void run(() => api.updateTaskStatus(st.id, { name: v }));
            }}
            className="studio-input flex-1 rounded px-2 py-1 text-xs"
          />
          <select
            disabled={!editable}
            value={st.category}
            onChange={(e) => run(() => api.updateTaskStatus(st.id, { category: e.target.value }))}
            className="studio-input rounded px-1.5 py-1 text-[11px]"
          >
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {t(c.key)}
              </option>
            ))}
          </select>
          {editable && (
            <button
              type="button"
              title={t('statuses.delete')}
              onClick={() => {
                if (window.confirm(t('statuses.confirmDelete', { name: st.name }))) void run(() => api.deleteTaskStatus(st.id));
              }}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#DC2626]" />
            </button>
          )}
        </div>
      ))}
      {editable && (
        <form
          className="flex items-center gap-2 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            const v = name.trim();
            if (!v) return;
            void run(async () => {
              await api.createTaskStatus({ name: v, category, color, list_id: listId });
              setName('');
            });
          }}
        >
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-6 h-6 rounded border-0 bg-transparent p-0" />
          <input
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('statuses.namePlaceholder')}
            className="studio-input flex-1 rounded px-2 py-1 text-xs"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as TaskStatusDef['category'])}
            className="studio-input rounded px-1.5 py-1 text-[11px]"
          >
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {t(c.key)}
              </option>
            ))}
          </select>
          <button type="submit" className="studio-btn-primary rounded px-2 py-1 text-[11px] flex items-center gap-1 cursor-pointer">
            <Plus className="w-3 h-3" /> {t('statuses.add')}
          </button>
        </form>
      )}
    </div>
  );
}

export default function TaskStatusManager({ statuses, activeList, canManageOrg, onClose, onChanged, onError }: Props) {
  const { t } = useTranslation('tasks');
  const orgRows = statuses.filter((s) => !s.list_id).sort((a, b) => a.position - b.position);
  const listRows = activeList ? statuses.filter((s) => s.list_id === activeList.id).sort((a, b) => a.position - b.position) : [];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div
        className="studio-card rounded-2xl p-5 w-full max-w-lg space-y-4 max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        data-testid="task-status-manager"
      >
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-extrabold">{t('statuses.title')}</div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('statuses.hint')}
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <StatusGroup title={t('statuses.orgGroup')} rows={orgRows} editable={canManageOrg} listId={null} onChanged={onChanged} onError={onError} />
        {activeList && (
          <StatusGroup
            title={t('statuses.listGroup', { name: activeList.name })}
            rows={listRows}
            editable={activeList.my_role === 'owner'}
            listId={activeList.id}
            onChanged={onChanged}
            onError={onError}
          />
        )}
      </div>
    </div>
  );
}
