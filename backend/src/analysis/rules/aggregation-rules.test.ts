import { describe, expect, it } from 'vitest';
import { dec, money } from '../../common/money';
import { classOf } from '../../finance/figures/account-classes';
import { figuresOfEntries } from '../../statements/rules/figures-from-lines.testkit';
import { buildBalanceSheet } from '../../statements/rules/balance-sheet';
import { buildIncomeStatement } from '../../statements/rules/income-statement';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_AUGUST,
  GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN,
  GOLDEN_G6_REVERSAL,
  GOLDEN_JULY,
  GOLDEN_JUL_AUG,
  GOLDEN_MARK_FINAL,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_REPORTS,
  GOLDEN_REVERSAL_JULY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
} from '../../statements/rules/golden-fixtures';
import {
  AGING_BUCKET_KEYS,
  EMPTY_PNL,
  PKR_DISPLAY,
  accountClasses,
  accountIdsOfClass,
  agingBucketOf,
  buildAging,
  cashAtMonthEnds,
  cashBalance,
  classifyAccount,
  daysSince,
  expenseByAccount,
  invariantAging,
  invariantCash,
  invariantDisplay,
  invariantDrill,
  invariantExpenses,
  invariantPostedTotals,
  invariantProfit,
  pnl,
  pnlByMonth,
  profitByKey,
  showMoney,
  sumPnl,
  usdDisplay,
  type AggregationAccount,
  type OpenInvoice,
} from './aggregation-rules';
import { BASE_ENTRIES, GOLDEN_AGG_ACCOUNTS, monthlyRows, projectRows, rowsBefore, rowsBetween, rowsUpTo, toAggregationAccount } from './aggregation-test-helpers.testkit';

const acct = (over: Partial<AggregationAccount> & Pick<AggregationAccount, 'id'>): AggregationAccount => ({ code: over.id, group: 'asset', isBank: false, isOci: false, systemRole: null, ...over });

const CHART: AggregationAccount[] = [
  acct({ id: 'bank', code: '1100', group: 'asset', isBank: true }),
  acct({ id: 'usdbank', code: '1110', group: 'asset', isBank: true }),
  acct({ id: 'ar', code: '1200', group: 'asset' }),
  acct({ id: 'ap', code: '2100', group: 'liability' }),
  acct({ id: 'capital', code: '3100', group: 'equity' }),
  acct({ id: 'oci', code: '3500', group: 'equity', isOci: true }),
  acct({ id: 'rev', code: '4100', group: 'income' }),
  acct({ id: 'rev2', code: '4200', group: 'income', systemRole: 'sales' }),
  acct({ id: 'fx', code: '4900', group: 'income', systemRole: 'fx_gain_loss' }),
  acct({ id: 'sal', code: '5100', group: 'expense' }),
  acct({ id: 'off', code: '5200', group: 'expense' }),
];

const row = (accountId: string, debit: string, credit: string) => ({ accountId, debit, credit });

/* ------------------------------------------------------------------ A1: classification */

describe('A1: one classification (the shared account-classes file)', () => {
  it('classifyAccount is the shared classOf, not a second definition', () => {
    expect(classifyAccount).toBe(classOf);
  });

  it('every class of the golden chart', () => {
    const byCode = new Map(GOLDEN_AGG_ACCOUNTS.map((a) => [a.code, classifyAccount(a)]));
    expect(byCode.get('1100')).toBe('cash');
    expect(byCode.get('1110')).toBe('cash');
    expect(byCode.get('1200')).toBe('other');
    expect(byCode.get('2100')).toBe('other');
    expect(byCode.get('3100')).toBe('other');
    expect(byCode.get('4100')).toBe('revenue');
    expect(byCode.get('4900')).toBe('other_income');
    expect(byCode.get('5100')).toBe('expense');
    expect(byCode.get('5860')).toBe('expense');
  });

  it('an income account with no system role is revenue (a NULL role is never dropped)', () => {
    expect(classifyAccount(acct({ id: 'x', group: 'income', systemRole: null }))).toBe('revenue');
    expect(classifyAccount(acct({ id: 'x', group: 'income', systemRole: 'sales' }))).toBe('revenue');
    expect(classifyAccount(acct({ id: 'x', group: 'income', systemRole: 'fx_gain_loss' }))).toBe('other_income');
  });

  it('OCI is an equity account with the flag and never anything else', () => {
    expect(classifyAccount(acct({ id: 'x', group: 'equity', isOci: true }))).toBe('oci');
    // the flag on an income or expense account is ignored (the database refuses it, M10-D2)
    expect(classifyAccount(acct({ id: 'x', group: 'income', isOci: true }))).toBe('revenue');
    expect(classifyAccount(acct({ id: 'x', group: 'expense', isOci: true }))).toBe('expense');
  });

  it('accountClasses and accountIdsOfClass', () => {
    const classes = accountClasses(CHART);
    expect(classes.get('oci')).toBe('oci');
    expect(classes.get('fx')).toBe('other_income');
    expect(classes.size).toBe(CHART.length);
    expect([...accountIdsOfClass(CHART, 'revenue')].sort()).toEqual(['rev', 'rev2']);
    expect([...accountIdsOfClass(CHART, 'revenue', 'other_income', 'expense')].sort()).toEqual(['fx', 'off', 'rev', 'rev2', 'sal']);
    expect([...accountIdsOfClass(CHART, 'cash')].sort()).toEqual(['bank', 'usdbank']);
    expect([...accountIdsOfClass(CHART)]).toEqual([]);
  });
});

/* ------------------------------------------------------------------ A2: profit and loss */

