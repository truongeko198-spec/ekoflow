export interface MentionCandidate {
  id: string;
  sender_id: string;
  created_at: string;
  mentions?: string[];
  thread_root_id?: string | null;
  recalled?: boolean;
}

/**
 * Messages that mention me and arrived after I last read the chat but before I opened it,
 * oldest first, without the ones I already jumped to.
 */
export function unreadMentionIds(
  messages: MentionCandidate[],
  opts: { selfId: string; since: string | null | undefined; until: string | null | undefined; visited?: string[] },
): string[] {
  const { selfId, since, until } = opts;
  if (!since || !until || !selfId) return [];
  const visited = new Set(opts.visited || []);
  return messages
    .filter(
      (m) =>
        !m.thread_root_id &&
        !m.recalled &&
        m.sender_id !== selfId &&
        m.created_at > since &&
        m.created_at <= until &&
        (m.mentions || []).some((id) => id === selfId || id === 'all' || id === 'here'),
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((m) => m.id)
    .filter((id) => !visited.has(id));
}
