import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetCell } from '../types.ts';
import { computeSheetSpills, evaluateCell } from './sheetFormula.ts';

function c(values: Record<string, string>): Record<string, SheetCell> {
  const out: Record<string, SheetCell> = {};
  for (const [k, v] of Object.entries(values)) out[k] = { v };
  return out;
}

describe('sheetFormula — Dynamic array functions (UNIQUE, FILTER, SORT + Spill)', () => {
  it('UNIQUE extracts distinct values and rows, supporting by_col and exactly_once', () => {
    const cells = c({
      A1: 'Apple',
      A2: 'banana',
      A3: 'apple',
      A4: 'Cherry',
      A5: 'Banana',
      B1: '=UNIQUE(A1:A5)',
      C1: '=UNIQUE(A1:A5,FALSE,TRUE)',
    });

    assert.equal(evaluateCell('B1', cells), 'Apple');
    assert.equal(evaluateCell('B2', cells), 'banana');
    assert.equal(evaluateCell('B3', cells), 'Cherry');
    assert.equal(evaluateCell('B4', cells), '');

    assert.equal(evaluateCell('C1', cells), 'Cherry');
    assert.equal(evaluateCell('C2', cells), '');

    // Multi-column rows
    const rowsCells = c({
      A1: 'HCM', B1: 'Sales',
      A2: 'HN', B2: 'Ops',
      A3: 'HCM', B3: 'Sales',
      A4: 'HCM', B4: 'Tech',
      D1: '=UNIQUE(A1:B4)',
    });
    assert.equal(evaluateCell('D1', rowsCells), 'HCM');
    assert.equal(evaluateCell('E1', rowsCells), 'Sales');
    assert.equal(evaluateCell('D2', rowsCells), 'HN');
    assert.equal(evaluateCell('E2', rowsCells), 'Ops');
    assert.equal(evaluateCell('D3', rowsCells), 'HCM');
    assert.equal(evaluateCell('E3', rowsCells), 'Tech');

    // Horizontal by_col = TRUE
    const hCells = c({
      A1: 'X', B1: 'Y', C1: 'x', D1: 'Z',
      A2: '1', B2: '2', C2: '1', D2: '3',
      A4: '=UNIQUE(A1:D2,TRUE)',
    });
    assert.equal(evaluateCell('A4', hCells), 'X');
    assert.equal(evaluateCell('B4', hCells), 'Y');
    assert.equal(evaluateCell('C4', hCells), 'Z');
    assert.equal(evaluateCell('C5', hCells), 3);

    // exactly_once returns #CALC! when all values repeat
    const dupCells = c({
      A1: 'A', A2: 'A',
      B1: '=UNIQUE(A1:A2,FALSE,TRUE)',
    });
    assert.equal(evaluateCell('B1', dupCells), '#CALC!');
  });

  it('FILTER filters rows and columns with comparisons, AND/OR masks, and fallback', () => {
    const cells = c({
      A1: 'An',   B1: 'HCM', C1: '120',
      A2: 'Binh', B2: 'HN',  C2: '80',
      A3: 'Chi',  B3: 'HCM', C3: '200',
      A4: 'Dung', B4: 'DN',  C4: '150',
      E1: '=FILTER(A1:C4,B1:B4="HCM")',
      I1: '=FILTER(A1:A4,(B1:B4="HCM")*(C1:C4>150))',
      J1: '=FILTER(A1:A4,(B1:B4="HN")+(B1:B4="DN"))',
      K1: '=FILTER(A1:A4,C1:C4>999,"No match")',
      L1: '=FILTER(A1:A4,C1:C4>999)',
      M1: '=FILTER(A1:A4,A1:B4="HCM")',
    });

    assert.equal(evaluateCell('E1', cells), 'An');
    assert.equal(evaluateCell('F1', cells), 'HCM');
    assert.equal(evaluateCell('G1', cells), 120);
    assert.equal(evaluateCell('E2', cells), 'Chi');
    assert.equal(evaluateCell('G2', cells), 200);

    assert.equal(evaluateCell('I1', cells), 'Chi');
    assert.equal(evaluateCell('J1', cells), 'Binh');
    assert.equal(evaluateCell('J2', cells), 'Dung');
    assert.equal(evaluateCell('K1', cells), 'No match');
    assert.equal(evaluateCell('L1', cells), '#CALC!');
    assert.equal(evaluateCell('M1', cells), '#VALUE!');

    // Horizontal filtering
    const hCells = c({
      A1: 'Q1', B1: 'Q2', C1: 'Q3',
      A2: '10', B2: '50', C2: '30',
      A4: '=FILTER(A1:C2,A2:C2>=30)',
    });
    assert.equal(evaluateCell('A4', hCells), 'Q2');
    assert.equal(evaluateCell('A5', hCells), 50);
    assert.equal(evaluateCell('B4', hCells), 'Q3');
    assert.equal(evaluateCell('B5', hCells), 30);
  });

  it('SORT sorts ascending/descending, by column, with blanks always last and stability', () => {
    const cells = c({
      A1: 'Binh', B1: '20',
      A2: 'An',   B2: '50',
      A3: 'Chi',  B3: '',
      A4: 'Dung', B4: '50',
      D1: '=SORT(A1:B4,2,-1)',
      G1: '=SORT(A1:B4,2,TRUE)',
      J1: '=SORT(A1:B4,5,1)',
      K1: '=SORT(A1:B4,1,2)',
    });

    // Descending by col 2: 50 (An, stable first), 50 (Dung), 20 (Binh), '' (Chi always last)
    assert.equal(evaluateCell('D1', cells), 'An');
    assert.equal(evaluateCell('E1', cells), 50);
    assert.equal(evaluateCell('D2', cells), 'Dung');
    assert.equal(evaluateCell('E2', cells), 50);
    assert.equal(evaluateCell('D3', cells), 'Binh');
    assert.equal(evaluateCell('E3', cells), 20);
    assert.equal(evaluateCell('D4', cells), 'Chi');
    assert.equal(evaluateCell('E4', cells), '');

    // Ascending by col 2 (boolean TRUE = ascending): 20, 50, 50, '' (blanks still last)
    assert.equal(evaluateCell('G1', cells), 'Binh');
    assert.equal(evaluateCell('H1', cells), 20);
    assert.equal(evaluateCell('G4', cells), 'Chi');

    // Invalid sort_index or sort_order
    assert.equal(evaluateCell('J1', cells), '#VALUE!');
    assert.equal(evaluateCell('K1', cells), '#VALUE!');

    // Horizontal SORT (by_col = TRUE)
    const hCells = c({
      A1: 'C', B1: 'A', C1: 'B',
      A2: '30', B2: '10', C2: '20',
      A4: '=SORT(A1:C2,2,-1,TRUE)',
    });
    assert.equal(evaluateCell('A4', hCells), 'C');
    assert.equal(evaluateCell('B4', hCells), 'B');
    assert.equal(evaluateCell('C4', hCells), 'A');
  });

  it('supports nested dynamic composition, aggregates over spills, chained spills, and #SPILL! / #CIRCULAR!', () => {
    const cells = c({
      A1: 'HCM', B1: '100',
      A2: 'HN',  B2: '250',
      A3: 'HCM', B3: '300',
      A4: 'DN',  B4: '150',
      D1: '=SORT(UNIQUE(A1:A4))',
      F1: '=SUM(FILTER(B1:B4,A1:A4="HCM"))',
      G1: '=COUNTA(UNIQUE(A1:A4))',
      H1: '=SORT(D1:D3,1,-1)',
      I1: '=INDEX(SORT(A1:B4,2,-1),1,1)',
    });

    assert.equal(evaluateCell('D1', cells), 'DN');
    assert.equal(evaluateCell('D2', cells), 'HCM');
    assert.equal(evaluateCell('D3', cells), 'HN');
    assert.equal(evaluateCell('F1', cells), 400);
    assert.equal(evaluateCell('G1', cells), 3);
    assert.equal(evaluateCell('H1', cells), 'HN');
    assert.equal(evaluateCell('H2', cells), 'HCM');
    assert.equal(evaluateCell('H3', cells), 'DN');
    assert.equal(evaluateCell('I1', cells), 'HCM');

    // #SPILL! when blocked by non-empty cell
    const blocked = c({
      A1: 'A', A2: 'B', A3: 'C',
      D1: '=SORT(A1:A3)',
      D2: 'blocker',
    });
    const spillBlocked = computeSheetSpills(blocked);
    assert.equal(spillBlocked.anchors.D1?.error, '#SPILL!');
    assert.equal(evaluateCell('D1', blocked), '#SPILL!');
    assert.equal(evaluateCell('D2', blocked), 'blocker');

    // Removing blocker resolves spill cleanly
    const unblocked = c({
      A1: 'C', A2: 'A', A3: 'B',
      D1: '=SORT(A1:A3)',
    });
    assert.equal(evaluateCell('D1', unblocked), 'A');
    assert.equal(evaluateCell('D2', unblocked), 'B');
    assert.equal(evaluateCell('D3', unblocked), 'C');

    // Circular spill detection
    const circ = c({
      D1: '=SORT(D1:D3)',
    });
    assert.equal(evaluateCell('D1', circ), '#CIRCULAR!');
  });
});
