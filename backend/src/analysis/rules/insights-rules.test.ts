import { describe, expect, it } from 'vitest';
import { CHANGE_PERCENT_KPI_MIN_BASE, changePercent } from '@aceva/contracts';
import { dec, money } from '../../common/money';
import {
  GOLDEN_JULY,
  GOLDEN_JUL_AUG,
  GOLDEN_REPORTS,
} from '../../statements/rules/golden-fixtures';
import {
  buildAging,
  cashAtMonthEnds,
  expenseByAccount,
  invariantDrill,
  invariantExpenses,
  invariantProfit,
  pnl,
  pnlByMonth,
  profitByKey,
  usdDisplay,
  type AggregationAccount,
  type ExpenseAccountAmount,
  type Pnl,
} from './aggregation-rules';
import { BASE_ENTRIES, GOLDEN_AGG_ACCOUNTS, drillLines, monthlyRows, projectRows, rowsBefore, rowsBetween } from './aggregation-test-helpers.testkit';
import {
  DEFAULT_BREAKDOWN_TOP,
  DRILL_KINDS,
  DRILL_MAX_LINES,
  MAX_BREAKDOWN_TOP,
  NONE_KEY,
  OTHER_SLICE_KEY,
  PKR_DISPLAY,
  agingSeries,
  breakdownTop,
  buildKpis,
  cashSeries,
  defaultInsightRange,
  drillAmount,
  drillItems,
  drillKeyProblem,
  drillTitle,
  drillWindow,
  expenseBreakdown,
  expenseDrillAccountIds,
  kpiDelta,
  kpiWindows,
  monthWindow,
  monthsBetween,
  pctChange,
  profitBySeries,
  profitTrendSeries,
  revenueExpenseSeries,
  sameDaysLastMonth,
  shapeAgingDrill,
  shapeDrill,
  splitExpenses,
  type DrillItem,
} from './insights-rules';

const USD281 = usdDisplay('281', '2026-08-31');
const USD283 = usdDisplay('283.50', '2026-11-19');

const mkPnl = (revenue: string, expenses: string, otherIncome = '0'): Pnl => ({
  revenue: dec(revenue),
  otherIncome: dec(otherIncome),
  expenses: dec(expenses),
  profit: dec(revenue).plus(dec(otherIncome)).minus(dec(expenses)),
});

const exp = (id: string, code: string, name: string, amount: string): ExpenseAccountAmount => ({ accountId: id, code, name, amount: dec(amount) });

/* ------------------------------------------------------------------ months and windows */

