import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, FolderOpen, Search, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import type { Channel, ChatFolderItem } from '../../types';

interface Props {
  folder: ChatFolderItem | null; // null = new folder
  channels: Channel[];
  initialChannelIds?: string[];
  onClose: () => void;
  onSaved: (folder: ChatFolderItem) => void;
  onDeleted: (id: string) => void;
}

// Create or edit a chat folder: name plus any of the user's chats, like Telegram folders.
export function ChatFolderEditor({ folder, channels, initialChannelIds = [], onClose, onSaved, onDeleted }: Props) {
  const { t } = useTranslation('chat');
  const [name, setName] = useState(folder?.name || '');
  const [selected, setSelected] = useState<string[]>(folder?.channel_ids || initialChannelIds);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? channels.filter((c) => c.name.toLowerCase().includes(q)) : channels;
    // Chats already in the folder first, then the rest in their usual order.
    return [...list.filter((c) => selected.includes(c.id)), ...list.filter((c) => !selected.includes(c.id))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels, query]);

  async function save() {
    const clean = name.trim();
    if (!clean) return;
    setBusy(true);
    setError('');
    try {
      const saved = folder
        ? await api.updateChatFolder(folder.id, { name: clean, channel_ids: selected })
        : await api.createChatFolder({ name: clean, channel_ids: selected });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!folder) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      await api.deleteChatFolder(folder.id);
      onDeleted(folder.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/55" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        data-testid="chat-folder-editor"
        className="studio-popover w-full max-w-md rounded-xl p-5 space-y-3"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold">
            <FolderOpen className="w-4 h-4 text-[#0052FF]" /> {folder ? t('folders.editTitle') : t('folders.newTitle')}
          </div>
          <button onClick={onClose} aria-label={t('folders.cancel')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <input
          autoFocus
          data-testid="chat-folder-name"
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('folders.namePlaceholder')}
          className="studio-input w-full px-3 py-2 text-sm rounded-lg"
        />

        <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
          <Search className="w-3.5 h-3.5 opacity-50" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('folders.searchChats')}
            className="flex-1 bg-transparent text-xs outline-none"
          />
          <span className="text-[11px] font-num opacity-60">{t('folders.selectedCount', { count: selected.length })}</span>
        </div>

        <div className="max-h-64 overflow-y-auto space-y-0.5">
          {rows.map((ch) => {
            const picked = selected.includes(ch.id);
            return (
              <button
                key={ch.id}
                type="button"
                data-testid={`chat-folder-pick-${ch.id}`}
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

        {error && <div className="text-xs text-[#DC2626]">{error}</div>}

        <div className="flex items-center justify-between gap-2">
          {folder ? (
            <button
              type="button"
              data-testid="chat-folder-delete"
              disabled={busy}
              onClick={() => void remove()}
              className="flex items-center gap-1 px-2 py-1.5 text-xs font-semibold text-[#DC2626] rounded-lg hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" /> {confirmDelete ? t('folders.deleteConfirm') : t('folders.delete')}
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">
              {t('folders.cancel')}
            </button>
            <button
              data-testid="chat-folder-save"
              disabled={busy || !name.trim()}
              onClick={() => void save()}
              className="studio-btn-primary px-3 py-1.5 text-xs rounded-lg cursor-pointer disabled:opacity-40"
            >
              {t('folders.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
