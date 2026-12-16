import { v4 as uuid } from 'uuid';

const VALID_OPERATORS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains']);
const MAX_GRAPH_NODES = 80;
const MAX_GRAPH_DEPTH = 12;

export function createNodeId(prefix = 'nd') {
  return `${prefix}-${uuid().slice(0, 8)}`;
}

export function compileLegacyStepsToGraph(steps = []) {
  const list = Array.isArray(steps) ? steps : [];
  const children = list.map((s, idx) => ({
    id: createNodeId('ap'),
    type: 'approver',
    label: String(s.step_name || s.title || `Bước duyệt ${idx + 1}`),
    approver_role: s.approver_role || s.approver_mode || 'manager',
    approver_id: s.approver_id || null,
    approver_ids: Array.isArray(s.approver_ids) ? s.approver_ids.map(String).filter(Boolean) : [],
    threshold_min_vnd: Math.max(0, Number(s.threshold_min_vnd || 0)),
    multi_mode: s.multi_mode === 'and' ? 'and' : 'or',
    sla_hours: Math.max(0, Number(s.sla_hours || 0)),
  }));
  return {
    version: 1,
    start_label: 'Người gửi đề xuất',
    nodes: children,
  };
}

export function interpolateWorkflowTemplate(template, ctx = {}) {
  const str = String(template || '');
  if (!str) return '';
  const customFields = ctx.customFields || {};
  return str.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, rawKey) => {
    const k = String(rawKey).trim();
    const kl = k.toLowerCase();
    if (kl === 'title' || kl === 'tiêu đề') return String(ctx.title ?? '');
    if (kl === 'amount_vnd' || kl === 'số tiền') {
      return Number(ctx.amountVnd || 0).toLocaleString('vi-VN');
    }
    if (kl === 'requester' || kl === 'người gửi') return String(ctx.requesterName ?? '');
    if (kl === 'branch' || kl === 'nhánh') return String(ctx.branchName ?? '');
    if (kl === 'status' || kl === 'trạng thái') return String(ctx.statusLabel ?? '');
    if (Object.prototype.hasOwnProperty.call(customFields, k)) {
      const val = customFields[k];
      return Array.isArray(val) ? val.join(', ') : String(val ?? '');
    }
    return '';
  });
}

export function validateProcessGraph(graph) {
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes)) {
    return { valid: false, error: 'Sơ đồ quy trình phải có danh sách nodes hợp lệ' };
  }
  const seenIds = new Set();
  let count = 0;

  function validateRuleList(rules = []) {
    for (const r of rules) {
      if (r && r.operator && !VALID_OPERATORS.has(r.operator)) {
        throw new Error(`Toán tử điều kiện "${r.operator}" không hợp lệ`);
      }
    }
  }

  function walk(nodes, depth) {
    if (depth > MAX_GRAPH_DEPTH) {
      throw new Error(`Độ sâu phân nhánh tối đa ${MAX_GRAPH_DEPTH} tầng`);
    }
    for (const node of nodes) {
      count += 1;
      if (count > MAX_GRAPH_NODES) {
        throw new Error(`Số lượng nút trong quy trình không vượt quá ${MAX_GRAPH_NODES}`);
      }
      if (!node || typeof node !== 'object' || !node.type) {
        throw new Error('Nút quy trình không hợp lệ');
      }
      if (node.id) {
        if (seenIds.has(node.id)) throw new Error(`Trùng ID nút ${node.id}`);
        seenIds.add(node.id);
      }
      if (node.type === 'approver' || node.type === 'handler') {
        const hasIds = Array.isArray(node.approver_ids) && node.approver_ids.some((x) => Boolean(String(x || '').trim()));
        if (!node.approver_id && !node.approver_role && !hasIds) {
          throw new Error(`Nút "${node.label || node.id}" cần chọn người xử lý hoặc vai trò`);
        }
        if (node.multi_mode !== undefined && node.multi_mode !== null && !['and', 'or'].includes(node.multi_mode)) {
          throw new Error(`Chế độ duyệt "${node.multi_mode}" không hợp lệ (chỉ hỗ trợ "and" hoặc "or")`);
        }
      } else if (node.type === 'webhook') {
        const url = String(node.webhook_url || '').trim();
        if (url && !/^https?:\/\//i.test(url)) {
          throw new Error(`Webhook URL tại "${node.label || node.id}" phải bắt đầu bằng http:// hoặc https://`);
        }
      } else if (node.type === 'condition_router') {
        if (!Array.isArray(node.branches) || node.branches.length < 2) {
          throw new Error('Khối rẽ nhánh điều kiện cần ít nhất 2 nhánh (VD: Nhánh 1 & Nhánh mặc định)');
        }
        for (const br of node.branches) {
          if (br.condition) validateRuleList([br.condition]);
          if (br.conditions && Array.isArray(br.conditions.rules)) {
            validateRuleList(br.conditions.rules);
          }
          if (Array.isArray(br.nodes)) {
            walk(br.nodes, depth + 1);
          }
        }
      } else if (
        node.type !== 'cc' &&
        node.type !== 'action_chat' &&
        node.type !== 'action_task' &&
        node.type !== 'action_base' &&
        node.type !== 'action_email'
      ) {
        throw new Error(`Loại nút "${node.type}" không được hỗ trợ`);
      }
    }
  }

  try {
    walk(graph.nodes, 1);
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err.message || 'Sơ đồ quy trình không hợp lệ' };
  }
}

