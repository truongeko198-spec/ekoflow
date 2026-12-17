import type { TaskItem } from '../types.ts';

export type KanbanSwimlaneMode = 'none' | 'assignee' | 'priority';

export interface KanbanPositionPlan {
  position: number;
  needsRebalance: boolean;
  rebalanced: Array<{ id: string; position: number }>;
}

const POSITION_STEP = 1000;
const MIN_GAP = 1;

/**
 * Computes the next position for `movingId` when dropped before `beforeTaskId` (or at the end).
 * When repeated fractional midpoint inserts shrink the adjacent gap below MIN_GAP or encounter
 * duplicate/non-positive positions, returns a full atomic 1000-step rebalance list for the column.
 */
export function computeKanbanDropPositions(
  colTasks: Array<{ id: string; position?: number | null }>,
  movingId: string,
  beforeTaskId?: string,
): KanbanPositionPlan {
  const ordered = [...colTasks]
    .filter((t) => t && t.id && t.id !== movingId)
    .sort((a, b) => Number(a.position || 0) - Number(b.position || 0));

  let insertIdx = ordered.length;
  if (beforeTaskId) {
    const found = ordered.findIndex((t) => t.id === beforeTaskId);
    if (found >= 0) insertIdx = found;
  }

  let candidatePos = POSITION_STEP;
  let triggerRebalance = false;

  if (ordered.length === 0) {
    candidatePos = POSITION_STEP;
  } else if (insertIdx === 0) {
    const firstPos = Number(ordered[0].position || 0);
    if (!Number.isFinite(firstPos) || firstPos <= 2) {
      triggerRebalance = true;
    } else {
      candidatePos = Math.floor(firstPos / 2);
      if (candidatePos < MIN_GAP || firstPos - candidatePos < MIN_GAP) {
        triggerRebalance = true;
      }
    }
  } else if (insertIdx >= ordered.length) {
    const lastPos = Number(ordered[ordered.length - 1].position || 0);
    if (!Number.isFinite(lastPos) || lastPos < 0) {
      triggerRebalance = true;
    } else {
      candidatePos = lastPos + POSITION_STEP;
    }
  } else {
    const prevPos = Number(ordered[insertIdx - 1].position || 0);
    const nextPos = Number(ordered[insertIdx].position || 0);
    if (!Number.isFinite(prevPos) || !Number.isFinite(nextPos) || nextPos - prevPos < MIN_GAP * 2) {
      triggerRebalance = true;
    } else {
      candidatePos = Math.round((prevPos + nextPos) / 2);
      if (candidatePos <= prevPos || candidatePos >= nextPos) {
        triggerRebalance = true;
      }
    }
  }

  // Also trigger rebalance if existing column positions already have duplicates/non-increasing gaps
  if (!triggerRebalance) {
    for (let i = 1; i < ordered.length; i += 1) {
      if (Number(ordered[i].position || 0) <= Number(ordered[i - 1].position || 0)) {
        triggerRebalance = true;
        break;
      }
    }
  }

  const finalOrderIds = ordered.map((t) => t.id);
  finalOrderIds.splice(insertIdx, 0, movingId);

  if (!triggerRebalance) {
    return {
      position: candidatePos,
      needsRebalance: false,
      rebalanced: [],
    };
  }

  const rebalanced = finalOrderIds.map((id, idx) => ({
    id,
    position: (idx + 1) * POSITION_STEP,
  }));
  const targetEntry = rebalanced.find((r) => r.id === movingId)!;
  return {
    position: targetEntry.position,
    needsRebalance: true,
    rebalanced,
  };
}

export interface SwimlaneGroup {
  key: string;
  label: string;
  tasks: TaskItem[];
}

const PRIORITY_ORDER: TaskItem['priority'][] = ['urgent', 'high', 'medium', 'low'];

export function groupTasksBySwimlane(
  tasks: TaskItem[],
  mode: KanbanSwimlaneMode,
  resolveAssigneeLabel: (assigneeId: string | null | undefined) => string,
  resolvePriorityLabel: (priority: TaskItem['priority']) => string,
  unassignedLabel: string,
): SwimlaneGroup[] {
  if (mode === 'none') {
    return [{ key: 'all', label: '', tasks }];
  }
  if (mode === 'priority') {
    const groups: SwimlaneGroup[] = [];
    for (const p of PRIORITY_ORDER) {
      const matched = tasks.filter((t) => (t.priority || 'medium') === p);
      if (matched.length > 0) {
        groups.push({ key: p, label: resolvePriorityLabel(p), tasks: matched });
      }
    }
    return groups.length > 0 ? groups : [{ key: 'all', label: '', tasks: [] }];
  }

  // mode === 'assignee'
  const byAssignee = new Map<string, TaskItem[]>();
  for (const t of tasks) {
    const key = t.assignee_id || '__unassigned__';
    if (!byAssignee.has(key)) byAssignee.set(key, []);
    byAssignee.get(key)!.push(t);
  }
  const groups: SwimlaneGroup[] = [];
  for (const [key, list] of byAssignee.entries()) {
    if (key === '__unassigned__') continue;
    groups.push({ key, label: resolveAssigneeLabel(key) || key, tasks: list });
  }
  groups.sort((a, b) => a.label.localeCompare(b.label));
  const unassigned = byAssignee.get('__unassigned__');
  if (unassigned && unassigned.length > 0) {
    groups.push({ key: '__unassigned__', label: unassignedLabel, tasks: unassigned });
  }
  return groups;
}

export function isColumnOverWip(count: number, wipLimit?: number | null): boolean {
  if (!wipLimit || !Number.isFinite(wipLimit) || wipLimit <= 0) return false;
  return count > wipLimit;
}
