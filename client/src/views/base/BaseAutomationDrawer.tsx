import React, { useEffect, useState } from 'react';
import {
  Bell,
  Bot,
  CalendarClock,
  CheckSquare,
  Edit3,
  History,
  Mail,
  MessageSquare,
  Play,
  Plus,
  Trash2,
  Webhook,
  Zap,
} from 'lucide-react';
import { api, formatDateShort, formatTimeShort } from '../../api';
import { MotionDrawer, SegmentedTabs, StatusBadge } from '../../components/ui';
import type { BaseAutomationItem, BaseField, Channel } from '../../types';

interface BaseAutomationDrawerProps {
  open: boolean;
  onClose: () => void;
  tableId: string;
  tableName: string;
  fields: BaseField[];
  channels: Channel[];
  automations: BaseAutomationItem[];
  onReload: () => Promise<void>;
  onNotice: (msg: string) => void;
}

interface AutomationLogItem {
  id: string;
  automation_id: string;
  table_id: string;
  record_id: string | null;
  status: string;
  detail?: {
    rule_name?: string;
    action_type?: string;
    steps_executed?: string[];
    summary?: string;
    created_task_id?: string;
    message_id?: string;
  };
  created_at: string;
}

type ActionStepDraft = {
  id: string;
  type: 'remind_notify' | 'chat_message' | 'create_task' | 'send_email' | 'update_record' | 'webhook';
  channel_id?: string;
  template?: string;
  title_template?: string;
  subject_template?: string;
  due_days?: number;
  target_field_id?: string;
  new_value?: string;
  webhook_url?: string;
  event_name?: string;
};

const stepUid = () => `act-${Math.random().toString(36).slice(2, 8)}`;

const ACTION_META: Record<
  ActionStepDraft['type'],
  { label: string; color: string; Icon: React.ComponentType<any> }
> = {
  remind_notify: { label: 'Nhắc việc (Chuông thông báo)', color: '#D97706', Icon: Bell },
  chat_message: { label: 'Gửi tin vào Kênh EkoChat', color: '#0052FF', Icon: MessageSquare },
  create_task: { label: 'Tạo Công việc (EkoTask)', color: '#0B1F5C', Icon: CheckSquare },
  send_email: { label: 'Gửi Email nhắc việc', color: '#0284C7', Icon: Mail },
  update_record: { label: 'Cập nhật giá trị cột trong bảng', color: '#0F9D76', Icon: Edit3 },
  webhook: { label: 'Chạy Webhook ghép tính năng ngoài', color: '#0F9D76', Icon: Webhook },
};

