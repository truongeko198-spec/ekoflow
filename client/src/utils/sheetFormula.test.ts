import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetCell } from '../types.ts';
import {
  COLS,
  COLS_COUNT,
  ROWS,
  colIndexToLetter,
  colLetterToIndex,
  deleteColAt,
  deleteRowAt,
  evaluateCell,
  expandRange,
  formatCellDisplay,
  insertColAt,
  insertRowAt,
  isFormulaError,
  parseCellRef,
  parseCellRefWithLocks,
  parseLocalizedNumber,
  shiftFormulaRefs,
} from './sheetFormula.ts';

function c(values: Record<string, string>): Record<string, SheetCell> {
  const out: Record<string, SheetCell> = {};
  for (const [k, v] of Object.entries(values)) {
    out[k] = { v };
  }
  return out;
}

describe('sheetFormula — 1. Tokenizer, Pratt Precedence & Basic Arithmetic', () => {
  it('01. Respects *, / higher precedence than +, -', () => {
    const cells = c({ A1: '=2+3*4', A2: '=(2+3)*4', A3: '=20-12/3' });
    assert.equal(evaluateCell('A1', cells), 14);
    assert.equal(evaluateCell('A2', cells), 20);
    assert.equal(evaluateCell('A3', cells), 16);
  });

  it('02. Right-associative power operator ^ and unary minus', () => {
    const cells = c({ A1: '=2^3^2', A2: '=-5+12', A3: '=-(3+2)*2' });
    assert.equal(evaluateCell('A1', cells), 512);
    assert.equal(evaluateCell('A2', cells), 7);
    assert.equal(evaluateCell('A3', cells), -10);
  });

  it('03. Percentage postfix operator % in formulas', () => {
    const cells = c({ A1: '=200*15%', A2: '=50%+25%' });
    assert.equal(evaluateCell('A1', cells), 30);
    assert.equal(evaluateCell('A2', cells), 0.75);
  });

  it('04. String concatenation operator & with strings, numbers, and quotes', () => {
    const cells = c({ A1: 'Eko', A2: '2026', A3: '=A1 & "-" & A2', A4: '="He said ""OK"""' });
    assert.equal(evaluateCell('A3', cells), 'Eko-2026');
    assert.equal(evaluateCell('A4', cells), 'He said "OK"');
  });

  it('05. Comparison operators =, <>, !=, <, <=, >, >=', () => {
    const cells = c({
      A1: '=5=5',
      A2: '=5<>6',
      A3: '=10>20',
      A4: '=10<=10',
      A5: '="abc"="ABC"',
    });
    assert.equal(evaluateCell('A1', cells), 'TRUE');
    assert.equal(evaluateCell('A2', cells), 'TRUE');
    assert.equal(evaluateCell('A3', cells), 'FALSE');
    assert.equal(evaluateCell('A4', cells), 'TRUE');
    assert.equal(evaluateCell('A5', cells), 'TRUE');
  });

  it('06. Deeply nested parens and mixed unary + binary operators', () => {
    const cells = c({ A1: '=(((1+2)*3)-4)/5 + +2' });
    assert.equal(evaluateCell('A1', cells), 3);
  });
});

describe('sheetFormula — 2. Nested Function Calls', () => {
  it('07. 3-level nested IF', () => {
    const cells = c({
      A1: '85',
      B1: '=IF(A1>=90,"A",IF(A1>=80,"B",IF(A1>=65,"C","D")))',
    });
    assert.equal(evaluateCell('B1', cells), 'B');
  });

  it('08. IFERROR wrapping nested VLOOKUP and fallback calculation', () => {
    const cells = c({
      A1: 'SP99',
      A2: 'SP01',
      B2: '100',
      C1: '=IFERROR(VLOOKUP(A1,A2:B2,2,FALSE), IF(B2>50, B2*2, 0))',
    });
    assert.equal(evaluateCell('C1', cells), 200);
  });

  it('09. ROUND wrapping AVERAGE wrapping SUM formulas', () => {
    const cells = c({
      A1: '=SUM(1,2)',
      A2: '=SUM(3,4)',
      A3: '=SUM(1,1)',
      B1: '=ROUND(AVERAGE(A1:A3), 2)',
    });
    assert.equal(evaluateCell('B1', cells), 4);
  });

  it('10. UPPER(TRIM(CONCAT(...))) nested text pipeline', () => {
    const cells = c({
      A1: '  xin   chào  ',
      A2: '  ekoflow ',
      B1: '=UPPER(TRIM(CONCAT(A1," ",A2)))',
    });
    assert.equal(evaluateCell('B1', cells), 'XIN CHÀO EKOFLOW');
  });

  it('11. INDEX + MATCH nested 2D lookup', () => {
    const cells = c({
      A1: 'SKU',
      B1: 'Q1',
      C1: 'Q2',
      A2: 'KOC-A',
      B2: '120',
      C2: '150',
      A3: 'KOC-B',
      B3: '200',
      C3: '260',
      E1: '=INDEX(B2:C3, MATCH("KOC-B", A2:A3, 0), MATCH("Q2", B1:C1, 0))',
    });
    assert.equal(evaluateCell('E1', cells), 260);
  });

  it('12. SUMIF nested inside ROUNDUP and ABS', () => {
    const cells = c({
      A1: 'A',
      B1: '-10.12',
      A2: 'A',
      B2: '-5.25',
      A3: 'B',
      B3: '99',
      C1: '=ROUNDUP(ABS(SUMIF(A1:A3,"A",B1:B3)), 1)',
    });
    assert.equal(evaluateCell('C1', cells), 15.4);
  });
});

