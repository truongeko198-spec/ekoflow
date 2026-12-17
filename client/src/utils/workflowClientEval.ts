import i18next from '../i18n';
import { formatCurrencyVnd } from './fmt';

export interface ClientRule {
  field: string;
  operator: string;
  value: string;
}

export interface ClientBranch {
  id: string;
  name: string;
  priority: number;
  is_default?: boolean;
  condition?: ClientRule | null;
  conditions?: { logic: 'and' | 'or'; rules: ClientRule[] } | null;
  nodes: any[];
}

export const OPERATOR_LABELS_VI: Record<string, string> = {
  get eq() {
    return i18next.t('docsWorkflow:workflowEval.operators.eq');
  },
  get neq() {
    return i18next.t('docsWorkflow:workflowEval.operators.neq');
  },
  get gt() {
    return i18next.t('docsWorkflow:workflowEval.operators.gt');
  },
  get gte() {
    return i18next.t('docsWorkflow:workflowEval.operators.gte');
  },
  get lt() {
    return i18next.t('docsWorkflow:workflowEval.operators.lt');
  },
  get lte() {
    return i18next.t('docsWorkflow:workflowEval.operators.lte');
  },
  get contains() {
    return i18next.t('docsWorkflow:workflowEval.operators.contains');
  },
};

export function formatRuleVi(rule: ClientRule, formSchema: any[] = []): string {
  if (!rule || !rule.field) return i18next.t('docsWorkflow:workflowEval.rule.customCondition');
  const fieldLabel =
    rule.field === 'amount_vnd'
      ? i18next.t('docsWorkflow:workflowEval.rule.amountVnd')
      : formSchema.find((f) => f.key === rule.field)?.label || i18next.t('docsWorkflow:workflowEval.rule.genericField');
  const op = rule.operator || 'eq';
  const formattedVal =
    rule.field === 'amount_vnd' && rule.value && !Number.isNaN(Number(rule.value))
      ? formatCurrencyVnd(Number(rule.value), { symbol: 'đ' })
      : `"${rule.value || '...'}"`;

  if (op === 'gte') return i18next.t('docsWorkflow:workflowEval.rule.opGte', { field: fieldLabel, value: formattedVal });
  if (op === 'lte') return i18next.t('docsWorkflow:workflowEval.rule.opLte', { field: fieldLabel, value: formattedVal });
  if (op === 'gt') return i18next.t('docsWorkflow:workflowEval.rule.opGt', { field: fieldLabel, value: formattedVal });
  if (op === 'lt') return i18next.t('docsWorkflow:workflowEval.rule.opLt', { field: fieldLabel, value: formattedVal });
  if (op === 'neq') return i18next.t('docsWorkflow:workflowEval.rule.opNeq', { field: fieldLabel, value: formattedVal });
  if (op === 'contains') return i18next.t('docsWorkflow:workflowEval.rule.opContains', { field: fieldLabel, value: formattedVal });
  return i18next.t('docsWorkflow:workflowEval.rule.opEq', { field: fieldLabel, value: formattedVal });
}

export function formatBranchConditionVi(branch: ClientBranch, formSchema: any[] = []): string {
  if (branch.is_default) return i18next.t('docsWorkflow:workflowEval.branch.defaultBranch');
  if (branch.conditions && Array.isArray(branch.conditions.rules) && branch.conditions.rules.length > 0) {
    const joiner =
      branch.conditions.logic === 'or'
        ? ` ${i18next.t('docsWorkflow:workflowEval.branch.orJoiner')} `
        : ` ${i18next.t('docsWorkflow:workflowEval.branch.andJoiner')} `;
    return branch.conditions.rules.map((r) => formatRuleVi(r, formSchema)).join(joiner);
  }
  if (branch.condition && branch.condition.field) {
    return formatRuleVi(branch.condition, formSchema);
  }
  return i18next.t('docsWorkflow:workflowEval.branch.unconfigured');
}

