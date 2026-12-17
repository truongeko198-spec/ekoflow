import type { SheetCell } from '../types';
import { getIntlLocale } from './fmt.ts';

export const COLS_COUNT = 200;
export const ROWS = 5000;

export function colIndexToLetter(index: number): string {
  if (!Number.isInteger(index) || index < 0) return '';
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

export function colLetterToIndex(letters: string): number {
  const clean = String(letters || '').toUpperCase().trim();
  if (!/^[A-Z]+$/.test(clean)) return -1;
  let acc = 0;
  for (let i = 0; i < clean.length; i += 1) {
    acc = acc * 26 + (clean.charCodeAt(i) - 64);
  }
  return acc - 1;
}

export const COLS: string[] = Array.from({ length: COLS_COUNT }, (_, i) => colIndexToLetter(i));

export type SheetLocale = 'vi' | 'en';
export type SheetFormulaError =
  | '#DIV/0!'
  | '#REF!'
  | '#NAME?'
  | '#VALUE!'
  | '#N/A'
  | '#CIRCULAR!'
  | '#NUM!'
  | '#SPILL!'
  | '#CALC!';

const FORMULA_ERRORS = new Set<string>([
  '#DIV/0!',
  '#REF!',
  '#NAME?',
  '#VALUE!',
  '#N/A',
  '#CIRCULAR!',
  '#NUM!',
  '#SPILL!',
  '#CALC!',
  '#NULL!',
  '#ERR!',
]);

export function isFormulaError(val: unknown): val is SheetFormulaError {
  return typeof val === 'string' && FORMULA_ERRORS.has(val.trim().toUpperCase());
}

export interface SpillEntry {
  value: SheetVal;
  anchor: string;
  rowOffset: number;
  colOffset: number;
}

export interface SpillAnchorInfo {
  rows: number;
  cols: number;
  endCoord: string;
  error?: '#SPILL!';
}

export interface SheetSpillMap {
  spilledCells: Record<string, SpillEntry>;
  anchors: Record<string, SpillAnchorInfo>;
  anchorValues: Record<string, SheetVal>;
}

export interface SheetEvalOptions {
  sheetsByName?: Record<string, Record<string, SheetCell>>;
  currentSheetName?: string;
  locale?: SheetLocale;
  now?: Date;
  spillMap?: SheetSpillMap;
}

export function parseCellRefWithLocks(
  coord: string,
): { col: number; row: number; colAbs: boolean; rowAbs: boolean } | null {
  const m = String(coord || '').trim().toUpperCase().match(/^(\$?)([A-Z]+)(\$?)(\d+)$/);
  if (!m) return null;
  const col = colLetterToIndex(m[2]);
  const row = Number(m[4]);
  if (col < 0 || col >= COLS_COUNT || !Number.isInteger(row) || row < 1 || row > ROWS) return null;
  return {
    col,
    row,
    colAbs: m[1] === '$',
    rowAbs: m[3] === '$',
  };
}

export function parseCellRef(coord: string): { col: number; row: number } | null {
  const parsed = parseCellRefWithLocks(coord);
  if (!parsed) return null;
  return { col: parsed.col, row: parsed.row };
}

function formatCellRef(col: number, row: number, colAbs = false, rowAbs = false): string | null {
  if (col < 0 || col >= COLS_COUNT || row < 1 || row > ROWS) return null;
  return `${colAbs ? '$' : ''}${colIndexToLetter(col)}${rowAbs ? '$' : ''}${row}`;
}

export function expandRange(start: string, end: string): string[] {
  const s = parseCellRef(start);
  const e = parseCellRef(end);
  if (!s || !e) return [];
  const c1 = Math.min(s.col, e.col);
  const c2 = Math.max(s.col, e.col);
  const r1 = Math.min(s.row, e.row);
  const r2 = Math.max(s.row, e.row);
  const out: string[] = [];
  for (let r = r1; r <= r2; r += 1) {
    for (let c = c1; c <= c2; c += 1) {
      out.push(`${colIndexToLetter(c)}${r}`);
    }
  }
  return out;
}

function transformFormulaTokens(
  formula: string,
  refMapper: (ref: { col: number; row: number; colAbs: boolean; rowAbs: boolean }) => string | null,
  collapseOutOfBounds = false,
): string {
  if (!formula.startsWith('=')) return formula;
  let out = '';
  let i = 0;
  let outOfBounds = false;

  while (i < formula.length) {
    const ch = formula[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < formula.length) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += formula.slice(i, j);
      i = j;
      continue;
    }

    if (ch === "'") {
      let j = i + 1;
      while (j < formula.length) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      // If followed by ! and cell ref(s), preserve cross-sheet reference untouched
      if (formula[j] === '!') {
        const restMatch = formula.slice(j + 1).match(/^(\$?[A-Za-z]+\$?\d+(?::\$?[A-Za-z]+\$?\d+)?)/);
        if (restMatch) {
          out += formula.slice(i, j + 1 + restMatch[0].length);
          i = j + 1 + restMatch[0].length;
          continue;
        }
      }
      out += formula.slice(i, j);
      i = j;
      continue;
    }

    // Unquoted cross-sheet prefix Sheet2!A1(:B2) -> preserve untouched
    const crossSheetMatch = formula.slice(i).match(/^[A-Za-z0-9_.\u00C0-\u024F\u1E00-\u1EFF]+!\$?[A-Za-z]+\$?\d+(?::\$?[A-Za-z]+\$?\d+)?/);
    if (crossSheetMatch && (i === 0 || !/[A-Za-z0-9_]/.test(formula[i - 1]))) {
      out += crossSheetMatch[0];
      i += crossSheetMatch[0].length;
      continue;
    }

    const slice = formula.slice(i);
    const refMatch = slice.match(/^(\$?[A-Za-z]+\$?\d+)(?![A-Za-z0-9_(])/);
    if (refMatch && (i === 0 || !/[A-Za-z0-9_$!]/.test(formula[i - 1]))) {
      const parsed = parseCellRefWithLocks(refMatch[1]);
      if (parsed) {
        const mapped = refMapper(parsed);
        if (!mapped) {
          outOfBounds = true;
          out += '#REF!';
        } else {
          out += mapped;
        }
        i += refMatch[1].length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return collapseOutOfBounds && outOfBounds ? '=#REF!' : out;
}

export function shiftFormulaRefs(formula: string, dCol: number, dRow: number): string {
  if (!formula.startsWith('=') || (dCol === 0 && dRow === 0)) return formula;
  return transformFormulaTokens(
    formula,
    (ref) => {
      const nc = ref.colAbs ? ref.col : ref.col + dCol;
      const nr = ref.rowAbs ? ref.row : ref.row + dRow;
      return formatCellRef(nc, nr, ref.colAbs, ref.rowAbs);
    },
    true,
  );
}

export function insertRowAt(cells: Record<string, SheetCell>, atRow: number): Record<string, SheetCell> {
  const next: Record<string, SheetCell> = {};
  for (const [coord, cell] of Object.entries(cells)) {
    const p = parseCellRef(coord);
    if (!p) continue;
    const destRow = p.row >= atRow ? p.row + 1 : p.row;
    if (destRow > ROWS) continue;
    const nextV = cell.v?.startsWith('=')
      ? transformFormulaTokens(cell.v, (ref) =>
          formatCellRef(ref.col, ref.row >= atRow ? ref.row + 1 : ref.row, ref.colAbs, ref.rowAbs),
        )
      : cell.v;
    next[`${colIndexToLetter(p.col)}${destRow}`] = { ...cell, v: nextV };
  }
  return next;
}

export function deleteRowAt(cells: Record<string, SheetCell>, atRow: number): Record<string, SheetCell> {
  const next: Record<string, SheetCell> = {};
  for (const [coord, cell] of Object.entries(cells)) {
    const p = parseCellRef(coord);
    if (!p || p.row === atRow) continue;
    const destRow = p.row > atRow ? p.row - 1 : p.row;
    const nextV = cell.v?.startsWith('=')
      ? transformFormulaTokens(cell.v, (ref) => {
          if (ref.row === atRow) return null;
          return formatCellRef(ref.col, ref.row > atRow ? ref.row - 1 : ref.row, ref.colAbs, ref.rowAbs);
        })
      : cell.v;
    next[`${colIndexToLetter(p.col)}${destRow}`] = { ...cell, v: nextV };
  }
  return next;
}

export function insertColAt(cells: Record<string, SheetCell>, atCol: number): Record<string, SheetCell> {
  const next: Record<string, SheetCell> = {};
  for (const [coord, cell] of Object.entries(cells)) {
    const p = parseCellRef(coord);
    if (!p) continue;
    const destCol = p.col >= atCol ? p.col + 1 : p.col;
    if (destCol >= COLS_COUNT) continue;
    const nextV = cell.v?.startsWith('=')
      ? transformFormulaTokens(cell.v, (ref) =>
          formatCellRef(ref.col >= atCol ? ref.col + 1 : ref.col, ref.row, ref.colAbs, ref.rowAbs),
        )
      : cell.v;
    next[`${colIndexToLetter(destCol)}${p.row}`] = { ...cell, v: nextV };
  }
  return next;
}

export function deleteColAt(cells: Record<string, SheetCell>, atCol: number): Record<string, SheetCell> {
  const next: Record<string, SheetCell> = {};
  for (const [coord, cell] of Object.entries(cells)) {
    const p = parseCellRef(coord);
    if (!p || p.col === atCol) continue;
    const destCol = p.col > atCol ? p.col - 1 : p.col;
    const nextV = cell.v?.startsWith('=')
      ? transformFormulaTokens(cell.v, (ref) => {
          if (ref.col === atCol) return null;
          return formatCellRef(ref.col > atCol ? ref.col - 1 : ref.col, ref.row, ref.colAbs, ref.rowAbs);
        })
      : cell.v;
    next[`${colIndexToLetter(destCol)}${p.row}`] = { ...cell, v: nextV };
  }
  return next;
}

export function parseLocalizedNumber(raw: unknown, locale: SheetLocale = 'vi'): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (raw === null || raw === undefined) return null;
  const s0 = String(raw).trim();
  if (!s0 || isFormulaError(s0)) return null;

  let s = s0.replace(/[\u00A0\s]/g, '').replace(/[₫$€]/g, '');
  let isPercent = false;
  if (s.endsWith('%')) {
    isPercent = true;
    s = s.slice(0, -1);
  }
  if (!s) return null;

  let parsed = Number.NaN;
  if (locale === 'vi') {
    if (/^[+-]?\d{1,3}(\.\d{3})*,\d+$/.test(s) || /^[+-]?\d+\.\d+,\d+$/.test(s)) {
      parsed = Number(s.replace(/\./g, '').replace(',', '.'));
    } else if (/^[+-]?\d+,\d+$/.test(s)) {
      parsed = Number(s.replace(',', '.'));
    } else if (/^[+-]?\d{1,3}(\.\d{3})+$/.test(s)) {
      parsed = Number(s.replace(/\./g, ''));
    } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
      parsed = Number(s);
    }
  } else {
    if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
      parsed = Number(s.replace(/,/g, ''));
    } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
      parsed = Number(s);
    }
  }

  if (!Number.isFinite(parsed)) return null;
  return isPercent ? parsed / 100 : parsed;
}

// =========================================================================
// Date & VN Time Helpers (Asia/Ho_Chi_Minh = UTC+7, calendar dates in UTC)
// =========================================================================

const VN_OFFSET_MS = 7 * 3600_000;
const DAY_MS = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function getVnNowParts(nowDate?: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const baseMs = nowDate instanceof Date ? nowDate.getTime() : Date.now();
  const vn = new Date(baseMs + VN_OFFSET_MS);
  return {
    year: vn.getUTCFullYear(),
    month: vn.getUTCMonth() + 1,
    day: vn.getUTCDate(),
    hour: vn.getUTCHours(),
    minute: vn.getUTCMinutes(),
    second: vn.getUTCSeconds(),
  };
}

