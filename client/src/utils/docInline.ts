import type { DocInlineRun } from '../types.ts';

export const DOC_INLINE_COLORS = [
  '#1F2329',
  '#DC2626',
  '#D97706',
  '#059669',
  '#0052FF',
  '#7C3AED',
] as const;

export function sanitizeHref(rawUrl: string | undefined | null): string | null {
  const s = String(rawUrl ?? '').trim();
  if (!s) return null;
  if (s.startsWith('/') || s.startsWith('#')) return s;
  try {
    const u = new URL(s);
    const proto = u.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
      return u.href;
    }
    return null;
  } catch {
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:\/.*)?$/i.test(s)) {
      return `https://${s}`;
    }
    return null;
  }
}

export function sanitizeHexColor(color: string | undefined | null): string | undefined {
  const c = String(color ?? '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(c) || /^#[0-9a-fA-F]{3}$/.test(c)) {
    return c.toUpperCase();
  }
  return undefined;
}

function cleanMarks(run: Partial<DocInlineRun>): Omit<DocInlineRun, 'text'> {
  const out: Omit<DocInlineRun, 'text'> = {};
  if (run.bold) out.bold = true;
  if (run.italic) out.italic = true;
  if (run.underline) out.underline = true;
  if (run.strike) out.strike = true;
  if (run.code) out.code = true;
  const color = sanitizeHexColor(run.color);
  if (color) out.color = color;
  const bg = sanitizeHexColor(run.bg);
  if (bg) out.bg = bg;
  const href = sanitizeHref(run.href);
  if (href) out.href = href;
  return out;
}

function marksSignature(run: Partial<DocInlineRun>): string {
  const m = cleanMarks(run);
  return JSON.stringify([
    Boolean(m.bold),
    Boolean(m.italic),
    Boolean(m.underline),
    Boolean(m.strike),
    Boolean(m.code),
    m.color || '',
    m.bg || '',
    m.href || '',
  ]);
}

export function hasRunFormatting(runs?: DocInlineRun[] | null): boolean {
  if (!Array.isArray(runs) || runs.length === 0) return false;
  return runs.some((r) =>
    Boolean(
      r &&
        (r.bold ||
          r.italic ||
          r.underline ||
          r.strike ||
          r.code ||
          sanitizeHexColor(r.color) ||
          sanitizeHexColor(r.bg) ||
          sanitizeHref(r.href)),
    ),
  );
}

export function normalizeRuns(text: string, runs?: DocInlineRun[] | null): DocInlineRun[] {
  const str = String(text ?? '');
  if (!Array.isArray(runs) || runs.length === 0) {
    return str ? [{ text: str }] : [];
  }
  const joined = runs.map((r) => String(r?.text ?? '')).join('');
  if (joined !== str) {
    return str ? [{ text: str }] : [];
  }
  const merged: DocInlineRun[] = [];
  for (const rawRun of runs) {
    const segText = String(rawRun?.text ?? '');
    if (!segText) continue;
    const marks = cleanMarks(rawRun);
    const sig = marksSignature(marks);
    const prev = merged[merged.length - 1];
    if (prev && marksSignature(prev) === sig) {
      prev.text += segText;
    } else {
      merged.push({ text: segText, ...marks });
    }
  }
  return merged;
}

/**
 * Split runs cleanly at [start, end) character offsets in block.text,
 * apply (or toggle) `mark` on the selected slice, and coalesce adjacent runs.
 */
