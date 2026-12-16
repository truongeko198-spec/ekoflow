import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildChatTimeline, decorateChatStream } from './chatTimeline.ts';

const NOW = new Date('2026-12-16T04:00:00.000Z'); // 11:00 in Vietnam

describe('buildChatTimeline', () => {
  it('labels today and yesterday in Vietnam time, not UTC', () => {
    const rows = buildChatTimeline(
      [
        { id: 'a', sender_id: 'u1', created_at: '2026-12-15T17:30:00.000Z' }, // 00:30 Dec 16 VN
        { id: 'b', sender_id: 'u2', created_at: '2026-12-15T16:30:00.000Z' }, // 23:30 Dec 15 VN
      ],
      { now: NOW, locale: 'vi' },
    );
    const dates = rows.filter((r) => r.kind === 'date');
    assert.deepEqual(
      dates.map((d) => (d.kind === 'date' ? d.label : '')),
      ['Hôm qua', 'Hôm nay'],
    );
  });

  it('clusters the same author within 5 minutes and breaks on a new day or another person', () => {
    const rows = buildChatTimeline(
      [
        { id: 'a', sender_id: 'u1', created_at: '2026-12-16T02:00:00.000Z' },
        { id: 'b', sender_id: 'u1', created_at: '2026-12-16T02:04:00.000Z' },
        { id: 'c', sender_id: 'u2', created_at: '2026-12-16T02:05:00.000Z' },
        { id: 'd', sender_id: 'u1', created_at: '2026-12-16T02:20:00.000Z' },
      ],
      { now: NOW, locale: 'en' },
    );
    const messages = rows.filter((r) => r.kind === 'message');
    assert.deepEqual(
      messages.map((m) => (m.kind === 'message' ? [m.message.id, m.cluster, m.showAvatar] : [])),
      [
        ['a', 'start', true],
        ['b', 'end', false],
        ['c', 'single', true],
        ['d', 'single', true],
      ],
    );
  });

  it('puts a single unread seam before the first message after lastReadAt', () => {
    const rows = buildChatTimeline(
      [
        { id: 'old', sender_id: 'u1', created_at: '2026-12-16T01:00:00.000Z' },
        { id: 'new1', sender_id: 'u2', created_at: '2026-12-16T03:00:00.000Z' },
        { id: 'new2', sender_id: 'u2', created_at: '2026-12-16T03:01:00.000Z' },
      ],
      { now: NOW, lastReadAt: '2026-12-16T02:00:00.000Z' },
    );
    const kinds = rows.map((r) => (r.kind === 'message' ? r.message.id : r.kind));
    assert.deepEqual(kinds, ['date', 'old', 'unread', 'new1', 'new2']);
    const clustered = rows.filter((r) => r.kind === 'message' && (r.message.id === 'new1' || r.message.id === 'new2'));
    assert.equal(clustered[0] && clustered[0].kind === 'message' && clustered[0].cluster, 'start');
    assert.equal(clustered[1] && clustered[1].kind === 'message' && clustered[1].showAvatar, false);
  });

  it('does not cluster a reply onto the previous bubble, and marks the unread seam from a count', () => {
    const decor = decorateChatStream(
      [
        { id: 'a', sender_id: 'u1', created_at: '2026-12-16T02:00:00.000Z' },
        { id: 'b', sender_id: 'u1', created_at: '2026-12-16T02:01:00.000Z', breakBefore: true },
        { id: 'c', sender_id: 'me', created_at: '2026-12-16T02:02:00.000Z' },
        { id: 'd', sender_id: 'u2', created_at: '2026-12-16T02:03:00.000Z' },
      ],
      { now: NOW, locale: 'vi', unreadCount: 1, selfId: 'me' },
    );
    assert.equal(decor.get('a')?.showAvatar, true);
    assert.equal(decor.get('b')?.showAvatar, true);
    assert.equal(decor.get('d')?.unreadBefore, true);
    assert.equal(decor.get('c')?.unreadBefore, false);
    assert.equal(decor.get('a')?.dateLabel, 'Hôm nay');
  });

  it('does not spend an unread count on a system row', () => {
    const decor = decorateChatStream(
      [
        { id: 'a', sender_id: 'u1', created_at: '2026-12-16T02:00:00.000Z' },
        { id: 'sys', sender_id: 'bot', created_at: '2026-12-16T02:04:00.000Z', countsAsUnread: false },
        { id: 'd', sender_id: 'u2', created_at: '2026-12-16T02:05:00.000Z' },
      ],
      { now: NOW, locale: 'vi', unreadCount: 1, selfId: 'me' },
    );
    assert.equal(decor.get('d')?.unreadBefore, true);
    assert.equal(decor.get('sys')?.unreadBefore, false);
    assert.equal(decor.get('a')?.unreadBefore, false);
  });

  it('places the seam from the read cursor, not by counting backwards', () => {
    const decor = decorateChatStream(
      [
        { id: 'old', sender_id: 'u1', created_at: '2026-12-16T02:00:00.000Z' },
        { id: 'sys', sender_id: 'bot', created_at: '2026-12-16T02:20:00.000Z', countsAsUnread: false },
        { id: 'new', sender_id: 'u2', created_at: '2026-12-16T02:30:00.000Z' },
      ],
      { now: NOW, lastReadAt: '2026-12-16T02:10:00.000Z', unreadCount: 5, selfId: 'me' },
    );
    assert.equal(decor.get('old')?.unreadBefore, false);
    assert.equal(decor.get('sys')?.unreadBefore, true);
    assert.equal(decor.get('new')?.unreadBefore, false);
  });

  it('keeps the seam from a frozen cursor after the badge has been cleared', () => {
    const decor = decorateChatStream(
      [
        { id: 'old', sender_id: 'u1', created_at: '2026-12-16T02:00:00.000Z' },
        { id: 'new', sender_id: 'u2', created_at: '2026-12-16T02:30:00.000Z' },
      ],
      { now: NOW, lastReadAt: '2026-12-16T02:10:00.000Z', unreadCount: 0, selfId: 'me' },
    );
    assert.equal(decor.get('new')?.unreadBefore, true);
    assert.equal(decor.get('old')?.unreadBefore, false);
  });
});
