import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { coveredHours, eventBlock, hourAtOffset, hourFromTime, placeTasks, slotPatch, weekDays, weekStartMonday } from './model.ts';

describe('workday model', () => {
  it('starts the week on Monday, including when today is Sunday', () => {
    assert.equal(weekStartMonday('2026-12-16'), '2026-12-14');
    assert.equal(weekStartMonday('2026-12-20'), '2026-12-14');
    assert.deepEqual(weekDays('2026-12-14'), [
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);
  });

  it('puts a timed task on the hour, an undated task in the backlog, and a dateless-time task on all-day', () => {
    const days = weekDays('2026-12-14');
    const placed = placeTasks(
      [
        { id: 'a', title: 'Gọi KOC', status: 'todo', due_date: '2026-12-16', due_time: '09:30' },
        { id: 'b', title: 'Báo cáo', status: 'todo', due_date: '2026-12-16', due_time: null },
        { id: 'c', title: 'Để đó', status: 'todo', due_date: null, due_time: null },
        { id: 'd', title: 'Xong', status: 'done', due_date: '2026-12-16', due_time: '10:00' },
        { id: 'e', title: 'Tuần sau', status: 'todo', due_date: '2026-12-28', due_time: '09:00' },
        { id: 'f', title: 'Khuya', status: 'todo', due_date: '2026-12-16', due_time: '22:00' },
      ],
      days,
    );
    assert.deepEqual(placed.cells.get('2026-12-16|9')?.map((t) => t.id), ['a']);
    assert.equal(hourFromTime('09:30'), 9);
    assert.equal(hourFromTime('22:00'), null);
    assert.deepEqual(placed.allDay.get('2026-12-16')?.map((t) => t.id), ['b', 'f']);
    assert.deepEqual(placed.backlog.map((t) => t.id), ['c', 'e']);
    const iso = placeTasks(
      [{ id: 'iso', title: 'Có giờ ISO', status: 'todo', due_date: '2026-12-16T05:00:00.000Z', due_time: '09:30' }],
      days,
    );
    assert.deepEqual(iso.cells.get('2026-12-16|9')?.map((t) => t.id), ['iso']);
  });

  it('keeps the minutes when a task moves to another hour, and spans an event until it ends', () => {
    assert.deepEqual(slotPatch({ day: '2026-12-16', hour: 14 }, '09:30'), { due_date: '2026-12-16', due_time: '14:30' });
    assert.deepEqual(slotPatch({ day: '2026-12-16', hour: 8 }), { due_date: '2026-12-16', due_time: '08:00' });
    assert.deepEqual(slotPatch({ day: '2026-12-16', hour: null }, '09:30'), { due_date: '2026-12-16', due_time: null });
    assert.deepEqual(slotPatch({ day: '', hour: null, clear: true }, '09:30'), { due_date: null, due_time: null });
    const block = eventBlock('09:30', '11:00');
    assert.ok(block);
    assert.equal(block.top, 1.5 * 52);
    assert.equal(block.height, 1.5 * 52);
    assert.equal(eventBlock('19:00', '20:00'), null);
    assert.equal(hourAtOffset(0), 8);
    assert.equal(hourAtOffset(52), 9);
    assert.equal(hourAtOffset(52 * 20), 17);
    assert.deepEqual(coveredHours('09:30', '11:00'), [9, 10]);
    assert.deepEqual(coveredHours('09:00', '10:00'), [9]);
    assert.deepEqual(coveredHours('07:30', '09:15'), [8, 9]);
  });
});