function formatIsoDateUtc(ms: number): string {
  const d = new Date(ms);
  return `${pad4(d.getUTCFullYear())}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function makeUtcDateMs(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day);
}

function parseSheetDate(val: SheetVal, locale: SheetLocale = 'vi'): number | null {
  if (typeof val === 'boolean') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    // Excel serial days since 1899-12-30
    return Date.UTC(1899, 11, 30) + Math.trunc(val) * DAY_MS;
  }
  const s = String(val || '').trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD (with optional time)
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    const ms = Date.UTC(y, m - 1, d);
    const check = new Date(ms);
    if (check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d) {
      return ms;
    }
    return null;
  }

  // DD/MM/YYYY (VN default) or MM/DD/YYYY (EN)
  const slash = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s.*)?$/);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const y = Number(slash[3]);
    const day = locale === 'en' && b > 12 ? b : locale === 'en' && a <= 12 ? b : a;
    const month = locale === 'en' && b > 12 ? a : locale === 'en' && a <= 12 ? a : b;
    const ms = Date.UTC(y, month - 1, day);
    const check = new Date(ms);
    if (check.getUTCFullYear() === y && check.getUTCMonth() === month - 1 && check.getUTCDate() === day) {
      return ms;
    }
    return null;
  }

  return null;
}

// =========================================================================
// Tokenizer
// =========================================================================

type TokenType =
  | 'NUMBER'
  | 'STRING'
  | 'BOOL'
  | 'ERROR'
  | 'SHEET_REF'
  | 'CELL_REF'
  | 'IDENT'
  | 'OP'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'SEMI'
  | 'COLON'
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  numValue?: number;
  sheetName?: string;
  coord?: string;
}

function parenGroupHasTopSemicolon(expr: string, openParenIdx: number): boolean {
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < expr.length && depth > 0) {
    const ch = expr[i];
    if (ch === '"') {
      i += 1;
      while (i < expr.length) {
        if (expr[i] === '"') {
          if (expr[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < expr.length) {
        if (expr[i] === "'") {
          if (expr[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ';' && depth === 1) return true;
    i += 1;
  }
  return false;
}

function tokenizeFormula(formula: string, locale: SheetLocale): Token[] {
  const src = formula.startsWith('=') ? formula.slice(1) : formula;
  const tokens: Token[] = [];
  // Track per-paren-depth whether `,` inside numbers can be decimal (outside any call or inside `;`-delimited call)
  const callUsesSemicolonStack: boolean[] = [];

  let i = 0;
  const len = src.length;

  const allowViDecimalComma = () =>
    locale === 'vi' &&
    (callUsesSemicolonStack.length === 0 || callUsesSemicolonStack[callUsesSemicolonStack.length - 1] === true);

  while (i < len) {
    const ch = src[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // String literal "..."
    if (ch === '"') {
      let j = i + 1;
      let str = '';
      let closed = false;
      while (j < len) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            str += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        str += src[j];
        j += 1;
      }
      if (!closed) {
        tokens.push({ type: 'ERROR', value: '#VALUE!' });
        break;
      }
      tokens.push({ type: 'STRING', value: str });
      i = j;
      continue;
    }

    // Quoted sheet reference: 'Sheet Name'!$A$1
    if (ch === "'") {
      let j = i + 1;
      let sheetName = '';
      let closed = false;
      while (j < len) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            sheetName += "'";
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        sheetName += src[j];
        j += 1;
      }
      if (!closed || src[j] !== '!') {
        tokens.push({ type: 'ERROR', value: '#REF!' });
        i = j;
        continue;
      }
      j += 1; // skip !
      const refM = src.slice(j).match(/^\$?[A-Za-z]+\$?\d+/);
      if (!refM) {
        tokens.push({ type: 'ERROR', value: '#REF!' });
        i = j;
        continue;
      }
      tokens.push({
        type: 'SHEET_REF',
        value: `${sheetName}!${refM[0].toUpperCase()}`,
        sheetName,
        coord: refM[0].toUpperCase(),
      });
      i = j + refM[0].length;
      continue;
    }

    // Error literal (#DIV/0!, #REF!, #NAME?, #VALUE!, #N/A, #CIRCULAR!, #SPILL!, #CALC!, etc.)
    if (ch === '#') {
      const errM = src.slice(i).match(/^#(?:DIV\/0!|NAME\?|VALUE!|REF!|CIRCULAR!|SPILL!|CALC!|N\/A|NUM!|NULL!|ERR!)/i);
      if (errM) {
        tokens.push({ type: 'ERROR', value: errM[0].toUpperCase() });
        i += errM[0].length;
      } else {
        tokens.push({ type: 'ERROR', value: '#NAME?' });
        i += 1;
      }
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let matched = '';
      let numVal = 0;

      if (allowViDecimalComma()) {
        // Match VN grouped thousands with decimal comma (1.234,56), simple comma decimal (1,5), or standard number (1000.5 / 1e5)
        const viGrouped = src.slice(i).match(/^\d{1,3}(?:\.\d{3})+,\d+(?:[eE][+-]?\d+)?/);
        const viComma = src.slice(i).match(/^\d+,\d+(?:[eE][+-]?\d+)?/);
        if (viGrouped) {
          matched = viGrouped[0];
          numVal = Number(matched.replace(/\./g, '').replace(',', '.'));
        } else if (viComma) {
          matched = viComma[0];
          numVal = Number(matched.replace(',', '.'));
        }
      }

      if (!matched) {
        const stdNum = src.slice(i).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
        if (stdNum) {
          matched = stdNum[0];
          numVal = Number(matched);
        }
      }

      if (matched) {
        tokens.push({ type: 'NUMBER', value: matched, numValue: numVal });
        i += matched.length;
        continue;
      }
    }

    // Punctuation
    if (ch === '(') {
      callUsesSemicolonStack.push(parenGroupHasTopSemicolon(src, i));
      tokens.push({ type: 'LPAREN', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (callUsesSemicolonStack.length > 0) callUsesSemicolonStack.pop();
      tokens.push({ type: 'RPAREN', value: ')' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',' });
      i += 1;
      continue;
    }
    if (ch === ';') {
      tokens.push({ type: 'SEMI', value: ';' });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'COLON', value: ':' });
      i += 1;
      continue;
    }

    // Multi-char comparison operators
    const twoChar = src.slice(i, i + 2);
    if (twoChar === '<=' || twoChar === '>=' || twoChar === '<>' || twoChar === '!=') {
      tokens.push({ type: 'OP', value: twoChar });
      i += 2;
      continue;
    }
    if ('+-*/^&=<>%'.includes(ch)) {
      tokens.push({ type: 'OP', value: ch });
      i += 1;
      continue;
    }

    // Unquoted Sheet!Ref, CellRef, BOOL, or Function/Identifier
    const identSlice = src.slice(i);
    // Check unquoted sheet ref: e.g. Sheet2!$A$1 or Revenue_Q4!B2
    const unquotedSheet = identSlice.match(/^([A-Za-z0-9_.\u00C0-\u024F\u1E00-\u1EFF]+)!(\$?[A-Za-z]+\$?\d+)/);
    if (unquotedSheet) {
      tokens.push({
        type: 'SHEET_REF',
        value: unquotedSheet[0],
        sheetName: unquotedSheet[1],
        coord: unquotedSheet[2].toUpperCase(),
      });
      i += unquotedSheet[0].length;
      continue;
    }

    // Check cell ref ($A$1, A1, AA5000) — NOT followed by '('
    // (?!\d) stops a name like LOG10( being read as cell LOG1 followed by 0(
    const cellM = identSlice.match(/^(\$?[A-Za-z]+\$?\d+)(?!\d)(?!\s*\()/);
    if (cellM && !/^[A-Za-z]/.test(identSlice.slice(cellM[1].length))) {
      tokens.push({ type: 'CELL_REF', value: cellM[1].toUpperCase(), coord: cellM[1].toUpperCase() });
      i += cellM[1].length;
      continue;
    }

    // Identifier / Boolean / Function name
    const idM = identSlice.match(/^[A-Za-z_$][A-Za-z0-9_$.]*/);
    if (idM) {
      const upper = idM[0].toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({ type: 'BOOL', value: upper });
      } else {
        tokens.push({ type: 'IDENT', value: upper });
      }
      i += idM[0].length;
      continue;
    }

    // Unrecognized character
    tokens.push({ type: 'ERROR', value: '#VALUE!' });
    i += 1;
  }

  tokens.push({ type: 'EOF', value: '' });
  return tokens;
}

// =========================================================================
// AST & Recursive Descent / Pratt Parser
// =========================================================================

type AstNode =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'error'; value: SheetFormulaError }
  | { kind: 'cell'; coord: string; sheetName?: string }
  | { kind: 'range'; startCoord: string; endCoord: string; sheetName?: string }
  | { kind: 'unary'; op: '+' | '-'; arg: AstNode }
  | { kind: 'percent'; arg: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'call'; name: string; args: AstNode[] };

class FormulaParser {
  private tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.pos] || { type: 'EOF', value: '' };
  }

  private consume(): Token {
    const t = this.peek();
    this.pos += 1;
    return t;
  }

  parse(): AstNode {
    if (this.peek().type === 'EOF') return { kind: 'string', value: '' };
    const node = this.parseComparison();
    if (this.peek().type !== 'EOF') {
      return { kind: 'error', value: '#VALUE!' };
    }
    return node;
  }

  private parseComparison(): AstNode {
    let left = this.parseConcat();
    while (
      this.peek().type === 'OP' &&
      ['=', '<>', '!=', '<', '<=', '>', '>='].includes(this.peek().value)
    ) {
      const op = this.consume().value;
      const right = this.parseConcat();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseConcat(): AstNode {
    let left = this.parseAdditive();
    while (this.peek().type === 'OP' && this.peek().value === '&') {
      this.consume();
      const right = this.parseAdditive();
      left = { kind: 'binary', op: '&', left, right };
    }
    return left;
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    while (this.peek().type === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      const right = this.parseMultiplicative();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): AstNode {
    let left = this.parsePower();
    while (this.peek().type === 'OP' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value;
      const right = this.parsePower();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parsePower(): AstNode {
    const base = this.parseUnary();
    if (this.peek().type === 'OP' && this.peek().value === '^') {
      this.consume();
      const exp = this.parsePower(); // right-associative
      return { kind: 'binary', op: '^', left: base, right: exp };
    }
    return base;
  }

  private parseUnary(): AstNode {
    if (this.peek().type === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value as '+' | '-';
      const arg = this.parseUnary();
      return { kind: 'unary', op, arg };
    }
    let node = this.parsePostfix();
    return node;
  }

  private parsePostfix(): AstNode {
    let node = this.parsePrimary();
    while (this.peek().type === 'OP' && this.peek().value === '%') {
      this.consume();
      node = { kind: 'percent', arg: node };
    }
    return node;
  }

  private parsePrimary(): AstNode {
    const t = this.peek();

    if (t.type === 'NUMBER') {
      this.consume();
      return { kind: 'number', value: t.numValue ?? Number(t.value) };
    }
    if (t.type === 'STRING') {
      this.consume();
      return { kind: 'string', value: t.value };
    }
    if (t.type === 'BOOL') {
      this.consume();
      return { kind: 'bool', value: t.value === 'TRUE' };
    }
    if (t.type === 'ERROR') {
      this.consume();
      return { kind: 'error', value: t.value as SheetFormulaError };
    }

    if (t.type === 'SHEET_REF' || t.type === 'CELL_REF') {
      this.consume();
      const startCoord = t.coord || t.value;
      const sheetName = t.sheetName;
      if (this.peek().type === 'COLON') {
        this.consume();
        const endTok = this.peek();
        if (endTok.type === 'CELL_REF' || endTok.type === 'SHEET_REF') {
          this.consume();
          if (endTok.sheetName && sheetName && endTok.sheetName !== sheetName) {
            return { kind: 'error', value: '#REF!' };
          }
          return {
            kind: 'range',
            startCoord,
            endCoord: endTok.coord || endTok.value,
            sheetName: sheetName || endTok.sheetName,
          };
        }
        return { kind: 'error', value: '#REF!' };
      }
      return { kind: 'cell', coord: startCoord, sheetName };
    }

    if (t.type === 'IDENT') {
      this.consume();
      if (this.peek().type === 'LPAREN') {
        this.consume(); // '('
        const args: AstNode[] = [];
        if (this.peek().type !== 'RPAREN') {
          while (true) {
            if (this.peek().type === 'COMMA' || this.peek().type === 'SEMI') {
              // Omitted optional arg -> empty string
              args.push({ kind: 'string', value: '' });
            } else if (this.peek().type === 'RPAREN') {
              break;
            } else {
              args.push(this.parseComparison());
            }
            if (this.peek().type === 'COMMA' || this.peek().type === 'SEMI') {
              this.consume();
              if (this.peek().type === 'RPAREN') {
                args.push({ kind: 'string', value: '' });
                break;
              }
              continue;
            }
            break;
          }
        }
        if (this.peek().type !== 'RPAREN') {
          return { kind: 'error', value: '#VALUE!' };
        }
        this.consume();
        return { kind: 'call', name: t.value, args };
      }
      // Bare identifier not followed by '('
      return { kind: 'error', value: '#NAME?' };
    }

    if (t.type === 'LPAREN') {
      this.consume();
      const inner = this.parseComparison();
      if (this.peek().type !== 'RPAREN') {
        return { kind: 'error', value: '#VALUE!' };
      }
      this.consume();
      return inner;
    }

    this.consume();
    return { kind: 'error', value: '#VALUE!' };
  }
}

// =========================================================================
// AST Evaluator
// =========================================================================

type SheetVal = number | string | boolean;

interface EvalContext {
  cells: Record<string, SheetCell>;
  currentSheetName: string;
  sheetsByName: Record<string, Record<string, SheetCell>>;
  locale: SheetLocale;
  now?: Date;
  visited: Set<string>;
  readSpillMapsBySheet?: Map<string, SheetSpillMap>;
  skipSpillLookup?: boolean;
}

function resolveSheetCells(ctx: EvalContext, sheetName?: string): Record<string, SheetCell> | null {
  if (!sheetName) return ctx.cells;
  if (sheetName === ctx.currentSheetName) return ctx.cells;
  if (ctx.sheetsByName[sheetName]) return ctx.sheetsByName[sheetName];
  const lower = sheetName.toLowerCase();
  for (const [k, v] of Object.entries(ctx.sheetsByName)) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

function findExactSheetName(ctx: EvalContext, sheetName?: string): string {
  if (!sheetName || sheetName === ctx.currentSheetName) return ctx.currentSheetName;
  if (ctx.sheetsByName[sheetName]) return sheetName;
  const lower = sheetName.toLowerCase();
  for (const k of Object.keys(ctx.sheetsByName)) {
    if (k.toLowerCase() === lower) return k;
  }
  return sheetName;
}

const EMPTY_SPILL_MAP: SheetSpillMap = { spilledCells: {}, anchors: {}, anchorValues: {} };
const DYNAMIC_ARRAY_FN_RE = /\b(?:UNIQUE|FILTER|SORT)\s*\(/i;
const singleSheetSpillCache = new WeakMap<Record<string, SheetCell>, Map<string, SheetSpillMap>>();

function getOrComputeSpillMap(
  targetCells: Record<string, SheetCell>,
  sheetName: string,
  ctx: EvalContext,
): SheetSpillMap {
  if (ctx.readSpillMapsBySheet) {
    const existing = ctx.readSpillMapsBySheet.get(sheetName);
    if (existing) return existing;
    if (ctx.skipSpillLookup) return EMPTY_SPILL_MAP;
  } else if (ctx.skipSpillLookup) {
    return EMPTY_SPILL_MAP;
  }

  const sheetCount = Object.keys(ctx.sheetsByName).length;
  const cacheKey = `${ctx.locale}::${sheetName}`;
  if (sheetCount <= 1) {
    const byKey = singleSheetSpillCache.get(targetCells);
    const hit = byKey?.get(cacheKey);
    if (hit) return hit;
  }

  const computed = computeSheetSpills(targetCells, {
    sheetsByName: ctx.sheetsByName,
    currentSheetName: sheetName,
    locale: ctx.locale,
    now: ctx.now,
  });

  if (ctx.readSpillMapsBySheet) {
    ctx.readSpillMapsBySheet.set(sheetName, computed);
  }
  if (sheetCount <= 1) {
    let byKey = singleSheetSpillCache.get(targetCells);
    if (!byKey) {
      byKey = new Map();
      singleSheetSpillCache.set(targetCells, byKey);
    }
    byKey.set(cacheKey, computed);
  }
  return computed;
}

function evalCellRaw(
  coord: string,
  targetCells: Record<string, SheetCell>,
  sheetName: string,
  ctx: EvalContext,
): SheetVal {
  const parsed = parseCellRef(coord);
  if (!parsed) return '#REF!';
  const normCoord = `${colIndexToLetter(parsed.col)}${parsed.row}`;
  const visitKey = `${sheetName}!${normCoord}`;
  if (ctx.visited.has(visitKey)) return '#CIRCULAR!';

  const raw = targetCells[normCoord]?.v;
  if (!ctx.skipSpillLookup) {
    const spillMap = getOrComputeSpillMap(targetCells, sheetName, ctx);
    if ((raw === undefined || raw === null || raw === '') && spillMap.spilledCells[normCoord]) {
      return spillMap.spilledCells[normCoord].value;
    }
    if (Object.prototype.hasOwnProperty.call(spillMap.anchorValues, normCoord)) {
      return spillMap.anchorValues[normCoord];
    }
  }

  if (raw === undefined || raw === null || raw === '') return '';
  if (isFormulaError(raw)) return raw.trim().toUpperCase() as SheetFormulaError;

  if (typeof raw === 'string' && raw.startsWith('=')) {
    const nextVisited = new Set(ctx.visited);
    nextVisited.add(visitKey);
    const subCtx: EvalContext = {
      ...ctx,
      cells: targetCells,
      currentSheetName: sheetName,
      visited: nextVisited,
    };
    const tokens = tokenizeFormula(raw, ctx.locale);
    const ast = new FormulaParser(tokens).parse();
    return evalAstValue(ast, subCtx);
  }

  const num = parseLocalizedNumber(raw, ctx.locale);
  if (num !== null) return num;
  if (String(raw).toUpperCase() === 'TRUE') return true;
  if (String(raw).toUpperCase() === 'FALSE') return false;
  return String(raw);
}

function toNumberOrError(val: SheetVal, locale: SheetLocale, blankIsZero = true): number | SheetFormulaError {
  if (isFormulaError(val)) return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : '#VALUE!';
  if (typeof val === 'boolean') return val ? 1 : 0;
  const s = String(val).trim();
  if (s === '') return blankIsZero ? 0 : '#VALUE!';
  const parsed = parseLocalizedNumber(s, locale);
  if (parsed !== null) return parsed;
  if (s.toUpperCase() === 'TRUE') return 1;
  if (s.toUpperCase() === 'FALSE') return 0;
  return '#VALUE!';
}

function toBooleanOrError(val: SheetVal, locale: SheetLocale): boolean | SheetFormulaError {
  if (isFormulaError(val)) return val;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim();
  if (s === '') return false;
  const up = s.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  const num = parseLocalizedNumber(s, locale);
  if (num !== null) return num !== 0;
  return '#VALUE!';
}

function toDisplayString(val: SheetVal): string {
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  return String(val ?? '');
}

function compareSheetVals(a: SheetVal, b: SheetVal, locale: SheetLocale): number {
  const numA = typeof a === 'number' ? a : parseLocalizedNumber(a, locale);
  const numB = typeof b === 'number' ? b : parseLocalizedNumber(b, locale);
  if (numA !== null && numB !== null && a !== '' && b !== '') {
    return numA === numB ? 0 : numA < numB ? -1 : 1;
  }
  const strA = toDisplayString(a).toLowerCase();
  const strB = toDisplayString(b).toLowerCase();
  if (strA === strB) return 0;
  return strA < strB ? -1 : 1;
}

interface MatrixRange {
  kind: 'matrix';
  rows: number;
  cols: number;
  values: SheetVal[][]; // [r][c]
  flat: SheetVal[];
}

function isMatrixRange(v: unknown): v is MatrixRange {
  return typeof v === 'object' && v !== null && (v as MatrixRange).kind === 'matrix';
}

function makeMatrixRange(values: SheetVal[][]): MatrixRange {
  const rows = values.length;
  const cols = rows > 0 ? values[0].length : 0;
  const flat: SheetVal[] = [];
  for (const row of values) {
    for (const v of row) flat.push(v);
  }
  return { kind: 'matrix', rows, cols, values, flat };
}

function resolveRangeMatrix(node: AstNode, ctx: EvalContext): MatrixRange | SheetFormulaError {
  if (node.kind === 'error') return node.value;
  if (node.kind === 'range') {
    const targetCells = resolveSheetCells(ctx, node.sheetName);
    if (!targetCells) return '#REF!';
    const s = parseCellRef(node.startCoord);
    const e = parseCellRef(node.endCoord);
    if (!s || !e) return '#REF!';
    const targetSheet = findExactSheetName(ctx, node.sheetName);
    const c1 = Math.min(s.col, e.col);
    const c2 = Math.max(s.col, e.col);
    const r1 = Math.min(s.row, e.row);
    const r2 = Math.max(s.row, e.row);
    const values: SheetVal[][] = [];
    const flat: SheetVal[] = [];
    for (let r = r1; r <= r2; r += 1) {
      const rowArr: SheetVal[] = [];
      for (let c = c1; c <= c2; c += 1) {
        const coord = `${colIndexToLetter(c)}${r}`;
        const v = evalCellRaw(coord, targetCells, targetSheet, ctx);
        rowArr.push(v);
        flat.push(v);
      }
      values.push(rowArr);
    }
    return { kind: 'matrix', rows: r2 - r1 + 1, cols: c2 - c1 + 1, values, flat };
  }
  if (node.kind === 'cell') {
    const targetCells = resolveSheetCells(ctx, node.sheetName);
    if (!targetCells) return '#REF!';
    const targetSheet = findExactSheetName(ctx, node.sheetName);
    const v = evalCellRaw(node.coord, targetCells, targetSheet, ctx);
    return { kind: 'matrix', rows: 1, cols: 1, values: [[v]], flat: [v] };
  }
  const dyn = evalAstDynamic(node, ctx);
  if (isMatrixRange(dyn)) return dyn;
  if (isFormulaError(dyn)) return dyn;
  return { kind: 'matrix', rows: 1, cols: 1, values: [[dyn]], flat: [dyn] };
}

function matchesCriteria(cellVal: SheetVal, criteria: SheetVal, locale: SheetLocale): boolean {
  if (isFormulaError(cellVal)) {
    return isFormulaError(criteria) && cellVal === criteria;
  }
  if (isFormulaError(criteria)) return false;

  if (typeof criteria === 'number' || typeof criteria === 'boolean') {
    if (typeof cellVal === 'boolean' && typeof criteria === 'boolean') return cellVal === criteria;
    const cn = toNumberOrError(cellVal, locale, false);
    const kn = typeof criteria === 'number' ? criteria : criteria ? 1 : 0;
    return !isFormulaError(cn) && cn === kn;
  }

  const critStr = String(criteria ?? '').trim();
  const opM = critStr.match(/^(>=|<=|<>|!=|=|>|<)(.*)$/);
  if (opM) {
    const op = opM[1];
    const rhsRaw = opM[2].trim();
    const rhsNum = parseLocalizedNumber(rhsRaw, locale);
    const cellNum = typeof cellVal === 'number' ? cellVal : parseLocalizedNumber(cellVal, locale);
    if (rhsNum !== null && cellNum !== null && cellVal !== '') {
      if (op === '>') return cellNum > rhsNum;
      if (op === '>=') return cellNum >= rhsNum;
      if (op === '<') return cellNum < rhsNum;
      if (op === '<=') return cellNum <= rhsNum;
      if (op === '=') return cellNum === rhsNum;
      if (op === '<>' || op === '!=') return cellNum !== rhsNum;
    }
    const lhs = toDisplayString(cellVal).toLowerCase();
    const rhs = rhsRaw.toLowerCase();
    if (op === '=') return lhs === rhs;
    if (op === '<>' || op === '!=') return lhs !== rhs;
    if (op === '>') return lhs > rhs;
    if (op === '>=') return lhs >= rhs;
    if (op === '<') return lhs < rhs;
    if (op === '<=') return lhs <= rhs;
  }

  // Numeric match
  const critNum = parseLocalizedNumber(critStr, locale);
  if (critNum !== null && critStr !== '') {
    const cellNum = typeof cellVal === 'number' ? cellVal : parseLocalizedNumber(cellVal, locale);
    if (cellNum !== null && cellVal !== '') return cellNum === critNum;
  }

  // Wildcard (* and ?) case-insensitive match
  if (critStr.includes('*') || critStr.includes('?')) {
    const regexBody = critStr.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${regexBody}$`, 'i').test(toDisplayString(cellVal));
  }

  return toDisplayString(cellVal).toLowerCase() === critStr.toLowerCase();
}