export function applyInlineMarkToRange(
  text: string,
  runs: DocInlineRun[] | undefined | null,
  start: number,
  end: number,
  mark: Partial<Omit<DocInlineRun, 'text'>>,
  toggle = false,
): DocInlineRun[] {
  const fullText = String(text ?? '');
  const s = Math.max(0, Math.min(start, end, fullText.length));
  const e = Math.max(s, Math.min(Math.max(start, end), fullText.length));
  const baseRuns = normalizeRuns(fullText, runs);
  if (s === e || !fullText) return baseRuns;

  // Split baseRuns into <= 3 slices around [s, e)
  const splitRuns: Array<{ run: DocInlineRun; inSel: boolean }> = [];
  let cursor = 0;
  for (const r of baseRuns) {
    const rStart = cursor;
    const rEnd = cursor + r.text.length;
    cursor = rEnd;
    if (rEnd <= s || rStart >= e) {
      splitRuns.push({ run: { ...r }, inSel: false });
      continue;
    }
    if (rStart < s) {
      splitRuns.push({ run: { ...r, text: r.text.slice(0, s - rStart) }, inSel: false });
    }
    const selStart = Math.max(s, rStart) - rStart;
    const selEnd = Math.min(e, rEnd) - rStart;
    if (selEnd > selStart) {
      splitRuns.push({ run: { ...r, text: r.text.slice(selStart, selEnd) }, inSel: true });
    }
    if (rEnd > e) {
      splitRuns.push({ run: { ...r, text: r.text.slice(e - rStart) }, inSel: false });
    }
  }

  const selParts = splitRuns.filter((x) => x.inSel).map((x) => x.run);
  const booleanKeys = (['bold', 'italic', 'underline', 'strike', 'code'] as const).filter(
    (k) => mark[k] !== undefined,
  );
  let effectiveMark = { ...mark };
  if (toggle && booleanKeys.length > 0 && selParts.length > 0) {
    const toggled: Record<string, any> = {};
    for (const k of booleanKeys) {
      const allActive = selParts.every((p) => Boolean(p[k]));
      toggled[k] = !allActive;
    }
    effectiveMark = { ...effectiveMark, ...toggled };
  }

  const nextRuns: DocInlineRun[] = splitRuns.map(({ run, inSel }) => {
    if (!inSel) return run;
    const updated: DocInlineRun = { ...run };
    for (const [k, v] of Object.entries(effectiveMark)) {
      if (v === undefined || v === null || v === false || v === '') {
        delete (updated as any)[k];
      } else {
        (updated as any)[k] = v;
      }
    }
    return { text: updated.text, ...cleanMarks(updated) };
  });

  return normalizeRuns(fullText, nextRuns);
}

export function clearInlineMarksInRange(
  text: string,
  runs: DocInlineRun[] | undefined | null,
  start: number,
  end: number,
): DocInlineRun[] {
  return applyInlineMarkToRange(
    text,
    runs,
    start,
    end,
    { bold: false, italic: false, underline: false, strike: false, code: false, color: '', bg: '', href: '' },
    false,
  );
}

/**
 * Keeps inline runs aligned when a plain <textarea> edit modifies prevText -> nextText
 * by mapping common prefix and common suffix lengths onto character-level run marks.
 */
export function reconcileRunsWithTextEdit(
  prevText: string,
  nextText: string,
  prevRuns?: DocInlineRun[] | null,
): DocInlineRun[] | undefined {
  if (!hasRunFormatting(prevRuns)) return undefined;
  const oldStr = String(prevText ?? '');
  const newStr = String(nextText ?? '');
  if (!newStr) return undefined;
  const normPrev = normalizeRuns(oldStr, prevRuns);
  if (oldStr === newStr) return normPrev;

  // Build per-character marks for oldStr
  const oldMarks: Array<Omit<DocInlineRun, 'text'>> = [];
  for (const r of normPrev) {
    const m = cleanMarks(r);
    for (let i = 0; i < r.text.length; i += 1) {
      oldMarks.push(m);
    }
  }

  let prefix = 0;
  const minLen = Math.min(oldStr.length, newStr.length);
  while (prefix < minLen && oldStr[prefix] === newStr[prefix]) {
    prefix += 1;
  }

  let oldSuffix = oldStr.length;
  let newSuffix = newStr.length;
  while (oldSuffix > prefix && newSuffix > prefix && oldStr[oldSuffix - 1] === newStr[newSuffix - 1]) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }

  const insertedMark: Omit<DocInlineRun, 'text'> =
    prefix > 0
      ? oldMarks[prefix - 1] || {}
      : prefix < oldMarks.length
        ? oldMarks[prefix] || {}
        : {};

  const outRuns: DocInlineRun[] = [];
  for (let i = 0; i < prefix; i += 1) {
    outRuns.push({ text: newStr[i], ...oldMarks[i] });
  }
  if (newSuffix > prefix) {
    outRuns.push({ text: newStr.slice(prefix, newSuffix), ...insertedMark });
  }
  const suffixLen = newStr.length - newSuffix;
  for (let k = 0; k < suffixLen; k += 1) {
    const oldIdx = oldSuffix + k;
    outRuns.push({ text: newStr[newSuffix + k], ...(oldMarks[oldIdx] || {}) });
  }

  const normalized = normalizeRuns(newStr, outRuns);
  return hasRunFormatting(normalized) ? normalized : undefined;
}

