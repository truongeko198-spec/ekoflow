import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCellDisplay } from './sheetFormula.ts';
import {
  buildMergeIndex,
  buildPrintableSheetHtml,
  findProtectionForCoord,
  findValidationForCoord,
  isCoordInRange,
  parseRangeBounds,
  rangeOverlaps,
} from './sheetFormatting.ts';

test('formatCellDisplay supports decimals precision and date formats', () => {
  assert.equal(formatCellDisplay(1234.5, 'number', 'en', { decimals: 2 }), '1,234.50');
  assert.equal(formatCellDisplay(0.1234, 'pct', 'en', { decimals: 2 }), '12.34%');
  assert.equal(formatCellDisplay('2026-12-17', 'date', 'vi', { dateFormat: 'dd/MM/yyyy' }), '17/12/2026');
  assert.equal(formatCellDisplay('2026-12-17', 'date', 'en', { dateFormat: 'yyyy-MM-dd' }), '2026-12-17');
  assert.equal(formatCellDisplay('2026-12-17 09:30', 'date', 'vi', { dateFormat: 'dd/MM/yyyy HH:mm' }), '17/12/2026 09:30');
  // Excel serial date: 46000 -> 2025-12-09
  assert.equal(formatCellDisplay(46000, 'date', 'vi', { dateFormat: 'yyyy-MM-dd' }), '2025-12-09');
});

test('merge index, range bounds, validations, and protections behave accurately', () => {
  const b = parseRangeBounds('c3:a1');
  assert.ok(b);
  assert.equal(b.start, 'A1');
  assert.equal(b.end, 'C3');
  assert.equal(isCoordInRange('B2', 'A1:C3'), true);
  assert.equal(isCoordInRange('D2', 'A1:C3'), false);
  assert.equal(rangeOverlaps('B2:D4', 'A1:C3'), true);
  assert.equal(rangeOverlaps('D4:E5', 'A1:C3'), false);

  const idx = buildMergeIndex([{ start: 'A1', end: 'B2' }]);
  assert.equal(idx.anchors.get('A1')?.colSpan, 2);
  assert.equal(idx.anchors.get('A1')?.rowSpan, 2);
  assert.equal(idx.covered.has('B1'), true);
  assert.equal(idx.covered.has('A2'), true);
  assert.equal(idx.covered.has('B2'), true);
  assert.equal(idx.covered.has('A1'), false);

  const val = findValidationForCoord('B3', [{ range: 'B2:B10', type: 'list', options: ['A', 'B'] }]);
  assert.deepEqual(val?.options, ['A', 'B']);
  assert.equal(findValidationForCoord('C3', [{ range: 'B2:B10', type: 'list', options: ['A', 'B'] }]), null);

  const lock = findProtectionForCoord('C2', [{ id: 'p1', range: 'C1:C5', ownerId: 'u-1', label: 'Locked' }]);
  assert.equal(lock?.id, 'p1');
});

test('buildPrintableSheetHtml renders merges, borders, and escapes XSS', () => {
  const html = buildPrintableSheetHtml('Báo cáo <script>x</script>', {
    id: 'tab-1',
    name: 'Tổng quan',
    merges: [{ start: 'A1', end: 'B1' }],
    cells: {
      A1: { v: 'Header & <xss>', bold: true, border: { bottom: '2px solid #0052FF' } },
      A2: { v: '2026-12-17', fmt: 'date', dateFormat: 'dd/MM/yyyy' },
      B2: { v: '12.5', fmt: 'number', decimals: 2, align: 'right' },
    },
  });
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('colspan="2"'));
  assert.ok(html.includes('Header &amp; &lt;xss&gt;'));
  assert.ok(html.includes('17/12/2026'));
  assert.ok(html.includes('2px solid #0052FF'));
});