function collectNumericFromArgs(
  args: AstNode[],
  ctx: EvalContext,
  opts: { allowErrors?: boolean } = {},
): { numbers: number[]; error: SheetFormulaError | null } {
  const numbers: number[] = [];
  for (const arg of args) {
    if (arg.kind === 'range') {
      const m = resolveRangeMatrix(arg, ctx);
      if (typeof m === 'string') return { numbers: [], error: m };
      for (const v of m.flat) {
        if (isFormulaError(v)) {
          if (!opts.allowErrors) return { numbers: [], error: v };
          continue;
        }
        if (typeof v === 'number') numbers.push(v);
      }
      continue;
    }
    if (arg.kind === 'cell') {
      const m = resolveRangeMatrix(arg, ctx);
      if (typeof m === 'string') return { numbers: [], error: m };
      const v = m.flat[0];
      if (isFormulaError(v)) {
        if (!opts.allowErrors) return { numbers: [], error: v };
        continue;
      }
      if (typeof v === 'number') numbers.push(v);
      else if (v !== '' && typeof v === 'string') {
        const parsed = parseLocalizedNumber(v, ctx.locale);
        if (parsed !== null) numbers.push(parsed);
      }
      continue;
    }
    const val = evalAstDynamic(arg, ctx);
    if (isMatrixRange(val)) {
      for (const v of val.flat) {
        if (isFormulaError(v)) {
          if (!opts.allowErrors) return { numbers: [], error: v };
          continue;
        }
        if (typeof v === 'number') numbers.push(v);
      }
      continue;
    }
    if (isFormulaError(val)) return { numbers: [], error: val };
    if (val === '') continue;
    const n = toNumberOrError(val, ctx.locale, false);
    if (isFormulaError(n)) return { numbers: [], error: n };
    numbers.push(n);
  }
  return { numbers, error: null };
}

function applyBinaryOp(op: string, l: SheetVal, r: SheetVal, locale: SheetLocale): SheetVal {
  if (isFormulaError(l)) return l;
  if (isFormulaError(r)) return r;

  if (op === '&') {
    return toDisplayString(l) + toDisplayString(r);
  }

  if (['=', '<>', '!=', '<', '<=', '>', '>='].includes(op)) {
    const cmp = compareSheetVals(l, r, locale);
    if (op === '=') return cmp === 0;
    if (op === '<>' || op === '!=') return cmp !== 0;
    if (op === '<') return cmp < 0;
    if (op === '<=') return cmp <= 0;
    if (op === '>') return cmp > 0;
    return cmp >= 0;
  }

  const ln = toNumberOrError(l, locale, true);
  if (isFormulaError(ln)) return ln;
  const rn = toNumberOrError(r, locale, true);
  if (isFormulaError(rn)) return rn;

  if (op === '+') return ln + rn;
  if (op === '-') return ln - rn;
  if (op === '*') return ln * rn;
  if (op === '/') {
    if (rn === 0) return '#DIV/0!';
    return ln / rn;
  }
  if (op === '^') {
    const res = Math.pow(ln, rn);
    return Number.isFinite(res) ? res : '#VALUE!';
  }
  return '#VALUE!';
}

function normalizeUniqueCellKey(val: SheetVal): string {
  if (typeof val === 'number') return `N:${val}`;
  if (typeof val === 'boolean') return `B:${val}`;
  return `S:${String(val ?? '').toLowerCase()}`;
}

function compareSortCellValues(a: SheetVal, b: SheetVal, order: 1 | -1, locale: SheetLocale): number {
  const blankA = a === '' || a === null || a === undefined;
  const blankB = b === '' || b === null || b === undefined;
  if (blankA && blankB) return 0;
  if (blankA) return 1; // Blanks always last
  if (blankB) return -1;

  const rank = (v: SheetVal): number => {
    if (isFormulaError(v)) return 3;
    if (typeof v === 'boolean') return 2;
    if (typeof v === 'number') return 0;
    return 1;
  };
  const rA = rank(a);
  const rB = rank(b);
  if (rA !== rB) {
    return (rA - rB) * order;
  }
  if (rA === 0) {
    const na = a as number;
    const nb = b as number;
    return na === nb ? 0 : (na < nb ? -1 : 1) * order;
  }
  if (rA === 2) {
    const ba = a ? 1 : 0;
    const bb = b ? 1 : 0;
    return (ba - bb) * order;
  }
  const sa = toDisplayString(a);
  const sb = toDisplayString(b);
  const la = sa.toLowerCase();
  const lb = sb.toLowerCase();
  if (la === lb) return 0;
  const cmp = la.localeCompare(lb, locale === 'vi' ? 'vi' : 'en');
  if (cmp !== 0) return (cmp < 0 ? -1 : 1) * order;
  return (la < lb ? -1 : 1) * order;
}

function isOmittedArg(node: AstNode | undefined): boolean {
  return !node || (node.kind === 'string' && node.value === '');
}