export const BaseAutomationDrawer: React.FC<BaseAutomationDrawerProps> = ({
  open,
  onClose,
  tableId,
  tableName,
  fields,
  channels,
  automations,
  onReload,
  onNotice,
}) => {
  const [tab, setTab] = useState<'rules' | 'logs'>('rules');
  const [name, setName] = useState('');
  const [eventType, setEventType] = useState<'record_created' | 'record_updated' | 'date_reminder' | 'scheduled_recurring'>('record_created');

  // Date reminder config
  const dateFields = fields.filter((f) => f.type === 'date' || /hạn|ngày|due|deadline/i.test(f.name));
  const [dateFieldId, setDateFieldId] = useState('');
  const [offsetDays, setOffsetDays] = useState<number>(1);
  const [includeOverdue, setIncludeOverdue] = useState<boolean>(true);
  const [reminderTime, setReminderTime] = useState('09:00');

  // Condition filter
  const [condFieldId, setCondFieldId] = useState('');
  const [condOperator, setCondOperator] = useState<'eq' | 'neq' | 'contains' | 'not_empty'>('eq');
  const [condEquals, setCondEquals] = useState('');

  // Chained Mind-Map Actions
  const [actions, setActions] = useState<ActionStepDraft[]>([
    {
      id: stepUid(),
      type: 'chat_message',
      channel_id: channels[0]?.id || 'ch-general',
      template: 'Có cập nhật mới từ bảng {{table}}',
    },
  ]);
  const [addActionOpen, setAddActionOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [logs, setLogs] = useState<AutomationLogItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  async function loadLogs() {
    if (!tableId) return;
    setLogsLoading(true);
    try {
      const rows = await api.getBaseAutomationLogs(tableId);
      setLogs(Array.isArray(rows) ? rows : []);
    } catch {
      setLogs([]);
    } finally {
      setLogsLoading(false);
    }
  }

  useEffect(() => {
    if (open && tableId) {
      loadLogs();
      if (!dateFieldId && dateFields[0]?.id) setDateFieldId(dateFields[0].id);
    }
  }, [open, tableId]);

  function applyReminderPreset(kind: 'deadline_1d' | 'daily_summary' | 'status_webhook') {
    const firstDate = dateFields[0] || fields[0];
    const firstCh = channels[0]?.id || 'ch-general';
    const firstCol = fields[0]?.name || 'Tên mục';
    if (kind === 'deadline_1d') {
      setName('Nhắc việc trước hạn chót 1 ngày');
      setEventType('date_reminder');
      if (firstDate) setDateFieldId(firstDate.id);
      setOffsetDays(1);
      setIncludeOverdue(true);
      setActions([
        { id: stepUid(), type: 'remind_notify', template: `Sắp đến hạn xử lý: {{${firstCol}}}` },
        { id: stepUid(), type: 'chat_message', channel_id: firstCh, template: `Nhắc hạn xử lý ({{${firstCol}}}) — vui lòng kiểm tra tiến độ.` },
      ]);
    } else if (kind === 'daily_summary') {
      setName('Nhắc việc định kỳ mỗi sáng 09:00');
      setEventType('scheduled_recurring');
      setReminderTime('09:00');
      setActions([
        { id: stepUid(), type: 'chat_message', channel_id: firstCh, template: 'Báo cáo nhắc việc định kỳ bảng {{table}}: {{' + firstCol + '}}' },
        { id: stepUid(), type: 'send_email', subject_template: '[Nhắc việc định kỳ] {{table}}', template: 'Kiểm tra mục đang mở: {{' + firstCol + '}}' },
      ]);
    } else {
      setName('Khi cập nhật dòng -> Tạo Task & Bắn Webhook');
      setEventType('record_updated');
      setActions([
        { id: stepUid(), type: 'create_task', title_template: `Xử lý: {{${firstCol}}}`, due_days: 2 },
        { id: stepUid(), type: 'webhook', event_name: 'base.record_updated', webhook_url: '' },
      ]);
    }
    onNotice('Đã áp dụng mẫu Mind-Map nhắc việc — bạn có thể chỉnh tiếp từng bước bên dưới');
  }

  function updateStep(id: string, patch: Partial<ActionStepDraft>) {
    setActions((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const primary = actions[0] || { type: 'chat_message', channel_id: channels[0]?.id || 'ch-general', template: name.trim() };
      await api.createBaseAutomation(tableId, {
        name: name.trim(),
        enabled: true,
        trigger: {
          event: eventType,
          ...(eventType === 'date_reminder'
            ? {
                date_field_id: dateFieldId || dateFields[0]?.id || fields[0]?.id || '',
                offset_days: offsetDays,
                include_overdue: includeOverdue,
                time: reminderTime,
              }
            : {}),
          ...(eventType === 'scheduled_recurring' ? { time: reminderTime } : {}),
          ...(condFieldId ? { field_id: condFieldId, operator: condOperator, equals: condEquals.trim() } : {}),
        },
        action: {
          ...primary,
          actions,
        },
      });
      setName('');
      setCondFieldId('');
      setCondEquals('');
      await onReload();
      await loadLogs();
      onNotice('Đã lưu luồng Tự động hóa & Nhắc việc EkoBase');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunNow(automationId?: string) {
    setRunningId(automationId || '__all__');
    try {
      const res = await api.runBaseAutomationsNow(tableId, automationId ? { automation_id: automationId } : {});
      await Promise.all([onReload(), loadLogs()]);
      onNotice(`Đã chạy xong ${res?.executed ?? 0} lượt tự động hóa`);
    } catch (err: any) {
      onNotice(err?.message || 'Không thể chạy quy tắc tự động');
    } finally {
      setRunningId(null);
    }
  }

  const colHints = fields.slice(0, 4).map((f) => ({ label: f.name, token: `{{${f.name}}}` }));

  return (
    <MotionDrawer
      open={open}
      onClose={onClose}
      title={`Tự động hóa & Nhắc việc · ${tableName}`}
      subtitle="Ghép luồng Mind-Map Non-Code: Tự nhắc hạn chót, gửi Chat/Email, tạo Task hoặc chạy Webhook"
      width="md"
    >
      <div data-testid="base-automation-drawer" className="space-y-4">
        <SegmentedTabs
          value={tab}
          onChange={(v) => {
            setTab(v as 'rules' | 'logs');
            if (v === 'logs') loadLogs();
          }}
          items={[
            { id: 'rules', label: 'Quy tắc Mind-Map', count: automations.length, icon: Bot },
            { id: 'logs', label: 'Nhật ký chạy', count: logs.length, icon: History },
          ]}
        />

        {tab === 'rules' ? (
          <>
            {/* Quick One-Click Reminder Presets */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Mẫu nhắc việc &amp; ghép tính năng nhanh
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 text-[11px]">
                <button
                  type="button"
                  data-testid="base-preset-deadline"
                  onClick={() => applyReminderPreset('deadline_1d')}
                  className="px-2.5 py-2 rounded-lg border text-left hover:border-[#0052FF] hover:bg-[#F0F5FF]/60 cursor-pointer transition"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="font-bold text-[#D97706] flex items-center gap-1">
                    <CalendarClock className="w-3.5 h-3.5" /> Nhắc trước hạn
                  </div>
                  <div className="text-[10px] mt-0.5 opacity-75">Báo chuông + EkoChat trước 1 ngày</div>
                </button>
                <button
                  type="button"
                  onClick={() => applyReminderPreset('daily_summary')}
                  className="px-2.5 py-2 rounded-lg border text-left hover:border-[#0052FF] hover:bg-[#F0F5FF]/60 cursor-pointer transition"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="font-bold text-[#0052FF] flex items-center gap-1">
                    <Bell className="w-3.5 h-3.5" /> Nhắc định kỳ
                  </div>
                  <div className="text-[10px] mt-0.5 opacity-75">Tổng hợp gửi Chat + Email mỗi sáng</div>
                </button>
                <button
                  type="button"
                  onClick={() => applyReminderPreset('status_webhook')}
                  className="px-2.5 py-2 rounded-lg border text-left hover:border-[#0052FF] hover:bg-[#F0F5FF]/60 cursor-pointer transition"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="font-bold text-[#0F9D76] flex items-center gap-1">
                    <Webhook className="w-3.5 h-3.5" /> Ghép Webhook
                  </div>
                  <div className="text-[10px] mt-0.5 opacity-75">Đổi dòng → Tạo Task + Đẩy API</div>
                </button>
              </div>
            </div>

            {/* Vertical Mind-Map Feature Composer Form */}
            <form
              onSubmit={handleCreate}
              data-testid="base-automation-mindmap"
              className="rounded-xl border p-3.5 space-y-2.5 text-xs"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <input
                required
                data-testid="auto-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Đặt tên luồng tự động (VD: Nhắc hạn thu công nợ trước 1 ngày)"
                className="studio-input w-full rounded-lg px-2.5 py-2 font-semibold"
              />

              {/* NODE 1: TRIGGER */}
              <div className="rounded-xl border bg-[var(--bg-surface-1)] overflow-hidden" style={{ borderColor: '#DBE7FF' }}>
                <div className="px-3 py-1.5 bg-[#0B1F5C] text-white text-[11px] font-bold flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5" /> 1. Khi nào kích hoạt (Trigger)
                </div>
                <div className="p-2.5 space-y-2">
                  <select
                    data-testid="base-trigger-select"
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as any)}
                    className="studio-input w-full rounded-lg px-2 py-1.5 font-medium"
                  >
                    <option value="record_created">Khi thêm dòng dữ liệu mới</option>
                    <option value="record_updated">Khi cập nhật dữ liệu dòng</option>
                    <option value="date_reminder">Nhắc việc tự động theo cột Ngày / Hạn chót</option>
                    <option value="scheduled_recurring">Chạy lịch nhắc định kỳ hàng ngày</option>
                  </select>

                  {eventType === 'date_reminder' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      <div>
                        <label className="block text-[10px] font-semibold mb-0.5 opacity-75">Theo cột Ngày</label>
                        <select
                          value={dateFieldId}
                          onChange={(e) => setDateFieldId(e.target.value)}
                          className="studio-input w-full rounded-lg px-2 py-1.5"
                        >
                          {(dateFields.length > 0 ? dateFields : fields).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold mb-0.5 opacity-75">Mốc nhắc hạn</label>
                        <select
                          value={String(offsetDays)}
                          onChange={(e) => setOffsetDays(Number(e.target.value))}
                          className="studio-input w-full rounded-lg px-2 py-1.5"
                        >
                          <option value="3">Trước hạn 3 ngày</option>
                          <option value="1">Trước hạn 1 ngày</option>
                          <option value="0">Đúng ngày hạn</option>
                          <option value="-1">Sau hạn 1 ngày (Quá hạn)</option>
                        </select>
                      </div>
                      <label className="sm:col-span-2 flex items-center gap-2 cursor-pointer text-[11px]">
                        <input
                          type="checkbox"
                          checked={includeOverdue}
                          onChange={(e) => setIncludeOverdue(e.target.checked)}
                          className="accent-[#0052FF]"
                        />
                        <span>Tiếp tục nhắc các dòng đã chạm/vượt quá hạn chưa xử lý</span>
                      </label>
                    </div>
                  )}

                  {eventType === 'scheduled_recurring' && (
                    <div className="flex items-center gap-2 pt-1">
                      <span className="text-[11px] opacity-75">Giờ gửi nhắc mỗi ngày:</span>
                      <input
                        type="time"
                        value={reminderTime}
                        onChange={(e) => setReminderTime(e.target.value)}
                        className="studio-input rounded-lg px-2 py-1"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-center">
                <div className="w-[1.5px] h-3 bg-[#B2CBFF]" />
              </div>

              {/* NODE 2: CONDITION FILTER */}
              <div className="rounded-xl border bg-[var(--bg-surface-1)] overflow-hidden" style={{ borderColor: '#DBE7FF' }}>
                <div className="px-3 py-1.5 bg-[#0052FF] text-white text-[11px] font-bold">
                  2. Điều kiện lọc dòng dữ liệu (Tùy chọn)
                </div>
                <div className="p-2.5 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={condFieldId}
                      onChange={(e) => setCondFieldId(e.target.value)}
                      className="studio-input rounded-lg px-2 py-1.5"
                    >
                      <option value="">Áp dụng mọi dòng</option>
                      {fields.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    {condFieldId && (
                      <select
                        value={condOperator}
                        onChange={(e) => setCondOperator(e.target.value as any)}
                        className="studio-input rounded-lg px-2 py-1.5"
                      >
                        <option value="eq">Bằng</option>
                        <option value="neq">Khác</option>
                        <option value="contains">Chứa nội dung</option>
                        <option value="not_empty">Đã có dữ liệu</option>
                      </select>
                    )}
                  </div>
                  {condFieldId && condOperator !== 'not_empty' && (
                    <input
                      value={condEquals}
                      onChange={(e) => setCondEquals(e.target.value)}
                      placeholder="Nhập giá trị khớp (VD: Chờ thanh toán)"
                      className="studio-input w-full rounded-lg px-2.5 py-1.5"
                    />
                  )}
                </div>
              </div>

              {/* NODE 3+: CHAINED ACTION STEPS */}
              {actions.map((act, idx) => {
                const meta = ACTION_META[act.type] || ACTION_META.chat_message;
                const Icon = meta.Icon;
                return (
                  <React.Fragment key={act.id}>
                    <div className="flex justify-center">
                      <div className="w-[1.5px] h-3 bg-[#B2CBFF]" />
                    </div>
                    <div className="rounded-xl border bg-[var(--bg-surface-1)] overflow-hidden" style={{ borderColor: '#DBE7FF' }}>
                      <div
                        className="px-3 py-1.5 text-white text-[11px] font-bold flex items-center justify-between gap-2"
                        style={{ background: meta.color }}
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {idx + 3}. {meta.label}
                          </span>
                        </span>
                        {actions.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setActions((prev) => prev.filter((x) => x.id !== act.id))}
                            className="p-0.5 hover:bg-black/15 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <div className="p-2.5 space-y-2">
                        {act.type === 'chat_message' && (
                          <>
                            <select
                              value={act.channel_id || ''}
                              onChange={(e) => updateStep(act.id, { channel_id: e.target.value })}
                              className="studio-input w-full rounded-lg px-2 py-1.5"
                            >
                              {channels.map((c) => (
                                <option key={c.id} value={c.id}>
                                  Kênh: {c.name}
                                </option>
                              ))}
                            </select>
                            <input
                              value={act.template || ''}
                              onChange={(e) => updateStep(act.id, { template: e.target.value })}
                              placeholder="Nội dung gửi vào kênh..."
                              className="studio-input w-full rounded-lg px-2.5 py-1.5"
                            />
                          </>
                        )}

                        {act.type === 'remind_notify' && (
                          <input
                            value={act.template || ''}
                            onChange={(e) => updateStep(act.id, { template: e.target.value })}
                            placeholder="Nội dung chuông nhắc việc..."
                            className="studio-input w-full rounded-lg px-2.5 py-1.5"
                          />
                        )}

                        {act.type === 'create_task' && (
                          <div className="grid grid-cols-3 gap-2">
                            <input
                              value={act.title_template || ''}
                              onChange={(e) => updateStep(act.id, { title_template: e.target.value })}
                              placeholder="Tiêu đề việc cần làm..."
                              className="studio-input col-span-2 rounded-lg px-2.5 py-1.5"
                            />
                            <input
                              type="number"
                              min={0}
                              value={act.due_days ?? 2}
                              onChange={(e) => updateStep(act.id, { due_days: Math.max(0, Number(e.target.value) || 0) })}
                              title="Hạn hoàn thành (ngày)"
                              className="studio-input rounded-lg px-2 py-1.5 font-num"
                            />
                          </div>
                        )}

                        {act.type === 'send_email' && (
                          <>
                            <input
                              value={act.subject_template || ''}
                              onChange={(e) => updateStep(act.id, { subject_template: e.target.value })}
                              placeholder="Tiêu đề Email nhắc việc..."
                              className="studio-input w-full rounded-lg px-2.5 py-1.5"
                            />
                            <input
                              value={act.template || ''}
                              onChange={(e) => updateStep(act.id, { template: e.target.value })}
                              placeholder="Nội dung thư..."
                              className="studio-input w-full rounded-lg px-2.5 py-1.5"
                            />
                          </>
                        )}

                        {act.type === 'update_record' && (
                          <div className="grid grid-cols-2 gap-2">
                            <select
                              value={act.target_field_id || ''}
                              onChange={(e) => updateStep(act.id, { target_field_id: e.target.value })}
                              className="studio-input rounded-lg px-2 py-1.5"
                            >
                              <option value="">-- Chọn cột --</option>
                              {fields.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name}
                                </option>
                              ))}
                            </select>
                            <input
                              value={act.new_value || ''}
                              onChange={(e) => updateStep(act.id, { new_value: e.target.value })}
                              placeholder="Giá trị cập nhật (VD: Đã nhắc)"
                              className="studio-input rounded-lg px-2 py-1.5"
                            />
                          </div>
                        )}

                        {act.type === 'webhook' && (
                          <input
                            value={act.webhook_url || ''}
                            onChange={(e) => updateStep(act.id, { webhook_url: e.target.value })}
                            placeholder="https://erp.congty.vn/hooks/base-event"
                            className="studio-input w-full rounded-lg px-2.5 py-1.5"
                          />
                        )}

                        {colHints.length > 0 && (act.type === 'chat_message' || act.type === 'remind_notify' || act.type === 'send_email') && (
                          <div className="flex flex-wrap gap-1">
                            {colHints.map((ch) => (
                              <button
                                key={ch.token}
                                type="button"
                                onClick={() => updateStep(act.id, { template: `${act.template || ''} ${ch.token}`.trim() })}
                                className="px-1.5 py-0.5 rounded bg-[#F0F5FF] text-[#0052FF] text-[10px] font-semibold cursor-pointer"
                              >
                                + {ch.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </React.Fragment>
                );
              })}

              {/* Add Next Mind-Map Action Step */}
              <div className="relative flex flex-col items-center pt-1">
                <button
                  type="button"
                  data-testid="base-add-action-btn"
                  onClick={() => setAddActionOpen((v) => !v)}
                  className="px-3 py-1 rounded-full border border-[#0052FF] text-[#0052FF] bg-white hover:bg-[#F0F5FF] text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Thêm hành động tiếp theo
                </button>
                {addActionOpen && (
                  <div className="mt-2 w-full rounded-xl border bg-white shadow-lg p-1.5 grid grid-cols-2 gap-1 text-left" style={{ borderColor: '#DBE7FF', color: '#0B1F5C' }}>
                    {(Object.entries(ACTION_META) as [ActionStepDraft['type'], (typeof ACTION_META)['chat_message']][]).map(
                      ([k, m]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            setActions((prev) => [
                              ...prev,
                              {
                                id: stepUid(),
                                type: k,
                                channel_id: channels[0]?.id || 'ch-general',
                                template: 'Nhắc việc từ bảng {{table}}',
                              },
                            ]);
                            setAddActionOpen(false);
                          }}
                          className="px-2 py-1.5 rounded-lg hover:bg-[#F0F5FF] flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer"
                        >
                          <m.Icon className="w-3.5 h-3.5 shrink-0" style={{ color: m.color }} />
                          <span className="truncate">{m.label}</span>
                        </button>
                      ),
                    )}
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                data-testid="auto-submit-btn"
                className="studio-btn-primary w-full py-2 rounded-lg font-semibold cursor-pointer"
              >
                {busy ? 'Đang lưu...' : 'Lưu quy tắc Mind-Map'}
              </button>
            </form>

            {/* Existing Automations List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  Quy tắc hiện có ({automations.length})
                </span>
                {automations.some((a) => a.enabled) && (
                  <button
                    type="button"
                    data-testid="auto-run-all-btn"
                    disabled={runningId !== null}
                    onClick={() => handleRunNow()}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <Zap className="w-3 h-3" />
                    <span>{runningId === '__all__' ? 'Đang chạy...' : 'Chạy tất cả'}</span>
                  </button>
                )}
              </div>

              {automations.length === 0 ? (
                <div
                  className="rounded-xl border p-6 text-center text-xs"
                  style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
                >
                  Chưa có quy tắc tự động hóa nào.
                </div>
              ) : (
                automations.map((a) => {
                  const trg: any = a.trigger || {};
                  const act: any = a.action || {};
                  const triggerLbl =
                    trg.event === 'date_reminder'
                      ? 'Nhắc việc theo hạn chót'
                      : trg.event === 'scheduled_recurring'
                      ? 'Lịch nhắc định kỳ'
                      : trg.event === 'record_updated'
                      ? 'Khi cập nhật dòng'
                      : 'Khi thêm dòng mới';
                  const stepCount = Array.isArray(act.actions) ? act.actions.length : 1;

                  return (
                    <div
                      key={a.id}
                      className="rounded-xl border p-3 space-y-2 text-xs"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                            {a.name}
                          </div>
                          <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {triggerLbl} → {stepCount > 1 ? `${stepCount} bước hành động liên hoàn` : act.type === 'create_task' ? 'Tạo công việc mới' : act.type === 'remind_notify' ? 'Gửi nhắc việc' : 'Gửi tin EkoChat'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {a.enabled && (
                            <button
                              type="button"
                              data-testid={`run-auto-${a.id}`}
                              disabled={runningId !== null}
                              onClick={() => handleRunNow(a.id)}
                              className="px-2 py-0.5 rounded text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer"
                              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                              title="Chạy thử quy tắc ngay"
                            >
                              <Play className="w-2.5 h-2.5" />
                              <span>{runningId === a.id ? '...' : 'Chạy thử'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`toggle-auto-${a.id}`}
                            onClick={async () => {
                              await api.patchBaseAutomation(a.id, { enabled: !a.enabled });
                              await onReload();
                            }}
                            className="px-2 py-0.5 rounded text-[10.5px] font-semibold cursor-pointer"
                            style={
                              a.enabled
                                ? { background: 'var(--status-success-bg)', color: 'var(--status-success-text)' }
                                : { background: 'var(--bg-surface-2)', color: 'var(--text-muted)' }
                            }
                          >
                            {a.enabled ? 'Đang bật' : 'Tạm dừng'}
                          </button>
                          <button
                            type="button"
                            data-testid={`delete-auto-${a.id}`}
                            onClick={async () => {
                              await api.deleteBaseAutomation(a.id);
                              await onReload();
                            }}
                            className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer"
                            title="Xóa quy tắc"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {a.last_run_at && (
                        <div className="text-[10.5px] tabular-nums flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                          <Play className="w-3 h-3" /> Chạy gần nhất: {formatDateShort(a.last_run_at)} {formatTimeShort(a.last_run_at)}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="space-y-2" data-testid="auto-logs-list">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                Lịch sử thực thi gần đây ({logs.length})
              </span>
              <button
                type="button"
                onClick={loadLogs}
                className="text-[11px] font-semibold hover:underline cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                Làm mới
              </button>
            </div>
            {logsLoading ? (
              <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                Đang tải nhật ký...
              </div>
            ) : logs.length === 0 ? (
              <div
                className="rounded-xl border p-6 text-center text-xs"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
              >
                Chưa có lượt chạy tự động nào được ghi nhận.
              </div>
            ) : (
              logs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border p-3 space-y-1.5 text-xs"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                      {log.detail?.rule_name || 'Quy tắc tự động'}
                    </span>
                    <StatusBadge
                      tone={log.status === 'success' ? 'success' : 'danger'}
                      label={log.status === 'success' ? 'Thành công' : 'Lỗi'}
                    />
                  </div>
                  {log.detail?.summary && (
                    <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                      Dữ liệu: {log.detail.summary}
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    <span>
                      {Array.isArray(log.detail?.steps_executed) && log.detail.steps_executed.length > 0
                        ? log.detail.steps_executed.join(' → ')
                        : log.detail?.action_type === 'create_task'
                        ? 'Tạo công việc'
                        : 'Gửi tin EkoChat'}
                    </span>
                    <span>
                      {formatDateShort(log.created_at)} {formatTimeShort(log.created_at)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </MotionDrawer>
  );
};