describe('sheetFormula — 3. Standard Errors, Propagation & Circular References', () => {
  it('13. Division by zero produces #DIV/0!', () => {
    const cells = c({ A1: '10', A2: '0', A3: '=A1/A2' });
    assert.equal(evaluateCell('A3', cells), '#DIV/0!');
  });

  it('14. #DIV/0! propagates through arithmetic and SUM/AVERAGE (never silent 0)', () => {
    const cells = c({
      A1: '=10/0',
      A2: '5',
      A3: '=A1+A2',
      A4: '=SUM(A1:A2)',
      A5: '=AVERAGE(A1:A2)',
      A6: '=A2*A1',
    });
    assert.equal(evaluateCell('A1', cells), '#DIV/0!');
    assert.equal(evaluateCell('A3', cells), '#DIV/0!');
    assert.equal(evaluateCell('A4', cells), '#DIV/0!');
    assert.equal(evaluateCell('A5', cells), '#DIV/0!');
    assert.equal(evaluateCell('A6', cells), '#DIV/0!');
  });

  it('15. Unknown function returns #NAME? and propagates', () => {
    const cells = c({ A1: '=FOOBAR(1,2)', A2: '=A1+10' });
    assert.equal(evaluateCell('A1', cells), '#NAME?');
    assert.equal(evaluateCell('A2', cells), '#NAME?');
  });

  it('16. Out-of-bounds cell reference or invalid sheet produces #REF!', () => {
    const cells = c({
      A1: '=ZZZ99999',
      A2: '=UnknownSheet!B2',
      A3: '=A2+1',
    });
    assert.equal(evaluateCell('A1', cells), '#REF!');
    assert.equal(evaluateCell('A2', cells), '#REF!');
    assert.equal(evaluateCell('A3', cells), '#REF!');
  });

  it('17. Text in arithmetic expression produces #VALUE! and propagates', () => {
    const cells = c({
      A1: 'abc',
      A2: '=A1+5',
      A3: '=SUM("notanumber", 1)',
      A4: '=LEFT("abc", -2)',
    });
    assert.equal(evaluateCell('A2', cells), '#VALUE!');
    assert.equal(evaluateCell('A3', cells), '#VALUE!');
    assert.equal(evaluateCell('A4', cells), '#VALUE!');
  });

  it('18. VLOOKUP / XLOOKUP / MATCH not found produces #N/A and propagates', () => {
    const cells = c({
      A1: 'k1',
      B1: '10',
      C1: '=VLOOKUP("missing",A1:B1,2,FALSE)',
      C2: '=C1+1',
      C3: '=XLOOKUP("missing",A1:A1,B1:B1)',
      C4: '=MATCH("missing",A1:A1,0)',
    });
    assert.equal(evaluateCell('C1', cells), '#N/A');
    assert.equal(evaluateCell('C2', cells), '#N/A');
    assert.equal(evaluateCell('C3', cells), '#N/A');
    assert.equal(evaluateCell('C4', cells), '#N/A');
  });

  it('19. IFERROR catches #DIV/0!, #REF!, #NAME?, #VALUE!, #N/A, #CIRCULAR!', () => {
    const cells = c({
      A1: '=IFERROR(1/0, "div")',
      A2: '=IFERROR(NoSheet!A1, "ref")',
      A3: '=IFERROR(NOFUNC(1), "name")',
      A4: '=IFERROR("x"+1, "val")',
      A5: '=IFERROR(MATCH("z",A1:A1,0), "na")',
      B1: '=B1',
      A6: '=IFERROR(B1, "circ")',
    });
    assert.equal(evaluateCell('A1', cells), 'div');
    assert.equal(evaluateCell('A2', cells), 'ref');
    assert.equal(evaluateCell('A3', cells), 'name');
    assert.equal(evaluateCell('A4', cells), 'val');
    assert.equal(evaluateCell('A5', cells), 'na');
    assert.equal(evaluateCell('A6', cells), 'circ');
  });

  it('20. IF short-circuits untaken branch so 1/0 in false branch does not fail', () => {
    const cells = c({ A1: '0', B1: '=IF(A1=0, 0, 100/A1)' });
    assert.equal(evaluateCell('B1', cells), 0);
  });

  it('21. Direct and indirect circular references return #CIRCULAR!', () => {
    const cells = c({
      A1: '=A1',
      B1: '=C1+1',
      C1: '=D1+1',
      D1: '=B1+1',
    });
    assert.equal(evaluateCell('A1', cells), '#CIRCULAR!');
    assert.equal(evaluateCell('B1', cells), '#CIRCULAR!');
  });

  it('22. Cross-sheet circular reference returns #CIRCULAR!', () => {
    const s1 = c({ A1: '=Sheet2!A1+1' });
    const s2 = c({ A1: '=Sheet1!A1+1' });
    const res = evaluateCell('A1', s1, {
      currentSheetName: 'Sheet1',
      sheetsByName: { Sheet1: s1, Sheet2: s2 },
    });
    assert.equal(res, '#CIRCULAR!');
  });

  it('23. AVERAGE on all-empty range returns #DIV/0! and isFormulaError detects standard errors', () => {
    const cells = c({ B1: '=AVERAGE(A1:A5)' });
    const val = evaluateCell('B1', cells);
    assert.equal(val, '#DIV/0!');
    assert.equal(isFormulaError(val), true);
    assert.equal(isFormulaError('ok'), false);
  });
});

