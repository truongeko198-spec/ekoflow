import React, { useState } from 'react';
import { Check, CheckCircle2, XCircle, Clock, CheckSquare, FileText, ChevronRight, Bot, Mail, Layers, CalendarDays, MapPin, MessageSquare, RotateCcw, Ban } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, formatVnd } from '../api';
import type { ChatMessage, NavTab, User } from '../types';

interface SkillCardMessageProps {
  message: ChatMessage;
  currentUserId: string;
  getUser: (id: string | null | undefined) => User | null;
  canDecideApproval: boolean;
  onVotePoll: (pollId: string, optionId: string) => void;
  onDecideApproval: (approvalId: string, status: 'approved' | 'rejected', comment?: string) => Promise<void> | void;
  onToggleTaskStatus: (taskId: string, nextStatus: string) => void;
  onNavigateTab: (tab: NavTab) => void;
  onRunBotCmd?: (cmd: string) => void;
  onStartDm?: (userId: string) => void;
}

export const SkillCardMessage: React.FC<SkillCardMessageProps> = ({
  message,
  currentUserId,
  getUser,
  canDecideApproval,
  onVotePoll,
  onDecideApproval,
  onToggleTaskStatus,
  onNavigateTab,
  onRunBotCmd,
  onStartDm,
}) => {
  const { t } = useTranslation('modalsB');
  const [rejectingCard, setRejectingCard] = useState(false);
  const [rejectComment, setRejectComment] = useState('');
  const [cardBusy, setCardBusy] = useState(false);
  const [eventRsvpStatus, setEventRsvpStatus] = useState<'accepted' | 'tentative' | 'declined' | null>(null);
  const [eventRsvpErr, setEventRsvpErr] = useState<string | null>(null);
  const { card_type, card_payload } = message;
  if (!card_type || !card_payload) return null;

  if (card_type === 'bot') {
    const items: string[] = card_payload.items || [];
    const actions: { label: string; cmd: string }[] = card_payload.actions || [];
    return (
      <div className="studio-card rounded-lg p-3.5 mt-1.5 max-w-lg border-l-4 border-l-[#0B1F5C] space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0052FF]">
          <Bot className="w-3.5 h-3.5" /> {card_payload.title || t('skillCard.bot.defaultTitle')}
        </div>
        {card_payload.summary && (
          <div className="text-xs font-medium leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>
            {card_payload.summary}
          </div>
        )}
        {items.length > 0 && (
          <ul className="space-y-1 text-xs pl-3 list-disc" style={{ color: 'var(--text-secondary)' }}>
            {items.map((it, idx) => (
              <li key={idx}>{it}</li>
            ))}
          </ul>
        )}
        {actions.length > 0 && onRunBotCmd && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {actions.map((a) => (
              <button
                key={a.cmd}
                type="button"
                onClick={() => onRunBotCmd(a.cmd)}
                className="px-2.5 py-1 rounded-md bg-[var(--accent-soft)] text-[#0052FF] hover:bg-[#0052FF] hover:text-white text-[11px] font-semibold cursor-pointer transition"
              >
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (card_type === 'approval') {
    const status = card_payload.status || 'pending';
    const requester = getUser(card_payload.requesterId);
    const me = getUser(currentUserId);
    const currentStep = Number(card_payload.currentStep || 1);
    const totalSteps = Number(card_payload.totalSteps || 1);
    const approverIds: string[] = Array.isArray(card_payload.currentApproverIds) ? card_payload.currentApproverIds : [];
    const delegatedIds: string[] = Array.isArray(card_payload.delegatedApproverIds) ? card_payload.delegatedApproverIds : [];
    const approverRoles: string[] = Array.isArray(card_payload.currentApproverRoles) ? card_payload.currentApproverRoles : [];
    const hasStepMeta = approverIds.length > 0 || delegatedIds.length > 0 || approverRoles.length > 0;
    const isStepApprover =
      approverIds.includes(currentUserId) ||
      delegatedIds.includes(currentUserId) ||
      (approverIds.length === 0 && Boolean(me?.role_key) && approverRoles.includes(me!.role_key));
    const isActionable = status === 'pending' || status === 'cancel_pending';
    const showActionButtons =
      isActionable &&
      card_payload.requesterId !== currentUserId &&
      (hasStepMeta ? isStepApprover : canDecideApproval);

    const statusBadge =
      status === 'approved'
        ? { cls: 'bg-[#0E9F6E]/12 text-[#0E9F6E]', icon: <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.75} />, label: t('skillCard.approval.status.approved') }
        : status === 'rejected'
        ? { cls: 'bg-red-500/12 text-[#DC2626]', icon: <XCircle className="w-3.5 h-3.5" strokeWidth={1.75} />, label: t('skillCard.approval.status.rejected') }
        : status === 'returned'
        ? { cls: 'bg-amber-500/12 text-[#D97706]', icon: <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />, label: t('skillCard.approval.status.returned') }
        : status === 'withdrawn' || status === 'cancelled'
        ? { cls: 'bg-slate-500/12 text-[var(--text-muted)]', icon: <Ban className="w-3.5 h-3.5" strokeWidth={1.75} />, label: status === 'cancelled' ? t('skillCard.approval.status.cancelled') : t('skillCard.approval.status.withdrawn') }
        : status === 'cancel_pending'
        ? { cls: 'bg-amber-500/12 text-[#D97706]', icon: <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />, label: t('skillCard.approval.status.cancelPending') }
        : { cls: 'bg-amber-500/12 text-[#D97706]', icon: <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />, label: t('skillCard.approval.status.step', { current: currentStep, total: totalSteps }) };

    const handleCardAction = async (dec: 'approved' | 'rejected', note?: string) => {
      if (cardBusy) return;
      setCardBusy(true);
      try {
        await onDecideApproval(card_payload.approvalId, dec, note);
        setRejectingCard(false);
        setRejectComment('');
      } catch {
        // Parent displays error toast
      } finally {
        setCardBusy(false);
      }
    };

    return (
      <div className="studio-card rounded-lg p-3.5 mt-2 max-w-md border-l-4 border-l-[#0052FF]">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#0052FF]">
            {card_payload.type === 'leave'
              ? t('skillCard.approval.types.leave')
              : card_payload.type === 'attendance_correction'
              ? t('skillCard.approval.types.attendanceCorrection')
              : t('skillCard.approval.types.expense')}
          </span>
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${statusBadge.cls}`}>
            {statusBadge.icon} {statusBadge.label}
          </span>
        </div>

        <div className="font-bold text-xs mb-1" style={{ color: 'var(--text-primary)' }}>
          {card_payload.title}
        </div>
        {card_payload.amountVnd > 0 && (
          <div className="text-sm font-extrabold font-num text-[#0052FF] mb-1">
            {formatVnd(card_payload.amountVnd)}
          </div>
        )}
        {card_payload.currentStepName && isActionable && (
          <div className="text-[10.5px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
            {t('skillCard.approval.currentStep', { name: card_payload.currentStepName })}
          </div>
        )}
        {card_payload.reason && (
          <div className="text-[11px] mb-2.5" style={{ color: 'var(--text-secondary)' }}>
            {card_payload.reason}
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t text-[11px]" style={{ borderColor: 'var(--border-subtle)' }}>
          <span style={{ color: 'var(--text-muted)' }}>
            {t('skillCard.approval.byPrefix')} <b>{requester?.name || t('skillCard.approval.defaultRequester')}</b>
          </span>
          {showActionButtons && !rejectingCard && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={cardBusy}
                onClick={() => setRejectingCard(true)}
                className="px-2.5 py-1 rounded bg-red-500/10 text-[#DC2626] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {t('skillCard.approval.reject')}
              </button>
              <button
                type="button"
                disabled={cardBusy}
                onClick={() => void handleCardAction('approved')}
                data-testid={`approve-btn-${card_payload.approvalId}`}
                className="px-3 py-1 rounded bg-[#0052FF] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
              >
                {status === 'cancel_pending' ? t('skillCard.approval.approveCancel') : t('skillCard.approval.approveNow')}
              </button>
            </div>
          )}
        </div>
        {showActionButtons && rejectingCard && (
          <div className="mt-2 pt-2 border-t flex items-center gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <input
              type="text"
              value={rejectComment}
              onChange={(e) => setRejectComment(e.target.value)}
              placeholder={t('skillCard.approval.rejectPlaceholder')}
              className="studio-input flex-1 px-2.5 py-1 rounded text-[11px]"
            />
            <button
              type="button"
              disabled={cardBusy}
              onClick={() => {
                setRejectingCard(false);
                setRejectComment('');
              }}
              className="px-2 py-1 rounded border text-[11px] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {t('skillCard.approval.cancel')}
            </button>
            <button
              type="button"
              disabled={cardBusy || !rejectComment.trim()}
              onClick={() => void handleCardAction('rejected', rejectComment.trim())}
              className="px-2.5 py-1 rounded bg-[#DC2626] text-white text-[11px] font-bold cursor-pointer disabled:opacity-40"
            >
              {t('skillCard.approval.confirm')}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (card_type === 'poll') {
    const options: { id: string; text: string; votes: string[]; count?: number; voted?: boolean }[] =
      card_payload.options || [];
    // Anonymous polls send counts (and the viewer's own vote) instead of voter ids.
    const optCount = (o: { votes?: string[]; count?: number }) =>
      typeof o.count === 'number' ? o.count : o.votes?.length || 0;
    const totalVotes = options.reduce((acc, o) => acc + optCount(o), 0);

    return (
      <div className="studio-card rounded-lg p-3.5 mt-2 max-w-md border-l-4 border-l-[#0052FF]">
        <div className="text-[10px] font-bold uppercase tracking-wider text-[#0052FF] mb-1">
          {t('skillCard.poll.header', { count: totalVotes })}
        </div>
        <div className="font-bold text-xs mb-2.5" style={{ color: 'var(--text-primary)' }}>
          {card_payload.question}
        </div>
        <div className="space-y-1.5">
          {options.map((opt) => {
            const count = optCount(opt);
            const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
            const voted = typeof opt.voted === 'boolean' ? opt.voted : (opt.votes || []).includes(currentUserId);
            return (
              <button
                key={opt.id}
                onClick={() => onVotePoll(card_payload.pollId, opt.id)}
                data-testid={`poll-opt-${opt.id}`}
                className="w-full relative overflow-hidden rounded-lg p-2 text-left border cursor-pointer"
                style={{
                  borderColor: voted ? '#0052FF' : 'var(--border-subtle)',
                  background: 'var(--bg-subtle)',
                }}
              >
                <div
                  className="absolute inset-y-0 left-0 transition-all duration-200"
                  style={{ width: `${pct}%`, background: voted ? 'rgba(0,82,255,0.16)' : 'rgba(102,112,133,0.12)' }}
                />
                <div className="relative z-10 flex items-center justify-between gap-2 text-xs font-semibold">
                  <span className="flex items-center gap-1.5 min-w-0">
                    {voted && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={2} />}
                    <span className="truncate">{opt.text}</span>
                  </span>
                  <span className="tabular-nums font-bold text-[var(--accent)] shrink-0">
                    {pct}% ({count})
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (card_type === 'task') {
    const isDone = card_payload.status === 'done';
    return (
      <div className="studio-card rounded-lg p-3 mt-2 max-w-md border-l-4 border-l-[#0E9F6E]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => onToggleTaskStatus(card_payload.taskId, isDone ? 'in_progress' : 'done')}
              className={`w-4 h-4 rounded border flex items-center justify-center cursor-pointer shrink-0 ${
                isDone ? 'bg-[#0E9F6E] border-[#0E9F6E] text-white' : 'border-[#0E9F6E]'
              }`}
            >
              {isDone && <CheckSquare className="w-3 h-3" />}
            </button>
            <span className={`text-xs font-bold truncate ${isDone ? 'line-through opacity-55' : ''}`}>
              {card_payload.title}
            </span>
          </div>
          <button
            onClick={() => onNavigateTab('tasks')}
            className="text-[11px] font-semibold text-[var(--accent)] flex items-center cursor-pointer shrink-0"
          >
            Kanban <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    );
  }

  if (card_type === 'doc') {
    return (
      <div
        onClick={() => onNavigateTab('notes')}
        className="studio-card rounded-lg p-3 mt-2 max-w-md flex items-center justify-between gap-3 cursor-pointer hover:border-[#0052FF]"
      >
        <div className="min-w-0">
          <div className="text-xs font-bold truncate">{card_payload.title}</div>
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {t('skillCard.doc.subtitle', { category: card_payload.category })}
          </div>
        </div>
        <FileText className="w-4 h-4 text-[#0052FF] shrink-0" />
      </div>
    );
  }

  if (card_type === 'mail') {
    return (
      <div
        onClick={() => onNavigateTab('mail')}
        className="studio-card rounded-xl p-3 mt-2 w-full max-w-full sm:max-w-md min-w-0 overflow-hidden border-l-4 border-l-[#0052FF] flex items-start justify-between gap-3 cursor-pointer hover:border-[#0052FF]"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#0052FF] truncate">
            Email · {card_payload.fromName}
          </div>
          <div className="text-xs font-extrabold truncate">{card_payload.subject}</div>
          {card_payload.snippet && (
            <div className="text-[11px] line-clamp-2 break-words" style={{ color: 'var(--text-muted)' }}>
              {card_payload.snippet}
            </div>
          )}
        </div>
        <Mail className="w-4 h-4 text-[#0052FF] shrink-0 mt-0.5" />
      </div>
    );
  }

  if (card_type === 'merged') {
    const items: { id: string; senderName: string; content: string }[] = card_payload.items || [];
    return (
      <div className="studio-card rounded-xl p-3 mt-1.5 w-full max-w-full sm:max-w-md min-w-0 overflow-hidden border-l-4 border-l-[#0052FF] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-extrabold text-[#0052FF]">
            <Layers className="w-3.5 h-3.5" /> {card_payload.title || t('skillCard.merged.defaultTitle')}
          </span>
          <span className="text-[10px] font-num px-1.5 py-0.5 rounded bg-[var(--bg-subtle)]">
            {t('skillCard.merged.count', { count: items.length })}
          </span>
        </div>
        <div className="space-y-1.5 pl-2 border-l" style={{ borderColor: 'var(--border-subtle)' }}>
          {items.slice(0, 5).map((it, idx) => (
            <div key={it.id || idx} className="text-xs min-w-0">
              <span className="font-bold mr-1.5">{it.senderName}:</span>
              <span className="break-words" style={{ color: 'var(--text-secondary)' }}>
                {it.content}
              </span>
            </div>
          ))}
          {items.length > 5 && (
            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {t('skillCard.merged.more', { count: items.length - 5 })}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (card_type === 'contact') {
    const u = getUser(card_payload.userId);
    return (
      <div className="studio-card rounded-xl p-3 mt-1.5 w-full max-w-full sm:max-w-xs min-w-0 overflow-hidden space-y-2.5">
        <div className="text-[10px] font-bold uppercase tracking-wider text-[#0052FF]">{t('skillCard.contact.header')}</div>
        <div className="flex items-center gap-2.5">
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
            style={{ background: card_payload.avatarColor || u?.avatar_color || '#0052FF' }}
          >
            {card_payload.avatarInitials || u?.avatar_initials || 'EK'}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-extrabold truncate">{card_payload.name || u?.name}</div>
            <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {card_payload.role || u?.role} · {card_payload.department || u?.department}
            </div>
            <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
              {card_payload.email || u?.email}
            </div>
          </div>
        </div>
        {onStartDm && card_payload.userId && card_payload.userId !== currentUserId && (
          <button
            type="button"
            onClick={() => onStartDm(card_payload.userId)}
            className="w-full py-1.5 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-[#0052FF] hover:text-white cursor-pointer transition"
          >
            <MessageSquare className="w-3.5 h-3.5" /> {t('skillCard.contact.messageDm')}
          </button>
        )}
      </div>
    );
  }

  if (card_type === 'event') {
    const eventId = card_payload.event_id ? String(card_payload.event_id) : null;
    const dateLabel = card_payload.all_day
      ? `${card_payload.event_date}${card_payload.end_date && card_payload.end_date !== card_payload.event_date ? ` → ${card_payload.end_date}` : ''} · ${t('skillCard.event.allDay')}`
      : `${card_payload.event_date} · ${card_payload.start_time}–${card_payload.end_time}`;
    return (
      <div
        onClick={() => onNavigateTab('calendar')}
        data-testid={eventId ? `chat-event-card-${eventId}` : 'chat-event-card'}
        className="studio-card rounded-xl p-3 mt-1.5 w-full max-w-full sm:max-w-md min-w-0 overflow-hidden border-l-4 border-l-[#10B981] space-y-2 cursor-pointer hover:border-[#10B981]"
      >
        <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-[#059669]">
          <span className="flex items-center gap-1.5">
            <CalendarDays className="w-3.5 h-3.5" /> {t('skillCard.event.header')}
          </span>
          {card_payload.creator_name && (
            <span className="font-semibold normal-case" style={{ color: 'var(--text-muted)' }}>
              {t('skillCard.event.invitedBy', { name: card_payload.creator_name })}
            </span>
          )}
        </div>
        <div className="text-xs font-extrabold">{card_payload.title}</div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
          <span className="flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" strokeWidth={1.75} /> {dateLabel}
          </span>
          {card_payload.room_or_link && (
            <span className="flex items-center gap-1 truncate">
              <MapPin className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} /> {card_payload.room_or_link}
            </span>
          )}
        </div>
        {eventId && (
          <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--border-hairline)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-1.5">
              {([
                ['accepted', t('skillCard.event.rsvp.accepted'), Check],
                ['tentative', t('skillCard.event.rsvp.tentative'), Clock],
                ['declined', t('skillCard.event.rsvp.declined'), Ban],
              ] as const).map(([statusKey, label, Icon]) => {
                const chosen = eventRsvpStatus === statusKey;
                return (
                  <button
                    key={statusKey}
                    type="button"
                    disabled={cardBusy}
                    data-testid={`chat-event-rsvp-${eventId}-${statusKey}`}
                    onClick={async () => {
                      setCardBusy(true);
                      setEventRsvpErr(null);
                      try {
                        await api.submitCalendarRsvp(eventId, statusKey);
                        setEventRsvpStatus(statusKey);
                      } catch (err: any) {
                        setEventRsvpErr(err?.message || t('skillCard.event.rsvpError'));
                      } finally {
                        setCardBusy(false);
                      }
                    }}
                    className={`flex-1 py-1 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition ${
                      chosen
                        ? statusKey === 'accepted'
                          ? 'bg-[#10B981] text-white border-[#10B981]'
                          : statusKey === 'declined'
                          ? 'bg-rose-600 text-white border-rose-600'
                          : 'bg-[#D97706] text-white border-[#D97706]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    style={chosen ? undefined : { borderColor: 'var(--border-hairline)' }}
                  >
                    <Icon className="w-3 h-3" /> {label}
                  </button>
                );
              })}
            </div>
            {eventRsvpErr && <div className="text-[10.5px] text-rose-600 font-semibold">{eventRsvpErr}</div>}
          </div>
        )}
      </div>
    );
  }

  if (card_type === 'sticker') {
    return (
      <div
        className="inline-block px-4 py-2.5 rounded-2xl text-white font-extrabold text-sm tracking-wider shadow-sm select-none"
        style={{ background: card_payload.bg || '#0052FF' }}
      >
        {card_payload.text || 'OK!'}
      </div>
    );
  }

  return null;
};
