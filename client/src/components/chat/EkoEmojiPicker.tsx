import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Smile, Sticker, Heart, Plus } from 'lucide-react';

interface EkoEmojiPickerProps {
  open: boolean;
  onClose: () => void;
  onSelectEmoji: (emoji: string) => void;
  onSendSticker: (stickerText: string, accentBg: string) => void;
}

const DEFAULT_RECENT = ['😂', '❤️', '🥳', '🫶', '🙏', '💪', '👍', '🔥', '🆗'];

const BUSINESS_EMOJIS = [
  '🆗', '👍', '🙏', '💪', '🫰', '👏', '🤝', '✅', '💯',
  '😀', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😉',
  '😊', '😇', '🥰', '😍', '🤩', '😘', '😋', '😜', '😎',
  '🤓', '🧐', '🥳', '🤔', '🫡', '🤫', '😬', '😴', '😭',
  '🔥', '⚡', '✨', '🎉', '🚀', '💡', '📌', '💻', '📊',
];

const SME_STICKER_DEFS = [
  { id: 'approved', bg: '#10B981' },
  { id: 'shipNow', bg: '#0052FF' },
  { id: 'okBoss', bg: '#0B1F5C' },
  { id: 'done', bg: '#059669' },
  { id: 'checking', bg: '#D97706' },
  { id: 'thanksTeam', bg: '#7C3AED' },
  { id: 'quickMeet', bg: '#2563EB' },
  { id: 'dealClosed', bg: '#DC2626' },
] as const;

export const EkoEmojiPicker: React.FC<EkoEmojiPickerProps> = ({
  open,
  onClose,
  onSelectEmoji,
  onSendSticker,
}) => {
  const { t } = useTranslation('chatExtra');
  const [tab, setTab] = useState<'emoji' | 'sticker' | 'fav'>('emoji');
  const smeStickers = [
    { ...SME_STICKER_DEFS[0], text: t('emoji.stickers.approved') },
    { ...SME_STICKER_DEFS[1], text: t('emoji.stickers.shipNow') },
    { ...SME_STICKER_DEFS[2], text: t('emoji.stickers.okBoss') },
    { ...SME_STICKER_DEFS[3], text: t('emoji.stickers.done') },
    { ...SME_STICKER_DEFS[4], text: t('emoji.stickers.checking') },
    { ...SME_STICKER_DEFS[5], text: t('emoji.stickers.thanksTeam') },
    { ...SME_STICKER_DEFS[6], text: t('emoji.stickers.quickMeet') },
    { ...SME_STICKER_DEFS[7], text: t('emoji.stickers.dealClosed') },
  ];
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('ekoflow-recent-emojis') || 'null');
      return Array.isArray(saved) && saved.length ? saved : DEFAULT_RECENT;
    } catch {
      return DEFAULT_RECENT;
    }
  });

  if (!open) return null;

  function pickEmoji(em: string) {
    const next = [em, ...recent.filter((x) => x !== em)].slice(0, 9);
    setRecent(next);
    try {
      localStorage.setItem('ekoflow-recent-emojis', JSON.stringify(next));
    } catch {}
    onSelectEmoji(em);
  }

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        data-testid="eko-emoji-picker"
        className="studio-popover absolute right-0 bottom-12 z-50 w-[320px] sm:w-[340px] max-w-[calc(100vw-24px)] rounded-2xl overflow-hidden flex flex-col"
      >
        <div className="p-3 max-h-72 overflow-y-auto space-y-3">
          {tab === 'emoji' && (
            <>
              <div>
                <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  {t('emoji.recentlyUsed')}
                </div>
                <div className="grid grid-cols-9 gap-1">
                  {recent.map((em, i) => (
                    <button
                      key={`${em}-${i}`}
                      type="button"
                      onClick={() => pickEmoji(em)}
                      className="h-8 rounded-lg hover:bg-[var(--bg-hover)] text-lg flex items-center justify-center cursor-pointer transition hover:scale-110"
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  {t('emoji.defaultEmojis')}
                </div>
                <div className="grid grid-cols-9 gap-1">
                  {BUSINESS_EMOJIS.map((em, i) => (
                    <button
                      key={`${em}-b-${i}`}
                      type="button"
                      onClick={() => pickEmoji(em)}
                      className="h-8 rounded-lg hover:bg-[var(--bg-hover)] text-lg flex items-center justify-center cursor-pointer transition hover:scale-110"
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'sticker' && (
            <div>
              <div className="text-[11px] font-bold mb-2" style={{ color: 'var(--text-muted)' }}>
                {t('emoji.smeStickersHint')}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {smeStickers.map((st) => (
                  <button
                    key={st.text}
                    type="button"
                    data-testid={`sticker-${st.text}`}
                    onClick={() => {
                      onSendSticker(st.text, st.bg);
                      onClose();
                    }}
                    className="py-2.5 px-3 rounded-xl text-white font-extrabold text-xs tracking-wide shadow-xs hover:opacity-90 cursor-pointer transition"
                    style={{ background: st.bg }}
                  >
                    {st.text}
                  </button>
                ))}
              </div>
            </div>
          )}

          {tab === 'fav' && (
            <div>
              <div className="text-[11px] font-bold mb-2" style={{ color: 'var(--text-muted)' }}>
                {t('emoji.favoritesTitle')}
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {['❤️', '🔥', '✅', '🚀', '👏', '👍'].map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => pickEmoji(em)}
                    className="h-10 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xl flex items-center justify-center cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Tab Bar (Matching Screenshot 2) */}
        <div className="px-2 py-1.5 border-t flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setTab('sticker')}
              title={t('emoji.tabStickerTitle')}
              data-testid="emoji-tab-sticker"
              className={`p-1.5 rounded-lg cursor-pointer ${tab === 'sticker' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'}`}
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setTab('emoji')}
              title={t('emoji.tabEmojiTitle')}
              data-testid="emoji-tab-emoji"
              className={`p-1.5 rounded-lg cursor-pointer ${tab === 'emoji' ? 'bg-[var(--accent-soft)] text-[#D97706]' : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'}`}
            >
              <Smile className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setTab('fav')}
              title={t('emoji.tabFavTitle')}
              className={`p-1.5 rounded-lg cursor-pointer ${tab === 'fav' ? 'bg-red-500/10 text-[#F54A45]' : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'}`}
            >
              <Heart className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setTab('sticker')}
            className="text-[11px] font-semibold px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <Sticker className="w-3.5 h-3.5" /> {t('emoji.stickerBtnLabel')}
          </button>
        </div>
      </div>
    </>
  );
};
