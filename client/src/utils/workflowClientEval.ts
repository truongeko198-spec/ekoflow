import i18n from '../i18n';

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
          step_name: node.label || (node.type === 'handler' ? i18n.t('adminWorkflow:evalFallback.handler') : i18n.t('adminWorkflow:evalFallback.approval')),
          approver_role: node.approver_role || 'manager',
          approver_id: node.approver_id || null,
          threshold_min_vnd: threshold,
        });
      } else if (node.type === 'cc') {
        matchedNodeIds.add(node.id);
      } else if (node.type === 'webhook') {
        matchedNodeIds.add(node.id);
        webhooks.push({ id: node.id, label: node.label || i18n.t('adminWorkflow:evalFallback.webhook'), branch_name: branchName, trigger_timing: node.trigger_timing || 'on_submit' });
      } else if (
        node.type === 'action_chat' ||
        node.type === 'action_task' ||
        node.type === 'action_base' ||
        node.type === 'action_email'
      ) {
        matchedNodeIds.add(node.id);
        automations.push({ id: node.id, type: node.type, label: node.label || i18n.t('adminWorkflow:evalFallback.automation'), branch_name: branchName, trigger_timing: node.trigger_timing || 'on_submit' });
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
          const name = String(chosen.name || chosen.label || i18n.t('adminWorkflow:evalFallback.defaultBranch'));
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