function evalSingleRuleClient(rule: ClientRule, ctx: { amountVnd: number; customFields: Record<string, any> }): boolean {
  if (!rule || !rule.field) return true;
  const rawLeft = rule.field === 'amount_vnd' ? Number(ctx.amountVnd || 0) : ctx.customFields?.[rule.field];
  const op = rule.operator || 'eq';
  const rawRight = rule.value;

  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const l = Number(rawLeft);
    const r = Number(rawRight);
    if (Number.isNaN(l) || Number.isNaN(r)) return false;
    if (op === 'gt') return l > r;
    if (op === 'gte') return l >= r;
    if (op === 'lt') return l < r;
    return l <= r;
  }

  const lStr = Array.isArray(rawLeft)
    ? rawLeft.map((x) => String(x).trim().toLowerCase()).join(', ')
    : String(rawLeft ?? '').trim().toLowerCase();
  const rStr = String(rawRight ?? '').trim().toLowerCase();
  if (op === 'neq') return lStr !== rStr;
  if (op === 'contains') return lStr.includes(rStr);
  return lStr === rStr;
}

export function evaluateBranchClient(branch: ClientBranch, ctx: { amountVnd: number; customFields: Record<string, any> }): boolean {
  if (!branch || branch.is_default) return false;
  if (branch.conditions && Array.isArray(branch.conditions.rules) && branch.conditions.rules.length > 0) {
    const logic = branch.conditions.logic === 'or' ? 'or' : 'and';
    return logic === 'or'
      ? branch.conditions.rules.some((r) => evalSingleRuleClient(r, ctx))
      : branch.conditions.rules.every((r) => evalSingleRuleClient(r, ctx));
  }
  if (branch.condition) return evalSingleRuleClient(branch.condition, ctx);
  return true;
}

export function evaluateWorkflowGraphClient(
  graph: any,
  {
    amountVnd = 0,
    customFields = {},
    requesterId = '',
    settings = {},
  }: { amountVnd?: number; customFields?: Record<string, any>; requesterId?: string; settings?: any } = {},
) {
  const safeNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const ctx = { amountVnd: Number(amountVnd || 0), customFields: customFields || {} };
  const steps: any[] = [];
  const automations: any[] = [];
  const webhooks: any[] = [];
  const matchedBranches: string[] = [];
  const matchedNodeIds = new Set<string>();
  const matchedBranchIds = new Set<string>();

  function walk(nodes: any[], branchName = '') {
    for (const node of nodes || []) {
      if (!node || typeof node !== 'object') continue;

      if (node.type === 'approver' || node.type === 'handler') {
        const threshold = Math.max(0, Number(node.threshold_min_vnd || 0));
        if (ctx.amountVnd < threshold) continue;
        matchedNodeIds.add(node.id);
        steps.push({
          id: node.id,
          node_type: node.type,
          branch_name: branchName,
          step_name:
            node.label ||
            (node.type === 'handler'
              ? i18next.t('docsWorkflow:workflowEval.node.handlerFallback')
              : i18next.t('docsWorkflow:workflowEval.node.approverFallback')),
          approver_role: node.approver_role || 'manager',
          approver_id: node.approver_id || null,
          threshold_min_vnd: threshold,
        });
      } else if (node.type === 'cc') {
        matchedNodeIds.add(node.id);
      } else if (node.type === 'webhook') {
        matchedNodeIds.add(node.id);
        webhooks.push({
          id: node.id,
          label: node.label || i18next.t('docsWorkflow:workflowEval.node.webhookFallback'),
          branch_name: branchName,
          trigger_timing: node.trigger_timing || 'on_submit',
        });
      } else if (
        node.type === 'action_chat' ||
        node.type === 'action_task' ||
        node.type === 'action_base' ||
        node.type === 'action_email'
      ) {
        matchedNodeIds.add(node.id);
        automations.push({
          id: node.id,
          type: node.type,
          label: node.label || i18next.t('docsWorkflow:workflowEval.node.automationFallback'),
          branch_name: branchName,
          trigger_timing: node.trigger_timing || 'on_submit',
        });
      } else if (node.type === 'condition_router' && Array.isArray(node.branches)) {
        matchedNodeIds.add(node.id);
        const sorted = [...node.branches].sort((a, b) => Number(a.priority ?? 99) - Number(b.priority ?? 99));
        let chosen = null;
        for (const br of sorted) {
          if (br.is_default) continue;
          if (evaluateBranchClient(br, ctx)) {
            chosen = br;
            break;
          }
        }
        if (!chosen) {
          chosen = sorted.find((b) => b.is_default) || sorted[sorted.length - 1] || null;
        }
        if (chosen) {
          const name = String(chosen.name || chosen.label || i18next.t('docsWorkflow:workflowEval.node.defaultBranchName'));
          matchedBranches.push(name);
          matchedBranchIds.add(chosen.id);
          walk(chosen.nodes || [], name);
        }
      }
    }
  }

  walk(safeNodes, '');

  let finalSteps = steps.filter((s) => !requesterId || s.approver_id !== requesterId);
  const dedup = settings?.dedup_mode || 'none';
  if (dedup === 'all') {
    const seen = new Set<string>();
    finalSteps = finalSteps.filter((s) => {
      if (!s.approver_id) return true;
      if (seen.has(s.approver_id)) return false;
      seen.add(s.approver_id);
      return true;
    });
  } else if (dedup === 'consecutive') {
    let last: string | null = null;
    finalSteps = finalSteps.filter((s) => {
      if (!s.approver_id) {
        last = null;
        return true;
      }
      if (s.approver_id === last) return false;
      last = s.approver_id;
      return true;
    });
  }

  return {
    steps: finalSteps.map((s, idx) => ({ ...s, step_order: idx + 1 })),
    automations,
    webhooks,
    matchedBranches,
    matchedNodeIds,
    matchedBranchIds,
  };
}

