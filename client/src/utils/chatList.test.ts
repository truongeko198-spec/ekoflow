import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sortChatChannels } from './chatList.ts';

describe('sortChatChannels', () => {
  it('keeps pinned chats above newer unpinned ones', () => {
    const sorted = sortChatChannels([
      { id: 'new', name: 'Mới', last_message_at: '2026-12-16T10:00:00.000Z' },
      { id: 'pin-old', name: 'Ghim', pinned_chat: true, last_message_at: '2026-12-01T10:00:00.000Z' },
      { id: 'mid', name: 'Giữa', last_message_at: '2026-12-10T10:00:00.000Z' },
    ]);
    assert.deepEqual(sorted.map((c) => c.id), ['pin-old', 'new', 'mid']);
  });

  it('orders unpinned chats by newest message and sinks empty timestamps', () => {
    const sorted = sortChatChannels([
      { id: 'none', name: 'Trống' },
      { id: 'old', name: 'Cũ', last_message_at: '2026-12-01T00:00:00.000Z' },
      { id: 'new', name: 'Mới', last_message_at: '2026-12-16T00:00:00.000Z' },
    ]);
    assert.deepEqual(sorted.map((c) => c.id), ['new', 'old', 'none']);
  });

  it('breaks ties by Vietnamese name, then id', () => {
    const sorted = sortChatChannels([
      { id: 'b', name: 'Beta', pinned_chat: true, last_message_at: '2026-12-16T00:00:00.000Z' },
      { id: 'a', name: 'An', pinned_chat: true, last_message_at: '2026-12-16T00:00:00.000Z' },
    ]);
    assert.deepEqual(sorted.map((c) => c.id), ['a', 'b']);
  });
});
