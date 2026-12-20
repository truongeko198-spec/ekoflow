import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  DollarSign,
  Download,
  FileSignature,
  Forward,
  GitBranch,
  Laptop,
  MessageSquare,
  Paperclip,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  Undo2,
  UserCheck,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { api, formatDateShort, formatTimeShort, formatVnd, withAuthUrl } from '../api';
import { formatNumber } from '../utils/fmt';
import { evaluateWorkflowGraphClient } from '../utils/workflowClientEval';
import { WorkflowDesignerModal } from './admin/WorkflowDesignerModal';
import { EntityLinksPanel } from '../components/EntityLinksPanel';
import { EkoDropdown, MotionDrawer, StatusBadge } from '../components/ui';
import { vnTodayIso } from '../components/QuickTaskModal';
import type { ApprovalDelegation, ApprovalItem, CloudFile, User } from '../types';

interface ApprovalsViewProps {
  approvals: ApprovalItem[];
  users?: User[];
  cloudFiles?: CloudFile[];
  currentUserId: string;
  activeChannelId: string;
  getUser: (id: string | null | undefined) => User | null;
  canDecide: boolean;
  isAdmin?: boolean;
  onCreated: () => void;
  onRefreshChannels?: () => Promise<void> | void;
  onOpenChannel?: (channelId: string) => void;
  initialApprovalId?: string | null;
  onClearInitialApprovalId?: () => void;
  hasOlderApprovals?: boolean;
  onLoadOlderApprovals?: () => Promise<void>;
  onEnsureApproval?: (id: string) => Promise<ApprovalItem | null>;
}

const TEMPLATE_DEFS = [
  { type: 'leave', icon: CalendarClock },
  { type: 'expense', icon: DollarSign },
  { type: 'equipment', icon: Laptop },
  { type: 'contract', icon: FileSignature },
] as const;

