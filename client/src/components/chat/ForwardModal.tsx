import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Forward, Check } from 'lucide-react';
import { api } from '../../api';
import type { Channel, ChatMessage } from '../../types';

interface ForwardModalProps {
  message: ChatMessage | null;
  channels: Channel[];
  onClose: () => void;
  onForwarded: (count: number) => void;
}

export const ForwardModal: React.FC<ForwardModalProps> = ({ message, channels, onClose, onForwarded }) => {
  const { t } = useTranslation('chatExtra');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  if (!message) return null;

  async function handleSubmit() {
    if (!message || selected.length === 0) return;
    setBusy(true);
    try {
      await api.forwardMessage(message.id, selected);
      onForwarded(selected.length);
      setSelected([]);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/55" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-md rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Forward className="w-4 h-4 text-[#0052FF]" /> {t('forward.title')}
          </div>
          <button onClick={onClose} aria-label={t('forward.closeAria')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-2.5 rounded-lg text-xs border truncate" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
          {message.content || t('forward.attachmentFallback')}
        </div>

        <div className="max-h-56 overflow-y-auto space-y-1">
          {channels
            .filter((c) => c.id !== message.channel_id)
            .map((ch) => {
              const picked = selected.includes(ch.id);
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setSelected((p) => (picked ? p.filter((x) => x !== ch.id) : [...p, ch.id]))}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-xs cursor-pointer ${
                    picked ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                      picked ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {picked && <Check className="w-3 h-3" />}
                  </span>
                  <span className="font-semibold truncate">{ch.name}</span>
                </button>
              );
            })}
        </div>

        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">
            {t('forward.cancel')}
          </button>
          <button
            disabled={busy || selected.length === 0}
            onClick={handleSubmit}
            data-testid="confirm-forward-btn"
            className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs disabled:opacity-45 cursor-pointer"
          >
            {t('forward.submitCount', { count: selected.length })}
          </button>
        </div>
      </div>
    </div>
  );
};