function evalDynamicArrayCall(name: string, args: AstNode[], ctx: EvalContext): SheetVal | MatrixRange | undefined {
  const fn = name.toUpperCase();

  if (fn === 'UNIQUE') {
    if (args.length < 1 || args.length > 3) return '#VALUE!';
    const arr = resolveRangeMatrix(args[0], ctx);
    if (typeof arr === 'string') return arr;
    if (arr.flat.includes('#CIRCULAR!')) return '#CIRCULAR!';

    let byCol = false;
    if (args.length >= 2 && !isOmittedArg(args[1])) {
      const b = toBooleanOrError(evalAstValue(args[1], ctx), ctx.locale);
      if (isFormulaError(b)) return b;
      byCol = b;
    }
    let exactlyOnce = false;
    if (args.length >= 3 && !isOmittedArg(args[2])) {
      const b = toBooleanOrError(evalAstValue(args[2], ctx), ctx.locale);
      if (isFormulaError(b)) return b;
      exactlyOnce = b;
    }

    if (!byCol) {
      const order: string[] = [];
      const entries = new Map<string, { row: SheetVal[]; count: number }>();
      for (let r = 0; r < arr.rows; r += 1) {
        const row = arr.values[r];
        const key = row.map(normalizeUniqueCellKey).join('\u0000');
        const hit = entries.get(key);
        if (hit) {
          hit.count += 1;
        } else {
          order.push(key);
          entries.set(key, { row: [...row], count: 1 });
        }
      }
      const outRows: SheetVal[][] = [];
      for (const key of order) {
        const item = entries.get(key)!;
        if (exactlyOnce && item.count !== 1) continue;
        outRows.push(item.row);
      }
      return outRows.length === 0 ? '#CALC!' : makeMatrixRange(outRows);
    }

    const order: string[] = [];
    const entries = new Map<string, { col: SheetVal[]; count: number }>();
    for (let c = 0; c < arr.cols; c += 1) {
      const col = arr.values.map((row) => row[c]);
      const key = col.map(normalizeUniqueCellKey).join('\u0000');
      const hit = entries.get(key);
      if (hit) {
        hit.count += 1;
      } else {
        order.push(key);
        entries.set(key, { col, count: 1 });
      }
    }
    const keptCols: SheetVal[][] = [];
    for (const key of order) {
      const item = entries.get(key)!;
      if (exactlyOnce && item.count !== 1) continue;
      keptCols.push(item.col);
    }
    if (keptCols.length === 0) return '#CALC!';
    const outRows = Array.from({ length: arr.rows }, (_, r) => keptCols.map((col) => col[r]));
    return makeMatrixRange(outRows);
  }

  if (fn === 'FILTER') {
    if (args.length < 2 || args.length > 3) return '#VALUE!';
    const arr = resolveRangeMatrix(args[0], ctx);
    if (typeof arr === 'string') return arr;
    if (arr.flat.includes('#CIRCULAR!')) return '#CIRCULAR!';
    const include = resolveRangeMatrix(args[1], ctx);
    if (typeof include === 'string') return include;
    if (include.flat.includes('#CIRCULAR!')) return '#CIRCULAR!';

    const verticalMatch = include.cols === 1 && include.rows === arr.rows;
    const horizontalMatch = !verticalMatch && include.rows === 1 && include.cols === arr.cols;
    if (!verticalMatch && !horizontalMatch) return '#VALUE!';

    const mask: boolean[] = [];
    for (const rawCond of include.flat) {
      if (isFormulaError(rawCond)) return rawCond;
      const b = toBooleanOrError(rawCond, ctx.locale);
      if (isFormulaError(b)) return b;
      mask.push(b);
    }

    if (verticalMatch) {
      const outRows: SheetVal[][] = [];
      for (let r = 0; r < arr.rows; r += 1) {
        if (mask[r]) outRows.push([...arr.values[r]]);
      }
      if (outRows.length > 0) return makeMatrixRange(outRows);
    } else {
      const keptCols: number[] = [];
      for (let c = 0; c < arr.cols; c += 1) {
        if (mask[c]) keptCols.push(c);
      }
      if (keptCols.length > 0) {
        const outRows = arr.values.map((row) => keptCols.map((c) => row[c]));
        return makeMatrixRange(outRows);
      }
    }

    if (args.length >= 3 && !isOmittedArg(args[2])) {
      return evalAstDynamic(args[2], ctx);
    }
    return '#CALC!';
  }

  if (fn === 'SORT') {
    if (args.length < 1 || args.length > 4) return '#VALUE!';
    const arr = resolveRangeMatrix(args[0], ctx);
    if (typeof arr === 'string') return arr;
    if (arr.flat.includes('#CIRCULAR!')) return '#CIRCULAR!';

    let byCol = false;
    if (args.length >= 4 && !isOmittedArg(args[3])) {
      const b = toBooleanOrError(evalAstValue(args[3], ctx), ctx.locale);
      if (isFormulaError(b)) return b;
      byCol = b;
    }

    let sortIndex = 1;
    if (args.length >= 2 && !isOmittedArg(args[1])) {
      const si = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, false);
      if (isFormulaError(si)) return si;
      if (!Number.isInteger(si)) return '#VALUE!';
      sortIndex = si;
    }
    const maxDim = byCol ? arr.rows : arr.cols;
    if (sortIndex < 1 || sortIndex > maxDim) return '#VALUE!';

    let sortOrder: 1 | -1 = 1;
    if (args.length >= 3 && !isOmittedArg(args[2])) {
      const rawOrder = evalAstValue(args[2], ctx);
      if (isFormulaError(rawOrder)) return rawOrder;
      if (typeof rawOrder === 'boolean') {
        sortOrder = rawOrder ? 1 : -1;
      } else {
        const ordNum = toNumberOrError(rawOrder, ctx.locale, false);
        if (isFormulaError(ordNum)) return ordNum;
        if (ordNum === 1) sortOrder = 1;
        else if (ordNum === -1) sortOrder = -1;
        else return '#VALUE!';
      }
    }

    if (!byCol) {
      const indexed = arr.values.map((row, idx) => ({ row: [...row], idx }));
      indexed.sort((a, b) => {
        const cmp = compareSortCellValues(a.row[sortIndex - 1], b.row[sortIndex - 1], sortOrder, ctx.locale);
        return cmp !== 0 ? cmp : a.idx - b.idx;
      });
      return makeMatrixRange(indexed.map((item) => item.row));
    }

    const indexed = Array.from({ length: arr.cols }, (_, c) => ({
      col: arr.values.map((row) => row[c]),
      idx: c,
    }));
    indexed.sort((a, b) => {
      const cmp = compareSortCellValues(a.col[sortIndex - 1], b.col[sortIndex - 1], sortOrder, ctx.locale);
      return cmp !== 0 ? cmp : a.idx - b.idx;
    });
    const outRows = Array.from({ length: arr.rows }, (_, r) => indexed.map((item) => item.col[r]));
    return makeMatrixRange(outRows);
  }

  return undefined;
}

function broadcastBinaryMatrices(
  op: string,
  left: SheetVal | MatrixRange,
  right: SheetVal | MatrixRange,
  locale: SheetLocale,
): SheetVal | MatrixRange {
  if (!isMatrixRange(left) && !isMatrixRange(right)) {
    return applyBinaryOp(op, left, right, locale);
  }
  const lm = isMatrixRange(left) ? left : makeMatrixRange([[left]]);
  const rm = isMatrixRange(right) ? right : makeMatrixRange([[right]]);

  const rows = Math.max(lm.rows, rm.rows);
  const cols = Math.max(lm.cols, rm.cols);
  const compatibleRows = (lm.rows === rows || lm.rows === 1) && (rm.rows === rows || rm.rows === 1);
  const compatibleCols = (lm.cols === cols || lm.cols === 1) && (rm.cols === cols || rm.cols === 1);
  if (!compatibleRows || !compatibleCols) return '#VALUE!';

  const outRows: SheetVal[][] = [];
  for (let r = 0; r < rows; r += 1) {
    const lr = lm.rows === 1 ? 0 : r;
    const rr = rm.rows === 1 ? 0 : r;
    const rowArr: SheetVal[] = [];
    for (let c = 0; c < cols; c += 1) {
      const lc = lm.cols === 1 ? 0 : c;
      const rc = rm.cols === 1 ? 0 : c;
      rowArr.push(applyBinaryOp(op, lm.values[lr][lc], rm.values[rr][rc], locale));
    }
    outRows.push(rowArr);
  }
  return makeMatrixRange(outRows);
}

function evalAstDynamic(node: AstNode, ctx: EvalContext): SheetVal | MatrixRange {
  switch (node.kind) {
    case 'range':
      return resolveRangeMatrix(node, ctx);
    case 'unary': {
      const inner = evalAstDynamic(node.arg, ctx);
      if (!isMatrixRange(inner)) {
        const n = toNumberOrError(inner, ctx.locale, true);
        if (isFormulaError(n)) return n;
        return node.op === '-' ? -n : n;
      }
      return makeMatrixRange(
        inner.values.map((row) =>
          row.map((cell) => {
            const n = toNumberOrError(cell, ctx.locale, true);
            if (isFormulaError(n)) return n;
            return node.op === '-' ? -n : n;
          }),
        ),
      );
    }
    case 'percent': {
      const inner = evalAstDynamic(node.arg, ctx);
      if (!isMatrixRange(inner)) {
        const n = toNumberOrError(inner, ctx.locale, true);
        if (isFormulaError(n)) return n;
        return n / 100;
      }
      return makeMatrixRange(
        inner.values.map((row) =>
          row.map((cell) => {
            const n = toNumberOrError(cell, ctx.locale, true);
            if (isFormulaError(n)) return n;
            return n / 100;
          }),
        ),
      );
    }
    case 'binary': {
      const l = evalAstDynamic(node.left, ctx);
      if (!isMatrixRange(l) && isFormulaError(l)) return l;
      const r = evalAstDynamic(node.right, ctx);
      if (!isMatrixRange(r) && isFormulaError(r)) return r;
      return broadcastBinaryMatrices(node.op, l, r, ctx.locale);
    }
    case 'call': {
      const dynRes = evalDynamicArrayCall(node.name, node.args, ctx);
      if (dynRes !== undefined) return dynRes;
      const fn = node.name.toUpperCase();
      if (fn === 'NOT' && node.args.length === 1) {
        const inner = evalAstDynamic(node.args[0], ctx);
        if (isMatrixRange(inner)) {
          return makeMatrixRange(
            inner.values.map((row) =>
              row.map((cell) => {
                const b = toBooleanOrError(cell, ctx.locale);
                return isFormulaError(b) ? b : !b;
              }),
            ),
          );
        }
        const b = toBooleanOrError(inner, ctx.locale);
        return isFormulaError(b) ? b : !b;
      }
      if (fn === 'IF' && node.args.length >= 2) {
        const condVal = evalAstValue(node.args[0], ctx);
        if (isFormulaError(condVal)) return condVal;
        const condBool = toBooleanOrError(condVal, ctx.locale);
        if (isFormulaError(condBool)) return condBool;
        if (condBool) return evalAstDynamic(node.args[1], ctx);
        return node.args.length >= 3 ? evalAstDynamic(node.args[2], ctx) : false;
      }
      if (fn === 'IFERROR' && node.args.length >= 1) {
        const primary = evalAstDynamic(node.args[0], ctx);
        if (!isMatrixRange(primary) && isFormulaError(primary)) {
          return node.args.length >= 2 ? evalAstDynamic(node.args[1], ctx) : '';
        }
        return primary;
      }
      return evalFunctionCall(node.name, node.args, ctx);
    }
    default:
      return evalAstValue(node, ctx);
  }
}

function evalAstValue(node: AstNode, ctx: EvalContext): SheetVal {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'string':
      return node.value;
    case 'bool':
      return node.value;
    case 'error':
      return node.value;
    case 'range':
      // Range outside a function expecting a range cannot be reduced to a scalar
      return '#VALUE!';
    case 'cell': {
      const targetCells = resolveSheetCells(ctx, node.sheetName);
      if (!targetCells) return '#REF!';
      const targetSheet = findExactSheetName(ctx, node.sheetName);
      return evalCellRaw(node.coord, targetCells, targetSheet, ctx);
    }
    case 'unary': {
      const v = evalAstValue(node.arg, ctx);
      const n = toNumberOrError(v, ctx.locale, true);
      if (isFormulaError(n)) return n;
      return node.op === '-' ? -n : n;
    }
    case 'percent': {
      const v = evalAstValue(node.arg, ctx);
      const n = toNumberOrError(v, ctx.locale, true);
      if (isFormulaError(n)) return n;
      return n / 100;
    }
    case 'binary': {
      const l = evalAstValue(node.left, ctx);
      const r = evalAstValue(node.right, ctx);
      return applyBinaryOp(node.op, l, r, ctx.locale);
    }
    case 'call': {
      const dynRes = evalDynamicArrayCall(node.name, node.args, ctx);
      if (dynRes !== undefined) {
        return isMatrixRange(dynRes) ? (dynRes.values[0]?.[0] ?? '') : dynRes;
      }
      return evalFunctionCall(node.name, node.args, ctx);
    }
  }
}