describe('A2: revenue, other income, expenses and profit from grouped posted rows', () => {
  it('works the four numbers out by hand', () => {
    const result = pnl(CHART, [
      row('rev', '0', '900000.00'),
      row('rev2', '1000.00', '51000.00'), // a credit note on revenue
      row('fx', '500.00', '2500.00'),
      row('sal', '300000.00', '0'),
      row('off', '10000.00', '2000.00'), // a refund inside expenses
      row('bank', '700000.00', '0'), // cash never reaches profit
      row('oci', '0', '20000.00'), // nor does OCI
      row('capital', '0', '1000000.00'),
    ]);
    expect(money(result.revenue)).toBe('950000.00');
    expect(money(result.otherIncome)).toBe('2000.00');
    expect(money(result.expenses)).toBe('308000.00');
    expect(money(result.profit)).toBe('644000.00');
  });

  it('no rows is all zeros; a loss is negative', () => {
    expect(money(pnl(CHART, []).profit)).toBe('0.00');
    const loss = pnl(CHART, [row('rev', '0', '1000.00'), row('sal', '1500.50', '0')]);
    expect(money(loss.profit)).toBe('-500.50');
    expect(money(EMPTY_PNL.revenue)).toBe('0.00');
  });

  it('an exchange loss makes other income negative and lowers profit', () => {
    const r = pnl(CHART, [row('rev', '0', '1000.00'), row('fx', '300.00', '100.00')]);
    expect(money(r.otherIncome)).toBe('-200.00');
    expect(money(r.profit)).toBe('800.00');
  });

  it('is exact where floating point is not', () => {
    const rows = Array.from({ length: 10 }, () => row('rev', '0', '0.10'));
    expect(money(pnl(CHART, rows).revenue)).toBe('1.00');
    expect(money(pnl(CHART, [row('rev', '0', '0.1'), row('rev', '0', '0.2')]).revenue)).toBe('0.30');
    expect(money(pnl(CHART, [row('rev', '0', '99999999999.99'), row('rev', '0', '0.01')]).revenue)).toBe('100000000000.00');
  });

  it('accepts Decimal and text amounts alike', () => {
    expect(money(pnl(CHART, [{ accountId: 'rev', debit: dec('0'), credit: dec('12.34') }]).revenue)).toBe('12.34');
  });

  it('a row for an account that is not in the chart is a bug and says so', () => {
    expect(() => pnl(CHART, [row('ghost', '1', '0')])).toThrow(RangeError);
    expect(() => cashBalance(CHART, [row('ghost', '1', '0')])).toThrow(RangeError);
    expect(() => expenseByAccount(CHART, [row('ghost', '1', '0')])).toThrow(RangeError);
  });

  it('sumPnl adds windows and recomputes profit', () => {
    const a = pnl(CHART, [row('rev', '0', '100.00'), row('sal', '30.00', '0')]);
    const b = pnl(CHART, [row('rev', '0', '50.00'), row('fx', '0', '5.00'), row('off', '80.00', '0')]);
    const total = sumPnl([a, b]);
    expect(money(total.revenue)).toBe('150.00');
    expect(money(total.otherIncome)).toBe('5.00');
    expect(money(total.expenses)).toBe('110.00');
    expect(money(total.profit)).toBe('45.00');
    expect(money(sumPnl([]).profit)).toBe('0.00');
  });
});

describe('A2: profit by month, zero filled', () => {
  it('gives one row per month asked for, in that order, with empty months at zero', () => {
    const months = ['2026-06', '2026-07', '2026-08', '2026-09'];
    const result = pnlByMonth(CHART, [{ ...row('rev', '0', '100.00'), month: '2026-07' }, { ...row('sal', '40.00', '0'), month: '2026-07' }, { ...row('rev', '0', '10.00'), month: '2026-09' }], months);
    expect(result.map((r) => r.month)).toEqual(months);
    expect(result.map((r) => money(r.profit))).toEqual(['0.00', '60.00', '0.00', '10.00']);
    expect(money(result[0].revenue)).toBe('0.00');
    expect(money(result[1].expenses)).toBe('40.00');
  });

  it('no rows at all gives every month at zero', () => {
    const result = pnlByMonth(CHART, [], ['2026-01', '2026-02']);
    expect(result.map((r) => money(r.profit))).toEqual(['0.00', '0.00']);
    expect(pnlByMonth(CHART, [], [])).toEqual([]);
  });

  it('a row outside the months asked for, a bad month and a month listed twice are bugs', () => {
    expect(() => pnlByMonth(CHART, [{ ...row('rev', '0', '1'), month: '2026-05' }], ['2026-06'])).toThrow(RangeError);
    expect(() => pnlByMonth(CHART, [], ['2026-13'])).toThrow(RangeError);
    expect(() => pnlByMonth(CHART, [], ['2026-6'])).toThrow(RangeError);
    expect(() => pnlByMonth(CHART, [], ['2026-06', '2026-06'])).toThrow(RangeError);
  });
});

