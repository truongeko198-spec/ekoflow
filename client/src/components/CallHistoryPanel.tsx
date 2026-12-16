import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Video } from 'lucide-react';
import { api, formatDateShort, formatTimeShort, type CallHistoryItem, type CallUsage } from '../api';
import i18n from '../i18n';
import { CALL_MISSED_EVENT } from '../utils/callEvents';
import viCalls from '../locales/vi/calls.json';
import enCalls from '../locales/en/calls.json';
import zhCalls from '../locales/zh/calls.json';

const CALLS_NS = 'calls';
for (const [lng, bundle] of [
  ['vi', viCalls],
  ['en', enCalls],
  ['zh', zhCalls],
] as const) {
  if (!i18n.hasResourceBundle(lng, CALLS_NS)) i18n.addResourceBundle(lng, CALLS_NS, bundle, true, false);
}

const PAGE_SIZE = 15;

interface CallHistoryPanelProps {
  currentUserId: string;
  fallbackChannelId: string;
  onCallBack: (channelId: string, title: string, participantIds: string[]) => Promise<void>;
  onJoinCall: (huddleId: string) => Promise<void>;
}

function statusTone(item: CallHistoryItem): string {
  if (item.status === 'missed' || item.status === 'declined') return 'var(--danger, #DC2626)';
  if (item.status === 'answered') return 'var(--success, #059669)';
  return 'var(--text-muted)';
}

