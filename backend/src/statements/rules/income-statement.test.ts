import { describe, expect, it } from 'vitest';
import { money } from '../../common/money';
import { buildIncomeStatement, type IncomeStatement } from './income-statement';
import { figuresFromLines, lineFactsFromEntries, type EntryStatus } from './figures-from-lines.testkit';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ENTRIES,
  GOLDEN_G6_REVERSAL,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_REVERSAL_JULY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedIncomeStatement,
} from './golden-fixtures';
import { acct, fig, goldenFigures, pairs, posting, sectionNamed } from './statement-test-helpers.testkit';
import { windowOf } from './statement-types';

const totalsAsStrings = (is: IncomeStatement) => ({
  revenue: money(is.totals.revenue),
  operatingExpenses: money(is.totals.operatingExpenses),
  operatingProfit: money(is.totals.operatingProfit),
  otherIncome: money(is.totals.otherIncome),
  otherCosts: money(is.totals.otherCosts),
  netProfit: money(is.totals.netProfit),
  expensesNetOfOtherIncome: money(is.totals.expensesNetOfOtherIncome),
});

function expectIncome(is: IncomeStatement, expected: ExpectedIncomeStatement) {
  expect(is.sections.map((s) => s.title)).toEqual(['Revenue', 'Operating expenses', 'Other income and costs']);
  expect(pairs(sectionNamed(is.sections, 'Revenue'))).toEqual(expected.revenue);
  expect(pairs(sectionNamed(is.sections, 'Operating expenses'))).toEqual(expected.operatingExpenses);
  expect(pairs(sectionNamed(is.sections, 'Other income and costs'))).toEqual(expected.other);
  expect(totalsAsStrings(is)).toEqual(expected.totals);
}

describe('income statement: the golden set, 1 Jul to 31 Aug 2026 (design 4.5)', () => {
  it('fixture F1 gives exactly the lines and totals of the design', () => {
    expectIncome(buildIncomeStatement(GOLDEN_ACCOUNTS, goldenF1Figures()), GOLDEN_JUL_AUG.income);
  });

  it('the figures worked out from the entries give the same statement', () => {
    expectIncome(buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug)), GOLDEN_JUL_AUG.income);
  });

  it('the design numbers: revenue 678,000.00, operating expenses (267,500.00), operating profit 410,500.00, net profit 408,500.00', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenF1Figures());
    expect(money(is.totals.revenue)).toBe('678000.00');
    expect(money(is.totals.operatingExpenses.negated())).toBe('-267500.00');
    expect(money(is.totals.operatingProfit)).toBe('410500.00');
    expect(money(is.totals.netProfit)).toBe('408500.00');
  });

  it('revenue and income are positive, costs are negative, and the lines carry their account', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenF1Figures());
    const salary = sectionNamed(is.sections, 'Operating expenses').lines[0];
    expect(salary).toMatchObject({ key: 'acc:acc-5100', accountId: 'acc-5100', code: '5100', label: 'Salary expense', depth: 1 });
    expect(money(salary.amount!)).toBe('-200000.00');
  });

  it('the subtotals and totals have the keys and flags of the screen', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenF1Figures());
    const flagged = is.sections.flatMap((s) => s.lines.filter((l) => l.isSubtotal || l.isTotal).map((l) => [l.key, l.isSubtotal ? 'subtotal' : 'total']));
    expect(flagged).toEqual([
      ['sub:revenue', 'subtotal'],
      ['sub:opex', 'subtotal'],
      ['total:operating', 'total'],
      ['total:net', 'total'],
    ]);
  });

  it('exchange gain or loss and finance costs sit in "Other income and costs", never in operating expenses', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenF1Figures());
    const other = pairs(sectionNamed(is.sections, 'Other income and costs')).map(([label]) => label);
    expect(other).toEqual(['Exchange gain or loss', 'Finance costs (loan interest)', 'Net profit for the period']);
    const opex = pairs(sectionNamed(is.sections, 'Operating expenses')).map(([label]) => label);
    expect(opex).not.toContain('Finance costs (loan interest)');
  });
});

