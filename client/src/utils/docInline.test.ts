import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInlineMarkToRange,
  clearInlineMarksInRange,
  hasRunFormatting,
  normalizeRuns,
  reconcileRunsWithTextEdit,
  runsToMarkdown,
  runsToSafeHtml,
  sanitizeHexColor,
  sanitizeHref,
  splitRunsAtOffset,
} from './docInline.ts';

test('sanitizeHref allows safe web/mailto/relative URLs and blocks javascript:/data:', () => {
  assert.equal(sanitizeHref('https://ekotech.io.vn/docs'), 'https://ekotech.io.vn/docs');
  assert.equal(sanitizeHref('ekotech.io.vn'), 'https://ekotech.io.vn');
  assert.equal(sanitizeHref('mailto:ops@ekotech.io.vn'), 'mailto:ops@ekotech.io.vn');
  assert.equal(sanitizeHref('/docs/123'), '/docs/123');
  assert.equal(sanitizeHref('javascript:alert(1)'), null);
  assert.equal(sanitizeHref('data:text/html,<script>1</script>'), null);
  assert.equal(sanitizeHexColor('#0052ff'), '#0052FF');
  assert.equal(sanitizeHexColor('red;position:fixed'), undefined);
});

test('applyInlineMarkToRange splits, merges, and toggles marks cleanly', () => {
  const text = 'Xin chào EkoFlow team';
  const r1 = applyInlineMarkToRange(text, undefined, 9, 16, { bold: true }, true);
  assert.deepEqual(r1, [
    { text: 'Xin chào ' },
    { text: 'EkoFlow', bold: true },
    { text: ' team' },
  ]);

  // Apply color inside overlapping slice
  const r2 = applyInlineMarkToRange(text, r1, 12, 21, { color: '#dc2626', href: 'https://ekoflow.vn' });
  assert.equal(r2.map((r) => r.text).join(''), text);
  assert.equal(r2[1].bold, true);
  assert.equal(r2[2].bold, true);
  assert.equal(r2[2].color, '#DC2626');
  assert.equal(r2[2].href, 'https://ekoflow.vn/');
  assert.equal(r2[3].bold, undefined);
  assert.equal(r2[3].color, '#DC2626');

  // Toggle bold off across EkoFlow
  const r3 = applyInlineMarkToRange(text, r1, 9, 16, { bold: true }, true);
  assert.equal(hasRunFormatting(r3), false);

  // Clear all marks in range
  const cleared = clearInlineMarksInRange(text, r2, 0, text.length);
  assert.equal(hasRunFormatting(cleared), false);
  assert.deepEqual(normalizeRuns(text, cleared), [{ text }]);
});

test('reconcileRunsWithTextEdit preserves existing inline marks when editing surrounding text', () => {
  const prevText = 'Hello EkoFlow world';
  const prevRuns = applyInlineMarkToRange(prevText, undefined, 6, 13, { bold: true, color: '#0052FF' });
  // Append exclamation at end
  const rAppend = reconcileRunsWithTextEdit(prevText, 'Hello EkoFlow world!', prevRuns);
  assert.equal(rAppend?.find((r) => r.text === 'EkoFlow')?.bold, true);
  assert.equal(rAppend?.find((r) => r.text === 'EkoFlow')?.color, '#0052FF');

  // Insert word before EkoFlow
  const rInsert = reconcileRunsWithTextEdit(prevText, 'Hello dear EkoFlow world', prevRuns);
  assert.equal(rInsert?.find((r) => r.text === 'EkoFlow')?.bold, true);
});

test('splitRunsAtOffset splits rich runs accurately on Enter key', () => {
  const text = 'Alpha Beta Gamma';
  const runs = applyInlineMarkToRange(text, undefined, 6, 10, { italic: true, underline: true });
  const { beforeRuns, afterRuns } = splitRunsAtOffset(text, runs, 8, 8);
  assert.deepEqual(beforeRuns, [{ text: 'Alpha ' }, { text: 'Be', italic: true, underline: true }]);
  assert.deepEqual(afterRuns, [{ text: 'ta', italic: true, underline: true }, { text: ' Gamma' }]);
});

test('runsToSafeHtml and runsToMarkdown escape XSS and serialize inline formatting', () => {
  const text = 'Click <here> safely';
  const runs = [
    { text: 'Click ', bold: true },
    { text: '<here>', href: 'https://ekoflow.vn', color: '#DC2626' },
    { text: ' safely', italic: true, href: 'javascript:alert(1)' },
  ];
  const html = runsToSafeHtml(text, runs);
  assert.match(html, /<strong>Click <\/strong>/);
  assert.match(html, /href="https:\/\/ekoflow\.vn\/"/);
  assert.ok(!html.includes('<here>'));
  assert.ok(!html.includes('javascript:'));

  const md = runsToMarkdown(text, runs);
  assert.equal(md, '**Click **[<here>](https://ekoflow.vn/)* safely*');
});
