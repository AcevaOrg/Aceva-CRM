import { describe, expect, it } from 'vitest';
import type { FinancialStatementCheckView, FinancialStatementTableView, FinancialStatementView } from '@aceva/contracts';
import {
  PKR_DISPLAY,
  USD_ROUNDING_NOTE,
  convertChecks,
  convertSections,
  convertTable,
  convertView,
  displayNote,
  latestRateOnOrBefore,
  toDisplayAmount,
  usdDisplay,
} from './statement-usd';
import { lineChange, mergeCompare } from './statement-compare';
import { GOLDEN_USD, GOLDEN_WINDOWS } from './golden-fixtures';
import { allLines, goldenStatementView, lineNamed, makeView } from './statement-view.testkit';

const RATE = usdDisplay('281.00', GOLDEN_USD.rateDate);

/** An independent reference: PKR text to USD cents by integer arithmetic (half away from zero), no Decimal involved. */
function usdText(pkr: string, rate: string): string {
  const negative = pkr.startsWith('-');
  const [whole, fraction = ''] = (negative ? pkr.slice(1) : pkr).split('.');
  const pkrCents = BigInt(whole + fraction.padEnd(2, '0').slice(0, 2));
  const rateMicros = BigInt(rate.replace('.', ''));
  const numerator = pkrCents * 1_000_000n;
  let cents = numerator / rateMicros;
  if ((numerator % rateMicros) * 2n >= rateMicros) cents += 1n;
  return `${negative && cents !== 0n ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

describe('usdDisplay and the default display', () => {
  it('PKR is the default: rate 1.000000, no rate day', () => {
    expect(PKR_DISPLAY).toEqual({ currency: 'PKR', rate: '1.000000', rateDate: null });
    expect(Object.isFrozen(PKR_DISPLAY)).toBe(true);
  });

  it('keeps the rate to six decimals and states the same rate it uses', () => {
    expect(usdDisplay('281', '2026-08-31')).toEqual({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31' });
    expect(usdDisplay(280.5, '2026-07-31').rate).toBe('280.500000');
    expect(usdDisplay('278.1234567', '2026-07-10').rate).toBe('278.123457');
    // the converted figure comes from the stated (rounded) rate
    expect(toDisplayAmount('1000.00', usdDisplay('3.0000004', '2026-07-10'))).toBe('333.33');
  });

  it('refuses a rate that is not above zero, one with too many digits, and a bad rate day', () => {
    expect(() => usdDisplay('0', '2026-08-31')).toThrow(RangeError);
    expect(() => usdDisplay('0.0000001', '2026-08-31')).toThrow(RangeError);
    expect(() => usdDisplay('-281', '2026-08-31')).toThrow(RangeError);
    expect(() => usdDisplay('1234567890', '2026-08-31')).toThrow(RangeError);
    expect(() => usdDisplay('281', '31 Aug 2026')).toThrow(RangeError);
    expect(() => usdDisplay('281', '2026-08-31T00:00')).toThrow(RangeError);
  });
});

describe('latestRateOnOrBefore (design 4.12: the latest saved rate on or before `to`)', () => {
  const rates = [
    { date: '2026-07-10', rate: '278.000000' },
    { date: '2026-08-31', rate: '281.000000' },
    { date: '2026-07-31', rate: '280.500000' },
  ];

  it('picks the latest day on or before `to`, in any order of the list', () => {
    expect(latestRateOnOrBefore(rates, '2026-08-31')).toEqual({ date: '2026-08-31', rate: '281.000000' });
    expect(latestRateOnOrBefore(rates, '2026-08-30')).toEqual({ date: '2026-07-31', rate: '280.500000' });
    expect(latestRateOnOrBefore(rates, '2026-07-31')).toEqual({ date: '2026-07-31', rate: '280.500000' });
    expect(latestRateOnOrBefore(rates, '2026-07-10')).toEqual({ date: '2026-07-10', rate: '278.000000' });
  });

  it('never uses a rate dated after `to`; none gives null (the service answers 400 rate_missing)', () => {
    expect(latestRateOnOrBefore(rates, '2026-07-09')).toBeNull();
    expect(latestRateOnOrBefore([], '2026-08-31')).toBeNull();
  });

  it('writes the rate with six decimals whatever type it came in', () => {
    expect(latestRateOnOrBefore([{ date: '2026-08-31', rate: 281 }], '2026-08-31')?.rate).toBe('281.000000');
  });
});

describe('toDisplayAmount', () => {
  it('PKR returns the text untouched, even an empty heading amount', () => {
    for (const v of ['2468500.00', '-4500.00', '0.00', '', '1.5']) expect(toDisplayAmount(v, PKR_DISPLAY)).toBe(v);
  });

  it('USD at 281.00 gives round2(pkr / rate): the figures of the design', () => {
    expect(toDisplayAmount('2468500.00', RATE)).toBe(GOLDEN_USD.balanceSheet.assets); // 8784.70
    expect(toDisplayAmount('510000.00', RATE)).toBe(GOLDEN_USD.balanceSheet.liabilities); // 1814.95
    expect(toDisplayAmount('1958500.00', RATE)).toBe(GOLDEN_USD.balanceSheet.equity); // 6969.75
    expect(toDisplayAmount('', RATE)).toBe('');
    expect(toDisplayAmount('0.00', RATE)).toBe('0.00');
  });

  it('a negative amount converts to a negative amount, rounding half away from zero', () => {
    expect(toDisplayAmount('-4500.00', RATE)).toBe('-16.01');
    expect(toDisplayAmount('0.01', usdDisplay('2', '2026-08-31'))).toBe('0.01'); // 0.005 up
    expect(toDisplayAmount('-0.01', usdDisplay('2', '2026-08-31'))).toBe('-0.01'); // -0.005 away from zero
    expect(toDisplayAmount('0.01', RATE)).toBe('0.00');
    expect(toDisplayAmount('-0.01', RATE)).toBe('0.00');
  });

  it('agrees with an independent integer calculation for every golden line and total at three rates', () => {
    const views = [
      goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug),
      goldenStatementView('balance-sheet', GOLDEN_WINDOWS.july),
      goldenStatementView('income', GOLDEN_WINDOWS.julAug),
      goldenStatementView('income', GOLDEN_WINDOWS.august),
    ];
    let seen = 0;
    for (const rate of ['281.000000', '278.123457', '3.000000']) {
      const display = usdDisplay(rate, '2026-08-31');
      for (const line of views.flatMap(allLines)) {
        if (line.amount === '') continue;
        expect(toDisplayAmount(line.amount, display), `${line.label} at ${rate}`).toBe(usdText(line.amount, rate));
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThan(100);
  });
});

describe('the balance sheet at 31 Aug 2026 in USD at 281.00 (design 4.12)', () => {
  const pkr = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);
  const usd = convertView(pkr, RATE);
  const amounts = (view: FinancialStatementView) => Object.fromEntries(allLines(view).map((l) => [l.label, l.amount]));

  it('states the currency, the rate and its day', () => {
    expect(usd.currency).toBe('USD');
    expect(usd.rate).toBe(GOLDEN_USD.rate);
    expect(usd.rateDate).toBe(GOLDEN_USD.rateDate);
  });

  it('the totals are the exact converted figures: 8,784.70, 1,814.95 and 6,969.75', () => {
    const a = amounts(usd);
    expect(a['Total assets']).toBe('8784.70');
    expect(a['Total liabilities']).toBe('1814.95');
    expect(a['Total equity']).toBe('6969.75');
    expect(a['Total liabilities and equity']).toBe('8784.70');
    // 1,814.95 + 6,969.75 = 8,784.70
    expect(Number(a['Total liabilities']) + Number(a['Total equity'])).toBeCloseTo(Number(a['Total assets']), 2);
  });

  it('every line is converted on its own (hand-worked)', () => {
    const a = amounts(usd);
    expect(a['Bank: PKR current account (development)']).toBe('5676.16');
    expect(a['Bank: USD account (development)']).toBe('1000.00');
    expect(a['Accounts receivable']).toBe('533.81');
    expect(a['Computers and equipment']).toBe('1601.42');
    expect(a['Accumulated depreciation']).toBe('-26.69');
    expect(a['Income tax payable']).toBe('35.59');
    expect(a.Loans).toBe('1779.36');
    expect(a['Share capital']).toBe('4270.46');
    expect(a['Retained earnings (incl. prior-year profit)']).toBe('1423.49');
    expect(a.Dividends).toBe('-177.94');
    expect(a['Profit for the current year']).toBe('1453.74');
  });

  it('leaves codes, keys, notes, warnings and the PKR view itself unchanged', () => {
    const before = JSON.stringify(pkr);
    convertView(pkr, RATE);
    expect(JSON.stringify(pkr)).toBe(before);
    const bank = lineNamed(allLines(usd), 'Bank: USD account (development)');
    expect(bank.note).toBe('USD 1,000.00');
    expect(bank.code).toBe('1110');
    expect(usd.warnings).toEqual(pkr.warnings);
    expect(usd.type).toBe('balance-sheet');
  });
});

describe('a total comes from the exact PKR total, never from the rounded lines', () => {
  it('three lines of 100.00 at rate 3 are 33.33 each, but the total of 300.00 is 100.00, not 99.99', () => {
    const view = makeView({
      type: 'balance-sheet',
      from: '2026-07-01',
      to: '2026-07-31',
      sections: [
        {
          title: 'Assets',
          lines: [
            { key: 'a', label: 'A', depth: 0, amount: '100.00' },
            { key: 'b', label: 'B', depth: 0, amount: '100.00' },
            { key: 'c', label: 'C', depth: 0, amount: '100.00' },
            { key: 'total', label: 'Total assets', depth: 0, amount: '300.00', isTotal: true },
          ],
        },
      ],
    });
    const usd = convertView(view, usdDisplay('3', '2026-07-31'));
    expect(allLines(usd).map((l) => l.amount)).toEqual(['33.33', '33.33', '33.33', '100.00']);
  });
});

describe('the compare column uses the same rate, so the change percent is the same', () => {
  const current = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);
  const previous = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.previousOfJulAug);
  const merged: FinancialStatementView = { ...current, compare: { from: '2026-05-01', to: '2026-06-30' }, sections: mergeCompare(current.sections, previous.sections) };
  const usd = convertView(merged, RATE);

  it('converts the previous amounts too', () => {
    const total = lineNamed(allLines(usd), 'Total assets');
    expect(total.amount).toBe('8784.70');
    expect(total.compareAmount).toBe('4982.21'); // 1,400,000.00 / 281
    expect(lineNamed(allLines(usd), 'Loans').compareAmount).toBe('0.00');
  });

  it('total assets is +76.3% in both currencies, and so are the other golden lines', () => {
    for (const label of ['Total assets', 'Computers and equipment', 'Share capital', 'Profit for the current year', 'Bank: PKR current account (development)']) {
      const inPkr = lineChange(lineNamed(allLines(merged), label) as { amount: string; compareAmount: string });
      const inUsd = lineChange(lineNamed(allLines(usd), label) as { amount: string; compareAmount: string });
      expect(inUsd, label).toBe(inPkr);
    }
    expect(lineChange(lineNamed(allLines(usd), 'Total assets') as { amount: string; compareAmount: string })).toBe('+76.3%');
  });
});

describe('checks are decided in PKR and shown in USD', () => {
  const check = (pass: boolean, left: string, right: string): FinancialStatementCheckView => ({ label: 'A check', left: { label: 'Left side', amount: left }, right: { label: 'Right side', amount: right }, pass });

  it('the amounts are converted and `pass` is exactly what PKR decided', () => {
    const [passing] = convertChecks([check(true, '2468500.00', '2468500.00')], RATE);
    expect(passing).toEqual({ label: 'A check', left: { label: 'Left side', amount: '8784.70' }, right: { label: 'Right side', amount: '8784.70' }, pass: true });
  });

  it('a check that fails by PKR 0.50 still fails when both sides show the same USD figure', () => {
    const [failing] = convertChecks([check(false, '1000.00', '1000.50')], RATE);
    expect(failing.left.amount).toBe(failing.right.amount); // 3.56 and 3.56
    expect(failing.pass).toBe(false);
  });

  it('PKR returns the checks as they are', () => {
    const checks = [check(false, '1.00', '2.00')];
    expect(convertChecks(checks, PKR_DISPLAY)).toEqual(checks);
  });

  it('the checks of the golden balance sheet keep pass = true in USD', () => {
    const usd = convertView(goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug), RATE);
    expect(usd.checks).toHaveLength(1);
    expect(usd.checks[0].pass).toBe(true);
    expect(usd.checks[0].left.amount).toBe('8784.70');
  });
});

describe('PKR is the default and changes nothing', () => {
  const pkr = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);

  it('returns the figures unchanged with rate 1.000000 and no rate day', () => {
    const same = convertView(pkr, PKR_DISPLAY);
    expect(same).toEqual({ ...pkr, currency: 'PKR', rate: '1.000000', rateDate: null });
    expect(same.sections).toEqual(pkr.sections);
    expect(same.checks).toEqual(pkr.checks);
  });

  it('convertSections returns an equal copy for PKR', () => {
    expect(convertSections(pkr.sections, PKR_DISPLAY)).toEqual(pkr.sections);
  });

  it('refuses to convert a view that is already in USD (a second conversion would be a bug)', () => {
    const usd = convertView(pkr, RATE);
    expect(() => convertView(usd, RATE)).toThrow(RangeError);
  });
});

describe('report tables in USD', () => {
  const table: FinancialStatementTableView = {
    columns: [
      { key: 'name', label: 'Name' },
      { key: 'invoices', label: 'Invoices', kind: 'number' },
      { key: 'amount', label: 'Amount', kind: 'money' },
      { key: 'margin', label: 'Margin', kind: 'percent' },
      { key: 'day', label: 'Day', kind: 'date' },
    ],
    rows: [
      { id: '1', cells: { name: 'A', invoices: 1, amount: '100.00', margin: 12.5, day: '2026-07-10' } },
      { id: '2', cells: { name: 'B', invoices: 1, amount: '100.00', margin: null, day: '2026-07-11' } },
      { id: '3', cells: { name: 'C', invoices: 1, amount: null, margin: 0, day: '' } },
      { id: 'total', isTotal: true, cells: { name: 'Total', invoices: 3, amount: '200.00', margin: 6, day: '' } },
    ],
  };

  it('converts only the money columns, each cell on its own, a total row from its own exact PKR cell', () => {
    const usd = convertTable(table, usdDisplay('3', '2026-07-31'));
    expect(usd.rows.map((r) => r.cells.amount)).toEqual(['33.33', '33.33', null, '66.67']);
    expect(usd.rows[0].cells).toMatchObject({ name: 'A', invoices: 1, margin: 12.5, day: '2026-07-10' });
    expect(usd.rows[3]).toMatchObject({ isTotal: true });
    expect(usd.columns).toEqual(table.columns);
  });

  it('PKR returns an equal table', () => {
    expect(convertTable(table, PKR_DISPLAY)).toEqual(table);
  });

  it('convertView converts the table of a report with the sections and checks', () => {
    const view = makeView({ type: 'ar-aging', from: '2026-07-01', to: '2026-08-31', table });
    const usd = convertView(view, usdDisplay('3', '2026-08-31'));
    expect(usd.table?.rows[0].cells.amount).toBe('33.33');
    expect(usd.sections).toEqual([]);
    expect(view.table?.rows[0].cells.amount).toBe('100.00');
  });
});

describe('the footer note', () => {
  it('PKR has nothing to explain', () => {
    expect(displayNote(PKR_DISPLAY)).toBeNull();
  });

  it('USD states the rate and its day, and that totals can differ from their lines by a few cents', () => {
    const note = displayNote(RATE) as string;
    expect(note).toContain('281.000000 PKR per USD');
    expect(note).toContain('31 Aug 2026');
    expect(note).toContain(USD_ROUNDING_NOTE);
    expect(note).toMatch(/few cents/);
  });
});
