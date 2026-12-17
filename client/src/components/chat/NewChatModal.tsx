import React, { useState } from 'react';
import { X, Users, MessageSquare, Check, Lock, Globe, UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { User } from '../../types';
import { ContactsPanel } from './ContactsPanel';

interface NewChatModalProps {
  open: boolean;
  onClose: () => void;
  users: User[];
  currentUserId: string;
  canCreateChannel: boolean;
  onCreatedChannel: (channelId: string) => void;
}

export const NewChatModal: React.FC<NewChatModalProps> = ({
  open,
  onClose,
  users,
  currentUserId,
  canCreateChannel,
  onCreatedChannel,
}) => {
  const { t } = useTranslation(['chatExtra', 'chat']);
  const [mode, setMode] = useState<'group' | 'dm' | 'friends'>(canCreateChannel ? 'group' : 'dm');
  const [dmError, setDmError] = useState('');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private' | 'guest'>('private');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const colleagues = users.filter((u) => u.id !== currentUserId && u.active);

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const ch: any = await api.createChannel({
        name: name.trim(),
        description: desc.trim(),
        visibility,
        member_ids: selectedIds,
      });
      setName('');
      setDesc('');
      setSelectedIds([]);
      onCreatedChannel(ch.id);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  async function handleStartDm(targetId: string) {
    setBusy(true);
    try {
      setDmError('');
      const ch = await api.createDm(targetId);
      onCreatedChannel(ch.id);
      onClose();
    } catch (err) {
      setDmError(err instanceof Error ? err.message : t('contacts.errors.generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/55" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-md rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex gap-1 p-0.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            {canCreateChannel && (
              <button
                onClick={() => setMode('group')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  mode === 'group' ? 'bg-[#0052FF] text-white' : ''
                }`}
              >
                <Users className="w-3.5 h-3.5" /> {t('newChat.newGroupTab')}
              </button>
            )}
            <button
              onClick={() => setMode('dm')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                mode === 'dm' ? 'bg-[#0052FF] text-white' : ''
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" /> {t('newChat.dmTab')}
            </button>
            <button
              onClick={() => setMode('friends')}
              data-testid="new-chat-friends-tab"
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                mode === 'friends' ? 'bg-[#0052FF] text-white' : ''
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" /> {t('contacts.tab')}
            </button>
          </div>
          <button onClick={onClose} aria-label={t('newChat.closeAria')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {dmError && (
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-danger, #DC2626)' }}>
            {dmError}
          </div>
        )}
        {mode === 'friends' ? (
          <ContactsPanel onOpenDm={handleStartDm} busy={busy} />
        ) : mode === 'group' ? (
          <form onSubmit={handleCreateGroup} className="space-y-3">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="new-group-name"
              placeholder={t('newChat.groupNamePlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <input
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder={t('newChat.groupDescPlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />

            <div className="grid grid-cols-3 gap-1.5">
              {([
                ['private', t('newChat.visPrivate'), Lock],
                ['public', t('newChat.visPublic'), Globe],
                ['guest', t('newChat.visGuest'), Users],
              ] as const).map(([v, label, Icon]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVisibility(v)}
                  className={`flex items-center justify-center gap-1 py-2 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                    visibility === v ? 'bg-[#0052FF] text-white border-[#0052FF]' : 'studio-card'
                  }`}
                >
                  <Icon className="w-3 h-3" /> {label}
                </button>
              ))}
            </div>

            <div>
              <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>
                {t('newChat.selectMembers', { count: selectedIds.length })}
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1 border rounded-lg p-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                {colleagues
                  .filter((u) => u.id !== 'u-ekobot')
                  .map((u) => {
                    const picked = selectedIds.includes(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        data-testid={`new-group-member-${u.id}`}
                        onClick={() => setSelectedIds((p) => (picked ? p.filter((x) => x !== u.id) : [...p, u.id]))}
                        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-left text-xs cursor-pointer ${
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
                        <span className="font-semibold flex-1 truncate">{u.name}</span>
                        <span className="text-[10px] uppercase font-num" style={{ color: 'var(--text-muted)' }}>
                          {u.role_key}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>

            <button type="submit" disabled={busy} data-testid="create-group-submit" className="studio-btn-primary w-full rounded-lg py-2 text-xs cursor-pointer">
              {busy ? t('newChat.creating') : t('newChat.createBtn')}
            </button>
          </form>
        ) : (
          <div className="space-y-1.5 max-h-72 overflow-y-auto">
            {colleagues.map((u) => (
              <button
                key={u.id}
                disabled={busy}
                onClick={() => handleStartDm(u.id)}
                className="w-full studio-card rounded-lg p-2.5 flex items-center gap-2.5 text-left hover:border-[#0052FF] cursor-pointer"
              >
                <div
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                  style={{ background: u.avatar_color }}
                >
                  {u.avatar_initials}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold truncate">{u.name}</div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {u.role} · {u.department}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
