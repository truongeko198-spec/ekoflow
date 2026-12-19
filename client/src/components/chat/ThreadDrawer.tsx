import React, { useEffect, useState } from 'react';
import { X, Send, MessageSquare, Bell, BellOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, formatTimeShort } from '../../api';
import type { ChatMessage, User } from '../../types';

interface ThreadDrawerProps {
  rootMessageId: string | null;
  onClose: () => void;
  getUser: (id: string | null | undefined) => User | null;
  onReplySent: () => void;
  onThreadRead?: (channelId: string, rootId: string) => void;
  onShowNotice?: (msg: string) => void;
}

export const ThreadDrawer: React.FC<ThreadDrawerProps> = ({
  rootMessageId,
  onClose,
  getUser,
  onReplySent,
  onThreadRead,
  onShowNotice,
}) => {
  const [root, setRoot] = useState<ChatMessage | null>(null);
  const [replies, setReplies] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [following, setFollowing] = useState<boolean | null>(null);
  const { t } = useTranslation('chat');

  async function loadThread(id: string) {
    setLoading(true);
    try {
      const res = await api.getThread(id);
      setRoot(res.root);
      setReplies(res.replies || []);
      setFollowing(typeof res.following === 'boolean' ? res.following : null);
      try {
        await api.markThreadRead(id);
        if (res.root?.channel_id) {
          onThreadRead?.(res.root.channel_id, id);
        }
      } catch (err) {
        onShowNotice?.(err instanceof Error ? err.message : 'Không thể cập nhật trạng thái đã đọc luồng');
      }
    } catch (err) {
      onShowNotice?.(err instanceof Error ? err.message : 'Không thể tải luồng phản hồi');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (rootMessageId) loadThread(rootMessageId);
    else {
      setRoot(null);
      setReplies([]);
    }
  }, [rootMessageId]);

  if (!rootMessageId) return null;

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || !root) return;
    const text = draft.trim();
    setDraft('');
    try {
      await api.sendMessage(root.channel_id, {
        content: text,
        thread_root_id: root.id,
      });
      await loadThread(root.id);
      onReplySent();
    } catch (err) {
      setDraft(text);
      onShowNotice?.(err instanceof Error ? err.message : 'Không thể gửi phản hồi trong luồng');
    }
  }

  const rootSender = getUser(root?.sender_id);

  return (
    <aside className="fixed inset-y-0 right-0 z-50 md:z-auto w-full sm:w-92 md:static md:w-88 shrink-0 border-l studio-sidebar flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-[#0052FF]" />
          <span className="text-xs font-extrabold uppercase tracking-wider">Luồng phản hồi (Thread)</span>
        </div>
        <div className="flex items-center gap-1">
          {following !== null && root && (
            <button
              type="button"
              data-testid="thread-follow-btn"
              aria-pressed={following}
              onClick={async () => {
                const next = !following;
                setFollowing(next);
                try {
                  await api.setThreadFollow(root.id, next);
                  onShowNotice?.(next ? t('topics.followOn') : t('topics.followOff'));
                } catch (err) {
                  setFollowing(!next);
                  onShowNotice?.(err instanceof Error ? err.message : t('topics.followFailed'));
                }
              }}
              title={following ? t('topics.unfollow') : t('topics.follow')}
              className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {following ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5 text-[#0052FF]" />}
              {following ? t('topics.unfollow') : t('topics.follow')}
            </button>
          )}
          <button onClick={onClose} aria-label="Đóng Thread" data-testid="close-thread-drawer" className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {loading && !root ? (
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Đang tải luồng thảo luận...
          </div>
        ) : (
          root && (
            <>
              {/* Root Message */}
              <div className="studio-card rounded-lg p-3 space-y-1.5 border-l-4 border-l-[#0052FF]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">{rootSender?.name}</span>
                  <span className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                    {formatTimeShort(root.created_at)}
                  </span>
                </div>
                <div className="text-xs leading-relaxed whitespace-pre-wrap">{root.content}</div>
              </div>

              <div className="text-[10px] font-bold uppercase tracking-wider pt-1" style={{ color: 'var(--text-muted)' }}>
                {replies.length} phản hồi trong luồng
              </div>

              <div className="space-y-2.5">
                {replies.map((r) => {
                  const s = getUser(r.sender_id);
                  return (
                    <div key={r.id} className="flex gap-2.5">
                      <div
                        className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                        style={{ background: s?.avatar_color || '#0052FF' }}
                      >
                        {s?.avatar_initials || 'U'}
                      </div>
                      <div className="min-w-0 flex-1 studio-card rounded-lg p-2.5">
                        <div className="flex items-center justify-between gap-2 mb-0.5">
                          <span className="text-[11px] font-bold">{s?.name}</span>
                          <span className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                            {formatTimeShort(r.created_at)}
                          </span>
                        </div>
                        <div className="text-xs whitespace-pre-wrap">{r.content}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )
        )}
      </div>

      <form onSubmit={handleSendReply} className="p-3 border-t flex gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          data-testid="thread-input"
          placeholder="Trả lời trong luồng..."
          className="studio-input flex-1 rounded-lg px-3 py-2 text-xs"
        />
        <button type="submit" data-testid="thread-send-btn" className="studio-btn-primary rounded-lg px-3 py-2 cursor-pointer">
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </aside>
  );
};
