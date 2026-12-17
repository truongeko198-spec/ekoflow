import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetCell } from '../types.ts';
import { evaluateCell } from './sheetFormula.ts';

function c(values: Record<string, string>): Record<string, SheetCell> {
  const out: Record<string, SheetCell> = {};
  for (const [k, v] of Object.entries(values)) out[k] = { v };
  return out;
}

function near(actual: unknown, expected: number, eps = 1e-6) {
  assert.equal(typeof actual, 'number', `expected a number, got ${String(actual)}`);
  assert.ok(Math.abs((actual as number) - expected) < eps, `${actual} is not close to ${expected}`);
}

describe('sheetFormula — 13. Logic and information functions', () => {
  it('IFS, SWITCH and IFNA pick the right branch', () => {
    const cells = c({
      A1: '75',
      B1: '=IFS(A1>=90,"Giỏi",A1>=70,"Khá",TRUE,"TB")',
      B2: '=IFS(A1>100,"x")',
      B3: '=SWITCH(2,1,"Một",2,"Hai","Khác")',
      B4: '=SWITCH(9,1,"Một",2,"Hai","Khác")',
      B5: '=SWITCH(9,1,"Một")',
      B6: '=IFNA(VLOOKUP("z",A1:A1,1,FALSE),"không có")',
    });
    assert.equal(evaluateCell('B1', cells), 'Khá');
    assert.equal(evaluateCell('B2', cells), '#N/A');
    assert.equal(evaluateCell('B3', cells), 'Hai');
    assert.equal(evaluateCell('B4', cells), 'Khác');
    assert.equal(evaluateCell('B5', cells), '#N/A');
    assert.equal(evaluateCell('B6', cells), 'không có');
  });

  it('IS functions report blanks, numbers, text and errors', () => {
    const cells = c({
      A2: '12',
      A3: 'chữ',
      A4: '=1/0',
      B1: '=ISBLANK(A1)',
      B2: '=ISNUMBER(A2)',
      B3: '=ISTEXT(A3)',
      B4: '=ISERROR(A4)',
      B5: '=ISNA(A4)',
      B6: '=ISNUMBER(A3)',
    });
    assert.equal(evaluateCell('B1', cells), 'TRUE');
    assert.equal(evaluateCell('B2', cells), 'TRUE');
    assert.equal(evaluateCell('B3', cells), 'TRUE');
    assert.equal(evaluateCell('B4', cells), 'TRUE');
    assert.equal(evaluateCell('B5', cells), 'FALSE');
    assert.equal(evaluateCell('B6', cells), 'FALSE');
  });
});

describe('sheetFormula — 14. Math functions', () => {
  it('INT, MOD, POWER, SQRT, SIGN, PRODUCT', () => {
    const cells = c({
      A1: '=INT(-3.5)',
      A2: '=MOD(-7,3)',
      A3: '=MOD(5,0)',
      A4: '=POWER(2,10)',
      A5: '=SQRT(-4)',
      A6: '=SIGN(-12)',
      A7: '=PRODUCT(2,3,4)',
      A8: '=SQRT(16)',
    });
    assert.equal(evaluateCell('A1', cells), -4);
    assert.equal(evaluateCell('A2', cells), 2);
    assert.equal(evaluateCell('A3', cells), '#DIV/0!');
    assert.equal(evaluateCell('A4', cells), 1024);
    assert.equal(evaluateCell('A5', cells), '#NUM!');
    assert.equal(evaluateCell('A6', cells), -1);
    assert.equal(evaluateCell('A7', cells), 24);
    assert.equal(evaluateCell('A8', cells), 4);
  });

  it('CEILING, FLOOR, LN, LOG, LOG10, EXP, PI', () => {
    const cells = c({
      A1: '=CEILING(1234,1000)',
      A2: '=FLOOR(1299,100)',
      A3: '=LOG(8,2)',
      A4: '=LOG10(1000)',
      A5: '=LN(EXP(2))',
      A6: '=LN(0)',
      A7: '=ROUND(PI(),4)',
    });
    assert.equal(evaluateCell('A1', cells), 2000);
    assert.equal(evaluateCell('A2', cells), 1200);
    near(evaluateCell('A3', cells), 3);
    near(evaluateCell('A4', cells), 3);
    near(evaluateCell('A5', cells), 2);
    assert.equal(evaluateCell('A6', cells), '#NUM!');
    assert.equal(evaluateCell('A7', cells), 3.1416);
  });
});