describe('months and windows (design 4.3)', () => {
  it('monthsBetween: six months with the partial first and last month included', () => {
    expect(monthsBetween('2026-06-10', '2026-11-19')).toEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
  });

  it('monthsBetween: one month, a year boundary, a leap February, a single day', () => {
    expect(monthsBetween('2026-11-01', '2026-11-30')).toEqual(['2026-11']);
    expect(monthsBetween('2025-11-15', '2026-02-03')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthsBetween('2028-02-29', '2028-03-01')).toEqual(['2028-02', '2028-03']);
    expect(monthsBetween('2026-11-19', '2026-11-19')).toEqual(['2026-11']);
    expect(monthsBetween('2026-01-01', '2026-12-31')).toHaveLength(12);
  });

  it('monthsBetween refuses a day that does not exist and a range that ends before it starts', () => {
    expect(() => monthsBetween('2026-02-30', '2026-03-01')).toThrow(RangeError);
    expect(() => monthsBetween('2026-11-19', '2026-11-18')).toThrow(RangeError);
    expect(() => monthsBetween('x', '2026-11-18')).toThrow(RangeError);
  });

  it('monthWindow is the days of the month inside the range, or null', () => {
    expect(monthWindow('2026-06', '2026-06-10', '2026-11-19')).toEqual({ from: '2026-06-10', to: '2026-06-30' });
    expect(monthWindow('2026-08', '2026-06-10', '2026-11-19')).toEqual({ from: '2026-08-01', to: '2026-08-31' });
    expect(monthWindow('2026-11', '2026-06-10', '2026-11-19')).toEqual({ from: '2026-11-01', to: '2026-11-19' });
    expect(monthWindow('2026-05', '2026-06-10', '2026-11-19')).toBeNull();
    expect(monthWindow('2026-12', '2026-06-10', '2026-11-19')).toBeNull();
    expect(monthWindow('2026-06', '2026-06-10', '2026-06-10')).toEqual({ from: '2026-06-10', to: '2026-06-10' });
    expect(() => monthWindow('2026-6', '2026-06-10', '2026-11-19')).toThrow(RangeError);
  });

  it('sameDaysLastMonth: the same days of last month, the day capped to the shorter month', () => {
    expect(sameDaysLastMonth('2026-11-19')).toEqual({ from: '2026-10-01', to: '2026-10-19' });
    expect(sameDaysLastMonth('2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(sameDaysLastMonth('2028-03-31')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(sameDaysLastMonth('2026-05-31')).toEqual({ from: '2026-04-01', to: '2026-04-30' });
    expect(sameDaysLastMonth('2026-12-31')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(sameDaysLastMonth('2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-15' });
    expect(sameDaysLastMonth('2026-11-01')).toEqual({ from: '2026-10-01', to: '2026-10-01' });
    expect(() => sameDaysLastMonth('2026-02-30')).toThrow(RangeError);
    expect(() => sameDaysLastMonth('19/11/2026')).toThrow(RangeError);
  });

  it('kpiWindows: the month so far, the same days last month, the end of last month', () => {
    expect(kpiWindows('2026-11-19')).toEqual({ today: '2026-11-19', month: { from: '2026-11-01', to: '2026-11-19' }, previous: { from: '2026-10-01', to: '2026-10-19' }, lastMonthEnd: '2026-10-31' });
    expect(kpiWindows('2026-01-05')).toMatchObject({ previous: { from: '2025-12-01', to: '2025-12-05' }, lastMonthEnd: '2025-12-31' });
    expect(kpiWindows('2026-03-31')).toMatchObject({ previous: { from: '2026-02-01', to: '2026-02-28' }, lastMonthEnd: '2026-02-28' });
    expect(kpiWindows('2028-03-10').lastMonthEnd).toBe('2028-02-29');
  });

  it('the default range is the last six calendar months up to today', () => {
    expect(defaultInsightRange('2026-11-19')).toEqual({ from: '2026-06-01', to: '2026-11-19' });
    const range = defaultInsightRange('2026-11-19');
    expect(monthsBetween(range.from, range.to)).toHaveLength(6);
    expect(defaultInsightRange('2026-03-02')).toEqual({ from: '2025-10-01', to: '2026-03-02' });
  });
});

/* ------------------------------------------------------------------ change percent */

describe('pctChange: the one shared rule with the KPI minimum base (RECONCILIATION B18)', () => {
  it('the design examples: 12,500 against 10,000 is +25.0; 5 against 0.20 says nothing', () => {
    expect(pctChange('12500.00', '10000.00')).toBe('+25.0');
    expect(pctChange('5.00', '0.20')).toBeNull();
    expect(pctChange(12500, 10000)).toBe('+25.0');
    expect(pctChange(dec('12500.00'), dec('10000.00'))).toBe('+25.0');
  });

  it('it IS changePercent with the 0.50 minimum base, not another implementation', () => {
    expect(CHANGE_PERCENT_KPI_MIN_BASE).toBe('0.50');
    const values = ['0', '0.20', '0.49', '0.50', '0.51', '1', '5.00', '100', '12500.00', '413000.00', '-0.20', '-0.50', '-50', '-4500.00', '2468500.00', '99999999999.99'];
    for (const now of values) {
      for (const before of values) expect(pctChange(now, before), `${now} vs ${before}`).toBe(changePercent(now, before, CHANGE_PERCENT_KPI_MIN_BASE));
    }
    // where the statement rule (minimum base 0) would answer, the card stays silent
    expect(changePercent('5.00', '0.20')).toBe('+2400.0');
    expect(pctChange('5.00', '0.20')).toBeNull();
  });

  it('a base of exactly 0.50 counts; under it does not; a zero base never does', () => {
    expect(pctChange('1.00', '0.50')).toBe('+100.0');
    expect(pctChange('1.00', '0.49')).toBeNull();
    expect(pctChange('1.00', '0.00')).toBeNull();
    expect(pctChange('0.00', '0.00')).toBeNull();
    expect(pctChange('-1.00', '-0.49')).toBeNull();
  });

  it('a negative profit: the change is against the absolute value of the base', () => {
    expect(pctChange('-4500.00', '413000.00')).toBe('-101.1');
    expect(pctChange('100.00', '-50.00')).toBe('+300.0');
    expect(pctChange('-50.00', '100.00')).toBe('-150.0');
    expect(pctChange('-50.00', '-100.00')).toBe('+50.0'); // the loss got smaller
    expect(pctChange('-150.00', '-100.00')).toBe('-50.0'); // the loss got bigger
    expect(pctChange('100.00', '100.00')).toBe('+0.0');
  });

  it('one decimal, halves away from zero, and exact on very large and very small figures', () => {
    expect(pctChange('100.05', '100.00')).toBe('+0.1');
    expect(pctChange('99.95', '100.00')).toBe('-0.1');
    expect(pctChange('100.04', '100.00')).toBe('+0.0');
    expect(pctChange('99999999999.99', '99999999999.98')).toBe('+0.0');
    expect(pctChange(dec('0.0000001'), dec('0.6'))).toBe('-100.0');
  });

  it('kpiDelta gives the same as a number for the card response', () => {
    expect(kpiDelta('12500', '10000')).toBe(25);
    expect(kpiDelta('-4500', '413000')).toBe(-101.1);
    expect(kpiDelta('100', '100')).toBe(0);
    expect(kpiDelta('5', '0.2')).toBeNull();
  });

  it('text that is not a number is a bug in the caller, not a figure', () => {
    expect(() => pctChange('abc', '1')).toThrow();
  });
});

/* ------------------------------------------------------------------ the KPI cards */

describe('the five KPI cards', () => {
  const input = {
    asOf: '2026-11-19',
    thisMonth: mkPnl('12500', '8000'),
    previousMonth: mkPnl('10000', '9000'),
    cashToday: '2000000.00',
    cashLastMonthEnd: '1900000.00',
    receivables: { total: dec('150000.00'), openCount: 2, overdueCount: 1 },
  };

  it('PKR is the default: month so far with its changes, cash, and unpaid invoices with counts', () => {
    expect(buildKpis(input)).toEqual({
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      asOf: '2026-11-19',
      cash: '2000000.00',
      cashDelta: 5.3,
      revenue: '12500.00',
      revenueDelta: 25,
      expenses: '8000.00',
      expensesDelta: -11.1,
      profit: '4500.00',
      profitDelta: 350,
      unpaidInvoices: '150000.00',
      unpaidCount: 2,
      overdueCount: 1,
      pkr: null,
    });
    expect(buildKpis(input, PKR_DISPLAY)).toEqual(buildKpis(input));
  });

  it('in USD every number is converted from its own PKR figure at the one rate; the PKR figures and the rate travel with it', () => {
    const kpis = buildKpis(input, USD283);
    expect(kpis).toMatchObject({ currency: 'USD', rate: '283.500000', rateDate: '2026-11-19', cash: '7054.67', revenue: '44.09', expenses: '28.22', profit: '15.87', unpaidInvoices: '529.10' });
    expect(kpis.pkr).toEqual({ asOf: '2026-11-19', cash: '2000000.00', cashDelta: 5.3, revenue: '12500.00', revenueDelta: 25, expenses: '8000.00', expensesDelta: -11.1, profit: '4500.00', profitDelta: 350, unpaidInvoices: '150000.00', unpaidCount: 2, overdueCount: 1 });
    // the changes come from the exact PKR figures, so they are the same in either currency
    expect([kpis.cashDelta, kpis.revenueDelta, kpis.expensesDelta, kpis.profitDelta]).toEqual([5.3, 25, -11.1, 350]);
    expect([kpis.unpaidCount, kpis.overdueCount]).toEqual([2, 1]);
  });

  it('a negative profit stays negative with its change against the absolute base', () => {
    const kpis = buildKpis({ ...input, thisMonth: mkPnl('0', '4500'), previousMonth: mkPnl('678000', '265000', '0') });
    expect(kpis.profit).toBe('-4500.00');
    expect(kpis.profitDelta).toBe(-101.1);
    expect(buildKpis({ ...input, thisMonth: mkPnl('0', '4500'), previousMonth: mkPnl('678000', '265000') }, USD281).profit).toBe('-16.01');
  });

  it('a zero or tiny baseline gives no change, never a divide by zero', () => {
    const kpis = buildKpis({ ...input, previousMonth: mkPnl('0', '0'), cashLastMonthEnd: '0.00' });
    expect([kpis.revenueDelta, kpis.expensesDelta, kpis.profitDelta, kpis.cashDelta]).toEqual([null, null, null, null]);
    const tiny = buildKpis({ ...input, previousMonth: mkPnl('0.20', '0.49') });
    expect([tiny.revenueDelta, tiny.expensesDelta]).toEqual([null, null]);
  });

  it('a brand-new company: every card is zero, deltas are null, nothing throws', () => {
    const empty = buildKpis({ asOf: '2026-11-19', thisMonth: mkPnl('0', '0'), previousMonth: mkPnl('0', '0'), cashToday: '0', cashLastMonthEnd: '0', receivables: { total: dec(0), openCount: 0, overdueCount: 0 } });
    expect(empty).toMatchObject({ cash: '0.00', revenue: '0.00', expenses: '0.00', profit: '0.00', unpaidInvoices: '0.00', unpaidCount: 0, overdueCount: 0, cashDelta: null });
  });

  it('cash can be negative (an overdrawn account)', () => {
    const kpis = buildKpis({ ...input, cashToday: '-2500.00', cashLastMonthEnd: '10000.00' });
    expect(kpis.cash).toBe('-2500.00');
    expect(kpis.cashDelta).toBe(-125);
  });

  it('the cards agree with the golden ledger: July at its last day', () => {
    const july = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, '2026-07-01', '2026-07-31'));
    const june = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, '2026-06-01', '2026-06-30'));
    const kpis = buildKpis({ asOf: '2026-07-31', thisMonth: july, previousMonth: june, cashToday: GOLDEN_JULY.balanceSheet.totals.cash, cashLastMonthEnd: '1100000.00', receivables: { total: dec('150000.00'), openCount: 1, overdueCount: 0 } });
    expect(kpis.profit).toBe(GOLDEN_JULY.income.totals.netProfit);
    expect(kpis.cash).toBe(GOLDEN_JULY.balanceSheet.totals.cash);
    expect(kpis.revenue).toBe(GOLDEN_JULY.income.totals.revenue);
    expect(kpis.profitDelta).toBe(313); // (413,000 - 100,000) / 100,000
    expect(kpis.cashDelta).toBe(62.8); // (1,790,500 - 1,100,000) / 1,100,000 = 62.77...
  });
});

