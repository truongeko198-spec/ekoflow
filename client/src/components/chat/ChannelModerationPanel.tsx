import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Link2, Megaphone, Pin, Timer, Trash2, UserCheck, X } from 'lucide-react';
import { api } from '../../api';
import { commsExtApi } from '../../api/commsExt';
import { formatDateTime } from '../../utils/fmt';
import type { Channel, ChannelInvite, ChannelJoinRequest } from '../../types';

// Group moderation settings for owners/admins: invite links, join requests,
// who may post (announcement), slow mode and who may pin.

const EXPIRY_CHOICES: { labelKey: string; hours: number | null }[] = [
  { labelKey: 'moderation.expiry.1h', hours: 1 },
  { labelKey: 'moderation.expiry.1d', hours: 24 },
  { labelKey: 'moderation.expiry.7d', hours: 24 * 7 },
  { labelKey: 'moderation.expiry.30d', hours: 24 * 30 },
  { labelKey: 'moderation.expiry.never', hours: null },
];
const USE_CHOICES: { labelKey: string; uses: number | null }[] = [
  { labelKey: 'moderation.uses.1', uses: 1 },
  { labelKey: 'moderation.uses.10', uses: 10 },
  { labelKey: 'moderation.uses.100', uses: 100 },
  { labelKey: 'moderation.uses.unlimited', uses: null },
];
const SLOW_CHOICES: { labelKey: string; seconds: number }[] = [
  { labelKey: 'moderation.slow.off', seconds: 0 },
  { labelKey: 'moderation.slow.5s', seconds: 5 },
  { labelKey: 'moderation.slow.10s', seconds: 10 },
  { labelKey: 'moderation.slow.30s', seconds: 30 },
  { labelKey: 'moderation.slow.1m', seconds: 60 },
  { labelKey: 'moderation.slow.5m', seconds: 300 },
  { labelKey: 'moderation.slow.15m', seconds: 900 },
  { labelKey: 'moderation.slow.1h', seconds: 3600 },
];

export function inviteUrl(code: string): string {
  return `${window.location.origin}/join/${encodeURIComponent(code)}`;
}

const STATE_LABEL_KEYS: Record<ChannelInvite['state'], string> = {
  valid: 'moderation.states.valid',
  revoked: 'moderation.states.revoked',
  expired: 'moderation.states.expired',
  used_up: 'moderation.states.used_up',
};

interface Props {
  channel: Channel;
  onChannelUpdated: () => void;
  notify: (msg: string) => void;
}

