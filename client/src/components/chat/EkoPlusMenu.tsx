import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Image as ImageIcon,
  FileText,
  FolderUp,
  BookOpen,
  CalendarDays,
  Contact2,
  CheckSquare,
  Languages,
  LayoutGrid,
} from 'lucide-react';

interface EkoPlusMenuProps {
  open: boolean;
  translateEnabled: boolean;
  onClose: () => void;
  onPickMedia: () => void;
  onPickFiles: () => void;
  onPickFolder: () => void;
  onPickDocs: () => void;
  onCreateEvent: () => void;
  onPickContact: () => void;
  onCreateTask: () => void;
  onToggleTranslate: () => void;
  onOpenShortcuts: () => void;
}

export const EkoPlusMenu: React.FC<EkoPlusMenuProps> = ({
  open,
  translateEnabled,
  onClose,
  onPickMedia,
  onPickFiles,
  onPickFolder,
  onPickDocs,
  onCreateEvent,
  onPickContact,
  onCreateTask,
  onToggleTranslate,
  onOpenShortcuts,
}) => {
  const { t } = useTranslation('chatExtra');
  if (!open) return null;

  const items = [
    { id: 'media', label: t('plusMenu.media'), icon: ImageIcon, action: onPickMedia },
    { id: 'files', label: t('plusMenu.localFiles'), icon: FileText, action: onPickFiles },
    { id: 'folder', label: t('plusMenu.localFolder'), icon: FolderUp, action: onPickFolder },
    { id: 'docs', label: 'EkoDocs', icon: BookOpen, action: onPickDocs },
    { id: 'event', label: t('plusMenu.event'), icon: CalendarDays, action: onCreateEvent },
    { id: 'contact', label: t('plusMenu.contactCard'), icon: Contact2, action: onPickContact },
    { id: 'task', label: t('plusMenu.task'), icon: CheckSquare, action: onCreateTask },
    {
      id: 'translate',
      label: translateEnabled ? t('plusMenu.translateActive') : t('plusMenu.translate'),
      icon: Languages,
      action: onToggleTranslate,
      active: translateEnabled,
    },
  ];

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        data-testid="chat-plus-menu"
        className="studio-popover absolute right-0 bottom-12 z-50 w-56 rounded-2xl p-1.5 space-y-0.5 text-xs"
      >
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <button
              key={it.id}
              type="button"
              data-testid={`plus-${it.id}`}
              onClick={() => {
                onClose();
                it.action();
              }}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-left font-medium cursor-pointer transition ${
                it.active ? 'bg-[var(--accent-soft)] text-[#0052FF] font-bold' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="w-4 h-4 shrink-0" style={!it.active ? { color: 'var(--text-secondary)' } : undefined} />
                <span>{it.label}</span>
              </span>
              {it.active && <span className="w-2 h-2 rounded-full bg-[#0052FF]" />}
            </button>
          );
        })}

        <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />

        <button
          type="button"
          data-testid="plus-shortcuts"
          onClick={() => {
            onClose();
            onOpenShortcuts();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <LayoutGrid className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
          <span>{t('plusMenu.appShortcuts')}</span>
        </button>
      </div>
    </>
  );
};