describe('sheetFormula — 4. VN & US Locale Parsing and Formatting', () => {
  it('24. parseLocalizedNumber parses VN decimals & grouped thousands cleanly', () => {
    assert.equal(parseLocalizedNumber('1,5', 'vi'), 1.5);
    assert.equal(parseLocalizedNumber('1.234,56', 'vi'), 1234.56);
    assert.equal(parseLocalizedNumber('1.234.567', 'vi'), 1234567);
    assert.equal(parseLocalizedNumber('6500000', 'vi'), 6500000);
    assert.equal(parseLocalizedNumber('15%', 'vi'), 0.15);
  });

  it('25. parseLocalizedNumber parses US decimals & grouped thousands cleanly', () => {
    assert.equal(parseLocalizedNumber('1,234.56', 'en'), 1234.56);
    assert.equal(parseLocalizedNumber('1.5', 'en'), 1.5);
  });

  it('26. Cell values in VN locale (1,5 + 1.234,56) compute accurately', () => {
    const cells = c({ A1: '1,5', A2: '1.234,56', A3: '=A1+A2', A4: '=SUM(A1:A2)' });
    assert.equal(evaluateCell('A3', cells, { locale: 'vi' }), 1236.06);
    assert.equal(evaluateCell('A4', cells, { locale: 'vi' }), 1236.06);
  });

  it('27. VN formula syntax with decimal comma outside parens and ; arg separator', () => {
    const cells = c({
      A1: '=1,5+2,5',
      A2: '=ROUND(10/3; 2)',
      A3: '=SUM(1,5; 2,5; 10)',
    });
    assert.equal(evaluateCell('A1', cells, { locale: 'vi' }), 4);
    assert.equal(evaluateCell('A2', cells, { locale: 'vi' }), 3.33);
    assert.equal(evaluateCell('A3', cells, { locale: 'vi' }), 14);
  });

  it('28. Standard comma-separated formula calls still work in VN locale', () => {
    const cells = c({ A1: '=ROUND(10/3, 2)', A2: '=IF(10>5, 1, 2)' });
    assert.equal(evaluateCell('A1', cells, { locale: 'vi' }), 3.33);
    assert.equal(evaluateCell('A2', cells, { locale: 'vi' }), 1);
  });

  it('29. formatCellDisplay renders VN vs EN formatting properly', () => {
    assert.equal(formatCellDisplay(1234.5, 'number', 'vi'), '1.234,5');
    assert.equal(formatCellDisplay(1234.5, 'number', 'en'), '1,234.5');
    assert.equal(formatCellDisplay(150000, 'vnd', 'vi'), '150.000₫');
    assert.equal(formatCellDisplay('#DIV/0!', 'vnd', 'vi'), '#DIV/0!');
  });
});

