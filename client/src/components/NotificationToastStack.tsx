import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckSquare,
  Mail,
  MessageSquare,
  PhoneIncoming,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { NotificationItem } from '../types';

interface NotificationToastStackProps {
  toasts: NotificationItem[];
  onOpen: (n: NotificationItem) => void;
  onDismiss: (id: string) => void;
}

function getToastMeta(type: string) {
  switch (type) {
    case 'chat':
    case 'mention':
      return { icon: MessageSquare, accent: '#0052FF', badgeKey: 'toast.badges.chat' as const };
    case 'task_overdue':
      return { icon: AlertTriangle, accent: '#DC2626', badgeKey: 'toast.badges.taskOverdue' as const };
    case 'task':
    case 'task_due_soon':
      return { icon: CheckSquare, accent: '#0F9D76', badgeKey: 'toast.badges.task' as const };
    case 'call':
      return { icon: PhoneIncoming, accent: '#0052FF', badgeKey: 'toast.badges.call' as const };
    case 'mail':
      return { icon: Mail, accent: '#0345D6', badgeKey: 'toast.badges.mail' as const };
    case 'calendar':
      return { icon: CalendarClock, accent: '#C97A16', badgeKey: 'toast.badges.calendar' as const };
    case 'approval':
      return { icon: CheckSquare, accent: '#0052FF', badgeKey: 'toast.badges.approval' as const };
    case 'security':
      return { icon: ShieldAlert, accent: '#DC2626', badgeKey: 'toast.badges.security' as const };
    default:
      return { icon: Bell, accent: '#0052FF', badgeKey: 'toast.badges.default' as const };
  }
}

export const NotificationToastStack: React.FC<NotificationToastStackProps> = ({
  toasts,
  onOpen,
  onDismiss,
}) => {
  const { t } = useTranslation('shell');
  if (!toasts.length) return null;

  return (
    <div
      data-testid="notification-toast-stack"
      className="fixed top-3 right-3 z-[88] w-[calc(100vw-24px)] max-w-[340px] flex flex-col gap-2 pointer-events-none"
    >
      {toasts.map((item) => {
        const meta = getToastMeta(item.type);
        const Icon = meta.icon;
        return (
          <div
            key={item.id}
            data-testid={`notif-toast-${item.id}`}
            onClick={() => onOpen(item)}
            className="pointer-events-auto studio-popover rounded-[8px] p-3 flex items-start gap-2.5 cursor-pointer shadow-xl border"
            style={{
              borderColor: item.urgent ? 'var(--danger)' : 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <div
              className="w-8 h-8 rounded-[6px] shrink-0 flex items-center justify-center text-white mt-0.5"
              style={{ background: meta.accent }}
            >
              <Icon className="w-4 h-4" strokeWidth={1.9} />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color: meta.accent }}>
                  {t(meta.badgeKey)}
                </span>
              </div>
              <div className="text-xs font-bold leading-snug truncate" style={{ color: 'var(--text-primary)' }}>
                {item.title}
              </div>
              {item.body && (
                <div className="text-[11px] line-clamp-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {item.body}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss(item.id);
              }}
              aria-label={t('toast.dismiss')}
              className="p-1 rounded-[4px] hover:bg-[var(--bg-surface-hover)] shrink-0 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
