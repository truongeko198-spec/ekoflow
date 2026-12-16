import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Building2,
  Calculator,
  Calendar,
  CalendarRange,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Database,
  DollarSign,
  FileText,
  GitBranch,
  Globe,
  Hash,
  Laptop,
  List,
  ListChecks,
  Mail,
  MapPin,
  MessageSquare,
  Paperclip,
  Phone,
  Plane,
  Play,
  Plus,
  Receipt,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Table2,
  Trash2,
  UserCheck,
  Users,
  Webhook,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../../api';
import { formatCurrencyVnd } from '../../utils/fmt';
import {
  evaluateWorkflowGraphClient,
  WORKFLOW_PRESET_TEMPLATES,
  type ClientRule,
} from '../../utils/workflowClientEval';
import type { User } from '../../types';

export interface WorkflowNode {
  id: string;
  type:
    | 'approver'
    | 'handler'
    | 'cc'
    | 'webhook'
    | 'condition_router'
    | 'action_chat'
    | 'action_task'
    | 'action_base'
    | 'action_email';
  label: string;
  approver_role?: string | null;
  approver_id?: string | null;
  threshold_min_vnd?: number;
  multi_mode?: 'or' | 'and';
  sla_hours?: number;
  cc_user_ids?: string[];
  webhook_url?: string;
  event_name?: string;
  trigger_timing?: 'on_submit' | 'on_approved';
  channel_id?: string;
  message_template?: string;
  task_title?: string;
  assignee_id?: string | null;
  priority?: string;
  due_days?: number;
  table_id?: string;
  field_mapping?: Record<string, string>;
  to_user_ids?: string[];
  subject_template?: string;
  body_template?: string;
  branches?: WorkflowBranch[];
}

export interface WorkflowBranch {
  id: string;
  name: string;
  priority: number;
  is_default?: boolean;
  condition?: ClientRule | null;
  conditions?: { logic: 'and' | 'or'; rules: ClientRule[] } | null;
  nodes: WorkflowNode[];
}

export interface ProcessGraph {
  version: number;
  start_label?: string;
  nodes: WorkflowNode[];
}

export interface WorkflowDesignerPayload {
  name: string;
  type: string;
  description: string;
  group_name: string;
  icon_key: string;
  form_schema: any[];
  process_graph: ProcessGraph;
  settings: {
    dedup_mode: 'none' | 'consecutive' | 'all';
    allow_revoke: boolean;
    quick_card_approval: boolean;
    submit_scope?: 'all' | 'managers';
    show_on_workplace?: boolean;
  };
}

interface WorkflowDesignerModalProps {
  open: boolean;
  initialWorkflow: any | null;
  users: User[];
  onClose: () => void;
  onPublish: (payload: WorkflowDesignerPayload) => Promise<void>;
}

const uid = (p: string) => `${p}-${Math.random().toString(36).slice(2, 8)}`;

const OPERATOR_KEYS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains'] as const;

const WIDGET_GROUPS = [
  {
    groupKey: 'text',
    items: [
      { type: 'text', icon: FileText },
      { type: 'textarea', icon: FileText },
      { type: 'description', icon: Sparkles },
    ],
  },
  {
    groupKey: 'number',
    items: [
      { type: 'number', icon: Hash },
      { type: 'amount', icon: DollarSign },
      { type: 'formula', icon: Calculator },
    ],
  },
  {
    groupKey: 'choice',
    items: [
      { type: 'select', icon: List },
      { type: 'multi_select', icon: ListChecks },
    ],
  },
  {
    groupKey: 'time',
    items: [
      { type: 'date', icon: Calendar },
      { type: 'date_range', icon: CalendarRange },
    ],
  },
  {
    groupKey: 'business',
    items: [
      { type: 'table', icon: Table2 },
      { type: 'attachment', icon: Paperclip },
      { type: 'department', icon: Building2 },
      { type: 'user', icon: Users },
      { type: 'phone', icon: Phone },
      { type: 'address', icon: MapPin },
    ],
  },
] as const;

const ICON_OPTIONS = [
  { key: 'receipt', Icon: Receipt },
  { key: 'plane', Icon: Plane },
  { key: 'clock', Icon: Clock },
  { key: 'laptop', Icon: Laptop },
  { key: 'building', Icon: Building2 },
] as const;

function cloneGraph(g: any, defaults: { startLabel: string; approverLabel: string }): ProcessGraph {
  try {
    if (g && Array.isArray(g.nodes)) return JSON.parse(JSON.stringify(g));
  } catch {}
  return {
    version: 1,
    start_label: defaults.startLabel,
    nodes: [
      {
        id: uid('ap'),
        type: 'approver',
        label: defaults.approverLabel,
        approver_role: 'manager',
        approver_id: '',
        threshold_min_vnd: 0,
      },
    ],
  };
}

function updateNodeListAtPath(
  nodes: WorkflowNode[],
  branchPath: { routerId: string; branchId: string }[],
  updater: (list: WorkflowNode[]) => WorkflowNode[],
): WorkflowNode[] {
  if (branchPath.length === 0) return updater(nodes);
  const [head, ...rest] = branchPath;
  return nodes.map((n) => {
    if (n.id !== head.routerId || n.type !== 'condition_router') return n;
    return {
      ...n,
      branches: (n.branches || []).map((br) =>
        br.id === head.branchId ? { ...br, nodes: updateNodeListAtPath(br.nodes || [], rest, updater) } : br,
      ),
    };
  });
}

function findAndMutateNode(
  nodes: WorkflowNode[],
  nodeId: string,
  mutator: (n: WorkflowNode) => WorkflowNode | null,
): WorkflowNode[] {
  const out: WorkflowNode[] = [];
  for (const n of nodes) {
    if (n.id === nodeId) {
      const next = mutator(n);
      if (next) out.push(next);
      continue;
    }
    if (n.type === 'condition_router' && Array.isArray(n.branches)) {
      out.push({
        ...n,
        branches: n.branches.map((br) => ({
          ...br,
          nodes: findAndMutateNode(br.nodes || [], nodeId, mutator),
        })),
      });
    } else {
      out.push(n);
    }
  }
  return out;
}

function findNodeById(nodes: WorkflowNode[], nodeId: string): WorkflowNode | null {
  for (const n of nodes) {
    if (n.id === nodeId) return n;
    if (n.type === 'condition_router' && Array.isArray(n.branches)) {
      for (const br of n.branches) {
        const hit = findNodeById(br.nodes || [], nodeId);
        if (hit) return hit;
      }
    }
  }
  return null;
}

function getNormalizedRules(branch: WorkflowBranch): ClientRule[] {
  if (branch.conditions && Array.isArray(branch.conditions.rules) && branch.conditions.rules.length > 0) {
    return branch.conditions.rules;
  }
  if (branch.condition && branch.condition.field) return [branch.condition];
  return [{ field: 'amount_vnd', operator: 'gte', value: '0' }];
}