function evalFunctionCall(name: string, args: AstNode[], ctx: EvalContext): SheetVal {
  const fn = name.toUpperCase();

  // ---- Logic functions (with short-circuiting for IF / IFERROR) ----
  if (fn === 'IF') {
    if (args.length < 2) return '#VALUE!';
    const condVal = evalAstValue(args[0], ctx);
    if (isFormulaError(condVal)) return condVal;
    const condBool = toBooleanOrError(condVal, ctx.locale);
    if (isFormulaError(condBool)) return condBool;
    if (condBool) return evalAstValue(args[1], ctx);
    return args.length >= 3 ? evalAstValue(args[2], ctx) : false;
  }

  if (fn === 'IFERROR') {
    if (args.length < 1) return '#VALUE!';
    const primary = evalAstValue(args[0], ctx);
    if (isFormulaError(primary)) {
      return args.length >= 2 ? evalAstValue(args[1], ctx) : '';
    }
    return primary;
  }

  if (fn === 'AND' || fn === 'OR') {
    if (args.length === 0) return '#VALUE!';
    const isAnd = fn === 'AND';
    let sawBool = false;
    for (const arg of args) {
      const dyn = arg.kind === 'range' || arg.kind === 'cell' ? resolveRangeMatrix(arg, ctx) : evalAstDynamic(arg, ctx);
      if (isMatrixRange(dyn)) {
        for (const v of dyn.flat) {
          if (isFormulaError(v)) return v;
          if (v === '') continue;
          const b = toBooleanOrError(v, ctx.locale);
          if (isFormulaError(b)) continue; // Ignore text in range like Excel
          sawBool = true;
          if (isAnd && !b) return false;
          if (!isAnd && b) return true;
        }
      } else {
        const v = dyn;
        if (isFormulaError(v)) return v;
        if (v === '') continue;
        const b = toBooleanOrError(v, ctx.locale);
        if (isFormulaError(b)) return b;
        sawBool = true;
        if (isAnd && !b) return false;
        if (!isAnd && b) return true;
      }
    }
    if (!sawBool) return '#VALUE!';
    return isAnd;
  }

  if (fn === 'NOT') {
    if (args.length !== 1) return '#VALUE!';
    const v = evalAstValue(args[0], ctx);
    const b = toBooleanOrError(v, ctx.locale);
    if (isFormulaError(b)) return b;
    return !b;
  }

  // ---- Aggregates ----
  if (fn === 'SUM') {
    const { numbers, error } = collectNumericFromArgs(args, ctx);
    if (error) return error;
    return numbers.reduce((acc, n) => acc + n, 0);
  }

  if (fn === 'AVERAGE' || fn === 'AVG') {
    const { numbers, error } = collectNumericFromArgs(args, ctx);
    if (error) return error;
    if (numbers.length === 0) return '#DIV/0!';
    return numbers.reduce((acc, n) => acc + n, 0) / numbers.length;
  }

  if (fn === 'MIN') {
    const { numbers, error } = collectNumericFromArgs(args, ctx);
    if (error) return error;
    return numbers.length === 0 ? 0 : Math.min(...numbers);
  }

  if (fn === 'MAX') {
    const { numbers, error } = collectNumericFromArgs(args, ctx);
    if (error) return error;
    return numbers.length === 0 ? 0 : Math.max(...numbers);
  }

  if (fn === 'COUNT') {
    const { numbers, error } = collectNumericFromArgs(args, ctx);
    if (error) return error;
    return numbers.length;
  }

  if (fn === 'COUNTA') {
    let count = 0;
    for (const arg of args) {
      const m = arg.kind === 'range' || arg.kind === 'cell' ? resolveRangeMatrix(arg, ctx) : evalAstDynamic(arg, ctx);
      if (isMatrixRange(m)) {
        for (const v of m.flat) {
          if (v !== '' && v !== null && v !== undefined) count += 1;
        }
      } else if ((arg.kind === 'range' || arg.kind === 'cell') && isFormulaError(m)) {
        return m;
      } else {
        if (m !== '' && m !== null && m !== undefined) count += 1;
      }
    }
    return count;
  }

  if (fn === 'SUMIF' || fn === 'AVERAGEIF') {
    if (args.length < 2) return '#VALUE!';
    const critM = resolveRangeMatrix(args[0], ctx);
    if (typeof critM === 'string') return critM;
    const critVal = evalAstValue(args[1], ctx);
    if (isFormulaError(critVal)) return critVal;
    const valM = args[2] ? resolveRangeMatrix(args[2], ctx) : critM;
    if (typeof valM === 'string') return valM;

    let sum = 0;
    let cnt = 0;
    const limit = Math.min(critM.flat.length, valM.flat.length);
    for (let i = 0; i < limit; i += 1) {
      if (matchesCriteria(critM.flat[i], critVal, ctx.locale)) {
        const v = valM.flat[i];
        if (isFormulaError(v)) return v;
        if (typeof v === 'number') {
          sum += v;
          cnt += 1;
        }
      }
    }
    if (fn === 'AVERAGEIF') {
      return cnt === 0 ? '#DIV/0!' : sum / cnt;
    }
    return sum;
  }

  if (fn === 'COUNTIF') {
    if (args.length < 2) return '#VALUE!';
    const m = resolveRangeMatrix(args[0], ctx);
    if (typeof m === 'string') return m;
    const crit = evalAstValue(args[1], ctx);
    if (isFormulaError(crit)) return crit;
    let cnt = 0;
    for (const v of m.flat) {
      if (matchesCriteria(v, crit, ctx.locale)) cnt += 1;
    }
    return cnt;
  }

  if (fn === 'SUMIFS') {
    if (args.length < 3 || (args.length - 1) % 2 !== 0) return '#VALUE!';
    const sumM = resolveRangeMatrix(args[0], ctx);
    if (typeof sumM === 'string') return sumM;
    const pairs: { range: MatrixRange; crit: SheetVal }[] = [];
    for (let i = 1; i < args.length; i += 2) {
      const r = resolveRangeMatrix(args[i], ctx);
      if (typeof r === 'string') return r;
      if (r.rows !== sumM.rows || r.cols !== sumM.cols) return '#VALUE!';
      const c = evalAstValue(args[i + 1], ctx);
      if (isFormulaError(c)) return c;
      pairs.push({ range: r, crit: c });
    }
    let total = 0;
    for (let idx = 0; idx < sumM.flat.length; idx += 1) {
      let ok = true;
      for (const p of pairs) {
        if (!matchesCriteria(p.range.flat[idx], p.crit, ctx.locale)) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const sv = sumM.flat[idx];
        if (isFormulaError(sv)) return sv;
        if (typeof sv === 'number') total += sv;
      }
    }
    return total;
  }

  if (fn === 'COUNTIFS') {
    if (args.length < 2 || args.length % 2 !== 0) return '#VALUE!';
    const pairs: { range: MatrixRange; crit: SheetVal }[] = [];
    let expectedLen = -1;
    for (let i = 0; i < args.length; i += 2) {
      const r = resolveRangeMatrix(args[i], ctx);
      if (typeof r === 'string') return r;
      if (expectedLen < 0) expectedLen = r.flat.length;
      else if (r.flat.length !== expectedLen) return '#VALUE!';
      const c = evalAstValue(args[i + 1], ctx);
      if (isFormulaError(c)) return c;
      pairs.push({ range: r, crit: c });
    }
    let cnt = 0;
    for (let idx = 0; idx < expectedLen; idx += 1) {
      let ok = true;
      for (const p of pairs) {
        if (!matchesCriteria(p.range.flat[idx], p.crit, ctx.locale)) {
          ok = false;
          break;
        }
      }
      if (ok) cnt += 1;
    }
    return cnt;
  }

  if (fn === 'SUMPRODUCT') {
    if (args.length === 0) return '#VALUE!';
    const matrices: MatrixRange[] = [];
    for (const arg of args) {
      const m = resolveRangeMatrix(arg, ctx);
      if (typeof m === 'string') return m;
      if (matrices.length > 0 && (m.rows !== matrices[0].rows || m.cols !== matrices[0].cols)) {
        return '#VALUE!';
      }
      matrices.push(m);
    }
    let total = 0;
    const totalLen = matrices[0].flat.length;
    for (let idx = 0; idx < totalLen; idx += 1) {
      let prod = 1;
      for (const m of matrices) {
        const v = m.flat[idx];
        if (isFormulaError(v)) return v;
        prod *= typeof v === 'number' ? v : 0;
      }
      total += prod;
    }
    return total;
  }

  // ---- Lookup functions ----
  if (fn === 'VLOOKUP') {
    if (args.length < 3) return '#VALUE!';
    const lookupKey = evalAstValue(args[0], ctx);
    if (isFormulaError(lookupKey)) return lookupKey;
    const table = resolveRangeMatrix(args[1], ctx);
    if (typeof table === 'string') return table;
    const colIdxVal = evalAstValue(args[2], ctx);
    const colIdxNum = toNumberOrError(colIdxVal, ctx.locale, false);
    if (isFormulaError(colIdxNum)) return colIdxNum;
    const colIdx = Math.trunc(colIdxNum);
    if (colIdx < 1) return '#VALUE!';
    if (colIdx > table.cols) return '#REF!';

    let exactMatch = true;
    if (args.length >= 4) {
      const rangeLookupVal = evalAstValue(args[3], ctx);
      if (isFormulaError(rangeLookupVal)) return rangeLookupVal;
      const b = toBooleanOrError(rangeLookupVal, ctx.locale);
      if (isFormulaError(b)) return b;
      exactMatch = !b;
    }

    if (exactMatch) {
      for (let r = 0; r < table.rows; r += 1) {
        const firstCol = table.values[r][0];
        if (isFormulaError(firstCol)) continue;
        if (compareSheetVals(firstCol, lookupKey, ctx.locale) === 0) {
          return table.values[r][colIdx - 1];
        }
      }
      return '#N/A';
    }

    // Approximate sorted ascending lookup (TRUE)
    let matchedRow = -1;
    for (let r = 0; r < table.rows; r += 1) {
      const firstCol = table.values[r][0];
      if (isFormulaError(firstCol) || firstCol === '') continue;
      if (compareSheetVals(firstCol, lookupKey, ctx.locale) <= 0) {
        matchedRow = r;
      } else {
        break;
      }
    }
    if (matchedRow < 0) return '#N/A';
    return table.values[matchedRow][colIdx - 1];
  }

  if (fn === 'XLOOKUP') {
    if (args.length < 3) return '#VALUE!';
    const key = evalAstValue(args[0], ctx);
    if (isFormulaError(key)) return key;
    const lookupArr = resolveRangeMatrix(args[1], ctx);
    if (typeof lookupArr === 'string') return lookupArr;
    const returnArr = resolveRangeMatrix(args[2], ctx);
    if (typeof returnArr === 'string') return returnArr;
    if (lookupArr.flat.length !== returnArr.flat.length) return '#VALUE!';

    let matchMode = 0;
    if (args.length >= 5 && !(args[4].kind === 'string' && args[4].value === '')) {
      const mm = toNumberOrError(evalAstValue(args[4], ctx), ctx.locale, false);
      if (isFormulaError(mm)) return mm;
      matchMode = Math.trunc(mm);
    }
    let searchMode = 1;
    if (args.length >= 6 && !(args[5].kind === 'string' && args[5].value === '')) {
      const sm = toNumberOrError(evalAstValue(args[5], ctx), ctx.locale, false);
      if (isFormulaError(sm)) return sm;
      searchMode = Math.trunc(sm);
    }

    const n = lookupArr.flat.length;
    const indices: number[] = [];
    if (searchMode === -1) {
      for (let i = n - 1; i >= 0; i -= 1) indices.push(i);
    } else {
      for (let i = 0; i < n; i += 1) indices.push(i);
    }

    let foundIdx = -1;
    if (matchMode === 0) {
      for (const idx of indices) {
        if (compareSheetVals(lookupArr.flat[idx], key, ctx.locale) === 0) {
          foundIdx = idx;
          break;
        }
      }
    } else if (matchMode === 2) {
      for (const idx of indices) {
        if (matchesCriteria(lookupArr.flat[idx], key, ctx.locale)) {
          foundIdx = idx;
          break;
        }
      }
    } else if (matchMode === -1 || matchMode === 1) {
      // Exact first, then best next smaller (-1) or next larger (1)
      let bestCmpIdx = -1;
      for (const idx of indices) {
        const item = lookupArr.flat[idx];
        const cmp = compareSheetVals(item, key, ctx.locale);
        if (cmp === 0) {
          foundIdx = idx;
          break;
        }
        if (matchMode === -1 && cmp < 0) {
          if (bestCmpIdx < 0 || compareSheetVals(item, lookupArr.flat[bestCmpIdx], ctx.locale) > 0) {
            bestCmpIdx = idx;
          }
        } else if (matchMode === 1 && cmp > 0) {
          if (bestCmpIdx < 0 || compareSheetVals(item, lookupArr.flat[bestCmpIdx], ctx.locale) < 0) {
            bestCmpIdx = idx;
          }
        }
      }
      if (foundIdx < 0) foundIdx = bestCmpIdx;
    }

    if (foundIdx >= 0) return returnArr.flat[foundIdx];
    if (args.length >= 4 && !(args[3].kind === 'string' && args[3].value === '')) {
      return evalAstValue(args[3], ctx);
    }
    return '#N/A';
  }

  if (fn === 'INDEX') {
    if (args.length < 2) return '#VALUE!';
    const range = resolveRangeMatrix(args[0], ctx);
    if (typeof range === 'string') return range;
    const rNum = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, false);
    if (isFormulaError(rNum)) return rNum;
    const rowIdx = Math.trunc(rNum);
    if (args.length === 2) {
      if (range.rows === 1) {
        if (rowIdx < 1 || rowIdx > range.cols) return '#REF!';
        return range.values[0][rowIdx - 1];
      }
      if (rowIdx < 1 || rowIdx > range.rows) return '#REF!';
      return range.values[rowIdx - 1][0];
    }
    const cNum = toNumberOrError(evalAstValue(args[2], ctx), ctx.locale, false);
    if (isFormulaError(cNum)) return cNum;
    const colIdx = Math.trunc(cNum);
    if (rowIdx < 1 || rowIdx > range.rows || colIdx < 1 || colIdx > range.cols) return '#REF!';
    return range.values[rowIdx - 1][colIdx - 1];
  }

  if (fn === 'MATCH') {
    if (args.length < 2) return '#VALUE!';
    const key = evalAstValue(args[0], ctx);
    if (isFormulaError(key)) return key;
    const arr = resolveRangeMatrix(args[1], ctx);
    if (typeof arr === 'string') return arr;
    let matchType = 1;
    if (args.length >= 3 && !(args[2].kind === 'string' && args[2].value === '')) {
      const mt = toNumberOrError(evalAstValue(args[2], ctx), ctx.locale, false);
      if (isFormulaError(mt)) return mt;
      matchType = Math.trunc(mt);
    }

    if (matchType === 0) {
      for (let i = 0; i < arr.flat.length; i += 1) {
        if (compareSheetVals(arr.flat[i], key, ctx.locale) === 0) return i + 1;
      }
      return '#N/A';
    }
    if (matchType >= 1) {
      let best = -1;
      for (let i = 0; i < arr.flat.length; i += 1) {
        if (arr.flat[i] === '') continue;
        if (compareSheetVals(arr.flat[i], key, ctx.locale) <= 0) best = i + 1;
        else break;
      }
      return best > 0 ? best : '#N/A';
    }
    // matchType <= -1 (descending)
    let bestDesc = -1;
    for (let i = 0; i < arr.flat.length; i += 1) {
      if (arr.flat[i] === '') continue;
      if (compareSheetVals(arr.flat[i], key, ctx.locale) >= 0) bestDesc = i + 1;
      else break;
    }
    return bestDesc > 0 ? bestDesc : '#N/A';
  }

  // ---- Math functions ----
  if (fn === 'ROUND' || fn === 'ROUNDUP' || fn === 'ROUNDDOWN') {
    if (args.length < 1) return '#VALUE!';
    const val = toNumberOrError(evalAstValue(args[0], ctx), ctx.locale, true);
    if (isFormulaError(val)) return val;
    let digits = 0;
    if (args.length >= 2) {
      const d = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, true);
      if (isFormulaError(d)) return d;
      digits = Math.trunc(d);
    }
    const factor = Math.pow(10, digits);
    if (fn === 'ROUND') {
      const sign = val < 0 ? -1 : 1;
      return sign * (Math.round(Math.abs(val) * factor + 1e-12) / factor);
    }
    if (fn === 'ROUNDUP') {
      const sign = val < 0 ? -1 : 1;
      return sign * (Math.ceil(Math.abs(val) * factor - 1e-12) / factor);
    }
    // ROUNDDOWN
    const sign = val < 0 ? -1 : 1;
    return sign * (Math.floor(Math.abs(val) * factor + 1e-12) / factor);
  }

  if (fn === 'ABS') {
    if (args.length !== 1) return '#VALUE!';
    const n = toNumberOrError(evalAstValue(args[0], ctx), ctx.locale, true);
    if (isFormulaError(n)) return n;
    return Math.abs(n);
  }

  // ---- Text functions ----
  if (fn === 'CONCAT' || fn === 'CONCATENATE') {
    let out = '';
    for (const arg of args) {
      if (arg.kind === 'range') {
        const m = resolveRangeMatrix(arg, ctx);
        if (typeof m === 'string') return m;
        for (const v of m.flat) {
          if (isFormulaError(v)) return v;
          out += toDisplayString(v);
        }
      } else {
        const v = evalAstValue(arg, ctx);
        if (isFormulaError(v)) return v;
        out += toDisplayString(v);
      }
    }
    return out;
  }

  if (fn === 'TEXTJOIN') {
    if (args.length < 3) return '#VALUE!';
    const delimVal = evalAstValue(args[0], ctx);
    if (isFormulaError(delimVal)) return delimVal;
    const delim = toDisplayString(delimVal);
    const ignoreEmptyBool = toBooleanOrError(evalAstValue(args[1], ctx), ctx.locale);
    if (isFormulaError(ignoreEmptyBool)) return ignoreEmptyBool;

    const parts: string[] = [];
    for (let i = 2; i < args.length; i += 1) {
      const arg = args[i];
      if (arg.kind === 'range') {
        const m = resolveRangeMatrix(arg, ctx);
        if (typeof m === 'string') return m;
        for (const v of m.flat) {
          if (isFormulaError(v)) return v;
          const s = toDisplayString(v);
          if (ignoreEmptyBool && s === '') continue;
          parts.push(s);
        }
      } else {
        const v = evalAstValue(arg, ctx);
        if (isFormulaError(v)) return v;
        const s = toDisplayString(v);
        if (ignoreEmptyBool && s === '') continue;
        parts.push(s);
      }
    }
    return parts.join(delim);
  }

  if (fn === 'LEFT' || fn === 'RIGHT') {
    if (args.length < 1) return '#VALUE!';
    const strVal = evalAstValue(args[0], ctx);
    if (isFormulaError(strVal)) return strVal;
    const s = toDisplayString(strVal);
    let n = 1;
    if (args.length >= 2) {
      const lenVal = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, true);
      if (isFormulaError(lenVal)) return lenVal;
      n = Math.trunc(lenVal);
      if (n < 0) return '#VALUE!';
    }
    return fn === 'LEFT' ? s.slice(0, n) : n === 0 ? '' : s.slice(-n);
  }

  if (fn === 'MID') {
    if (args.length < 3) return '#VALUE!';
    const strVal = evalAstValue(args[0], ctx);
    if (isFormulaError(strVal)) return strVal;
    const s = toDisplayString(strVal);
    const startNum = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, false);
    if (isFormulaError(startNum)) return startNum;
    const lenNum = toNumberOrError(evalAstValue(args[2], ctx), ctx.locale, false);
    if (isFormulaError(lenNum)) return lenNum;
    const start = Math.trunc(startNum);
    const count = Math.trunc(lenNum);
    if (start < 1 || count < 0) return '#VALUE!';
    return s.slice(start - 1, start - 1 + count);
  }

  if (fn === 'LEN') {
    if (args.length !== 1) return '#VALUE!';
    const v = evalAstValue(args[0], ctx);
    if (isFormulaError(v)) return v;
    return toDisplayString(v).length;
  }

  if (fn === 'TRIM') {
    if (args.length !== 1) return '#VALUE!';
    const v = evalAstValue(args[0], ctx);
    if (isFormulaError(v)) return v;
    return toDisplayString(v).trim().replace(/\s+/g, ' ');
  }

  if (fn === 'UPPER' || fn === 'LOWER') {
    if (args.length !== 1) return '#VALUE!';
    const v = evalAstValue(args[0], ctx);
    if (isFormulaError(v)) return v;
    return fn === 'UPPER' ? toDisplayString(v).toUpperCase() : toDisplayString(v).toLowerCase();
  }

  // ---- Date functions (VN timezone for TODAY/NOW, pure UTC calendar math) ----
  if (fn === 'TODAY') {
    const p = getVnNowParts(ctx.now);
    return `${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)}`;
  }

  if (fn === 'NOW') {
    const p = getVnNowParts(ctx.now);
    return `${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
  }

  if (fn === 'DATE') {
    if (args.length !== 3) return '#VALUE!';
    const y = toNumberOrError(evalAstValue(args[0], ctx), ctx.locale, false);
    if (isFormulaError(y)) return y;
    const m = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, false);
    if (isFormulaError(m)) return m;
    const d = toNumberOrError(evalAstValue(args[2], ctx), ctx.locale, false);
    if (isFormulaError(d)) return d;
    const ms = makeUtcDateMs(Math.trunc(y), Math.trunc(m), Math.trunc(d));
    return formatIsoDateUtc(ms);
  }

  if (fn === 'YEAR' || fn === 'MONTH' || fn === 'DAY') {
    if (args.length !== 1) return '#VALUE!';
    const v = evalAstValue(args[0], ctx);
    if (isFormulaError(v)) return v;
    const ms = parseSheetDate(v, ctx.locale);
    if (ms === null) return '#VALUE!';
    const d = new Date(ms);
    if (fn === 'YEAR') return d.getUTCFullYear();
    if (fn === 'MONTH') return d.getUTCMonth() + 1;
    return d.getUTCDate();
  }

  if (fn === 'EOMONTH') {
    if (args.length !== 2) return '#VALUE!';
    const dv = evalAstValue(args[0], ctx);
    if (isFormulaError(dv)) return dv;
    const ms = parseSheetDate(dv, ctx.locale);
    if (ms === null) return '#VALUE!';
    const mv = toNumberOrError(evalAstValue(args[1], ctx), ctx.locale, true);
    if (isFormulaError(mv)) return mv;
    const base = new Date(ms);
    // Day 0 of (month + mv + 1) gives last day of (month + mv)
    const endMs = Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + Math.trunc(mv) + 1, 0);
    return formatIsoDateUtc(endMs);
  }

  if (fn === 'DATEDIF') {
    if (args.length !== 3) return '#VALUE!';
    const sv = evalAstValue(args[0], ctx);
    if (isFormulaError(sv)) return sv;
    const ev = evalAstValue(args[1], ctx);
    if (isFormulaError(ev)) return ev;
    const uv = evalAstValue(args[2], ctx);
    if (isFormulaError(uv)) return uv;

    const sMs = parseSheetDate(sv, ctx.locale);
    const eMs = parseSheetDate(ev, ctx.locale);
    if (sMs === null || eMs === null || sMs > eMs) return '#VALUE!';

    const unit = toDisplayString(uv).trim().toUpperCase();
    const sd = new Date(sMs);
    const ed = new Date(eMs);

    if (unit === 'D') return Math.round((eMs - sMs) / DAY_MS);

    let years = ed.getUTCFullYear() - sd.getUTCFullYear();
    const sMonth = sd.getUTCMonth();
    const eMonth = ed.getUTCMonth();
    const sDay = sd.getUTCDate();
    const eDay = ed.getUTCDate();

    if (eMonth < sMonth || (eMonth === sMonth && eDay < sDay)) {
      years -= 1;
    }
    if (unit === 'Y') return years;

    let totalMonths = (ed.getUTCFullYear() - sd.getUTCFullYear()) * 12 + (eMonth - sMonth);
    if (eDay < sDay) totalMonths -= 1;
    if (unit === 'M') return totalMonths;

    if (unit === 'YM') return totalMonths - years * 12;

    if (unit === 'MD') {
      if (eDay >= sDay) return eDay - sDay;
      const prevMonthEnd = new Date(Date.UTC(ed.getUTCFullYear(), eMonth, 0)).getUTCDate();
      return prevMonthEnd - sDay + eDay;
    }

    if (unit === 'YD') {
      let anniv = Date.UTC(ed.getUTCFullYear(), sMonth, sDay);
      if (anniv > eMs) anniv = Date.UTC(ed.getUTCFullYear() - 1, sMonth, sDay);
      return Math.round((eMs - anniv) / DAY_MS);
    }

    return '#VALUE!';
  }

  if (fn === 'NETWORKDAYS') {
    if (args.length < 2) return '#VALUE!';
    const sv = evalAstValue(args[0], ctx);
    if (isFormulaError(sv)) return sv;
    const ev = evalAstValue(args[1], ctx);
    if (isFormulaError(ev)) return ev;

    const sMs = parseSheetDate(sv, ctx.locale);
    const eMs = parseSheetDate(ev, ctx.locale);
    if (sMs === null || eMs === null) return '#VALUE!';

    const holidaySet = new Set<number>();
    if (args.length >= 3 && !(args[2].kind === 'string' && args[2].value === '')) {
      const hm = resolveRangeMatrix(args[2], ctx);
      if (typeof hm === 'string') return hm;
      for (const hv of hm.flat) {
        if (isFormulaError(hv)) return hv;
        if (hv === '') continue;
        const hMs = parseSheetDate(hv, ctx.locale);
        if (hMs === null) return '#VALUE!';
        holidaySet.add(hMs);
      }
    }

    const sign = sMs <= eMs ? 1 : -1;
    const start = Math.min(sMs, eMs);
    const end = Math.max(sMs, eMs);
    let workdays = 0;
    for (let cur = start; cur <= end; cur += DAY_MS) {
      const dow = new Date(cur).getUTCDay();
      if (dow !== 0 && dow !== 6 && !holidaySet.has(cur)) {
        workdays += 1;
      }
    }
    return workdays * sign;
  }

  const extra = evalExtraFunction(fn, args, ctx);
  if (extra !== undefined) return extra;

  return '#NAME?';
}

// =========================================================================
// More common spreadsheet functions (logic, math, statistics, text, lookup,
// date and finance). Returns undefined when the name is not one of these,
// so the caller can answer #NAME?.
// =========================================================================

function multiCriteriaMatch(
  args: AstNode[],
  firstPairIndex: number,
  target: MatrixRange,
  ctx: EvalContext,
): boolean[] | SheetFormulaError {
  if (args.length <= firstPairIndex || (args.length - firstPairIndex) % 2 !== 0) return '#VALUE!';
  const pairs: { range: MatrixRange; crit: SheetVal }[] = [];
  for (let i = firstPairIndex; i < args.length; i += 2) {
    const r = resolveRangeMatrix(args[i], ctx);
    if (typeof r === 'string') return r;
    if (r.rows !== target.rows || r.cols !== target.cols) return '#VALUE!';
    const c = evalAstValue(args[i + 1], ctx);
    if (isFormulaError(c)) return c;
    pairs.push({ range: r, crit: c });
  }
  return target.flat.map((_, idx) => pairs.every((p) => matchesCriteria(p.range.flat[idx], p.crit, ctx.locale)));
}

function sampleVariance(nums: number[], population: boolean): number | SheetFormulaError {
  const n = nums.length;
  if (n === 0 || (!population && n < 2)) return '#DIV/0!';
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  const ss = nums.reduce((a, b) => a + (b - mean) * (b - mean), 0);
  return ss / (population ? n : n - 1);
}

function groupDigits(intPart: string, sep: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

// TEXT(value, format). Number patterns are written the common way
// (#,##0.00, 0%, 0.0) and printed with the sheet's own separators;
// date patterns use d, dd, m, mm, yy, yyyy.
function formatTextFunction(value: SheetVal, format: string, locale: SheetLocale): SheetVal {
  const fmt = format;
  const isDateFormat = /[dy]/i.test(fmt) || /^m+([/\-. ]y+)?$/i.test(fmt.trim());
  if (isDateFormat) {
    const ms = parseSheetDate(value, locale);
    if (ms === null) return '#VALUE!';
    const d = new Date(ms);
    const parts: Record<string, string> = {
      yyyy: pad4(d.getUTCFullYear()),
      yy: pad2(d.getUTCFullYear() % 100),
      mm: pad2(d.getUTCMonth() + 1),
      m: String(d.getUTCMonth() + 1),
      dd: pad2(d.getUTCDate()),
      d: String(d.getUTCDate()),
    };
    return fmt.replace(/yyyy|yy|mm|m|dd|d/gi, (tok) => parts[tok.toLowerCase()] ?? tok);
  }
  const n = toNumberOrError(value, locale, true);
  if (isFormulaError(n)) return n;
  const m = fmt.match(/^(.*?)([#0,]*0[#0,]*|[#,]+)(?:\.([0#]+))?(%?)(.*)$/);
  if (!m) return toDisplayString(value);
  const [, prefix, intPattern, decPattern = '', pct, suffix] = m;
  const thousandsSep = locale === 'vi' ? '.' : ',';
  const decimalSep = locale === 'vi' ? ',' : '.';
  const scaled = pct ? n * 100 : n;
  const decimals = decPattern.length;
  const fixed = Math.abs(scaled).toFixed(decimals);
  let [intDigits, frac = ''] = fixed.split('.');
  if (!intPattern.includes('0') && intDigits === '0') intDigits = '';
  if (decPattern.includes('#')) {
    const minDec = (decPattern.match(/0/g) || []).length;
    frac = frac.replace(/0+$/, '');
    while (frac.length < minDec) frac += '0';
  }
  const minInt = (intPattern.match(/0/g) || []).length;
  while (intDigits.length < minInt) intDigits = `0${intDigits}`;
  const grouped = intPattern.includes(',') ? groupDigits(intDigits, thousandsSep) : intDigits;
  const sign = scaled < 0 && Number(fixed) !== 0 ? '-' : '';
  return `${sign}${prefix}${grouped}${frac ? decimalSep + frac : ''}${pct}${suffix}`;
}

function parseTimeParts(val: SheetVal, locale: SheetLocale): { h: number; m: number; s: number } | null {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    const frac = val - Math.floor(val);
    const totalSec = Math.round(frac * 86400);
    return { h: Math.floor(totalSec / 3600) % 24, m: Math.floor(totalSec / 60) % 60, s: totalSec % 60 };
  }
  const s = String(val || '').trim();
  const tm = s.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i) || s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (tm) {
    let h = Number(tm[1]);
    const ap = tm[4]?.toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    if (h > 23 || Number(tm[2]) > 59) return null;
    return { h, m: Number(tm[2]), s: Number(tm[3] || 0) };
  }
  if (parseSheetDate(s, locale) !== null) return { h: 0, m: 0, s: 0 };
  return null;
}

function evalExtraFunction(fn: string, args: AstNode[], ctx: EvalContext): SheetVal | undefined {
  const val = (i: number): SheetVal => evalAstValue(args[i], ctx);
  const num = (i: number, blankIsZero = true): number | SheetFormulaError => {
    const v = val(i);
    return toNumberOrError(v, ctx.locale, blankIsZero);
  };
  const text = (i: number): string | SheetFormulaError => {
    const v = val(i);
    if (isFormulaError(v)) return v;
    return toDisplayString(v);
  };
  const numbersOf = (from: number, to = args.length): number[] | SheetFormulaError => {
    const { numbers, error } = collectNumericFromArgs(args.slice(from, to), ctx);
    return error || numbers;
  };

  switch (fn) {
    // ---- Logic and information ----
    case 'IFS': {
      if (args.length < 2 || args.length % 2 !== 0) return '#VALUE!';
      for (let i = 0; i < args.length; i += 2) {
        const c = val(i);
        if (isFormulaError(c)) return c;
        const b = toBooleanOrError(c, ctx.locale);
        if (isFormulaError(b)) return b;
        if (b) return val(i + 1);
      }
      return '#N/A';
    }
    case 'SWITCH': {
      if (args.length < 3) return '#VALUE!';
      const subject = val(0);
      if (isFormulaError(subject)) return subject;
      const hasDefault = (args.length - 1) % 2 === 1;
      const pairsEnd = hasDefault ? args.length - 1 : args.length;
      for (let i = 1; i + 1 < pairsEnd + 1; i += 2) {
        const candidate = val(i);
        if (isFormulaError(candidate)) return candidate;
        if (compareSheetVals(subject, candidate, ctx.locale) === 0) return val(i + 1);
      }
      return hasDefault ? val(args.length - 1) : '#N/A';
    }
    case 'IFNA': {
      if (args.length !== 2) return '#VALUE!';
      const v = val(0);
      return v === '#N/A' ? val(1) : v;
    }
    case 'ISBLANK': {
      if (args.length !== 1) return '#VALUE!';
      return val(0) === '';
    }
    case 'ISNUMBER':
      return args.length === 1 ? typeof val(0) === 'number' : '#VALUE!';
    case 'ISTEXT': {
      if (args.length !== 1) return '#VALUE!';
      const v = val(0);
      return typeof v === 'string' && v !== '' && !isFormulaError(v);
    }
    case 'ISERROR':
      return args.length === 1 ? isFormulaError(val(0)) : '#VALUE!';
    case 'ISNA':
      return args.length === 1 ? val(0) === '#N/A' : '#VALUE!';

    // ---- Math ----
    case 'INT': {
      const n = num(0);
      return isFormulaError(n) ? n : Math.floor(n);
    }
    case 'MOD': {
      if (args.length !== 2) return '#VALUE!';
      const n = num(0);
      if (isFormulaError(n)) return n;
      const d = num(1);
      if (isFormulaError(d)) return d;
      if (d === 0) return '#DIV/0!';
      return n - d * Math.floor(n / d);
    }
    case 'POWER': {
      if (args.length !== 2) return '#VALUE!';
      const b = num(0);
      if (isFormulaError(b)) return b;
      const e = num(1);
      if (isFormulaError(e)) return e;
      const r = Math.pow(b, e);
      return Number.isFinite(r) ? r : '#NUM!';
    }
    case 'SQRT': {
      const n = num(0);
      if (isFormulaError(n)) return n;
      return n < 0 ? '#NUM!' : Math.sqrt(n);
    }
    case 'SIGN': {
      const n = num(0);
      return isFormulaError(n) ? n : Math.sign(n);
    }
    case 'CEILING':
    case 'FLOOR': {
      const n = num(0);
      if (isFormulaError(n)) return n;
      const sig = args.length >= 2 ? num(1) : 1;
      if (isFormulaError(sig)) return sig;
      if (sig === 0) return 0;
      if (n > 0 && sig < 0) return '#NUM!';
      const q = n / sig;
      const r = (fn === 'CEILING' ? Math.ceil(q - 1e-12) : Math.floor(q + 1e-12)) * sig;
      return Number(r.toPrecision(15));
    }
    case 'PRODUCT': {
      const nums = numbersOf(0);
      if (typeof nums === 'string') return nums;
      return nums.length === 0 ? 0 : nums.reduce((a, b) => a * b, 1);
    }
    case 'EXP': {
      const n = num(0);
      return isFormulaError(n) ? n : Math.exp(n);
    }
    case 'LN':
    case 'LOG10':
    case 'LOG': {
      const n = num(0);
      if (isFormulaError(n)) return n;
      if (n <= 0) return '#NUM!';
      if (fn === 'LN') return Math.log(n);
      const base = fn === 'LOG' && args.length >= 2 ? num(1) : 10;
      if (isFormulaError(base)) return base;
      if (base <= 0 || base === 1) return '#NUM!';
      return Math.log(n) / Math.log(base);
    }
    case 'PI':
      return Math.PI;

    // ---- Statistics ----
    case 'MEDIAN': {
      const nums = numbersOf(0);
      if (typeof nums === 'string') return nums;
      if (nums.length === 0) return '#NUM!';
      const s = [...nums].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    }
    case 'STDEV':
    case 'STDEV.S':
    case 'STDEV.P':
    case 'VAR':
    case 'VAR.S':
    case 'VAR.P': {
      const nums = numbersOf(0);
      if (typeof nums === 'string') return nums;
      const v = sampleVariance(nums, fn.endsWith('.P'));
      if (isFormulaError(v)) return v;
      return fn.startsWith('STDEV') ? Math.sqrt(v) : v;
    }
    case 'MODE':
    case 'MODE.SNGL': {
      const nums = numbersOf(0);
      if (typeof nums === 'string') return nums;
      const counts = new Map<number, number>();
      let best: number | null = null;
      let bestCount = 1;
      for (const n of nums) {
        const c = (counts.get(n) || 0) + 1;
        counts.set(n, c);
        if (c > bestCount) {
          bestCount = c;
          best = n;
        }
      }
      return best === null ? '#N/A' : best;
    }
    case 'LARGE':
    case 'SMALL': {
      if (args.length !== 2) return '#VALUE!';
      const nums = numbersOf(0, 1);
      if (typeof nums === 'string') return nums;
      const k = num(1);
      if (isFormulaError(k)) return k;
      const kk = Math.ceil(k);
      if (kk < 1 || kk > nums.length) return '#NUM!';
      const s = [...nums].sort((a, b) => (fn === 'LARGE' ? b - a : a - b));
      return s[kk - 1];
    }
    case 'RANK':
    case 'RANK.EQ': {
      if (args.length < 2) return '#VALUE!';
      const n = num(0);
      if (isFormulaError(n)) return n;
      const nums = numbersOf(1, 2);
      if (typeof nums === 'string') return nums;
      const order = args.length >= 3 ? num(2) : 0;
      if (isFormulaError(order)) return order;
      if (!nums.includes(n)) return '#N/A';
      const better = nums.filter((x) => (order ? x < n : x > n)).length;
      return better + 1;
    }
    case 'COUNTBLANK': {
      if (args.length !== 1) return '#VALUE!';
      const m = resolveRangeMatrix(args[0], ctx);
      if (typeof m === 'string') return m;
      return m.flat.filter((v) => v === '').length;
    }
    case 'AVERAGEIFS':
    case 'MAXIFS':
    case 'MINIFS': {
      if (args.length < 3) return '#VALUE!';
      const target = resolveRangeMatrix(args[0], ctx);
      if (typeof target === 'string') return target;
      const hits = multiCriteriaMatch(args, 1, target, ctx);
      if (typeof hits === 'string') return hits;
      const picked: number[] = [];
      for (let i = 0; i < target.flat.length; i += 1) {
        if (!hits[i]) continue;
        const v = target.flat[i];
        if (isFormulaError(v)) return v;
        if (typeof v === 'number') picked.push(v);
      }
      if (fn === 'AVERAGEIFS') return picked.length === 0 ? '#DIV/0!' : picked.reduce((a, b) => a + b, 0) / picked.length;
      if (picked.length === 0) return 0;
      return fn === 'MAXIFS' ? Math.max(...picked) : Math.min(...picked);
    }

    // ---- Text ----
    case 'TEXT': {
      if (args.length !== 2) return '#VALUE!';
      const v = val(0);
      if (isFormulaError(v)) return v;
      const f = text(1);
      if (isFormulaError(f)) return f;
      return formatTextFunction(v, f, ctx.locale);
    }
    case 'VALUE': {
      if (args.length !== 1) return '#VALUE!';
      const v = val(0);
      if (isFormulaError(v)) return v;
      if (typeof v === 'number') return v;
      const parsed = parseLocalizedNumber(v, ctx.locale);
      if (parsed !== null) return parsed;
      const ms = parseSheetDate(v, ctx.locale);
      if (ms !== null) return Math.round((ms - Date.UTC(1899, 11, 30)) / DAY_MS);
      return '#VALUE!';
    }
    case 'SUBSTITUTE': {
      if (args.length < 3) return '#VALUE!';
      const s = text(0);
      if (isFormulaError(s)) return s;
      const from = text(1);
      if (isFormulaError(from)) return from;
      const to = text(2);
      if (isFormulaError(to)) return to;
      if (!from) return s;
      if (args.length >= 4) {
        const nth = num(3);
        if (isFormulaError(nth)) return nth;
        if (nth < 1) return '#VALUE!';
        let idx = -1;
        for (let k = 0; k < Math.trunc(nth); k += 1) {
          idx = s.indexOf(from, idx + 1);
          if (idx < 0) return s;
        }
        return s.slice(0, idx) + to + s.slice(idx + from.length);
      }
      return s.split(from).join(to);
    }
    case 'FIND':
    case 'SEARCH': {
      if (args.length < 2) return '#VALUE!';
      const needle = text(0);
      if (isFormulaError(needle)) return needle;
      const hay = text(1);
      if (isFormulaError(hay)) return hay;
      const start = args.length >= 3 ? num(2) : 1;
      if (isFormulaError(start)) return start;
      if (start < 1 || start > hay.length + 1) return '#VALUE!';
      let idx: number;
      if (fn === 'FIND') {
        idx = hay.indexOf(needle, Math.trunc(start) - 1);
      } else if (/[*?]/.test(needle)) {
        const body = needle.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
        const found = new RegExp(body, 'i').exec(hay.slice(Math.trunc(start) - 1));
        idx = found ? found.index + Math.trunc(start) - 1 : -1;
      } else {
        idx = hay.toLowerCase().indexOf(needle.toLowerCase(), Math.trunc(start) - 1);
      }
      return idx < 0 ? '#VALUE!' : idx + 1;
    }
    case 'PROPER': {
      const s = text(0);
      if (isFormulaError(s)) return s;
      return s.toLocaleLowerCase(ctx.locale).replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_, sep, ch) => sep + ch.toLocaleUpperCase(ctx.locale));
    }
    case 'REPT': {
      if (args.length !== 2) return '#VALUE!';
      const s = text(0);
      if (isFormulaError(s)) return s;
      const n = num(1);
      if (isFormulaError(n)) return n;
      if (n < 0 || s.length * n > 32767) return '#VALUE!';
      return s.repeat(Math.trunc(n));
    }
    case 'EXACT': {
      if (args.length !== 2) return '#VALUE!';
      const a = text(0);
      if (isFormulaError(a)) return a;
      const b = text(1);
      if (isFormulaError(b)) return b;
      return a === b;
    }
    case 'REPLACE': {
      if (args.length !== 4) return '#VALUE!';
      const s = text(0);
      if (isFormulaError(s)) return s;
      const start = num(1);
      if (isFormulaError(start)) return start;
      const count = num(2);
      if (isFormulaError(count)) return count;
      const repl = text(3);
      if (isFormulaError(repl)) return repl;
      if (start < 1 || count < 0) return '#VALUE!';
      const st = Math.trunc(start) - 1;
      return s.slice(0, st) + repl + s.slice(st + Math.trunc(count));
    }

    // ---- Lookup ----
    case 'HLOOKUP': {
      if (args.length < 3) return '#VALUE!';
      const key = val(0);
      if (isFormulaError(key)) return key;
      const table = resolveRangeMatrix(args[1], ctx);
      if (typeof table === 'string') return table;
      const rowNum = num(2, false);
      if (isFormulaError(rowNum)) return rowNum;
      const rowIdx = Math.trunc(rowNum);
      if (rowIdx < 1) return '#VALUE!';
      if (rowIdx > table.rows) return '#REF!';
      let exact = true;
      if (args.length >= 4) {
        const b = toBooleanOrError(val(3), ctx.locale);
        if (isFormulaError(b)) return b;
        exact = !b;
      }
      let hit = -1;
      for (let c = 0; c < table.cols; c += 1) {
        const head = table.values[0][c];
        if (isFormulaError(head) || head === '') continue;
        const cmp = compareSheetVals(head, key, ctx.locale);
        if (exact) {
          if (cmp === 0) {
            hit = c;
            break;
          }
        } else if (cmp <= 0) {
          hit = c;
        } else {
          break;
        }
      }
      return hit < 0 ? '#N/A' : table.values[rowIdx - 1][hit];
    }
    case 'CHOOSE': {
      if (args.length < 2) return '#VALUE!';
      const i = num(0);
      if (isFormulaError(i)) return i;
      const k = Math.trunc(i);
      if (k < 1 || k >= args.length) return '#VALUE!';
      return val(k);
    }

    // ---- Dates and times ----
    case 'WEEKDAY': {
      if (args.length < 1) return '#VALUE!';
      const v = val(0);
      if (isFormulaError(v)) return v;
      const ms = parseSheetDate(v, ctx.locale);
      if (ms === null) return '#VALUE!';
      const type = args.length >= 2 ? num(1) : 1;
      if (isFormulaError(type)) return type;
      const dow = new Date(ms).getUTCDay(); // 0 = Sunday
      if (type === 1) return dow + 1;
      if (type === 2) return ((dow + 6) % 7) + 1;
      if (type === 3) return (dow + 6) % 7;
      return '#NUM!';
    }
    case 'WORKDAY': {
      if (args.length < 2) return '#VALUE!';
      const sv = val(0);
      if (isFormulaError(sv)) return sv;
      const startMs = parseSheetDate(sv, ctx.locale);
      if (startMs === null) return '#VALUE!';
      const daysN = num(1);
      if (isFormulaError(daysN)) return daysN;
      const holidays = new Set<number>();
      if (args.length >= 3) {
        const hm = resolveRangeMatrix(args[2], ctx);
        if (typeof hm === 'string') return hm;
        for (const hv of hm.flat) {
          if (isFormulaError(hv)) return hv;
          if (hv === '') continue;
          const hMs = parseSheetDate(hv, ctx.locale);
          if (hMs === null) return '#VALUE!';
          holidays.add(hMs);
        }
      }
      let remaining = Math.trunc(daysN);
      const step = remaining >= 0 ? 1 : -1;
      let cur = startMs;
      let guard = 0;
      while (remaining !== 0 && guard < 100000) {
        cur += step * DAY_MS;
        guard += 1;
        const dow = new Date(cur).getUTCDay();
        if (dow !== 0 && dow !== 6 && !holidays.has(cur)) remaining -= step;
      }
      return formatIsoDateUtc(cur);
    }
    case 'EDATE': {
      if (args.length !== 2) return '#VALUE!';
      const sv = val(0);
      if (isFormulaError(sv)) return sv;
      const ms = parseSheetDate(sv, ctx.locale);
      if (ms === null) return '#VALUE!';
      const months = num(1);
      if (isFormulaError(months)) return months;
      const base = new Date(ms);
      const targetMonth = base.getUTCMonth() + Math.trunc(months);
      const lastDay = new Date(Date.UTC(base.getUTCFullYear(), targetMonth + 1, 0)).getUTCDate();
      return formatIsoDateUtc(Date.UTC(base.getUTCFullYear(), targetMonth, Math.min(base.getUTCDate(), lastDay)));
    }
    case 'DAYS': {
      if (args.length !== 2) return '#VALUE!';
      const e = parseSheetDate(val(0), ctx.locale);
      const s = parseSheetDate(val(1), ctx.locale);
      if (e === null || s === null) return '#VALUE!';
      return Math.round((e - s) / DAY_MS);
    }
    case 'HOUR':
    case 'MINUTE':
    case 'SECOND': {
      if (args.length !== 1) return '#VALUE!';
      const v = val(0);
      if (isFormulaError(v)) return v;
      const t = parseTimeParts(v, ctx.locale);
      if (!t) return '#VALUE!';
      return fn === 'HOUR' ? t.h : fn === 'MINUTE' ? t.m : t.s;
    }

    // ---- Finance ----
    case 'PMT':
    case 'FV': {
      if (args.length < 3) return '#VALUE!';
      const rate = num(0);
      if (isFormulaError(rate)) return rate;
      const nper = num(1);
      if (isFormulaError(nper)) return nper;
      const third = num(2);
      if (isFormulaError(third)) return third;
      const fourth = args.length >= 4 ? num(3) : 0;
      if (isFormulaError(fourth)) return fourth;
      const type = args.length >= 5 ? num(4) : 0;
      if (isFormulaError(type)) return type;
      const when = type ? 1 : 0;
      if (fn === 'PMT') {
        const pv = third;
        const fv = fourth;
        if (nper === 0) return '#NUM!';
        if (rate === 0) return -(pv + fv) / nper;
        const g = Math.pow(1 + rate, nper);
        return -(rate * (fv + pv * g)) / ((1 + rate * when) * (g - 1));
      }
      const pmt = third;
      const pv = fourth;
      if (rate === 0) return -(pv + pmt * nper);
      const g = Math.pow(1 + rate, nper);
      return -(pv * g + (pmt * (1 + rate * when) * (g - 1)) / rate);
    }
    case 'NPV': {
      if (args.length < 2) return '#VALUE!';
      const rate = num(0);
      if (isFormulaError(rate)) return rate;
      if (rate === -1) return '#DIV/0!';
      const flows = numbersOf(1);
      if (typeof flows === 'string') return flows;
      return flows.reduce((acc, v, i) => acc + v / Math.pow(1 + rate, i + 1), 0);
    }
    default:
      return undefined;
  }
}

export function computeSheetSpills(
  cells: Record<string, SheetCell>,
  options?: SheetEvalOptions,
): SheetSpillMap {
  const locale: SheetLocale = options?.locale === 'en' ? 'en' : 'vi';
  const currentSheetName = options?.currentSheetName || '__default__';
  const sheetsByName = options?.sheetsByName || { [currentSheetName]: cells };

  const candidates: { coord: string; row: number; col: number; formula: string }[] = [];
  for (const [coord, cell] of Object.entries(cells)) {
    const raw = cell?.v;
    if (typeof raw !== 'string' || !raw.startsWith('=')) continue;
    if (!DYNAMIC_ARRAY_FN_RE.test(raw)) continue;
    const p = parseCellRef(coord);
    if (!p) continue;
    const norm = `${colIndexToLetter(p.col)}${p.row}`;
    candidates.push({ coord: norm, row: p.row, col: p.col, formula: raw });
  }
  if (candidates.length === 0) {
    return { spilledCells: {}, anchors: {}, anchorValues: {} };
  }
  candidates.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col));

  const parsedCandidates = candidates.map((cand) => ({
    ...cand,
    ast: new FormulaParser(tokenizeFormula(cand.formula, locale)).parse(),
  }));

  let prevSpillMap: SheetSpillMap = { spilledCells: {}, anchors: {}, anchorValues: {} };
  let prevSig = '';

  for (let pass = 0; pass < 6; pass += 1) {
    const nextMap: SheetSpillMap = { spilledCells: {}, anchors: {}, anchorValues: {} };
    const readMap = new Map<string, SheetSpillMap>([[currentSheetName, prevSpillMap]]);

    for (const cand of parsedCandidates) {
      const visitKey = `${currentSheetName}!${cand.coord}`;
      const subCtx: EvalContext = {
        cells,
        currentSheetName,
        sheetsByName,
        locale,
        now: options?.now,
        visited: new Set([visitKey]),
        readSpillMapsBySheet: readMap,
        skipSpillLookup: pass === 0,
      };
      const result = evalAstDynamic(cand.ast, subCtx);
      if (!isMatrixRange(result)) {
        nextMap.anchorValues[cand.coord] = result;
        continue;
      }

      const endCol = cand.col + result.cols - 1;
      const endRow = cand.row + result.rows - 1;
      const outOfBounds = result.rows <= 0 || result.cols <= 0 || endCol >= COLS_COUNT || endRow > ROWS;
      const safeEndCoord = outOfBounds
        ? cand.coord
        : `${colIndexToLetter(endCol)}${endRow}`;

      let blocked = outOfBounds;
      if (!blocked) {
        for (let dr = 0; dr < result.rows && !blocked; dr += 1) {
          for (let dc = 0; dc < result.cols; dc += 1) {
            if (dr === 0 && dc === 0) continue;
            const dest = `${colIndexToLetter(cand.col + dc)}${cand.row + dr}`;
            const existingRaw = cells[dest]?.v;
            if (existingRaw !== undefined && existingRaw !== null && existingRaw !== '') {
              blocked = true;
              break;
            }
            if (
              Object.prototype.hasOwnProperty.call(nextMap.spilledCells, dest) ||
              Object.prototype.hasOwnProperty.call(nextMap.anchorValues, dest)
            ) {
              blocked = true;
              break;
            }
          }
        }
      }

      if (blocked) {
        nextMap.anchorValues[cand.coord] = '#SPILL!';
        nextMap.anchors[cand.coord] = {
          rows: result.rows,
          cols: result.cols,
          endCoord: safeEndCoord,
          error: '#SPILL!',
        };
        continue;
      }

      nextMap.anchors[cand.coord] = {
        rows: result.rows,
        cols: result.cols,
        endCoord: safeEndCoord,
      };
      nextMap.anchorValues[cand.coord] = result.values[0]?.[0] ?? '';
      for (let dr = 0; dr < result.rows; dr += 1) {
        for (let dc = 0; dc < result.cols; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const dest = `${colIndexToLetter(cand.col + dc)}${cand.row + dr}`;
          nextMap.spilledCells[dest] = {
            value: result.values[dr]?.[dc] ?? '',
            anchor: cand.coord,
            rowOffset: dr,
            colOffset: dc,
          };
        }
      }
    }

    const sig = JSON.stringify([nextMap.anchorValues, nextMap.spilledCells, nextMap.anchors]);
    prevSpillMap = nextMap;
    if (sig === prevSig) break;
    prevSig = sig;
  }

  return prevSpillMap;
}

export function evaluateCell(
  coord: string,
  cells: Record<string, SheetCell>,
  visitedOrOptions?: Set<string> | SheetEvalOptions,
  maybeOptions?: SheetEvalOptions,
): string | number {
  let visited = new Set<string>();
  let options: SheetEvalOptions | undefined = maybeOptions;
  if (visitedOrOptions instanceof Set) {
    visited = visitedOrOptions;
  } else if (visitedOrOptions && typeof visitedOrOptions === 'object') {
    options = visitedOrOptions;
  }

  const locale: SheetLocale = options?.locale === 'en' ? 'en' : 'vi';
  const currentSheetName = options?.currentSheetName || '__default__';
  const readSpillMapsBySheet = new Map<string, SheetSpillMap>();
  if (options?.spillMap) {
    readSpillMapsBySheet.set(currentSheetName, options.spillMap);
  }
  const ctx: EvalContext = {
    cells,
    currentSheetName,
    sheetsByName: options?.sheetsByName || { [currentSheetName]: cells },
    locale,
    now: options?.now,
    visited,
    readSpillMapsBySheet,
  };

  const parsed = parseCellRef(coord);
  const normCoord = parsed ? `${colIndexToLetter(parsed.col)}${parsed.row}` : coord;
  const val = evalCellRaw(normCoord, cells, currentSheetName, ctx);
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  return val;
}

export interface SheetFormatDisplayOptions {
  decimals?: number;
  dateFormat?: SheetCell['dateFormat'];
}

function formatSheetDateValue(val: string | number, dateFormat: SheetCell['dateFormat'] = 'dd/MM/yyyy'): string | null {
  let y = 0;
  let m = 0;
  let d = 0;
  let hh = 0;
  let mm = 0;

  if (typeof val === 'number' && Number.isFinite(val)) {
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(val * 86400_000);
    const dt = new Date(utcMs);
    y = dt.getUTCFullYear();
    m = dt.getUTCMonth() + 1;
    d = dt.getUTCDate();
    hh = dt.getUTCHours();
    mm = dt.getUTCMinutes();
  } else {
    const s = String(val ?? '').trim();
    if (!s) return null;
    const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
    const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2}))?/);
    if (dmy) {
      d = Number(dmy[1]);
      m = Number(dmy[2]);
      y = Number(dmy[3]);
      hh = Number(dmy[4] || 0);
      mm = Number(dmy[5] || 0);
    } else if (ymd && !s.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(s)) {
      y = Number(ymd[1]);
      m = Number(ymd[2]);
      d = Number(ymd[3]);
      hh = Number(ymd[4] || 0);
      mm = Number(ymd[5] || 0);
    } else {
      const parsed = new Date(s);
      if (Number.isNaN(parsed.getTime())) return null;
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(parsed);
      const map: Record<string, string> = {};
      for (const pt of parts) map[pt.type] = pt.value;
      y = Number(map.year);
      m = Number(map.month);
      d = Number(map.day);
      hh = Number(map.hour === '24' ? '0' : map.hour || 0);
      mm = Number(map.minute || 0);
    }
  }

  if (!y || !m || !d) return null;
  const dd = String(d).padStart(2, '0');
  const mo = String(m).padStart(2, '0');
  const yyyy = String(y).padStart(4, '0');
  const hStr = String(hh).padStart(2, '0');
  const mStr = String(mm).padStart(2, '0');

  if (dateFormat === 'yyyy-MM-dd') return `${yyyy}-${mo}-${dd}`;
  if (dateFormat === 'dd/MM/yyyy HH:mm') return `${dd}/${mo}/${yyyy} ${hStr}:${mStr}`;
  return `${dd}/${mo}/${yyyy}`;
}

export function formatCellDisplay(
  val: string | number,
  fmt?: SheetCell['fmt'] | 'percent',
  locale: SheetLocale = 'vi',
  opts?: SheetFormatDisplayOptions,
): string {
  if (val === '' || val === undefined || val === null) return '';
  if (isFormulaError(val)) return String(val);

  if (fmt === 'date') {
    const formatted = formatSheetDateValue(val, opts?.dateFormat || 'dd/MM/yyyy');
    if (formatted !== null) return formatted;
    return String(val);
  }

  const hasExplicitDecimals = typeof opts?.decimals === 'number' && Number.isFinite(opts.decimals);
  const dec = hasExplicitDecimals ? Math.min(6, Math.max(0, Math.round(opts!.decimals!))) : null;

  const intlLocale = getIntlLocale(locale);
  if (typeof val === 'number') {
    if (fmt === 'vnd') return `${Math.round(val).toLocaleString(intlLocale)}₫`;
    if (fmt === 'pct' || fmt === 'percent') return `${(val * 100).toFixed(dec ?? 1)}%`;
    if (fmt === 'number') {
      return val.toLocaleString(
        intlLocale,
        dec !== null ? { minimumFractionDigits: dec, maximumFractionDigits: dec } : { maximumFractionDigits: 4 },
      );
    }
    return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(6)));
  }

  const s = String(val);
  if (fmt === 'vnd' || fmt === 'number' || fmt === 'pct' || fmt === 'percent') {
    const n = parseLocalizedNumber(s, locale);
    if (n !== null) {
      if (fmt === 'vnd') return `${Math.round(n).toLocaleString(intlLocale)}₫`;
      if (fmt === 'pct' || fmt === 'percent') return `${(n * 100).toFixed(dec ?? 1)}%`;
      return n.toLocaleString(
        intlLocale,
        dec !== null ? { minimumFractionDigits: dec, maximumFractionDigits: dec } : { maximumFractionDigits: 4 },
      );
    }
  }
  return s;
}

export function parseCsvToCells(csvText: string): Record<string, SheetCell> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const cells: Record<string, SheetCell> = {};
  rows.slice(0, ROWS).forEach((cols, rIdx) => {
    cols.slice(0, COLS_COUNT).forEach((val, cIdx) => {
      const trimmed = val.trim();
      if (!trimmed) return;
      cells[`${colIndexToLetter(cIdx)}${rIdx + 1}`] = {
        v: trimmed,
        bold: rIdx === 0,
        bg: rIdx === 0 ? '#F3F2EE' : undefined,
      };
    });
  });
  return cells;
}
