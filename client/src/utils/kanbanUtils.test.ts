import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeKanbanDropPositions,
  groupTasksBySwimlane,
  isColumnOverWip,
} from './kanbanUtils.ts';
import type { TaskItem } from '../types.ts';

test('computeKanbanDropPositions computes midpoint and rebalances automatically after tight/duplicate drags', () => {
  const cols = [
    { id: 't1', position: 1000 },
    { id: 't2', position: 2000 },
    { id: 't3', position: 3000 },
  ];
  const r1 = computeKanbanDropPositions(cols, 't3', 't2');
  assert.equal(r1.needsRebalance, false);
  assert.equal(r1.position, 1500);

  // Simulated repeated drops closing gap below 2 -> triggers clean rebalance
  const tight = [
    { id: 't1', position: 100 },
    { id: 't2', position: 101 },
    { id: 't3', position: 200 },
  ];
  const r2 = computeKanbanDropPositions(tight, 't3', 't2');
  assert.equal(r2.needsRebalance, true);
  assert.deepEqual(
    r2.rebalanced.map((x) => [x.id, x.position]),
    [
      ['t1', 1000],
      ['t3', 2000],
      ['t2', 3000],
    ],
  );
  assert.equal(r2.position, 2000);

  // Duplicate zero positions -> triggers rebalance
  const dups = [
    { id: 'a', position: 0 },
    { id: 'b', position: 0 },
  ];
  const r3 = computeKanbanDropPositions(dups, 'c', 'a');
  assert.equal(r3.needsRebalance, true);
  assert.deepEqual(
    r3.rebalanced.map((x) => x.id),
    ['c', 'a', 'b'],
  );
});

test('groupTasksBySwimlane groups cleanly by priority and assignee', () => {
  const tasks = [
    { id: '1', title: 'A', status: 'todo', priority: 'low', assignee_id: 'u2' },
    { id: '2', title: 'B', status: 'todo', priority: 'urgent', assignee_id: null },
    { id: '3', title: 'C', status: 'todo', priority: 'urgent', assignee_id: 'u1' },
  ] as unknown as TaskItem[];

  const byPrio = groupTasksBySwimlane(
    tasks,
    'priority',
    (id) => id || '',
    (p) => p.toUpperCase(),
    'Unassigned',
  );
  assert.deepEqual(byPrio.map((g) => g.key), ['urgent', 'low']);
  assert.equal(byPrio[0].tasks.length, 2);

  const byAssignee = groupTasksBySwimlane(
    tasks,
    'assignee',
    (id) => (id === 'u1' ? 'An' : 'Bình'),
    (p) => p,
    'Chưa giao',
  );
  assert.deepEqual(byAssignee.map((g) => g.label), ['An', 'Bình', 'Chưa giao']);
});

test('isColumnOverWip flags counts exceeding positive WIP limits', () => {
  assert.equal(isColumnOverWip(3, 3), false);
  assert.equal(isColumnOverWip(4, 3), true);
  assert.equal(isColumnOverWip(10, 0), false);
  assert.equal(isColumnOverWip(10, undefined), false);
});
