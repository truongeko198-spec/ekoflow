import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Link2, Megaphone, Pin, Timer, Trash2, UserCheck, X } from 'lucide-react';
import { api } from '../../api';
import { commsExtApi } from '../../api/commsExt';
import type { Channel, ChannelInvite, ChannelJoinRequest } from '../../types';

// Group moderation settings for owners/admins: invite links, join requests,
// who may post (announcement), slow mode and who may pin.

const EXPIRY_CHOICES: { label: string; hours: number | null }[] = [
  { label: '1 giờ', hours: 1 },
  { label: '1 ngày', hours: 24 },
  { label: '7 ngày', hours: 24 * 7 },
  { label: '30 ngày', hours: 24 * 30 },
  { label: 'Không hết hạn', hours: null },
];
const USE_CHOICES: { label: string; uses: number | null }[] = [
  { label: '1 lượt', uses: 1 },
  { label: '10 lượt', uses: 10 },
  { label: '100 lượt', uses: 100 },
  { label: 'Không giới hạn', uses: null },
];
const SLOW_CHOICES: { label: string; seconds: number }[] = [
  { label: 'Tắt', seconds: 0 },
  { label: '5 giây', seconds: 5 },
  { label: '10 giây', seconds: 10 },
  { label: '30 giây', seconds: 30 },
  { label: '1 phút', seconds: 60 },
  { label: '5 phút', seconds: 300 },
  { label: '15 phút', seconds: 900 },
  { label: '1 giờ', seconds: 3600 },
];

export function inviteUrl(code: string): string {
  return `${window.location.origin}/join/${encodeURIComponent(code)}`;
}

function inviteSummary(inv: ChannelInvite): string {
  const parts: string[] = [];
  parts.push(inv.max_uses == null ? `${inv.use_count} lượt đã dùng` : `${inv.use_count}/${inv.max_uses} lượt`);
  if (inv.expires_at) parts.push(`hết hạn ${new Date(inv.expires_at).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })}`);
  if (inv.requires_approval) parts.push('cần duyệt');
  return parts.join(' · ');
}

const STATE_LABEL: Record<ChannelInvite['state'], string> = {
  valid: 'Đang dùng',
  revoked: 'Đã thu hồi',
  expired: 'Hết hạn',
  used_up: 'Hết lượt',
};

interface Props {
  channel: Channel;
  onChannelUpdated: () => void;
  notify: (msg: string) => void;
}

