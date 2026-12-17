import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, LayoutTemplate, Lock, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import type { TaskList, TaskTemplate } from '../../types';

interface Props {
  activeList: TaskList | null;
  currentUserId: string;
  isAdmin: boolean;
  onClose: () => void;
  onTaskCreated: (taskId: string) => void;
  onListCreated: (listId: string) => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export default function TaskTemplatesPanel({ activeList, currentUserId, isAdmin, onClose, onTaskCreated, onListCreated, onNotice, onError }: Props) {
  const { t } = useTranslation('tasks');
  const [kind, setKind] = useState<'task' | 'list'>('task');
  const [rows, setRows] = useState<TaskTemplate[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [listTemplateName, setListTemplateName] = useState('');

  const load = useCallback(() => {
    api
      .getTaskTemplates()
      .then(setRows)
      .catch((err: any) => onError(err?.message || t('templates.loadError')));
  }, [onError, t]);

  useEffect(() => {
    load();
    const onChange = () => load();
    window.addEventListener('ekoflow:task-templates-changed', onChange);
    return () => window.removeEventListener('ekoflow:task-templates-changed', onChange);
  }, [load]);

  async function apply(tpl: TaskTemplate) {
    setBusyId(tpl.id);
    try {
      if (tpl.kind === 'task') {
        const r = await api.applyTaskTemplate(tpl.id, { list_id: activeList?.id, due_date: dueDate || undefined });
        onNotice(t('templates.createdTask', { count: r.tasks.length }));
        if (r.task?.id) onTaskCreated(r.task.id);
      } else {
        const r = await api.applyTaskTemplate(tpl.id, {});
        onNotice(t('templates.createdList', { name: r.list?.name || tpl.name }));
        if (r.list?.id) onListCreated(r.list.id);
      }
      onClose();
    } catch (err: any) {
      onError(err?.message || t('templates.applyError'));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(tpl: TaskTemplate) {
    if (!window.confirm(t('templates.confirmDelete', { name: tpl.name }))) return;
    setBusyId(tpl.id);
    try {
      await api.deleteTaskTemplate(tpl.id);
      load();
    } catch (err: any) {
      onError(err?.message || t('templates.deleteError'));
    } finally {
      setBusyId(null);
    }
  }

  async function saveList(e: React.FormEvent) {
    e.preventDefault();
    if (!activeList || !listTemplateName.trim()) return;
    try {
      await api.createTaskTemplate({ source_list_id: activeList.id, name: listTemplateName.trim() });
      setListTemplateName('');
      setKind('list');
      onNotice(t('templates.savedList'));
      load();
    } catch (err: any) {
      onError(err?.message || t('templates.saveError'));
    }
  }

  const shown = (rows || []).filter((r) => r.kind === kind);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} data-testid="task-templates-panel" className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold flex items-center gap-1.5">
            <LayoutTemplate className="w-4 h-4" /> {t('templates.title')}
          </h3>
          <button type="button" onClick={onClose} aria-label={t('templates.close')} className="p-1 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-1 p-0.5 rounded-lg border w-fit" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
          {(['task', 'list'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              data-testid={`task-templates-tab-${k}`}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${kind === k ? 'bg-[#0052FF] text-white' : ''}`}
            >
              {k === 'task' ? t('templates.tabTask') : t('templates.tabList')}
            </button>
          ))}
        </div>

        {kind === 'task' ? (
          <div className="space-y-1" style={{ color: 'var(--text-muted)' }}>
            <p>{activeList ? t('templates.taskHintList', { name: activeList.name }) : t('templates.taskHint')}</p>
            <label className="flex items-center gap-2">
              <span>{t('templates.dueDate')}</span>
              <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="studio-input rounded-lg px-2 py-1 text-xs" />
            </label>
          </div>
        ) : (
          <div className="space-y-2">
            <p style={{ color: 'var(--text-muted)' }}>{t('templates.listHint')}</p>
            {activeList && (
              <form onSubmit={saveList} className="flex gap-1.5">
                <input
                  value={listTemplateName}
                  onChange={(e) => setListTemplateName(e.target.value)}
                  data-testid="task-templates-save-list-name"
                  placeholder={t('templates.saveListPlaceholder', { name: activeList.name })}
                  className="studio-input flex-1 rounded-lg px-3 py-2 text-xs"
                />
                <button type="submit" disabled={!listTemplateName.trim()} className="studio-btn-primary rounded-lg px-3 text-xs font-bold cursor-pointer">
                  {t('templates.saveList')}
                </button>
              </form>
            )}
          </div>
        )}

        {rows === null && <div style={{ color: 'var(--text-muted)' }}>{t('templates.loading')}</div>}
        {rows && shown.length === 0 && <div style={{ color: 'var(--text-muted)' }}>{kind === 'task' ? t('templates.emptyTask') : t('templates.emptyList')}</div>}
        <div className="space-y-1.5 max-h-[45vh] overflow-y-auto">
          {shown.map((tpl) => (
            <div key={tpl.id} data-testid={`task-template-${tpl.id}`} className="studio-card rounded-lg p-2.5 flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <div className="font-bold truncate flex items-center gap-1">
                  {tpl.visibility === 'private' && <Lock className="w-3 h-3 shrink-0" aria-label={t('templates.private')} />}
                  {tpl.name}
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {tpl.kind === 'list'
                    ? t('templates.listMeta', { sections: tpl.section_names.length, count: tpl.task_count })
                    : t('templates.taskMeta', { count: tpl.task_count, checklist: tpl.preview?.checklist_count || 0 })}
                  {tpl.created_by_name ? ` · ${tpl.created_by_name}` : ''}
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === tpl.id}
                onClick={() => void apply(tpl)}
                data-testid={`task-template-apply-${tpl.id}`}
                className="studio-btn-primary rounded-lg px-2.5 py-1.5 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> {t('templates.use')}
              </button>
              {(tpl.created_by === currentUserId || isAdmin) && (
                <button
                  type="button"
                  disabled={busyId === tpl.id}
                  onClick={() => void remove(tpl)}
                  aria-label={t('templates.delete')}
                  title={t('templates.delete')}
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