export const WorkflowDesignerModal: React.FC<WorkflowDesignerModalProps> = ({
  open,
  initialWorkflow,
  users,
  onClose,
  onPublish,
}) => {
  const { t, i18n } = useTranslation('adminWorkflow');

  const canonicalGroups = useMemo(
    () => ({
      finance: i18n.t('adminWorkflow:groups.finance', { lng: 'vi' }),
      hr: i18n.t('adminWorkflow:groups.hr', { lng: 'vi' }),
      operations: i18n.t('adminWorkflow:groups.operations', { lng: 'vi' }),
      admin: i18n.t('adminWorkflow:groups.admin', { lng: 'vi' }),
    }),
    [i18n],
  );

  const groupLabelMap = useMemo<Record<string, string>>(
    () => ({
      [canonicalGroups.finance]: t('groups.finance'),
      [canonicalGroups.hr]: t('groups.hr'),
      [canonicalGroups.operations]: t('groups.operations'),
      [canonicalGroups.admin]: t('groups.admin'),
    }),
    [canonicalGroups, t],
  );

  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [activeStep, setActiveStep] = useState<'basic' | 'form' | 'process' | 'more'>('process');
  const [name, setName] = useState('');
  const [type, setType] = useState('expense');
  const [description, setDescription] = useState('');
  const [groupName, setGroupName] = useState(() => canonicalGroups.finance);
  const [iconKey, setIconKey] = useState('receipt');
  const [formSchema, setFormSchema] = useState<any[]>([]);
  const [selectedFieldIdx, setSelectedFieldIdx] = useState<number>(0);
  const [optionDraft, setOptionDraft] = useState('');

  const [graph, setGraph] = useState<ProcessGraph>(() => ({
    version: 1,
    start_label: t('defaults.startLabel'),
    nodes: [],
  }));
  const [zoom, setZoom] = useState<number>(100);
  const [addMenuKey, setAddMenuKey] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedBranchRef, setSelectedBranchRef] = useState<{ routerId: string; branchId: string } | null>(null);

  // Real org resources for zero-code automation dropdowns
  const [resources, setResources] = useState<{
    channels: { id: string; name: string; slug: string; type: string }[];
    base_tables: { id: string; name: string; icon: string; fields: { id: string; name: string; type: string }[] }[];
    departments: { id: string; name: string }[];
  }>({ channels: [], base_tables: [], departments: [] });

  // Live Interactive Flow Simulator
  const [simOpen, setSimOpen] = useState(false);
  const [simAmount, setSimAmount] = useState<number>(12000000);
  const [simFields, setSimFields] = useState<Record<string, any>>({});

  const [settings, setSettings] = useState<WorkflowDesignerPayload['settings']>({
    dedup_mode: 'none',
    allow_revoke: true,
    quick_card_approval: true,
    submit_scope: 'all',
    show_on_workplace: true,
  });

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const internalUsers = useMemo(
    () => users.filter((u) => u.active && u.role_key !== 'guest' && u.id !== 'u-ekobot'),
    [users],
  );

  useEffect(() => {
    if (!open) return;
    api
      .getWorkflowAutomationResources()
      .then((res) => {
        if (res) setResources(res);
      })
      .catch((err: unknown) => {
        setErrorMsg(err instanceof Error ? err.message : t('errors.loadResources'));
      });

    setErrorMsg(null);
    setAddMenuKey(null);
    setSelectedNodeId(null);
    setSelectedBranchRef(null);
    setSimOpen(false);
    setOptionDraft('');

    if (initialWorkflow) {
      setShowTemplatePicker(false);
      setName(initialWorkflow.name || '');
      setType(initialWorkflow.type || 'expense');
      setDescription(initialWorkflow.description || '');
      setGroupName(initialWorkflow.group_name || canonicalGroups.finance);
      setIconKey(initialWorkflow.icon_key || 'receipt');
      const schema = Array.isArray(initialWorkflow.form_schema) ? initialWorkflow.form_schema : [];
      setFormSchema(schema);
      setGraph(
        cloneGraph(initialWorkflow.process_graph, {
          startLabel: t('defaults.startLabel'),
          approverLabel: t('defaults.approverLabel'),
        }),
      );
      setSettings({
        dedup_mode: initialWorkflow.settings?.dedup_mode || 'none',
        allow_revoke: initialWorkflow.settings?.allow_revoke !== false,
        quick_card_approval: initialWorkflow.settings?.quick_card_approval !== false,
        submit_scope: initialWorkflow.settings?.submit_scope || 'all',
        show_on_workplace: initialWorkflow.settings?.show_on_workplace !== false,
      });
      setActiveStep('process');
      // Seed reasonable simulator defaults
      const seedSim: Record<string, any> = {};
      for (const f of schema) {
        if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0) seedSim[f.key] = f.options[0];
      }
      setSimFields(seedSim);
    } else {
      setShowTemplatePicker(true);
      applyBlankTemplate();
    }
    setSelectedFieldIdx(0);
  }, [open, initialWorkflow]);

  function applyBlankTemplate() {
    setName(t('defaults.blankWorkflowName'));
    setType('expense');
    setDescription('');
    setGroupName(canonicalGroups.finance);
    setIconKey('receipt');
    const bankTransfer = t('defaults.paymentBankTransfer');
    const blankSchema = [
      {
        key: 'payment_method',
        label: t('defaults.paymentMethodLabel'),
        type: 'select',
        options: [bankTransfer, t('defaults.paymentPersonalAdvance')],
        required: true,
      },
      { key: 'note', label: t('defaults.noteLabel'), type: 'textarea', required: true },
    ];
    setFormSchema(blankSchema);
    setGraph(
      cloneGraph(null, {
        startLabel: t('defaults.startLabel'),
        approverLabel: t('defaults.approverLabel'),
      }),
    );
    setSettings({ dedup_mode: 'none', allow_revoke: true, quick_card_approval: true, submit_scope: 'all', show_on_workplace: true });
    setSimFields({ payment_method: bankTransfer });
    setActiveStep('basic');
  }

  function applyPresetTemplate(tpl: (typeof WORKFLOW_PRESET_TEMPLATES)[number]) {
    setName(t(`presets.${tpl.id}.name`, { defaultValue: tpl.name }));
    setType(tpl.type);
    setDescription(t(`presets.${tpl.id}.description`, { defaultValue: tpl.description }));
    setGroupName(tpl.group_name);
    setIconKey(tpl.icon_key);
    setFormSchema(JSON.parse(JSON.stringify(tpl.form_schema)));
    setGraph(JSON.parse(JSON.stringify(tpl.process_graph)));
    const seedSim: Record<string, any> = {};
    for (const f of tpl.form_schema as any[]) {
      if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0) seedSim[f.key] = f.options[0];
    }
    setSimFields(seedSim);
    setShowTemplatePicker(false);
    setActiveStep('process');
  }

  const simEval = useMemo(
    () =>
      simOpen
        ? evaluateWorkflowGraphClient(graph, {
            amountVnd: simAmount,
            customFields: simFields,
            settings,
          })
        : null,
    [simOpen, graph, simAmount, simFields, settings],
  );

  if (!open) return null;

  function insertNodeAt(branchPath: { routerId: string; branchId: string }[], insertIndex: number, kind: WorkflowNode['type']) {
    let created: WorkflowNode;
    if (kind === 'condition_router') {
      const defaultField = formSchema[0]?.key || 'amount_vnd';
      const defaultVal = formSchema[0]?.options?.[0] || (defaultField === 'amount_vnd' ? '10000000' : '');
      created = {
        id: uid('cr'),
        type: 'condition_router',
        label: t('nodes.defaultLabels.conditionRouter'),
        branches: [
          {
            id: uid('br'),
            name: t('nodes.defaultLabels.priorityBranch', { index: 1 }),
            priority: 1,
            is_default: false,
            conditions: {
              logic: 'and',
              rules: [{ field: defaultField, operator: defaultField === 'amount_vnd' ? 'gte' : 'eq', value: String(defaultVal) }],
            },
            nodes: [
              {
                id: uid('ap'),
                type: 'approver',
                label: t('nodes.defaultLabels.directorApprover'),
                approver_role: 'admin',
                approver_id: '',
                threshold_min_vnd: 0,
              },
            ],
          },
          {
            id: uid('br'),
            name: t('nodes.defaultLabels.defaultBranch'),
            priority: 2,
            is_default: true,
            condition: null,
            conditions: null,
            nodes: [],
          },
        ],
      };
    } else if (kind === 'action_chat') {
      created = {
        id: uid('au-ch'),
        type: 'action_chat',
        label: t('nodes.defaultLabels.actionChat'),
        channel_id: resources.channels[0]?.id || 'ch-general',
        trigger_timing: 'on_approved',
        message_template: t('nodes.defaultTemplates.chatMessage', {
          title: '{{title}}',
          amount_vnd: '{{amount_vnd}}',
          requester: '{{requester}}',
        }),
      };
    } else if (kind === 'action_task') {
      created = {
        id: uid('au-tk'),
        type: 'action_task',
        label: t('nodes.defaultLabels.actionTask'),
        trigger_timing: 'on_approved',
        task_title: t('nodes.defaultTemplates.taskTitle', { title: '{{title}}' }),
        assignee_id: internalUsers[0]?.id || '',
        priority: 'medium',
        due_days: 3,
      };
    } else if (kind === 'action_base') {
      const firstTbl = resources.base_tables[0];
      const firstCol = firstTbl?.fields?.[0];
      created = {
        id: uid('au-bs'),
        type: 'action_base',
        label: t('nodes.defaultLabels.actionBase'),
        trigger_timing: 'on_approved',
        table_id: firstTbl?.id || '',
        field_mapping: firstCol ? { [firstCol.id]: '{{title}}' } : {},
      };
    } else if (kind === 'action_email') {
      created = {
        id: uid('au-em'),
        type: 'action_email',
        label: t('nodes.defaultLabels.actionEmail'),
        trigger_timing: 'on_approved',
        to_user_ids: internalUsers.slice(0, 1).map((u) => u.id),
        subject_template: t('nodes.defaultTemplates.emailSubject', { title: '{{title}}' }),
        body_template: t('nodes.defaultTemplates.emailBody', {
          title: '{{title}}',
          amount_vnd: '{{amount_vnd}}',
          status: '{{status}}',
        }),
      };
    } else if (kind === 'webhook') {
      created = {
        id: uid('wh'),
        type: 'webhook',
        label: t('nodes.defaultLabels.webhook'),
        trigger_timing: 'on_submit',
        event_name: 'approval.branch_triggered',
        webhook_url: '',
      };
    } else if (kind === 'cc') {
      created = {
        id: uid('cc'),
        type: 'cc',
        label: t('nodes.defaultLabels.cc'),
        cc_user_ids: internalUsers.slice(0, 1).map((u) => u.id),
      };
    } else if (kind === 'handler') {
      created = {
        id: uid('hd'),
        type: 'handler',
        label: t('nodes.defaultLabels.handler'),
        approver_role: 'member',
        approver_id: internalUsers[0]?.id || '',
        threshold_min_vnd: 0,
      };
    } else {
      created = {
        id: uid('ap'),
        type: 'approver',
        label: t('nodes.defaultLabels.approver'),
        approver_role: 'manager',
        approver_id: '',
        threshold_min_vnd: 0,
        multi_mode: 'or',
      };
    }

    setGraph((prev) => ({
      ...prev,
      nodes: updateNodeListAtPath(prev.nodes, branchPath, (list) => [
        ...list.slice(0, insertIndex),
        created,
        ...list.slice(insertIndex),
      ]),
    }));
    setAddMenuKey(null);
    setSelectedBranchRef(null);
    setSelectedNodeId(created.id);
  }

  function addBranchToRouter(routerId: string) {
    setGraph((prev) => ({
      ...prev,
      nodes: findAndMutateNode(prev.nodes, routerId, (n) => {
        const list = [...(n.branches || [])];
        const firstField = formSchema[0]?.key || 'amount_vnd';
        const newBranch: WorkflowBranch = {
          id: uid('br'),
          name: t('nodes.defaultLabels.conditionBranch', { index: list.length }),
          priority: Math.max(1, list.length),
          is_default: false,
          conditions: { logic: 'and', rules: [{ field: firstField, operator: 'eq', value: '' }] },
          nodes: [],
        };
        const nonDefault = list.filter((b) => !b.is_default);
        const def = list.filter((b) => b.is_default);
        return { ...n, branches: [...nonDefault, newBranch, ...def] };
      }),
    }));
  }

  function updateBranch(routerId: string, branchId: string, patch: Partial<WorkflowBranch>) {
    setGraph((prev) => ({
      ...prev,
      nodes: findAndMutateNode(prev.nodes, routerId, (n) => ({
        ...n,
        branches: (n.branches || []).map((b) => (b.id === branchId ? { ...b, ...patch } : b)),
      })),
    }));
  }

  function deleteBranch(routerId: string, branchId: string) {
    setGraph((prev) => ({
      ...prev,
      nodes: findAndMutateNode(prev.nodes, routerId, (n) => {
        const nextBranches = (n.branches || []).filter((b) => b.id !== branchId);
        if (nextBranches.length < 2) return null;
        return { ...n, branches: nextBranches };
      }),
    }));
    setSelectedBranchRef(null);
  }

  const selectedNode = selectedNodeId ? findNodeById(graph.nodes, selectedNodeId) : null;
  let selectedBranch: WorkflowBranch | null = null;
  if (selectedBranchRef) {
    const router = findNodeById(graph.nodes, selectedBranchRef.routerId);
    selectedBranch = router?.branches?.find((b) => b.id === selectedBranchRef.branchId) || null;
  }

  const variableChips = [
    { label: t('variables.title'), token: '{{title}}' },
    { label: t('variables.amount'), token: '{{amount_vnd}}' },
    { label: t('variables.requester'), token: '{{requester}}' },
    { label: t('variables.branch'), token: '{{branch}}' },
    ...formSchema.slice(0, 6).map((f) => ({ label: f.label, token: `{{${f.key}}}` })),
  ];

  function getRoleShortLabel(role?: string | null): string {
    if (role === 'admin') return t('roles.adminShort');
    if (role === 'member') return t('roles.memberShort');
    return t('roles.managerShort');
  }

  function formatRuleText(rule: ClientRule): string {
    if (!rule || !rule.field) return t('conditionSummary.customRule');
    const fieldLabel =
      rule.field === 'amount_vnd'
        ? t('branchInspector.amountField')
        : formSchema.find((f) => f.key === rule.field)?.label || t('conditionSummary.fieldFallback');
    const op = rule.operator || 'eq';
    const currencySym = i18n.language === 'vi' ? '₫' : 'VND';
    const formattedVal =
      rule.field === 'amount_vnd' && rule.value && !Number.isNaN(Number(rule.value))
        ? formatCurrencyVnd(Number(rule.value), { symbol: currencySym })
        : `"${rule.value || '...'}"`;

    if (op === 'gte') return t('conditionSummary.rule_gte', { field: fieldLabel, value: formattedVal });
    if (op === 'lte') return t('conditionSummary.rule_lte', { field: fieldLabel, value: formattedVal });
    if (op === 'gt') return t('conditionSummary.rule_gt', { field: fieldLabel, value: formattedVal });
    if (op === 'lt') return t('conditionSummary.rule_lt', { field: fieldLabel, value: formattedVal });
    if (op === 'neq') return t('conditionSummary.rule_neq', { field: fieldLabel, value: formattedVal });
    if (op === 'contains') return t('conditionSummary.rule_contains', { field: fieldLabel, value: formattedVal });
    return t('conditionSummary.rule_eq', { field: fieldLabel, value: formattedVal });
  }

  function formatBranchCondition(branch: WorkflowBranch): string {
    if (branch.is_default) return t('conditionSummary.defaultBranch');
    if (branch.conditions && Array.isArray(branch.conditions.rules) && branch.conditions.rules.length > 0) {
      const joiner = branch.conditions.logic === 'or' ? t('conditionSummary.joinOr') : t('conditionSummary.joinAnd');
      return branch.conditions.rules.map((r) => formatRuleText(r)).join(joiner);
    }
    if (branch.condition && branch.condition.field) {
      return formatRuleText(branch.condition);
    }
    return t('conditionSummary.unconfigured');
  }

  function renderAddTrigger(menuKey: string, branchPath: { routerId: string; branchId: string }[], insertIndex: number) {
    const isOpen = addMenuKey === menuKey;
    return (
      <div className="relative flex flex-col items-center my-1">
        <div className="w-[1.5px] h-3.5 bg-[#B2CBFF]" />
        <button
          type="button"
          data-testid={`wf-add-node-${menuKey}`}
          onClick={(e) => {
            e.stopPropagation();
            setAddMenuKey(isOpen ? null : menuKey);
          }}
          title={t('canvas.addTriggerTitle')}
          className="w-6 h-6 rounded-full bg-white border border-[#0052FF] text-[#0052FF] hover:bg-[#0052FF] hover:text-white flex items-center justify-center shadow-2xs transition cursor-pointer z-10"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <div className="w-[1.5px] h-3.5 bg-[#B2CBFF]" />

        {isOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute top-8 z-30 w-64 rounded-xl border bg-white shadow-2xl p-1.5 text-left space-y-0.5 max-h-[380px] overflow-y-auto"
            style={{ borderColor: '#DBE7FF', color: '#0B1F5C' }}
          >
            <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#5B6785]">
              {t('canvas.addMenu.approvalRouting')}
            </div>
            {[
              {
                type: 'approver' as const,
                label: t('canvas.addMenu.approver.label'),
                desc: t('canvas.addMenu.approver.desc'),
                Icon: UserCheck,
                color: '#D97706',
              },
              {
                type: 'handler' as const,
                label: t('canvas.addMenu.handler.label'),
                desc: t('canvas.addMenu.handler.desc'),
                Icon: Users,
                color: '#0B1F5C',
              },
              {
                type: 'condition_router' as const,
                label: t('canvas.addMenu.conditionRouter.label'),
                desc: t('canvas.addMenu.conditionRouter.desc'),
                Icon: GitBranch,
                color: '#0052FF',
              },
              {
                type: 'cc' as const,
                label: t('canvas.addMenu.cc.label'),
                desc: t('canvas.addMenu.cc.desc'),
                Icon: Bell,
                color: '#0369A1',
              },
            ].map((opt) => (
              <button
                key={opt.type}
                type="button"
                onClick={() => insertNodeAt(branchPath, insertIndex, opt.type)}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[#F0F5FF] text-left cursor-pointer"
              >
                <opt.Icon className="w-4 h-4 shrink-0" style={{ color: opt.color }} />
                <div className="min-w-0">
                  <div className="text-[11.5px] font-bold">{opt.label}</div>
                  <div className="text-[10px] text-[#5B6785]">{opt.desc}</div>
                </div>
              </button>
            ))}

            <div className="px-2 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#0F9D76] border-t border-[#F1F5F9]">
              {t('canvas.addMenu.automation')}
            </div>
            {[
              {
                type: 'action_chat' as const,
                label: t('canvas.addMenu.actionChat.label'),
                desc: t('canvas.addMenu.actionChat.desc'),
                Icon: MessageSquare,
                color: '#0052FF',
              },
              {
                type: 'action_task' as const,
                label: t('canvas.addMenu.actionTask.label'),
                desc: t('canvas.addMenu.actionTask.desc'),
                Icon: Check,
                color: '#0B1F5C',
              },
              {
                type: 'action_base' as const,
                label: t('canvas.addMenu.actionBase.label'),
                desc: t('canvas.addMenu.actionBase.desc'),
                Icon: Database,
                color: '#0F9D76',
              },
              {
                type: 'action_email' as const,
                label: t('canvas.addMenu.actionEmail.label'),
                desc: t('canvas.addMenu.actionEmail.desc'),
                Icon: Mail,
                color: '#0284C7',
              },
              {
                type: 'webhook' as const,
                label: t('canvas.addMenu.webhook.label'),
                desc: t('canvas.addMenu.webhook.desc'),
                Icon: Webhook,
                color: '#0F9D76',
              },
            ].map((opt) => (
              <button
                key={opt.type}
                type="button"
                data-testid={`wf-insert-${opt.type}`}
                onClick={() => insertNodeAt(branchPath, insertIndex, opt.type)}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[#ECFDF5] text-left cursor-pointer"
              >
                <opt.Icon className="w-4 h-4 shrink-0" style={{ color: opt.color }} />
                <div className="min-w-0">
                  <div className="text-[11.5px] font-bold">{opt.label}</div>
                  <div className="text-[10px] text-[#5B6785]">{opt.desc}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  function renderNodeSequence(nodes: WorkflowNode[], branchPath: { routerId: string; branchId: string }[], scopeKey: string) {
    return (
      <div className="flex flex-col items-center">
        {renderAddTrigger(`${scopeKey}-0`, branchPath, 0)}
        {nodes.map((node, idx) => {
          if (node.type === 'condition_router') {
            const branches = node.branches || [];
            return (
              <React.Fragment key={node.id}>
                <div className="flex flex-col items-center">
                  <button
                    type="button"
                    onClick={() => addBranchToRouter(node.id)}
                    className="px-3 py-1 rounded-full bg-white border border-[#B2CBFF] text-[#0052FF] hover:bg-[#F0F5FF] text-[11px] font-bold shadow-2xs mb-2 flex items-center gap-1 cursor-pointer"
                  >
                    <GitBranch className="w-3 h-3" /> + {t('canvas.addConditionBranch')}
                  </button>

                  <div className="flex items-stretch justify-center gap-5 relative px-2">
                    {branches.map((br, bIdx) => {
                      const isBrSelected =
                        selectedBranchRef?.routerId === node.id && selectedBranchRef?.branchId === br.id;
                      const isSimHit = simEval ? simEval.matchedBranchIds.has(br.id) : false;
                      const condText = formatBranchCondition(br);

                      return (
                        <div key={br.id} className="flex flex-col items-center min-w-[238px] max-w-[260px] relative">
                          <div className="w-full flex items-center h-3 relative">
                            {bIdx > 0 && <div className="h-[1.5px] flex-1 bg-[#B2CBFF]" />}
                            {bIdx === 0 && <div className="flex-1" />}
                            <div className="w-[1.5px] h-full bg-[#B2CBFF]" />
                            {bIdx < branches.length - 1 && <div className="h-[1.5px] flex-1 bg-[#B2CBFF]" />}
                            {bIdx === branches.length - 1 && <div className="flex-1" />}
                          </div>

                          <div
                            data-testid="wf-branch-card"
                            data-simulated-active={isSimHit ? 'true' : undefined}
                            onClick={() => {
                              setSelectedNodeId(null);
                              setSelectedBranchRef({ routerId: node.id, branchId: br.id });
                            }}
                            className={`w-full rounded-xl border bg-white p-2.5 text-left shadow-xs cursor-pointer transition ${
                              isSimHit
                                ? 'ring-2 ring-[#0F9D76] border-[#0F9D76] bg-[#ECFDF5]/60'
                                : isBrSelected
                                ? 'ring-2 ring-[#0052FF] border-[#0052FF]'
                                : 'border-[#DBE7FF] hover:border-[#0052FF]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 text-[10.5px] font-bold">
                              <span className="text-[#0F9D76] truncate">{br.name}</span>
                              <span className="text-[#5B6785] shrink-0">
                                {t('canvas.branchPriority', { priority: bIdx + 1 })}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#334155] mt-1 line-clamp-2">{condText}</div>
                            {isSimHit && (
                              <div className="mt-1.5 text-[10px] font-bold text-[#0F9D76] flex items-center gap-1">
                                <Play className="w-3 h-3" /> {t('canvas.simMatched')}
                              </div>
                            )}
                          </div>

                          <div className="flex-1 w-full flex flex-col items-center">
                            {renderNodeSequence(
                              br.nodes || [],
                              [...branchPath, { routerId: node.id, branchId: br.id }],
                              `${scopeKey}-${node.id}-${br.id}`,
                            )}
                          </div>

                          <div className="w-[1.5px] flex-1 min-h-[16px] bg-[#B2CBFF]" />
                          <div className="w-full flex items-center h-3">
                            {bIdx > 0 && <div className="h-[1.5px] flex-1 bg-[#B2CBFF]" />}
                            {bIdx === 0 && <div className="flex-1" />}
                            <div className="w-[1.5px] h-full bg-[#B2CBFF]" />
                            {bIdx < branches.length - 1 && <div className="h-[1.5px] flex-1 bg-[#B2CBFF]" />}
                            {bIdx === branches.length - 1 && <div className="flex-1" />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                {renderAddTrigger(`${scopeKey}-${idx + 1}`, branchPath, idx + 1)}
              </React.Fragment>
            );
          }

          const isSelected = selectedNodeId === node.id;
          const isSimNodeHit = simEval ? simEval.matchedNodeIds.has(node.id) : false;

          const meta: Record<string, { color: string; badge: string; desc: string }> = {
            approver: {
              color: '#D97706',
              badge: t('nodes.badges.approver'),
              desc: node.approver_id
                ? users.find((u) => u.id === node.approver_id)?.name || t('nodes.assignedUser')
                : t('nodes.byRole', { role: getRoleShortLabel(node.approver_role) }),
            },
            handler: {
              color: '#0B1F5C',
              badge: t('nodes.badges.handler'),
              desc: node.approver_id
                ? users.find((u) => u.id === node.approver_id)?.name || t('nodes.assignedUser')
                : t('nodes.byDepartment', { role: getRoleShortLabel(node.approver_role) }),
            },
            cc: {
              color: '#0369A1',
              badge: t('nodes.badges.cc'),
              desc: t('nodes.ccRecipientsCount', { count: (node.cc_user_ids || []).length }),
            },
            action_chat: {
              color: '#0052FF',
              badge: t('nodes.badges.actionChat'),
              desc: t('nodes.channelDesc', {
                name: resources.channels.find((c) => c.id === node.channel_id)?.name || t('nodes.generalChannel'),
              }),
            },
            action_task: {
              color: '#0B1F5C',
              badge: t('nodes.badges.actionTask'),
              desc: node.task_title || t('nodes.autoTaskDesc'),
            },
            action_base: {
              color: '#0F9D76',
              badge: t('nodes.badges.actionBase'),
              desc: t('nodes.tableDesc', {
                name: resources.base_tables.find((tbl) => tbl.id === node.table_id)?.name || t('nodes.noTableSelected'),
              }),
            },
            action_email: {
              color: '#0284C7',
              badge: t('nodes.badges.actionEmail'),
              desc: node.subject_template || t('nodes.emailNotifyDesc'),
            },
            webhook: {
              color: '#0F9D76',
              badge: t('nodes.badges.webhook'),
              desc: node.webhook_url ? t('nodes.externalIntegration') : t('nodes.internalEvent'),
            },
          };

          const m = meta[node.type] || meta.approver;

          return (
            <React.Fragment key={node.id}>
              <div
                data-testid={`wf-node-${node.id}`}
                data-simulated-active={isSimNodeHit ? 'true' : undefined}
                onClick={() => {
                  setSelectedBranchRef(null);
                  setSelectedNodeId(node.id);
                }}
                className={`w-[234px] rounded-xl border bg-white overflow-hidden shadow-xs cursor-pointer transition text-left ${
                  isSimNodeHit
                    ? 'ring-2 ring-[#0F9D76] border-[#0F9D76]'
                    : isSelected
                    ? 'ring-2 ring-[#0052FF] border-[#0052FF]'
                    : 'border-[#DBE7FF] hover:border-[#0052FF]'
                }`}
              >
                <div className="px-3 py-1.5 text-white text-[11px] font-bold flex items-center justify-between gap-1" style={{ background: m.color }}>
                  <span className="truncate">{node.label}</span>
                  <span className="px-1.5 py-0.5 rounded bg-black/15 text-[9.5px] shrink-0">{m.badge}</span>
                </div>
                <div className="px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-[#334155]">
                  <span className="truncate">{m.desc}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-[#5B6785] shrink-0" />
                </div>
                {Number(node.threshold_min_vnd || 0) > 0 && (
                  <div className="px-3 pb-2 text-[10px] font-num text-[#0052FF] font-semibold">
                    {t('nodes.thresholdAtLeast', {
                      amount: formatCurrencyVnd(Number(node.threshold_min_vnd), {
                        symbol: i18n.language === 'vi' ? '₫' : 'VND',
                      }),
                    })}
                  </div>
                )}
                {(node.type.startsWith('action_') || node.type === 'webhook') && (
                  <div className="px-3 pb-2 text-[10px] text-[#0F9D76] font-semibold">
                    {node.trigger_timing === 'on_approved'
                      ? t('nodes.triggerTiming.onApprovedShort')
                      : t('nodes.triggerTiming.onSubmitShort')}
                  </div>
                )}
              </div>
              {renderAddTrigger(`${scopeKey}-${idx + 1}`, branchPath, idx + 1)}
            </React.Fragment>
          );
        })}
      </div>
    );
  }

  async function handlePublish() {
    if (!name.trim()) {
      setErrorMsg(t('errors.missingName'));
      setActiveStep('basic');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onPublish({
        name: name.trim(),
        type,
        description: description.trim(),
        group_name: groupName,
        icon_key: iconKey,
        form_schema: formSchema,
        process_graph: graph,
        settings,
      });
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || t('errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const activeField = formSchema[selectedFieldIdx] || null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B101D]/55 flex flex-col"
      data-testid="workflow-designer-modal"
      onClick={() => setAddMenuKey(null)}
    >
      {/* Top 4-Step Studio Header */}
      <header className="h-[56px] px-4 sm:px-6 bg-white border-b border-[#E2E8F0] flex items-center justify-between gap-3 shrink-0 text-[#0B1F5C]">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
            title={t('header.closeDesigner')}
          >
            <X className="w-4 h-4" />
          </button>
          <span className="font-bold text-sm truncate max-w-[180px] sm:max-w-[240px]">{name || t('header.newWorkflow')}</span>
        </div>

        <nav className="hidden md:flex items-center gap-1.5 text-xs">
          {([
            ['basic', 1, t('steps.basic')],
            ['form', 2, t('steps.form')],
            ['process', 3, t('steps.process')],
            ['more', 4, t('steps.more')],
          ] as const).map(([key, num, label]) => {
            const active = activeStep === key && !showTemplatePicker;
            return (
              <button
                key={key}
                type="button"
                data-testid={`wf-step-tab-${key}`}
                onClick={() => {
                  setShowTemplatePicker(false);
                  setActiveStep(key);
                }}
                className={`px-3 py-1.5 rounded-full font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                  active ? 'bg-[#F0F5FF] text-[#0052FF]' : 'text-[#5B6785] hover:bg-[#F8FAFC]'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                    active ? 'bg-[#0052FF] text-white' : 'border border-[#CBD5E1] text-[#5B6785]'
                  }`}
                >
                  {num}
                </span>
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {activeStep === 'process' && !showTemplatePicker && (
            <button
              type="button"
              data-testid="wf-simulator-toggle"
              onClick={() => setSimOpen((v) => !v)}
              className={`px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                simOpen ? 'border-[#0F9D76] bg-[#ECFDF5] text-[#0F9D76]' : 'border-[#CBD5E1] hover:bg-[#F8FAFC]'
              }`}
            >
              <Play className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('header.previewAndSimulate')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs font-semibold hover:bg-[#F8FAFC] cursor-pointer"
          >
            {t('header.cancel')}
          </button>
          <button
            type="button"
            disabled={saving}
            data-testid="wf-publish-btn"
            onClick={handlePublish}
            className="px-4 py-1.5 rounded-lg bg-[#0052FF] hover:bg-[#0345D6] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            {saving ? t('header.publishing') : t('header.publish')}
          </button>
        </div>
      </header>

      {/* Mobile Step Strip */}
      <div className="md:hidden px-3 py-2 bg-white border-b border-[#E2E8F0] flex items-center gap-1 overflow-x-auto text-[11px] shrink-0">
        {([
          ['basic', t('stepsMobile.basic')],
          ['form', t('stepsMobile.form')],
          ['process', t('stepsMobile.process')],
          ['more', t('stepsMobile.more')],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setShowTemplatePicker(false);
              setActiveStep(key);
            }}
            className={`px-2.5 py-1 rounded-full font-semibold shrink-0 cursor-pointer ${
              activeStep === key ? 'bg-[#0052FF] text-white' : 'bg-[#F1F5F9] text-[#475569]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="bg-[#DC2626] text-white text-xs font-semibold px-4 py-2 text-center shrink-0">
          {errorMsg}
        </div>
      )}

      {/* Template Gallery (Non-Code One-Click Presets when creating a new workflow) */}
      {showTemplatePicker ? (
        <div className="flex-1 overflow-y-auto bg-[#F5F7FA] p-6" data-testid="wf-template-gallery">
          <div className="max-w-5xl mx-auto space-y-5 text-[#0B1F5C]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-extrabold">{t('templateGallery.title')}</h2>
                <p className="text-xs text-[#5B6785] mt-0.5">{t('templateGallery.subtitle')}</p>
              </div>
              <button
                type="button"
                data-testid="wf-start-blank-btn"
                onClick={() => {
                  applyBlankTemplate();
                  setShowTemplatePicker(false);
                }}
                className="px-4 py-2 rounded-xl bg-[#0052FF] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer hover:bg-[#0345D6]"
              >
                <Plus className="w-4 h-4" /> {t('templateGallery.startBlank')}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {WORKFLOW_PRESET_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`wf-preset-${tpl.id}`}
                  onClick={() => applyPresetTemplate(tpl)}
                  className="rounded-2xl border border-[#DBE7FF] bg-white hover:border-[#0052FF] hover:shadow-md p-4 text-left space-y-2.5 transition cursor-pointer flex flex-col justify-between"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2 py-0.5 rounded-full bg-[#F0F5FF] text-[#0052FF] text-[10.5px] font-bold">
                        {groupLabelMap[tpl.group_name] || tpl.group_name}
                      </span>
                      <span className="text-[10.5px] font-semibold text-[#0F9D76]">
                        {t(`presets.${tpl.id}.badge`, { defaultValue: tpl.badge })}
                      </span>
                    </div>
                    <div className="font-bold text-sm text-[#0B1F5C]">
                      {t(`presets.${tpl.id}.name`, { defaultValue: tpl.name })}
                    </div>
                    <p className="text-xs text-[#5B6785] leading-relaxed">
                      {t(`presets.${tpl.id}.description`, { defaultValue: tpl.description })}
                    </p>
                  </div>
                  <div className="pt-2 border-t border-[#F1F5F9] flex items-center justify-between text-[11px] font-bold text-[#0052FF]">
                    <span>{t('templateGallery.fieldCount', { count: tpl.form_schema.length })}</span>
                    <span>{t('templateGallery.useTemplate')}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-hidden bg-[#F5F7FA] text-[#1F2329]">
          {/* STEP 1: BASIC INFO */}
          {activeStep === 'basic' && (
            <div className="h-full overflow-y-auto p-6">
              <div className="max-w-xl mx-auto rounded-2xl bg-white border border-[#E2E8F0] p-6 space-y-4 text-xs shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-[#0B1F5C]">{t('basic.sectionTitle')}</span>
                  {!initialWorkflow && (
                    <button
                      type="button"
                      onClick={() => setShowTemplatePicker(true)}
                      className="text-[#0052FF] font-semibold hover:underline cursor-pointer"
                    >
                      {t('basic.switchTemplate')}
                    </button>
                  )}
                </div>

                <div>
                  <label className="block font-bold mb-1.5">{t('basic.iconLabel')}</label>
                  <div className="flex flex-wrap items-center gap-2">
                    {ICON_OPTIONS.map(({ key, Icon }) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setIconKey(key)}
                        className={`px-3 py-2 rounded-xl border flex items-center gap-1.5 cursor-pointer ${
                          iconKey === key ? 'border-[#0052FF] bg-[#F0F5FF] text-[#0052FF] font-bold' : 'border-[#E2E8F0]'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        <span>{t(`icons.${key}`)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block font-bold mb-1">{t('basic.nameLabel')}</label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs outline-none focus:border-[#0052FF]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold mb-1">{t('basic.typeLabel')}</label>
                    <select value={type} onChange={(e) => setType(e.target.value)} className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2">
                      <option value="expense">{t('basic.types.expense')}</option>
                      <option value="leave">{t('basic.types.leave')}</option>
                      <option value="attendance_correction">{t('basic.types.attendance_correction')}</option>
                      <option value="purchase">{t('basic.types.purchase')}</option>
                      <option value="contract">{t('basic.types.contract')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold mb-1">{t('basic.groupLabel')}</label>
                    <select value={groupName} onChange={(e) => setGroupName(e.target.value)} className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2">
                      <option value={canonicalGroups.finance}>{t('groups.finance')}</option>
                      <option value={canonicalGroups.hr}>{t('groups.hr')}</option>
                      <option value={canonicalGroups.operations}>{t('groups.operations')}</option>
                      <option value={canonicalGroups.admin}>{t('groups.admin')}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block font-bold mb-1">{t('basic.descriptionLabel')}</label>
                  <textarea
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={t('basic.descriptionPlaceholder')}
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 outline-none focus:border-[#0052FF]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: NON-CODE FORM DESIGNER (15+ LARK WIDGETS) */}
          {activeStep === 'form' && (
            <div className="h-full grid grid-cols-1 lg:grid-cols-12 overflow-hidden text-xs">
              <aside className="lg:col-span-3 bg-white border-r border-[#E2E8F0] p-4 overflow-y-auto space-y-4">
                <div className="font-bold text-[#0B1F5C]">{t('formDesigner.libraryTitle')}</div>
                {WIDGET_GROUPS.map((grp) => (
                  <div key={grp.groupKey} className="space-y-1.5">
                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5B6785]">
                      {t(`widgets.groups.${grp.groupKey}`)}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {grp.items.map((w) => {
                        const Icon = w.icon;
                        const widgetLabel = t(`widgets.items.${w.type}`);
                        return (
                          <button
                            key={w.type}
                            type="button"
                            data-testid={`wf-widget-${w.type}`}
                            onClick={() => {
                              const fieldKey = `f_${Date.now().toString(36).slice(-5)}`;
                              const nextField: any = {
                                key: fieldKey,
                                label: widgetLabel,
                                type: w.type,
                                required: w.type !== 'description',
                              };
                              if (w.type === 'select' || w.type === 'multi_select') {
                                nextField.options = [
                                  t('formDesigner.defaultOption', { index: 1 }),
                                  t('formDesigner.defaultOption', { index: 2 }),
                                ];
                              }
                              if (w.type === 'table') {
                                nextField.columns = [
                                  t('formDesigner.defaultColumns.item'),
                                  t('formDesigner.defaultColumns.qty'),
                                  t('formDesigner.defaultColumns.amount'),
                                ];
                              }
                              if (w.type === 'formula') {
                                nextField.formula_op = 'sum';
                              }
                              setFormSchema((prev) => {
                                setSelectedFieldIdx(prev.length);
                                return [...prev, nextField];
                              });
                            }}
                            className="rounded-lg border border-[#E2E8F0] hover:border-[#0052FF] hover:bg-[#F0F5FF] px-2 py-2 flex items-center gap-1.5 text-left cursor-pointer"
                          >
                            <Icon className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                            <span className="truncate font-medium">{widgetLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </aside>

              {/* Center Mobile Phone Preview */}
              <div className="lg:col-span-6 p-6 overflow-y-auto flex justify-center">
                <div className="w-[340px] rounded-[28px] bg-white border-[6px] border-[#E2E8F0] shadow-md p-4 space-y-2.5 self-start">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F1F5F9]">
                    <span className="font-bold text-sm truncate">{name || t('formDesigner.previewTitleFallback')}</span>
                    <Smartphone className="w-4 h-4 text-[#94A3B8]" />
                  </div>
                  {formSchema.length === 0 ? (
                    <div className="py-12 text-center text-[#94A3B8]">
                      {t('formDesigner.emptyPreview')}
                    </div>
                  ) : (
                    formSchema.map((f, idx) => (
                      <div
                        key={f.key || idx}
                        onClick={() => setSelectedFieldIdx(idx)}
                        className={`rounded-xl border p-2.5 cursor-pointer transition ${
                          selectedFieldIdx === idx ? 'border-[#0052FF] bg-[#F0F5FF]/50' : 'border-[#E2E8F0] hover:border-[#B2CBFF]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {f.label}
                            {f.required && <span className="text-[#DC2626] ml-0.5">*</span>}
                          </span>
                          <div className="flex items-center gap-1">
                            {idx > 0 && (
                              <button
                                type="button"
                                title={t('formDesigner.moveUp')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFormSchema((p) => {
                                    const cp = [...p];
                                    [cp[idx - 1], cp[idx]] = [cp[idx], cp[idx - 1]];
                                    return cp;
                                  });
                                  setSelectedFieldIdx(idx - 1);
                                }}
                                className="p-0.5 hover:text-[#0052FF] cursor-pointer"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                            )}
                            {idx < formSchema.length - 1 && (
                              <button
                                type="button"
                                title={t('formDesigner.moveDown')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFormSchema((p) => {
                                    const cp = [...p];
                                    [cp[idx + 1], cp[idx]] = [cp[idx], cp[idx + 1]];
                                    return cp;
                                  });
                                  setSelectedFieldIdx(idx + 1);
                                }}
                                className="p-0.5 hover:text-[#0052FF] cursor-pointer"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              title={t('formDesigner.duplicate')}
                              onClick={(e) => {
                                e.stopPropagation();
                                const copyField = {
                                  ...JSON.parse(JSON.stringify(f)),
                                  key: `f_${Date.now().toString(36).slice(-5)}`,
                                  label: t('formDesigner.copySuffix', { label: f.label }),
                                };
                                setFormSchema((p) => [...p.slice(0, idx + 1), copyField, ...p.slice(idx + 1)]);
                                setSelectedFieldIdx(idx + 1);
                              }}
                              className="p-0.5 hover:text-[#0052FF] cursor-pointer"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              title={t('formDesigner.deleteField')}
                              onClick={(e) => {
                                e.stopPropagation();
                                setFormSchema((p) => p.filter((_, i) => i !== idx));
                              }}
                              className="p-0.5 text-[#DC2626] cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        <div className="text-[10.5px] text-[#64748B] mt-1">
                          {f.placeholder ||
                            (Array.isArray(f.options)
                              ? f.options.join(' · ')
                              : Array.isArray(f.columns)
                              ? t('formDesigner.columnsPreview', { columns: f.columns.join(', ') })
                              : t('formDesigner.directInputPreview'))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Right Field Properties Inspector (Zero raw code keys!) */}
              <aside className="lg:col-span-3 bg-white border-l border-[#E2E8F0] p-4 overflow-y-auto space-y-3">
                <div className="font-bold text-[#0B1F5C]">{t('formDesigner.inspectorTitle')}</div>
                {activeField ? (
                  <div className="space-y-3">
                    <div>
                      <label className="block font-semibold mb-1">{t('formDesigner.fieldLabel')}</label>
                      <input
                        value={activeField.label || ''}
                        onChange={(e) =>
                          setFormSchema((p) => p.map((x, i) => (i === selectedFieldIdx ? { ...x, label: e.target.value } : x)))
                        }
                        className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold mb-1">{t('formDesigner.placeholderLabel')}</label>
                      <input
                        value={activeField.placeholder || ''}
                        onChange={(e) =>
                          setFormSchema((p) => p.map((x, i) => (i === selectedFieldIdx ? { ...x, placeholder: e.target.value } : x)))
                        }
                        placeholder={t('formDesigner.placeholderHint')}
                        className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                      />
                    </div>

                    {(activeField.type === 'select' || activeField.type === 'multi_select') && (
                      <div className="space-y-2">
                        <label className="block font-semibold">{t('formDesigner.optionsList')}</label>
                        <div className="space-y-1">
                          {(activeField.options || []).map((opt: string, oIdx: number) => (
                            <div key={oIdx} className="flex items-center gap-1.5">
                              <input
                                value={opt}
                                onChange={(e) =>
                                  setFormSchema((p) =>
                                    p.map((x, i) =>
                                      i === selectedFieldIdx
                                        ? {
                                            ...x,
                                            options: (x.options || []).map((oo: string, oi: number) =>
                                              oi === oIdx ? e.target.value : oo,
                                            ),
                                          }
                                        : x,
                                    ),
                                  )
                                }
                                className="flex-1 rounded-lg border border-[#CBD5E1] px-2 py-1"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setFormSchema((p) =>
                                    p.map((x, i) =>
                                      i === selectedFieldIdx
                                        ? { ...x, options: (x.options || []).filter((_: any, oi: number) => oi !== oIdx) }
                                        : x,
                                    ),
                                  )
                                }
                                className="p-1 text-[#DC2626] hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            value={optionDraft}
                            onChange={(e) => setOptionDraft(e.target.value)}
                            placeholder={t('formDesigner.addOptionPlaceholder')}
                            className="flex-1 rounded-lg border border-[#CBD5E1] px-2 py-1"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const v =
                                optionDraft.trim() ||
                                t('formDesigner.defaultOption', { index: (activeField.options || []).length + 1 });
                              setFormSchema((p) =>
                                p.map((x, i) =>
                                  i === selectedFieldIdx ? { ...x, options: [...(x.options || []), v] } : x,
                                ),
                              );
                              setOptionDraft('');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#F0F5FF] text-[#0052FF] font-bold cursor-pointer"
                          >
                            + {t('formDesigner.addOptionBtn')}
                          </button>
                        </div>
                      </div>
                    )}

                    {activeField.type === 'table' && (
                      <div className="space-y-1.5">
                        <label className="block font-semibold">{t('formDesigner.tableColumnsLabel')}</label>
                        <input
                          value={(
                            activeField.columns || [
                              t('formDesigner.defaultColumns.item'),
                              t('formDesigner.defaultColumns.qty'),
                              t('formDesigner.defaultColumns.amount'),
                            ]
                          ).join(', ')}
                          onChange={(e) =>
                            setFormSchema((p) =>
                              p.map((x, i) =>
                                i === selectedFieldIdx
                                  ? { ...x, columns: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) }
                                  : x,
                              ),
                            )
                          }
                          className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                        />
                      </div>
                    )}

                    {activeField.type === 'formula' && (
                      <div className="space-y-1.5">
                        <label className="block font-semibold">{t('formDesigner.formulaOpLabel')}</label>
                        <select
                          value={activeField.formula_op || 'sum'}
                          onChange={(e) =>
                            setFormSchema((p) => p.map((x, i) => (i === selectedFieldIdx ? { ...x, formula_op: e.target.value } : x)))
                          }
                          className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                        >
                          <option value="sum">{t('formDesigner.formulaOps.sum')}</option>
                          <option value="multiply">{t('formDesigner.formulaOps.multiply')}</option>
                        </select>
                      </div>
                    )}

                    <label className="flex items-center gap-2 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={Boolean(activeField.required)}
                        onChange={(e) =>
                          setFormSchema((p) => p.map((x, i) => (i === selectedFieldIdx ? { ...x, required: e.target.checked } : x)))
                        }
                        className="accent-[#0052FF]"
                      />
                      <span className="font-semibold">{t('formDesigner.requiredLabel')}</span>
                    </label>
                  </div>
                ) : (
                  <div className="text-[#64748B]">{t('formDesigner.selectFieldPrompt')}</div>
                )}
              </aside>
            </div>
          )}

          {/* STEP 3: LARK MIND-MAP + NON-CODE FEATURE COMPOSER + LIVE SIMULATOR */}
          {activeStep === 'process' && (
            <div className="h-full flex relative overflow-hidden">
              <div
                data-testid="wf-mindmap-canvas"
                className="flex-1 overflow-auto p-8 relative"
                style={{
                  backgroundImage: 'radial-gradient(#CBD5E1 1px, transparent 1px)',
                  backgroundSize: '18px 18px',
                }}
              >
                <div
                  className="min-w-max flex flex-col items-center mx-auto pb-16 origin-top transition-transform"
                  style={{ transform: `scale(${zoom / 100})` }}
                >
                  <div className="w-[234px] rounded-xl border border-[#CBD5E1] bg-white overflow-hidden shadow-xs text-left">
                    <div className="px-3 py-1.5 bg-[#64748B] text-white text-[11px] font-bold">{t('canvas.startTitle')}</div>
                    <div className="px-3 py-2 text-[11px] text-[#334155] font-medium">
                      {graph.start_label || t('canvas.startSubtitleFallback')}
                    </div>
                  </div>

                  {renderNodeSequence(graph.nodes, [], 'root')}

                  <div className="w-[234px] rounded-xl border border-[#CBD5E1] bg-white overflow-hidden shadow-xs text-left">
                    <div className="px-3 py-1.5 bg-[#0B1F5C] text-white text-[11px] font-bold flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5" /> {t('canvas.endTitle')}
                    </div>
                    <div className="px-3 py-2 text-[11px] text-[#334155]">{t('canvas.endSubtitle')}</div>
                  </div>
                </div>

                <div className="fixed bottom-5 left-5 flex items-center gap-1 rounded-lg bg-white border border-[#E2E8F0] px-2 py-1 shadow-sm text-xs z-20">
                  <button type="button" onClick={() => setZoom((z) => Math.max(70, z - 15))} className="p-1 hover:bg-[#F1F5F9] rounded cursor-pointer">
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-num font-bold w-10 text-center">{zoom}%</span>
                  <button type="button" onClick={() => setZoom((z) => Math.min(130, z + 15))} className="p-1 hover:bg-[#F1F5F9] rounded cursor-pointer">
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Live Interactive Simulator Panel */}
              {simOpen && (
                <aside
                  data-testid="wf-simulator-panel"
                  onClick={(e) => e.stopPropagation()}
                  className="w-80 bg-white border-l border-[#E2E8F0] p-4 overflow-y-auto space-y-4 text-xs shrink-0 shadow-lg z-20"
                >
                  <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
                    <span className="font-bold text-sm text-[#0F9D76] flex items-center gap-1.5">
                      <Play className="w-4 h-4" /> {t('simulator.title')}
                    </span>
                    <button type="button" onClick={() => setSimOpen(false)} className="p-1 hover:bg-[#F1F5F9] rounded cursor-pointer">
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <p className="text-[11px] text-[#5B6785]">
                    {t('simulator.description')}
                  </p>

                  <div>
                    <label className="block font-semibold mb-1">{t('simulator.amountLabel')}</label>
                    <input
                      type="number"
                      data-testid="wf-sim-amount"
                      value={simAmount}
                      onChange={(e) => setSimAmount(Number(e.target.value) || 0)}
                      className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-num"
                    />
                  </div>

                  {formSchema
                    .filter((f) => ['select', 'multi_select', 'number', 'amount', 'text'].includes(f.type))
                    .map((f) => (
                      <div key={f.key}>
                        <label className="block font-semibold mb-1">{f.label}</label>
                        {f.type === 'select' && Array.isArray(f.options) ? (
                          <select
                            data-testid={`wf-sim-field-${f.key}`}
                            value={simFields[f.key] || ''}
                            onChange={(e) => setSimFields((p) => ({ ...p, [f.key]: e.target.value }))}
                            className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                          >
                            <option value="">{t('simulator.selectPlaceholder')}</option>
                            {f.options.map((opt: string) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={f.type === 'number' || f.type === 'amount' ? 'number' : 'text'}
                            value={simFields[f.key] || ''}
                            onChange={(e) => setSimFields((p) => ({ ...p, [f.key]: e.target.value }))}
                            className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                          />
                        )}
                      </div>
                    ))}

                  {simEval && (
                    <div className="rounded-xl border border-[#0F9D76]/30 bg-[#ECFDF5]/60 p-3 space-y-2">
                      <div className="font-bold text-[#0F9D76]">{t('simulator.resultTitle')}</div>
                      {simEval.matchedBranches.length > 0 && (
                        <div className="text-[11px]">
                          {t('simulator.matchedBranches')} <b>{simEval.matchedBranches.join(' → ')}</b>
                        </div>
                      )}
                      <div className="space-y-1">
                        {simEval.steps.map((s: any) => (
                          <div key={s.step_order} className="px-2 py-1 rounded bg-white border border-[#E2E8F0] text-[11px]">
                            <b>{t('simulator.stepOrder', { order: s.step_order })}</b> {s.step_name}
                          </div>
                        ))}
                      </div>
                      {simEval.automations.length + simEval.webhooks.length > 0 && (
                        <div className="text-[11px] text-[#0052FF] font-semibold">
                          {t('simulator.automationsCount', { count: simEval.automations.length + simEval.webhooks.length })}
                        </div>
                      )}
                    </div>
                  )}
                </aside>
              )}

              {/* Right Node / Branch Inspector Drawer */}
              {(selectedNode || selectedBranch) && (
                <aside
                  data-testid="wf-node-inspector"
                  onClick={(e) => e.stopPropagation()}
                  className="w-84 bg-white border-l border-[#E2E8F0] p-4 overflow-y-auto space-y-4 text-xs shrink-0 shadow-lg z-20"
                >
                  {selectedNode && (
                    <>
                      <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
                        <span className="font-bold text-sm text-[#0B1F5C]">{t('inspector.nodeTitle')}</span>
                        <button type="button" onClick={() => setSelectedNodeId(null)} className="p-1 hover:bg-[#F1F5F9] rounded cursor-pointer">
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">{t('inspector.stepLabel')}</label>
                        <input
                          value={selectedNode.label}
                          onChange={(e) =>
                            setGraph((prev) => ({
                              ...prev,
                              nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({ ...n, label: e.target.value })),
                            }))
                          }
                          className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                        />
                      </div>

                      {(selectedNode.type === 'approver' || selectedNode.type === 'handler') && (
                        <>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.executor')}</label>
                            <select
                              value={selectedNode.approver_id || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    approver_id: e.target.value || null,
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            >
                              <option value="">
                                {t('inspector.byRoleOption', {
                                  role: getRoleShortLabel(selectedNode.approver_role),
                                })}
                              </option>
                              {internalUsers.map((u) => (
                                <option key={u.id} value={u.id}>
                                  {t('inspector.assignedUserOption', { name: u.name })}
                                </option>
                              ))}
                            </select>
                          </div>

                          {!selectedNode.approver_id && (
                            <div>
                              <label className="block font-semibold mb-1">{t('inspector.handlerRole')}</label>
                              <select
                                value={selectedNode.approver_role || 'manager'}
                                onChange={(e) =>
                                  setGraph((prev) => ({
                                    ...prev,
                                    nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                      ...n,
                                      approver_role: e.target.value,
                                    })),
                                  }))
                                }
                                className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                              >
                                <option value="manager">{t('roles.managerOption')}</option>
                                <option value="admin">{t('roles.adminOption')}</option>
                                <option value="member">{t('roles.memberOption')}</option>
                              </select>
                            </div>
                          )}

                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.thresholdMinVnd')}</label>
                            <input
                              type="number"
                              min={0}
                              value={selectedNode.threshold_min_vnd || 0}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    threshold_min_vnd: Math.max(0, Number(e.target.value) || 0),
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-num"
                            />
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'cc' && (
                        <div>
                          <label className="block font-semibold mb-1.5">{t('inspector.ccRecipients')}</label>
                          <div className="space-y-1 max-h-48 overflow-y-auto border border-[#E2E8F0] rounded-lg p-2">
                            {internalUsers.map((u) => {
                              const checked = (selectedNode.cc_user_ids || []).includes(u.id);
                              return (
                                <label key={u.id} className="flex items-center gap-2 cursor-pointer py-0.5">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setGraph((prev) => ({
                                        ...prev,
                                        nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => {
                                          const cur = n.cc_user_ids || [];
                                          return {
                                            ...n,
                                            cc_user_ids: checked ? cur.filter((x) => x !== u.id) : [...cur, u.id],
                                          };
                                        }),
                                      }))
                                    }
                                    className="accent-[#0052FF]"
                                  />
                                  <span>{u.name}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {(selectedNode.type.startsWith('action_') || selectedNode.type === 'webhook') && (
                        <div>
                          <label className="block font-semibold mb-1">{t('inspector.triggerTiming')}</label>
                          <select
                            value={selectedNode.trigger_timing || 'on_submit'}
                            onChange={(e) =>
                              setGraph((prev) => ({
                                ...prev,
                                nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                  ...n,
                                  trigger_timing: e.target.value as 'on_submit' | 'on_approved',
                                })),
                              }))
                            }
                            className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                          >
                            <option value="on_submit">{t('inspector.triggerTimings.onSubmit')}</option>
                            <option value="on_approved">{t('inspector.triggerTimings.onApproved')}</option>
                          </select>
                        </div>
                      )}

                      {selectedNode.type === 'action_chat' && (
                        <>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.chatChannel')}</label>
                            <select
                              value={selectedNode.channel_id || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({ ...n, channel_id: e.target.value })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            >
                              {resources.channels.map((ch) => (
                                <option key={ch.id} value={ch.id}>
                                  {ch.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.messageTemplate')}</label>
                            <textarea
                              rows={3}
                              value={selectedNode.message_template || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    message_template: e.target.value,
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            />
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {variableChips.map((vc) => (
                                <button
                                  key={vc.token}
                                  type="button"
                                  onClick={() =>
                                    setGraph((prev) => ({
                                      ...prev,
                                      nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                        ...n,
                                        message_template: `${n.message_template || ''} ${vc.token}`.trim(),
                                      })),
                                    }))
                                  }
                                  className="px-1.5 py-0.5 rounded bg-[#F0F5FF] text-[#0052FF] text-[10px] font-semibold cursor-pointer"
                                >
                                  + {vc.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_task' && (
                        <>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.taskTitle')}</label>
                            <input
                              value={selectedNode.task_title || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({ ...n, task_title: e.target.value })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.taskAssignee')}</label>
                            <select
                              value={selectedNode.assignee_id || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({ ...n, assignee_id: e.target.value })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            >
                              <option value="">{t('inspector.autoAssignRequester')}</option>
                              {internalUsers.map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block font-semibold mb-1">{t('inspector.priority')}</label>
                              <select
                                value={selectedNode.priority || 'medium'}
                                onChange={(e) =>
                                  setGraph((prev) => ({
                                    ...prev,
                                    nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({ ...n, priority: e.target.value })),
                                  }))
                                }
                                className="w-full rounded-lg border border-[#CBD5E1] px-2 py-1.5"
                              >
                                <option value="low">{t('inspector.priorities.low')}</option>
                                <option value="medium">{t('inspector.priorities.medium')}</option>
                                <option value="high">{t('inspector.priorities.high')}</option>
                              </select>
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">{t('inspector.dueDays')}</label>
                              <input
                                type="number"
                                min={0}
                                value={selectedNode.due_days ?? 2}
                                onChange={(e) =>
                                  setGraph((prev) => ({
                                    ...prev,
                                    nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                      ...n,
                                      due_days: Math.max(0, Number(e.target.value) || 0),
                                    })),
                                  }))
                                }
                                className="w-full rounded-lg border border-[#CBD5E1] px-2 py-1.5 font-num"
                              />
                            </div>
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_base' && (
                        <>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.baseTable')}</label>
                            <select
                              value={selectedNode.table_id || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    table_id: e.target.value,
                                    field_mapping: {},
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            >
                              <option value="">{t('inspector.selectBaseTable')}</option>
                              {resources.base_tables.map((tbl) => (
                                <option key={tbl.id} value={tbl.id}>
                                  {tbl.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          {selectedNode.table_id && (
                            <div className="space-y-2 border border-[#E2E8F0] rounded-lg p-2.5 bg-[#F8FAFC]">
                              <div className="font-semibold text-[11px] text-[#0B1F5C]">{t('inspector.fieldMappingTitle')}</div>
                              {(resources.base_tables.find((tbl) => tbl.id === selectedNode.table_id)?.fields || []).slice(0, 6).map((col) => (
                                <div key={col.id} className="space-y-0.5">
                                  <div className="text-[10.5px] font-medium text-[#5B6785]">{col.name}</div>
                                  <select
                                    value={selectedNode.field_mapping?.[col.id] || ''}
                                    onChange={(e) =>
                                      setGraph((prev) => ({
                                        ...prev,
                                        nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                          ...n,
                                          field_mapping: { ...(n.field_mapping || {}), [col.id]: e.target.value },
                                        })),
                                      }))
                                    }
                                    className="w-full rounded border border-[#CBD5E1] bg-white px-2 py-1"
                                  >
                                    <option value="">{t('inspector.skipColumn')}</option>
                                    {variableChips.map((vc) => (
                                      <option key={vc.token} value={vc.token}>
                                        {t('inspector.mapFrom', { label: vc.label })}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}

                      {selectedNode.type === 'action_email' && (
                        <>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.emailRecipients')}</label>
                            <div className="space-y-1 max-h-32 overflow-y-auto border border-[#E2E8F0] rounded-lg p-2">
                              {internalUsers.map((u) => {
                                const checked = (selectedNode.to_user_ids || []).includes(u.id);
                                return (
                                  <label key={u.id} className="flex items-center gap-2 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setGraph((prev) => ({
                                          ...prev,
                                          nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => {
                                            const cur = n.to_user_ids || [];
                                            return {
                                              ...n,
                                              to_user_ids: checked ? cur.filter((x) => x !== u.id) : [...cur, u.id],
                                            };
                                          }),
                                        }))
                                      }
                                      className="accent-[#0052FF]"
                                    />
                                    <span>{u.name}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.emailSubject')}</label>
                            <input
                              value={selectedNode.subject_template || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    subject_template: e.target.value,
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.emailBody')}</label>
                            <textarea
                              rows={3}
                              value={selectedNode.body_template || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    body_template: e.target.value,
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            />
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'webhook' && (
                        <>
                          <div>
                            <label className="block font-semibold mb-1 flex items-center gap-1">
                              <Globe className="w-3.5 h-3.5 text-[#0F9D76]" /> {t('inspector.webhookEvent')}
                            </label>
                            <input
                              value={selectedNode.event_name || 'approval.branch_triggered'}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    event_name: e.target.value,
                                  })),
                                }))
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">{t('inspector.webhookUrl')}</label>
                            <input
                              value={selectedNode.webhook_url || ''}
                              onChange={(e) =>
                                setGraph((prev) => ({
                                  ...prev,
                                  nodes: findAndMutateNode(prev.nodes, selectedNode.id, (n) => ({
                                    ...n,
                                    webhook_url: e.target.value,
                                  })),
                                }))
                              }
                              placeholder={t('inspector.webhookUrlPlaceholder')}
                              className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                            />
                          </div>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setGraph((prev) => ({
                            ...prev,
                            nodes: findAndMutateNode(prev.nodes, selectedNode.id, () => null),
                          }));
                          setSelectedNodeId(null);
                        }}
                        className="w-full py-2 rounded-lg border border-red-200 text-[#DC2626] hover:bg-red-50 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> {t('inspector.deleteNode')}
                      </button>
                    </>
                  )}

                  {selectedBranch && selectedBranchRef && (
                    <>
                      <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
                        <span className="font-bold text-sm text-[#0B1F5C]">{t('branchInspector.title')}</span>
                        <button type="button" onClick={() => setSelectedBranchRef(null)} className="p-1 hover:bg-[#F1F5F9] rounded cursor-pointer">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">{t('branchInspector.branchName')}</label>
                        <input
                          value={selectedBranch.name}
                          onChange={(e) => updateBranch(selectedBranchRef.routerId, selectedBranchRef.branchId, { name: e.target.value })}
                          className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                        />
                      </div>

                      {!selectedBranch.is_default && (() => {
                        const rules = getNormalizedRules(selectedBranch);
                        const logic = selectedBranch.conditions?.logic || 'and';
                        const setRules = (nextRules: ClientRule[], nextLogic: 'and' | 'or' = logic) => {
                          updateBranch(selectedBranchRef.routerId, selectedBranchRef.branchId, {
                            conditions: { logic: nextLogic, rules: nextRules },
                            condition: nextRules[0] || null,
                          });
                        };

                        return (
                          <div className="space-y-3">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold">{t('branchInspector.combineLogic')}</span>
                              <select
                                value={logic}
                                onChange={(e) => setRules(rules, e.target.value as 'and' | 'or')}
                                className="rounded-lg border border-[#CBD5E1] px-2 py-1 font-semibold text-[#0052FF]"
                              >
                                <option value="and">{t('branchInspector.logicAnd')}</option>
                                <option value="or">{t('branchInspector.logicOr')}</option>
                              </select>
                            </div>

                            {rules.map((r, rIdx) => {
                              const targetField = formSchema.find((f) => f.key === r.field);
                              const isSelect = targetField && (targetField.type === 'select' || targetField.type === 'multi_select') && Array.isArray(targetField.options);

                              return (
                                <div key={rIdx} className="p-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] space-y-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10.5px] font-bold text-[#5B6785]">
                                      {t('branchInspector.conditionIndex', { index: rIdx + 1 })}
                                    </span>
                                    {rules.length > 1 && (
                                      <button
                                        type="button"
                                        onClick={() => setRules(rules.filter((_, i) => i !== rIdx))}
                                        className="text-[#DC2626] hover:underline text-[10.5px] cursor-pointer"
                                      >
                                        {t('branchInspector.deleteCondition')}
                                      </button>
                                    )}
                                  </div>

                                  <select
                                    value={r.field || 'amount_vnd'}
                                    onChange={(e) => {
                                      const nf = formSchema.find((f) => f.key === e.target.value);
                                      const defaultVal = nf?.options?.[0] || '';
                                      setRules(
                                        rules.map((x, i) => (i === rIdx ? { ...x, field: e.target.value, value: defaultVal } : x)),
                                      );
                                    }}
                                    className="w-full rounded-lg border border-[#CBD5E1] bg-white px-2 py-1.5"
                                  >
                                    <option value="amount_vnd">{t('branchInspector.amountField')}</option>
                                    {formSchema.map((f) => (
                                      <option key={f.key} value={f.key}>
                                        {f.label}
                                      </option>
                                    ))}
                                  </select>

                                  <select
                                    value={r.operator || 'eq'}
                                    onChange={(e) =>
                                      setRules(rules.map((x, i) => (i === rIdx ? { ...x, operator: e.target.value } : x)))
                                    }
                                    className="w-full rounded-lg border border-[#CBD5E1] bg-white px-2 py-1.5"
                                  >
                                    {OPERATOR_KEYS.map((opKey) => (
                                      <option key={opKey} value={opKey}>
                                        {t(`operators.${opKey}`)}
                                      </option>
                                    ))}
                                  </select>

                                  {isSelect ? (
                                    <select
                                      value={r.value || ''}
                                      onChange={(e) =>
                                        setRules(rules.map((x, i) => (i === rIdx ? { ...x, value: e.target.value } : x)))
                                      }
                                      className="w-full rounded-lg border border-[#CBD5E1] bg-white px-2 py-1.5"
                                    >
                                      <option value="">{t('branchInspector.selectValuePlaceholder')}</option>
                                      {(targetField.options || []).map((opt: string) => (
                                        <option key={opt} value={opt}>
                                          {opt}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      value={r.value || ''}
                                      onChange={(e) =>
                                        setRules(rules.map((x, i) => (i === rIdx ? { ...x, value: e.target.value } : x)))
                                      }
                                      placeholder={t('branchInspector.inputValuePlaceholder')}
                                      className="w-full rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5"
                                    />
                                  )}
                                </div>
                              );
                            })}

                            <button
                              type="button"
                              onClick={() => setRules([...rules, { field: formSchema[0]?.key || 'amount_vnd', operator: 'eq', value: '' }])}
                              className="w-full py-1.5 rounded-lg border border-dashed border-[#0052FF] text-[#0052FF] font-bold hover:bg-[#F0F5FF] cursor-pointer"
                            >
                              + {t('branchInspector.addCondition')}
                            </button>
                          </div>
                        );
                      })()}

                      <button
                        type="button"
                        onClick={() => deleteBranch(selectedBranchRef.routerId, selectedBranchRef.branchId)}
                        className="w-full py-2 rounded-lg border border-red-200 text-[#DC2626] hover:bg-red-50 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> {t('branchInspector.deleteBranch')}
                      </button>
                    </>
                  )}
                </aside>
              )}
            </div>
          )}

          {/* STEP 4: MORE SETTINGS */}
          {activeStep === 'more' && (
            <div className="h-full overflow-y-auto p-6">
              <div className="max-w-2xl mx-auto rounded-2xl bg-white border border-[#E2E8F0] p-6 space-y-5 text-xs shadow-xs">
                <div className="flex items-center gap-2 font-bold text-sm text-[#0B1F5C]">
                  <Settings className="w-4 h-4 text-[#0052FF]" />
                  <span>{t('moreSettings.title')}</span>
                </div>

                <div className="space-y-2.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.allow_revoke}
                      onChange={(e) => setSettings((s) => ({ ...s, allow_revoke: e.target.checked }))}
                      className="accent-[#0052FF]"
                    />
                    <span className="font-semibold">{t('moreSettings.allowRevoke')}</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.quick_card_approval}
                      onChange={(e) => setSettings((s) => ({ ...s, quick_card_approval: e.target.checked }))}
                      className="accent-[#0052FF]"
                    />
                    <span className="font-semibold">{t('moreSettings.quickCardApproval')}</span>
                  </label>
                </div>

                <div className="space-y-2 pt-2 border-t border-[#E2E8F0]">
                  <div className="font-bold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#0052FF]" /> {t('moreSettings.dedupTitle')}
                  </div>
                  {([
                    ['none', t('moreSettings.dedupOptions.none')],
                    ['consecutive', t('moreSettings.dedupOptions.consecutive')],
                    ['all', t('moreSettings.dedupOptions.all')],
                  ] as const).map(([val, label]) => (
                    <label key={val} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="dedup_mode"
                        checked={settings.dedup_mode === val}
                        onChange={() => setSettings((s) => ({ ...s, dedup_mode: val }))}
                        className="accent-[#0052FF]"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
