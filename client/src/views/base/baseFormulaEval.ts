import { colIndexToLetter, evaluateCell } from '../../utils/sheetFormula';
import type { BaseField, SheetCell } from '../../types';

/**
 * Evaluates a Base formula expression (`{field_id}` or `{Tên trường}`) using R27's
 * Pratt-parser formula engine (`sheetFormula.ts`) with VN timezone & standard error propagation.
 */
export function evaluateBaseFormulaClient(
  expression: string,
  values: Record<string, any> = {},
  fields: BaseField[] = [],
): string | number {
  const cleanExpr = String(expression || '').trim().replace(/^=\s*/, '');
  if (!cleanExpr) return '';

  const nameToId = new Map<string, string>();
  fields.forEach((f) => {
    if (f?.id) {
      nameToId.set(f.id, f.id);
      if (f.name) nameToId.set(f.name.trim().toLowerCase(), f.id);
    }
  });

  const cells: Record<string, SheetCell> = {};
  const idToCell = new Map<string, string>();
  fields.forEach((f, idx) => {
    if (idx >= 190 || !f?.id) return;
    const coord = `${colIndexToLetter(idx)}1`;
    idToCell.set(f.id, coord);
    const rawVal = values[f.id];
    const scalar = Array.isArray(rawVal)
      ? rawVal.join(', ')
      : typeof rawVal === 'boolean'
        ? (rawVal ? 1 : 0)
        : (rawVal ?? '');
    cells[coord] = { v: String(scalar ?? '') };
  });

  const translated = cleanExpr.replace(/\{([^}]+)\}/g, (_m, tok) => {
    const key = String(tok || '').trim();
    const fid = nameToId.get(key) || nameToId.get(key.toLowerCase()) || key;
    const coord = idToCell.get(fid);
    if (coord) return coord;
    const raw = values[fid];
    if (typeof raw === 'number') return String(raw);
    return JSON.stringify(String(raw ?? ''));
  });

  const outCoord = 'GR1'; // col 199 (always < 200 and unused by fields)
  cells[outCoord] = { v: `=${translated}` };
  try {
    return evaluateCell(outCoord, cells, { locale: 'vi' });
  } catch {
    return '#VALUE!';
  }
}