describe('sheetFormula — 15. Statistics functions', () => {
  const data = c({ A1: '2', A2: '4', A3: '4', A4: '4', A5: '5', A6: '5', A7: '7', A8: '9' });
  it('MEDIAN, STDEV, STDEV.P, VAR, MODE', () => {
    const cells = { ...data, ...c({ B1: '=MEDIAN(A1:A8)', B2: '=STDEV.P(A1:A8)', B3: '=STDEV(A1:A8)', B4: '=VAR.P(A1:A8)', B5: '=MODE(A1:A8)' }) };
    assert.equal(evaluateCell('B1', cells), 4.5);
    near(evaluateCell('B2', cells), 2);
    near(evaluateCell('B3', cells), 2.1380899352993947);
    near(evaluateCell('B4', cells), 4);
    assert.equal(evaluateCell('B5', cells), 4);
  });

  it('LARGE, SMALL, RANK, COUNTBLANK', () => {
    const cells = {
      ...data,
      ...c({ B1: '=LARGE(A1:A8,2)', B2: '=SMALL(A1:A8,1)', B3: '=RANK(7,A1:A8)', B4: '=RANK(2,A1:A8,1)', B5: '=LARGE(A1:A8,20)', B6: '=COUNTBLANK(A1:A10)' }),
    };
    assert.equal(evaluateCell('B1', cells), 7);
    assert.equal(evaluateCell('B2', cells), 2);
    assert.equal(evaluateCell('B3', cells), 2);
    assert.equal(evaluateCell('B4', cells), 1);
    assert.equal(evaluateCell('B5', cells), '#NUM!');
    assert.equal(evaluateCell('B6', cells), 2);
  });

  it('AVERAGEIFS, MAXIFS, MINIFS use several conditions', () => {
    const cells = c({
      A1: 'HN', B1: 'KOC', C1: '100',
      A2: 'HN', B2: 'KOL', C2: '300',
      A3: 'HCM', B3: 'KOC', C3: '200',
      A4: 'HN', B4: 'KOC', C4: '500',
      D1: '=AVERAGEIFS(C1:C4,A1:A4,"HN",B1:B4,"KOC")',
      D2: '=MAXIFS(C1:C4,A1:A4,"HN")',
      D3: '=MINIFS(C1:C4,B1:B4,"KOC",C1:C4,">150")',
      D4: '=MAXIFS(C1:C4,A1:A4,"ĐN")',
      D5: '=AVERAGEIFS(C1:C4,A1:A4,"ĐN")',
    });
    assert.equal(evaluateCell('D1', cells), 300);
    assert.equal(evaluateCell('D2', cells), 500);
    assert.equal(evaluateCell('D3', cells), 200);
    assert.equal(evaluateCell('D4', cells), 0);
    assert.equal(evaluateCell('D5', cells), '#DIV/0!');
  });
});