/* ------------------------------------------------------------------ the series */

describe('the series by month (zero filled, negative months, USD)', () => {
  const months = ['2026-06', '2026-07', '2026-08', '2026-09'];
  const monthly = pnlByMonth(GOLDEN_AGG_ACCOUNTS, monthlyRows(BASE_ENTRIES, '2026-06-01', '2026-09-30'), months);

  it('revenue, other income, expenses and profit are parallel arrays; the empty month is zeros and August is a loss', () => {
    expect(revenueExpenseSeries(monthly)).toEqual({
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      months,
      revenue: ['100000.00', '678000.00', '0.00', '0.00'],
      otherIncome: ['0.00', '2500.00', '500.00', '0.00'],
      expenses: ['0.00', '267500.00', '5000.00', '0.00'],
      profit: ['100000.00', '413000.00', '-4500.00', '0.00'],
      pkr: null,
    });
  });

  it('every array has one entry per month', () => {
    const s = revenueExpenseSeries(monthly);
    for (const key of ['revenue', 'otherIncome', 'expenses', 'profit'] as const) expect(s[key]).toHaveLength(s.months.length);
  });

  it('in USD each month is converted from its own PKR figure, and the exact PKR arrays come with it', () => {
    const s = revenueExpenseSeries(monthly, USD281);
    expect(s).toMatchObject({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31', months });
    expect(s.revenue).toEqual(['355.87', '2412.81', '0.00', '0.00']);
    expect(s.otherIncome).toEqual(['0.00', '8.90', '1.78', '0.00']);
    expect(s.expenses).toEqual(['0.00', '951.96', '17.79', '0.00']);
    expect(s.profit).toEqual(['355.87', '1469.75', '-16.01', '0.00']);
    expect(s.pkr).toEqual({ months, revenue: ['100000.00', '678000.00', '0.00', '0.00'], otherIncome: ['0.00', '2500.00', '500.00', '0.00'], expenses: ['0.00', '267500.00', '5000.00', '0.00'], profit: ['100000.00', '413000.00', '-4500.00', '0.00'] });
  });

  it('the profit trend is the profit array, thinner', () => {
    expect(profitTrendSeries(monthly)).toEqual({ currency: 'PKR', rate: '1.000000', rateDate: null, months, profit: ['100000.00', '413000.00', '-4500.00', '0.00'], pkr: null });
    const usd = profitTrendSeries(monthly, USD281);
    expect(usd.profit).toEqual(['355.87', '1469.75', '-16.01', '0.00']);
    expect(usd.pkr?.profit).toEqual(['100000.00', '413000.00', '-4500.00', '0.00']);
    expect(profitTrendSeries(monthly).profit).toEqual(revenueExpenseSeries(monthly).profit);
  });

  it('the series are consistent with the statement and the invariant I1', () => {
    const range = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, '2026-07-01', '2026-08-31'));
    const julAug = profitTrendSeries(monthly.slice(1, 3)).profit;
    expect(invariantProfit({ monthly: julAug, range: range.profit, statementNetProfit: GOLDEN_JUL_AUG.income.totals.netProfit }).ok).toBe(true);
  });

  it('an empty range of months gives empty arrays', () => {
    expect(revenueExpenseSeries([])).toMatchObject({ months: [], revenue: [], otherIncome: [], expenses: [], profit: [] });
    expect(cashSeries([])).toMatchObject({ months: [], cash: [] });
  });

  it('cash at each month end', () => {
    const ends = cashAtMonthEnds(GOLDEN_AGG_ACCOUNTS, rowsBefore(BASE_ENTRIES, '2026-07-01'), monthlyRows(BASE_ENTRIES, '2026-07-01', '2026-08-31'), ['2026-07', '2026-08']);
    expect(cashSeries(ends)).toEqual({ currency: 'PKR', rate: '1.000000', rateDate: null, months: ['2026-07', '2026-08'], cash: ['1790500.00', '1876000.00'], pkr: null });
    const usd = cashSeries(ends, USD281);
    expect(usd.cash).toEqual(['6371.89', '6676.16']);
    expect(usd.pkr?.cash).toEqual(['1790500.00', '1876000.00']);
  });
});