describe('sheetFormula — 5. Logic & Conditional Aggregate Functions', () => {
  it('30. AND / OR / NOT logic combinations', () => {
    const cells = c({
      A1: '10',
      A2: '20',
      B1: '=AND(A1>5, A2<30)',
      B2: '=OR(A1>100, A2=20)',
      B3: '=NOT(A1=10)',
    });
    assert.equal(evaluateCell('B1', cells), 'TRUE');
    assert.equal(evaluateCell('B2', cells), 'TRUE');
    assert.equal(evaluateCell('B3', cells), 'FALSE');
  });

  it('31. MIN / MAX / COUNT / COUNTA ignore headers appropriately', () => {
    const cells = c({
      A1: 'Doanh thu',
      A2: '100',
      A3: '250',
      A4: '',
      A5: '50',
      B1: '=MIN(A1:A5)',
      B2: '=MAX(A1:A5)',
      B3: '=COUNT(A1:A5)',
      B4: '=COUNTA(A1:A5)',
    });
    assert.equal(evaluateCell('B1', cells), 50);
    assert.equal(evaluateCell('B2', cells), 250);
    assert.equal(evaluateCell('B3', cells), 3);
    assert.equal(evaluateCell('B4', cells), 4);
  });

  it('32. SUMIF with exact, wildcard, and comparison operators', () => {
    const cells = c({
      A1: 'HN-A',
      B1: '10',
      A2: 'HN-B',
      B2: '20',
      A3: 'SG-A',
      B3: '30',
      C1: '=SUMIF(A1:A3, "HN*", B1:B3)',
      C2: '=SUMIF(B1:B3, ">=20")',
    });
    assert.equal(evaluateCell('C1', cells), 30);
    assert.equal(evaluateCell('C2', cells), 50);
  });

  it('33. SUMIFS multi-criteria sum', () => {
    const cells = c({
      A1: 'MKT',
      B1: 'Đạt',
      C1: '100',
      A2: 'MKT',
      B2: 'Chưa',
      C2: '200',
      A3: 'OPS',
      B3: 'Đạt',
      C3: '300',
      A4: 'MKT',
      B4: 'Đạt',
      C4: '150',
      D1: '=SUMIFS(C1:C4, A1:A4, "MKT", B1:B4, "Đạt")',
    });
    assert.equal(evaluateCell('D1', cells), 250);
  });

  it('34. COUNTIF & COUNTIFS', () => {
    const cells = c({
      A1: 'MKT',
      B1: '80',
      A2: 'MKT',
      B2: '40',
      A3: 'DEV',
      B3: '90',
      C1: '=COUNTIF(B1:B3, ">=80")',
      C2: '=COUNTIFS(A1:A3, "MKT", B1:B3, ">=50")',
    });
    assert.equal(evaluateCell('C1', cells), 2);
    assert.equal(evaluateCell('C2', cells), 1);
  });

  it('35. AVERAGEIF computes average matching condition and #DIV/0! when none match', () => {
    const cells = c({
      A1: 'A',
      B1: '10',
      A2: 'A',
      B2: '30',
      A3: 'B',
      B3: '99',
      C1: '=AVERAGEIF(A1:A3, "A", B1:B3)',
      C2: '=AVERAGEIF(A1:A3, "Z", B1:B3)',
    });
    assert.equal(evaluateCell('C1', cells), 20);
    assert.equal(evaluateCell('C2', cells), '#DIV/0!');
  });

  it('36. SUMPRODUCT multiplies paired vectors and guards mismatched dimensions', () => {
    const cells = c({
      A1: '2',
      A2: '3',
      A3: '4',
      B1: '10',
      B2: '20',
      B3: '30',
      C1: '=SUMPRODUCT(A1:A3, B1:B3)',
      C2: '=SUMPRODUCT(A1:A2, B1:B3)',
    });
    assert.equal(evaluateCell('C1', cells), 20 + 60 + 120);
    assert.equal(evaluateCell('C2', cells), '#VALUE!');
  });
});

