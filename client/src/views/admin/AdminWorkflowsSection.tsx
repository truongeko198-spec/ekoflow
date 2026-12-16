import React, { useEffect, useState } from 'react';
import { Edit3, GitBranch, Plus, Trash2, Webhook } from 'lucide-react';
import { api } from '../../api';
import { ConfirmDialog, SectionCard, StatusBadge } from '../../components/ui';
import { WorkflowDesignerModal, type WorkflowDesignerPayload } from './WorkflowDesignerModal';
import type { User } from '../../types';

interface AdminWorkflowsSectionProps {
  users: User[];
  flash: (msg: string) => void;
}

export const AdminWorkflowsSection: React.FC<AdminWorkflowsSectionProps> = ({ users, flash }) => {
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [deleting, setDeleting] = useState<any | null>(null);

  async function loadWorkflows() {
    try {
      const list = await api.getWorkflowTemplates(true);
      setWorkflows(list || []);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    loadWorkflows();
  }, []);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(wf: any) {
    setEditing(wf);
    setModalOpen(true);
  }

  async function handlePublish(payload: WorkflowDesignerPayload) {
    if (editing) {
      await api.updateWorkflowTemplate(editing.id, payload);
      flash('Đã xuất bản cập nhật quy trình Mind-Map');
    } else {
      await api.createWorkflowTemplate(payload);
      flash('Đã xuất bản quy trình Mind-Map mới');
    }
    await loadWorkflows();
  }

  return (
    <div className="space-y-5">
      <SectionCard
        title="Thiết kế Quy trình & Biểu mẫu Phê duyệt (Lark Mind-Map)"
        subtitle="Thiết kế biểu mẫu 4 bước, vẽ sơ đồ nhánh điều kiện rẽ nhánh & kích hoạt Webhook tự động."
        headerRight={
          <button
            type="button"
            data-testid="admin-create-workflow-btn"
            onClick={openCreate}
            className="studio-btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={2} /> Tạo quy trình mới
          </button>
        }
      >
        <div className="space-y-3">
          {workflows.map((wf) => {
            const summary = wf.graph_summary || {};
            const previewLabels = summary.stepPreviewLabels?.length
              ? summary.stepPreviewLabels
              : (wf.steps || []).map((s: any) => s.step_name);
            return (
              <div
                key={wf.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <GitBranch className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.75} />
                    <span className="text-sm font-bold">{wf.name}</span>
                    <StatusBadge tone={wf.active ? 'success' : 'neutral'} label={wf.active ? 'Đang bật' : 'Tạm tắt'} />
                    <StatusBadge tone="accent" label={wf.group_name || 'Tài chính'} />
                    {Number(summary.branchCount || 0) > 0 && (
                      <StatusBadge tone="neutral" label={`${summary.branchCount} nhánh điều kiện`} tabular />
                    )}
                    {Number(summary.webhookCount || 0) > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 text-[#0F9D76] text-[10.5px] font-bold">
                        <Webhook className="w-3 h-3" /> {summary.webhookCount} Webhook
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">{wf.description || 'Quy trình phê duyệt nội bộ'}</p>
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    {previewLabels.map((lbl: string, idx: number) => (
                      <span key={idx} className="px-2 py-0.5 rounded-md bg-[var(--bg-surface-1)] border border-[var(--border-hairline)]">
                        {lbl}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid="wf-edit-btn"
                    onClick={() => openEdit(wf)}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" strokeWidth={1.75} /> Thiết kế luồng
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleting(wf)}
                    className="p-2 rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                    aria-label="Xóa quy trình"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </SectionCard>

      <WorkflowDesignerModal
        open={modalOpen}
        initialWorkflow={editing}
        users={users}
        onClose={() => setModalOpen(false)}
        onPublish={handlePublish}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        tone="danger"
        title="Xóa quy trình phê duyệt"
        description={`Xóa quy trình "${deleting?.name || ''}"? Các phiếu cũ vẫn giữ nguyên lịch sử duyệt.`}
        onConfirm={async () => {
          if (!deleting) return;
          await api.deleteWorkflowTemplate(deleting.id);
          setDeleting(null);
          await loadWorkflows();
          flash('Đã xóa quy trình');
        }}
      />
    </div>
  );
};
