import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: {
  titleKey: string;
  items: { keys?: string; keysKey?: string; labelKey: string }[];
}[] = [
  {
    titleKey: 'shortcuts.groups.general.title',
    items: [
      { keys: 'Ctrl / Cmd + K', labelKey: 'shortcuts.groups.general.items.commandPalette' },
      { keys: '?', labelKey: 'shortcuts.groups.general.items.help' },
      { keys: 'Esc', labelKey: 'shortcuts.groups.general.items.escape' },
    ],
  },
  {
    titleKey: 'shortcuts.groups.sheet.title',
    items: [
      { keys: 'Ctrl + F / Ctrl + H', labelKey: 'shortcuts.groups.sheet.items.findReplace' },
      { keys: 'Ctrl + C / X / V', labelKey: 'shortcuts.groups.sheet.items.clipboard' },
      { keys: 'Ctrl + Z / Ctrl + Y', labelKey: 'shortcuts.groups.sheet.items.undoRedo' },
      { keysKey: 'shortcuts.groups.sheet.items.contextMenuKeys', labelKey: 'shortcuts.groups.sheet.items.contextMenu' },
      { keysKey: 'shortcuts.groups.sheet.items.autoFitKeys', labelKey: 'shortcuts.groups.sheet.items.autoFit' },
    ],
  },
  {
    titleKey: 'shortcuts.groups.mailDocs.title',
    items: [
      { keys: 'Ctrl / Cmd + Enter', labelKey: 'shortcuts.groups.mailDocs.items.sendMail' },
      { keysKey: 'shortcuts.groups.mailDocs.items.slashCmdKeys', labelKey: 'shortcuts.groups.mailDocs.items.slashCmd' },
      { keys: 'Ctrl + Z / Ctrl + Y', labelKey: 'shortcuts.groups.mailDocs.items.undoRedo' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ open, onClose }) => {
  const { t } = useTranslation('modalsB');
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="shortcuts-modal"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-[#0B101D]/55"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="studio-popover w-full max-w-2xl rounded-2xl p-5 shadow-2xl space-y-4"
        style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#0052FF]/12 text-[#0052FF] flex items-center justify-center">
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold">{t('shortcuts.title')}</h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('shortcuts.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="shortcuts-close-btn"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[65vh] overflow-y-auto pr-1">
          {SHORTCUT_GROUPS.map((grp) => (
            <div
              key={grp.titleKey}
              className="rounded-xl border p-3.5 space-y-2.5"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
            >
              <div className="text-xs font-bold text-[#0052FF]">{t(grp.titleKey)}</div>
              <div className="space-y-2">
                {grp.items.map((it) => {
                  const keysText = it.keysKey ? t(it.keysKey) : it.keys;
                  return (
                    <div key={it.labelKey} className="flex items-center justify-between gap-2 text-xs">
                      <span style={{ color: 'var(--text-secondary)' }}>{t(it.labelKey)}</span>
                      <kbd
                        className="px-2 py-0.5 rounded-md border text-[10.5px] font-mono font-semibold shrink-0"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          background: 'var(--bg-surface-1)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {keysText}
                      </kbd>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
