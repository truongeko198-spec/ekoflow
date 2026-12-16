/**
 * Telegram-style conversation order: pinned chats stay on top,
 * then the most recent message. Missing timestamps sink to the bottom.
 * Client-side only so a live message can move a row without a refetch.
 */
export type ChatListRow = {
  id: string;
  name?: string;
  pinned_chat?: boolean;
  last_message_at?: string | null;
};

export function sortChatChannels<T extends ChatListRow>(channels: T[]): T[] {
  return [...channels].sort((a, b) => {
    const pin = Number(Boolean(b.pinned_chat)) - Number(Boolean(a.pinned_chat));
    if (pin !== 0) return pin;
    const at = a.last_message_at || '';
    const bt = b.last_message_at || '';
    if (at !== bt) return at < bt ? 1 : -1;
    const name = (a.name || '').localeCompare(b.name || '', 'vi');
    if (name !== 0) return name;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
