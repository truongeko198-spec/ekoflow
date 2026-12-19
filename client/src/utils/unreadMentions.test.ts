import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unreadMentionIds } from './unreadMentions.ts';

const base = { sender_id: 'u-b', mentions: ['u-me'] };
const msgs = [
  { ...base, id: 'old', created_at: '2026-12-19T08:00:00.000Z' },
  { ...base, id: 'm2', created_at: '2026-12-19T10:00:00.000Z' },
  { ...base, id: 'm1', created_at: '2026-12-19T09:30:00.000Z' },
  { ...base, id: 'all', created_at: '2026-12-19T09:40:00.000Z', mentions: ['all'] },
  { ...base, id: 'other', created_at: '2026-12-19T09:45:00.000Z', mentions: ['u-x'] },
  { ...base, id: 'mine', created_at: '2026-12-19T09:50:00.000Z', sender_id: 'u-me' },
  { ...base, id: 'thread', created_at: '2026-12-19T09:55:00.000Z', thread_root_id: 'm1' },
  { ...base, id: 'later', created_at: '2026-12-19T12:00:00.000Z' },
];
const opts = { selfId: 'u-me', since: '2026-12-19T09:00:00.000Z', until: '2026-12-19T11:00:00.000Z' };

describe('unreadMentionIds', () => {
  it('lists unread mentions between last read and opening, oldest first', () => {
    assert.deepEqual(unreadMentionIds(msgs, opts), ['m1', 'all', 'm2']);
  });

  it('skips the ones already visited', () => {
    assert.deepEqual(unreadMentionIds(msgs, { ...opts, visited: ['m1'] }), ['all', 'm2']);
  });

  it('shows nothing without a last-read time', () => {
    assert.deepEqual(unreadMentionIds(msgs, { ...opts, since: null }), []);
  });
});