describe('sheetFormula — 6. Lookup Functions (VLOOKUP, XLOOKUP, INDEX, MATCH)', () => {
  it('37. VLOOKUP exact (default 3 args), approximate sorted (TRUE), and #REF! col overflow', () => {
    const cells = c({
      A1: '0',
      B1: 'Thấp',
      A2: '50',
      B2: 'Trung bình',
      A3: '80',
      B3: 'Cao',
      D1: '=VLOOKUP(50, A1:B3, 2)',
      D2: '=VLOOKUP(70, A1:B3, 2, TRUE)',
      D3: '=VLOOKUP(50, A1:B3, 5)',
    });
    assert.equal(evaluateCell('D1', cells), 'Trung bình');
    assert.equal(evaluateCell('D2', cells), 'Trung bình');
    assert.equal(evaluateCell('D3', cells), '#REF!');
  });

  it('38. XLOOKUP supports exact, ifNotFound fallback, and reverse searchMode=-1', () => {
    const cells = c({
      A1: 'SP1',
      B1: '100',
      A2: 'SP2',
      B2: '200',
      A3: 'SP1',
      B3: '350',
      C1: '=XLOOKUP("SP2", A1:A3, B1:B3)',
      C2: '=XLOOKUP("NOPE", A1:A3, B1:B3, "Không thấy")',
      C3: '=XLOOKUP("SP1", A1:A3, B1:B3, 0, 0, -1)',
      C4: '=XLOOKUP(250, B1:B3, A1:A3, "", -1)',
    });
    assert.equal(evaluateCell('C1', cells), 200);
    assert.equal(evaluateCell('C2', cells), 'Không thấy');
    assert.equal(evaluateCell('C3', cells), 350);
    assert.equal(evaluateCell('C4', cells), 'SP2');
  });

  it('39. INDEX supports 2D matrix, 1D column/row, and out-of-range #REF!', () => {
    const cells = c({
      A1: '11',
      B1: '12',
      A2: '21',
      B2: '22',
      C1: '=INDEX(A1:B2, 2, 1)',
      C2: '=INDEX(A1:B1, 2)',
      C3: '=INDEX(A1:A2, 2)',
      C4: '=INDEX(A1:B2, 5, 1)',
    });
    assert.equal(evaluateCell('C1', cells), 21);
    assert.equal(evaluateCell('C2', cells), 12);
    assert.equal(evaluateCell('C3', cells), 21);
    assert.equal(evaluateCell('C4', cells), '#REF!');
  });

  it('40. MATCH exact (0), ascending (1), and descending (-1)', () => {
    const cells = c({
      A1: '10',
      A2: '20',
      A3: '30',
      B1: '100',
      B2: '50',
      B3: '10',
      C1: '=MATCH(20, A1:A3, 0)',
      C2: '=MATCH(25, A1:A3, 1)',
      C3: '=MATCH(60, B1:B3, -1)',
    });
    assert.equal(evaluateCell('C1', cells), 2);
    assert.equal(evaluateCell('C2', cells), 2);
    assert.equal(evaluateCell('C3', cells), 1);
  });
});

describe('sheetFormula — 7. Math & Text Functions', () => {
  it('41. ROUND, ROUNDUP, ROUNDDOWN, ABS on positive and negative numbers', () => {
    const cells = c({
      A1: '=ROUND(3.14159, 2)',
      A2: '=ROUNDUP(3.141, 2)',
      A3: '=ROUNDDOWN(3.149, 2)',
      A4: '=ROUNDUP(-3.141, 1)',
      A5: '=ABS(-42.5)',
    });
    assert.equal(evaluateCell('A1', cells), 3.14);
    assert.equal(evaluateCell('A2', cells), 3.15);
    assert.equal(evaluateCell('A3', cells), 3.14);
    assert.equal(evaluateCell('A4', cells), -3.2);
    assert.equal(evaluateCell('A5', cells), 42.5);
  });

  it('42. CONCAT and TEXTJOIN (ignoreEmpty TRUE vs FALSE)', () => {
    const cells = c({
      A1: 'Hà',
      A2: '',
      A3: 'Nội',
      B1: '=CONCAT(A1, "-", A3)',
      B2: '=TEXTJOIN(", ", TRUE, A1:A3)',
      B3: '=TEXTJOIN(", ", FALSE, A1:A3)',
    });
    assert.equal(evaluateCell('B1', cells), 'Hà-Nội');
    assert.equal(evaluateCell('B2', cells), 'Hà, Nội');
    assert.equal(evaluateCell('B3', cells), 'Hà, , Nội');
  });

  it('43. LEFT, RIGHT, MID, LEN, TRIM, UPPER, LOWER', () => {
    const cells = c({
      A1: 'EkoFlow-VN',
      B1: '=LEFT(A1, 3)',
      B2: '=RIGHT(A1, 2)',
      B3: '=MID(A1, 4, 4)',
      B4: '=LEN(A1)',
      B5: '=TRIM("  a   b  ")',
      B6: '=LOWER("ABC")',
      B7: '=UPPER("abc")',
    });
    assert.equal(evaluateCell('B1', cells), 'Eko');
    assert.equal(evaluateCell('B2', cells), 'VN');
    assert.equal(evaluateCell('B3', cells), 'Flow');
    assert.equal(evaluateCell('B4', cells), 10);
    assert.equal(evaluateCell('B5', cells), 'a b');
    assert.equal(evaluateCell('B6', cells), 'abc');
    assert.equal(evaluateCell('B7', cells), 'ABC');
  });
});