export const ChannelModerationPanel: React.FC<Props> = ({ channel, onChannelUpdated, notify }) => {
  const [invites, setInvites] = useState<ChannelInvite[]>([]);
  const [requests, setRequests] = useState<ChannelJoinRequest[]>([]);
  const [expiryIdx, setExpiryIdx] = useState(2);
  const [usesIdx, setUsesIdx] = useState(3);
  const [needsApproval, setNeedsApproval] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [inv, jr] = await Promise.all([api.listChannelInvites(channel.id), api.listJoinRequests(channel.id)]);
      setInvites(inv);
      setRequests(jr);
    } catch {
      /* the panel is only shown to managers; ignore transient errors */
    }
  }, [channel.id]);

  useEffect(() => {
    reload();
    const onWs = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.type === 'channel:join_requests_updated' && (d.payload?.id === channel.id || d.payload?.channel_id === channel.id)) reload();
    };
    window.addEventListener('ekoflow:ws', onWs as EventListener);
    return () => window.removeEventListener('ekoflow:ws', onWs as EventListener);
  }, [reload, channel.id]);

  async function createInvite() {
    setBusy(true);
    try {
      const inv = await api.createChannelInvite(channel.id, {
        expires_in_hours: EXPIRY_CHOICES[expiryIdx].hours,
        max_uses: USE_CHOICES[usesIdx].uses,
        requires_approval: needsApproval,
      });
      await copyLink(inv.code);
      reload();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không tạo được link mời');
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(code: string) {
    try {
      await navigator.clipboard.writeText(inviteUrl(code));
      setCopied(code);
      setTimeout(() => setCopied((c) => (c === code ? null : c)), 2000);
      notify('Đã chép link mời');
    } catch {
      notify(inviteUrl(code));
    }
  }

  async function saveSetting(body: Record<string, unknown>, okMsg: string) {
    try {
      await api.updateChannel(channel.id, body);
      onChannelUpdated();
      notify(okMsg);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không lưu được cài đặt');
    }
  }

  async function setMode(mode: 'standard' | 'announcement') {
    try {
      await commsExtApi.patchChannelMode(channel.id, mode);
      onChannelUpdated();
      notify(mode === 'announcement' ? 'Chỉ quản trị được đăng bài, mọi người vẫn trả lời trong luồng' : 'Mọi thành viên đều được đăng bài');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không đổi được chế độ đăng bài');
    }
  }

  const activeInvites = invites.filter((i) => i.state === 'valid');
  const oldInvites = invites.filter((i) => i.state !== 'valid');
  const mode = channel.channel_mode || 'standard';
  const slow = channel.slow_mode_seconds || 0;
  const pinPolicy = channel.pin_policy || 'all';

  const sectionTitle = (text: string) => (
    <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
      {text}
    </div>
  );

  return (
    <div className="space-y-3" data-testid="channel-moderation">
      {requests.length > 0 && (
        <div className="studio-card rounded-lg p-2.5 space-y-2">
          {sectionTitle(`Yêu cầu tham gia (${requests.length})`)}
          {requests.map((r) => (
            <div key={r.id} className="flex items-center gap-2 text-xs">
              <div
                className="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0"
                style={{ background: r.avatar_color || '#0052FF' }}
              >
                {r.avatar_initials}
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-semibold truncate">{r.name}</div>
                {r.note && (
                  <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {r.note}
                  </div>
                )}
              </div>
              <button
                type="button"
                title="Duyệt"
                data-testid={`join-approve-${r.user_id}`}
                onClick={async () => {
                  try {
                    await api.decideJoinRequest(channel.id, r.id, 'approve');
                    onChannelUpdated();
                    reload();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Không duyệt được');
                  }
                }}
                className="p-1.5 rounded bg-emerald-500/10 text-emerald-600 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Từ chối"
                onClick={async () => {
                  try {
                    await api.decideJoinRequest(channel.id, r.id, 'reject');
                    reload();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Không từ chối được');
                  }
                }}
                className="p-1.5 rounded bg-red-500/10 text-[#DC2626] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle('Link mời vào nhóm')}
        <div className="grid grid-cols-2 gap-1.5">
          <select value={expiryIdx} onChange={(e) => setExpiryIdx(Number(e.target.value))} className="studio-input rounded px-2 py-1 text-xs">
            {EXPIRY_CHOICES.map((c, i) => (
              <option key={c.label} value={i}>
                {c.label}
              </option>
            ))}
          </select>
          <select value={usesIdx} onChange={(e) => setUsesIdx(Number(e.target.value))} className="studio-input rounded px-2 py-1 text-xs">
            {USE_CHOICES.map((c, i) => (
              <option key={c.label} value={i}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={needsApproval} onChange={(e) => setNeedsApproval(e.target.checked)} />
          <UserCheck className="w-3.5 h-3.5 text-[#0052FF]" />
          Người vào phải chờ quản trị duyệt
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={createInvite}
          data-testid="invite-create"
          className="studio-btn-primary w-full rounded py-1.5 text-xs cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60"
        >
          <Link2 className="w-3.5 h-3.5" /> Tạo và chép link mời
        </button>
        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          Link chỉ dùng được cho người trong công ty.
        </div>
        {activeInvites.map((inv) => (
          <div key={inv.code} className="flex items-center gap-2 text-xs border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="min-w-0 flex-1">
              <div className="font-mono truncate text-[11px]">{inviteUrl(inv.code).replace(/^https?:\/\//, '')}</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {inviteSummary(inv)}
              </div>
            </div>
            <button type="button" title="Chép link" onClick={() => copyLink(inv.code)} className="p-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
              {copied === inv.code ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              title="Thu hồi link"
              onClick={async () => {
                try {
                  await api.revokeChannelInvite(channel.id, inv.code);
                  reload();
                  notify('Đã thu hồi link mời');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Không thu hồi được');
                }
              }}
              className="p-1.5 rounded hover:bg-red-500/10 text-[#DC2626] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        {oldInvites.length > 0 && (
          <button type="button" onClick={() => setShowOld((v) => !v)} className="text-[11px] underline cursor-pointer" style={{ color: 'var(--text-muted)' }}>
            {showOld ? 'Ẩn link cũ' : `Xem ${oldInvites.length} link đã ngừng`}
          </button>
        )}
        {showOld &&
          oldInvites.map((inv) => (
            <div key={inv.code} className="text-[11px] flex justify-between gap-2" style={{ color: 'var(--text-muted)' }}>
              <span className="font-mono truncate">{inv.code}</span>
              <span className="shrink-0">
                {STATE_LABEL[inv.state]} · {inv.use_count} lượt
              </span>
            </div>
          ))}
      </div>

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle('Ai được đăng bài')}
        <div className="grid grid-cols-2 gap-1">
          {([
            { id: 'standard', label: 'Mọi thành viên' },
            { id: 'announcement', label: 'Chỉ quản trị' },
          ] as const).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              disabled={mode === 'forum'}
              onClick={() => mode !== id && setMode(id)}
              className={`py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50 ${
                mode === id ? 'bg-[#0052FF] text-white border-[#0052FF]' : 'border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {id === 'announcement' && <Megaphone className="w-3 h-3" />}
              {label}
            </button>
          ))}
        </div>
        {mode === 'forum' && (
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Nhóm đang ở chế độ chủ đề, đổi ở phần chủ đề.
          </div>
        )}
      </div>

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle('Chế độ chậm')}
        <div className="flex items-center gap-2">
          <Timer className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
          <select
            value={slow}
            data-testid="slow-mode-select"
            onChange={(e) => {
              const v = Number(e.target.value);
              saveSetting({ slow_mode_seconds: v }, v ? 'Đã bật chế độ chậm' : 'Đã tắt chế độ chậm');
            }}
            className="studio-input flex-1 rounded px-2 py-1 text-xs"
          >
            {SLOW_CHOICES.map((c) => (
              <option key={c.seconds} value={c.seconds}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          Mỗi thành viên phải chờ giữa hai tin nhắn. Quản trị không bị giới hạn.
        </div>
      </div>

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle('Ai được ghim tin nhắn')}
        <div className="grid grid-cols-2 gap-1">
          {([
            { id: 'all', label: 'Mọi thành viên' },
            { id: 'admins', label: 'Chỉ quản trị' },
          ] as const).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => pinPolicy !== id && saveSetting({ pin_policy: id }, 'Đã lưu quyền ghim')}
              className={`py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer flex items-center justify-center gap-1 ${
                pinPolicy === id ? 'bg-[#0052FF] text-white border-[#0052FF]' : 'border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {id === 'admins' && <Pin className="w-3 h-3" />}
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
