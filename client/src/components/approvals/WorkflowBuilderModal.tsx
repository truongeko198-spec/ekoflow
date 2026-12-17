import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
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

export const WorkflowBuilderModal: React.FC<WorkflowBuilderModalProps> = ({
  open,
  onClose,
  editingWorkflow,
  users,
  onSaved,
}) => {
  const { t } = useTranslation('docsWorkflow');
  const [name, setName] = useState('');
  const [type, setType] = useState('expense');
  const [steps, setSteps] = useState<WorkflowStepDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const wfTypes = useMemo(
    () => [
      { value: 'expense', label: t('workflowBuilder.types.expense') },
      { value: 'leave', label: t('workflowBuilder.types.leave') },
      { value: 'equipment', label: t('workflowBuilder.types.equipment') },
      { value: 'contract', label: t('workflowBuilder.types.contract') },
      { value: 'attendance_correction', label: t('workflowBuilder.types.attendance_correction') },
    ],
    [t],
  );

  const roleOptions = useMemo(
    () => [
      { value: 'manager', label: t('workflowBuilder.roles.manager') },
      { value: 'hr', label: t('workflowBuilder.roles.hr') },
      { value: 'admin', label: t('workflowBuilder.roles.admin') },
    ],
    [t],
  );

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
          : [{ step_name: t('workflowBuilder.defaults.deptHeadStep'), approver_mode: 'role', approver_role: 'manager', approver_id: '', threshold_min_vnd: '0' }],
      );
    } else {
      setName('');
      setType('expense');
      setSteps([
        { step_name: t('workflowBuilder.defaults.managerStep'), approver_mode: 'role', approver_role: 'manager', approver_id: '', threshold_min_vnd: '0' },
        { step_name: t('workflowBuilder.defaults.directorStep'), approver_mode: 'role', approver_role: 'admin', approver_id: '', threshold_min_vnd: '10000000' },
      ]);
    }
  }, [open, editingWorkflow?.id, t]);

  if (!open) return null;

  const userOpts = users
    .filter((u) => u.active !== false && u.role_key !== 'guest' && u.id !== 'u-ekobot')
    .map((u) => ({ value: u.id, label: u.name, sublabel: u.department || u.email }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErr(t('workflowBuilder.errors.missingName'));
      return;
    }
    if (steps.length === 0) {
      setErr(t('workflowBuilder.errors.minSteps'));
      return;
    }
    const cleanSteps = steps.map((s, idx) => ({
      step_order: idx + 1,
      step_name: s.step_name.trim() || t('workflowBuilder.steps.numbered', { index: idx + 1 }),
      approver_role: s.approver_mode === 'role' ? s.approver_role || 'manager' : null,
      approver_id: s.approver_mode === 'user' ? s.approver_id || null : null,
      threshold_min_vnd: Math.max(0, Number(s.threshold_min_vnd) || 0),
    }));
    if (cleanSteps.some((s) => !s.approver_role && !s.approver_id)) {
      setErr(t('workflowBuilder.errors.missingApprover'));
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
        await onSaved(t('workflowBuilder.flash.updated'));
      } else {
        await api.createWorkflowTemplate(payload);
        await onSaved(t('workflowBuilder.flash.created'));
      }
      onClose();
    } catch (error: any) {
      setErr(error?.message || t('workflowBuilder.errors.saveFailed'));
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
            {editingWorkflow
              ? t('workflowBuilder.header.editTitle', { name: editingWorkflow.name })
              : t('workflowBuilder.header.createTitle')}
          </span>
          <button type="button" onClick={onClose} className="p-1 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                {t('workflowBuilder.fields.nameLabel')}
              </label>
              <input
                type="text"
                required
                data-testid="wf-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('workflowBuilder.fields.namePlaceholder')}
                className="studio-input w-full px-3 py-2 rounded-xl text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                {t('workflowBuilder.fields.typeLabel')}
              </label>
              <EkoDropdown dataTestId="wf-type-dropdown" value={type} onChange={setType} options={wfTypes} />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                {t('workflowBuilder.steps.sectionTitle', { count: steps.length, max: 6 })}
              </span>
              {steps.length < 6 && (
                <button
                  type="button"
                  data-testid="wf-add-step-btn"
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      {
                        step_name: t('workflowBuilder.steps.numbered', { index: prev.length + 1 }),
                        approver_mode: 'role',
                        approver_role: 'admin',
                        approver_id: '',
                        threshold_min_vnd: '0',
                      },
                    ])
                  }
                  className="px-2.5 py-1 rounded-[6px] bg-[var(--accent-soft)] text-[#0052FF] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> {t('workflowBuilder.steps.addBtn')}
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
                      {t('workflowBuilder.steps.numbered', { index: idx + 1 })}
                    </span>
                    {steps.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 rounded-[4px] hover:bg-red-500/10 text-[#DC2626] cursor-pointer"
                        title={t('workflowBuilder.steps.deleteTitle')}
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
                      placeholder={t('workflowBuilder.steps.namePlaceholder')}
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
                      placeholder={t('workflowBuilder.steps.thresholdPlaceholder')}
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
                        { value: 'role', label: t('workflowBuilder.steps.modeRole') },
                        { value: 'user', label: t('workflowBuilder.steps.modeUser') },
                      ]}
                    />
                    {st.approver_mode === 'role' ? (
                      <EkoDropdown
                        value={st.approver_role}
                        onChange={(val) =>
                          setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, approver_role: val } : x)))
                        }
                        options={roleOptions}
                      />
                    ) : (
                      <EkoDropdown
                        value={st.approver_id}
                        placeholder={t('workflowBuilder.steps.selectApproverPlaceholder')}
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
                    {idx + 1}. {s.step_name || t('workflowBuilder.steps.numbered', { index: idx + 1 })}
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
            {t('workflowBuilder.actions.cancel')}
          </button>
          <button
            type="submit"
            disabled={saving}
            data-testid="wf-save-btn"
            className="studio-btn-primary px-4 py-1.5 rounded-[6px] font-semibold cursor-pointer disabled:opacity-60"
          >
            {saving ? t('workflowBuilder.actions.saving') : t('workflowBuilder.actions.save')}
          </button>
        </div>
      </form>
    </div>
  );
};
