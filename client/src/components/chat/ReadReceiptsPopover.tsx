import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, CheckCheck, Clock } from 'lucide-react';
import { api, formatTimeShort } from '../../api';
import type { MessageReadsResult } from '../../types';

interface ReadReceiptsPopoverProps {
  messageId: string | null;
  onClose: () => void;
}

export const ReadReceiptsPopover: React.FC<ReadReceiptsPopoverProps> = ({ messageId, onClose }) => {
  const { t } = useTranslation('chatExtra');
  const [data, setData] = useState<MessageReadsResult | null>(null);

  useEffect(() => {
    if (!messageId) return;
    api.getMessageReads(messageId).then(setData).catch(() => setData(null));
  }, [messageId]);

  if (!messageId) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-md rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold">{t('readReceipts.title')}</div>
          <button onClick={onClose} aria-label={t('readReceipts.closeAria')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!data ? (
          <div className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
            {t('readReceipts.loading')}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 text-[11px] font-bold text-[#0E9F6E]">
                <CheckCheck className="w-3.5 h-3.5" /> {t('readReceipts.readCount', { count: data.read_users.length })}
              </div>
              <div className="space-y-1 max-h-52 overflow-y-auto">
                {data.read_users.map((u) => (
                  <div key={u.id} className="studio-card rounded-lg p-2 flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full text-[9px] font-bold text-white flex items-center justify-center shrink-0" style={{ background: u.avatar_color }}>
                      {u.avatar_initials}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-semibold truncate">{u.name}</div>
                      <div className="text-[9px] font-num" style={{ color: 'var(--text-muted)' }}>
                        {formatTimeShort(u.read_at)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1 text-[11px] font-bold" style={{ color: 'var(--text-muted)' }}>
                <Clock className="w-3.5 h-3.5" /> {t('readReceipts.unreadCount', { count: data.unread_users.length })}
              </div>
              <div className="space-y-1 max-h-52 overflow-y-auto">
                {data.unread_users.map((u) => (
                  <div key={u.id} className="studio-card rounded-lg p-2 flex items-center gap-2 opacity-75">
                    <span className="w-5 h-5 rounded-full text-[9px] font-bold text-white flex items-center justify-center shrink-0" style={{ background: u.avatar_color }}>
                      {u.avatar_initials}
                    </span>
                    <div className="text-[11px] font-semibold truncate">{u.name}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