describe('sheetFormula — 8. Date Functions & Asia/Ho_Chi_Minh Timezone', () => {
  it('44. TODAY() and NOW() use VN timezone (UTC+7), rolling date past 17:00 UTC', () => {
    // 2026-05-01T18:30:00Z == 2026-05-02 01:30 in Vietnam (UTC+7)
    const vnAfterMidnight = new Date('2026-05-01T18:30:00.000Z');
    const cells = c({ A1: '=TODAY()', A2: '=NOW()' });
    assert.equal(evaluateCell('A1', cells, { now: vnAfterMidnight }), '2026-05-02');
    assert.equal(evaluateCell('A2', cells, { now: vnAfterMidnight }), '2026-05-02 01:30');
  });

  it('45. DATE, YEAR, MONTH, DAY including month overflow', () => {
    const cells = c({
      A1: '=DATE(2026, 2, 15)',
      A2: '=DATE(2026, 13, 5)',
      A3: '=YEAR(A1)',
      A4: '=MONTH(A1)',
      A5: '=DAY(A1)',
      A6: '=DAY("25/12/2026")',
    });
    assert.equal(evaluateCell('A1', cells), '2026-02-15');
    assert.equal(evaluateCell('A2', cells), '2027-01-05');
    assert.equal(evaluateCell('A3', cells), 2026);
    assert.equal(evaluateCell('A4', cells), 2);
    assert.equal(evaluateCell('A5', cells), 15);
    assert.equal(evaluateCell('A6', cells, { locale: 'vi' }), 25);
  });

  it('46. DATEDIF D, M, Y, YM units', () => {
    const cells = c({
      A1: '2024-01-15',
      A2: '2026-04-20',
      B1: '=DATEDIF(A1, A2, "Y")',
      B2: '=DATEDIF(A1, A2, "M")',
      B3: '=DATEDIF(A1, A2, "YM")',
      B4: '=DATEDIF("2026-03-01", "2026-03-11", "D")',
      B5: '=DATEDIF(A2, A1, "D")',
    });
    assert.equal(evaluateCell('B1', cells), 2);
    assert.equal(evaluateCell('B2', cells), 27);
    assert.equal(evaluateCell('B3', cells), 3);
    assert.equal(evaluateCell('B4', cells), 10);
    assert.equal(evaluateCell('B5', cells), '#VALUE!');
  });

  it('47. EOMONTH handles leap year Feb 29 and negative offsets', () => {
    const cells = c({
      A1: '=EOMONTH("2024-01-10", 1)',
      A2: '=EOMONTH("2026-03-15", -1)',
      A3: '=EOMONTH("2026-05-04", 0)',
    });
    assert.equal(evaluateCell('A1', cells), '2024-02-29');
    assert.equal(evaluateCell('A2', cells), '2026-02-28');
    assert.equal(evaluateCell('A3', cells), '2026-05-31');
  });

  it('48. NETWORKDAYS excludes weekends and optional holiday range', () => {
    // 2026-05-04 (Mon) to 2026-05-10 (Sun) => 5 weekdays
    const cells = c({
      A1: '2026-05-04',
      A2: '2026-05-10',
      H1: '2026-05-06',
      H2: '2026-05-09', // Saturday (already weekend, shouldn't double-subtract)
      B1: '=NETWORKDAYS(A1, A2)',
      B2: '=NETWORKDAYS(A1, A2, H1:H2)',
    });
    assert.equal(evaluateCell('B1', cells), 5);
    assert.equal(evaluateCell('B2', cells), 4);
  });
});

describe('sheetFormula — 9. Cross-Sheet References', () => {
  it('49. Quoted and unquoted cross-sheet single cell and range references', () => {
    const main = c({
      A1: '=Sheet2!B2 + 5',
      A2: "=SUM('Doanh thu T1'!B2:B4)",
      A3: "=VLOOKUP(\"KOC1\", 'Doanh thu T1'!A2:C4, 3, FALSE)",
      A4: "=SUM('Doanh thu T1'!B2:'Doanh thu T1'!B4)",
    });
    const sheet2 = c({ B2: '15' });
    const dt = c({
      A2: 'KOC1',
      B2: '100',
      C2: 'Đạt',
      A3: 'KOC2',
      B3: '200',
      C3: 'Vượt',
      A4: 'KOC3',
      B4: '300',
      C4: 'Đạt',
    });
    const opts = {
      currentSheetName: 'Tổng hợp',
      sheetsByName: {
        'Tổng hợp': main,
        Sheet2: sheet2,
        'Doanh thu T1': dt,
      },
    };
    assert.equal(evaluateCell('A1', main, opts), 20);
    assert.equal(evaluateCell('A2', main, opts), 600);
    assert.equal(evaluateCell('A3', main, opts), 'Đạt');
    assert.equal(evaluateCell('A4', main, opts), 600);
  });

  it('50. Cross-sheet reference error propagation & missing tab #REF!', () => {
    const main = c({ A1: "='No Tab'!A1", A2: "=Sheet2!A1*2" });
    const sheet2 = c({ A1: '=10/0' });
    const opts = {
      currentSheetName: 'Main',
      sheetsByName: { Main: main, Sheet2: sheet2 },
    };
    assert.equal(evaluateCell('A1', main, opts), '#REF!');
    assert.equal(evaluateCell('A2', main, opts), '#DIV/0!');
  });
});