/* ------------------------------------------------------------------ expense breakdown */

describe('expense breakdown: top N, everything else, not shown', () => {
  const design = [exp('sal', '5100', 'Salary', '900000'), exp('off', '5200', 'Office', '45000'), exp('sw', '5300', 'Software', '30000')];

  it('the design example, top 2: Salary, Office and Everything else, total 975,000.00', () => {
    expect(expenseBreakdown(design, 2)).toEqual({
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      total: '975000.00',
      notShown: '0.00',
      slices: [
        { key: 'sal', code: '5100', name: 'Salary', amount: '900000.00', share: 92.3 },
        { key: 'off', code: '5200', name: 'Office', amount: '45000.00', share: 4.6 },
        { key: 'other', code: null, name: 'Everything else', amount: '30000.00', share: 3.1 },
      ],
      pkr: null,
    });
  });

  it('at rate 283.50 the PKR total of 975,000.00 shows as USD 3,439.15; each slice is converted from its own PKR amount', () => {
    const usd = expenseBreakdown(design, 2, USD283);
    expect(usd.total).toBe('3439.15');
    expect(usd.slices.map((s) => s.amount)).toEqual(['3174.60', '158.73', '105.82']);
    expect(usd.pkr).toEqual({ total: '975000.00', notShown: '0.00', slices: usd.slices.map((s, i) => ({ ...s, amount: ['900000.00', '45000.00', '30000.00'][i] })) });
    expect(usd).toMatchObject({ currency: 'USD', rate: '283.500000' });
  });

  it('the slices and the not-shown amount add up to the total (I2), in both currencies', () => {
    for (const display of [PKR_DISPLAY, USD283]) {
      const b = expenseBreakdown(design, 2, display);
      const pkr = b.pkr ?? b;
      expect(invariantExpenses({ monthly: ['975000.00'], breakdown: { slices: pkr.slices.map((s) => s.amount), notShown: pkr.notShown, total: pkr.total } }).ok).toBe(true);
    }
  });

  it('with no top given the default is 6 slices; the smaller ones are "Everything else"', () => {
    expect(DEFAULT_BREAKDOWN_TOP).toBe(6);
    const rows = Array.from({ length: 8 }, (_, i) => exp(`a${i}`, String(5100 + i), `Account ${i}`, String((8 - i) * 10)));
    const b = expenseBreakdown(rows, undefined);
    expect(b.slices.map((s) => s.key)).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'other']);
    expect(b.slices[6].amount).toBe('30.00'); // 20 + 10
    expect(b.total).toBe('360.00');
    expect(expenseBreakdown(rows, null).slices).toHaveLength(7);
  });

  it('no "Everything else" slice when the top covers every account', () => {
    expect(expenseBreakdown(design, 3).slices.map((s) => s.key)).toEqual(['sal', 'off', 'sw']);
    expect(expenseBreakdown(design, 12).slices).toHaveLength(3);
  });

  it('sorts largest first and breaks ties by account code', () => {
    const rows = [exp('c', '5300', 'C', '50'), exp('b', '5200', 'B', '50'), exp('a', '5100', 'A', '10'), exp('d', '5400', 'D', '70')];
    expect(expenseBreakdown(rows, 4).slices.map((s) => s.key)).toEqual(['d', 'b', 'c', 'a']);
  });

  it('a refunded account (zero or negative) is in no slice but is counted in the total through "not shown"', () => {
    const rows = [exp('sal', '5100', 'Salary', '900000'), exp('sw', '5300', 'Software', '-2000'), exp('tr', '5400', 'Travel', '0')];
    const b = expenseBreakdown(rows, 6);
    expect(b.slices.map((s) => s.key)).toEqual(['sal']);
    expect(b.notShown).toBe('-2000.00');
    expect(b.total).toBe('898000.00');
    expect(invariantExpenses({ monthly: ['898000.00'], breakdown: { slices: ['900000.00'], notShown: '-2000.00', total: '898000.00' } }).ok).toBe(true);
  });

  it('only refunds: no slices, a negative total', () => {
    const b = expenseBreakdown([exp('sw', '5300', 'Software', '-500')], 6);
    expect(b.slices).toEqual([]);
    expect(b.total).toBe('-500.00');
    expect(b.notShown).toBe('-500.00');
  });

  it('nothing at all: zero, no slices', () => {
    const b = expenseBreakdown([], 6);
    expect(b).toMatchObject({ total: '0.00', notShown: '0.00', slices: [] });
  });

  it('shares add up to about 100 percent', () => {
    const rows = Array.from({ length: 9 }, (_, i) => exp(`a${i}`, String(5100 + i), `A${i}`, String(7 + i * 13)));
    const sum = expenseBreakdown(rows, 4).slices.reduce((t, s) => t + s.share, 0);
    expect(Math.abs(sum - 100)).toBeLessThan(0.3);
  });

  it('top must be a whole number from 1 to 12', () => {
    expect(MAX_BREAKDOWN_TOP).toBe(12);
    expect(breakdownTop(undefined)).toBe(6);
    expect(breakdownTop(null)).toBe(6);
    expect(breakdownTop(1)).toBe(1);
    expect(breakdownTop(12)).toBe(12);
    for (const bad of [0, 13, -1, 2.5, Number.NaN, Infinity]) expect(() => breakdownTop(bad), String(bad)).toThrow(RangeError);
  });

  it('splitExpenses is the one split the slices and the drill-down share', () => {
    const split = splitExpenses(design, 2);
    expect(split.kept.map((r) => r.accountId)).toEqual(['sal', 'off']);
    expect(split.rest.map((r) => r.accountId)).toEqual(['sw']);
    expect(money(split.total)).toBe('975000.00');
    expect(money(split.notShown)).toBe('0.00');
  });

  it('on the golden ledger: the breakdown total is the statement expenses', () => {
    const rows = expenseByAccount(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, '2026-07-01', '2026-08-31'));
    const b = expenseBreakdown(rows, 2);
    expect(b.total).toBe('272500.00');
    expect(b.slices.map((s) => [s.code, s.amount])).toEqual([
      ['5100', '200000.00'],
      ['5200', '60000.00'],
      [null, '12500.00'],
    ]);
  });
});