export function evaluateCondition(cond, context = {}) {
  if (!cond || !cond.field) return true;
  const fieldKey = String(cond.field);
  const rawLeft =
    fieldKey === 'amount_vnd'
      ? Number(context.amountVnd || 0)
      : context.customFields?.[fieldKey];
  const operator = cond.operator || 'eq';
  const rawRight = cond.value;

  if (operator === 'gt' || operator === 'gte' || operator === 'lt' || operator === 'lte') {
    const l = Number(rawLeft);
    const r = Number(rawRight);
    if (Number.isNaN(l) || Number.isNaN(r)) return false;
    if (operator === 'gt') return l > r;
    if (operator === 'gte') return l >= r;
    if (operator === 'lt') return l < r;
    return l <= r;
  }

  const lStr = Array.isArray(rawLeft)
    ? rawLeft.map((x) => String(x).trim().toLowerCase()).join(', ')
    : String(rawLeft ?? '').trim().toLowerCase();
  const rStr = String(rawRight ?? '').trim().toLowerCase();
  if (operator === 'neq') return lStr !== rStr;
  if (operator === 'contains') return lStr.includes(rStr);
  return lStr === rStr;
}

export function evaluateBranchConditions(branch, context = {}) {
  if (!branch) return false;
  if (branch.is_default) return false;
  if (branch.conditions && Array.isArray(branch.conditions.rules) && branch.conditions.rules.length > 0) {
    const logic = String(branch.conditions.logic || 'and').toLowerCase();
    const rules = branch.conditions.rules;
    return logic === 'or'
      ? rules.some((r) => evaluateCondition(r, context))
      : rules.every((r) => evaluateCondition(r, context));
  }
  return evaluateCondition(branch.condition, context);
}

export function evaluateWorkflowGraph(graph, { amountVnd = 0, customFields = {}, requesterId = null, settings = {} } = {}) {
  const safeGraph = graph && Array.isArray(graph.nodes) ? graph : { version: 1, nodes: [] };
  const resolvedSteps = [];
  const ccSet = new Set();
  const webhookNodes = [];
  const automationNodes = [];
  const matchedBranches = [];
  const context = { amountVnd: Number(amountVnd || 0), customFields: customFields || {} };

  function traverse(nodes, branchLabel = '') {
    for (const node of nodes || []) {
      if (!node || typeof node !== 'object') continue;

      if (node.type === 'approver' || node.type === 'handler') {
        const threshold = Math.max(0, Number(node.threshold_min_vnd || 0));
        if (context.amountVnd < threshold) continue;
        const cleanIds = Array.isArray(node.approver_ids)
          ? [...new Set(node.approver_ids.map(String).filter(Boolean))]
          : [];
        resolvedSteps.push({
          node_id: node.id || createNodeId('ap'),
          node_type: node.type,
          branch_name: branchLabel,
          step_name: String(node.label || (node.type === 'handler' ? 'Xử lý tác vụ' : 'Phê duyệt')),
          approver_role: node.approver_role || null,
          approver_id: node.approver_id || (cleanIds.length === 1 ? cleanIds[0] : null),
          approver_ids: cleanIds,
          threshold_min_vnd: threshold,
          multi_mode: node.multi_mode === 'and' ? 'and' : 'or',
          sla_hours: Math.max(0, Number(node.sla_hours || 0)),
        });
      } else if (node.type === 'cc') {
        for (const uid of node.cc_user_ids || []) {
          if (uid && uid !== requesterId) ccSet.add(String(uid));
        }
      } else if (node.type === 'webhook') {
        webhookNodes.push({
          id: node.id || createNodeId('wh'),
          label: String(node.label || 'Webhook tự động'),
          event_name: String(node.event_name || 'approval.branch_triggered'),
          webhook_url: String(node.webhook_url || '').trim(),
          trigger_timing: node.trigger_timing === 'on_approved' ? 'on_approved' : 'on_submit',
          branch_name: branchLabel,
        });
      } else if (
        node.type === 'action_chat' ||
        node.type === 'action_task' ||
        node.type === 'action_base' ||
        node.type === 'action_email'
      ) {
        automationNodes.push({
          ...node,
          id: node.id || createNodeId('au'),
          trigger_timing: node.trigger_timing === 'on_approved' ? 'on_approved' : 'on_submit',
          branch_name: branchLabel,
        });
      } else if (node.type === 'condition_router' && Array.isArray(node.branches)) {
        const sorted = [...node.branches].sort((a, b) => Number(a.priority ?? 99) - Number(b.priority ?? 99));
        let chosen = null;
        for (const br of sorted) {
          if (br.is_default) continue;
          if (evaluateBranchConditions(br, context)) {
            chosen = br;
            break;
          }
        }
        if (!chosen) {
          chosen = sorted.find((b) => b.is_default) || sorted[sorted.length - 1] || null;
        }
        if (chosen) {
          const name = String(chosen.name || chosen.label || 'Nhánh mặc định');
          matchedBranches.push(name);
          traverse(chosen.nodes || [], name);
        }
      }
    }
  }

  traverse(safeGraph.nodes, '');

  // Skip self-approval when assigned directly to requester
  let finalSteps = resolvedSteps
    .map((s) => {
      if (!requesterId) return s;
      if (Array.isArray(s.approver_ids) && s.approver_ids.length > 0) {
        const filtered = s.approver_ids.filter((uid) => uid !== requesterId);
        return {
          ...s,
          approver_ids: filtered,
          approver_id: filtered.length === 1 ? filtered[0] : filtered.length > 1 ? null : s.approver_id === requesterId ? null : s.approver_id,
        };
      }
      return s;
    })
    .filter((s) => {
      if (!requesterId) return true;
      if (Array.isArray(s.approver_ids) && s.approver_ids.length > 0) return true;
      if (s.approver_id === requesterId) return false;
      // If step originally had multi approver_ids and all of them were filtered out because requester was the sole approver
      if (s.approver_id === null && !s.approver_role) return false;
      return true;
    });

  // Deduplicate repeated approvers per org workflow policy
  const dedupMode = settings?.dedup_mode || 'none';
  if (dedupMode === 'all') {
    const seen = new Set();
    finalSteps = finalSteps.filter((s) => {
      if (!s.approver_id) return true;
      if (seen.has(s.approver_id)) return false;
      seen.add(s.approver_id);
      return true;
    });
  } else if (dedupMode === 'consecutive') {
    let lastApproverId = null;
    finalSteps = finalSteps.filter((s) => {
      if (!s.approver_id) {
        lastApproverId = null;
        return true;
      }
      if (s.approver_id === lastApproverId) return false;
      lastApproverId = s.approver_id;
      return true;
    });
  }

  const numberedSteps = finalSteps.map((s, idx) => ({ ...s, step_order: idx + 1 }));
  return {
    steps: numberedSteps,
    ccUserIds: [...ccSet],
    webhookNodes,
    automationNodes,
    matchedBranches,
  };
}