describe('sheetFormula — 10. 200x5000 Grid Addressing & Structural Shifts', () => {
  it('51. Supports 200 columns (A..GR) and 5000 rows', () => {
    assert.equal(COLS_COUNT, 200);
    assert.equal(ROWS, 5000);
    assert.equal(COLS.length, 200);
    assert.equal(colIndexToLetter(0), 'A');
    assert.equal(colIndexToLetter(25), 'Z');
    assert.equal(colIndexToLetter(26), 'AA');
    assert.equal(colIndexToLetter(199), 'GR');
    assert.equal(colLetterToIndex('AA'), 26);
    assert.equal(colLetterToIndex('GR'), 199);
    assert.deepEqual(parseCellRef('$GR$5000'), { col: 199, row: 5000 });
    assert.equal(parseCellRef('GS5000'), null);
    assert.equal(parseCellRef('A5001'), null);
  });

  it('52. Evaluates formulas in AA100..GR5000 and expands large ranges', () => {
    const cells = c({
      AA4998: '10',
      AA4999: '20',
      GR5000: '=SUM(AA4998:AA4999)',
    });
    assert.equal(evaluateCell('GR5000', cells), 30);
    assert.equal(expandRange('AA1', 'AC3').length, 9);
  });

  it('53. shiftFormulaRefs / insertColAt / deleteColAt / insertRowAt handle AA+ and preserve cross-sheet refs', () => {
    assert.equal(shiftFormulaRefs('=AA10+$AB$2', 1, 5), '=AB15+$AB$2');
    assert.equal(shiftFormulaRefs("=A1+'Sheet2'!B2", 1, 1), "=B2+'Sheet2'!B2");
    assert.equal(shiftFormulaRefs('=GR1', 1, 0), '=#REF!');
    assert.equal(shiftFormulaRefs('=A5000', 0, 1), '=#REF!');

    const base = c({ Z1: '7', AA1: '=Z1*2' });
    const ins = insertColAt(base, 26); // insert at AA
    assert.equal(ins.AB1?.v, '=Z1*2');

    const insRow = insertRowAt(c({ A10: '5', B10: '=A10*3' }), 10);
    assert.equal(insRow.B11?.v, '=A11*3');

    const delCol = deleteColAt(c({ A1: '1', B1: '2', C1: '=B1+5' }), 1);
    assert.equal(delCol.B1?.v, '=#REF!+5');
    assert.equal(evaluateCell('B1', delCol), '#REF!');

    const delRow = deleteRowAt(c({ A1: '1', A2: '2', A3: '=A2+1' }), 2);
    assert.equal(delRow.A2?.v, '=#REF!+1');
    assert.equal(evaluateCell('A2', delRow), '#REF!');

    const lock = parseCellRefWithLocks('$AA$120');
    assert.deepEqual(lock, { col: 26, row: 120, colAbs: true, rowAbs: true });
  });
});

describe('sheetFormula — 11. Backward Compatibility with Seeded & Legacy Formulas', () => {
  it('54. Seeded sheet-koc-q4 formulas yield exact expected numbers & Vietnamese status', () => {
    const cells = c({
      B2: '4',
      C2: '6500000',
      D2: '2',
      E2: '=C2*D2',
      F2: '=IF(D2>0,"Đang chạy","Nháp")',
      G2: '=C2/B2',
      B3: '6',
      C3: '4200000',
      D3: '3',
      E3: '=C3*D3',
      B4: '3',
      C4: '8000000',
      D4: '1',
      E4: '=C4*D4',
      B5: '5',
      C5: '5500000',
      D5: '2',
      E5: '=C5*D5',
      C6: '=SUM(C2:C5)',
      E6: '=SUM(E2:E5)',
      F6: '=IF(E6<=45000000,"Đạt ngân sách","Vượt ngân sách")',
      E7: '=AVERAGE(E2:E5)',
    });
    assert.equal(evaluateCell('E2', cells), 13000000);
    assert.equal(evaluateCell('F2', cells), 'Đang chạy');
    assert.equal(evaluateCell('G2', cells), 1625000);
    assert.equal(evaluateCell('C6', cells), 24200000);
    assert.equal(evaluateCell('E6', cells), 44600000);
    assert.equal(evaluateCell('F6', cells), 'Đạt ngân sách');
    assert.equal(evaluateCell('E7', cells), 11150000);
  });

  it('55. Empty cells coerce cleanly in simple formulas, boolean literals work', () => {
    const cells = c({ A1: '=B1+10', A2: '=TRUE', A3: '=IF(A2, 1, 2)' });
    assert.equal(evaluateCell('A1', cells), 10);
    assert.equal(evaluateCell('A2', cells), 'TRUE');
    assert.equal(evaluateCell('A3', cells), 1);
  });

  it('56. Plain negative and floating-point literals parse in both locales', () => {
    const cells = c({ A1: '-12.5', A2: '=A1*2' });
    assert.equal(evaluateCell('A2', cells, { locale: 'vi' }), -25);
    assert.equal(evaluateCell('A2', cells, { locale: 'en' }), -25);
  });
});

