import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  X,
  UserPlus,
  Users,
  Pin,
  Settings,
  Trash2,
  Check,
  BellOff,
  Bell,
  AtSign,
  LogOut,
  FileText,
  Search,
  Image as ImageIcon,
  Link2,
  Mic,
  Download,
} from 'lucide-react';
import { api, formatBytes, imagePreviewUrl, withAuthUrl } from '../../api';
import type { Channel, ChatMessage, FileRecord, User } from '../../types';
import { ChannelModerationPanel } from './ChannelModerationPanel';

interface GroupMembersDrawerProps {
  open: boolean;
  initialTab?: 'members' | 'pins' | 'media' | 'settings';
  onClose: () => void;
  channel: Channel;
  messages: ChatMessage[];
  users: User[];
  currentUserId: string;
  isGlobalAdmin: boolean;
  getUser: (id: string | null | undefined) => User | null;
  onChannelUpdated: () => void;
  onPreviewFile: (f: FileRecord) => void;
}

export const GroupMembersDrawer: React.FC<GroupMembersDrawerProps> = ({
  open,
  initialTab = 'members',
  onClose,
  channel,
  messages,
  users,
  currentUserId,
  isGlobalAdmin,
  getUser,
  onChannelUpdated,
  onPreviewFile,
}) => {
  const [tab, setTab] = useState<'members' | 'pins' | 'media' | 'settings'>(initialTab);
  const [mediaSub, setMediaSub] = useState<'images' | 'files' | 'links' | 'voice'>('images');

  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [open, initialTab]);
  const [addOpen, setAddOpen] = useState(false);
  const [searchAdd, setSearchAdd] = useState('');
  const [selectedToAdd, setSelectedToAdd] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const [editName, setEditName] = useState(channel.name);
  const [editDesc, setEditDesc] = useState(channel.description);
  const [editVis, setEditVis] = useState(channel.visibility);
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);
  const [notifModeLocal, setNotifModeLocal] = useState<'all' | 'mentions' | 'mute'>(
    channel.notification_mode || (channel.muted ? 'mute' : 'all'),
  );

  useEffect(() => {
    setNotifModeLocal(channel.notification_mode || (channel.muted ? 'mute' : 'all'));
  }, [channel.id, channel.notification_mode, channel.muted]);

  const showDrawerNotice = (msg: string) => {
    setDrawerNotice(msg);
    window.setTimeout(() => setDrawerNotice((cur) => (cur === msg ? null : cur)), 2800);
  };

  const members = channel.members || [];
  const memberIds = useMemo(() => new Set(members.map((m) => m.user_id)), [members]);
  const myMem = members.find((m) => m.user_id === currentUserId);
  const { t } = useTranslation('chat');
  const canManage = isGlobalAdmin || ['owner', 'admin'].includes(myMem?.member_role || '');

  const nonMembers = useMemo(() => {
    return users.filter(
      (u) =>
        u.id !== 'u-ekobot' &&
        u.active &&
        !memberIds.has(u.id) &&
        (!searchAdd.trim() || u.name.toLowerCase().includes(searchAdd.toLowerCase()) || u.email.toLowerCase().includes(searchAdd.toLowerCase())),
    );
  }, [users, memberIds, searchAdd]);

  const [serverPins, setServerPins] = useState<ChatMessage[] | null>(null);
  useEffect(() => {
    if (!open || tab !== 'pins') return;
    let alive = true;
    api
      .getChannelPins(channel.id)
      .then((rows) => alive && setServerPins(rows as ChatMessage[]))
      .catch(() => alive && setServerPins(null));
    return () => {
      alive = false;
    };
  }, [open, tab, channel.id, messages]);
  const pinnedMsgs = useMemo(
    () => serverPins ?? messages.filter((m) => m.is_pinned && !m.recalled),
    [messages, serverPins],
  );
  const sharedFiles = useMemo(() => {
    const out: { name: string; size: number; url: string; mime: string; preview?: string }[] = [];
    for (const m of messages) {
      if (m.recalled) continue;
      for (const a of m.attachments || []) {
        out.push({ name: a.original_name, size: a.size_bytes, url: a.url, mime: a.mime_type, preview: imagePreviewUrl(a) });
      }
      for (const cf of m.cloud_files || []) {
        out.push({
          name: `${cf.name} (v${cf.current_version_num})`,
          size: cf.size_bytes,
          url: withAuthUrl(`/api/cloud/files/${cf.id}/content`),
          mime: cf.mime_type,
        });
      }
    }
    return out;
  }, [messages]);

  const sharedImages = useMemo(() => sharedFiles.filter((f) => f.mime.startsWith('image/')), [sharedFiles]);
  const sharedVoice = useMemo(() => sharedFiles.filter((f) => f.mime.startsWith('audio/')), [sharedFiles]);
  const sharedDocs = useMemo(
    () => sharedFiles.filter((f) => !f.mime.startsWith('image/') && !f.mime.startsWith('audio/')),
    [sharedFiles],
  );
  const sharedLinks = useMemo(() => {
    const links: { url: string; senderName: string; msgId: string }[] = [];
    const rx = /https?:\/\/[^\s<>]+/gi;
    for (const m of messages) {
      if (m.recalled || !m.content) continue;
      const matches = m.content.match(rx);
      if (matches) {
        for (const u of matches) {
          links.push({ url: u, senderName: getUser(m.sender_id)?.name || t('groupDrawer.member'), msgId: m.id });
        }
      }
    }
    return links;
  }, [messages, getUser]);

  if (!open) return null;

  async function handleAddMembers() {
    if (selectedToAdd.length === 0) return;
    setBusy(true);
    try {
      await api.addChannelMembers(channel.id, selectedToAdd);
      setSelectedToAdd([]);
      setAddOpen(false);
      onChannelUpdated();
    } catch (err) {
      showDrawerNotice(err instanceof Error ? err.message : t('groupDrawer.addError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      data-testid="members-drawer"
      className="fixed inset-y-0 right-0 z-50 md:z-auto w-full sm:w-84 md:static md:w-80 shrink-0 border-l studio-sidebar flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-primary)' }}>
          {t('groupDrawer.title')}
        </div>
        <button
          onClick={onClose}
          aria-label={t('groupDrawer.close')}
          data-testid="close-members-drawer"
          className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Tabs */}
      <div className="px-2 py-2 border-b grid grid-cols-4 gap-1" style={{ borderColor: 'var(--border-subtle)' }}>
        {([
          ['members', t('groupDrawer.tabs.members'), Users],
          ['media', t('groupDrawer.tabs.media'), ImageIcon],
          ['pins', t('groupDrawer.tabs.pins', { count: pinnedMsgs.length }), Pin],
          ['settings', t('groupDrawer.tabs.settings'), Settings],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            data-testid={`drawer-tab-${id}`}
            className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-[10.5px] font-semibold cursor-pointer ${
              tab === id ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Icon className="w-3 h-3 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {drawerNotice && (
          <div className="px-2.5 py-1.5 rounded-lg bg-[#0052FF]/10 text-[#0052FF] text-[11px] font-semibold">
            {drawerNotice}
          </div>
        )}
        {tab === 'members' && (
          <>
            {channel.type === 'channel' && (
              <button
                onClick={() => {
                  setEditName(channel.name);
                  setEditDesc(channel.description);
                  setEditVis(channel.visibility);
                  setAddOpen((v) => !v);
                }}
                data-testid="open-add-members"
                className="studio-btn-primary w-full rounded-lg py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" /> {t('groupDrawer.addPeople')}
              </button>
            )}

            {addOpen && (
              <div className="studio-card rounded-lg p-3 space-y-2.5">
                <div className="flex items-center gap-1.5 px-2 py-1.5 rounded border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                  <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  <input
                    value={searchAdd}
                    onChange={(e) => setSearchAdd(e.target.value)}
                    placeholder={t('groupDrawer.search')}
                    className="bg-transparent outline-none text-xs w-full"
                  />
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1">
                  {nonMembers.length === 0 ? (
                    <div className="text-[11px] py-2 text-center" style={{ color: 'var(--text-muted)' }}>
                      {t('groupDrawer.allIn')}
                    </div>
                  ) : (
                    nonMembers.map((u) => {
                      const checked = selectedToAdd.includes(u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          data-testid={`add-member-option-${u.id}`}
                          onClick={() =>
                            setSelectedToAdd((prev) => (checked ? prev.filter((x) => x !== u.id) : [...prev, u.id]))
                          }
                          className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-xs cursor-pointer ${
                            checked ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                              checked ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-strong)]'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                          <span className="font-semibold truncate flex-1">{u.name}</span>
                          <span className="text-[10px] uppercase font-num" style={{ color: 'var(--text-muted)' }}>
                            {u.role_key}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="flex justify-end gap-1.5">
                  <button type="button" onClick={() => setAddOpen(false)} className="px-2.5 py-1 text-xs cursor-pointer">
                    {t('groupDrawer.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || selectedToAdd.length === 0}
                    onClick={handleAddMembers}
                    data-testid="confirm-add-members"
                    className="studio-btn-primary rounded px-3 py-1 text-xs disabled:opacity-45 cursor-pointer"
                  >
                    {t('groupDrawer.addCount', { count: selectedToAdd.length })}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              {members.map((m) => {
                const u = getUser(m.user_id);
                if (!u) return null;
                return (
                  <div
                    key={m.user_id}
                    className="studio-card rounded-lg p-2.5 flex items-center gap-2.5"
                    data-testid={`member-row-${m.user_id}`}
                  >
                    <div
                      className="w-7 h-7 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                      style={{ background: u.avatar_color }}
                    >
                      {u.avatar_initials}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold truncate">{u.name}</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {m.member_role === 'owner' ? t('groupDrawer.roles.owner') : m.member_role === 'admin' ? t('groupDrawer.roles.admin') : t('groupDrawer.member')} · {u.role}
                      </div>
                    </div>
                    {canManage && m.user_id !== currentUserId && channel.type === 'channel' && (
                      <div className="flex items-center gap-1 shrink-0">
                        <select
                          value={m.member_role}
                          onChange={async (e) => {
                            await api.updateChannelMember(channel.id, m.user_id, { member_role: e.target.value });
                            onChannelUpdated();
                          }}
                          className="studio-input rounded px-1.5 py-0.5 text-[10px]"
                        >
                          <option value="member">member</option>
                          <option value="admin">admin</option>
                          <option value="owner">owner</option>
                        </select>
                        <button
                          onClick={async () => {
                            await api.removeChannelMember(channel.id, m.user_id);
                            onChannelUpdated();
                          }}
                          data-testid={`remove-member-${m.user_id}`}
                          className="p-1 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                          title={t('groupDrawer.remove')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {tab === 'media' && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-[var(--bg-subtle)] text-[10.5px] font-bold">
              {[
                { id: 'images', label: t('groupDrawer.media.images', { count: sharedImages.length }) },
                { id: 'files', label: t('groupDrawer.media.files', { count: sharedDocs.length }) },
                { id: 'links', label: t('groupDrawer.media.links', { count: sharedLinks.length }) },
                { id: 'voice', label: t('groupDrawer.media.voice', { count: sharedVoice.length }) },
              ].map((s) => (
                <button
                  key={s.id}
                  onClick={() => setMediaSub(s.id as any)}
                  data-testid={`media-sub-${s.id}`}
                  className={`py-1 rounded-md cursor-pointer truncate ${
                    mediaSub === s.id ? 'bg-[var(--bg-card)] text-[#0052FF] shadow-xs' : ''
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {mediaSub === 'images' && (
              sharedImages.length === 0 ? (
                <div className="text-xs py-8 text-center" style={{ color: 'var(--text-muted)' }}>{t('groupDrawer.media.noImages')}</div>
              ) : (
                <div className="grid grid-cols-3 gap-1.5">
                  {sharedImages.map((img, i) => (
                    <button
                      key={i}
                      onClick={() =>
                        onPreviewFile({
                          id: `img-${i}`,
                          original_name: img.name,
                          stored_name: img.name,
                          mime_type: img.mime,
                          size_bytes: img.size,
                          category: 'media',
                          url: img.url,
                        })
                      }
                      className="aspect-square rounded-lg overflow-hidden border cursor-pointer hover:opacity-90"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <img src={img.preview || img.url} alt={img.name} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              )
            )}

            {mediaSub === 'files' && (
              sharedDocs.length === 0 ? (
                <div className="text-xs py-8 text-center" style={{ color: 'var(--text-muted)' }}>{t('groupDrawer.media.noFiles')}</div>
              ) : (
                <div className="space-y-1.5">
                  {sharedDocs.map((f, i) => (
                    <div
                      key={i}
                      onClick={() =>
                        onPreviewFile({
                          id: `doc-${i}`,
                          original_name: f.name,
                          stored_name: f.name,
                          mime_type: f.mime,
                          size_bytes: f.size,
                          category: 'doc',
                          url: f.url,
                        })
                      }
                      className="studio-card rounded-lg p-2.5 flex items-center gap-2 cursor-pointer hover:border-[#0052FF]"
                    >
                      <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate">{f.name}</div>
                        <div className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>{formatBytes(f.size)}</div>
                      </div>
                      <a href={f.url} download={f.name} onClick={(e) => e.stopPropagation()} className="text-[#0052FF]">
                        <Download className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  ))}
                </div>
              )
            )}

            {mediaSub === 'links' && (
              sharedLinks.length === 0 ? (
                <div className="text-xs py-8 text-center" style={{ color: 'var(--text-muted)' }}>{t('groupDrawer.media.noLinks')}</div>
              ) : (
                <div className="space-y-1.5">
                  {sharedLinks.map((lk, i) => (
                    <a
                      key={i}
                      href={lk.url}
                      target="_blank"
                      rel="noreferrer"
                      className="studio-card rounded-lg p-2.5 flex items-center gap-2 hover:border-[#0052FF]"
                    >
                      <Link2 className="w-4 h-4 text-[#0052FF] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-[#0052FF] truncate">{lk.url}</div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{t('groupDrawer.media.sentBy', { name: lk.senderName })}</div>
                      </div>
                    </a>
                  ))}
                </div>
              )
            )}

            {mediaSub === 'voice' && (
              sharedVoice.length === 0 ? (
                <div className="text-xs py-8 text-center" style={{ color: 'var(--text-muted)' }}>{t('groupDrawer.media.noVoice')}</div>
              ) : (
                <div className="space-y-2">
                  {sharedVoice.map((v, i) => (
                    <div key={i} className="studio-card rounded-lg p-2.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-bold">
                        <Mic className="w-3.5 h-3.5 text-[#0052FF]" />
                        <span className="truncate">{v.name}</span>
                      </div>
                      <audio controls src={v.url} className="w-full h-8" />
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        )}

        {tab === 'pins' && (
          <div className="space-y-4">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--text-muted)' }}>
                {t('groupDrawer.pins.title', { count: pinnedMsgs.length })}
              </div>
              {pinnedMsgs.length === 0 ? (
                <div className="text-xs py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                  {t('groupDrawer.pins.empty')}
                </div>
              ) : (
                <div className="space-y-2">
                  {pinnedMsgs.map((pm) => (
                    <div key={pm.id} className="studio-card rounded-lg p-2.5 text-xs space-y-1">
                      <div className="font-bold text-[#0052FF]">{getUser(pm.sender_id)?.name}</div>
                      <div style={{ color: 'var(--text-secondary)' }}>{pm.content}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--text-muted)' }}>
                {t('groupDrawer.pins.files', { count: sharedFiles.length })}
              </div>
              <div className="space-y-1.5">
                {sharedFiles.map((f, i) => (
                  <button
                    key={i}
                    onClick={() =>
                      onPreviewFile({
                        id: `f-${i}`,
                        original_name: f.name,
                        stored_name: f.name,
                        mime_type: f.mime,
                        size_bytes: f.size,
                        category: f.mime.startsWith('image/') ? 'media' : 'doc',
                        url: f.url,
                      })
                    }
                    className="w-full studio-card rounded-lg p-2 flex items-center gap-2 text-left hover:border-[#0052FF] cursor-pointer"
                  >
                    <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold truncate">{f.name}</div>
                      <div className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                        {formatBytes(f.size)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'settings' && (
          <div className="space-y-3">
            <button
              onClick={async () => {
                try {
                  await api.updateChannelMember(channel.id, currentUserId, { pinned_chat: !channel.pinned_chat });
                  onChannelUpdated();
                } catch (err) {
                  showDrawerNotice(err instanceof Error ? err.message : t('groupDrawer.settings.pinError'));
                }
              }}
              className="w-full studio-card rounded-lg py-2 px-2.5 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Pin className="w-3.5 h-3.5 text-[#0052FF]" />
              {channel.pinned_chat ? t('groupDrawer.settings.unpin') : t('groupDrawer.settings.pin')}
            </button>

            <div className="studio-card rounded-lg p-2.5 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                {t('groupDrawer.settings.notifications')}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {([
                  { id: 'all', label: t('groupDrawer.settings.notifyAll'), Icon: Bell },
                  { id: 'mentions', label: t('groupDrawer.settings.notifyMentions'), Icon: AtSign },
                  { id: 'mute', label: t('groupDrawer.settings.notifyMute'), Icon: BellOff },
                ] as const).map(({ id, label, Icon }) => {
                  const selected = notifModeLocal === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`channel-notif-mode-${id}`}
                      onClick={async () => {
                        const prev = notifModeLocal;
                        setNotifModeLocal(id);
                        try {
                          await api.updateChannelNotificationMode(channel.id, id);
                          onChannelUpdated();
                          showDrawerNotice(t('groupDrawer.settings.notifyChanged', { label }));
                        } catch (err) {
                          setNotifModeLocal(prev);
                          showDrawerNotice(err instanceof Error ? err.message : t('groupDrawer.settings.notifyError'));
                        }
                      }}
                      className={`py-1.5 px-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer border transition ${
                        selected
                          ? 'bg-[#0052FF] text-white border-[#0052FF]'
                          : 'hover:bg-[var(--bg-hover)] border-[var(--border-subtle)]'
                      }`}
                    >
                      <Icon className="w-3 h-3 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {(channel.type === 'dm' || canManage) && channel.id !== 'dm-ekobot' && (
              <div className="studio-card rounded-lg p-3 space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  {t('autoDelete.title')}
                </div>
                <select
                  value={channel.auto_delete_seconds || 0}
                  data-testid="auto-delete-select"
                  onChange={async (e) => {
                    const seconds = Number(e.target.value);
                    try {
                      await api.setChannelAutoDelete(channel.id, seconds);
                      onChannelUpdated();
                      showDrawerNotice(seconds ? t('autoDelete.on') : t('autoDelete.off'));
                    } catch (err) {
                      showDrawerNotice(err instanceof Error ? err.message : t('autoDelete.failed'));
                    }
                  }}
                  className="studio-input w-full rounded px-2 py-1 text-xs"
                >
                  <option value={0}>{t('autoDelete.never')}</option>
                  <option value={86400}>{t('autoDelete.day')}</option>
                  <option value={604800}>{t('autoDelete.week')}</option>
                  <option value={2592000}>{t('autoDelete.month')}</option>
                </select>
                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {t('autoDelete.hint')}
                </div>
              </div>
            )}

            {canManage && channel.type === 'channel' && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await api.updateChannel(channel.id, { name: editName, description: editDesc, visibility: editVis });
                    onChannelUpdated();
                    showDrawerNotice(t('groupDrawer.settings.saved'));
                  } catch (err) {
                    showDrawerNotice(err instanceof Error ? err.message : t('groupDrawer.settings.saveError'));
                  }
                }}
                className="studio-card rounded-lg p-3 space-y-2.5"
              >
                <div className="text-[11px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>
                  {t('groupDrawer.settings.info')}
                </div>
                <input value={editName} onChange={(e) => setEditName(e.target.value)} className="studio-input w-full rounded px-2.5 py-1.5 text-xs" />
                <textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={2} className="studio-input w-full rounded px-2.5 py-1.5 text-xs" />
                <select value={editVis} onChange={(e) => setEditVis(e.target.value)} className="studio-input w-full rounded px-2.5 py-1.5 text-xs">
                  <option value="public">{t('groupDrawer.settings.public')}</option>
                  <option value="private">{t('groupDrawer.settings.private')}</option>
                  <option value="guest">{t('groupDrawer.settings.guest')}</option>
                </select>
                <button type="submit" className="studio-btn-primary w-full rounded py-1.5 text-xs cursor-pointer">
                  {t('groupDrawer.settings.save')}
                </button>
              </form>
            )}

            {canManage && channel.type === 'channel' && !channel.is_personal && (
              <ChannelModerationPanel channel={channel} onChannelUpdated={onChannelUpdated} notify={showDrawerNotice} />
            )}

            {channel.type === 'channel' && (
              <button
                onClick={async () => {
                  try {
                    await api.removeChannelMember(channel.id, currentUserId);
                    onChannelUpdated();
                    onClose();
                  } catch (err) {
                    showDrawerNotice(err instanceof Error ? err.message : t('groupDrawer.settings.leaveError'));
                  }
                }}
                className="w-full py-2 rounded-lg bg-red-500/10 text-[#DC2626] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" /> {t('groupDrawer.settings.leave')}
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
