import { describe, expect, it } from 'vitest';
import { changePercent, type FinancialStatementLineView, type FinancialStatementSectionView } from '@aceva/contracts';
import { changeText, formatChange, lineChange, mergeCompare, monthsInRange, previousPeriod, wholeMonthSpan, type CompareSection } from './statement-compare';
import { GOLDEN_COMPARE, GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN, GOLDEN_FINANCE_YEAR_START_MONTH, GOLDEN_WINDOWS } from './golden-fixtures';
import { goldenStatementView, lineNamed } from './statement-view.testkit';
import { windowOf } from './statement-types';

/** label -> [amount, compareAmount, change] of every line of the merged sections. */
function table(sections: CompareSection[]): Record<string, [string, string, string | null]> {
  const out: Record<string, [string, string, string | null]> = {};
  for (const line of sections.flatMap((s) => s.lines)) out[line.label] = [line.amount, line.compareAmount, lineChange(line)];
  return out;
}

const labels = (section: CompareSection | undefined) => (section?.lines ?? []).map((l) => l.label);

describe('previousPeriod (design 4.11)', () => {
  it.each(GOLDEN_COMPARE.previousPeriods)('$from to $to compares with $previous.from to $previous.to', ({ from, to, previous }) => {
    expect(previousPeriod(from, to)).toEqual(previous);
  });

  it('a single whole month compares with the month before, across a year boundary and in a leap year', () => {
    expect(previousPeriod('2026-01-01', '2026-01-31')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(previousPeriod('2028-03-01', '2028-03-31')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(previousPeriod('2028-02-01', '2028-02-29')).toEqual({ from: '2028-01-01', to: '2028-01-31' });
    expect(previousPeriod('2026-03-01', '2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('August compares with July and July with June (the golden months)', () => {
    expect(previousPeriod('2026-08-01', '2026-08-31')).toEqual({ from: '2026-07-01', to: '2026-07-31' });
    expect(previousPeriod('2026-07-01', '2026-07-31')).toEqual({ from: '2026-06-01', to: '2026-06-30' });
  });

  it('a quarter and a finance year are whole months: the same number of whole months before', () => {
    expect(previousPeriod('2026-10-01', '2026-12-31')).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(previousPeriod('2026-01-01', '2026-06-30')).toEqual({ from: '2025-07-01', to: '2025-12-31' });
    expect(previousPeriod('2025-07-01', '2026-06-30')).toEqual({ from: '2024-07-01', to: '2025-06-30' });
  });

  it('any other range has the same number of days and ends the day before `from`', () => {
    // a range from the 15th to the end of the month
    expect(previousPeriod('2026-03-15', '2026-03-31')).toEqual({ from: '2026-02-26', to: '2026-03-14' });
    // from the first day but not to the last day of the month
    expect(previousPeriod('2026-11-01', '2026-11-29')).toEqual({ from: '2026-10-03', to: '2026-10-31' });
    // across a year boundary
    expect(previousPeriod('2026-01-10', '2026-01-20')).toEqual({ from: '2025-12-30', to: '2026-01-09' });
    // one day
    expect(previousPeriod('2026-11-19', '2026-11-19')).toEqual({ from: '2026-11-18', to: '2026-11-18' });
    // a leap day inside the previous period: 2028-03-01 to 2028-03-10 is 10 days, the ten days before are 2028-02-20 to 2028-02-29
    expect(previousPeriod('2028-03-01', '2028-03-10')).toEqual({ from: '2028-02-20', to: '2028-02-29' });
  });

  it('the previous period always has the same number of days as a part-month range', () => {
    const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
    for (const [from, to] of [['2026-05-03', '2026-09-17'], ['2027-12-20', '2028-01-05'], ['2026-02-02', '2026-02-02']] as const) {
      const p = previousPeriod(from, to);
      expect(days(p.from, p.to)).toBe(days(from, to));
      expect(Date.parse(p.to) + 86_400_000).toBe(Date.parse(from));
    }
  });

  it('refuses a day that does not exist and a range that ends before it starts', () => {
    expect(() => previousPeriod('2026-02-30', '2026-03-01')).toThrow(RangeError);
    expect(() => previousPeriod('2026-13-01', '2026-13-02')).toThrow(RangeError);
    expect(() => previousPeriod('2026-07-31', '2026-07-01')).toThrow(RangeError);
    expect(() => previousPeriod('26-07-01', '2026-07-31')).toThrow(RangeError);
  });
});

describe('wholeMonthSpan and monthsInRange', () => {
  it('knows whole calendar months and how many', () => {
    expect(wholeMonthSpan('2026-07-01', '2026-07-31')).toEqual({ firstMonth: '2026-07', lastMonth: '2026-07', count: 1 });
    expect(wholeMonthSpan('2026-07-01', '2026-08-31')).toEqual({ firstMonth: '2026-07', lastMonth: '2026-08', count: 2 });
    expect(wholeMonthSpan('2026-07-01', '2027-06-30')).toEqual({ firstMonth: '2026-07', lastMonth: '2027-06', count: 12 });
    expect(wholeMonthSpan('2026-07-02', '2026-07-31')).toBeNull();
    expect(wholeMonthSpan('2026-07-01', '2026-07-30')).toBeNull();
  });

  it('lists every month a range touches', () => {
    expect(monthsInRange('2026-07-15', '2026-09-02')).toEqual(['2026-07', '2026-08', '2026-09']);
    expect(monthsInRange('2026-12-31', '2027-01-01')).toEqual(['2026-12', '2027-01']);
    expect(monthsInRange('2026-11-19', '2026-11-19')).toEqual(['2026-11']);
  });
});

describe('changeText and the contracts changePercent (design 4.11)', () => {
  it.each(GOLDEN_COMPARE.changePercent)('$what', ({ current, previous, percent }) => {
    expect(changeText(current, previous)).toBe(percent);
  });

  it('uses the contracts function and adds only the percent sign', () => {
    expect(changeText('2468500.00', '1400000.00')).toBe(`${changePercent('2468500.00', '1400000.00')}%`);
    expect(formatChange(null)).toBeNull();
    expect(formatChange('+0.0')).toBe('+0.0%');
  });

  it('the minus sign is the ASCII hyphen-minus that the contracts function returns, never U+2212', () => {
    const text = changeText('-4500.00', '413000.00') as string;
    expect(text).toBe('-101.1%');
    expect(text.charCodeAt(0)).toBe(0x2d);
    expect(text).not.toContain('−');
  });

  it('is null against zero and against a base under the minimum a KPI card asks for', () => {
    expect(changeText('5.00', '0.00')).toBeNull();
    expect(changeText('5.00', '0.20', '0.50')).toBeNull();
    expect(changeText('5.00', '0.50', '0.50')).toBe('+900.0%');
  });

  it('a result that rounds to zero is +0.0%, never -0.0%', () => {
    expect(changeText('1000000.00', '1000000.00')).toBe('+0.0%');
    expect(changeText('999999.99', '1000000.00')).toBe('+0.0%');
  });
});

describe('mergeCompare on synthetic lines', () => {
  const line = (key: string, label: string, amount: string, over: Partial<FinancialStatementLineView> = {}): FinancialStatementLineView => ({ key, label, depth: 0, amount, ...over });
  const account = (code: string, amount: string) => line(`acc:${code}`, `Account ${code}`, amount, { code });
  const total = (amount: string) => line('total', 'Total', amount, { isTotal: true });
  const sec = (title: string, lines: FinancialStatementLineView[]): FinancialStatementSectionView => ({ title, lines });

  it('joins by key as a union: a line in one period only appears in both with 0.00 in the other', () => {
    const merged = mergeCompare([sec('S', [account('1100', '10.00'), account('1300', '30.00'), total('40.00')])], [sec('S', [account('1100', '5.00'), account('1200', '7.00'), account('1400', '9.00'), total('21.00')])]);
    expect(merged[0].lines.map((l) => [l.label, l.amount, l.compareAmount])).toEqual([
      ['Account 1100', '10.00', '5.00'],
      ['Account 1200', '0.00', '7.00'],
      ['Account 1300', '30.00', '0.00'],
      ['Account 1400', '0.00', '9.00'],
      ['Total', '40.00', '21.00'],
    ]);
  });

  it('a previous-only line at the start of a section is placed first, and codes are compared as numbers (999 before 1000)', () => {
    const merged = mergeCompare([sec('S', [account('1000', '10.00'), total('10.00')])], [sec('S', [account('999', '4.00'), account('1000', '5.00'), total('9.00')])]);
    expect(labels(merged[0])).toEqual(['Account 999', 'Account 1000', 'Total']);
    expect(merged[0].lines[0]).toMatchObject({ amount: '0.00', compareAmount: '4.00' });
  });

  it('a previous-only total line keeps its place after the lines above it', () => {
    const merged = mergeCompare([sec('S', [account('1100', '1.00')])], [sec('S', [account('1100', '1.00'), total('1.00')])]);
    expect(labels(merged[0])).toEqual(['Account 1100', 'Total']);
    expect(merged[0].lines[1]).toMatchObject({ amount: '0.00', compareAmount: '1.00' });
  });

  it('joins sections by title, current order first; a section only the previous period has is added at the end', () => {
    const merged = mergeCompare([sec('Assets', [account('1100', '10.00')])], [sec('Liabilities', [account('2100', '3.00')]), sec('Assets', [account('1100', '8.00')])]);
    expect(merged.map((s) => s.title)).toEqual(['Assets', 'Liabilities']);
    expect(merged[1].lines[0]).toMatchObject({ amount: '0.00', compareAmount: '3.00' });
  });

  it('joins by key across sections: an account that moved to another section keeps its previous amount and is not shown twice', () => {
    const merged = mergeCompare(
      [sec('A', [account('1100', '10.00')]), sec('B', [account('1200', '5.00')])],
      [sec('A', [account('1200', '4.00')]), sec('B', [account('1100', '9.00')])],
    );
    expect(merged.map((s) => s.lines.map((l) => [l.label, l.amount, l.compareAmount]))).toEqual([[['Account 1100', '10.00', '9.00']], [['Account 1200', '5.00', '4.00']]]);
  });

  it('a section only the current period has compares against 0.00', () => {
    const merged = mergeCompare([sec('A', [account('1100', '10.00')]), sec('B', [account('2100', '2.00')])], [sec('A', [account('1100', '10.00')])]);
    expect(merged[1].lines[0]).toMatchObject({ amount: '2.00', compareAmount: '0.00' });
  });

  it('a heading keeps the empty string in both columns and has no change', () => {
    const heading = line('hdr:x', 'Heading', '');
    const merged = mergeCompare([sec('S', [heading, account('1100', '1.00')])], [sec('S', [account('1100', '1.00')])]);
    expect(merged[0].lines[0]).toMatchObject({ amount: '', compareAmount: '' });
    expect(lineChange(merged[0].lines[0])).toBeNull();
    const previousOnly = mergeCompare([sec('S', [account('1100', '1.00')])], [sec('S', [heading, account('1100', '1.00')])]);
    expect(previousOnly[0].lines[0]).toMatchObject({ label: 'Heading', amount: '', compareAmount: '' });
  });

  it('with no previous period every compare amount is 0.00; with no current period every amount is 0.00', () => {
    const none = mergeCompare([sec('S', [account('1100', '10.00')])], []);
    expect(none[0].lines[0].compareAmount).toBe('0.00');
    const gone = mergeCompare([], [sec('S', [account('1100', '10.00')])]);
    expect(gone[0].lines[0]).toMatchObject({ amount: '0.00', compareAmount: '10.00' });
  });

  it('does not change the lines it is given and keeps every other field of a line', () => {
    const current = [sec('S', [line('k', 'Cash', '10.00', { code: '1100', accountId: 'a-1', note: 'USD 1,000.00', depth: 2 })])];
    const snapshot = JSON.stringify(current);
    const merged = mergeCompare(current, []);
    expect(JSON.stringify(current)).toBe(snapshot);
    expect(merged[0].lines[0]).toMatchObject({ key: 'k', code: '1100', accountId: 'a-1', note: 'USD 1,000.00', depth: 2 });
  });
});

describe('compare columns of the golden statements', () => {
  const fy = GOLDEN_FINANCE_YEAR_START_MONTH;

  it('balance sheet 31 Aug against 30 Jun: amounts, previous amounts and +76.3% for total assets', () => {
    const current = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);
    const previous = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.previousOfJulAug);
    const t = table(mergeCompare(current.sections, previous.sections));
    expect(t).toEqual({
      'Bank: PKR current account (development)': ['1595000.00', '1100000.00', '+45.0%'],
      'Bank: USD account (development)': ['281000.00', '0.00', null],
      'Accounts receivable': ['150000.00', '0.00', null],
      'Computers and equipment': ['450000.00', '300000.00', '+50.0%'],
      'Accumulated depreciation': ['-7500.00', '0.00', null],
      'Total assets': ['2468500.00', '1400000.00', '+76.3%'],
      'Income tax payable': ['10000.00', '0.00', null],
      Loans: ['500000.00', '0.00', null],
      'Total liabilities': ['510000.00', '0.00', null],
      'Share capital': ['1200000.00', '1000000.00', '+20.0%'],
      'Retained earnings (incl. prior-year profit)': ['400000.00', '300000.00', '+33.3%'],
      Dividends: ['-50000.00', '0.00', null],
      'Profit for the current year': ['408500.00', '100000.00', '+308.5%'],
      'Total equity': ['1958500.00', '1400000.00', '+39.9%'],
      'Total liabilities and equity': ['2468500.00', '1400000.00', '+76.3%'],
    });
  });

  it('the previous column equals the design table of the balance sheet at 30 June', () => {
    const previous = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.previousOfJulAug);
    const merged = table(mergeCompare(goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug).sections, previous.sections));
    const expected = [...GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN.assets, ...GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN.liabilities, ...GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN.equity];
    for (const [label, amount] of expected) expect(merged[label][1], label).toBe(amount);
  });

  it('the previous period of 1 Jul to 31 Aug builds the balance sheet at 30 Jun in the old finance year', () => {
    const p = previousPeriod(GOLDEN_WINDOWS.julAug.from, GOLDEN_WINDOWS.julAug.to);
    expect(windowOf(p.from, p.to, fy)).toEqual(GOLDEN_WINDOWS.previousOfJulAug);
  });

  it('income statement August against July: net profit -101.1%, and the July-only lines stay with 0.00 now', () => {
    const p = previousPeriod(GOLDEN_WINDOWS.august.from, GOLDEN_WINDOWS.august.to);
    expect(p).toEqual({ from: GOLDEN_WINDOWS.july.from, to: GOLDEN_WINDOWS.july.to });
    const merged = mergeCompare(goldenStatementView('income', GOLDEN_WINDOWS.august).sections, goldenStatementView('income', GOLDEN_WINDOWS.july).sections);
    expect(table(merged)).toEqual({
      'Service income': ['0.00', '678000.00', '-100.0%'],
      'Total revenue': ['0.00', '678000.00', '-100.0%'],
      'Salary expense': ['0.00', '-200000.00', '+100.0%'],
      'Office expenses': ['0.00', '-60000.00', '+100.0%'],
      Depreciation: ['0.00', '-7500.00', '+100.0%'],
      'Total operating expenses': ['0.00', '-267500.00', '+100.0%'],
      'Operating profit': ['0.00', '410500.00', '-100.0%'],
      'Exchange gain or loss': ['500.00', '2500.00', '-80.0%'],
      'Finance costs (loan interest)': ['-5000.00', '0.00', null],
      'Net profit for the period': ['-4500.00', '413000.00', '-101.1%'],
    });
    // the July-only lines stay where July had them, in code order, above their totals
    expect(labels(merged[0])).toEqual(['Service income', 'Total revenue']);
    expect(labels(merged[1])).toEqual(['Salary expense', 'Office expenses', 'Depreciation', 'Total operating expenses', 'Operating profit']);
    expect(labels(merged[2])).toEqual(['Exchange gain or loss', 'Finance costs (loan interest)', 'Net profit for the period']);
  });

  it('income statement July against June (the gap month): +313.0% on net profit, nothing to compare for the new costs', () => {
    const p = previousPeriod(GOLDEN_WINDOWS.july.from, GOLDEN_WINDOWS.july.to);
    const june = windowOf(p.from, p.to, fy);
    expect(june).toEqual({ from: '2026-06-01', to: '2026-06-30', fyStart: '2025-07-01', fyStartMonth: 7 });
    const merged = mergeCompare(goldenStatementView('income', GOLDEN_WINDOWS.july).sections, goldenStatementView('income', june).sections);
    expect(table(merged)).toEqual({
      'Service income': ['678000.00', '100000.00', '+578.0%'],
      'Total revenue': ['678000.00', '100000.00', '+578.0%'],
      'Salary expense': ['-200000.00', '0.00', null],
      'Office expenses': ['-60000.00', '0.00', null],
      Depreciation: ['-7500.00', '0.00', null],
      'Total operating expenses': ['-267500.00', '0.00', null],
      'Operating profit': ['410500.00', '100000.00', '+310.5%'],
      'Exchange gain or loss': ['2500.00', '0.00', null],
      'Net profit for the period': ['413000.00', '100000.00', '+313.0%'],
    });
  });

  it('balance sheet at 31 Jul against 30 Jun (July against June)', () => {
    const june = goldenStatementView('balance-sheet', windowOf('2026-06-01', '2026-06-30', fy));
    const t = table(mergeCompare(goldenStatementView('balance-sheet', GOLDEN_WINDOWS.july).sections, june.sections));
    expect(t['Total assets']).toEqual(['2383000.00', '1400000.00', '+70.2%']);
    expect(t['Bank: PKR current account (development)']).toEqual(['1510000.00', '1100000.00', '+37.3%']);
    expect(t['Computers and equipment']).toEqual(['450000.00', '300000.00', '+50.0%']);
    expect(t['Accounts payable']).toEqual(['60000.00', '0.00', null]);
    expect(t['Total liabilities']).toEqual(['570000.00', '0.00', null]);
    expect(t['Share capital']).toEqual(['1000000.00', '1000000.00', '+0.0%']);
    expect(t['Retained earnings (incl. prior-year profit)']).toEqual(['400000.00', '300000.00', '+33.3%']);
    expect(t['Profit for the current year']).toEqual(['413000.00', '100000.00', '+313.0%']);
    expect(t['Total equity']).toEqual(['1813000.00', '1400000.00', '+29.5%']);
    expect(t['Total liabilities and equity']).toEqual(['2383000.00', '1400000.00', '+70.2%']);
  });

  it('the headline numbers of the design: total assets +76.3% and net profit -101.1%', () => {
    expect(lineChange({ amount: '2468500.00', compareAmount: '1400000.00' })).toBe('+76.3%');
    expect(lineChange({ amount: '-4500.00', compareAmount: '413000.00' })).toBe('-101.1%');
    expect(lineChange({ amount: '500000.00', compareAmount: '0.00' })).toBeNull();
    expect(lineNamed(goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug).sections[0].lines, 'Total assets').amount).toBe('2468500.00');
  });
});
