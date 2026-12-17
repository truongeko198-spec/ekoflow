import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { MotionModal } from './ui';
import { vnTodayIso } from '../utils/vnDate';
import type { Channel, User } from '../types';

export { vnTodayIso };

interface SlashSkillModalProps {
  skillKey: string | null;
  onClose: () => void;
  currentUserId: string;
  activeChannelId: string;
  users: User[];
  channels: Channel[];
  onSubmitSkill: (skillKey: string, data: any) => Promise<void>;
}

export const SlashSkillModal: React.FC<SlashSkillModalProps> = ({
  skillKey,
  onClose,
  currentUserId,
  activeChannelId,
  users,
  channels,
  onSubmitSkill,
}) => {
  const { t } = useTranslation('modalsA');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    setSubmitError(null);
  }, [skillKey]);

  // Approval state
  const [appType, setAppType] = useState<'expense' | 'leave' | 'purchase'>('expense');
  const [appTitle, setAppTitle] = useState('');
  const [appAmount, setAppAmount] = useState('5000000');
  const [appDate, setAppDate] = useState(() => vnTodayIso(0).split('-').reverse().join('/'));
  const [appReason, setAppReason] = useState('');

  // Task state
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<'urgent' | 'high' | 'medium' | 'low'>('high');
  const [taskAssignee, setTaskAssignee] = useState(users[1]?.id || currentUserId);
  const [taskDue, setTaskDue] = useState(() => vnTodayIso(2));

  // Poll state
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOpts, setPollOpts] = useState(() => t('slash.poll.defaultOptions'));

  // Standup state
  const [stYesterday, setStYesterday] = useState('');
  const [stToday, setStToday] = useState('');
  const [stBlockers, setStBlockers] = useState(() => t('slash.standup.defaultBlockers'));
  const [stMood, setStMood] = useState('Cực sung');

  // Kudos state
  const [kudosTo, setKudosTo] = useState(users.find((u) => u.id !== currentUserId)?.id || currentUserId);
  const [kudosBadge, setKudosBadge] = useState('Ship thần tốc');
  const [kudosMsg, setKudosMsg] = useState('');

  // Deal state
  const [dealBrand, setDealBrand] = useState('');
  const [dealCampaign, setDealCampaign] = useState('');
  const [dealValue, setDealValue] = useState('120000000');
  const [dealKocs, setDealKocs] = useState('25');

  // Doc state
  const [docTitle, setDocTitle] = useState('');
  const [docEmoji, setDocEmoji] = useState('');
  const [docCategory, setDocCategory] = useState('SOP');

  // Huddle state
  const [huddleTitle, setHuddleTitle] = useState(() => t('slash.huddle.defaultTitle'));

  // Remind state
  const [remText, setRemText] = useState('');
  const [remHours, setRemHours] = useState('2');

  useEffect(() => {
    if (!skillKey) {
      setPollOpts(t('slash.poll.defaultOptions'));
      setStBlockers(t('slash.standup.defaultBlockers'));
      setHuddleTitle(t('slash.huddle.defaultTitle'));
    }
  }, [skillKey, t]);

  const titles: Record<string, string> = {
    approve: t('slash.titles.approve'),
    task: t('slash.titles.task'),
    poll: t('slash.titles.poll'),
    standup: t('slash.titles.standup'),
    kudos: t('slash.titles.kudos'),
    deal: t('slash.titles.deal'),
    doc: t('slash.titles.doc'),
    huddle: t('slash.titles.huddle'),
    remind: t('slash.titles.remind'),
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!skillKey) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (skillKey === 'approve') {
        await onSubmitSkill('approve', {
          type: appType,
          title: appTitle,
          amount_vnd: appType === 'leave' ? 0 : Number(appAmount) || 0,
          date_range: appDate,
          reason: appReason,
          requester_id: currentUserId,
          channel_id: activeChannelId,
        });
      } else if (skillKey === 'task') {
        await onSubmitSkill('task', {
          title: taskTitle,
          priority: taskPriority,
          assignee_id: taskAssignee,
          due_date: taskDue,
          source_channel_id: activeChannelId,
          post_to_channel: true,
          creator_id: currentUserId,
        });
      } else if (skillKey === 'poll') {
        const opts = pollOpts
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        await onSubmitSkill('poll', {
          question: pollQuestion,
          options: opts,
          creator_id: currentUserId,
          channel_id: activeChannelId,
        });
      } else if (skillKey === 'standup') {
        await onSubmitSkill('standup', {
          user_id: currentUserId,
          yesterday: stYesterday,
          today: stToday,
          blockers: stBlockers,
          mood: stMood,
          channel_id: activeChannelId || 'ch-standup',
        });
      } else if (skillKey === 'kudos') {
        await onSubmitSkill('kudos', {
          from_user_id: currentUserId,
          to_user_id: kudosTo,
          badge: kudosBadge,
          message: kudosMsg,
          xp_amount: 30,
          channel_id: activeChannelId,
        });
      } else if (skillKey === 'deal') {
        await onSubmitSkill('deal', {
          brand_name: dealBrand,
          campaign_title: dealCampaign,
          value_vnd: Number(dealValue) || 0,
          koc_count: Number(dealKocs) || 10,
          owner_id: currentUserId,
          stage: 'proposal',
          channel_id: activeChannelId,
        });
      } else if (skillKey === 'doc') {
        await onSubmitSkill('doc', {
          title: docTitle,
          emoji: docEmoji,
          category: docCategory,
          author_id: currentUserId,
          channel_id: activeChannelId,
          blocks: [
            { id: 'b1', type: 'h1', text: docTitle },
            { id: 'b2', type: 'p', text: t('slash.doc.defaultBody') },
          ],
        });
      } else if (skillKey === 'huddle') {
        await onSubmitSkill('huddle', {
          title: huddleTitle,
          channel_id: activeChannelId,
          host_id: currentUserId,
        });
      } else if (skillKey === 'remind') {
        await onSubmitSkill('remind', {
          user_id: currentUserId,
          channel_id: activeChannelId,
          text: remText,
          remind_at: new Date(Date.now() + Number(remHours) * 3600000).toISOString(),
        });
      }
      onClose();
    } catch (err: any) {
      setSubmitError(err?.message || t('slash.errors.submitFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  const inputStyle: React.CSSProperties = {
    borderColor: 'var(--border-hairline)',
    background: 'var(--bg-surface-2)',
    color: 'var(--text-primary)',
  };

  return (
    <MotionModal
      open={Boolean(skillKey)}
      onClose={onClose}
      size="lg"
      title={skillKey ? titles[skillKey] || t('slash.titles.fallback') : ''}
      bodyClassName="p-5"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {skillKey === 'approve' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              {([
                ['expense', t('slash.approve.types.expense')],
                ['leave', t('slash.approve.types.leave')],
                ['purchase', t('slash.approve.types.purchase')],
              ] as const).map(([k, lbl]) => (
                <button
                  type="button"
                  key={k}
                  onClick={() => setAppType(k)}
                  className={`py-2 px-2 rounded-xl text-xs font-semibold cursor-pointer border transition ${
                    appType === k ? 'bg-[var(--accent)] text-white border-[var(--accent)]' : ''
                  }`}
                  style={appType !== k ? inputStyle : undefined}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <input
              required
              value={appTitle}
              onChange={(e) => setAppTitle(e.target.value)}
              placeholder={t('slash.approve.titlePlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-2 gap-2">
              {appType !== 'leave' && (
                <input
                  type="number"
                  value={appAmount}
                  onChange={(e) => setAppAmount(e.target.value)}
                  placeholder={t('slash.approve.amountPlaceholder')}
                  className="rounded-2xl px-3.5 py-2.5 text-sm border outline-none font-num"
                  style={inputStyle}
                />
              )}
              <input
                value={appDate}
                onChange={(e) => setAppDate(e.target.value)}
                placeholder={t('slash.approve.datePlaceholder')}
                className={`rounded-2xl px-3.5 py-2.5 text-sm border outline-none ${appType === 'leave' ? 'col-span-2' : ''}`}
                style={inputStyle}
              />
            </div>
            <textarea
              value={appReason}
              onChange={(e) => setAppReason(e.target.value)}
              placeholder={t('slash.approve.reasonPlaceholder')}
              rows={2}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
          </div>
        )}

        {skillKey === 'task' && (
          <div className="space-y-3">
            <input
              required
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder={t('slash.task.titlePlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as any)}
                className="rounded-xl px-3 py-2 text-xs font-semibold border outline-none"
                style={inputStyle}
              >
                <option value="urgent">{t('slash.task.priorities.urgent')}</option>
                <option value="high">{t('slash.task.priorities.high')}</option>
                <option value="medium">{t('slash.task.priorities.medium')}</option>
                <option value="low">{t('slash.task.priorities.low')}</option>
              </select>
              <select
                value={taskAssignee}
                onChange={(e) => setTaskAssignee(e.target.value)}
                className="rounded-2xl px-3 py-2 text-xs font-semibold border outline-none"
                style={inputStyle}
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={taskDue}
                onChange={(e) => setTaskDue(e.target.value)}
                className="rounded-2xl px-3 py-2 text-xs font-num border outline-none"
                style={inputStyle}
              />
            </div>
          </div>
        )}

        {skillKey === 'poll' && (
          <div className="space-y-3">
            <input
              required
              value={pollQuestion}
              onChange={(e) => setPollQuestion(e.target.value)}
              placeholder={t('slash.poll.questionPlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div>
              <div className="text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                {t('slash.poll.optionsLabel')}
              </div>
              <textarea
                required
                value={pollOpts}
                onChange={(e) => setPollOpts(e.target.value)}
                rows={4}
                className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
                style={inputStyle}
              />
            </div>
          </div>
        )}

        {skillKey === 'standup' && (
          <div className="space-y-2.5">
            <input
              value={stYesterday}
              onChange={(e) => setStYesterday(e.target.value)}
              placeholder={t('slash.standup.yesterdayPlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2 text-sm border outline-none"
              style={inputStyle}
            />
            <input
              required
              value={stToday}
              onChange={(e) => setStToday(e.target.value)}
              placeholder={t('slash.standup.todayPlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                value={stBlockers}
                onChange={(e) => setStBlockers(e.target.value)}
                placeholder={t('slash.standup.blockersPlaceholder')}
                className="col-span-2 rounded-2xl px-3.5 py-2 text-sm border outline-none"
                style={inputStyle}
              />
              <select
                value={stMood}
                onChange={(e) => setStMood(e.target.value)}
                className="rounded-xl px-3 py-2 text-sm border outline-none"
                style={inputStyle}
              >
                <option value="Cực sung">{t('slash.standup.moods.energetic')}</option>
                <option value="Chạy deadline">{t('slash.standup.moods.deadline')}</option>
                <option value="Tích cực">{t('slash.standup.moods.positive')}</option>
                <option value="Thư giãn">{t('slash.standup.moods.relaxed')}</option>
              </select>
            </div>
          </div>
        )}

        {skillKey === 'kudos' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={kudosTo}
                onChange={(e) => setKudosTo(e.target.value)}
                className="rounded-2xl px-3 py-2.5 text-xs font-semibold border outline-none"
                style={inputStyle}
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {t('slash.kudos.giveTo', { name: u.name })}
                  </option>
                ))}
              </select>
              <select
                value={kudosBadge}
                onChange={(e) => setKudosBadge(e.target.value)}
                className="rounded-2xl px-3 py-2.5 text-xs font-semibold border outline-none"
                style={inputStyle}
              >
                <option value="Ship thần tốc">{t('slash.kudos.badges.fastShip')}</option>
                <option value="Chiến thần GMV">{t('slash.kudos.badges.gmvChampion')}</option>
                <option value="Mắt thẩm mỹ đỉnh">{t('slash.kudos.badges.aestheticEye')}</option>
                <option value="Đồng đội vàng">{t('slash.kudos.badges.goldenTeammate')}</option>
              </select>
            </div>
            <textarea
              required
              value={kudosMsg}
              onChange={(e) => setKudosMsg(e.target.value)}
              placeholder={t('slash.kudos.messagePlaceholder')}
              rows={3}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
          </div>
        )}

        {skillKey === 'deal' && (
          <div className="space-y-3">
            <input
              required
              value={dealBrand}
              onChange={(e) => setDealBrand(e.target.value)}
              placeholder={t('slash.deal.brandPlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <input
              required
              value={dealCampaign}
              onChange={(e) => setDealCampaign(e.target.value)}
              placeholder={t('slash.deal.campaignPlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                value={dealValue}
                onChange={(e) => setDealValue(e.target.value)}
                placeholder={t('slash.deal.valuePlaceholder')}
                className="rounded-2xl px-3.5 py-2.5 text-sm border outline-none font-num"
                style={inputStyle}
              />
              <input
                type="number"
                value={dealKocs}
                onChange={(e) => setDealKocs(e.target.value)}
                placeholder={t('slash.deal.kocsPlaceholder')}
                className="rounded-2xl px-3.5 py-2.5 text-sm border outline-none font-num"
                style={inputStyle}
              />
            </div>
          </div>
        )}

        {skillKey === 'doc' && (
          <div className="space-y-3">
            <div className="flex gap-2">
              <input
                value={docEmoji}
                onChange={(e) => setDocEmoji(e.target.value)}
                placeholder="DOC"
                maxLength={8}
                aria-label={t('slash.doc.symbolAria')}
                className="w-16 text-center rounded-2xl px-2 py-2.5 text-xs font-semibold border outline-none"
                style={inputStyle}
              />
              <input
                required
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                placeholder={t('slash.doc.titlePlaceholder')}
                className="flex-1 rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
                style={inputStyle}
              />
            </div>
            <select
              value={docCategory}
              onChange={(e) => setDocCategory(e.target.value)}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            >
              <option value="SOP">{t('slash.doc.categories.sop')}</option>
              <option value="Họp nhóm">{t('slash.doc.categories.meeting')}</option>
              <option value="Chiến dịch">{t('slash.doc.categories.campaign')}</option>
              <option value="Onboarding">{t('slash.doc.categories.onboarding')}</option>
            </select>
          </div>
        )}

        {skillKey === 'huddle' && (
          <div className="space-y-3">
            <input
              required
              value={huddleTitle}
              onChange={(e) => setHuddleTitle(e.target.value)}
              placeholder={t('slash.huddle.titlePlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('slash.huddle.channelLabel', {
                name: channels.find((c) => c.id === activeChannelId)?.name || t('slash.huddle.defaultChannel'),
              })}
            </div>
          </div>
        )}

        {skillKey === 'remind' && (
          <div className="space-y-3">
            <input
              required
              value={remText}
              onChange={(e) => setRemText(e.target.value)}
              placeholder={t('slash.remind.textPlaceholder')}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <select
              value={remHours}
              onChange={(e) => setRemHours(e.target.value)}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            >
              <option value="1">{t('slash.remind.in1Hour')}</option>
              <option value="2">{t('slash.remind.in2Hours')}</option>
              <option value="4">{t('slash.remind.in4Hours')}</option>
              <option value="24">{t('slash.remind.tomorrow')}</option>
            </select>
          </div>
        )}

        {submitError && (
          <div className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            <span>{submitError}</span>
          </div>
        )}

        <div className="flex justify-end pt-2">
          <button type="submit" disabled={submitting} className="studio-btn-primary rounded-lg px-4 py-2 text-xs flex items-center gap-1 cursor-pointer">
            <span>{submitting ? t('slash.actions.submitting') : t('slash.actions.submit')}</span>
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </form>
    </MotionModal>
  );
};