export const ChannelModerationPanel: React.FC<Props> = ({ channel, onChannelUpdated, notify }) => {
  const { t } = useTranslation('chat');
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

  function inviteSummary(inv: ChannelInvite): string {
    const parts: string[] = [];
    parts.push(
      inv.max_uses == null
        ? t('moderation.summaryUsedUnlimited', { count: inv.use_count })
        : t('moderation.summaryUsedLimited', { used: inv.use_count, max: inv.max_uses }),
    );
    if (inv.expires_at) parts.push(t('moderation.summaryExpiresAt', { date: formatDateTime(inv.expires_at) }));
    if (inv.requires_approval) parts.push(t('moderation.summaryNeedsApproval'));
    return parts.join(' · ');
  }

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
      notify(err instanceof Error ? err.message : t('moderation.createInviteError'));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(code: string) {
    try {
      await navigator.clipboard.writeText(inviteUrl(code));
      setCopied(code);
      setTimeout(() => setCopied((c) => (c === code ? null : c)), 2000);
      notify(t('moderation.copiedNotice'));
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
      notify(err instanceof Error ? err.message : t('moderation.saveSettingsError'));
    }
  }

  async function setMode(mode: 'standard' | 'announcement') {
    try {
      await commsExtApi.patchChannelMode(channel.id, mode);
      onChannelUpdated();
      notify(mode === 'announcement' ? t('moderation.modeAnnouncementNotice') : t('moderation.modeStandardNotice'));
    } catch (err) {
      notify(err instanceof Error ? err.message : t('moderation.modeChangeError'));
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
          {sectionTitle(t('moderation.requestsTitle', { count: requests.length }))}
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
                title={t('moderation.approveTitle')}
                data-testid={`join-approve-${r.user_id}`}
                onClick={async () => {
                  try {
                    await api.decideJoinRequest(channel.id, r.id, 'approve');
                    onChannelUpdated();
                    reload();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t('moderation.approveError'));
                  }
                }}
                className="p-1.5 rounded bg-emerald-500/10 text-emerald-600 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={t('moderation.rejectTitle')}
                onClick={async () => {
                  try {
                    await api.decideJoinRequest(channel.id, r.id, 'reject');
                    reload();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t('moderation.rejectError'));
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
        {sectionTitle(t('moderation.inviteSectionTitle'))}
        <div className="grid grid-cols-2 gap-1.5">
          <select value={expiryIdx} onChange={(e) => setExpiryIdx(Number(e.target.value))} className="studio-input rounded px-2 py-1 text-xs">
            {EXPIRY_CHOICES.map((c, i) => (
              <option key={c.labelKey} value={i}>
                {t(c.labelKey)}
              </option>
            ))}
          </select>
          <select value={usesIdx} onChange={(e) => setUsesIdx(Number(e.target.value))} className="studio-input rounded px-2 py-1 text-xs">
            {USE_CHOICES.map((c, i) => (
              <option key={c.labelKey} value={i}>
                {t(c.labelKey)}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={needsApproval} onChange={(e) => setNeedsApproval(e.target.checked)} />
          <UserCheck className="w-3.5 h-3.5 text-[#0052FF]" />
          {t('moderation.requireApprovalLabel')}
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={createInvite}
          data-testid="invite-create"
          className="studio-btn-primary w-full rounded py-1.5 text-xs cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60"
        >
          <Link2 className="w-3.5 h-3.5" /> {t('moderation.createAndCopyBtn')}
        </button>
        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          {t('moderation.orgOnlyHint')}
        </div>
        {activeInvites.map((inv) => (
          <div key={inv.code} className="flex items-center gap-2 text-xs border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="min-w-0 flex-1">
              <div className="font-mono truncate text-[11px]">{inviteUrl(inv.code).replace(/^https?:\/\//, '')}</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {inviteSummary(inv)}
              </div>
            </div>
            <button type="button" title={t('moderation.copyLinkTitle')} onClick={() => copyLink(inv.code)} className="p-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
              {copied === inv.code ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              title={t('moderation.revokeLinkTitle')}
              onClick={async () => {
                try {
                  await api.revokeChannelInvite(channel.id, inv.code);
                  reload();
                  notify(t('moderation.revokedNotice'));
                } catch (err) {
                  notify(err instanceof Error ? err.message : t('moderation.revokeError'));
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
            {showOld ? t('moderation.hideOldLinks') : t('moderation.showOldLinks', { count: oldInvites.length })}
          </button>
        )}
        {showOld &&
          oldInvites.map((inv) => (
            <div key={inv.code} className="text-[11px] flex justify-between gap-2" style={{ color: 'var(--text-muted)' }}>
              <span className="font-mono truncate">{inv.code}</span>
              <span className="shrink-0">
                {t(STATE_LABEL_KEYS[inv.state])} · {t('moderation.oldUsesCount', { count: inv.use_count })}
              </span>
            </div>
          ))}
      </div>

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle(t('moderation.whoCanPostTitle'))}
        <div className="grid grid-cols-2 gap-1">
          {([
            { id: 'standard', label: t('moderation.allMembers') },
            { id: 'announcement', label: t('moderation.adminsOnly') },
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
            {t('moderation.forumModeHint')}
          </div>
        )}
      </div>

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle(t('moderation.slowModeTitle'))}
        <div className="flex items-center gap-2">
          <Timer className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
          <select
            value={slow}
            data-testid="slow-mode-select"
            onChange={(e) => {
              const v = Number(e.target.value);
              saveSetting({ slow_mode_seconds: v }, v ? t('moderation.slowEnabledNotice') : t('moderation.slowDisabledNotice'));
            }}
            className="studio-input flex-1 rounded px-2 py-1 text-xs"
          >
            {SLOW_CHOICES.map((c) => (
              <option key={c.seconds} value={c.seconds}>
                {t(c.labelKey)}
              </option>
            ))}
          </select>
        </div>
        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          {t('moderation.slowModeHint')}
        </div>
      </div>

      <div className="studio-card rounded-lg p-2.5 space-y-2">
        {sectionTitle(t('moderation.whoCanPinTitle'))}
        <div className="grid grid-cols-2 gap-1">
          {([
            { id: 'all', label: t('moderation.allMembers') },
            { id: 'admins', label: t('moderation.adminsOnly') },
          ] as const).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => pinPolicy !== id && saveSetting({ pin_policy: id }, t('moderation.pinSavedNotice'))}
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
