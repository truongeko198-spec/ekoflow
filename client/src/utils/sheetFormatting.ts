import {
  COLS,
  ROWS,
  evaluateCell,
  formatCellDisplay,
  parseCellRef,
  type SheetEvalOptions,
  type SheetLocale,
} from './sheetFormula.ts';
import type {
  SheetCell,
  SheetDataValidation,
  SheetMergeRange,
  SheetProtectedRange,
  SheetTab,
} from '../types.ts';

export interface RangeBounds {
  c1: number;
  c2: number;
  r1: number;
  r2: number;
  start: string;
  end: string;
  label: string;
}

export function parseRangeBounds(rangeStr: string): RangeBounds | null {
  const clean = String(rangeStr || '').trim().toUpperCase();
  if (!clean) return null;
  const [rawStart, rawEnd] = clean.includes(':') ? clean.split(':') : [clean, clean];
  const a = parseCellRef(rawStart);
  const b = parseCellRef(rawEnd || rawStart);
  if (!a || !b) return null;
  const c1 = Math.min(a.col, b.col);
  const c2 = Math.max(a.col, b.col);
  const r1 = Math.min(a.row, b.row);
  const r2 = Math.max(a.row, b.row);
  const start = `${COLS[c1]}${r1}`;
  const end = `${COLS[c2]}${r2}`;
  return { c1, c2, r1, r2, start, end, label: start === end ? start : `${start}:${end}` };
}

export function isCoordInRange(coord: string, rangeStr: string): boolean {
  const p = parseCellRef(coord);
  const b = parseRangeBounds(rangeStr);
  if (!p || !b) return false;
  return p.col >= b.c1 && p.col <= b.c2 && p.row >= b.r1 && p.row <= b.r2;
}

export function rangeOverlaps(rangeA: string, rangeB: string): boolean {
  const a = parseRangeBounds(rangeA);
  const b = parseRangeBounds(rangeB);
  if (!a || !b) return false;
  return a.c1 <= b.c2 && a.c2 >= b.c1 && a.r1 <= b.r2 && a.r2 >= b.r1;
}

export interface MergeAnchorInfo {
  start: string;
  end: string;
  colSpan: number;
  rowSpan: number;
  c1: number;
  c2: number;
  r1: number;
  r2: number;
}

export function buildMergeIndex(merges?: SheetMergeRange[]): {
  anchors: Map<string, MergeAnchorInfo>;
  covered: Set<string>;
} {
  const anchors = new Map<string, MergeAnchorInfo>();
  const covered = new Set<string>();
  for (const m of merges || []) {
    const b = parseRangeBounds(`${m.start}:${m.end}`);
    if (!b) continue;
    const colSpan = b.c2 - b.c1 + 1;
    const rowSpan = b.r2 - b.r1 + 1;
    if (colSpan <= 1 && rowSpan <= 1) continue;
    anchors.set(b.start, {
      start: b.start,
      end: b.end,
      colSpan,
      rowSpan,
      c1: b.c1,
      c2: b.c2,
      r1: b.r1,
      r2: b.r2,
    });
    for (let r = b.r1; r <= b.r2; r += 1) {
      for (let c = b.c1; c <= b.c2; c += 1) {
        const key = `${COLS[c]}${r}`;
        if (key !== b.start) covered.add(key);
      }
    }
  }
  return { anchors, covered };
}

export function findValidationForCoord(
  coord: string,
  validations?: SheetDataValidation[],
): SheetDataValidation | null {
  for (let i = (validations || []).length - 1; i >= 0; i -= 1) {
    const v = validations![i];
    if (v && isCoordInRange(coord, v.range) && Array.isArray(v.options) && v.options.length > 0) {
      return v;
    }
  }
  return null;
}