describe('A2: expenses by account', () => {
  it('lists every expense account that has a row, largest first, ties by code, and ignores other classes', () => {
    const result = expenseByAccount(CHART, [row('sal', '900.00', '0'), row('off', '900.00', '0'), row('rev', '0', '5'), row('bank', '5', '0')]);
    expect(result.map((r) => [r.code, money(r.amount)])).toEqual([
      ['5100', '900.00'],
      ['5200', '900.00'],
    ]);
  });

  it('adds up several rows of one account and keeps a refund-only account (negative) last', () => {
    const result = expenseByAccount(CHART, [row('off', '10.00', '0'), row('off', '0', '25.00'), row('sal', '100.00', '0'), row('sal', '0', '30.00')]);
    expect(result.map((r) => [r.accountId, money(r.amount)])).toEqual([
      ['sal', '70.00'],
      ['off', '-15.00'],
    ]);
  });

  it('numbers codes by number, so 999 comes before 1000', () => {
    const chart = [acct({ id: 'a', code: '5999', group: 'expense' }), acct({ id: 'b', code: '51000', group: 'expense' })];
    expect(expenseByAccount(chart, [row('a', '1', '0'), row('b', '1', '0')]).map((r) => r.accountId)).toEqual(['a', 'b']);
  });
});

/* ------------------------------------------------------------------ cash */

describe('A2: cash and bank', () => {
  it('is the debit minus the credit of the bank accounts only', () => {
    expect(money(cashBalance(CHART, [row('bank', '1000.00', '250.00'), row('usdbank', '500.00', '0'), row('ar', '999', '0'), row('rev', '0', '77')]))).toBe('1250.00');
    expect(money(cashBalance(CHART, []))).toBe('0.00');
    expect(money(cashBalance(CHART, [row('bank', '0', '40.00')]))).toBe('-40.00');
  });

  it('cash at the end of each month is the opening balance plus the movements so far; a month without rows keeps the balance', () => {
    const result = cashAtMonthEnds(
      CHART,
      [row('bank', '1000.00', '0')],
      [
        { ...row('bank', '500.00', '0'), month: '2026-07' },
        { ...row('usdbank', '0', '200.00'), month: '2026-07' },
        { ...row('rev', '0', '999.00'), month: '2026-08' },
        { ...row('bank', '0', '100.00'), month: '2026-09' },
      ],
      ['2026-07', '2026-08', '2026-09'],
    );
    expect(result.map((r) => [r.month, money(r.cash), money(r.movement)])).toEqual([
      ['2026-07', '1300.00', '300.00'],
      ['2026-08', '1300.00', '0.00'],
      ['2026-09', '1200.00', '-100.00'],
    ]);
  });

  it('a month outside the list is a bug', () => {
    expect(() => cashAtMonthEnds(CHART, [], [{ ...row('bank', '1', '0'), month: '2026-05' }], ['2026-06'])).toThrow(RangeError);
  });
});

/* ------------------------------------------------------------------ the golden ledger of Module 10: same numbers as the statements */