export function splitRunsAtOffset(
  text: string,
  runs: DocInlineRun[] | undefined | null,
  start: number,
  end: number,
): { beforeRuns?: DocInlineRun[]; afterRuns?: DocInlineRun[] } {
  const fullText = String(text ?? '');
  if (!hasRunFormatting(runs)) return {};
  const norm = normalizeRuns(fullText, runs);
  const s = Math.max(0, Math.min(start, fullText.length));
  const e = Math.max(s, Math.min(end, fullText.length));

  const before: DocInlineRun[] = [];
  const after: DocInlineRun[] = [];
  let cursor = 0;
  for (const r of norm) {
    const rStart = cursor;
    const rEnd = cursor + r.text.length;
    cursor = rEnd;
    const marks = cleanMarks(r);
    if (rStart < s) {
      before.push({ text: r.text.slice(0, Math.min(s, rEnd) - rStart), ...marks });
    }
    if (rEnd > e) {
      after.push({ text: r.text.slice(Math.max(e, rStart) - rStart), ...marks });
    }
  }
  const normBefore = normalizeRuns(fullText.slice(0, s), before);
  const normAfter = normalizeRuns(fullText.slice(e), after);
  return {
    beforeRuns: hasRunFormatting(normBefore) ? normBefore : undefined,
    afterRuns: hasRunFormatting(normAfter) ? normAfter : undefined,
  };
}

function escapeHtmlInline(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function runsToSafeHtml(text: string, runs?: DocInlineRun[] | null): string {
  const str = String(text ?? '');
  if (!hasRunFormatting(runs)) return escapeHtmlInline(str);
  const norm = normalizeRuns(str, runs);
  return norm
    .map((r) => {
      let chunk = escapeHtmlInline(r.text);
      if (r.code) chunk = `<code>${chunk}</code>`;
      if (r.bold) chunk = `<strong>${chunk}</strong>`;
      if (r.italic) chunk = `<em>${chunk}</em>`;
      if (r.underline) chunk = `<u>${chunk}</u>`;
      if (r.strike) chunk = `<s>${chunk}</s>`;
      const color = sanitizeHexColor(r.color);
      const bg = sanitizeHexColor(r.bg);
      if (color || bg) {
        const css = [color ? `color:${color}` : '', bg ? `background:${bg};padding:0 2px;border-radius:3px` : '']
          .filter(Boolean)
          .join(';');
        chunk = `<span style="${css}">${chunk}</span>`;
      }
      const href = sanitizeHref(r.href);
      if (href) {
        chunk = `<a href="${escapeHtmlInline(href)}" target="_blank" rel="noopener noreferrer">${chunk}</a>`;
      }
      return chunk;
    })
    .join('');
}

export function runsToMarkdown(text: string, runs?: DocInlineRun[] | null): string {
  const str = String(text ?? '');
  if (!hasRunFormatting(runs)) return str;
  const norm = normalizeRuns(str, runs);
  return norm
    .map((r) => {
      let chunk = r.text;
      if (r.code) chunk = `\`${chunk}\``;
      if (r.bold) chunk = `**${chunk}**`;
      if (r.italic) chunk = `*${chunk}*`;
      if (r.strike) chunk = `~~${chunk}~~`;
      const href = sanitizeHref(r.href);
      if (href) chunk = `[${chunk}](${href})`;
      return chunk;
    })
    .join('');
}