export const CallHistoryPanel: React.FC<CallHistoryPanelProps> = ({ currentUserId, fallbackChannelId, onCallBack, onJoinCall }) => {
  const { t } = useTranslation(CALLS_NS);
  const [items, setItems] = useState<CallHistoryItem[]>([]);
  const [missed, setMissed] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [usage, setUsage] = useState<CallUsage | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.getCallHistory({ limit: PAGE_SIZE });
      setItems(res.items);
      setMissed(res.missed_unseen);
      setHasMore(res.items.length >= PAGE_SIZE);
      setError(null);
    } catch {
      setError(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    api
      .getCallUsage()
      .then(setUsage)
      .catch(() => setUsage(null));
  }, [items.length]);

  useEffect(() => {
    void load();
    const onMissed = () => void load();
    window.addEventListener(CALL_MISSED_EVENT, onMissed);
    return () => window.removeEventListener(CALL_MISSED_EVENT, onMissed);
  }, [load]);

  const loadMore = async () => {
    const last = items[items.length - 1];
    if (!last) return;
    try {
      const res = await api.getCallHistory({ limit: PAGE_SIZE, before: last.created_at });
      setItems((prev) => [...prev, ...res.items.filter((n) => !prev.some((p) => p.id === n.id))]);
      setHasMore(res.items.length >= PAGE_SIZE);
    } catch {
      setError(t('loadFailed'));
    }
  };

  const markSeen = async () => {
    try {
      await api.markMissedCallsSeen();
      setMissed(0);
      setItems((prev) => prev.map((i) => (i.direction === 'incoming' && i.status === 'missed' ? { ...i, seen: true } : i)));
    } catch {
      setError(t('loadFailed'));
    }
  };

  const callBack = async (item: CallHistoryItem) => {
    const people = item.direction === 'incoming' ? (item.peer ? [item.peer] : []) : item.peers || [];
    const ids = people.map((p) => p.id).filter((id) => id && id !== currentUserId);
    if (!ids.length) return;
    setBusyId(item.id);
    try {
      await onCallBack(item.channel_id || fallbackChannelId, t('callBackTitle', { name: people[0]?.name || '' }), ids);
      if (missed > 0 && item.direction === 'incoming' && item.status === 'missed') await markSeen();
      void load();
    } finally {
      setBusyId(null);
    }
  };

  const describePeople = (item: CallHistoryItem) => {
    if (item.direction === 'incoming') return item.peer?.name || '';
    const peers = item.peers || [];
    if (peers.length <= 1) return peers[0]?.name || '';
    return t('withPeople', { name: peers[0].name, count: peers.length - 1 });
  };

  const statusLabel = (item: CallHistoryItem) => {
    if (item.direction === 'outgoing' && item.status === 'missed') return t('outgoingMissed');
    if (item.direction === 'outgoing' && item.status === 'declined') return t('outgoingDeclined');
    return t(`status.${item.status}`);
  };

  const icon = (item: CallHistoryItem) => {
    const cls = 'w-4 h-4 shrink-0';
    const style = { color: statusTone(item) };
    if (item.status === 'missed') return <PhoneMissed className={cls} style={style} />;
    if (item.status === 'declined') return <PhoneOff className={cls} style={style} />;
    return item.direction === 'incoming' ? <PhoneIncoming className={cls} style={style} /> : <PhoneOutgoing className={cls} style={style} />;
  };

  return (
    <section className="studio-card rounded-2xl p-4 space-y-3" data-testid="call-history-panel">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-extrabold flex items-center gap-2">
          <PhoneCall className="w-4 h-4 text-[var(--accent)]" /> {t('title')}
          {missed > 0 && (
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-bold text-white"
              style={{ background: 'var(--danger, #DC2626)' }}
              data-testid="call-history-missed-badge"
            >
              {t('missedBadge', { count: missed })}
            </span>
          )}
        </h2>
        {missed > 0 && (
          <button
            type="button"
            onClick={() => void markSeen()}
            className="text-[11px] font-semibold hover:underline cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            data-testid="call-history-mark-seen"
          >
            {t('markSeen')}
          </button>
        )}
      </div>

      {usage && (
        <div className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }} data-testid="call-usage-line">
          {usage.monthly_minutes == null
            ? t('usageUnlimited', { used: usage.used_minutes, people: usage.max_participants, minutes: usage.max_duration_minutes })
            : t('usage', {
                used: usage.used_minutes,
                total: usage.monthly_minutes,
                people: usage.max_participants,
                minutes: usage.max_duration_minutes,
              })}
          {usage.remaining_minutes != null && usage.monthly_minutes != null && usage.remaining_minutes <= usage.monthly_minutes * 0.1 && (
            <span className="ml-1 font-semibold" style={{ color: 'var(--danger, #DC2626)' }}>
              {t('usageLow', { left: usage.remaining_minutes })}
            </span>
          )}
        </div>
      )}

      {error && (
        <div className="text-[11px] font-semibold" style={{ color: 'var(--danger, #DC2626)' }} role="alert">
          {error}
        </div>
      )}

      {!loading && items.length === 0 ? (
        <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          {t('empty')}
        </div>
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => {
            const unseenMissed = item.direction === 'incoming' && item.status === 'missed' && !item.seen;
            return (
              <div
                key={item.id}
                data-testid={`call-history-item-${item.id}`}
                className="rounded-xl border px-3 py-2 flex items-center justify-between gap-3"
                style={{
                  borderColor: unseenMissed ? 'var(--danger, #DC2626)' : 'var(--border-hairline)',
                  background: 'var(--bg-surface-2)',
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {icon(item)}
                  <div className="min-w-0">
                    <div className={`text-xs truncate ${unseenMissed ? 'font-extrabold' : 'font-bold'}`}>{describePeople(item)}</div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                      <span>{item.direction === 'incoming' ? t('incoming') : t('outgoing')}</span>
                      <span>·</span>
                      <span style={{ color: statusTone(item) }}>{statusLabel(item)}</span>
                      <span>·</span>
                      <span>
                        {formatDateShort(item.created_at)} {formatTimeShort(item.created_at)}
                      </span>
                      {item.status === 'answered' && item.duration_text && <span>· {item.duration_text}</span>}
                    </div>
                  </div>
                </div>
                {item.call_active && item.status !== 'declined' ? (
                  <button
                    type="button"
                    onClick={() => void onJoinCall(item.huddle_id)}
                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold shrink-0 cursor-pointer flex items-center gap-1 text-white"
                    style={{ background: 'var(--accent)' }}
                    data-testid={`call-history-join-${item.id}`}
                  >
                    <Video className="w-3 h-3" /> {t('join')}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void callBack(item)}
                    className="px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer flex items-center gap-1 disabled:opacity-60"
                    style={{ borderColor: 'var(--border-hairline)' }}
                    data-testid={`call-history-callback-${item.id}`}
                  >
                    <PhoneCall className="w-3 h-3" /> {busyId === item.id ? t('calling') : t('callBack')}
                  </button>
                )}
              </div>
            );
          })}
          {hasMore && (
            <button
              type="button"
              onClick={() => void loadMore()}
              className="w-full py-1.5 text-[11px] font-semibold hover:underline cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('more')}
            </button>
          )}
        </div>
      )}
    </section>
  );
};

export default CallHistoryPanel;