describe('sheetFormula — 12. Additional Edge Cases & Function Coverage (57..66)', () => {
  it('57. SUM ignores text headers inside ranges while flagging invalid literal string args', () => {
    const cells = c({ A1: 'Tổng quan', A2: '15', A3: '25', B1: '=SUM(A1:A3)', B2: '=SUM("bad", 1)' });
    assert.equal(evaluateCell('B1', cells), 40);
    assert.equal(evaluateCell('B2', cells), '#VALUE!');
  });

  it('58. IFERROR with 1 arg returns empty string on error and value when valid', () => {
    const cells = c({ A1: '=IFERROR(1/0)', A2: '=IFERROR(10/2, 99)' });
    assert.equal(evaluateCell('A1', cells), '');
    assert.equal(evaluateCell('A2', cells), 5);
  });

  it('59. COUNTIFS handles inequality <>0 and wildcard pattern matching', () => {
    const cells = c({
      A1: 'KOC-HN',
      B1: '10',
      A2: 'KOC-SG',
      B2: '0',
      A3: 'KOC-DN',
      B3: '5',
      C1: '=COUNTIFS(A1:A3, "KOC-*", B1:B3, "<>0")',
    });
    assert.equal(evaluateCell('C1', cells), 2);
  });

  it('60. DATEDIF MD and YD units calculate remainder days accurately', () => {
    const cells = c({
      A1: '=DATEDIF("2025-01-20", "2025-03-05", "MD")',
      A2: '=DATEDIF("2025-01-10", "2026-01-25", "YD")',
    });
    assert.equal(evaluateCell('A1', cells), 13);
    assert.equal(evaluateCell('A2', cells), 15);
  });

  it('61. NETWORKDAYS returns negative count when start_date > end_date', () => {
    const cells = c({ A1: '=NETWORKDAYS("2026-05-08", "2026-05-04")' });
    assert.equal(evaluateCell('A1', cells), -5);
  });

  it('62. Cross-sheet lookup works case-insensitively on sheet names', () => {
    const main = c({ A1: '=SUM(revenue!A1:A2)' });
    const rev = c({ A1: '100', A2: '250' });
    assert.equal(evaluateCell('A1', main, { currentSheetName: 'Main', sheetsByName: { Main: main, Revenue: rev } }), 350);
  });

  it('63. XLOOKUP matchMode=2 supports wildcard search (*)', () => {
    const cells = c({
      A1: 'Eko-Pro-2026',
      B1: '999',
      A2: 'Eko-Lite',
      B2: '100',
      C1: '=XLOOKUP("*Pro*", A1:A2, B1:B2, "none", 2)',
    });
    assert.equal(evaluateCell('C1', cells), 999);
  });

  it('64. ROUND, ROUNDUP, ROUNDDOWN support negative digits (tens/hundreds)', () => {
    const cells = c({
      A1: '=ROUND(1234, -2)',
      A2: '=ROUNDUP(1210, -2)',
      A3: '=ROUNDDOWN(1290, -2)',
    });
    assert.equal(evaluateCell('A1', cells), 1200);
    assert.equal(evaluateCell('A2', cells), 1300);
    assert.equal(evaluateCell('A3', cells), 1200);
  });

  it('65. MID past end and RIGHT(..., 0) handle boundaries without errors', () => {
    const cells = c({
      A1: '=MID("Eko", 10, 5)',
      A2: '=RIGHT("Eko", 0)',
    });
    assert.equal(evaluateCell('A1', cells), '');
    assert.equal(evaluateCell('A2', cells), '');
  });

  it('66. TODAY() & NOW() honor exact 17:00 UTC midnight rollover for UTC+7 VN time', () => {
    const beforeVnMidnight = new Date('2026-06-10T16:59:59.000Z'); // 23:59:59 VN
    const atVnMidnight = new Date('2026-06-10T17:00:00.000Z'); // 00:00:00 (+1 day) VN
    const cells = c({ A1: '=TODAY()', A2: '=NOW()' });
    assert.equal(evaluateCell('A1', cells, { now: beforeVnMidnight }), '2026-06-10');
    assert.equal(evaluateCell('A2', cells, { now: beforeVnMidnight }), '2026-06-10 23:59');
    assert.equal(evaluateCell('A1', cells, { now: atVnMidnight }), '2026-06-11');
    assert.equal(evaluateCell('A2', cells, { now: atVnMidnight }), '2026-06-11 00:00');
  });
});