export function findProtectionForCoord(
  coord: string,
  protectedRanges?: SheetProtectedRange[],
): SheetProtectedRange | null {
  for (const p of protectedRanges || []) {
    if (p && isCoordInRange(coord, p.range)) return p;
  }
  return null;
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cellBorderCss(border?: SheetCell['border']): string {
  if (!border) return 'border: 1px solid #d1d5db;';
  const t = border.top || '1px solid #d1d5db';
  const r = border.right || '1px solid #d1d5db';
  const b = border.bottom || '1px solid #d1d5db';
  const l = border.left || '1px solid #d1d5db';
  return `border-top: ${t}; border-right: ${r}; border-bottom: ${b}; border-left: ${l};`;
}

export function buildPrintableSheetHtml(
  title: string,
  tab: SheetTab,
  opts: { locale?: SheetLocale; evalOptions?: SheetEvalOptions; generatedAtLabel?: string } = {},
): string {
  const locale = opts.locale === 'en' ? 'en' : 'vi';
  const cells = tab?.cells || {};
  const { anchors, covered } = buildMergeIndex(tab?.merges);

  let maxRow = 1;
  let maxCol = 0;
  for (const coord of Object.keys(cells)) {
    const p = parseCellRef(coord);
    if (p) {
      if (p.row > maxRow) maxRow = p.row;
      if (p.col > maxCol) maxCol = p.col;
    }
  }
  for (const m of tab?.merges || []) {
    const b = parseRangeBounds(`${m.start}:${m.end}`);
    if (b) {
      if (b.r2 > maxRow) maxRow = b.r2;
      if (b.c2 > maxCol) maxCol = b.c2;
    }
  }
  maxRow = Math.min(ROWS, Math.max(1, maxRow));
  maxCol = Math.min(COLS.length - 1, Math.max(0, maxCol));

  const rowHtml: string[] = [];
  for (let r = 1; r <= maxRow; r += 1) {
    const tds: string[] = [];
    for (let c = 0; c <= maxCol; c += 1) {
      const colLetter = COLS[c];
      const coord = `${colLetter}${r}`;
      if (covered.has(coord)) continue;
      const anchor = anchors.get(coord);
      const cell = cells[coord];
      const rawVal = cell ? evaluateCell(coord, cells, opts.evalOptions) : '';
      const displayVal = cell
        ? formatCellDisplay(rawVal, cell.fmt, locale, { decimals: cell.decimals, dateFormat: cell.dateFormat })
        : '';
      const styles: string[] = [
        cellBorderCss(cell?.border),
        'padding: 5px 7px;',
        `text-align: ${escapeHtml(cell?.align || 'left')};`,
      ];
      if (cell?.bg) styles.push(`background: ${escapeHtml(cell.bg)};`);
      if (cell?.color) styles.push(`color: ${escapeHtml(cell.color)};`);
      if (cell?.bold) styles.push('font-weight: 700;');
      if (cell?.italic) styles.push('font-style: italic;');
      if (cell?.underline) styles.push('text-decoration: underline;');
      const attrs = [
        anchor && anchor.colSpan > 1 ? `colspan="${anchor.colSpan}"` : '',
        anchor && anchor.rowSpan > 1 ? `rowspan="${anchor.rowSpan}"` : '',
        `style="${styles.join(' ')}"`,
      ]
        .filter(Boolean)
        .join(' ');
      tds.push(`<td ${attrs}>${escapeHtml(displayVal)}</td>`);
    }
    rowHtml.push(`<tr>${tds.join('')}</tr>`);
  }

  const colHeaderTds = Array.from({ length: maxCol + 1 }, (_, c) => `<th>${COLS[c]}</th>`).join('');
  const safeTitle = escapeHtml(title || 'EkoSheet');
  const safeTab = escapeHtml(tab?.name || 'Sheet1');
  const metaLine = opts.generatedAtLabel ? `<div class="meta">${escapeHtml(opts.generatedAtLabel)} · ${safeTab}</div>` : `<div class="meta">${safeTab}</div>`;

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle} — ${safeTab}</title>
  <style>
    @page { size: landscape; margin: 12mm; }
    body { font-family: "Be Vietnam Pro", Inter, "Microsoft YaHei", sans-serif; color: #1f2329; margin: 0; padding: 16px; font-size: 12px; }
    h1 { font-size: 18px; margin: 0 0 4px; color: #0B1F5C; }
    .meta { font-size: 11px; color: #64748b; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; table-layout: auto; }
    th { background: #f1f5f9; border: 1px solid #cbd5e1; padding: 4px 6px; font-size: 11px; color: #475569; text-align: center; }
    td { font-size: 12px; vertical-align: middle; white-space: pre-wrap; }
    @media print { body { padding: 0; } }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  ${metaLine}
  <table>
    <thead><tr>${colHeaderTds}</tr></thead>
    <tbody>
      ${rowHtml.join('\n      ')}
    </tbody>
  </table>
</body>
</html>`;
}