describe('income statement: other windows of the golden set', () => {
  it('July alone: net profit 413,000.00 with an exchange gain of 2,500.00', () => {
    expectIncome(buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july)), GOLDEN_JULY.income);
  });

  it('the profit of August alone is minus 4,500.00 (a loss: shown negative)', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.august));
    expect(money(is.totals.netProfit)).toBe('-4500.00');
    expect(pairs(sectionNamed(is.sections, 'Revenue'))).toEqual([['Total revenue', '0.00']]);
  });

  it('the mark-final dataset: net profit 40,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    expectIncome(buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES)), GOLDEN_MARK_FINAL.income);
  });

  it('the reversal of G6 moves 60,000.00 of cost out of July: net profit 473,000.00', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july, [GOLDEN_G6_REVERSAL]));
    expect(money(is.totals.netProfit)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
    // Office expenses are 60,000 - 60,000 = 0 and their line is left out.
    expect(pairs(sectionNamed(is.sections, 'Operating expenses')).map(([label]) => label)).toEqual(['Salary expense', 'Depreciation', 'Total operating expenses', 'Operating profit']);
  });

  it('the basis fyToDate gives the profit of the finance year to date (the left side of check 2)', () => {
    const w = GOLDEN_WINDOWS.august; // from 1 Aug, but the finance year began on 1 Jul
    const figures = goldenFigures(w);
    expect(money(buildIncomeStatement(GOLDEN_ACCOUNTS, figures, 'inPeriod').totals.netProfit)).toBe('-4500.00');
    expect(money(buildIncomeStatement(GOLDEN_ACCOUNTS, figures, 'fyToDate').totals.netProfit)).toBe('408500.00');
  });
});