/* ------------------------------------------------------------------ unpaid invoices by age */

describe('unpaid invoices by age', () => {
  const ex = GOLDEN_REPORTS.agingExample;
  const aging = buildAging(ex.invoices.map((i, n) => ({ id: `i${n}`, number: `INV-${n}`, partyName: 'Client A', issueDate: i.issued, dueDate: '2026-09-30', openBase: i.amount })), ex.reportDate);

  it('four issue-date buckets with the total and the counts', () => {
    expect(agingSeries(aging)).toEqual({
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      asOf: '2026-08-31',
      total: '150000.00',
      openCount: 2,
      overdueCount: 0,
      buckets: [
        { key: '0-30', label: '0 to 30 days', amount: '100000.00', count: 1 },
        { key: '31-60', label: '31 to 60 days', amount: '50000.00', count: 1 },
        { key: '61-90', label: '61 to 90 days', amount: '0.00', count: 0 },
        { key: '90+', label: 'Over 90 days', amount: '0.00', count: 0 },
      ],
      pkr: null,
    });
  });

  it('in USD every bucket and the total are converted from their own PKR amounts', () => {
    const usd = agingSeries(aging, USD281);
    expect(usd.total).toBe('533.81');
    expect(usd.buckets.map((b) => b.amount)).toEqual(['355.87', '177.94', '0.00', '0.00']);
    expect(usd.pkr?.total).toBe('150000.00');
    expect(usd.pkr?.buckets.map((b) => b.amount)).toEqual(['100000.00', '50000.00', '0.00', '0.00']);
  });

  it('nothing unpaid: four zero buckets', () => {
    const none = agingSeries(buildAging([], '2026-11-19'));
    expect(none.total).toBe('0.00');
    expect(none.buckets.every((b) => b.amount === '0.00' && b.count === 0)).toBe(true);
  });
});

/* ------------------------------------------------------------------ profit by project or client */

describe('profit by project or client', () => {
  const result = profitByKey(GOLDEN_AGG_ACCOUNTS, projectRows(BASE_ENTRIES, '2026-07-01', '2026-08-31'), 'No project');

  it('rows highest profit first, the untagged group apart, the golden figures', () => {
    expect(profitBySeries('project', result)).toEqual({
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      by: 'project',
      rows: [
        { key: 'P1', label: 'P1', revenue: '400000.00', costs: '60000.00', profit: '340000.00' },
        { key: 'P2', label: 'P2', revenue: '278000.00', costs: '0.00', profit: '278000.00' },
      ],
      untagged: { key: null, label: 'No project', revenue: '3000.00', costs: '212500.00', profit: '-209500.00' },
      pkr: null,
    });
  });

  it('the rows and the untagged group add up to the net profit', () => {
    const view = profitBySeries('project', result);
    const sum = view.rows.reduce((t, r) => t.plus(dec(r.profit)), dec(view.untagged.profit));
    expect(money(sum)).toBe(GOLDEN_REPORTS.profitByProjectTotal);
  });

  it('in USD each number is converted on its own; the PKR rows come with it', () => {
    const usd = profitBySeries('client', result, USD281);
    expect(usd.by).toBe('client');
    expect(usd.rows[0]).toEqual({ key: 'P1', label: 'P1', revenue: '1423.49', costs: '213.52', profit: '1209.96' });
    expect(usd.untagged.profit).toBe('-745.55');
    expect(usd.pkr?.rows[0]).toEqual({ key: 'P1', label: 'P1', revenue: '400000.00', costs: '60000.00', profit: '340000.00' });
    expect(usd.pkr?.untagged.profit).toBe('-209500.00');
  });

  it('a loss-making group sorts last and keeps its sign', () => {
    const accounts: AggregationAccount[] = [{ id: 'r', code: '4100', group: 'income', isBank: false, isOci: false, systemRole: null }, { id: 'e', code: '5100', group: 'expense', isBank: false, isOci: false, systemRole: null }];
    const r = profitByKey(accounts, [
      { accountId: 'r', debit: '0', credit: '100', key: 'a', label: 'A' },
      { accountId: 'e', debit: '150', credit: '0', key: 'b', label: 'B' },
    ]);
    expect(profitBySeries('client', r).rows.map((x) => [x.label, x.profit])).toEqual([
      ['A', '100.00'],
      ['B', '-150.00'],
    ]);
  });
});