describe('profit and cash from these rules equal Module 10 (the golden ledger, one set of numbers)', () => {
  const julAug = GOLDEN_WINDOWS.julAug;

  it('1 Jul to 31 Aug: revenue, other income, expenses and net profit equal the income statement and the design table', () => {
    const mine = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, julAug.from, julAug.to));
    const statement = buildIncomeStatement(GOLDEN_ACCOUNTS, figuresOfEntries(BASE_ENTRIES, GOLDEN_ACCOUNTS, julAug)).totals;
    expect(money(mine.profit)).toBe(money(statement.netProfit));
    expect(money(mine.profit)).toBe(GOLDEN_JUL_AUG.income.totals.netProfit);
    expect(money(mine.revenue)).toBe(GOLDEN_JUL_AUG.income.totals.revenue);
    expect(money(mine.otherIncome)).toBe(GOLDEN_JUL_AUG.income.totals.otherIncome);
    // the statement shows finance costs as "other costs"; here they are expenses like the rest
    expect(money(mine.expenses)).toBe(money(statement.operatingExpenses.plus(statement.otherCosts)));
    expect(money(mine.profit)).toBe('408500.00');
  });

  it('July alone and August alone (August is a loss)', () => {
    const july = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, '2026-07-01', '2026-07-31'));
    expect(money(july.profit)).toBe(GOLDEN_JULY.income.totals.netProfit);
    expect(money(july.profit)).toBe('413000.00');
    const august = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, '2026-08-01', '2026-08-31'));
    expect(money(august.profit)).toBe(GOLDEN_AUGUST.netProfit);
    expect(money(august.profit)).toBe('-4500.00');
  });

  it('the months of the range add up to the range (I1) and to the statement', () => {
    const months = ['2026-07', '2026-08'];
    const monthly = pnlByMonth(GOLDEN_AGG_ACCOUNTS, monthlyRows(BASE_ENTRIES, julAug.from, julAug.to), months);
    expect(monthly.map((m) => money(m.profit))).toEqual(['413000.00', '-4500.00']);
    expect(money(sumPnl(monthly).profit)).toBe('408500.00');
    const range = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, julAug.from, julAug.to));
    const result = invariantProfit({ monthly: monthly.map((m) => m.profit), range: range.profit, statementNetProfit: GOLDEN_JUL_AUG.income.totals.netProfit });
    expect(result).toMatchObject({ id: 'I1', ok: true, skipped: false, message: null });
  });

  it('June to September: an empty September is a flat zero, June holds the previous year profit', () => {
    const months = ['2026-06', '2026-07', '2026-08', '2026-09'];
    const monthly = pnlByMonth(GOLDEN_AGG_ACCOUNTS, monthlyRows(BASE_ENTRIES, '2026-06-01', '2026-09-30'), months);
    expect(monthly.map((m) => money(m.revenue))).toEqual(['100000.00', '678000.00', '0.00', '0.00']);
    expect(monthly.map((m) => money(m.otherIncome))).toEqual(['0.00', '2500.00', '500.00', '0.00']);
    expect(monthly.map((m) => money(m.expenses))).toEqual(['0.00', '267500.00', '5000.00', '0.00']);
    expect(monthly.map((m) => money(m.profit))).toEqual(['100000.00', '413000.00', '-4500.00', '0.00']);
  });

  it('profit by project: P1 340,000, P2 278,000, no project -209,500; with the untagged group they add up to the net profit (I1)', () => {
    const result = profitByKey(GOLDEN_AGG_ACCOUNTS, projectRows(BASE_ENTRIES, julAug.from, julAug.to), 'No project');
    expect(result.rows.map((r) => [r.key, money(r.revenue), money(r.costs), money(r.profit)])).toEqual(
      GOLDEN_REPORTS.profitByProject.filter((p) => p.project !== 'No project').map((p) => [p.project, p.revenue, p.costs, p.profit]),
    );
    const none = GOLDEN_REPORTS.profitByProject.find((p) => p.project === 'No project')!;
    expect([result.untagged.key, result.untagged.label, money(result.untagged.revenue), money(result.untagged.costs), money(result.untagged.profit)]).toEqual([null, 'No project', none.revenue, none.costs, none.profit]);
    expect(money(result.total)).toBe(GOLDEN_REPORTS.profitByProjectTotal);
    const net = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, julAug.from, julAug.to)).profit;
    expect(invariantProfit({ monthly: [net], range: net, statementNetProfit: GOLDEN_JUL_AUG.income.totals.netProfit, byProject: result })).toMatchObject({ ok: true, skipped: false });
  });

  it('cash at 30 Jun, 31 Jul and 31 Aug equals the balance sheet', () => {
    const at = (day: string) => money(cashBalance(GOLDEN_AGG_ACCOUNTS, rowsUpTo(BASE_ENTRIES, day)));
    expect(at('2026-06-30')).toBe(GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN.assets[0][1]);
    expect(at('2026-07-31')).toBe(GOLDEN_JULY.balanceSheet.totals.cash);
    expect(at('2026-08-31')).toBe(GOLDEN_JUL_AUG.balanceSheet.totals.cash);
    const statement = buildBalanceSheet(GOLDEN_ACCOUNTS, figuresOfEntries(BASE_ENTRIES, GOLDEN_ACCOUNTS, julAug), julAug).totals.cash;
    expect(at('2026-08-31')).toBe(money(statement));
    expect(at('2026-08-31')).toBe('1876000.00');
  });

  it('cash at each month end, with the opening balance before the range (the exchange revaluations are in)', () => {
    const result = cashAtMonthEnds(GOLDEN_AGG_ACCOUNTS, rowsBefore(BASE_ENTRIES, '2026-07-01'), monthlyRows(BASE_ENTRIES, '2026-07-01', '2026-08-31'), ['2026-07', '2026-08']);
    expect(result.map((r) => [r.month, money(r.cash), money(r.movement)])).toEqual([
      ['2026-07', '1790500.00', '690500.00'],
      ['2026-08', '1876000.00', '85500.00'],
    ]);
    const lastDay = (day: string) => money(cashBalance(GOLDEN_AGG_ACCOUNTS, rowsUpTo(BASE_ENTRIES, day)));
    expect(result[1].cash.toFixed(2)).toBe(lastDay('2026-08-31'));
  });

  it('a range that ends inside a month: the last point is the cash at that day', () => {
    const to = '2026-08-20';
    const result = cashAtMonthEnds(GOLDEN_AGG_ACCOUNTS, rowsBefore(BASE_ENTRIES, '2026-07-01'), monthlyRows(BASE_ENTRIES, '2026-07-01', to), ['2026-07', '2026-08']);
    expect(money(result[1].cash)).toBe('1875500.00'); // 1,595,000 in PKR + 280,500 in USD (the 500 revaluation is on 31 Aug)
    expect(money(result[1].cash)).toBe(money(cashBalance(GOLDEN_AGG_ACCOUNTS, rowsUpTo(BASE_ENTRIES, to))));
  });

  it('cash at a day is the sum of the bank balances, the balance sheet and the cash flow closing cash (I3)', () => {
    const rows = rowsUpTo(BASE_ENTRIES, '2026-08-31');
    const cash = cashBalance(GOLDEN_AGG_ACCOUNTS, rows);
    const banks = GOLDEN_AGG_ACCOUNTS.filter((a) => a.isBank).map((a) => {
      const r = rows.find((x) => x.accountId === a.id);
      return r ? dec(r.debit).minus(dec(r.credit)) : dec(0);
    });
    expect(invariantCash({ cashAt: cash, bankBalances: banks, balanceSheetCash: GOLDEN_JUL_AUG.balanceSheet.totals.cash, cashFlowClosing: GOLDEN_JUL_AUG.cashFlow.end })).toMatchObject({ id: 'I3', ok: true });
  });

  it('a reversal and its original cancel: July profit moves as the statement says', () => {
    const entries = [...BASE_ENTRIES, GOLDEN_G6_REVERSAL];
    const july = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(entries, '2026-07-01', '2026-07-31'));
    expect(money(july.profit)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
    expect(money(july.profit)).toBe('473000.00');
  });

  it('other comprehensive income never reaches profit and is not cash (the OCI add-on)', () => {
    const accounts = GOLDEN_ACCOUNTS_WITH_OCI.map(toAggregationAccount);
    const entries = [...BASE_ENTRIES, GOLDEN_OCI_ENTRY];
    expect(classifyAccount(accounts.find((a) => a.code === '3500')!)).toBe('oci');
    const mine = pnl(accounts, rowsBetween(entries, julAug.from, julAug.to));
    expect(money(mine.profit)).toBe(GOLDEN_OCI_ADDON.comprehensive.netProfit);
    expect(money(cashBalance(accounts, rowsUpTo(entries, '2026-08-31')))).toBe(GOLDEN_OCI_ADDON.cashFlow.end);
  });

  it('the mark-final dataset: profit 40,000 and cash 600,000 for September and October', () => {
    const w = GOLDEN_WINDOWS.septOct;
    const accounts = GOLDEN_AGG_ACCOUNTS;
    expect(money(pnl(accounts, rowsBetween(MARK_FINAL_ENTRIES, w.from, w.to)).profit)).toBe(GOLDEN_MARK_FINAL.income.totals.netProfit);
    expect(money(cashBalance(accounts, rowsUpTo(MARK_FINAL_ENTRIES, w.to)))).toBe(GOLDEN_MARK_FINAL.balanceSheet.totals.cash);
    const monthly = pnlByMonth(accounts, monthlyRows(MARK_FINAL_ENTRIES, w.from, w.to), ['2026-09', '2026-10']);
    expect(monthly.map((m) => money(m.profit))).toEqual(['-30000.00', '70000.00']);
  });

  it('an entry that is not posted is simply not in the rows the service sends (the rules add up what they are given)', () => {
    const withDraft = pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween([...BASE_ENTRIES, GOLDEN_UNPOSTED_ENTRY], julAug.from, julAug.to));
    expect(money(withDraft.expenses)).toBe('282499.00'); // 272,500 + 9,999: a caller that passes a draft gets a different number
    expect(money(pnl(GOLDEN_AGG_ACCOUNTS, rowsBetween(BASE_ENTRIES, julAug.from, julAug.to)).expenses)).toBe('272500.00');
  });
});