describe('income statement: draft, pending and rejected entries never count', () => {
  const baseline = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug));

  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} (Dr 5200 9,999.00 on 2026-08-12) changes no line and no total`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const is = buildIncomeStatement(GOLDEN_ACCOUNTS, figuresFromLines(lines, GOLDEN_WINDOWS.julAug));
      expect(is.sections.map((s) => pairs(s))).toEqual(baseline.sections.map((s) => pairs(s)));
      expect(totalsAsStrings(is)).toEqual(totalsAsStrings(baseline));
    });
  }

  it('once posted the same entry lowers net profit by 9,999.00', () => {
    const is = buildIncomeStatement(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_UNPOSTED_ENTRY]));
    expect(money(is.totals.netProfit)).toBe('398501.00');
    expect(money(sectionNamed(is.sections, 'Operating expenses').lines.find((l) => l.label === 'Office expenses')!.amount!)).toBe('-69999.00');
  });
});

describe('income statement: sections follow the role (a null role counts as revenue or operating expense)', () => {
  const w = windowOf('2026-07-01', '2026-07-31', 7);
  const chart = [
    acct({ id: 'bank', code: '1', group: 'asset', role: 'cash', isBank: true }),
    acct({ id: 'r1', code: '4000', group: 'income', role: 'revenue', name: 'Services' }),
    acct({ id: 'r2', code: '4100', group: 'income', role: null, name: 'Unmapped income' }),
    acct({ id: 'r3', code: '4200', group: 'income', role: 'other_income', name: 'Interest earned' }),
    acct({ id: 'r4', code: '4900', group: 'income', role: 'fx', name: 'Exchange gain' }),
    acct({ id: 'e1', code: '5000', group: 'expense', role: 'expense', name: 'Rent' }),
    acct({ id: 'e2', code: '5100', group: 'expense', role: null, name: 'Unmapped cost' }),
    acct({ id: 'e3', code: '5200', group: 'expense', role: 'depreciation', name: 'Depreciation' }),
    acct({ id: 'e4', code: '5300', group: 'expense', role: 'finance_cost', name: 'Interest paid' }),
    acct({ id: 'e5', code: '5400', group: 'expense', role: 'fx', name: 'Exchange loss' }),
  ];
  const figures = [
    fig('r1', { inPeriod: '-1000' }),
    fig('r2', { inPeriod: '-200' }),
    fig('r3', { inPeriod: '-30' }),
    fig('r4', { inPeriod: '-4' }),
    fig('e1', { inPeriod: '300' }),
    fig('e2', { inPeriod: '50' }),
    fig('e3', { inPeriod: '20' }),
    fig('e4', { inPeriod: '6' }),
    fig('e5', { inPeriod: '1' }),
  ];

  it('places every account where design 4.5 says', () => {
    const is = buildIncomeStatement(chart, figures);
    expect(pairs(sectionNamed(is.sections, 'Revenue'))).toEqual([['Services', '1000.00'], ['Unmapped income', '200.00'], ['Total revenue', '1200.00']]);
    expect(pairs(sectionNamed(is.sections, 'Operating expenses'))).toEqual([
      ['Rent', '-300.00'],
      ['Unmapped cost', '-50.00'],
      ['Depreciation', '-20.00'],
      ['Total operating expenses', '-370.00'],
      ['Operating profit', '830.00'],
    ]);
    expect(pairs(sectionNamed(is.sections, 'Other income and costs'))).toEqual([
      ['Interest earned', '30.00'],
      ['Exchange gain', '4.00'],
      ['Interest paid', '-6.00'],
      ['Exchange loss', '-1.00'],
      ['Net profit for the period', '857.00'],
    ]);
  });

  it('operating profit = revenue minus operating expenses; net profit adds other income and takes away other costs', () => {
    const t = buildIncomeStatement(chart, figures).totals;
    expect([t.revenue, t.operatingExpenses, t.operatingProfit, t.otherIncome, t.otherCosts, t.netProfit, t.expensesNetOfOtherIncome].map((d) => money(d))).toEqual([
      '1200.00',
      '370.00',
      '830.00',
      '34.00',
      '7.00',
      '857.00',
      '343.00',
    ]);
  });

  it('the net profit is minus the sum of all income and expense figures', () => {
    const total = figures.reduce((sum, f) => sum.plus(f.inPeriod), fig('x', {}).inPeriod);
    expect(money(buildIncomeStatement(chart, figures).totals.netProfit)).toBe(money(total.negated()));
  });

  it('an unmapped chart (every role null) still puts income in revenue and expense in operating expenses', () => {
    const bare = chart.map((a) => ({ ...a, role: null }));
    const is = buildIncomeStatement(bare, figures);
    expect(money(is.totals.revenue)).toBe('1234.00');
    expect(money(is.totals.operatingExpenses)).toBe('377.00');
    expect(money(is.totals.netProfit)).toBe('857.00');
  });

  it('a role that does not fit the group falls back to the group (the database refuses such a row)', () => {
    const odd = [acct({ id: 'i', group: 'income', role: 'finance_cost' as never }), acct({ id: 'x', group: 'expense', role: 'revenue' as never })];
    const is = buildIncomeStatement(odd, [fig('i', { inPeriod: '-5' }), fig('x', { inPeriod: '2' })]);
    expect(money(is.totals.revenue)).toBe('5.00');
    expect(money(is.totals.operatingExpenses)).toBe('2.00');
  });

  it('zero lines are left out, totals stay; a header or a balance-sheet account is never in the statement', () => {
    const accounts = [
      acct({ id: 'rev', code: '1', group: 'income', role: 'revenue', name: 'Revenue' }),
      acct({ id: 'zero', code: '2', group: 'income', role: 'revenue', name: 'Zero income' }),
      acct({ id: 'hdr', code: '3', group: 'income', isHeader: true, name: 'Header income' }),
      acct({ id: 'bank', code: '4', group: 'asset', role: 'cash', name: 'Bank' }),
    ];
    const is = buildIncomeStatement(accounts, [fig('rev', { inPeriod: '-10' }), fig('zero', {}), fig('hdr', { inPeriod: '-99' }), fig('bank', { inPeriod: '109' })]);
    expect(pairs(sectionNamed(is.sections, 'Revenue'))).toEqual([['Revenue', '10.00'], ['Total revenue', '10.00']]);
    expect(pairs(sectionNamed(is.sections, 'Operating expenses'))).toEqual([['Total operating expenses', '0.00'], ['Operating profit', '10.00']]);
  });

  it('an account with no figures counts as zero', () => {
    const is = buildIncomeStatement(chart, []);
    expect(money(is.totals.netProfit)).toBe('0.00');
    expect(pairs(sectionNamed(is.sections, 'Revenue'))).toEqual([['Total revenue', '0.00']]);
  });

  it('a revenue account with a debit balance (a refund) is negative revenue, and a loss is a negative net profit', () => {
    const accounts = [acct({ id: 'r', group: 'income', role: 'revenue', name: 'Services' }), acct({ id: 'e', group: 'expense', role: 'expense', name: 'Rent' })];
    const is = buildIncomeStatement(accounts, [fig('r', { inPeriod: '30' }), fig('e', { inPeriod: '100' })]);
    expect(pairs(sectionNamed(is.sections, 'Revenue'))).toEqual([['Services', '-30.00'], ['Total revenue', '-30.00']]);
    expect(money(is.totals.netProfit)).toBe('-130.00');
  });

  it('a ledger of two postings gives the right profit end to end', () => {
    const accounts = [acct({ id: 'bank', group: 'asset', role: 'cash', isBank: true }), acct({ id: 'rev', code: '9', group: 'income', role: 'revenue' }), acct({ id: 'exp', code: '8', group: 'expense', role: 'expense' })];
    const figures2 = figuresFromLines([...posting('a', '2026-07-05', 'bank', 'rev', 500), ...posting('b', '2026-07-06', 'exp', 'bank', 120)], w);
    expect(money(buildIncomeStatement(accounts, figures2).totals.netProfit)).toBe('380.00');
  });
});