/* ------------------------------------------------------------------ drill-down */

describe('drill-down: what a line adds to a bar', () => {
  it('the amount of a line for each kind and class', () => {
    const d = (kind: Parameters<typeof drillAmount>[0], cls: Parameters<typeof drillAmount>[1], debit = '0', credit = '0') => {
      const v = drillAmount(kind, cls, debit, credit);
      return v === null ? null : money(v);
    };
    // revenue: credit - debit, on revenue accounts only
    expect(d('revenue-month', 'revenue', '0', '500')).toBe('500.00');
    expect(d('revenue-month', 'revenue', '100', '0')).toBe('-100.00');
    expect(d('revenue-month', 'other_income', '0', '500')).toBeNull();
    expect(d('revenue-month', 'expense', '500', '0')).toBeNull();
    // expenses: debit - credit on expense accounts only
    expect(d('expense-month', 'expense', '500', '0')).toBe('500.00');
    expect(d('expense-month', 'expense', '0', '50')).toBe('-50.00');
    expect(d('expense-month', 'revenue', '0', '500')).toBeNull();
    expect(d('expense-account', 'expense', '70', '0')).toBe('70.00');
    expect(d('expense-account', 'cash', '70', '0')).toBeNull();
    // profit: credit - debit on revenue, other income and expense accounts
    expect(d('profit-month', 'revenue', '0', '500')).toBe('500.00');
    expect(d('profit-month', 'other_income', '0', '20')).toBe('20.00');
    expect(d('profit-month', 'expense', '300', '0')).toBe('-300.00');
    expect(d('profit-month', 'cash', '300', '0')).toBeNull();
    expect(d('profit-month', 'oci', '0', '300')).toBeNull();
    expect(d('profit-month', 'other', '0', '300')).toBeNull();
    expect(d('project', 'expense', '300', '0')).toBe('-300.00');
    expect(d('client', 'revenue', '0', '9')).toBe('9.00');
    // cash: debit - credit on cash accounts (the movement)
    expect(d('cash-month', 'cash', '1000', '250')).toBe('750.00');
    expect(d('cash-month', 'revenue', '1000', '0')).toBeNull();
    // the aging drill lists invoices, not lines
    expect(d('aging-bucket', 'revenue', '0', '9')).toBeNull();
  });

  const accounts = GOLDEN_AGG_ACCOUNTS;
  const julyLines = drillLines(BASE_ENTRIES, '2026-07-01', '2026-07-31');

  it('the lines of July add up to the bars of July (I5): revenue, expenses, profit and the cash movement', () => {
    const sum = (kind: Parameters<typeof drillItems>[1]) => money(drillItems(accounts, kind, julyLines).reduce((t, i) => t.plus(i.amount), dec(0)));
    expect(sum('revenue-month')).toBe('678000.00');
    expect(sum('expense-month')).toBe('267500.00');
    expect(sum('profit-month')).toBe(GOLDEN_JULY.income.totals.netProfit);
    expect(sum('cash-month')).toBe('690500.00');
    const profitItems = drillItems(accounts, 'profit-month', julyLines);
    expect(invariantDrill({ total: GOLDEN_JULY.income.totals.netProfit, items: profitItems }).ok).toBe(true);
  });

  it('a project drill adds up to the profit of the project; "none" to the untagged group', () => {
    const p1 = drillItems(accounts, 'project', drillLines(BASE_ENTRIES, '2026-07-01', '2026-08-31', (f) => f.entry.project === 'P1'));
    expect(money(p1.reduce((t, i) => t.plus(i.amount), dec(0)))).toBe('340000.00');
    const none = drillItems(accounts, 'project', drillLines(BASE_ENTRIES, '2026-07-01', '2026-08-31', (f) => !f.entry.project));
    expect(money(none.reduce((t, i) => t.plus(i.amount), dec(0)))).toBe('-209500.00');
  });

  it('the "everything else" slice drill uses the same split as the breakdown', () => {
    const rows = expenseByAccount(accounts, rowsBetween(BASE_ENTRIES, '2026-07-01', '2026-08-31'));
    const other = expenseDrillAccountIds(rows, 2, OTHER_SLICE_KEY);
    expect(other).toEqual(['acc-5800', 'acc-5860']);
    const lines = drillLines(BASE_ENTRIES, '2026-07-01', '2026-08-31').filter((l) => other!.includes(l.accountId));
    const items = drillItems(accounts, 'expense-account', lines);
    expect(money(items.reduce((t, i) => t.plus(i.amount), dec(0)))).toBe(expenseBreakdown(rows, 2).slices.find((s) => s.key === 'other')!.amount);
    expect(expenseDrillAccountIds(rows, 2, 'acc-5100')).toEqual(['acc-5100']);
    expect(expenseDrillAccountIds(rows, 2, 'acc-9999')).toBeNull();
    expect(expenseDrillAccountIds([], 2, OTHER_SLICE_KEY)).toEqual([]);
  });

  it('a line of another class is dropped; a line of an account that is not in the chart is a bug', () => {
    expect(drillItems(accounts, 'revenue-month', julyLines).every((i) => ['4100'].includes(i.accountCode))).toBe(true);
    expect(() => drillItems(accounts, 'revenue-month', [{ ...julyLines[0], accountId: 'ghost' }])).toThrow(RangeError);
  });
});

