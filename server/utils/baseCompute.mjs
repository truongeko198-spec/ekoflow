// Relational & formula computation for EkoBase (formula, lookup, rollup, auto_number, system fields).
import { toVnDateParts } from '../db.mjs';

function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).replace(/[,\s₫%]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function splitTopLevelArgs(inner) {
  const args = [];
  let cur = '';
  let depth = 0;
  let inQuote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (inQuote) {
      cur += ch;
      if (ch === inQuote && inner[i - 1] !== '\\') inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if ((ch === ',' || ch === ';') && depth === 0) {
      args.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim() || args.length > 0) args.push(cur.trim());
  return args;
}

/**
 * Evaluate a formula expression on a record's values.
 * Supports `{field_id}` or `{Tên trường}` references, arithmetic (+,-,*,/,%),
 * IF, AND, OR, NOT, ROUND, MIN, MAX, ABS, SUM, AVG, CONCAT, UPPER, LOWER, LEN, LEFT, RIGHT, DAYS_UNTIL.
 */
export function evaluateBaseFormula(expression, values = {}, fields = [], { vnToday = null } = {}) {
  const exprStr = String(expression || '').trim().replace(/^=\s*/, '');
  if (!exprStr) return '';

  const nameToId = new Map();
  for (const f of fields) {
    if (f?.id) {
      nameToId.set(f.id, f.id);
      if (f.name) nameToId.set(String(f.name).trim().toLowerCase(), f.id);
    }
  }

  const resolveField = (token) => {
    const key = String(token || '').trim();
    const id = nameToId.get(key) || nameToId.get(key.toLowerCase()) || key;
    return values[id];
  };

  const todayIso = vnToday || toVnDateParts(new Date().toISOString()).workDate;

  const evalInner = (sub) => {
    const s = String(sub || '').trim();
    if (!s) return '';
    if (/^".*"$|^'.*'$/.test(s)) return s.slice(1, -1);
    const refOnly = s.match(/^\{([^}]+)\}$/);
    if (refOnly) {
      const v = resolveField(refOnly[1]);
      return v === undefined || v === null ? '' : v;
    }
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return evaluateBaseFormula(s, values, fields, { vnToday: todayIso });
  };

  // Recursive function call matcher when entire expression is FUNC(...)
  const funcMatch = exprStr.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
  if (funcMatch) {
    const fnName = funcMatch[1].toUpperCase();
    const rawInner = funcMatch[2];
    const args = splitTopLevelArgs(rawInner);

    if (fnName === 'CONCAT') {
      return args.map((a) => String(evalInner(a) ?? '')).join('');
    }
    if (fnName === 'UPPER') return String(evalInner(args[0] || '') ?? '').toUpperCase();
    if (fnName === 'LOWER') return String(evalInner(args[0] || '') ?? '').toLowerCase();
    if (fnName === 'LEN') return String(evalInner(args[0] || '') ?? '').length;
    if (fnName === 'LEFT') {
      const str = String(evalInner(args[0] || '') ?? '');
      const n = Math.max(0, Math.floor(toNum(evalInner(args[1] || '1'))));
      return str.slice(0, n);
    }
    if (fnName === 'RIGHT') {
      const str = String(evalInner(args[0] || '') ?? '');
      const n = Math.max(0, Math.floor(toNum(evalInner(args[1] || '1'))));
      return n === 0 ? '' : str.slice(-n);
    }
    if (fnName === 'SUM') {
      const total = args.reduce((acc, a) => acc + toNum(evalInner(a)), 0);
      return Math.round(total * 100) / 100;
    }
    if (fnName === 'AVG' || fnName === 'AVERAGE') {
      if (!args.length) return 0;
      const total = args.reduce((acc, a) => acc + toNum(evalInner(a)), 0);
      return Math.round((total / args.length) * 100) / 100;
    }
    if (fnName === 'MIN') {
      if (!args.length) return 0;
      return Math.min(...args.map((a) => toNum(evalInner(a))));
    }
    if (fnName === 'MAX') {
      if (!args.length) return 0;
      return Math.max(...args.map((a) => toNum(evalInner(a))));
    }
    if (fnName === 'ABS') return Math.abs(toNum(evalInner(args[0] || '0')));
    if (fnName === 'ROUND') {
      const val = toNum(evalInner(args[0] || '0'));
      const digits = Math.max(0, Math.min(6, Math.floor(toNum(evalInner(args[1] || '0')))));
      const factor = 10 ** digits;
      return Math.round(val * factor) / factor;
    }
    if (fnName === 'DAYS_UNTIL') {
      const raw = evalInner(args[0] || '');
      if (!raw) return null;
      const ms =
        new Date(`${String(raw).slice(0, 10)}T00:00:00Z`).getTime() -
        new Date(`${todayIso}T00:00:00Z`).getTime();
      return Number.isFinite(ms) ? Math.round(ms / 86400000) : null;
    }
    if (fnName === 'AND') return args.every((a) => Boolean(evalInner(a)));
    if (fnName === 'OR') return args.some((a) => Boolean(evalInner(a)));
    if (fnName === 'NOT') return !Boolean(evalInner(args[0] || ''));
    if (fnName === 'IF' && args.length >= 2) {
      const condRaw = args[0]
        .replace(/\{([^}]+)\}/g, (_, tok) => {
          const v = resolveField(tok);
          return typeof v === 'number' || (v !== '' && v !== null && v !== undefined && !Number.isNaN(Number(v)))
            ? String(toNum(v))
            : JSON.stringify(String(v ?? ''));
        })
        .replace(/([^<>!=])=([^=])/g, '$1===$2');
      let condOk = false;
      try {
        if (/^[0-9a-zA-Z_\s"'.,+\-*/%<>=!&|()\u00C0-\u1EF9]+$/.test(condRaw)) {
          // eslint-disable-next-line no-new-func
          condOk = Boolean(Function(`"use strict"; return (${condRaw});`)());
        }
      } catch {
        condOk = false;
      }
      return condOk ? evalInner(args[1]) : evalInner(args[2] ?? '""');
    }
  }

  // Numeric arithmetic expression with {field} placeholders and Math helpers
  const replaced = exprStr
    .replace(/ROUND\s*\(/gi, 'Math.round(')
    .replace(/MIN\s*\(/gi, 'Math.min(')
    .replace(/MAX\s*\(/gi, 'Math.max(')
    .replace(/ABS\s*\(/gi, 'Math.abs(')
    .replace(/\{([^}]+)\}/g, (_, tok) => String(toNum(resolveField(tok))));

  if (!/^[0-9+\-*/%.(),\sMathroundminaxbs]+$/.test(replaced)) {
    return exprStr.replace(/\{([^}]+)\}/g, (_, tok) => String(resolveField(tok) ?? ''));
  }

  try {
    // eslint-disable-next-line no-new-func
    const out = Function(`"use strict"; return (${replaced});`)();
    if (typeof out === 'number') {
      if (!Number.isFinite(out)) return '#DIV/0!';
      return Math.round(out * 100) / 100;
    }
    return out ?? '';
  } catch {
    return '#VALUE!';
  }
}

/**
 * Hydrate records of a table with computed & system fields
 * (`auto_number`, `created_by`, `updated_by`, `created_at`, `updated_at`, `lookup`, `rollup`, `formula`).
 * `lookupTableRecords(targetTableId)` returns array of `{ id, values, deleted_at }` from target table.
 */
export function hydrateComputedRecords(table, records, lookupTableRecords = () => [], { vnToday = null } = {}) {
  const fields = Array.isArray(table?.fields) ? table.fields : [];
  const systemOrComputed = fields.filter((f) =>
    ['auto_number', 'created_by', 'updated_by', 'created_at', 'updated_at', 'formula', 'lookup', 'rollup'].includes(f.type),
  );
  if (systemOrComputed.length === 0) return records;

  const targetCache = new Map();
  const getTargetRecords = (tblId) => {
    if (!tblId) return [];
    if (!targetCache.has(tblId)) {
      const rows = (lookupTableRecords(tblId) || []).filter((tr) => !tr?.deleted_at);
      targetCache.set(tblId, rows);
    }
    return targetCache.get(tblId);
  };

  return records.map((rec, idx) => {
    const nextValues = { ...(rec.values || {}) };

    // Pass 0: system & auto_number fields
    for (const f of systemOrComputed) {
      if (f.type === 'auto_number') {
        const num = rec.auto_number ?? idx + 1;
        const prefix = String(f.config?.prefix || '').trim();
        nextValues[f.id] = prefix ? `${prefix}-${String(num).padStart(3, '0')}` : num;
      } else if (f.type === 'created_by') {
        nextValues[f.id] = rec.created_by || nextValues[f.id] || '';
      } else if (f.type === 'updated_by') {
        nextValues[f.id] = rec.updated_by || rec.created_by || nextValues[f.id] || '';
      } else if (f.type === 'created_at') {
        nextValues[f.id] = rec.created_at || nextValues[f.id] || '';
      } else if (f.type === 'updated_at') {
        nextValues[f.id] = rec.updated_at || rec.created_at || nextValues[f.id] || '';
      }
    }

    // Pass 1: lookup & rollup
    for (const f of systemOrComputed) {
      if (f.type !== 'lookup' && f.type !== 'rollup') continue;
      const cfg = f.config || {};
      const linkFieldId = cfg.link_field_id || f.link_field_id;
      const targetTableId = cfg.target_table_id || f.target_table_id;
      const targetFieldId = cfg.target_field_id || f.target_field_id;
      const rawLink = linkFieldId ? nextValues[linkFieldId] : null;
      const linkedIds = Array.isArray(rawLink)
        ? rawLink.map(String)
        : rawLink
          ? String(rawLink).split(',').map((s) => s.trim()).filter(Boolean)
          : [];

      const targetRecs = getTargetRecords(targetTableId);
      const matched = targetRecs.filter(
        (tr) => linkedIds.includes(tr.id) || (targetFieldId && linkedIds.includes(String(tr.values?.[targetFieldId] ?? ''))),
      );
      const vals = matched
        .map((tr) => (targetFieldId ? tr.values?.[targetFieldId] : Object.values(tr.values || {})[0]))
        .filter((v) => v !== undefined && v !== null && v !== '');

      if (f.type === 'lookup') {
        nextValues[f.id] = vals.join(', ');
      } else {
        const agg = String(cfg.agg || f.agg || 'sum').toLowerCase();
        const nums = vals.map(toNum);
        if (agg === 'count') nextValues[f.id] = matched.length;
        else if (agg === 'avg') nextValues[f.id] = nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : 0;
        else if (agg === 'min') nextValues[f.id] = nums.length ? Math.min(...nums) : 0;
        else if (agg === 'max') nextValues[f.id] = nums.length ? Math.max(...nums) : 0;
        else nextValues[f.id] = Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100;
      }
    }

    // Pass 2: formula
    for (const f of systemOrComputed) {
      if (f.type !== 'formula') continue;
      const expression = f.config?.expression || f.formula || f.expression || '';
      nextValues[f.id] = evaluateBaseFormula(expression, nextValues, fields, { vnToday });
    }

    return { ...rec, values: nextValues };
  });
}
