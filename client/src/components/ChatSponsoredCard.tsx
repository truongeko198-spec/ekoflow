import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ShieldCheck, X } from 'lucide-react';
import { api } from '../api';
import type { ChatAdItem } from '../types';

const DISMISS_MS = 72 * 3600 * 1000; // Hide for 3 days max

interface ChatSponsoredCardProps {
  orgId: string;
  onAction?: (ad: ChatAdItem) => void;
}

function getHiddenUntil(orgId: string): number {
  try {
    const raw = localStorage.getItem(`ekoflow_chat_ad_hidden_until_${orgId || 'org-ekotech'}`);
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

export const ChatSponsoredCard: React.FC<ChatSponsoredCardProps> = ({ orgId, onAction }) => {
  const { t } = useTranslation('social');
  const [ads, setAds] = useState<ChatAdItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [hiddenUntil, setHiddenUntil] = useState<number>(() => getHiddenUntil(orgId));
  const [justHiddenNote, setJustHiddenNote] = useState(false);

  // Horizontal swipe gesture state
  const startXRef = useRef<number | null>(null);
  const [dragX, setDragX] = useState(0);
  const draggingRef = useRef(false);

  useEffect(() => {
    setHiddenUntil(getHiddenUntil(orgId));
    let cancelled = false;
    api
      .getChatAds()
      .then((res) => {
        if (cancelled) return;
        setAds(Array.isArray(res?.ads) ? res.ads : []);
        setIdx(0);
      })
      .catch(() => {
        if (!cancelled) setAds([]);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const now = Date.now();
  const isDismissed = hiddenUntil > now;

  function dismissFor3Days() {
    const until = Date.now() + DISMISS_MS;
    try {
      localStorage.setItem(`ekoflow_chat_ad_hidden_until_${orgId || 'org-ekotech'}`, String(until));
    } catch {}
    setHiddenUntil(until);
    setJustHiddenNote(true);
    window.setTimeout(() => setJustHiddenNote(false), 2600);
  }

  if (justHiddenNote) {
    return (
      <div
        data-testid="chat-ad-dismissed-toast"
        className="mx-0.5 my-1 px-3 py-2 rounded-xl border text-[11px] flex items-center justify-between"
        style={{
          borderColor: 'var(--border-subtle)',
          background: 'var(--bg-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <span>{t('sponsoredCard.dismissedToast')}</span>
      </div>
    );
  }

  if (isDismissed || ads.length === 0) return null;

  const activeAd = ads[idx % ads.length];

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement)?.closest('button, a')) return;
    startXRef.current = e.clientX;
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current || startXRef.current === null) return;
    const dx = e.clientX - startXRef.current;
    setDragX(Math.max(-140, Math.min(140, dx)));
  }

  function handlePointerEnd() {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    startXRef.current = null;
    if (Math.abs(dragX) >= 105) {
      setDragX(0);
      dismissFor3Days();
      return;
    }
    if (Math.abs(dragX) >= 38 && ads.length > 1) {
      setIdx((prev) => (dragX < 0 ? (prev + 1) % ads.length : (prev - 1 + ads.length) % ads.length));
    }
    setDragX(0);
  }

  return (
    <div
      data-testid="chat-sponsored-card"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      style={{
        transform: `translateX(${dragX}px)`,
        opacity: Math.max(0.35, 1 - Math.abs(dragX) / 160),
        transition: draggingRef.current ? 'none' : 'transform 180ms ease, opacity 180ms ease',
        borderColor: 'var(--border-subtle)',
        background: 'var(--bg-subtle)',
      }}
      className="my-1.5 rounded-xl border p-2.5 select-none touch-pan-y cursor-grab active:cursor-grabbing"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="w-8 h-8 rounded-[8px] bg-[#0B1F5C] text-white flex items-center justify-center shrink-0 mt-0.5">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="px-1.5 py-0.2 rounded-[4px] bg-[#0052FF]/10 text-[#0052FF] text-[9.5px] font-bold">
                {activeAd.badge || t('sponsoredCard.defaultBadge')}
              </span>
              {ads.length > 1 && (
                <div className="flex items-center gap-0.5 ml-auto">
                  {ads.map((a, i) => (
                    <button
                      key={a.id}
                      type="button"
                      aria-label={t('sponsoredCard.slideAria', { index: i + 1 })}
                      onClick={(e) => {
                        e.stopPropagation();
                        setIdx(i);
                      }}
                      className={`h-1 rounded-full transition-all cursor-pointer ${
                        i === idx % ads.length ? 'w-3 bg-[#0052FF]' : 'w-1 bg-[#80A8FF]/50'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
            <div className="text-[12px] font-semibold truncate mt-0.5" style={{ color: 'var(--text-primary)' }}>
              {activeAd.title}
            </div>
            <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {activeAd.subtitle}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-testid="chat-ad-dismiss-btn"
          title={t('sponsoredCard.dismissTitle')}
          onClick={(e) => {
            e.stopPropagation();
            dismissFor3Days();
          }}
          className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer shrink-0"
        >
          <X className="w-3 h-3" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 mt-1.5 pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          {t('sponsoredCard.swipeHint')}
        </span>
        <button
          type="button"
          data-testid="chat-ad-cta-btn"
          onClick={(e) => {
            e.stopPropagation();
            onAction?.(activeAd);
          }}
          className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[#0052FF] hover:underline cursor-pointer"
        >
          <span>{activeAd.cta_label || t('sponsoredCard.defaultCta')}</span>
          <ChevronRight className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