describe('drill-down: shaping the answer', () => {
  const item = (n: number, date: string, amount: string, over: Partial<DrillItem> = {}): DrillItem => ({
    lineId: `l${n}`,
    entryId: `e${n}`,
    entryNumber: `JE-2026-${String(n).padStart(4, '0')}`,
    date,
    accountCode: '5100',
    accountName: 'Salary',
    description: `line ${n}`,
    partyName: null,
    amount: dec(amount),
    ...over,
  });
  const items = [item(1, '2026-11-01', '100'), item(9, '2026-11-05', '200'), item(10, '2026-11-05', '300'), item(2, '2026-11-03', '-50'), item(3, '2026-10-30', '25.50')];

  it('lines newest first (date, then entry number as a number), PKR strings, the exact total, the count', () => {
    const view = shapeDrill({ kind: 'expense-month', key: '2026-11', title: 'Expenses, November 2026', from: '2026-10-01', to: '2026-11-19', items });
    expect(view.items.map((i) => i.entryNumber)).toEqual(['JE-2026-0010', 'JE-2026-0009', 'JE-2026-0002', 'JE-2026-0001', 'JE-2026-0003']);
    expect(view.items.map((i) => i.amount)).toEqual(['300.00', '200.00', '-50.00', '100.00', '25.50']);
    expect(view).toMatchObject({ kind: 'expense-month', key: '2026-11', count: 5, truncated: false, currency: 'PKR', rate: '1.000000', rateDate: null, total: { pkr: '575.50', display: '575.50' }, title: 'Expenses, November 2026' });
    expect(invariantDrill({ total: view.total.pkr, items: view.items }).ok).toBe(true);
  });

  it('cuts at the limit but keeps the total of ALL the lines (an aggregate, not the page)', () => {
    const view = shapeDrill({ kind: 'expense-month', key: '2026-11', title: 't', from: '2026-10-01', to: '2026-11-19', items, limit: 2 });
    expect(view.items).toHaveLength(2);
    expect(view).toMatchObject({ count: 5, truncated: true, total: { pkr: '575.50', display: '575.50' } });
    expect(invariantDrill({ total: view.total.pkr, items: view.items, truncated: view.truncated }).skipped).toBe(true);
    expect(DRILL_MAX_LINES).toBe(1000);
  });

  it('a limit of 1,000 lines by default', () => {
    const many = Array.from({ length: 1200 }, (_, i) => item(i + 1, '2026-11-01', '1'));
    const view = shapeDrill({ kind: 'expense-month', key: '2026-11', title: 't', from: '2026-11-01', to: '2026-11-19', items: many });
    expect(view.items).toHaveLength(1000);
    expect(view).toMatchObject({ count: 1200, truncated: true, total: { pkr: '1200.00' } });
  });

  it('when the caller loaded only the newest lines it passes the exact count and total it got from the database', () => {
    const view = shapeDrill({ kind: 'expense-month', key: '2026-11', title: 't', from: '2026-11-01', to: '2026-11-19', items: items.slice(0, 2), exact: { count: 57, total: '12345.67' } });
    expect(view).toMatchObject({ count: 57, truncated: true, total: { pkr: '12345.67' } });
    expect(shapeDrill({ kind: 'expense-month', key: 'k', title: 't', from: 'a', to: 'b', items: items.slice(0, 2), exact: { count: 2, total: '500' } }).truncated).toBe(false);
  });

  it('in USD the lines stay in PKR and the header carries the converted total and the rate', () => {
    const view = shapeDrill({
      kind: 'expense-month',
      key: '2026-11',
      title: 't',
      from: '2026-11-01',
      to: '2026-11-19',
      items: [item(1, '2026-11-01', '900000'), item(2, '2026-11-02', '45000'), item(3, '2026-11-03', '30000')],
      display: USD283,
    });
    expect(view).toMatchObject({ currency: 'USD', rate: '283.500000', rateDate: '2026-11-19', total: { pkr: '975000.00', display: '3439.15' } });
    expect(view.items.map((i) => i.amount)).toEqual(['30000.00', '45000.00', '900000.00']);
  });

  it('no lines is an empty answer with a zero total', () => {
    const view = shapeDrill({ kind: 'cash-month', key: '2026-11', title: 't', from: '2026-11-01', to: '2026-11-19', items: [] });
    expect(view).toMatchObject({ count: 0, truncated: false, items: [], total: { pkr: '0.00', display: '0.00' } });
  });

  it('shows the line fields the screen needs and nothing from the account id or the raw sides', () => {
    const view = shapeDrill({ kind: 'expense-month', key: '2026-11', title: 't', from: '2026-11-01', to: '2026-11-19', items: [item(1, '2026-11-01', '5')] });
    expect(Object.keys(view.items[0]).sort()).toEqual(['accountCode', 'accountName', 'amount', 'date', 'description', 'entryId', 'entryNumber', 'lineId', 'partyName']);
  });

  it('shapes a golden July profit drill end to end', () => {
    const lines = drillLines(BASE_ENTRIES, '2026-07-01', '2026-07-31');
    const view = shapeDrill({ kind: 'profit-month', key: '2026-07', title: drillTitle('profit-month', '2026-07'), from: '2026-07-01', to: '2026-07-31', items: drillItems(GOLDEN_AGG_ACCOUNTS, 'profit-month', lines) });
    expect(view.title).toBe('Profit, July 2026');
    expect(view.total.pkr).toBe('413000.00');
    expect(invariantDrill({ total: view.total.pkr, items: view.items }).ok).toBe(true);
  });
});