describe('sheetFormula — 16. Text functions', () => {
  it('TEXT formats numbers with the sheet separators and dates by pattern', () => {
    const cells = c({
      A1: '1234567.891',
      B1: '=TEXT(A1,"#,##0.00")',
      B2: '=TEXT(0.256,"0.0%")',
      B3: '=TEXT(5,"000")',
      B4: '=TEXT("2026-12-17","dd/mm/yyyy")',
      B5: '=TEXT(A1,"#,##0 ₫")',
    });
    assert.equal(evaluateCell('B1', cells), '1.234.567,89');
    assert.equal(evaluateCell('B1', cells, { locale: 'en' }), '1,234,567.89');
    assert.equal(evaluateCell('B2', cells), '25,6%');
    assert.equal(evaluateCell('B3', cells), '005');
    assert.equal(evaluateCell('B4', cells), '17/12/2026');
    assert.equal(evaluateCell('B5', cells), '1.234.568 ₫');
  });

  it('VALUE, SUBSTITUTE, FIND, SEARCH, PROPER, REPT, EXACT, REPLACE', () => {
    const cells = c({
      B1: '=VALUE("1.250.000")',
      B2: '=SUBSTITUTE("a-b-c","-","/")',
      B3: '=SUBSTITUTE("a-b-c","-","/",2)',
      B4: '=FIND("b","abcb")',
      B5: '=FIND("B","abc")',
      B6: '=SEARCH("B","abc")',
      B7: '=PROPER("nguyễn văn an")',
      B8: '=REPT("*",3)',
      B9: '=EXACT("Eko","eko")',
      B10: '=REPLACE("EkoFlow",1,3,"My")',
    });
    assert.equal(evaluateCell('B1', cells), 1250000);
    assert.equal(evaluateCell('B2', cells), 'a/b/c');
    assert.equal(evaluateCell('B3', cells), 'a-b/c');
    assert.equal(evaluateCell('B4', cells), 2);
    assert.equal(evaluateCell('B5', cells), '#VALUE!');
    assert.equal(evaluateCell('B6', cells), 2);
    assert.equal(evaluateCell('B7', cells), 'Nguyễn Văn An');
    assert.equal(evaluateCell('B8', cells), '***');
    assert.equal(evaluateCell('B9', cells), 'FALSE');
    assert.equal(evaluateCell('B10', cells), 'MyFlow');
  });
});

describe('sheetFormula — 17. Lookup, date and finance functions', () => {
  it('HLOOKUP and CHOOSE', () => {
    const cells = c({
      A1: 'T1', B1: 'T2', C1: 'T3',
      A2: '10', B2: '20', C2: '30',
      D1: '=HLOOKUP("T2",A1:C2,2,FALSE)',
      D2: '=HLOOKUP("T9",A1:C2,2,FALSE)',
      D3: '=CHOOSE(3,"a","b","c")',
    });
    assert.equal(evaluateCell('D1', cells), 20);
    assert.equal(evaluateCell('D2', cells), '#N/A');
    assert.equal(evaluateCell('D3', cells), 'c');
  });

  it('WEEKDAY, WORKDAY, EDATE, DAYS, HOUR, MINUTE', () => {
    const cells = c({
      A1: '2026-12-17',
      B1: '=WEEKDAY(A1)',
      B2: '=WEEKDAY(A1,2)',
      B3: '=WORKDAY(A1,2)',
      B4: '=EDATE("2026-01-31",1)',
      B5: '=DAYS("2026-12-25",A1)',
      B6: '=HOUR("2026-12-17 14:35")',
      B7: '=MINUTE("14:35")',
      B8: '=WORKDAY(A1,-4)',
    });
    assert.equal(evaluateCell('B1', cells), 5); // Thursday
    assert.equal(evaluateCell('B2', cells), 4);
    assert.equal(evaluateCell('B3', cells), '2026-12-21');
    assert.equal(evaluateCell('B4', cells), '2026-02-28');
    assert.equal(evaluateCell('B5', cells), 8);
    assert.equal(evaluateCell('B6', cells), 14);
    assert.equal(evaluateCell('B7', cells), 35);
    assert.equal(evaluateCell('B8', cells), '2026-12-11');
  });

  it('PMT, FV and NPV match Excel results', () => {
    const cells = c({
      B1: '=PMT(0.1/12,12,-1000000)',
      B2: '=FV(0.05,10,-100)',
      B3: '=NPV(0.1,-1000,300,400,500)',
      B4: '=PMT(0,10,1000)',
    });
    near(evaluateCell('B1', cells), 87915.88723, 1e-4);
    near(evaluateCell('B2', cells), 1257.789254, 1e-4);
    near(evaluateCell('B3', cells), -19.12437675, 1e-4);
    assert.equal(evaluateCell('B4', cells), -100);
  });

  it('Unknown names still answer #NAME?', () => {
    assert.equal(evaluateCell('A1', c({ A1: '=KHONGCO(1)' })), '#NAME?');
  });
});