export const WORKFLOW_PRESET_TEMPLATES = [
  {
    id: 'preset-vat-expense',
    get name() {
      return i18next.t('docsWorkflow:workflowPresets.vatExpense.name');
    },
    type: 'expense',
    group_name: 'Tài chính',
    icon_key: 'receipt',
    get badge() {
      return i18next.t('docsWorkflow:workflowPresets.vatExpense.badge');
    },
    get description() {
      return i18next.t('docsWorkflow:workflowPresets.vatExpense.description');
    },
    get form_schema(): any[] {
      return [
        {
          key: 'payment_method',
          label: i18next.t('docsWorkflow:workflowPresets.vatExpense.fPaymentMethod'),
          type: 'select',
          options: [
            i18next.t('docsWorkflow:workflowPresets.vatExpense.optBankTransfer'),
            i18next.t('docsWorkflow:workflowPresets.vatExpense.optPersonalAdvance'),
          ],
          required: true,
        },
        {
          key: 'has_vat',
          label: i18next.t('docsWorkflow:workflowPresets.vatExpense.fHasVat'),
          type: 'select',
          options: [
            i18next.t('docsWorkflow:workflowPresets.vatExpense.optVatYes'),
            i18next.t('docsWorkflow:workflowPresets.vatExpense.optVatNo'),
          ],
          required: true,
        },
        { key: 'bank_info', label: i18next.t('docsWorkflow:workflowPresets.vatExpense.fBankInfo'), type: 'text', required: false },
        { key: 'note', label: i18next.t('docsWorkflow:workflowPresets.vatExpense.fNote'), type: 'textarea', required: true },
      ];
    },
    get process_graph(): { version: number; start_label: string; nodes: any[] } {
      return {
        version: 1,
        start_label: i18next.t('docsWorkflow:workflowPresets.vatExpense.startLabel'),
        nodes: [
          {
            id: 'ap-mgr-1',
            type: 'approver',
            label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nMgr'),
            approver_role: 'manager',
            approver_id: '',
            threshold_min_vnd: 0,
          },
          {
            id: 'cr-vat-1',
            type: 'condition_router',
            label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nRouter'),
            branches: [
              {
                id: 'br-vat-yes',
                name: i18next.t('docsWorkflow:workflowPresets.vatExpense.brYes'),
                priority: 1,
                is_default: false,
                conditions: {
                  logic: 'and',
                  rules: [
                    {
                      field: 'has_vat',
                      operator: 'eq',
                      value: i18next.t('docsWorkflow:workflowPresets.vatExpense.optVatYes'),
                    },
                  ],
                },
                nodes: [
                  {
                    id: 'ap-dir-1',
                    type: 'approver',
                    label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nDir'),
                    approver_role: 'admin',
                    approver_id: '',
                    threshold_min_vnd: 10000000,
                  },
                  {
                    id: 'hd-kt-1',
                    type: 'handler',
                    label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nAcct'),
                    approver_role: 'admin',
                    approver_id: '',
                    threshold_min_vnd: 0,
                  },
                  {
                    id: 'au-chat-vat',
                    type: 'action_chat',
                    label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nChat'),
                    channel_id: 'ch-general',
                    trigger_timing: 'on_approved',
                    message_template: i18next.t('docsWorkflow:workflowPresets.vatExpense.msgTpl', {
                      title: '{{title}}',
                      amount_vnd: '{{amount_vnd}}',
                    }),
                  },
                ],
              },
              {
                id: 'br-vat-no',
                name: i18next.t('docsWorkflow:workflowPresets.vatExpense.brNo'),
                priority: 2,
                is_default: true,
                nodes: [
                  {
                    id: 'hd-hr-1',
                    type: 'handler',
                    label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nAdmin'),
                    approver_role: 'manager',
                    approver_id: '',
                    threshold_min_vnd: 0,
                  },
                  {
                    id: 'cc-fin-1',
                    type: 'cc',
                    label: i18next.t('docsWorkflow:workflowPresets.vatExpense.nCc'),
                    cc_user_ids: [],
                  },
                ],
              },
            ],
          },
        ],
      };
    },
  },
  {
    id: 'preset-leave',
    get name() {
      return i18next.t('docsWorkflow:workflowPresets.leave.name');
    },
    type: 'leave',
    group_name: 'Nhân sự',
    icon_key: 'plane',
    get badge() {
      return i18next.t('docsWorkflow:workflowPresets.leave.badge');
    },
    get description() {
      return i18next.t('docsWorkflow:workflowPresets.leave.description');
    },
    get form_schema(): any[] {
      return [
        {
          key: 'leave_kind',
          label: i18next.t('docsWorkflow:workflowPresets.leave.fLeaveKind'),
          type: 'select',
          options: [
            i18next.t('docsWorkflow:workflowPresets.leave.optAnnual'),
            i18next.t('docsWorkflow:workflowPresets.leave.optPersonal'),
            i18next.t('docsWorkflow:workflowPresets.leave.optBusinessTrip'),
          ],
          required: true,
        },
        { key: 'date_span', label: i18next.t('docsWorkflow:workflowPresets.leave.fDateSpan'), type: 'date_range', required: true },
        { key: 'days', label: i18next.t('docsWorkflow:workflowPresets.leave.fDays'), type: 'number', required: true },
        { key: 'handover', label: i18next.t('docsWorkflow:workflowPresets.leave.fHandover'), type: 'user', required: false },
      ];
    },
    get process_graph(): { version: number; start_label: string; nodes: any[] } {
      return {
        version: 1,
        start_label: i18next.t('docsWorkflow:workflowPresets.leave.startLabel'),
        nodes: [
          {
            id: 'ap-lead-lv',
            type: 'approver',
            label: i18next.t('docsWorkflow:workflowPresets.leave.nLead'),
            approver_role: 'manager',
            approver_id: '',
            threshold_min_vnd: 0,
          },
          {
            id: 'cr-lv-days',
            type: 'condition_router',
            label: i18next.t('docsWorkflow:workflowPresets.leave.nRouter'),
            branches: [
              {
                id: 'br-lv-long',
                name: i18next.t('docsWorkflow:workflowPresets.leave.brLong'),
                priority: 1,
                is_default: false,
                conditions: { logic: 'and', rules: [{ field: 'days', operator: 'gte', value: '3' }] },
                nodes: [
                  {
                    id: 'ap-gd-lv',
                    type: 'approver',
                    label: i18next.t('docsWorkflow:workflowPresets.leave.nDir'),
                    approver_role: 'admin',
                    approver_id: '',
                    threshold_min_vnd: 0,
                  },
                  {
                    id: 'au-chat-lv',
                    type: 'action_chat',
                    label: i18next.t('docsWorkflow:workflowPresets.leave.nChat'),
                    channel_id: 'ch-general',
                    trigger_timing: 'on_approved',
                    message_template: i18next.t('docsWorkflow:workflowPresets.leave.msgTpl', {
                      requester: '{{requester}}',
                      days: '{{days}}',
                      leave_kind: '{{leave_kind}}',
                    }),
                  },
                ],
              },
              {
                id: 'br-lv-short',
                name: i18next.t('docsWorkflow:workflowPresets.leave.brShort'),
                priority: 2,
                is_default: true,
                nodes: [
                  {
                    id: 'cc-hr-lv',
                    type: 'cc',
                    label: i18next.t('docsWorkflow:workflowPresets.leave.nCc'),
                    cc_user_ids: [],
                  },
                ],
              },
            ],
          },
        ],
      };
    },
  },
  {
    id: 'preset-purchase',
    get name() {
      return i18next.t('docsWorkflow:workflowPresets.purchase.name');
    },
    type: 'purchase',
    group_name: 'Vận hành',
    icon_key: 'laptop',
    get badge() {
      return i18next.t('docsWorkflow:workflowPresets.purchase.badge');
    },
    get description() {
      return i18next.t('docsWorkflow:workflowPresets.purchase.description');
    },
    get form_schema(): any[] {
      return [
        { key: 'dept', label: i18next.t('docsWorkflow:workflowPresets.purchase.fDept'), type: 'department', required: true },
        {
          key: 'items',
          label: i18next.t('docsWorkflow:workflowPresets.purchase.fItems'),
          type: 'table',
          columns: [
            i18next.t('docsWorkflow:workflowPresets.purchase.colDeviceName'),
            i18next.t('docsWorkflow:workflowPresets.purchase.colQty'),
            i18next.t('docsWorkflow:workflowPresets.purchase.colUnitPrice'),
          ],
          required: true,
        },
        { key: 'need_date', label: i18next.t('docsWorkflow:workflowPresets.purchase.fNeedDate'), type: 'date', required: true },
      ];
    },
    get process_graph(): { version: number; start_label: string; nodes: any[] } {
      return {
        version: 1,
        start_label: i18next.t('docsWorkflow:workflowPresets.purchase.startLabel'),
        nodes: [
          {
            id: 'ap-pur-1',
            type: 'approver',
            label: i18next.t('docsWorkflow:workflowPresets.purchase.nMgr'),
            approver_role: 'manager',
            approver_id: '',
            threshold_min_vnd: 0,
          },
          {
            id: 'ap-pur-2',
            type: 'approver',
            label: i18next.t('docsWorkflow:workflowPresets.purchase.nDir'),
            approver_role: 'admin',
            approver_id: '',
            threshold_min_vnd: 5000000,
          },
          {
            id: 'au-task-it',
            type: 'action_task',
            label: i18next.t('docsWorkflow:workflowPresets.purchase.nTask'),
            trigger_timing: 'on_approved',
            task_title: i18next.t('docsWorkflow:workflowPresets.purchase.taskTitle', { title: '{{title}}' }),
            priority: 'high',
            due_days: 3,
          },
        ],
      };
    },
  },
  {
    id: 'preset-contract',
    get name() {
      return i18next.t('docsWorkflow:workflowPresets.contract.name');
    },
    type: 'contract',
    group_name: 'Tài chính',
    icon_key: 'building',
    get badge() {
      return i18next.t('docsWorkflow:workflowPresets.contract.badge');
    },
    get description() {
      return i18next.t('docsWorkflow:workflowPresets.contract.description');
    },
    get form_schema(): any[] {
      return [
        { key: 'partner', label: i18next.t('docsWorkflow:workflowPresets.contract.fPartner'), type: 'text', required: true },
        { key: 'phone', label: i18next.t('docsWorkflow:workflowPresets.contract.fPhone'), type: 'phone', required: false },
        {
          key: 'contract_type',
          label: i18next.t('docsWorkflow:workflowPresets.contract.fContractType'),
          type: 'select',
          options: [
            i18next.t('docsWorkflow:workflowPresets.contract.optService'),
            i18next.t('docsWorkflow:workflowPresets.contract.optSales'),
            i18next.t('docsWorkflow:workflowPresets.contract.optNda'),
          ],
          required: true,
        },
        { key: 'file_doc', label: i18next.t('docsWorkflow:workflowPresets.contract.fFileDoc'), type: 'attachment', required: true },
      ];
    },
    get process_graph(): { version: number; start_label: string; nodes: any[] } {
      return {
        version: 1,
        start_label: i18next.t('docsWorkflow:workflowPresets.contract.startLabel'),
        nodes: [
          {
            id: 'hd-legal',
            type: 'handler',
            label: i18next.t('docsWorkflow:workflowPresets.contract.nLegal'),
            approver_role: 'manager',
            approver_id: '',
            threshold_min_vnd: 0,
          },
          {
            id: 'ap-ceo-ctr',
            type: 'approver',
            label: i18next.t('docsWorkflow:workflowPresets.contract.nCeo'),
            approver_role: 'admin',
            approver_id: '',
            threshold_min_vnd: 0,
          },
          {
            id: 'au-mail-ctr',
            type: 'action_email',
            label: i18next.t('docsWorkflow:workflowPresets.contract.nMail'),
            trigger_timing: 'on_approved',
            subject_template: i18next.t('docsWorkflow:workflowPresets.contract.subjectTpl', { partner: '{{partner}}' }),
            body_template: i18next.t('docsWorkflow:workflowPresets.contract.bodyTpl', {
              title: '{{title}}',
              amount_vnd: '{{amount_vnd}}',
            }),
          },
        ],
      };
    },
  },
  {
    id: 'preset-attendance',
    get name() {
      return i18next.t('docsWorkflow:workflowPresets.attendance.name');
    },
    type: 'attendance_correction',
    group_name: 'Nhân sự',
    icon_key: 'clock',
    get badge() {
      return i18next.t('docsWorkflow:workflowPresets.attendance.badge');
    },
    get description() {
      return i18next.t('docsWorkflow:workflowPresets.attendance.description');
    },
    get form_schema(): any[] {
      return [
        { key: 'work_date', label: i18next.t('docsWorkflow:workflowPresets.attendance.fWorkDate'), type: 'date', required: true },
        {
          key: 'fix_type',
          label: i18next.t('docsWorkflow:workflowPresets.attendance.fFixType'),
          type: 'select',
          options: [
            i18next.t('docsWorkflow:workflowPresets.attendance.optForgotIn'),
            i18next.t('docsWorkflow:workflowPresets.attendance.optForgotOut'),
            i18next.t('docsWorkflow:workflowPresets.attendance.optClientVisit'),
          ],
          required: true,
        },
        { key: 'detail', label: i18next.t('docsWorkflow:workflowPresets.attendance.fDetail'), type: 'textarea', required: true },
      ];
    },
    get process_graph(): { version: number; start_label: string; nodes: any[] } {
      return {
        version: 1,
        start_label: i18next.t('docsWorkflow:workflowPresets.attendance.startLabel'),
        nodes: [
          {
            id: 'ap-att-1',
            type: 'approver',
            label: i18next.t('docsWorkflow:workflowPresets.attendance.nMgr'),
            approver_role: 'manager',
            approver_id: '',
            threshold_min_vnd: 0,
          },
        ],
      };
    },
  },
];