export const ApprovalsView: React.FC<ApprovalsViewProps> = ({
  approvals,
  users = [],
  cloudFiles = [],
  currentUserId,
  activeChannelId,
  getUser,
  canDecide,
  isAdmin = false,
  onCreated,
  onRefreshChannels,
  onOpenChannel,
  hasOlderApprovals = false,
  onLoadOlderApprovals,
  onEnsureApproval,
  initialApprovalId,
  onClearInitialApprovalId,
}) => {
  const { t, i18n } = useTranslation('approvals');

  const templates = useMemo(
    () => [
      { type: TEMPLATE_DEFS[0].type, label: t('templates.leave'), icon: TEMPLATE_DEFS[0].icon },
      { type: TEMPLATE_DEFS[1].type, label: t('templates.expense'), icon: TEMPLATE_DEFS[1].icon },
      { type: TEMPLATE_DEFS[2].type, label: t('templates.equipment'), icon: TEMPLATE_DEFS[2].icon },
      { type: TEMPLATE_DEFS[3].type, label: t('templates.contract'), icon: TEMPLATE_DEFS[3].icon },
    ],
    [t],
  );

  const typeLabels: Record<string, string> = useMemo(
    () => ({
      leave: t('types.leave'),
      expense: t('types.expense'),
      equipment: t('types.equipment'),
      purchase: t('types.purchase'),
      contract: t('types.contract'),
      attendance_correction: t('types.attendance_correction'),
      ot: t('types.ot'),
      travel: t('types.travel'),
    }),
    [t],
  );

  function getStatusMeta(status: string): { tone: 'success' | 'danger' | 'warning' | 'neutral'; label: string } {
    if (status === 'approved') return { tone: 'success', label: t('status.approved') };
    if (status === 'rejected') return { tone: 'danger', label: t('status.rejected') };
    if (status === 'returned') return { tone: 'warning', label: t('status.returned') };
    if (status === 'cancel_pending') return { tone: 'warning', label: t('status.cancelPending') };
    if (status === 'cancelled') return { tone: 'neutral', label: t('status.cancelled') };
    if (status === 'withdrawn') return { tone: 'neutral', label: t('status.withdrawn') };
    return { tone: 'warning', label: t('status.pending') };
  }

  function printApprovalVoucher(ap: ApprovalItem, reqName: string, decName?: string) {
    const esc = (s: any) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const win = window.open('', '_blank', 'width=780,height=680');
    if (!win) return;
    const htmlLang = i18n.language || 'vi';
    win.document.write(`<!doctype html><html lang="${esc(htmlLang)}"><head><meta charset="utf-8"><title>${esc(t('print.docTitle', { title: ap.title }))}</title>
      <style>body{font-family:Inter,Arial,sans-serif;padding:32px;color:#0F172A;line-height:1.5}
      .hdr{border-bottom:2px solid #0B1F5C;padding-bottom:12px;margin-bottom:20px;display:flex;justify-content:space-between}
      h1{margin:0;font-size:20px;color:#0B1F5C} .row{margin:8px 0;font-size:13px} .lbl{color:#64748B;display:inline-block;width:150px}
      .sig{margin-top:48px;display:flex;justify-content:space-between;font-size:13px}</style></head><body>
      <div class="hdr"><div><h1>${esc(t('print.heading'))}</h1><div>${esc(t('print.voucherCode'))} ${esc(ap.id)}</div></div><div>${esc(t('print.createdAt'))} ${esc(formatDateShort(ap.created_at))}</div></div>
      <div class="row"><span class="lbl">${esc(t('print.titleLabel'))}</span><b>${esc(ap.title)}</b></div>
      <div class="row"><span class="lbl">${esc(t('print.typeLabel'))}</span>${esc(typeLabels[ap.type] || ap.type)}</div>
      <div class="row"><span class="lbl">${esc(t('print.requesterLabel'))}</span>${esc(reqName)}</div>
      <div class="row"><span class="lbl">${esc(t('print.statusLabel'))}</span><b>${esc(getStatusMeta(ap.status).label)}</b></div>
      ${ap.amount_vnd > 0 ? `<div class="row"><span class="lbl">${esc(t('print.amountLabel'))}</span><b>${esc(formatVnd(ap.amount_vnd))}</b></div>` : ''}
      ${ap.date_range ? `<div class="row"><span class="lbl">${esc(t('print.dateRangeLabel'))}</span>${esc(ap.date_range)}</div>` : ''}
      ${ap.reason ? `<div class="row"><span class="lbl">${esc(t('print.reasonLabel'))}</span>${esc(ap.reason)}</div>` : ''}
      ${decName ? `<div class="row"><span class="lbl">${esc(t('print.processorLabel'))}</span>${esc(decName)}</div>` : ''}
      <div class="sig"><div><b>${esc(t('print.requesterSig'))}</b><div>${esc(reqName)}</div></div><div><b>${esc(t('print.approverSig'))}</b><div>${esc(decName || '....................')}</div></div></div>
      <script>window.onload=()=>window.print();</script></body></html>`);
    win.document.close();
  }

  const [filterTab, setFilterTab] = useState<'pending' | 'mine' | 'cc' | 'done' | 'workflows'>('pending');
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedFlow, setSelectedFlow] = useState<any | null>(null);
  const [flowLoading, setFlowLoading] = useState(false);

  // Create Request Modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [reqType, setReqType] = useState('expense');
  const [workflowId, setWorkflowId] = useState<string>('');
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [customFields, setCustomFields] = useState<Record<string, any>>({});
  const [title, setTitle] = useState('');
  const [amountVnd, setAmountVnd] = useState('');
  const [dateRange, setDateRange] = useState('');
  const [reason, setReason] = useState('');
  const [ccUserIds, setCcUserIds] = useState<string[]>([]);
  const [ccPickerOpen, setCcPickerOpen] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<CloudFile[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Detail Actions state
  const [commentDraft, setCommentDraft] = useState('');
  const [decisionNote, setDecisionNote] = useState('');
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTargetId, setTransferTargetId] = useState('');
  const [addSignOpen, setAddSignOpen] = useState(false);
  const [addSignUserId, setAddSignUserId] = useState('');
  const [addSignPos, setAddSignPos] = useState<'before' | 'after'>('before');
  const [addSignReason, setAddSignReason] = useState('');
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReasonDraft, setCancelReasonDraft] = useState('');
  const [resubmitEditing, setResubmitEditing] = useState(false);
  const [resubmitTitle, setResubmitTitle] = useState('');
  const [resubmitAmount, setResubmitAmount] = useState('');
  const [resubmitDateRange, setResubmitDateRange] = useState('');
  const [resubmitReason, setResubmitReason] = useState('');

  // Workflow Builder Modal (Admin)
  const [wfModalOpen, setWfModalOpen] = useState(false);
  const [editingWf, setEditingWf] = useState<any | null>(null);

  // Delegation Drawer
  const [delegationOpen, setDelegationOpen] = useState(false);
  const [delegations, setDelegations] = useState<ApprovalDelegation[]>([]);
  const [delTargetId, setDelTargetId] = useState('');
  const [delStart, setDelStart] = useState(() => vnTodayIso(0));
  const [delEnd, setDelEnd] = useState(() => vnTodayIso(7));
  const [delNote, setDelNote] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  async function loadWorkflows() {
    try {
      const list = await api.getWorkflowTemplates(isAdmin);
      setWorkflows(Array.isArray(list) ? list : []);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : t('errors.loadWorkflows'));
    }
  }

  async function loadDelegations() {
    try {
      const list = await api.getApprovalDelegations();
      setDelegations(list || []);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : t('errors.loadDelegations'));
    }
  }

  useEffect(() => {
    loadWorkflows();
    loadDelegations();
  }, [isAdmin]);

  const activeWorkflows = useMemo(() => workflows.filter((w) => w.active !== false), [workflows]);
  const selectedWorkflow = useMemo(
    () => activeWorkflows.find((w) => w.id === workflowId) || null,
    [activeWorkflows, workflowId],
  );

  // Compute live flow preview for Create Modal using DAG Mind-Map graph + matched branches
  const liveEvalResult = useMemo(() => {
    if (!selectedWorkflow) {
      return {
        steps: [{ step_order: 1, step_name: t('preview.managerApprovalStep'), approver_label: t('preview.managerOrAdmin') }],
        matchedBranches: [] as string[],
        automations: [] as any[],
      };
    }
    const amt = Number(amountVnd) || 0;
    if (selectedWorkflow.process_graph && Array.isArray(selectedWorkflow.process_graph.nodes)) {
      const evaluated = evaluateWorkflowGraphClient(selectedWorkflow.process_graph, {
        amountVnd: amt,
        customFields,
        requesterId: currentUserId,
        settings: selectedWorkflow.settings,
      });
      const effSteps =
        evaluated.steps.length > 0
          ? evaluated.steps
          : [{ step_order: 1, step_name: t('preview.adminApprovalStep'), approver_role: 'admin' }];
      return {
        steps: effSteps.map((s: any, idx: number) => ({
          step_order: idx + 1,
          step_name: s.step_name || t('preview.stepNumber', { number: idx + 1 }),
          approver_label: s.approver_id
            ? getUser(s.approver_id)?.name || s.approver_id
            : s.approver_role === 'admin'
              ? t('roles.admin')
              : s.approver_role === 'hr'
                ? t('roles.hr')
                : t('roles.manager'),
        })),
        matchedBranches: evaluated.matchedBranches || [],
        automations: [...(evaluated.automations || []), ...(evaluated.webhooks || [])],
      };
    }
    const matched = (selectedWorkflow.steps || [])
      .filter((s: any) => Number(s.threshold_min_vnd || 0) <= amt)
      .sort((a: any, b: any) => Number(a.step_order) - Number(b.step_order))
      .filter((s: any) => s.approver_id !== currentUserId);
    const eff =
      matched.length > 0
        ? matched
        : [{ step_order: 1, step_name: t('preview.adminApprovalStep'), approver_role: 'admin' }];
    return {
      steps: eff.map((s: any, idx: number) => ({
        step_order: idx + 1,
        step_name: s.step_name || t('preview.stepNumber', { number: idx + 1 }),
        approver_label: s.approver_id
          ? getUser(s.approver_id)?.name || s.approver_id
          : s.approver_role === 'admin'
            ? t('roles.admin')
            : s.approver_role === 'hr'
              ? t('roles.hr')
              : t('roles.manager'),
      })),
      matchedBranches: [],
      automations: [],
    };
  }, [selectedWorkflow, amountVnd, customFields, currentUserId, getUser, t]);

  const livePreviewSteps = liveEvalResult.steps;

  const pendingList = useMemo(
    () => approvals.filter((a) => a.status === 'pending' || a.status === 'cancel_pending'),
    [approvals],
  );
  const mineList = useMemo(() => approvals.filter((a) => a.requester_id === currentUserId), [approvals, currentUserId]);
  const ccList = useMemo(
    () => approvals.filter((a) => Array.isArray(a.cc_user_ids) && a.cc_user_ids.includes(currentUserId)),
    [approvals, currentUserId],
  );
  const doneList = useMemo(
    () => approvals.filter((a) => a.status !== 'pending' && a.status !== 'cancel_pending'),
    [approvals],
  );

  const baseDisplayed =
    filterTab === 'pending'
      ? pendingList
      : filterTab === 'mine'
        ? mineList
        : filterTab === 'cc'
          ? ccList
          : filterTab === 'done'
            ? doneList
            : [];

  const displayed = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return baseDisplayed;
    return baseDisplayed.filter((ap) => {
      const reqName = getUser(ap.requester_id)?.name || '';
      return (
        String(ap.title || '').toLowerCase().includes(q) ||
        String(ap.reason || '').toLowerCase().includes(q) ||
        reqName.toLowerCase().includes(q)
      );
    });
  }, [baseDisplayed, searchQuery, getUser]);

  async function loadFlowDetail(approvalId: string) {
    setFlowLoading(true);
    setTransferOpen(false);
    setTransferTargetId('');
    setAddSignOpen(false);
    setAddSignUserId('');
    setAddSignReason('');
    setOverrideOpen(false);
    setOverrideReason('');
    setCancelModalOpen(false);
    setCancelReasonDraft('');
    setResubmitEditing(false);
    setDecisionNote('');
    try {
      const flow = await api.getApprovalFlow(approvalId);
      setSelectedFlow(flow);
    } catch {
      setSelectedFlow(null);
    } finally {
      setFlowLoading(false);
    }
  }

  // Keep master selection synchronized with displayed list on desktop
  useEffect(() => {
    if (filterTab === 'workflows') return;
    if (displayed.length === 0) {
      setSelectedId(null);
      setSelectedFlow(null);
      return;
    }
    const stillVisible = selectedId && displayed.some((a) => a.id === selectedId);
    const nextId = stillVisible ? selectedId : displayed[0].id;
    if (nextId !== selectedId) {
      setSelectedId(nextId);
    }
    loadFlowDetail(nextId!);
  }, [displayed, filterTab]);

  useEffect(() => {
    if (!initialApprovalId) return;
    const targetId = initialApprovalId;
    onClearInitialApprovalId?.();
    let cancelled = false;
    (async () => {
      let ap = approvals.find((a) => a.id === targetId) || null;
      if (!ap && onEnsureApproval) {
        ap = await onEnsureApproval(targetId).catch(() => null);
      }
      if (cancelled) return;
      if (ap) {
        if (ap.status !== 'pending') setFilterTab('done');
        else if (ap.requester_id === currentUserId) setFilterTab('mine');
        else setFilterTab('pending');
      } else if (filterTab === 'workflows') {
        setFilterTab('pending');
      }
      setSelectedId(targetId);
      void loadFlowDetail(targetId);
    })();
    return () => {
      cancelled = true;
    };
  }, [initialApprovalId]);

  const selectedApproval = useMemo(
    () => displayed.find((a) => a.id === selectedId) || selectedFlow?.approval || null,
    [displayed, selectedId, selectedFlow],
  );

  const colleagueOptions = useMemo(
    () =>
      users
        .filter((u) => u.active !== false && u.role_key !== 'guest' && u.id !== 'u-ekobot' && u.id !== currentUserId)
        .map((u) => ({ value: u.id, label: u.name, sublabel: u.department || u.role_key })),
    [users, currentUserId],
  );

  function openCreateWithType(type: string) {
    setReqType(type);
    setWorkflowId('');
    setCustomFields({});
    setCcUserIds([]);
    setAttachedFiles([]);
    setCcPickerOpen(false);
    setFilePickerOpen(false);
    setCreateOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const res = await api.requestApprovalFlow({
        workflow_id: selectedWorkflow?.id || undefined,
        type: selectedWorkflow?.type || reqType,
        title: title.trim(),
        amount_vnd: Number(amountVnd) || 0,
        date_range: dateRange.trim(),
        reason: reason.trim(),
        custom_fields: customFields,
        cc_user_ids: ccUserIds,
        cloud_files: attachedFiles,
        channel_id: activeChannelId || 'ch-general',
      });
      const createdId = res?.approval?.id || '';
      setTitle('');
      setAmountVnd('');
      setDateRange('');
      setReason('');
      setWorkflowId('');
      setCustomFields({});
      setCcUserIds([]);
      setAttachedFiles([]);
      setCreateOpen(false);
      onCreated();
      if (createdId) {
        setSelectedId(createdId);
        setFilterTab('pending');
      }
      notify(t('toast.requestSubmitted'));
    } catch (err: any) {
      notify(err?.message || t('errors.submitRequest'));
    } finally {
      setBusy(false);
    }
  }

  async function handleStepDecide(id: string, decision: 'approved' | 'rejected' | 'returned') {
    try {
      const updated = await api.decideApprovalStep(id, {
        decision,
        comment: decisionNote.trim() || (decision === 'approved' ? t('defaults.approvedComment') : ''),
      });
      setSelectedFlow(updated);
      setDecisionNote('');
      onCreated();
      notify(decision === 'approved' ? t('toast.stepApproved') : decision === 'returned' ? t('toast.stepReturned') : t('toast.stepRejected'));
    } catch (err: any) {
      notify(err?.message || t('errors.decideStep'));
    }
  }

  async function handleAdminOverrideDecide(id: string, decision: 'approved' | 'rejected') {
    if (!overrideReason.trim()) {
      notify(t('errors.overrideReasonRequired'));
      return;
    }
    try {
      const updated = await api.decideApprovalStep(id, {
        decision,
        comment: overrideReason.trim(),
        admin_override: true,
      });
      setSelectedFlow(updated);
      setOverrideOpen(false);
      setOverrideReason('');
      onCreated();
      notify(decision === 'approved' ? t('toast.overrideApproved') : t('toast.overrideRejected'));
    } catch (err: any) {
      notify(err?.message || t('errors.adminOverride'));
    }
  }

  async function handleAddSign(id: string) {
    if (!addSignUserId) {
      notify(t('errors.addSignUserRequired'));
      return;
    }
    if (!addSignReason.trim()) {
      notify(t('errors.addSignReasonRequired'));
      return;
    }
    try {
      const updated = await api.addSignApproval(id, {
        user_id: addSignUserId,
        position: addSignPos,
        reason: addSignReason.trim(),
      });
      setSelectedFlow(updated);
      setAddSignOpen(false);
      setAddSignUserId('');
      setAddSignReason('');
      onCreated();
      notify(t('toast.addSignAdded'));
    } catch (err: any) {
      notify(err?.message || t('errors.addSign'));
    }
  }

  async function handleRequestCancel(id: string) {
    if (!cancelReasonDraft.trim()) {
      notify(t('errors.cancelReasonRequired'));
      return;
    }
    try {
      const updated = await api.requestCancelApproval(id, { reason: cancelReasonDraft.trim() });
      setSelectedFlow(updated);
      setCancelModalOpen(false);
      setCancelReasonDraft('');
      onCreated();
      notify(t('toast.cancelRequested'));
    } catch (err: any) {
      notify(err?.message || t('errors.cancelRequest'));
    }
  }

  async function handleTransferStep(id: string) {
    if (!transferTargetId) {
      notify(t('errors.transferTargetRequired'));
      return;
    }
    try {
      const updated = await api.transferApprovalStep(id, {
        to_user_id: transferTargetId,
        comment: decisionNote.trim(),
      });
      setSelectedFlow(updated);
      setTransferOpen(false);
      setTransferTargetId('');
      setDecisionNote('');
      onCreated();
      notify(t('toast.transferred'));
    } catch (err: any) {
      notify(err?.message || t('errors.transfer'));
    }
  }

  async function handleWithdraw(id: string) {
    try {
      const updated = await api.withdrawApproval(id);
      setSelectedFlow(updated);
      onCreated();
      notify(t('toast.withdrawn'));
    } catch (err: any) {
      notify(err?.message || t('errors.withdraw'));
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedApproval?.id || !commentDraft.trim()) return;
    try {
      await api.addApprovalComment(selectedApproval.id, commentDraft.trim());
      setCommentDraft('');
      await loadFlowDetail(selectedApproval.id);
    } catch (err: any) {
      notify(err?.message || t('errors.addComment'));
    }
  }

  const activeSteps: any[] = selectedFlow?.steps || [];
  const activeComments: any[] = selectedFlow?.comments || [];
  const activeCcUsers: any[] = selectedFlow?.approval?.cc_users || [];
  const activeCloudFiles: any[] = selectedFlow?.approval?.cloud_files || selectedApproval?.cloud_files || [];
  const isMultiStep = activeSteps.length > 0;
  const canTakeDecision = Boolean(selectedFlow?.can_decide);
  const canAdminOverride = Boolean(selectedFlow?.can_admin_override);

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ background: 'var(--bg-canvas)', color: 'var(--text-primary)' }}>
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-6 z-50 px-3.5 py-2 rounded-[6px] bg-[#0B1F5C] text-white text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* Compact Lark-style Top Header & Filter Strip */}
      <header
        className="px-4 sm:px-6 pt-3 pb-2.5 border-b shrink-0 space-y-2.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-[7px] bg-[#0B1F5C] text-white flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-4 h-4" />
            </span>
            <h1 className="text-base font-extrabold tracking-tight">{t('header.title')}</h1>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <div
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] border"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                data-testid="approvals-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('header.searchPlaceholder')}
                className="bg-transparent outline-none text-xs w-36 sm:w-44"
              />
            </div>

            <button
              type="button"
              data-testid="approvals-export-csv-btn"
              onClick={async () => {
                try {
                  await api.downloadApprovalsCsv(filterTab === 'workflows' ? 'pending' : filterTab);
                  notify(t('toast.csvExported'));
                } catch (err: any) {
                  notify(err?.message || t('errors.csvExport'));
                }
              }}
              className="px-2.5 py-1.5 rounded-[6px] border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Download className="w-3.5 h-3.5" /> {t('header.exportCsv')}
            </button>

            <button
              type="button"
              data-testid="approvals-delegation-btn"
              onClick={() => setDelegationOpen(true)}
              className="px-2.5 py-1.5 rounded-[6px] border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <UserCheck className="w-3.5 h-3.5 text-[#0052FF]" /> {t('header.delegationBtn')}
            </button>

            <button
              type="button"
              data-testid="approvals-new-btn"
              onClick={() => openCreateWithType('expense')}
              className="studio-btn-primary rounded-[6px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {t('header.newRequestBtn')}
            </button>
          </div>
        </div>

        {/* Folder Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar text-xs">
          {[
            { id: 'pending', label: t('tabs.pending', { count: pendingList.length }) },
            { id: 'mine', label: t('tabs.mine', { count: mineList.length }) },
            { id: 'cc', label: t('tabs.cc', { count: ccList.length }) },
            { id: 'done', label: t('tabs.done', { count: doneList.length }) },
            ...(isAdmin ? [{ id: 'workflows', label: t('tabs.workflows', { count: workflows.length }) }] : []),
          ].map((tb) => {
            const active = filterTab === tb.id;
            return (
              <button
                key={tb.id}
                type="button"
                data-testid={`approvals-tab-${tb.id}`}
                onClick={() => setFilterTab(tb.id as any)}
                className={`px-3 py-1.5 rounded-[6px] font-semibold whitespace-nowrap cursor-pointer transition ${
                  active ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={active ? undefined : { color: 'var(--text-secondary)' }}
              >
                {tb.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Content Area: Workflow Builder Tab OR Split Master-Detail */}
      {filterTab === 'workflows' ? (
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-5xl mx-auto space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                {t('workflows.listTitle', { count: workflows.length })}
              </div>
              <button
                type="button"
                data-testid="wf-new-btn"
                onClick={() => {
                  setEditingWf(null);
                  setWfModalOpen(true);
                }}
                className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> {t('workflows.createBtn')}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {workflows.map((wf) => (
                <div
                  key={wf.id}
                  data-testid={`wf-card-${wf.id}`}
                  className="rounded-[8px] border p-4 space-y-3"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold truncate">{wf.name}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            wf.active ? 'bg-emerald-500/15 text-[#0E9F6E]' : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'
                          }`}
                        >
                          {wf.active ? t('workflows.active') : t('workflows.inactive')}
                        </span>
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {typeLabels[wf.type] || wf.type} · {t('workflows.stepsCount', { count: (wf.steps || []).length })}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        data-testid={`wf-edit-${wf.id}`}
                        onClick={() => {
                          setEditingWf(wf);
                          setWfModalOpen(true);
                        }}
                        className="px-2.5 py-1 rounded-[6px] border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <GitBranch className="w-3 h-3 text-[#0052FF]" /> {t('workflows.designFlowBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteWorkflowTemplate(wf.id);
                          await loadWorkflows();
                          notify(t('toast.workflowDeleted', { name: wf.name }));
                        }}
                        className="p-1.5 rounded-[6px] hover:bg-red-500/10 text-[#DC2626] cursor-pointer"
                        title={t('workflows.deleteTitle')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Step Chain Visualization */}
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                    {(wf.steps || []).map((st: any, idx: number) => (
                      <React.Fragment key={idx}>
                        <span
                          className="px-2 py-1 rounded-[6px] border font-medium"
                          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                        >
                          {st.step_name}
                          {Number(st.threshold_min_vnd || 0) > 0 && (
                            <span className="ml-1 text-[#0052FF] tabular-nums">
                              (&ge;{formatVnd(st.threshold_min_vnd)})
                            </span>
                          )}
                        </span>
                        {idx < (wf.steps || []).length - 1 && (
                          <ArrowRight className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex overflow-hidden">
          {/* Left Master List */}
          <aside
            className={`${selectedApproval ? 'hidden lg:flex' : 'flex'} w-full lg:w-[360px] shrink-0 flex-col border-r overflow-y-auto divide-y`}
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-sidebar)',
              ['--tw-divide-opacity' as any]: '0.6',
            }}
          >
            {displayed.length === 0 ? (
              <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('list.empty')}
              </div>
            ) : (
              displayed.map((ap) => {
                const active = selectedApproval?.id === ap.id;
                const reqUser = getUser(ap.requester_id);
                const meta = getStatusMeta(ap.status);
                const totalSteps = ap.total_steps || 1;
                const currentStep = ap.current_step || 1;
                return (
                  <button
                    key={ap.id}
                    type="button"
                    data-testid={`approval-card-${ap.id}`}
                    onClick={() => {
                      setSelectedId(ap.id);
                      loadFlowDetail(ap.id);
                    }}
                    className={`w-full text-left px-4 py-3 cursor-pointer transition space-y-1.5 border-b ${
                      active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <StatusBadge tone={meta.tone} label={meta.label} dot />
                        {totalSteps > 1 && (
                          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)] text-[10px] font-bold tabular-nums text-[#0052FF]">
                            {currentStep}/{totalSteps}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {formatDateShort(ap.created_at)}
                      </span>
                    </div>

                    <div className="text-[13px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                      {ap.title}
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                      <span className="truncate">{reqUser?.name || ap.requester_id}</span>
                      {ap.amount_vnd > 0 && (
                        <span className="font-num font-bold text-[#0052FF] shrink-0">
                          {formatVnd(ap.amount_vnd)}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
            {hasOlderApprovals && filterTab !== 'pending' && onLoadOlderApprovals && (
              <div className="p-3 text-center">
                <button
                  type="button"
                  data-testid="approvals-load-older"
                  disabled={loadingOlder}
                  onClick={async () => {
                    setLoadingOlder(true);
                    try {
                      await onLoadOlderApprovals();
                    } catch (err: any) {
                      notify(err?.message || t('list.loadOlderFailed'));
                    } finally {
                      setLoadingOlder(false);
                    }
                  }}
                  className="text-xs font-medium px-3 py-1.5 rounded-[6px] border disabled:opacity-60"
                  style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
                >
                  {loadingOlder ? t('list.loadingOlder') : t('list.loadOlder')}
                </button>
              </div>
            )}
          </aside>

          {/* Right Live Detail Pane */}
          <main
            data-testid="approval-detail-pane"
            className={`${selectedApproval ? 'flex' : 'hidden lg:flex'} flex-1 flex-col overflow-hidden`}
            style={{ background: 'var(--bg-canvas)' }}
          >
            {selectedApproval ? (
              <>
                {/* Detail Header */}
                <div
                  className="px-4 sm:px-6 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelectedId(null)}
                      className="lg:hidden p-1.5 rounded-[6px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusBadge
                          tone={getStatusMeta(selectedApproval.status).tone}
                          label={getStatusMeta(selectedApproval.status).label}
                          dot
                        />
                        <span className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                          {selectedApproval.id}
                        </span>
                      </div>
                      <h2 className="text-sm sm:text-base font-extrabold truncate mt-0.5">{selectedApproval.title}</h2>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    <button
                      type="button"
                      data-testid="approval-create-chat-btn"
                      onClick={async () => {
                        try {
                          const r = await api.createApprovalChat(selectedApproval.id);
                          await onRefreshChannels?.();
                          notify(t('toast.chatOpened'));
                          if (r?.channel?.id) onOpenChannel?.(r.channel.id);
                        } catch (err: any) {
                          notify(err?.message || t('errors.openChat'));
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-[#0052FF]" /> {t('detail.discussBtn')}
                    </button>

                    <button
                      type="button"
                      data-testid="approval-print-btn"
                      onClick={() => {
                        const reqU = getUser(selectedApproval.requester_id);
                        const decU = selectedApproval.decided_by ? getUser(selectedApproval.decided_by) : null;
                        printApprovalVoucher(selectedApproval, reqU?.name || selectedApproval.requester_id, decU?.name);
                      }}
                      className="px-2.5 py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      title={t('detail.printTitle')}
                    >
                      <Printer className="w-3.5 h-3.5" /> {t('detail.printBtn')}
                    </button>

                    {selectedApproval.requester_id === currentUserId &&
                      ['pending', 'returned'].includes(selectedApproval.status) && (
                        <button
                          type="button"
                          data-testid="approval-withdraw-btn"
                          onClick={() => handleWithdraw(selectedApproval.id)}
                          className="px-2.5 py-1.5 rounded-[6px] border border-red-500/30 text-[#DC2626] hover:bg-red-500/10 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Undo2 className="w-3.5 h-3.5" /> {t('detail.withdrawBtn')}
                        </button>
                      )}
                    {selectedApproval.requester_id === currentUserId &&
                      selectedApproval.status === 'approved' && (
                        <button
                          type="button"
                          data-testid="approval-request-cancel-btn"
                          onClick={() => {
                            setCancelModalOpen((v) => !v);
                            setCancelReasonDraft('');
                          }}
                          className="px-2.5 py-1.5 rounded-[6px] border border-amber-500/30 text-[#D97706] hover:bg-amber-500/10 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> {t('detail.requestCancelBtn')}
                        </button>
                      )}
                  </div>
                </div>

                {/* Scrollable Body */}
                <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
                  <div className="max-w-3xl space-y-5">
                    {/* Structured Key-Value Grid */}
                    <section
                      className="rounded-[8px] border p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                    >
                      <div>
                        <div className="text-[10.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                          {t('detail.requester')}
                        </div>
                        <div className="font-semibold mt-0.5">
                          {getUser(selectedApproval.requester_id)?.name || selectedApproval.requester_id}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                          {t('detail.typeOrWorkflow')}
                        </div>
                        <div className="font-semibold mt-0.5">
                          {selectedFlow?.workflow?.name || typeLabels[selectedApproval.type] || selectedApproval.type}
                        </div>
                      </div>
                      {selectedApproval.amount_vnd > 0 && (
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                            {t('detail.amount')}
                          </div>
                          <div className="font-num font-bold text-[#0052FF] text-sm mt-0.5">
                            {formatVnd(selectedApproval.amount_vnd)}
                          </div>
                        </div>
                      )}
                      {selectedApproval.date_range && (
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                            {t('detail.dateRange')}
                          </div>
                          <div className="font-semibold mt-0.5 tabular-nums">{selectedApproval.date_range}</div>
                        </div>
                      )}
                      {Object.entries(selectedFlow?.approval?.custom_fields || selectedApproval.custom_fields || {}).map(
                        ([k, v]) => (
                          <div key={k}>
                            <div className="text-[10.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                              {k}
                            </div>
                            <div className="font-semibold mt-0.5">{String(v)}</div>
                          </div>
                        ),
                      )}
                      {selectedApproval.reason && (
                        <div className="sm:col-span-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                          <div className="text-[10.5px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                            {t('detail.reason')}
                          </div>
                          <div className="mt-1 whitespace-pre-wrap leading-relaxed">{selectedApproval.reason}</div>
                        </div>
                      )}
                      {activeCcUsers.length > 0 && (
                        <div className="sm:col-span-2 pt-2 border-t flex items-center gap-2 flex-wrap" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                            {t('detail.cc')}
                          </span>
                          {activeCcUsers.map((cu: any) => (
                            <span
                              key={cu.id}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium"
                              style={{ background: 'var(--bg-surface-2)' }}
                            >
                              <span
                                className="w-4 h-4 rounded-full text-white text-[9px] font-bold flex items-center justify-center"
                                style={{ background: cu.avatar_color || '#0B1F5C' }}
                              >
                                {cu.avatar_initials || cu.name?.slice(0, 2)}
                              </span>
                              {cu.name}
                            </span>
                          ))}
                        </div>
                      )}
                      {activeCloudFiles.length > 0 && (
                        <div className="sm:col-span-2 pt-2 border-t flex items-center gap-2 flex-wrap" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                            {t('detail.attachments')}
                          </span>
                          {activeCloudFiles.map((cf: any) => (
                            <a
                              key={cf.id}
                              href={withAuthUrl(`/api/cloud/files/${cf.id}/content`)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border text-[11px] font-medium text-[#0052FF] hover:bg-[var(--accent-soft)]"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              <Paperclip className="w-3 h-3" /> {cf.name}
                            </a>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Vertical Timeline */}
                    <section
                      data-testid="approval-timeline"
                      className="rounded-[8px] border p-4 space-y-3"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="text-[11px] font-bold uppercase tracking-wide flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                        <GitBranch className="w-3.5 h-3.5 text-[#0052FF]" />
                        <span>
                          {t('timeline.title', {
                            summary: isMultiStep
                              ? t('timeline.stepsCount', { count: activeSteps.length })
                              : t('timeline.singleLevel'),
                          })}
                        </span>
                      </div>

                      {flowLoading ? (
                        <div className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>
                          {t('timeline.loading')}
                        </div>
                      ) : isMultiStep ? (
                        <div className="space-y-0">
                          {activeSteps.map((st, idx) => {
                            const done = st.status === 'approved';
                            const bad = st.status === 'rejected';
                            const ret = st.status === 'returned';
                            const isCurrent = st.status === 'pending' && selectedApproval.status === 'pending' && st.step_order === selectedApproval.current_step;
                            return (
                              <div key={st.id} className="flex gap-3 relative pb-4 last:pb-0">
                                {idx < activeSteps.length - 1 && (
                                  <span
                                    className="absolute left-[11px] top-6 bottom-0 w-0.5"
                                    style={{ background: done ? '#0E9F6E' : 'var(--border-subtle)' }}
                                  />
                                )}
                                <span
                                  className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 z-10 ${
                                    done
                                      ? 'bg-[#0E9F6E] text-white'
                                      : bad
                                        ? 'bg-[#DC2626] text-white'
                                        : isCurrent
                                          ? 'bg-[#0052FF] text-white'
                                          : 'bg-[var(--bg-surface-2)] border'
                                  }`}
                                  style={!done && !bad && !isCurrent ? { borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' } : undefined}
                                >
                                  {done ? <Check className="w-3.5 h-3.5" /> : bad ? <X className="w-3.5 h-3.5" /> : st.step_order}
                                </span>

                                <div className="flex-1 min-w-0 text-xs">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="font-bold">{st.step_name}</span>
                                      {st.multi_mode === 'and' && (
                                        <span className="px-1.5 py-0.5 rounded bg-[#0052FF]/10 text-[#0052FF] text-[10px] font-semibold">
                                          {t('timeline.consensusAnd')}
                                        </span>
                                      )}
                                      {st.node_type === 'add_sign' && (
                                        <span className="px-1.5 py-0.5 rounded bg-violet-500/12 text-violet-600 text-[10px] font-semibold">
                                          {t('timeline.addSignBadge')}
                                        </span>
                                      )}
                                      {st.override_by_name && (
                                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-[#D97706] text-[10px] font-semibold">
                                          {t('timeline.adminOverrideBadge')}
                                        </span>
                                      )}
                                      {Number(st.sla_hours || 0) > 0 && st.status === 'pending' && st.due_at && (
                                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)] text-[10px] font-num" style={{ color: Date.now() > Date.parse(st.due_at) ? '#DC2626' : 'var(--text-muted)' }}>
                                          {t('timeline.slaHours', { hours: st.sla_hours })}{' '}
                                          {Date.now() > Date.parse(st.due_at) ? `· ${t('timeline.slaOverdue')}` : ''}
                                        </span>
                                      )}
                                    </div>
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                        done
                                          ? 'bg-emerald-500/15 text-[#0E9F6E]'
                                          : bad
                                            ? 'bg-red-500/15 text-[#DC2626]'
                                            : ret
                                              ? 'bg-amber-500/15 text-[#D97706]'
                                              : st.status === 'skipped'
                                                ? 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'
                                                : isCurrent
                                                  ? 'bg-[#0052FF]/12 text-[#0052FF]'
                                                  : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {done
                                        ? t('timeline.stepStatus.approved')
                                        : bad
                                          ? t('timeline.stepStatus.rejected')
                                          : ret
                                            ? t('timeline.stepStatus.returned')
                                            : st.status === 'skipped'
                                              ? t('timeline.stepStatus.skipped')
                                              : isCurrent
                                                ? t('timeline.stepStatus.current')
                                                : t('timeline.stepStatus.waiting')}
                                    </span>
                                  </div>
                                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                                    {t('timeline.approverPrefix')}{' '}
                                    <b>
                                      {st.decided_by_name ||
                                        st.approver_name ||
                                        (st.approver_role === 'admin'
                                          ? t('roles.admin')
                                          : st.approver_role === 'hr'
                                            ? t('roles.hr')
                                            : st.approver_role || t('roles.manager'))}
                                    </b>
                                    {st.override_by_name && (
                                      <span className="ml-1.5 text-[#D97706]">
                                        {t('timeline.overriddenBy', { name: st.override_by_name })}
                                      </span>
                                    )}
                                    {st.decided_at && <span className="ml-2 tabular-nums">· {formatDateShort(st.decided_at)} {formatTimeShort(st.decided_at)}</span>}
                                  </div>
                                  {st.comment && (
                                    <div className="mt-1 px-2.5 py-1.5 rounded-[6px] text-[11px]" style={{ background: 'var(--bg-surface-2)' }}>
                                      “{st.comment}”
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="flex items-center justify-between text-xs">
                          <span>
                            <b>
                              {selectedApproval.decided_by
                                ? getUser(selectedApproval.decided_by)?.name || selectedApproval.decided_by
                                : t('timeline.awaitingAction')}
                            </b>
                          </span>
                          <StatusBadge tone={getStatusMeta(selectedApproval.status).tone} label={getStatusMeta(selectedApproval.status).label} />
                        </div>
                      )}
                    </section>

                    {cancelModalOpen && selectedApproval.status === 'approved' && (
                      <section
                        className="rounded-[8px] border border-amber-500/40 p-4 space-y-2.5"
                        style={{ background: 'var(--bg-surface-1)' }}
                      >
                        <div className="text-xs font-bold text-[#D97706]">{t('cancelModal.title')}</div>
                        <input
                          type="text"
                          value={cancelReasonDraft}
                          onChange={(e) => setCancelReasonDraft(e.target.value)}
                          placeholder={t('cancelModal.placeholder')}
                          className="studio-input w-full px-3 py-2 rounded-[6px] text-xs"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setCancelModalOpen(false)}
                            className="px-3 py-1.5 rounded-[6px] border text-xs cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            {t('cancelModal.closeBtn')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRequestCancel(selectedApproval.id)}
                            className="px-3 py-1.5 rounded-[6px] bg-[#D97706] text-white text-xs font-semibold cursor-pointer"
                          >
                            {t('cancelModal.submitBtn')}
                          </button>
                        </div>
                      </section>
                    )}

                    {/* Decision / Transfer / Add-Sign Action Bar */}
                    {canTakeDecision && (
                      <section
                        className="rounded-[8px] border p-4 space-y-3"
                        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                      >
                        <input
                          type="text"
                          value={decisionNote}
                          onChange={(e) => setDecisionNote(e.target.value)}
                          placeholder={t('actions.notePlaceholder')}
                          className="studio-input w-full px-3 py-2 rounded-[6px] text-xs"
                        />

                        {transferOpen && (
                          <div
                            className="p-3 rounded-[6px] border flex flex-wrap items-center gap-2"
                            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                          >
                            <div className="flex-1 min-w-[180px]">
                              <EkoDropdown
                                dataTestId="approval-transfer-user"
                                value={transferTargetId}
                                placeholder={t('actions.transferPlaceholder')}
                                onChange={setTransferTargetId}
                                options={colleagueOptions.filter((o) => o.value !== selectedApproval.requester_id)}
                              />
                            </div>
                            <button
                              type="button"
                              data-testid="approval-transfer-confirm"
                              onClick={() => handleTransferStep(selectedApproval.id)}
                              className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs font-semibold cursor-pointer"
                            >
                              {t('actions.transferConfirmBtn')}
                            </button>
                          </div>
                        )}

                        {addSignOpen && (
                          <div
                            className="p-3 rounded-[6px] border space-y-2.5"
                            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                          >
                            <div className="text-[11px] font-bold">{t('actions.addSignTitle')}</div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <EkoDropdown
                                dataTestId="approval-addsign-user"
                                value={addSignUserId}
                                placeholder={t('actions.addSignUserPlaceholder')}
                                onChange={setAddSignUserId}
                                options={colleagueOptions.filter((o) => o.value !== selectedApproval.requester_id)}
                              />
                              <select
                                value={addSignPos}
                                onChange={(e) => setAddSignPos(e.target.value as 'before' | 'after')}
                                className="studio-input px-2.5 py-1.5 rounded-[6px] text-xs"
                              >
                                <option value="before">{t('actions.addSignBefore')}</option>
                                <option value="after">{t('actions.addSignAfter')}</option>
                              </select>
                            </div>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={addSignReason}
                                onChange={(e) => setAddSignReason(e.target.value)}
                                placeholder={t('actions.addSignReasonPlaceholder')}
                                className="studio-input flex-1 px-2.5 py-1.5 rounded-[6px] text-xs"
                              />
                              <button
                                type="button"
                                data-testid="approval-addsign-confirm"
                                onClick={() => void handleAddSign(selectedApproval.id)}
                                className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs font-semibold cursor-pointer"
                              >
                                {t('actions.addSignConfirmBtn')}
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 flex-wrap">
                          {selectedApproval.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                data-testid="approval-addsign-toggle"
                                onClick={() => {
                                  setAddSignOpen((v) => !v);
                                  setTransferOpen(false);
                                }}
                                className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                <UserPlus className="w-3.5 h-3.5 text-[#0052FF]" /> {t('actions.addSignBtn')}
                              </button>
                              <button
                                type="button"
                                data-testid="approval-transfer-toggle"
                                onClick={() => {
                                  setTransferOpen((v) => !v);
                                  setAddSignOpen(false);
                                }}
                                className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                <Forward className="w-3.5 h-3.5 text-[#0052FF]" /> {t('actions.transferBtn')}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStepDecide(selectedApproval.id, 'returned')}
                                className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold text-[#D97706] hover:bg-amber-500/10 flex items-center gap-1 cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                <RotateCcw className="w-3.5 h-3.5" /> {t('actions.returnBtn')}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            data-testid={`approval-reject-${selectedApproval.id}`}
                            onClick={() => handleStepDecide(selectedApproval.id, 'rejected')}
                            className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold text-[#DC2626] hover:bg-red-500/10 flex items-center gap-1 cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <XCircle className="w-3.5 h-3.5" />{' '}
                            {selectedApproval.status === 'cancel_pending' ? t('actions.rejectCancelBtn') : t('actions.rejectBtn')}
                          </button>
                          <button
                            type="button"
                            data-testid={`approval-approve-${selectedApproval.id}`}
                            onClick={() => handleStepDecide(selectedApproval.id, 'approved')}
                            className="px-3.5 py-1.5 rounded-[6px] bg-[#0E9F6E] hover:bg-[#059669] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />{' '}
                            {selectedApproval.status === 'cancel_pending' ? t('actions.approveCancelBtn') : t('actions.approveBtn')}
                          </button>
                        </div>
                      </section>
                    )}

                    {/* Explicit Admin Override Panel */}
                    {canAdminOverride && !canTakeDecision && selectedApproval.status === 'pending' && (
                      <section
                        className="rounded-[8px] border border-amber-500/40 p-4 space-y-2.5"
                        style={{ background: 'var(--bg-surface-1)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-[#D97706]">
                            <ShieldAlert className="w-4 h-4" /> {t('override.title')}
                          </div>
                          {!overrideOpen && (
                            <button
                              type="button"
                              data-testid="approval-admin-override-open"
                              onClick={() => setOverrideOpen(true)}
                              className="px-2.5 py-1 rounded-[6px] border border-amber-500/40 text-xs font-semibold text-[#D97706] cursor-pointer"
                            >
                              {t('override.openBtn')}
                            </button>
                          )}
                        </div>
                        {overrideOpen && (
                          <div className="space-y-2">
                            <input
                              type="text"
                              value={overrideReason}
                              onChange={(e) => setOverrideReason(e.target.value)}
                              placeholder={t('override.placeholder')}
                              className="studio-input w-full px-3 py-2 rounded-[6px] text-xs"
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setOverrideOpen(false)}
                                className="px-3 py-1.5 rounded-[6px] border text-xs cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                {t('override.cancelBtn')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleAdminOverrideDecide(selectedApproval.id, 'rejected')}
                                className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold text-[#DC2626] cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                {t('override.rejectBtn')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleAdminOverrideDecide(selectedApproval.id, 'approved')}
                                className="px-3 py-1.5 rounded-[6px] bg-[#D97706] text-white text-xs font-semibold cursor-pointer"
                              >
                                {t('override.approveBtn')}
                              </button>
                            </div>
                          </div>
                        )}
                      </section>
                    )}

                    {selectedApproval.status === 'returned' && selectedApproval.requester_id === currentUserId && (
                      <section
                        className="rounded-[8px] border p-4 space-y-3"
                        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                      >
                        {resubmitEditing ? (
                          <div className="space-y-2.5 text-xs">
                            <div className="font-bold">{t('resubmit.title')}</div>
                            <input
                              type="text"
                              value={resubmitTitle}
                              onChange={(e) => setResubmitTitle(e.target.value)}
                              placeholder={t('resubmit.titlePlaceholder')}
                              className="studio-input w-full px-3 py-1.5 rounded-[6px]"
                            />
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="number"
                                value={resubmitAmount}
                                onChange={(e) => setResubmitAmount(e.target.value)}
                                placeholder={t('resubmit.amountPlaceholder')}
                                className="studio-input px-3 py-1.5 rounded-[6px] font-num"
                              />
                              <input
                                type="text"
                                value={resubmitDateRange}
                                onChange={(e) => setResubmitDateRange(e.target.value)}
                                placeholder={t('resubmit.dateRangePlaceholder')}
                                className="studio-input px-3 py-1.5 rounded-[6px]"
                              />
                            </div>
                            <textarea
                              rows={2}
                              value={resubmitReason}
                              onChange={(e) => setResubmitReason(e.target.value)}
                              placeholder={t('resubmit.reasonPlaceholder')}
                              className="studio-input w-full px-3 py-1.5 rounded-[6px]"
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setResubmitEditing(false)}
                                className="px-3 py-1.5 rounded-[6px] border text-xs cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                {t('resubmit.cancelBtn')}
                              </button>
                              <button
                                type="button"
                                data-testid={`approval-resubmit-${selectedApproval.id}`}
                                onClick={async () => {
                                  try {
                                    const updated = await api.resubmitApproval(selectedApproval.id, {
                                      title: resubmitTitle.trim() || selectedApproval.title,
                                      amount_vnd: Number(resubmitAmount || 0),
                                      date_range: resubmitDateRange.trim(),
                                      reason: resubmitReason.trim(),
                                    });
                                    setSelectedFlow(updated);
                                    setResubmitEditing(false);
                                    onCreated();
                                    notify(t('toast.resubmittedEdited'));
                                  } catch (err: any) {
                                    notify(err?.message || t('errors.resubmit'));
                                  }
                                }}
                                className="studio-btn-primary px-3.5 py-1.5 rounded-[6px] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" /> {t('resubmit.saveAndResubmitBtn')}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setResubmitTitle(selectedApproval.title || '');
                                setResubmitAmount(String(selectedApproval.amount_vnd || 0));
                                setResubmitDateRange(selectedApproval.date_range || '');
                                setResubmitReason(selectedApproval.reason || '');
                                setResubmitEditing(true);
                              }}
                              className="px-3 py-1.5 rounded-[6px] border text-xs font-semibold cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              {t('resubmit.editContentBtn')}
                            </button>
                            <button
                              type="button"
                              data-testid={`approval-resubmit-${selectedApproval.id}`}
                              onClick={async () => {
                                try {
                                  const updated = await api.resubmitApproval(selectedApproval.id, {});
                                  setSelectedFlow(updated);
                                  onCreated();
                                  notify(t('toast.resubmittedQuick'));
                                } catch (err: any) {
                                  notify(err?.message || t('errors.resubmit'));
                                }
                              }}
                              className="studio-btn-primary px-3.5 py-1.5 rounded-[6px] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" /> {t('resubmit.quickResubmitBtn')}
                            </button>
                          </div>
                        )}
                      </section>
                    )}

                    {/* Cross-Module Knowledge Links */}
                    <section
                      className="rounded-[8px] border px-4 py-3"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                    >
                      <EntityLinksPanel entityType="approval" entityId={selectedApproval.id} />
                    </section>

                    {/* Inline Discussion Comments */}
                    <section
                      className="rounded-[8px] border p-4 space-y-3"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="text-[11px] font-bold uppercase tracking-wide flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                        <MessageSquare className="w-3.5 h-3.5" /> {t('comments.title', { count: activeComments.length })}
                      </div>
                      <div className="space-y-1.5 max-h-48 overflow-y-auto">
                        {activeComments.length === 0 ? (
                          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                            {t('comments.empty')}
                          </div>
                        ) : (
                          activeComments.map((c: any) => (
                            <div key={c.id} className="px-3 py-2 rounded-[6px] text-xs" style={{ background: 'var(--bg-surface-2)' }}>
                              <span className="font-bold">{c.user_name}:</span> {c.content}
                            </div>
                          ))
                        )}
                      </div>
                      <form onSubmit={handleAddComment} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={commentDraft}
                          onChange={(e) => setCommentDraft(e.target.value)}
                          placeholder={t('comments.placeholder')}
                          className="studio-input flex-1 px-3 py-1.5 rounded-[6px] text-xs"
                        />
                        <button
                          type="submit"
                          className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Send className="w-3 h-3" /> {t('comments.sendBtn')}
                        </button>
                      </form>
                    </section>
                  </div>
                </div>
              </>
            ) : (
              <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center">
                <div className="w-12 h-12 rounded-2xl bg-[#0B1F5C]/8 text-[#0052FF] flex items-center justify-center">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t('detail.emptySelection')}
                </div>
              </div>
            )}
          </main>
        </div>
      )}

      {/* Smart Create Request Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B1F5C]/45"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-[10px] border shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-xs"
            style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
          >
            <div
              className="px-4 py-3 border-b flex items-center justify-between shrink-0"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <span className="font-bold text-sm">{t('createModal.title')}</span>
              <button type="button" onClick={() => setCreateOpen(false)} className="p-1 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto flex-1">
              {/* Quick 4-Pill Type Bar (Monochrome EkoTech Craft) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {templates.map((tpl) => {
                  const Icon = tpl.icon;
                  const active = !selectedWorkflow && reqType === tpl.type;
                  return (
                    <button
                      key={tpl.type}
                      type="button"
                      onClick={() => {
                        setWorkflowId('');
                        setReqType(tpl.type);
                      }}
                      className={`px-2.5 py-2 rounded-[6px] border flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer transition ${
                        active ? 'border-[#0052FF] bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
                      }`}
                      style={active ? undefined : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tpl.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-semibold">{t('createModal.workflowLabel')}</label>
                <EkoDropdown
                  dataTestId="approval-wf-dropdown"
                  value={workflowId}
                  onChange={(wid) => {
                    setWorkflowId(wid);
                    const wf = activeWorkflows.find((w) => w.id === wid);
                    if (wf?.type) setReqType(wf.type);
                  }}
                  options={[
                    { value: '', label: t('createModal.quickSingleLevel') },
                    ...activeWorkflows.map((w) => ({
                      value: w.id,
                      label: t('createModal.workflowOption', { name: w.name, count: w.steps?.length || 1 }),
                    })),
                  ]}
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-semibold">{t('createModal.titleLabel')}</label>
                <input
                  type="text"
                  required
                  autoFocus
                  data-testid="approval-title-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('createModal.titlePlaceholder')}
                  className="studio-input w-full rounded-xl px-3 py-2"
                />
              </div>

              {(selectedWorkflow?.form_schema || []).map((field: any) => {
                if (field.type === 'description') {
                  return (
                    <div key={field.key} className="p-2.5 rounded-lg bg-[#F0F5FF] text-[#0B1F5C] text-[11px]">
                      <b>{field.label}</b>
                      {field.placeholder && <div className="opacity-80 mt-0.5">{field.placeholder}</div>}
                    </div>
                  );
                }
                if (field.type === 'formula') {
                  const nums = (selectedWorkflow?.form_schema || [])
                    .filter((sf: any) => sf.type === 'number' || sf.type === 'amount')
                    .map((sf: any) => Number(customFields[sf.key]) || 0);
                  const computed =
                    field.formula_op === 'multiply'
                      ? nums.reduce((a: number, b: number) => a * b, nums.length ? 1 : 0)
                      : nums.reduce((a: number, b: number) => a + b, 0);
                  return (
                    <div key={field.key} className="space-y-1">
                      <label className="block text-[11px] font-semibold">{t('createModal.formulaAuto', { label: field.label })}</label>
                      <div className="px-3 py-2 rounded-xl border font-num font-bold text-[#0052FF]" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}>
                        {formatNumber(computed)}
                      </div>
                    </div>
                  );
                }
                if (field.type === 'multi_select') {
                  const selectedArr: string[] = Array.isArray(customFields[field.key]) ? customFields[field.key] : [];
                  return (
                    <div key={field.key} className="space-y-1">
                      <label className="block text-[11px] font-semibold">
                        {field.label} {field.required ? '*' : ''}
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {(field.options || []).map((opt: string) => {
                          const on = selectedArr.includes(opt);
                          return (
                            <button
                              key={opt}
                              type="button"
                              onClick={() =>
                                setCustomFields((prev) => ({
                                  ...prev,
                                  [field.key]: on ? selectedArr.filter((x) => x !== opt) : [...selectedArr, opt],
                                }))
                              }
                              className={`px-2.5 py-1 rounded-full border text-[11px] font-medium cursor-pointer ${
                                on ? 'bg-[#0052FF] text-white border-[#0052FF]' : 'bg-[var(--bg-surface-2)]'
                              }`}
                              style={!on ? { borderColor: 'var(--border-subtle)' } : undefined}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                }
                if (field.type === 'date_range') {
                  const span = customFields[field.key] && typeof customFields[field.key] === 'object' ? customFields[field.key] : { from: '', to: '' };
                  return (
                    <div key={field.key} className="space-y-1">
                      <label className="block text-[11px] font-semibold">
                        {field.label} {field.required ? '*' : ''}
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="date"
                          required={Boolean(field.required)}
                          value={span.from || ''}
                          onChange={(e) => setCustomFields((p) => ({ ...p, [field.key]: { ...span, from: e.target.value } }))}
                          className="studio-input rounded-xl px-2.5 py-1.5 tabular-nums"
                        />
                        <input
                          type="date"
                          required={Boolean(field.required)}
                          value={span.to || ''}
                          onChange={(e) => setCustomFields((p) => ({ ...p, [field.key]: { ...span, to: e.target.value } }))}
                          className="studio-input rounded-xl px-2.5 py-1.5 tabular-nums"
                        />
                      </div>
                    </div>
                  );
                }
                if (field.type === 'table') {
                  const cols: string[] =
                    Array.isArray(field.columns) && field.columns.length
                      ? field.columns
                      : [
                          t('createModal.defaultTableCols.item'),
                          t('createModal.defaultTableCols.quantity'),
                          t('createModal.defaultTableCols.total'),
                        ];
                  const rows: Record<string, string>[] = Array.isArray(customFields[field.key]) && customFields[field.key].length ? customFields[field.key] : [{}];
                  return (
                    <div key={field.key} className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-semibold">
                          {field.label} {field.required ? '*' : ''}
                        </label>
                        <button
                          type="button"
                          onClick={() => setCustomFields((p) => ({ ...p, [field.key]: [...rows, {}] }))}
                          className="text-[11px] font-bold text-[#0052FF] cursor-pointer"
                        >
                          {t('createModal.addRowBtn')}
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {rows.map((r, rIdx) => (
                          <div key={rIdx} className="grid gap-1.5 items-center" style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr)) auto` }}>
                            {cols.map((colName) => (
                              <input
                                key={colName}
                                placeholder={colName}
                                value={r[colName] || ''}
                                onChange={(e) =>
                                  setCustomFields((p) => ({
                                    ...p,
                                    [field.key]: rows.map((rr, ri) => (ri === rIdx ? { ...rr, [colName]: e.target.value } : rr)),
                                  }))
                                }
                                className="studio-input rounded-lg px-2 py-1 text-[11px]"
                              />
                            ))}
                            {rows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setCustomFields((p) => ({ ...p, [field.key]: rows.filter((_, ri) => ri !== rIdx) }))}
                                className="p-1 text-[#DC2626] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={field.key} className="space-y-1">
                    <label className="block text-[11px] font-semibold">
                      {field.label} {field.required ? '*' : ''}
                    </label>
                    {field.type === 'select' ? (
                      <EkoDropdown
                        value={customFields[field.key] || ''}
                        placeholder={t('createModal.selectPlaceholder')}
                        onChange={(val) => setCustomFields((prev) => ({ ...prev, [field.key]: val }))}
                        options={(field.options || []).map((opt: string) => ({ value: opt, label: opt }))}
                      />
                    ) : field.type === 'user' ? (
                      <EkoDropdown
                        value={customFields[field.key] || ''}
                        placeholder={t('createModal.selectUserPlaceholder')}
                        onChange={(val) => setCustomFields((prev) => ({ ...prev, [field.key]: val }))}
                        options={colleagueOptions}
                      />
                    ) : field.type === 'textarea' ? (
                      <textarea
                        rows={2}
                        required={Boolean(field.required)}
                        placeholder={field.placeholder || ''}
                        value={customFields[field.key] || ''}
                        onChange={(e) => setCustomFields((prev) => ({ ...prev, [field.key]: e.target.value }))}
                        className="studio-input w-full rounded-xl px-3 py-2 resize-none"
                      />
                    ) : (
                      <input
                        type={field.type === 'number' || field.type === 'amount' ? 'number' : field.type === 'date' ? 'date' : field.type === 'phone' ? 'tel' : 'text'}
                        required={Boolean(field.required)}
                        placeholder={field.placeholder || ''}
                        value={customFields[field.key] || ''}
                        onChange={(e) => setCustomFields((prev) => ({ ...prev, [field.key]: e.target.value }))}
                        className="studio-input w-full rounded-xl px-3 py-2"
                      />
                    )}
                  </div>
                );
              })}

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold">{t('createModal.amountLabel')}</label>
                  <input
                    type="number"
                    min={0}
                    data-testid="approval-amount-input"
                    value={amountVnd}
                    onChange={(e) => setAmountVnd(e.target.value)}
                    placeholder="0"
                    className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold">{t('createModal.dateRangeLabel')}</label>
                  <input
                    type="text"
                    value={dateRange}
                    onChange={(e) => setDateRange(e.target.value)}
                    placeholder={vnTodayIso(0)}
                    className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-semibold">{t('createModal.reasonLabel')}</label>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t('createModal.reasonPlaceholder')}
                  className="studio-input w-full rounded-xl px-3 py-2 resize-none"
                />
              </div>

              {/* CC Recipients & Cloud Attachment Pills */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="approval-cc-picker-btn"
                  onClick={() => setCcPickerOpen((v) => !v)}
                  className="px-2.5 py-1 rounded-[6px] border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {t('createModal.ccPickerBtn', { count: ccUserIds.length })}
                </button>
                <button
                  type="button"
                  onClick={() => setFilePickerOpen((v) => !v)}
                  className="px-2.5 py-1 rounded-[6px] border text-[11px] font-semibold hover:bg-[var(--bg-hover)] flex items-center gap-1 cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Paperclip className="w-3 h-3" /> {t('createModal.attachDriveBtn', { count: attachedFiles.length })}
                </button>
              </div>

              {ccPickerOpen && (
                <div className="p-2 rounded-[8px] border flex flex-wrap gap-1.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}>
                  {colleagueOptions.map((u) => {
                    const checked = ccUserIds.includes(u.value);
                    return (
                      <button
                        key={u.value}
                        type="button"
                        onClick={() =>
                          setCcUserIds((prev) =>
                            checked ? prev.filter((x) => x !== u.value) : [...prev, u.value],
                          )
                        }
                        className={`px-2 py-1 rounded-full text-[11px] font-medium cursor-pointer border ${
                          checked ? 'bg-[#0052FF] text-white border-[#0052FF]' : 'bg-[var(--bg-surface-1)]'
                        }`}
                        style={!checked ? { borderColor: 'var(--border-subtle)' } : undefined}
                      >
                        {u.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {filePickerOpen && (
                <div className="p-2 rounded-[8px] border max-h-32 overflow-y-auto space-y-1" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}>
                  {cloudFiles.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('createModal.emptyDrive')}
                    </div>
                  ) : (
                    cloudFiles.slice(0, 12).map((cf) => {
                      const picked = attachedFiles.some((x) => x.id === cf.id);
                      return (
                        <button
                          key={cf.id}
                          type="button"
                          onClick={() =>
                            setAttachedFiles((prev) =>
                              picked ? prev.filter((x) => x.id !== cf.id) : [...prev, cf],
                            )
                          }
                          className={`w-full px-2 py-1 rounded-[4px] text-left flex items-center justify-between text-[11px] cursor-pointer ${
                            picked ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span className="truncate">{cf.name}</span>
                          {picked && <Check className="w-3 h-3 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {/* Live Visual Flow Preview */}
              <div
                data-testid="approval-live-flow-preview"
                className="p-3 rounded-[8px] border space-y-2"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <span>{t('createModal.livePreviewTitle', { count: livePreviewSteps.length })}</span>
                  {liveEvalResult.matchedBranches.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-[#0F9D76] normal-case">
                      {t('createModal.matchedBranches', { branches: liveEvalResult.matchedBranches.join(' · ') })}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {livePreviewSteps.map((s: any, idx: number) => (
                    <React.Fragment key={s.step_order}>
                      <div
                        className="px-2.5 py-1 rounded-[6px] border text-[11px]"
                        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
                      >
                        <span className="font-bold text-[#0052FF] mr-1">{s.step_order}.</span>
                        <span className="font-semibold">{s.step_name}</span>
                        <span className="ml-1 opacity-70">({s.approver_label})</span>
                      </div>
                      {idx < livePreviewSteps.length - 1 && (
                        <ArrowRight className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </React.Fragment>
                  ))}
                </div>
                {liveEvalResult.automations.length > 0 && (
                  <div className="text-[11px] font-medium text-[#0052FF]">
                    {t('createModal.automations', { list: liveEvalResult.automations.map((a: any) => a.label).join(' · ') })}
                  </div>
                )}
              </div>
            </div>

            <div
              className="px-4 py-3 border-t flex justify-end gap-2 shrink-0"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3.5 py-1.5 rounded-[6px] border text-xs font-semibold cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('createModal.cancelBtn')}
              </button>
              <button
                type="submit"
                disabled={busy}
                data-testid="approval-submit-btn"
                className="studio-btn-primary px-4 py-1.5 rounded-[6px] text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {busy ? t('createModal.submittingBtn') : t('createModal.submitBtn')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Unified Non-Code 4-Step Lark Mind-Map Studio */}
      <WorkflowDesignerModal
        open={wfModalOpen}
        initialWorkflow={editingWf}
        users={users}
        onClose={() => {
          setWfModalOpen(false);
          setEditingWf(null);
        }}
        onPublish={async (payload) => {
          if (editingWf) {
            await api.updateWorkflowTemplate(editingWf.id, payload);
            notify(t('toast.workflowUpdated'));
          } else {
            await api.createWorkflowTemplate(payload);
            notify(t('toast.workflowCreated'));
          }
          await loadWorkflows();
        }}
      />

      {/* Delegation Drawer */}
      <MotionDrawer
        open={delegationOpen}
        onClose={() => setDelegationOpen(false)}
        title={t('delegation.drawerTitle')}
        dataTestId="approvals-delegation-drawer"
      >
        <div className="p-5 space-y-5 text-xs">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!delTargetId) {
                notify(t('errors.delegationUserRequired'));
                return;
              }
              try {
                await api.createApprovalDelegation({
                  delegate_to_id: delTargetId,
                  start_date: delStart,
                  end_date: delEnd,
                  note: delNote,
                });
                setDelTargetId('');
                setDelNote('');
                await loadDelegations();
                notify(t('toast.delegationSaved'));
              } catch (err: any) {
                notify(err?.message || t('errors.createDelegation'));
              }
            }}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-4 space-y-3"
          >
            <div className="font-bold">{t('delegation.createTitle')}</div>
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold">{t('delegation.targetLabel')}</label>
              <EkoDropdown
                dataTestId="delegation-user-dropdown"
                value={delTargetId}
                placeholder={t('delegation.targetPlaceholder')}
                onChange={setDelTargetId}
                options={colleagueOptions}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">{t('delegation.fromDateLabel')}</label>
                <input type="date" value={delStart} onChange={(e) => setDelStart(e.target.value)} className="studio-input w-full rounded-xl px-2.5 py-1.5 tabular-nums" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">{t('delegation.toDateLabel')}</label>
                <input type="date" value={delEnd} onChange={(e) => setDelEnd(e.target.value)} className="studio-input w-full rounded-xl px-2.5 py-1.5 tabular-nums" />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('delegation.noteLabel')}</label>
              <input type="text" value={delNote} onChange={(e) => setDelNote(e.target.value)} placeholder={t('delegation.notePlaceholder')} className="studio-input w-full rounded-xl px-3 py-2" />
            </div>
            <button type="submit" className="studio-btn-primary w-full py-2 rounded-xl font-semibold cursor-pointer">
              {t('delegation.activateBtn')}
            </button>
          </form>

          <div className="space-y-2">
            <div className="font-bold text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              {t('delegation.activeListTitle', { count: delegations.length })}
            </div>
            {delegations.length === 0 ? (
              <div className="text-[11px] text-[var(--text-muted)] py-4 text-center">{t('delegation.empty')}</div>
            ) : (
              delegations.map((d) => (
                <div key={d.id} className="rounded-xl border border-[var(--border-hairline)] p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold">
                      {d.delegator_name || d.delegator_id} → {d.delegate_to_name || d.delegate_to_id}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {d.start_date} – {d.end_date} {d.note ? `· ${d.note}` : ''}
                    </div>
                  </div>
                  {d.delegator_id === currentUserId && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteApprovalDelegation(d.id);
                        await loadDelegations();
                      }}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      aria-label={t('delegation.revokeAriaLabel')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </MotionDrawer>
    </div>
  );
};
