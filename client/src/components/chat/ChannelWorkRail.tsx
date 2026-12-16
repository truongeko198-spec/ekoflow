import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckSquare, FileCheck2, Plus } from 'lucide-react';
import { focusOpenTarget } from '../../utils/focusInbox';
import { isOpenTask } from '../../utils/myWork';
import type { ApprovalItem, TaskItem } from '../../types';

type ChannelWorkRailProps = {
  channelId: string;
  tasks: TaskItem[];
  approvals: ApprovalItem[];
  onCreateTask: () => void;
};

function openTarget(detail: ReturnType<typeof focusOpenTarget>) {
  window.dispatchEvent(new CustomEvent('ekoflow:open-notification', { detail }));
}

export const ChannelWorkRail: React.FC<ChannelWorkRailProps> = ({
  channelId,
  tasks,
  approvals,
  onCreateTask,
}) => {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(true);
  const linkedTasks = tasks.filter((task) => task.source_channel_id === channelId && isOpenTask(task.status));
  const linkedApprovals = approvals.filter((item) => item.channel_id === channelId && item.status === 'pending');
  const total = linkedTasks.length + linkedApprovals.length;

  if (total === 0) {
    return (
      <div className="border-b shrink-0 px-4 py-1.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
        <button
          type="button"
          onClick={onCreateTask}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0052FF] cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          {t('focus.createChannelTask')}
        </button>
      </div>
    );
  }

  return (
    <div className="border-b shrink-0" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
      <div className="px-4 py-1.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-[11px] font-bold uppercase tracking-wide cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
        >
          {t('focus.channelWork')} · {total}
        </button>
        <button
          type="button"
          onClick={onCreateTask}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0052FF] cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          {t('focus.createChannelTask')}
        </button>
      </div>
      {open && total > 0 && (
        <ul className="px-2 pb-2 space-y-0.5 max-h-40 overflow-y-auto">
          {linkedTasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                onClick={() => openTarget(focusOpenTarget({ kind: 'task', source_id: task.id }))}
                className="w-full flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
              >
                <CheckSquare className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                <span className="text-xs truncate flex-1">{task.title}</span>
                {task.due_date && <span className="text-[10px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>{task.due_date}</span>}
              </button>
            </li>
          ))}
          {linkedApprovals.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => openTarget(focusOpenTarget({ kind: 'approval', source_id: item.id }))}
                className="w-full flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
              >
                <FileCheck2 className="w-3.5 h-3.5 text-[#F54A45] shrink-0" />
                <span className="text-xs truncate flex-1">{item.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