export function deriveFlatStepsFromGraph(graph) {
  const flat = [];
  function walk(nodes) {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      if (n.type === 'approver' || n.type === 'handler') {
        const cleanIds = Array.isArray(n.approver_ids) ? [...new Set(n.approver_ids.map(String).filter(Boolean))] : [];
        flat.push({
          step_order: flat.length + 1,
          step_name: String(n.label || 'Bước duyệt'),
          approver_role: n.approver_role || null,
          approver_id: n.approver_id || (cleanIds.length === 1 ? cleanIds[0] : null),
          approver_ids: cleanIds,
          multi_mode: n.multi_mode === 'and' ? 'and' : 'or',
          sla_hours: Math.max(0, Number(n.sla_hours || 0)),
          threshold_min_vnd: Math.max(0, Number(n.threshold_min_vnd || 0)),
          node_type: n.type,
        });
      } else if (n.type === 'condition_router' && Array.isArray(n.branches)) {
        for (const br of n.branches) walk(br.nodes || []);
      }
    }
  }
  walk(graph?.nodes || []);
  return flat;
}

export function flattenGraphSummary(graph) {
  let totalNodes = 0;
  let branchCount = 0;
  let webhookCount = 0;
  let automationCount = 0;
  const stepPreviewLabels = [];

  function walk(nodes) {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      totalNodes += 1;
      if (n.type === 'approver' || n.type === 'handler') {
        if (stepPreviewLabels.length < 5) stepPreviewLabels.push(String(n.label || 'Bước duyệt'));
      } else if (n.type === 'webhook') {
        webhookCount += 1;
        if (stepPreviewLabels.length < 5) stepPreviewLabels.push(String(n.label || 'Webhook'));
      } else if (
        n.type === 'action_chat' ||
        n.type === 'action_task' ||
        n.type === 'action_base' ||
        n.type === 'action_email'
      ) {
        automationCount += 1;
        if (stepPreviewLabels.length < 5) stepPreviewLabels.push(String(n.label || 'Tự động hóa'));
      } else if (n.type === 'condition_router' && Array.isArray(n.branches)) {
        branchCount += n.branches.length;
        for (const br of n.branches) walk(br.nodes || []);
      }
    }
  }
  walk(graph?.nodes || []);
  return { totalNodes, branchCount, webhookCount, automationCount, stepPreviewLabels };
}
