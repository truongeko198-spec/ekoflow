import type { TaskItem } from '../types';

// Done / total across child tasks and checklist items. Falls back to the checklist
// alone for task payloads that predate the server's roll-up.
export function taskProgress(task: Pick<TaskItem, 'subtasks' | 'subtask_progress'>): { done: number; total: number; percent: number } {
  const p = task.subtask_progress;
  if (p && typeof p.total === 'number') {
    return { done: p.done, total: p.total, percent: p.total > 0 ? Math.round((p.done / p.total) * 100) : 0 };
  }
  const list = task.subtasks || [];
  const done = list.filter((s) => s.done).length;
  return { done, total: list.length, percent: list.length > 0 ? Math.round((done / list.length) * 100) : 0 };
}
