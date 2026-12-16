import React, { useEffect, useState } from 'react';
import { ArrowRight, Plus, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import { EkoDropdown } from '../ui';
import type { User } from '../../types';

interface WorkflowStepDraft {
  step_name: string;
  approver_mode: 'role' | 'user';
  approver_role: string;
  approver_id: string;
  threshold_min_vnd: string;
}

interface WorkflowBuilderModalProps {
  open: boolean;
  onClose: () => void;
  editingWorkflow: any | null;
  users: User[];
  onSaved: (msg: string) => Promise<void> | void;
}

const WF_TYPES = [
  { value: 'expense', label: 'Chi phí / Thanh toán' },
  { value: 'leave', label: 'Nghỉ phép' },
  { value: 'equipment', label: 'Mua sắm thiết bị' },
  { value: 'contract', label: 'Hợp đồng' },
  { value: 'attendance_correction', label: 'Giải trình chấm công' },
];

const ROLE_OPTIONS = [
  { value: 'manager', label: 'Quản lý trực tiếp' },
  { value: 'hr', label: 'Nhân sự (HR)' },
  { value: 'admin', label: 'Quản trị viên' },
];

export const WorkflowBuilderModal: React.FC<WorkflowBuilderModalProps> = ({
  open,
  onClose,
  editingWorkflow,
  users,
  onSaved,
}) => {
  const [name, setName] = useState('');
  const [type, setType] = useState('expense');
  const [steps, setSteps] = useState<WorkflowStepDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    setErr('');
    if (editingWorkflow) {
      setName(editingWorkflow.name || '');
      setType(editingWorkflow.type || 'expense');
      const loaded = (editingWorkflow.steps || []).map((s: any) => ({
        step_name: s.step_name || '',
        approver_mode: s.approver_id ? 'user' : 'role',
        approver_role: s.approver_role || 'manager',
        approver_id: s.approver_id || '',
        threshold_min_vnd: String(s.threshold_min_vnd || 0),
      }));
      setSteps(
        loaded.length > 0
          ? loaded
          : [{ step_name: 'Trưởng bộ phận duyệt', approver_mode: 'role', approver_role: 'manager', approver_id: '', threshold_min_vnd: '0' }],
      );
    } else {
      setName('');
      setType('expense');
      setSteps([
        { step_name: 'Quản lý duyệt', approver_mode: 'role', approver_role: 'manager', approver_id: '', threshold_min_vnd: '0' },
        { step_name: 'Ban giám đốc duyệt', approver_mode: 'role', approver_role: 'admin', approver_id: '', threshold_min_vnd: '10000000' },
      ]);
    }
  }, [open, editingWorkflow?.id]);

  if (!open) return null;

  const userOpts = users
    .filter((u) => u.active !== false && u.role_key !== 'guest' && u.id !== 'u-ekobot')
    .map((u) => ({ value: u.id, label: u.name, sublabel: u.department || u.email }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErr('Vui lòng nhập tên quy trình');
      return;
    }
    if (steps.length === 0) {
      setErr('Cần ít nhất 1 bước duyệt');
      return;
    }
    const cleanSteps = steps.map((s, idx) => ({
      step_order: idx + 1,
      step_name: s.step_name.trim() || `Bước ${idx + 1}`,
      approver_role: s.approver_mode === 'role' ? s.approver_role || 'manager' : null,
      approver_id: s.approver_mode === 'user' ? s.approver_id || null : null,
      threshold_min_vnd: Math.max(0, Number(s.threshold_min_vnd) || 0),
    }));
    if (cleanSteps.some((s) => !s.approver_role && !s.approver_id)) {
      setErr('Mỗi bước phải chọn vai trò hoặc nhân sự duyệt');
      return;
    }
    setSaving(true);
    setErr('');
    try {
      const payload = {
        name: name.trim(),
        type,
        steps: cleanSteps,
        form_schema: editingWorkflow?.form_schema || [],
        active: true,
      };
      if (editingWorkflow) {
        await api.updateWorkflowTemplate(editingWorkflow.id, payload);
        await onSaved('Đã cập nhật quy trình mẫu');
      } else {
        await api.createWorkflowTemplate(payload);
        await onSaved('Đã tạo quy trình mẫu mới');
      }
      onClose();
    } catch (error: any) {
      setErr(error?.message || 'Không thể lưu quy trình');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="workflow-builder-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B1F5C]/45"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-[10px] border shadow-2xl overflow-hidden flex flex-col max-h-[88vh] text-xs"
        style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <span className="font-bold text-sm">
            {editingWorkflow ? `Sửa quy trình: ${editingWorkflow.name}` : 'Tạo quy trình phê duyệt'}
          </span>
          <button type="button" onClick={onClose} className="p-1 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                Tên quy trình *
              </label>
              <input
                type="text"
                required
                data-testid="wf-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="VD: Duyệt chi phí Marketing"
                className="studio-input w-full px-3 py-2 rounded-xl text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                Phân loại
              </label>
              <EkoDropdown dataTestId="wf-type-dropdown" value={type} onChange={setType} options={WF_TYPES} />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Chuỗi bước duyệt ({steps.length}/6)
              </span>
              {steps.length < 6 && (
                <button
                  type="button"
                  data-testid="wf-add-step-btn"
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      {
                        step_name: `Bước ${prev.length + 1}`,
                        approver_mode: 'role',
                        approver_role: 'admin',
                        approver_id: '',
                        threshold_min_vnd: '0',
                      },
                    ])
                  }
                  className="px-2.5 py-1 rounded-[6px] bg-[var(--accent-soft)] text-[#0052FF] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Thêm bước
                </button>
              )}
            </div>

            <div className="space-y-2">
              {steps.map((st, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-[8px] border space-y-2"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[#0052FF] flex items-center gap-1">
                      <span className="w-5 h-5 rounded-full bg-[#0B1F5C] text-white inline-flex items-center justify-center text-[10px]">
                        {idx + 1}
                      </span>
                      Bước {idx + 1}
                    </span>
                    {steps.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 rounded-[4px] hover:bg-red-500/10 text-[#DC2626] cursor-pointer"
                        title="Xóa bước"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={st.step_name}
                      onChange={(e) =>
                        setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, step_name: e.target.value } : x)))
                      }
                      placeholder="Tên bước duyệt"
                      className="studio-input px-2.5 py-1.5 rounded-xl text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      value={st.threshold_min_vnd}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, threshold_min_vnd: e.target.value } : x)),
                        )
                      }
                      placeholder="Hạn mức tối thiểu (VNĐ)"
                      className="studio-input px-2.5 py-1.5 rounded-xl text-xs tabular-nums"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <EkoDropdown
                      value={st.approver_mode}
                      onChange={(val) =>
                        setSteps((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, approver_mode: val as 'role' | 'user' } : x)),
                        )
                      }
                      options={[
                        { value: 'role', label: 'Duyệt theo vai trò' },
                        { value: 'user', label: 'Chỉ định nhân sự cụ thể' },
                      ]}
                    />
                    {st.approver_mode === 'role' ? (
                      <EkoDropdown
                        value={st.approver_role}
                        onChange={(val) =>
                          setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, approver_role: val } : x)))
                        }
                        options={ROLE_OPTIONS}
                      />
                    ) : (
                      <EkoDropdown
                        value={st.approver_id}
                        placeholder="Chọn người duyệt..."
                        onChange={(val) =>
                          setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, approver_id: val } : x)))
                        }
                        options={userOpts}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Live step chain preview */}
            <div className="flex items-center gap-1.5 flex-wrap pt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {steps.map((s, idx) => (
                <React.Fragment key={idx}>
                  <span className="px-2 py-0.5 rounded-[6px] border font-medium" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                    {idx + 1}. {s.step_name || `Bước ${idx + 1}`}
                  </span>
                  {idx < steps.length - 1 && <ArrowRight className="w-3 h-3 shrink-0" />}
                </React.Fragment>
              ))}
            </div>
          </div>

          {err && <div className="px-3 py-2 rounded-[6px] bg-red-500/10 text-[#DC2626] font-medium">{err}</div>}
        </div>

        <div
          className="px-4 py-3 border-t flex justify-end gap-2 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-[6px] border font-semibold cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Hủy
          </button>
          <button
            type="submit"
            disabled={saving}
            data-testid="wf-save-btn"
            className="studio-btn-primary px-4 py-1.5 rounded-[6px] font-semibold cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Đang lưu...' : 'Lưu quy trình'}
          </button>
        </div>
      </form>
    </div>
  );
};
