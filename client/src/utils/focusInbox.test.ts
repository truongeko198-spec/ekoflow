import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildFocusInbox, filterFocusItems, focusOpenTarget, groupFocusItems, triageFocusItems } from './focusInbox.ts';

const NOW = new Date('2026-12-16T04:00:00.000Z'); // 11:00 Vietnam, 16 Dec
const ME = 'u-me';

describe('buildFocusInbox', () => {
  it('ranks overdue, waiting approval, today, mention, then this week — and ignores other people', () => {
    const items = buildFocusInbox(
      {
        tasks: [
          { id: 'late', title: 'Báo cáo tuần', status: 'open', assignee_id: ME, due_at: '2026-12-15T10:00:00.000Z', priority: 'urgent' },
          { id: 'today', title: 'Gọi KOC', status: 'doing', assignee_id: ME, due_at: '2026-12-16T08:00:00.000Z' },
          { id: 'soon', title: 'Chốt lịch', status: 'open', assignee_id: ME, due_at: '2026-12-18T08:00:00.000Z' },
          { id: 'far', title: 'Quý sau', status: 'open', assignee_id: ME, due_at: '2027-01-20T08:00:00.000Z' },
          { id: 'done', title: 'Xong rồi', status: 'done', assignee_id: ME, due_at: '2026-12-14T08:00:00.000Z' },
          { id: 'other', title: 'Việc của người khác', status: 'open', assignee_id: 'u-other', due_at: '2026-12-14T08:00:00.000Z', priority: 'urgent' },
        ],
        approvals: [
          { id: 'leave', title: 'Nghỉ phép Hà', status: 'pending', waiting_user_id: ME, created_at: '2026-12-14T02:00:00.000Z' },
          { id: 'paid', title: 'Đã duyệt', status: 'approved', waiting_user_id: ME, created_at: '2026-12-10T02:00:00.000Z' },
        ],
        mentions: [
          { id: 'm1', title: '@ trong #koc', unread: true, created_at: '2026-12-16T03:00:00.000Z' },
          { id: 'm2', title: 'đã đọc', unread: false, created_at: '2026-12-16T03:00:00.000Z' },
        ],
      },
      { userId: ME, now: NOW },
    );
    assert.deepEqual(
      items.map((i) => i.source_id),
      ['late', 'leave', 'today', 'm1', 'soon', 'far'],
    );
    assert.equal(items[0].reason, 'overdue');
    assert.equal(items[1].reason, 'approval');
    assert.equal(items[5].reason, 'later');
    assert.ok(items[0].score > items[1].score);
    assert.deepEqual(
      triageFocusItems(items).map((item) => item.source_id),
      ['late', 'leave', 'today', 'm1', 'soon'],
    );
  });

  it('treats a UTC timestamp that is still yesterday in Vietnam as overdue', () => {
    const items = buildFocusInbox(
      {
        tasks: [
          { id: 'edge', title: 'Chốt đêm', status: 'open', assignee_id: ME, due_at: '2026-12-15T16:30:00.000Z' },
        ],
      },
      { userId: ME, now: NOW },
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].reason, 'overdue');
  });

  it('keeps a followed task and an undated task instead of dropping them', () => {
    const items = buildFocusInbox(
      {
        tasks: [
          { id: 'follow', title: 'Theo dõi', status: 'open', assignee_id: 'u-other', mine: true, due_at: '2026-12-16T08:00:00.000Z' },
          { id: 'none', title: 'Chưa hạn', status: 'open', assignee_id: ME, due_at: null },
          { id: 'stranger', title: 'Không phải của tôi', status: 'open', assignee_id: 'u-other', due_at: '2026-12-16T08:00:00.000Z' },
        ],
      },
      { userId: ME, now: NOW },
    );
    assert.deepEqual(items.map((item) => [item.source_id, item.reason]), [
      ['follow', 'due_today'],
      ['none', 'unscheduled'],
    ]);
  });

  it('opens the exact task, approval, or channel', () => {
    assert.deepEqual(focusOpenTarget({ kind: 'task', source_id: 't1' }), {
      target_tab: 'tasks',
      target_type: 'task',
      target_id: 't1',
    });
    assert.deepEqual(focusOpenTarget({ kind: 'approval', source_id: 'a1' }), {
      target_tab: 'approvals',
      target_type: 'approval',
      target_id: 'a1',
    });
    assert.deepEqual(focusOpenTarget({ kind: 'mention', source_id: 'ch1' }), {
      target_tab: 'chat',
      target_type: 'message',
      target_id: 'ch1',
      channel_id: 'ch1',
    });
  });

  it('filters one reason and leaves the full list on all', () => {
    const items = buildFocusInbox(
      {
        tasks: [
          { id: 'late', title: 'Báo cáo', status: 'open', assignee_id: ME, due_at: '2026-12-15T10:00:00.000Z' },
          { id: 'today', title: 'Gọi', status: 'open', assignee_id: ME, due_at: '2026-12-16T08:00:00.000Z' },
        ],
        approvals: [
          { id: 'leave', title: 'Nghỉ', status: 'pending', waiting_user_id: ME, created_at: '2026-12-14T02:00:00.000Z' },
        ],
      },
      { userId: ME, now: NOW },
    );
    assert.deepEqual(filterFocusItems(items, 'all').map((i) => i.source_id), ['late', 'leave', 'today']);
    assert.deepEqual(filterFocusItems(items, 'approval').map((i) => i.source_id), ['leave']);
    assert.deepEqual(filterFocusItems(items, 'mention'), []);
    assert.deepEqual(
      groupFocusItems(items).map((group) => group.reason),
      ['overdue', 'approval', 'due_today'],
    );
  });
});
