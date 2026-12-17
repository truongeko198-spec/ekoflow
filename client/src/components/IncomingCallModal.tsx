import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { PhoneIncoming, PhoneOff, Video, X } from 'lucide-react';
import type { IncomingCallPayload } from '../types';
import { startCallRingtone, stopCallRingtone } from '../utils/notificationEngine';

interface IncomingCallModalProps {
  call: IncomingCallPayload | null;
  soundEnabled?: boolean;
  onAccept: (call: IncomingCallPayload) => void;
  onDecline: (call: IncomingCallPayload) => void;
  onTimeoutDismiss: (huddleId: string) => void;
}

export const IncomingCallModal: React.FC<IncomingCallModalProps> = ({
  call,
  soundEnabled = true,
  onAccept,
  onDecline,
  onTimeoutDismiss,
}) => {
  const { t } = useTranslation('calls');
  useEffect(() => {
    if (!call) {
      stopCallRingtone();
      return;
    }
    if (soundEnabled) {
      startCallRingtone();
    }
    const timer = window.setTimeout(() => {
      stopCallRingtone();
      onTimeoutDismiss(call.huddle_id);
    }, 45000);

    return () => {
      clearTimeout(timer);
      stopCallRingtone();
    };
  }, [call?.huddle_id, soundEnabled]);

  if (!call) return null;

  return (
    <div
      data-testid="incoming-call-modal"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-[#0B1F5C]/55 backdrop-blur-xs"
    >
      <div
        className="w-full max-w-sm rounded-[10px] border shadow-2xl overflow-hidden text-white"
        style={{ background: 'linear-gradient(160deg, #0B1F5C 0%, #091638 100%)', borderColor: 'rgba(219, 231, 255, 0.22)' }}
      >
        <div className="px-4 py-3 flex items-center justify-between border-b border-white/10">
          <div className="flex items-center gap-2 text-xs font-bold text-[#80A8FF]">
            <PhoneIncoming className="w-4 h-4 animate-pulse" />
            <span>{t('incomingCall.header')}</span>
          </div>
          <button
            type="button"
            onClick={() => onDecline(call)}
            aria-label={t('incomingCall.dismissLabel')}
            className="p-1 rounded-[6px] hover:bg-white/10 text-white/75 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-7 flex flex-col items-center text-center space-y-3">
          <div className="relative">
            <div className="absolute -inset-2 rounded-full bg-[#407DFF]/30 animate-ping" />
            <div
              className="relative w-16 h-16 rounded-full flex items-center justify-center text-lg font-extrabold text-white border-2 border-white/30 shadow-lg"
              style={{ background: call.caller_color || '#0052FF' }}
            >
              {call.caller_initials || 'ET'}
            </div>
          </div>

          <div className="space-y-1 pt-1">
            <div className="text-base font-extrabold tracking-tight text-[#F5F8FE]">{call.caller_name}</div>
            <div className="text-xs font-medium text-[#C5D4F0]">{call.title}</div>
            {call.meeting_code && (
              <div className="inline-block px-2 py-0.5 rounded-[4px] bg-white/10 text-[11px] font-num tabular-nums text-[#B2CBFF]">
                {t('incomingCall.roomCode', { code: call.meeting_code })}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 pb-5 grid grid-cols-2 gap-3">
          <button
            type="button"
            data-testid="incoming-call-decline"
            onClick={() => {
              stopCallRingtone();
              onDecline(call);
            }}
            className="h-10 rounded-[6px] bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition shadow-sm"
          >
            <PhoneOff className="w-4 h-4" />
            <span>{t('incomingCall.decline')}</span>
          </button>
          <button
            type="button"
            data-testid="incoming-call-accept"
            onClick={() => {
              stopCallRingtone();
              onAccept(call);
            }}
            className="h-10 rounded-[6px] bg-[#0F9D76] hover:bg-[#0D8766] text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition shadow-sm"
          >
            <Video className="w-4 h-4" />
            <span>{t('incomingCall.accept')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
