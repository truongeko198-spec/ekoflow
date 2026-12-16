import React, { useEffect, useState } from 'react';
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
  const [pollOpts, setPollOpts] = useState('Phương án A\nPhương án B\nPhương án C');

  // Standup state
  const [stYesterday, setStYesterday] = useState('');
  const [stToday, setStToday] = useState('');
  const [stBlockers, setStBlockers] = useState('Không có');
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
  const [huddleTitle, setHuddleTitle] = useState('Huddle chốt việc nhanh 10 phút');

  // Remind state
  const [remText, setRemText] = useState('');
  const [remHours, setRemHours] = useState('2');

  const titles: Record<string, string> = {
    approve: 'Tạo phiếu Phê duyệt (/approve)',
    task: 'Giao việc tức thì (/task)',
    poll: 'Tạo Bình chọn nhóm (/poll)',
    standup: 'Daily Standup 60s (/standup)',
    kudos: 'Bắn Kudos & XP (/kudos)',
    deal: 'Cập nhật Deal KOC (/deal)',
    doc: 'Tạo nhanh Tài liệu (/doc)',
    huddle: 'Mở phòng họp Huddle (/huddle)',
    remind: 'Đặt nhắc việc (/remind)',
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
            { id: 'b2', type: 'p', text: 'Nội dung khởi tạo nhanh từ chat EkoFlow.' },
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
      setSubmitError(err?.message || 'Không thể thực thi thao tác. Vui lòng thử lại.');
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
      title={skillKey ? titles[skillKey] || 'Thực thi Skill' : ''}
      bodyClassName="p-5"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {skillKey === 'approve' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              {([
                ['expense', 'Duyệt chi / Tạm ứng'],
                ['leave', 'Xin nghỉ phép'],
                ['purchase', 'Mua sắm thiết bị'],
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
              placeholder="VD: Tạm ứng booking 10 KOC chiến dịch cuối tháng"
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-2 gap-2">
              {appType !== 'leave' && (
                <input
                  type="number"
                  value={appAmount}
                  onChange={(e) => setAppAmount(e.target.value)}
                  placeholder="Số tiền (VNĐ)"
                  className="rounded-2xl px-3.5 py-2.5 text-sm border outline-none font-num"
                  style={inputStyle}
                />
              )}
              <input
                value={appDate}
                onChange={(e) => setAppDate(e.target.value)}
                placeholder="Thời gian áp dụng"
                className={`rounded-2xl px-3.5 py-2.5 text-sm border outline-none ${appType === 'leave' ? 'col-span-2' : ''}`}
                style={inputStyle}
              />
            </div>
            <textarea
              value={appReason}
              onChange={(e) => setAppReason(e.target.value)}
              placeholder="Lý do / Ghi chú chi tiết..."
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
              placeholder="Tên công việc cần làm..."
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
                <option value="urgent">Khẩn cấp</option>
                <option value="high">Cao</option>
                <option value="medium">Trung bình</option>
                <option value="low">Thấp</option>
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
              placeholder="Câu hỏi bình chọn..."
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div>
              <div className="text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                Mỗi dòng một lựa chọn:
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
              placeholder="Hôm qua đã làm được gì?"
              className="w-full rounded-2xl px-3.5 py-2 text-sm border outline-none"
              style={inputStyle}
            />
            <input
              required
              value={stToday}
              onChange={(e) => setStToday(e.target.value)}
              placeholder="Mục tiêu trọng tâm hôm nay?"
              className="w-full rounded-2xl px-3.5 py-2 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                value={stBlockers}
                onChange={(e) => setStBlockers(e.target.value)}
                placeholder="Vướng mắc (nếu có)"
                className="col-span-2 rounded-2xl px-3.5 py-2 text-sm border outline-none"
                style={inputStyle}
              />
              <select
                value={stMood}
                onChange={(e) => setStMood(e.target.value)}
                className="rounded-xl px-3 py-2 text-sm border outline-none"
                style={inputStyle}
              >
                <option value="Cực sung">Cực sung</option>
                <option value="Chạy deadline">Chạy deadline</option>
                <option value="Tích cực">Tích cực</option>
                <option value="Thư giãn">Thư giãn</option>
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
                    Tặng {u.name}
                  </option>
                ))}
              </select>
              <select
                value={kudosBadge}
                onChange={(e) => setKudosBadge(e.target.value)}
                className="rounded-2xl px-3 py-2.5 text-xs font-semibold border outline-none"
                style={inputStyle}
              >
                <option value="Ship thần tốc">Ship thần tốc</option>
                <option value="Chiến thần GMV">Chiến thần GMV</option>
                <option value="Mắt thẩm mỹ đỉnh">Mắt thẩm mỹ đỉnh</option>
                <option value="Đồng đội vàng">Đồng đội vàng</option>
              </select>
            </div>
            <textarea
              required
              value={kudosMsg}
              onChange={(e) => setKudosMsg(e.target.value)}
              placeholder="Gửi lời ghi nhận chân thành (+30 XP)..."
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
              placeholder="Tên nhãn hàng (VD: GlowLab Vietnam)"
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <input
              required
              value={dealCampaign}
              onChange={(e) => setDealCampaign(e.target.value)}
              placeholder="Tên chiến dịch KOC"
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                value={dealValue}
                onChange={(e) => setDealValue(e.target.value)}
                placeholder="Giá trị (VNĐ)"
                className="rounded-2xl px-3.5 py-2.5 text-sm border outline-none font-num"
                style={inputStyle}
              />
              <input
                type="number"
                value={dealKocs}
                onChange={(e) => setDealKocs(e.target.value)}
                placeholder="Số lượng KOC"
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
                aria-label="Ký hiệu tài liệu"
                className="w-16 text-center rounded-2xl px-2 py-2.5 text-xs font-semibold border outline-none"
                style={inputStyle}
              />
              <input
                required
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                placeholder="Tiêu đề tài liệu / SOP..."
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
              <option value="SOP">SOP Quy trình</option>
              <option value="Họp nhóm">Biên bản họp</option>
              <option value="Chiến dịch">Brief Chiến dịch</option>
              <option value="Onboarding">Onboarding</option>
            </select>
          </div>
        )}

        {skillKey === 'huddle' && (
          <div className="space-y-3">
            <input
              required
              value={huddleTitle}
              onChange={(e) => setHuddleTitle(e.target.value)}
              placeholder="Chủ đề họp nhanh..."
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Kênh: #{channels.find((c) => c.id === activeChannelId)?.name || 'Tổng hợp'}
            </div>
          </div>
        )}

        {skillKey === 'remind' && (
          <div className="space-y-3">
            <input
              required
              value={remText}
              onChange={(e) => setRemText(e.target.value)}
              placeholder="Nhắc việc gì?"
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            />
            <select
              value={remHours}
              onChange={(e) => setRemHours(e.target.value)}
              className="w-full rounded-2xl px-3.5 py-2.5 text-sm border outline-none"
              style={inputStyle}
            >
              <option value="1">Sau 1 giờ</option>
              <option value="2">Sau 2 giờ</option>
              <option value="4">Sau 4 giờ</option>
              <option value="24">Ngày mai</option>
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
            <span>{submitting ? 'Đang gửi...' : 'Thực thi ngay'}</span>
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </form>
    </MotionModal>
  );
};
