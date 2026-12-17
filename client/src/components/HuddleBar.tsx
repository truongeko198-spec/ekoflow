import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'motion/react';
import { Mic, MicOff, Video, VideoOff, MonitorUp, PhoneOff, Headphones, Maximize2 } from 'lucide-react';
import { EKO_SPRING } from './ui';
import type { HuddleItem, User } from '../types';

interface HuddleBarProps {
  huddle: HuddleItem | null;
  currentUserId: string;
  getUser: (id: string) => User | null;
  hidden?: boolean;
  onExpand?: () => void;
  onJoin: (id: string) => void;
  onEnd: (id: string, durationText: string) => void;
}

export const HuddleBar: React.FC<HuddleBarProps> = ({
  huddle,
  currentUserId,
  getUser,
  hidden = false,
  onExpand,
  onJoin,
  onEnd,
}) => {
  const { t } = useTranslation('calls');
  const [muted, setMuted] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!huddle?.active) return;
    const calc = () => Math.max(0, Math.floor((Date.now() - new Date(huddle.started_at).getTime()) / 1000));
    setElapsedSec(calc());
    const id = window.setInterval(() => setElapsedSec(calc()), 1000);
    return () => clearInterval(id);
  }, [huddle?.id, huddle?.active, huddle?.started_at]);

  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const secs = String(elapsedSec % 60).padStart(2, '0');
  const durationText = `${mins}:${secs}`;
  const isVisible = Boolean(huddle && huddle.active && !hidden);
  const joined = huddle ? huddle.participants.includes(currentUserId) : false;

  return (
    <AnimatePresence>
      {isVisible && huddle && (
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={EKO_SPRING}
          className="fixed bottom-16 md:bottom-4 left-1/2 -translate-x-1/2 z-50 px-3 w-full max-w-xl"
        >
          <div className="bg-[#0B1F5C] text-white border border-white/15 rounded-full px-4 py-2.5 flex items-center justify-between gap-3 shadow-xl">
        <div
          onClick={() => onExpand?.()}
          className="flex items-center gap-3 min-w-0 cursor-pointer hover:opacity-90"
          title={t('huddle.expandRoomTitle')}
        >
          <div className="w-9 h-9 rounded-full bg-[#12A594]/25 border border-[#29D3B7]/50 flex items-center justify-center shrink-0">
            <Headphones className="w-4 h-4 text-[#29D3B7]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold truncate text-white">{huddle.title}</span>
              <span className="text-[11px] font-num px-1.5 py-0.5 rounded-full bg-white/15 text-[#29D3B7]">
                {durationText}
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5">
              <div className="flex items-end gap-0.5 h-2.5">
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className="w-0.5 rounded-full bg-[#29D3B7] eq-bar"
                    style={{ height: '100%', animationDelay: `${i * 0.14}s` }}
                  />
                ))}
              </div>
              <span className="text-[11px] text-white/75">
                {t('huddle.participantsJoined', { count: huddle.participants.length })}
              </span>
              <div className="flex -space-x-1.5 ml-1">
                {huddle.participants.slice(0, 4).map((uid) => {
                  const u = getUser(uid);
                  return (
                    <span
                      key={uid}
                      className="w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold text-white border border-[#0B1F5C]"
                      style={{ background: u?.avatar_color || '#0052FF' }}
                      title={u?.name}
                    >
                      {u?.avatar_initials || 'U'}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onExpand && (
            <button
              type="button"
              data-testid="huddle-expand-btn"
              onClick={onExpand}
              className="p-2 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer transition"
              title={t('huddle.openRoom')}
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          )}
          {!joined && (
            <button
              onClick={() => onJoin(huddle.id)}
              className="px-3 py-1.5 rounded-full bg-[#12A594] text-white text-xs font-bold cursor-pointer hover:opacity-90"
            >
              {t('huddle.join')}
            </button>
          )}
          <button
            onClick={() => setMuted((v) => !v)}
            className={`p-2 rounded-full cursor-pointer transition ${
              muted ? 'bg-[#E5484D] text-white' : 'bg-white/15 text-white hover:bg-white/25'
            }`}
            title={muted ? t('huddle.unmuteMic') : t('huddle.muteMic')}
          >
            {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setCamOn((v) => !v)}
            className={`p-2 rounded-full cursor-pointer transition ${
              camOn ? 'bg-[#0052FF] text-white' : 'bg-white/15 text-white hover:bg-white/25'
            }`}
            title={t('huddle.camera')}
          >
            {camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setScreenOn((v) => !v)}
            className={`hidden sm:flex p-2 rounded-full cursor-pointer transition ${
              screenOn ? 'bg-[#FF6B2C] text-white' : 'bg-white/15 text-white hover:bg-white/25'
            }`}
            title={t('huddle.shareScreen')}
          >
            <MonitorUp className="w-4 h-4" />
          </button>
          <button
            onClick={() => onEnd(huddle.id, durationText)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#E5484D] text-white text-xs font-bold cursor-pointer hover:opacity-90"
            title={t('huddle.endAndSendMinutes')}
          >
            <PhoneOff className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span className="hidden sm:inline">{t('huddle.end')}</span>
          </button>
        </div>
      </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