/* ------------------------------------------------------------------ A5: aging */

describe('A5: receivables aging (M9 issue-date buckets; overdue counted from the due date)', () => {
  const inv = (id: string, issueDate: string, dueDate: string, openBase: string, extra: Partial<OpenInvoice> = {}): OpenInvoice => ({ id, number: `INV-${id}`, partyName: 'Client A', issueDate, dueDate, openBase, ...extra });

  it('the golden example: invoices of 11 and 52 days old on 31 Aug', () => {
    const ex = GOLDEN_REPORTS.agingExample;
    const aging = buildAging(ex.invoices.map((i, n) => inv(String(n), i.issued, '2026-09-30', i.amount)), ex.reportDate);
    expect(aging.buckets.map((b) => [b.key, money(b.amount), b.count])).toEqual([
      ['0-30', ex.row.bucket0to30, 1],
      ['31-60', ex.row.bucket31to60, 1],
      ['61-90', ex.row.bucket61to90, 0],
      ['90+', ex.row.bucket90plus, 0],
    ]);
    expect(money(aging.total)).toBe(ex.row.total);
    expect(aging.items.map((i) => i.ageDays)).toEqual([52, 11]);
    expect(aging.openCount).toBe(ex.row.invoices);
  });

  it('the bucket edges: 30 is still 0-30, 31 is 31-60, 60, 61, 90 and 91', () => {
    const cases: Array<[number, string]> = [
      [0, '0-30'],
      [30, '0-30'],
      [31, '31-60'],
      [60, '31-60'],
      [61, '61-90'],
      [90, '61-90'],
      [91, '90+'],
      [4000, '90+'],
    ];
    for (const [age, bucket] of cases) expect(agingBucketOf(age), `age ${age}`).toBe(bucket);
    expect(AGING_BUCKET_KEYS).toEqual(['0-30', '31-60', '61-90', '90+']);
    // the same edges through real dates: issued 31 days before 2026-11-19 is 2026-10-19
    const aging = buildAging([inv('a', '2026-10-20', '2026-12-01', '1'), inv('b', '2026-10-19', '2026-12-01', '2')], '2026-11-19');
    expect(aging.items.map((i) => [i.invoiceId, i.ageDays, i.bucket])).toEqual([
      ['b', 31, '31-60'],
      ['a', 30, '0-30'],
    ]);
  });

  it('an age that is negative or not a whole number is a bug', () => {
    expect(() => agingBucketOf(-1)).toThrow(RangeError);
    expect(() => agingBucketOf(1.5)).toThrow(RangeError);
    expect(() => agingBucketOf(Number.NaN)).toThrow(RangeError);
  });

  it('leaves out an invoice issued after the report day and one with nothing open', () => {
    const aging = buildAging([inv('future', '2026-11-20', '2026-12-20', '500'), inv('paid', '2026-10-01', '2026-10-31', '0'), inv('over', '2026-10-01', '2026-10-31', '-5'), inv('ok', '2026-10-01', '2026-10-31', '700')], '2026-11-19');
    expect(aging.items.map((i) => i.invoiceId)).toEqual(['ok']);
    expect(money(aging.total)).toBe('700.00');
  });

  it('overdue counts from the DUE date, strictly before the report day', () => {
    const aging = buildAging(
      [inv('a', '2026-09-01', '2026-11-18', '100'), inv('b', '2026-09-01', '2026-11-19', '100'), inv('c', '2026-11-01', '2026-11-30', '100'), inv('d', '2026-01-01', '2026-01-31', '100')],
      '2026-11-19',
    );
    const overdue = Object.fromEntries(aging.items.map((i) => [i.invoiceId, i.overdue]));
    expect(overdue).toEqual({ d: true, a: true, b: false, c: false });
    expect(aging.overdueCount).toBe(2);
    expect(aging.openCount).toBe(4);
    // an invoice can be young (0-30 by issue date) and already overdue (a 7-day term)
    const young = buildAging([inv('y', '2026-11-05', '2026-11-12', '100')], '2026-11-19');
    expect(young.items[0]).toMatchObject({ bucket: '0-30', overdue: true });
  });

  it('keeps the PKR open amounts (a USD invoice is already converted by the caller) and orders oldest first, then by number', () => {
    const aging = buildAging([inv('2', '2026-10-01', '2026-11-01', '281000.00', { number: 'INV-10' }), inv('1', '2026-10-01', '2026-11-01', '5.50', { number: 'INV-9' }), inv('0', '2026-09-01', '2026-10-01', '1')], '2026-11-19');
    expect(aging.items.map((i) => i.number)).toEqual(['INV-0', 'INV-9', 'INV-10']);
    expect(money(aging.total)).toBe('281006.50');
  });

  it('carries the entry and the client for the drill-down', () => {
    const aging = buildAging([inv('a', '2026-10-01', '2026-11-01', '5', { entryId: 'e1', partyId: 'p1' }), inv('b', '2026-10-02', '2026-11-01', '5')], '2026-11-19');
    expect(aging.items[0]).toMatchObject({ entryId: 'e1', partyId: 'p1', partyName: 'Client A', invoiceId: 'a' });
    expect(aging.items[1]).toMatchObject({ entryId: null, partyId: null });
  });

  it('days between days: leap years, month ends, and bad days are refused', () => {
    expect(daysSince('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysSince('2027-02-28', '2027-03-01')).toBe(1);
    expect(daysSince('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysSince('2026-11-19', '2026-11-19')).toBe(0);
    expect(daysSince('2026-11-19', '2026-11-18')).toBe(-1);
    expect(() => daysSince('2026-02-30', '2026-03-01')).toThrow(RangeError);
    expect(() => daysSince('2026-02-01', 'x')).toThrow(RangeError);
    expect(() => buildAging([], '2026-02-30')).toThrow(RangeError);
    expect(() => buildAging([inv('a', '2026-10-01', 'soon', '5')], '2026-11-19')).toThrow(RangeError);
  });

  it('no invoices is four empty buckets', () => {
    const aging = buildAging([], '2026-11-19');
    expect(aging.buckets.map((b) => [b.key, money(b.amount), b.count])).toEqual([
      ['0-30', '0.00', 0],
      ['31-60', '0.00', 0],
      ['61-90', '0.00', 0],
      ['90+', '0.00', 0],
    ]);
    expect(money(aging.total)).toBe('0.00');
    expect([aging.openCount, aging.overdueCount]).toEqual([0, 0]);
  });
});

/* ------------------------------------------------------------------ A6: display currency */

describe('A6: one rate, converted from each exact PKR figure, never line by line', () => {
  const usd283 = usdDisplay('283.50', '2026-11-19');

  it('PKR is the default: the figure comes back unchanged and carries itself as the PKR figure', () => {
    expect(PKR_DISPLAY).toMatchObject({ currency: 'PKR', rate: '1.000000' });
    expect(showMoney('975000')).toEqual({ amount: '975000.00', pkr: '975000.00' });
    expect(showMoney(dec('12.345'), PKR_DISPLAY)).toEqual({ amount: '12.35', pkr: '12.35' });
    expect(showMoney('-4500', PKR_DISPLAY).amount).toBe('-4500.00');
  });

  it('the design example: PKR 975,000.00 shows as USD 3,439.15 at 283.50 and carries the PKR figure', () => {
    expect(showMoney('975000.00', usd283)).toEqual({ amount: '3439.15', pkr: '975000.00' });
  });

  it('rounds half away from zero, and a negative amount stays negative', () => {
    expect(showMoney('4500.00', usdDisplay('281', '2026-08-31')).amount).toBe('16.01');
    expect(showMoney('-4500.00', usdDisplay('281', '2026-08-31')).amount).toBe('-16.01');
    expect(showMoney('0.00', usd283).amount).toBe('0.00');
    expect(showMoney('1.00', usdDisplay('2', '2026-01-01')).amount).toBe('0.50');
    expect(showMoney('0.01', usdDisplay('4', '2026-01-01')).amount).toBe('0.00'); // 0.0025 rounds to 0.00
    expect(showMoney('0.02', usdDisplay('4', '2026-01-01')).amount).toBe('0.01'); // 0.005 rounds up
    expect(showMoney('-0.02', usdDisplay('4', '2026-01-01')).amount).toBe('-0.01');
  });

  it('never converts line by line: three lines of PKR 10 at rate 3 are 3.33 each, the total of PKR 30 is 10.00', () => {
    const three = usdDisplay('3', '2026-01-01');
    const lines = ['10', '10', '10'].map((l) => showMoney(l, three).amount);
    expect(lines).toEqual(['3.33', '3.33', '3.33']);
    expect(showMoney('30', three).amount).toBe('10.00');
  });

  it('refuses a rate that is not usable', () => {
    expect(() => usdDisplay('0', '2026-01-01')).toThrow(RangeError);
    expect(() => usdDisplay('-5', '2026-01-01')).toThrow(RangeError);
  });
});

/* ------------------------------------------------------------------ A7: invariants */

describe('A7: the invariants as testable pure functions', () => {
  it('I1 agrees when every route to profit gives the same figure, and names the culprit when one does not', () => {
    expect(invariantProfit({ monthly: ['100.00', '50.00'], range: '150.00' })).toMatchObject({ id: 'I1', ok: true, skipped: false });
    const bad = invariantProfit({ monthly: ['100.00', '50.00'], range: '150.00', statementNetProfit: '150.01' });
    expect(bad.ok).toBe(false);
    expect(bad.message).toBe('I1: profit must be the same figure, but they are: sum of the months 150.00, the whole range 150.00, income statement 150.01');
    expect(bad.values).toEqual([
      { label: 'sum of the months', amount: '150.00' },
      { label: 'the whole range', amount: '150.00' },
      { label: 'income statement', amount: '150.01' },
    ]);
  });

  it('I1 includes the project rows plus the untagged group and the client rows', () => {
    const zero = { key: null, label: 'x', revenue: dec(0), costs: dec(0), profit: dec(0) };
    const rows = [{ key: 'p', label: 'P', revenue: dec(100), costs: dec(40), profit: dec(60) }];
    expect(invariantProfit({ monthly: ['45.00'], range: '45.00', byProject: { rows, untagged: { ...zero, profit: dec(-15) } } }).ok).toBe(true);
    expect(invariantProfit({ monthly: ['45.00'], range: '45.00', byProject: { rows, untagged: { ...zero, profit: dec(-14) } } }).ok).toBe(false);
    expect(invariantProfit({ monthly: ['45.00'], range: '45.00', byClient: { rows, untagged: { ...zero, profit: dec(-15) } } }).ok).toBe(true);
  });

  it('a check with fewer than two figures is skipped and passes', () => {
    expect(invariantProfit({ monthly: [], range: '0.00' })).toMatchObject({ ok: true, skipped: false });
    expect(invariantCash({ cashAt: '5' })).toMatchObject({ ok: true, skipped: true });
    expect(invariantAging({ aging: { total: dec(0), buckets: [], items: [] } })).toMatchObject({ ok: true });
  });

  it('I2: months, slices plus not shown, the breakdown total and the statement', () => {
    const ok = invariantExpenses({ monthly: ['500000.00', '475000.00'], breakdown: { slices: ['900000.00', '45000.00', '30000.00'], notShown: '0.00', total: '975000.00' }, statementExpenses: '975000.00' });
    expect(ok).toMatchObject({ id: 'I2', ok: true });
    const refund = invariantExpenses({ monthly: ['973000.00'], breakdown: { slices: ['975000.00'], notShown: '-2000.00', total: '973000.00' } });
    expect(refund.ok).toBe(true);
    const bad = invariantExpenses({ monthly: ['975000.00'], breakdown: { slices: ['900000.00', '45000.00'], notShown: '0.00', total: '975000.00' } });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('slices plus not shown 945000.00');
  });

  it('I2 also holds the KPI card to the series for the same days', () => {
    expect(invariantExpenses({ monthly: ['10.00'], kpi: { cardExpenses: '10.00', seriesExpenses: '10.00' } }).ok).toBe(true);
    const bad = invariantExpenses({ monthly: ['10.00'], kpi: { cardExpenses: '10.00', seriesExpenses: '11.00' } });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('KPI expenses');
    const both = invariantExpenses({ monthly: ['10.00'], statementExpenses: '9.00', kpi: { cardExpenses: '10.00', seriesExpenses: '11.00' } });
    expect(both.message).toContain('; ');
  });

  it('I3: cash at a day equals the bank accounts, the balance sheet and the cash flow', () => {
    expect(invariantCash({ cashAt: '1876000.00', bankBalances: ['1595000.00', '281000.00'], balanceSheetCash: '1876000.00', cashFlowClosing: '1876000.00' }).ok).toBe(true);
    const bad = invariantCash({ cashAt: '1876000.00', bankBalances: ['1595000.00', '281000.00'], balanceSheetCash: '1876000.00', cashFlowClosing: '1376000.00' });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('cash flow closing 1376000.00');
  });

  it('I4: the aging total equals its buckets, its invoices, the statement report and the KPI card', () => {
    const aging = buildAging([{ id: 'a', number: 'A', partyName: 'C', issueDate: '2026-11-01', dueDate: '2026-11-30', openBase: '100' }, { id: 'b', number: 'B', partyName: 'C', issueDate: '2026-08-01', dueDate: '2026-08-30', openBase: '50' }], '2026-11-19');
    expect(invariantAging({ aging, statementTotal: '150.00', kpiUnpaid: '150.00' })).toMatchObject({ id: 'I4', ok: true });
    expect(invariantAging({ aging, statementTotal: '150.00', kpiUnpaid: '149.99' }).ok).toBe(false);
    // a broken bucket sum is caught from the aging object itself
    const broken = { ...aging, buckets: aging.buckets.map((b, i) => (i === 0 ? { ...b, amount: dec('99') } : b)) };
    expect(invariantAging({ aging: broken }).ok).toBe(false);
  });

  it('I5: the lines of a drill-down add up to the bar; a cut list is not judged', () => {
    expect(invariantDrill({ total: '300.00', items: [{ amount: '100.00' }, { amount: '200.00' }] })).toMatchObject({ id: 'I5', ok: true, skipped: false });
    expect(invariantDrill({ total: '300.00', items: [{ amount: '100.00' }, { amount: '199.99' }] }).ok).toBe(false);
    expect(invariantDrill({ total: '300.00', items: [{ amount: '100.00' }], truncated: true })).toMatchObject({ ok: true, skipped: true });
    expect(invariantDrill({ total: '0.00', items: [] }).ok).toBe(true);
    // refunds inside a bar are negative lines
    expect(invariantDrill({ total: '70.00', items: [{ amount: '100.00' }, { amount: '-30.00' }] }).ok).toBe(true);
  });

  it('I6: gross debits equal gross credits and the posted totals of the month-close check', () => {
    expect(invariantPostedTotals({ debit: '5000.00', credit: '5000.00', postedDebit: '5000.00', postedCredit: '5000.00' })).toMatchObject({ id: 'I6', ok: true });
    expect(invariantPostedTotals({ debit: '5000.00', credit: '4999.99' }).ok).toBe(false);
    expect(invariantPostedTotals({ debit: '5000.00', credit: '5000.00', postedDebit: '5000.00', postedCredit: '5001.00' }).ok).toBe(false);
  });

  it('I7 (added here): the shown total is the PKR total converted once; the shown parts may differ by their rounding only', () => {
    const three = usdDisplay('3', '2026-01-01');
    expect(invariantDisplay({ pkrTotal: '30', display: three, shownTotal: '10.00', shownParts: ['3.33', '3.33', '3.33'] })).toMatchObject({ id: 'I7', ok: true });
    // three parts: at most floor((3 + 1) / 2) = 2 cents of drift
    expect(invariantDisplay({ pkrTotal: '30', display: three, shownTotal: '10.00', shownParts: ['3.33', '3.33', '3.32'] }).ok).toBe(true);
    expect(invariantDisplay({ pkrTotal: '30', display: three, shownTotal: '10.00', shownParts: ['3.33', '3.33', '3.31'] }).ok).toBe(false);
    // a total converted line by line is the wrong total
    const wrong = invariantDisplay({ pkrTotal: '30', display: three, shownTotal: '9.99' });
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toContain('is not the PKR total 30.00 converted at 3.000000 (10.00)');
    // PKR: the parts must add up exactly
    expect(invariantDisplay({ pkrTotal: '30', display: PKR_DISPLAY, shownTotal: '30.00', shownParts: ['10.00', '20.00'] }).ok).toBe(true);
    expect(invariantDisplay({ pkrTotal: '30', display: PKR_DISPLAY, shownTotal: '30.00', shownParts: ['10.00', '19.99'] }).ok).toBe(false);
    // the design example in USD
    const usd = usdDisplay('283.50', '2026-11-19');
    const parts = ['900000.00', '45000.00', '30000.00'].map((p) => showMoney(p, usd).amount);
    expect(invariantDisplay({ pkrTotal: '975000.00', display: usd, shownTotal: '3439.15', shownParts: parts }).ok).toBe(true);
  });

  it('every id I1 to I7 comes back on its own result', () => {
    const ids = [
      invariantProfit({ monthly: ['1'], range: '1' }).id,
      invariantExpenses({ monthly: ['1'], statementExpenses: '1' }).id,
      invariantCash({ cashAt: '1', balanceSheetCash: '1' }).id,
      invariantAging({ aging: { total: dec(1), buckets: [], items: [] } }).id,
      invariantDrill({ total: '1', items: [{ amount: '1' }] }).id,
      invariantPostedTotals({ debit: '1', credit: '1' }).id,
      invariantDisplay({ pkrTotal: '1', display: PKR_DISPLAY, shownTotal: '1.00' }).id,
    ];
    expect(ids).toEqual(['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7']);
  });
});

/* ------------------------------------------------------------------ profit by tag, edge cases */

describe('profit by project or client: edge cases', () => {
  it('only revenue, other income and expense lines count; cash, OCI and the rest are left out', () => {
    const result = profitByKey(CHART, [
      { ...row('rev', '0', '100.00'), key: 'a', label: 'Alpha' },
      { ...row('fx', '0', '10.00'), key: 'a', label: 'Alpha' },
      { ...row('sal', '30.00', '0'), key: 'a', label: 'Alpha' },
      { ...row('bank', '999', '0'), key: 'a', label: 'Alpha' },
      { ...row('oci', '0', '999'), key: 'a', label: 'Alpha' },
    ]);
    expect(result.rows).toHaveLength(1);
    expect([money(result.rows[0].revenue), money(result.rows[0].costs), money(result.rows[0].profit)]).toEqual(['110.00', '30.00', '80.00']);
  });

  it('sorts highest profit first, losses last, ties by label; an untagged group is never a row', () => {
    const lines = [
      { ...row('rev', '0', '50.00'), key: 'b', label: 'Beta' },
      { ...row('rev', '0', '50.00'), key: 'a', label: 'Alpha' },
      { ...row('rev', '0', '90.00'), key: 'c', label: 'Gamma' },
      { ...row('sal', '10.00', '0'), key: 'd', label: 'Delta' },
      { ...row('rev', '0', '5.00'), key: null, label: 'Nobody' },
    ];
    const result = profitByKey(CHART, lines, 'No client');
    expect(result.rows.map((r) => r.label)).toEqual(['Gamma', 'Alpha', 'Beta', 'Delta']);
    expect(result.untagged).toMatchObject({ key: null, label: 'Nobody' });
    expect(money(result.total)).toBe('185.00');
  });

  it('no lines gives no rows and a zero untagged group with the label asked for', () => {
    const result = profitByKey(CHART, [], 'No client');
    expect(result.rows).toEqual([]);
    expect(result.untagged).toMatchObject({ key: null, label: 'No client' });
    expect(money(result.untagged.profit)).toBe('0.00');
    expect(money(result.total)).toBe('0.00');
  });

  it('a group that only has OCI or cash lines is not a row', () => {
    const result = profitByKey(CHART, [{ ...row('bank', '5', '0'), key: 'a', label: 'Alpha' }]);
    expect(result.rows).toEqual([]);
  });
});