describe('drill-down: the aging drill, keys, windows and titles', () => {
  const invoices = [
    { id: 'a', number: 'INV-1', partyName: 'Client A', issueDate: '2026-08-20', dueDate: '2026-09-19', openBase: '100000.00', entryId: 'e1' },
    { id: 'b', number: 'INV-2', partyName: 'Client B', issueDate: '2026-07-10', dueDate: '2026-08-09', openBase: '50000.00' },
    { id: 'c', number: 'INV-3', partyName: 'Client C', issueDate: '2026-08-25', dueDate: '2026-09-24', openBase: '1.00' },
  ];
  const aging = buildAging(invoices, '2026-08-31');

  it('lists the invoices of one bucket, oldest first, adding up to the bucket (I5)', () => {
    const view = shapeAgingDrill(aging, '0-30');
    expect(view).toMatchObject({ kind: 'aging-bucket', key: '0-30', title: 'Unpaid invoices aged 0 to 30 days', asOf: '2026-08-31', count: 2, truncated: false, total: { pkr: '100001.00', display: '100001.00' } });
    expect(view.items.map((i) => [i.number, i.open, i.ageDays, i.entryId])).toEqual([
      ['INV-1', '100000.00', 11, 'e1'],
      ['INV-3', '1.00', 6, null],
    ]);
    expect(invariantDrill({ total: view.total.pkr, items: view.items.map((i) => ({ amount: i.open })) }).ok).toBe(true);
    expect(shapeAgingDrill(aging, '31-60').items.map((i) => i.number)).toEqual(['INV-2']);
    expect(shapeAgingDrill(aging, '61-90')).toMatchObject({ count: 0, items: [], total: { pkr: '0.00' } });
  });

  it('cuts at a limit and still states the whole bucket; USD converts the total', () => {
    const cut = shapeAgingDrill(aging, '0-30', PKR_DISPLAY, 1);
    expect(cut).toMatchObject({ count: 2, truncated: true, total: { pkr: '100001.00' } });
    expect(cut.items).toHaveLength(1);
    const usd = shapeAgingDrill(aging, '31-60', USD281);
    expect(usd).toMatchObject({ currency: 'USD', total: { pkr: '50000.00', display: '177.94' } });
    expect(usd.items[0].open).toBe('50000.00');
  });

  it('refuses a bucket that does not exist', () => {
    expect(() => shapeAgingDrill(aging, '91+' as never)).toThrow(RangeError);
  });

  it('key problems by kind', () => {
    const uuid = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
    expect(drillKeyProblem('revenue-month', '2026-07')).toBeNull();
    expect(drillKeyProblem('cash-month', '2026-7')).toMatch(/month/);
    expect(drillKeyProblem('profit-month', '2026-13')).not.toBeNull();
    expect(drillKeyProblem('expense-account', OTHER_SLICE_KEY)).toBeNull();
    expect(drillKeyProblem('expense-account', uuid)).toBeNull();
    expect(drillKeyProblem('expense-account', "x'; drop table")).not.toBeNull();
    expect(drillKeyProblem('project', NONE_KEY)).toBeNull();
    expect(drillKeyProblem('client', uuid.toUpperCase())).toBeNull();
    expect(drillKeyProblem('project', 'other')).not.toBeNull();
    expect(drillKeyProblem('aging-bucket', '90+')).toBeNull();
    expect(drillKeyProblem('aging-bucket', '91+')).not.toBeNull();
    expect(drillKeyProblem('nonsense' as never, 'x')).toMatch(/Unknown/);
    expect(DRILL_KINDS).toHaveLength(8);
  });

  it('the days a drill reads: a month inside the range, or the whole range', () => {
    expect(drillWindow('expense-month', '2026-06', '2026-06-10', '2026-11-19')).toEqual({ from: '2026-06-10', to: '2026-06-30' });
    expect(drillWindow('cash-month', '2026-03', '2026-06-10', '2026-11-19')).toBeNull();
    expect(drillWindow('project', 'none', '2026-06-10', '2026-11-19')).toEqual({ from: '2026-06-10', to: '2026-11-19' });
    expect(drillWindow('project', 'none', '2026-11-19', '2026-06-10')).toBeNull();
    expect(() => drillWindow('project', 'none', '2026-02-30', '2026-06-10')).toThrow(RangeError);
  });

  it('titles in plain words', () => {
    expect(drillTitle('revenue-month', '2026-11')).toBe('Revenue, November 2026');
    expect(drillTitle('expense-month', '2026-11')).toBe('Expenses, November 2026');
    expect(drillTitle('profit-month', '2026-11')).toBe('Profit, November 2026');
    expect(drillTitle('cash-month', '2026-11')).toBe('Cash movement, November 2026');
    expect(drillTitle('expense-account', OTHER_SLICE_KEY)).toBe('Expenses: everything else');
    expect(drillTitle('expense-account', 'x', 'Salary expense')).toBe('Expenses: Salary expense');
    expect(drillTitle('project', NONE_KEY)).toBe('Lines with no project');
    expect(drillTitle('project', 'x', 'P1 Harbor')).toBe('Project P1 Harbor');
    expect(drillTitle('client', NONE_KEY)).toBe('Lines with no client');
    expect(drillTitle('client', 'x', 'Acme')).toBe('Client Acme');
    expect(drillTitle('aging-bucket', '90+')).toBe('Unpaid invoices aged Over 90 days');
  });
});
