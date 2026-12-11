import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changePercent, type FinancialStatementView } from '@aceva/contracts';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { dec, round2 } from '../src/common/money';
import { LedgerQueryService } from '../src/finance/ledger-query.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import {
  GOLDEN_COMPARE,
  GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN,
  GOLDEN_BAD_CHART,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_REPORTS,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_USD,
  type ExpectedCashFlow,
  type ExpectedEquityStatement,
  type ExpectedSet,
} from '../src/statements/rules/golden-fixtures';
import { createTestApp, type TestApp } from './helpers/app';
import { API, approveEntry, makeInvoice } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { leaveUnposted, loadGolden, type GoldenBooks } from './m10-support';

/**
 * Module 10, task A3b: the READ side through the real endpoints. The golden entries of design 4.19 are posted through the API
 * (`m10-support.ts`), then `GET /statements/:type` and `GET /reports/:type` are called as the Director, Finance and the Owner and every
 * figure is compared, to the paisa, with the constants of `src/statements/rules/golden-fixtures.ts`: the five statements and the six
 * checks for 1 Jul to 31 Aug 2026 and for July alone, the compare column and its change percent, the USD display at the saved rate, the
 * six reports, the refused requests (`invalid_range`, hostile query strings, `rate_missing`, `account_required`), PKR as the default,
 * and who may read (everybody else gets 404, audited; a read is an activity record and writes no audit row).
 * Every date goes in the request, so nothing depends on the day the test runs. The invoices and bills of the last block change the
 * books, so they come after every golden figure has been checked.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';

const JUL_AUG = { from: '2026-07-01', to: '2026-08-31' };
const JULY = { from: '2026-07-01', to: '2026-07-31' };

const STATEMENTS = ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive'] as const;
const REPORTS = ['trial-balance', 'general-ledger', 'ar-aging', 'ap-due', 'profit-by-project', 'tax-payable'] as const;
type StatementName = (typeof STATEMENTS)[number];

let t: TestApp;
let prisma: PrismaClient;
let books: GoldenBooks;
let recorder: ActivityRecorder;

type Line = FinancialStatementView['sections'][number]['lines'][number];
const range = (r: { from: string; to: string }, extra = '') => `?from=${r.from}&to=${r.to}${extra}`;

async function statement(type: string, r: { from: string; to: string }, extra = '', who = DIRECTOR): Promise<FinancialStatementView> {
  const res = await t.as(who).get(`${API}/statements/${type}${range(r, extra)}`);
  expect(res.status, `${type} ${range(r, extra)}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as FinancialStatementView;
}
async function report(type: string, r: { from: string; to: string }, extra = '', who = DIRECTOR): Promise<FinancialStatementView> {
  const res = await t.as(who).get(`${API}/reports/${type}${range(r, extra)}`);
  expect(res.status, `${type} ${range(r, extra)}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as FinancialStatementView;
}

// ---------------------------------------------------------------------------------------------------------------- readers of a view

const sectionOf = (v: FinancialStatementView, title: string) => {
  const found = v.sections.find((s) => s.title === title);
  if (!found) throw new Error(`No section "${title}" in ${v.type} (have ${v.sections.map((s) => s.title).join(' | ')})`);
  return found;
};
/** The lines of a section as [label, amount] pairs, totals included. */
const pairsOf = (v: FinancialStatementView, title: string): Array<[string, string]> => sectionOf(v, title).lines.map((l) => [l.label, l.amount]);
/** The account lines of a section as [code, amount] (the golden cash flow is keyed by account code). */
const accountLinesOf = (v: FinancialStatementView, title: string): Array<[string, string]> => sectionOf(v, title).lines.filter((l) => l.key.startsWith('acc:')).map((l) => [l.code!, l.amount]);
const allLines = (v: FinancialStatementView): Line[] => v.sections.flatMap((s) => s.lines);
/** A line by key; a line the statement leaves out when it is zero reads as `fallback`. */
const amountOf = (v: FinancialStatementView, key: string, fallback = '0.00') => allLines(v).find((l) => l.key === key)?.amount ?? fallback;
const lineNamed = (v: FinancialStatementView, label: string): Line => {
  const found = allLines(v).find((l) => l.label === label);
  if (!found) throw new Error(`No line "${label}" in ${v.type}`);
  return found;
};
/** The table rows without the total row, as [first cell(s)] given by `pick`. */
const bodyRows = (v: FinancialStatementView) => (v.table?.rows ?? []).filter((r) => !r.isTotal);
const totalRow = (v: FinancialStatementView) => (v.table?.rows ?? []).find((r) => r.isTotal);

// ---------------------------------------------------------------------------------------------------------------- the golden assertions

function expectBalanceSheet(v: FinancialStatementView, s: ExpectedSet['balanceSheet']): void {
  expect(v.sections.map((x) => x.title)).toEqual(['Assets', 'Liabilities', 'Equity']);
  expect(pairsOf(v, 'Assets')).toEqual(s.assets);
  expect(pairsOf(v, 'Liabilities')).toEqual(s.liabilities);
  expect(pairsOf(v, 'Equity')).toEqual(s.equity);
  const notes = Object.fromEntries(sectionOf(v, 'Assets').lines.filter((l) => l.code && l.note).map((l) => [l.code!, l.note!]));
  expect(notes).toEqual(s.notes);
  expect(lineNamed(v, 'Total assets').amount).toBe(s.totals.assets);
  expect(lineNamed(v, 'Total liabilities').amount).toBe(s.totals.liabilities);
  expect(lineNamed(v, 'Total equity').amount).toBe(s.totals.equity);
  expect(lineNamed(v, 'Total liabilities and equity').amount).toBe(s.totals.liabilitiesAndEquity);
}

function expectIncome(v: FinancialStatementView, s: ExpectedSet['income']): void {
  expect(v.sections.map((x) => x.title)).toEqual(['Revenue', 'Operating expenses', 'Other income and costs']);
  expect(pairsOf(v, 'Revenue')).toEqual(s.revenue);
  expect(pairsOf(v, 'Operating expenses')).toEqual(s.operatingExpenses);
  expect(pairsOf(v, 'Other income and costs')).toEqual(s.other);
}

function expectComprehensive(v: FinancialStatementView, s: ExpectedSet['comprehensive']): void {
  expect(v.sections.map((x) => x.title)).toEqual(['Profit or loss', 'Other comprehensive income']);
  expect(pairsOf(v, 'Profit or loss')).toEqual(s.profitOrLoss);
  expect(pairsOf(v, 'Other comprehensive income')).toEqual(s.oci);
}

function expectCashFlow(v: FinancialStatementView, s: ExpectedCashFlow): void {
  expect(v.sections.map((x) => x.title)).toEqual(['Operating activities', 'Investing activities', 'Financing activities', 'Cash position']);
  expect(amountOf(v, 'cf:profit')).toBe(s.operating.profit);
  expect(amountOf(v, 'cf:dep')).toBe(s.operating.depreciation);
  expect(amountOf(v, 'cf:fx-adj')).toBe(s.operating.fxAdjustment);
  expect(accountLinesOf(v, 'Operating activities')).toEqual(s.operating.workingCapital);
  expect(amountOf(v, 'cf:oci')).toBe(s.operating.oci);
  expect(amountOf(v, 'sub:operating')).toBe(s.operating.net);
  expect(accountLinesOf(v, 'Investing activities')).toEqual(s.investing.lines);
  expect(amountOf(v, 'sub:investing')).toBe(s.investing.net);
  expect(accountLinesOf(v, 'Financing activities')).toEqual(s.financing.lines);
  expect(amountOf(v, 'sub:financing')).toBe(s.financing.net);
  expect(amountOf(v, 'cf:fx')).toBe(s.fxEffect);
  expect(amountOf(v, 'cf:change')).toBe(s.netChange);
  expect(amountOf(v, 'cf:open')).toBe(s.start);
  expect(amountOf(v, 'cf:close')).toBe(s.end);
}

function expectEquity(v: FinancialStatementView, s: ExpectedEquityStatement): void {
  expect(v.sections.map((x) => x.title)).toEqual(['Movements']);
  expect(amountOf(v, 'eq:open')).toBe(s.start);
  expect(amountOf(v, 'eq:profit')).toBe(s.profit);
  expect(amountOf(v, 'eq:oci')).toBe(s.oci);
  expect(amountOf(v, 'eq:tci')).toBe(s.totalComprehensiveIncome);
  expect(amountOf(v, 'eq:shares')).toBe(s.sharesIssued);
  expect(amountOf(v, 'eq:div')).toBe(s.dividends);
  expect(amountOf(v, 'eq:other')).toBe(s.other);
  expect(amountOf(v, 'eq:close')).toBe(s.end);
}

/** Every statement of a window against its golden set: the lines, the totals and the check each statement carries. */
async function expectGoldenSet(window: { from: string; to: string }, golden: ExpectedSet, who = DIRECTOR): Promise<Record<StatementName, FinancialStatementView>> {
  const views = {} as Record<StatementName, FinancialStatementView>;
  for (const type of STATEMENTS) views[type] = await statement(type, window, '', who);
  expectBalanceSheet(views['balance-sheet'], golden.balanceSheet);
  expectIncome(views.income, golden.income);
  expectCashFlow(views['cash-flow'], golden.cashFlow);
  expectEquity(views.equity, golden.equity);
  expectComprehensive(views.comprehensive, golden.comprehensive);
  STATEMENTS.forEach((type, i) => {
    const v = views[type];
    expect([type, v.checks]).toEqual([type, [golden.checks[i]]]);
    expect(v).toMatchObject({ type, from: window.from, to: window.to, status: 'draft', currency: 'PKR', rate: '1.000000', rateDate: null, warnings: [] });
    expect(v.sections.length).toBeGreaterThan(0);
    expect(v.table).toBeUndefined();
  });
  return views;
}

/** A USD view is the PKR view converted line by line at one rate (`round2(pkr / rate)`), the checks stay as decided in PKR. */
function expectUsdOf(pkr: FinancialStatementView, usd: FinancialStatementView, rate: string, rateDate: string): void {
  expect(usd).toMatchObject({ type: pkr.type, from: pkr.from, to: pkr.to, currency: 'USD', rate, rateDate, status: pkr.status });
  const convert = (amount: string) => (amount === '' ? '' : round2(dec(amount).div(dec(rate))).toFixed(2));
  expect(usd.sections.map((s) => s.title)).toEqual(pkr.sections.map((s) => s.title));
  pkr.sections.forEach((section, i) => {
    expect(usd.sections[i].lines.map((l) => [l.key, l.label, l.amount, l.compareAmount])).toEqual(
      section.lines.map((l) => [l.key, l.label, convert(l.amount), l.compareAmount === undefined ? undefined : convert(l.compareAmount)]),
    );
  });
  expect(usd.checks.map((c) => [c.label, c.pass, c.left.amount, c.right.amount])).toEqual(pkr.checks.map((c) => [c.label, c.pass, convert(c.left.amount), convert(c.right.amount)]));
}

const objectWithoutGeneratedAt = (v: FinancialStatementView) => ({ ...v, generatedAt: undefined });

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  recorder = t.app.get(ActivityRecorder);
  books = await loadGolden(t); // G1 to G16 and G18: the base set of design 4.19 (accounts 1500, 1590, 3400, 5800, 5860 and projects P1, P2 included)
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------------ golden figures

describe('the five statements for 1 July to 31 August 2026 are the golden figures to the paisa', () => {
  it('balance sheet, income statement, cash flow, changes in equity and comprehensive income, each with its own check', async () => {
    await expectGoldenSet(JUL_AUG, GOLDEN_JUL_AUG);
  });

  it('the six checks: five on the statements and the sixth on the trial balance report, every one passing with its exact amounts', async () => {
    const views = await expectGoldenSet(JUL_AUG, GOLDEN_JUL_AUG, FINANCE);
    const trial = await report('trial-balance', JUL_AUG);
    const six = [...STATEMENTS.map((type) => views[type].checks[0]), trial.checks[0]];
    expect(six).toEqual(GOLDEN_JUL_AUG.checks);
    expect(six.map((c) => c.pass)).toEqual([true, true, true, true, true, true]);
    expect(six[0]).toMatchObject({ label: 'Assets must equal liabilities plus equity', left: { amount: '2468500.00' }, right: { amount: '2468500.00' } });
    expect(six[2]).toMatchObject({ label: 'Closing cash must equal cash and bank on the balance sheet', left: { amount: '1876000.00' }, right: { amount: '1876000.00' } });
    expect(six[5]).toMatchObject({ left: { label: 'Total debits', amount: '2798500.00' }, right: { label: 'Total credits', amount: '2798500.00' } });
  });

  it('every line carries a real account id (a UUID of the chart) and no line is a float', async () => {
    const view = await statement('balance-sheet', JUL_AUG);
    const ids = new Set(Object.values(books.ids));
    for (const l of allLines(view)) {
      if (l.accountId) expect(ids.has(l.accountId), l.label).toBe(true);
      expect(l.amount, l.label).toMatch(/^-?\d+\.\d{2}$/);
    }
    expect(lineNamed(view, 'Loans').accountId).toBe(books.ids['2500']);
  });
});

describe('the five statements for July alone are the golden figures to the paisa', () => {
  it('July: balance sheet 2,383,000.00, net profit 413,000.00, closing cash 1,790,500.00, closing equity 1,813,000.00', async () => {
    const views = await expectGoldenSet(JULY, GOLDEN_JULY);
    expect(lineNamed(views['balance-sheet'], 'Total assets').amount).toBe('2383000.00');
    expect(lineNamed(views.income, 'Net profit for the period').amount).toBe('413000.00');
    expect(amountOf(views['cash-flow'], 'cf:close')).toBe('1790500.00');
    expect(amountOf(views.equity, 'eq:close')).toBe('1813000.00');
  });

  it('the balance sheet at 31 July does not see August (accounts payable were still open and are paid on 3 August)', async () => {
    const july = await statement('balance-sheet', JULY);
    const julAug = await statement('balance-sheet', JUL_AUG);
    expect(lineNamed(july, 'Total assets').amount).not.toBe(lineNamed(julAug, 'Total assets').amount);
    expect(lineNamed(july, 'Accounts payable').amount).toBe('60000.00'); // paid on 3 August
    expect(allLines(julAug).some((l) => l.label === 'Accounts payable')).toBe(false); // zero at 31 August: the line is left out
  });
});

describe('draft, pending and rejected entries change nothing', () => {
  it('after a draft, a pending entry and a rejected entry of 9,999.00 in August, every statement is still the golden set', async () => {
    for (const state of ['draft', 'pending', 'rejected'] as const) await leaveUnposted(t, books, GOLDEN_UNPOSTED_ENTRY, state);
    await expectGoldenSet(JUL_AUG, GOLDEN_JUL_AUG);
    await expectGoldenSet(JULY, GOLDEN_JULY);
    const trial = await report('trial-balance', JUL_AUG);
    expect(totalRow(trial)?.cells).toMatchObject({ debit: '2798500.00', credit: '2798500.00' });
  });
});

// ---------------------------------------------------------------------------------------------------------------- compare and change percent

describe('compare=true: the previous period beside the figures, and the change percent', () => {
  it('the balance sheet of 1 Jul to 31 Aug is compared with the position at 30 Jun (the previous period is 1 May to 30 Jun)', async () => {
    const view = await statement('balance-sheet', JUL_AUG, '&compare=true');
    expect(view.compare).toEqual({ from: '2026-05-01', to: '2026-06-30' });
    const before = GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN;
    for (const [title, expected] of [
      ['Assets', before.assets],
      ['Liabilities', before.liabilities],
      ['Equity', before.equity],
    ] as const) {
      const compared = new Map(sectionOf(view, title).lines.map((l) => [l.label, l.compareAmount]));
      for (const [label, amount] of expected) expect([title, label, compared.get(label)]).toEqual([title, label, amount]);
    }
    // A line only one period has appears in both, with 0.00 in the other.
    expect(lineNamed(view, 'Bank: USD account (development)')).toMatchObject({ amount: '281000.00', compareAmount: '0.00' });
    expect(lineNamed(view, 'Loans')).toMatchObject({ amount: '500000.00', compareAmount: '0.00' });
    expect(lineNamed(view, 'Total assets')).toMatchObject({ amount: '2468500.00', compareAmount: '1400000.00' });
  });

  it('the change percent: total assets +76.3, loans against nothing has none', async () => {
    const view = await statement('balance-sheet', JUL_AUG, '&compare=true');
    const total = lineNamed(view, 'Total assets');
    expect(changePercent(total.amount, total.compareAmount!)).toBe('+76.3');
    expect(GOLDEN_COMPARE.changePercent[0]).toMatchObject({ current: total.amount, previous: total.compareAmount, percent: '+76.3%' });
    const loans = lineNamed(view, 'Loans');
    expect(changePercent(loans.amount, loans.compareAmount!)).toBeNull();
    const shares = lineNamed(view, 'Share capital');
    expect(changePercent(shares.amount, shares.compareAmount!)).toBe('+20.0');
  });

  it('August against July: net profit (4,500.00) against 413,000.00 is -101.1', async () => {
    const view = await statement('income', { from: '2026-08-01', to: '2026-08-31' }, '&compare=true');
    expect(view.compare).toEqual({ from: '2026-07-01', to: '2026-07-31' });
    const profit = lineNamed(view, 'Net profit for the period');
    expect([profit.amount, profit.compareAmount]).toEqual(['-4500.00', '413000.00']);
    expect(changePercent(profit.amount, profit.compareAmount!)).toBe('-101.1');
    // July had service income and August none: the line is shown with 0.00 now and 678,000.00 before.
    expect(lineNamed(view, 'Service income')).toMatchObject({ amount: '0.00', compareAmount: '678000.00' });
  });

  it('a range that is not whole months compares with the same number of days before it', async () => {
    const view = await statement('income', { from: '2026-07-05', to: '2026-08-04' }, '&compare=true');
    expect(view.compare).toEqual({ from: '2026-06-04', to: '2026-07-04' });
    const july = await statement('cash-flow', JULY, '&compare=true'); // one whole month: the month before
    expect(july.compare).toEqual({ from: '2026-06-01', to: '2026-06-30' });
    for (const l of allLines(july)) expect(l.compareAmount, l.label).toMatch(/^-?\d+\.\d{2}$/);
  });

  it('compare=false and no compare parameter add no previous period', async () => {
    for (const extra of ['', '&compare=false']) {
      const view = await statement('balance-sheet', JUL_AUG, extra);
      expect(view.compare).toBeUndefined();
      for (const l of allLines(view)) expect(l.compareAmount).toBeUndefined();
    }
  });

  it('every line of the five statements carries a compare amount (a line one period lacks shows 0.00 there)', async () => {
    for (const type of STATEMENTS) {
      const view = await statement(type, JUL_AUG, '&compare=true');
      expect(view.compare).toEqual({ from: '2026-05-01', to: '2026-06-30' });
      for (const l of allLines(view)) expect([type, l.label, l.compareAmount]).toEqual([type, l.label, expect.stringMatching(/^-?\d+\.\d{2}$/)]);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------ PKR and USD

describe('PKR is the default currency', () => {
  it('no currency parameter: PKR amounts, rate 1.000000, no rate date, on all five statements and all six reports', async () => {
    for (const type of STATEMENTS) {
      const v = await statement(type, JUL_AUG);
      expect([type, v.currency, v.rate, v.rateDate]).toEqual([type, 'PKR', '1.000000', null]);
    }
    for (const type of REPORTS) {
      const extra = type === 'general-ledger' ? `&accountId=${books.ids['1100']}` : '';
      const v = await report(type, JUL_AUG, extra);
      expect([type, v.currency, v.rate, v.rateDate]).toEqual([type, 'PKR', '1.000000', null]);
    }
  });

  it('currency=PKR gives exactly the same answer as no currency', async () => {
    for (const type of STATEMENTS) {
      expect(objectWithoutGeneratedAt(await statement(type, JUL_AUG, '&currency=PKR'))).toEqual(objectWithoutGeneratedAt(await statement(type, JUL_AUG)));
    }
    const a = await report('trial-balance', JUL_AUG, '&currency=PKR');
    const b = await report('trial-balance', JUL_AUG);
    expect(objectWithoutGeneratedAt(a)).toEqual(objectWithoutGeneratedAt(b));
  });

  it('the PKR amounts are the exact ledger sums, never a converted number: total assets 2,468,500.00', async () => {
    expect(lineNamed(await statement('balance-sheet', JUL_AUG), 'Total assets').amount).toBe('2468500.00');
    expect(lineNamed(await statement('balance-sheet', JUL_AUG, '&currency=USD'), 'Total assets').amount).not.toBe('2468500.00');
  });
});

describe('currency=USD converts the exact PKR figures at the saved rate', () => {
  it('the balance sheet at 31 August at 281.00: assets 8,784.70, liabilities 1,814.95, equity 6,969.75', async () => {
    const pkr = await statement('balance-sheet', JUL_AUG);
    const usd = await statement('balance-sheet', JUL_AUG, '&currency=USD');
    expect(usd).toMatchObject({ currency: 'USD', rate: GOLDEN_USD.rate, rateDate: GOLDEN_USD.rateDate });
    expect(lineNamed(usd, 'Total assets').amount).toBe(GOLDEN_USD.balanceSheet.assets);
    expect(lineNamed(usd, 'Total liabilities').amount).toBe(GOLDEN_USD.balanceSheet.liabilities);
    expect(lineNamed(usd, 'Total equity').amount).toBe(GOLDEN_USD.balanceSheet.equity);
    expectUsdOf(pkr, usd, GOLDEN_USD.rate, GOLDEN_USD.rateDate);
  });

  it('each line is converted on its own and each total from the exact PKR total: liabilities 35.59 + 1,779.36 = 1,814.95', async () => {
    const usd = await statement('balance-sheet', JUL_AUG, '&currency=USD');
    expect(pairsOf(usd, 'Liabilities')).toEqual([
      ['Income tax payable', '35.59'],
      ['Loans', '1779.36'],
      ['Total liabilities', '1814.95'],
    ]);
  });

  it('every one of the five statements converts line by line, and the checks stay decided in PKR', async () => {
    for (const type of STATEMENTS) {
      expectUsdOf(await statement(type, JUL_AUG), await statement(type, JUL_AUG, '&currency=USD'), '281.000000', '2026-08-31');
    }
    const usd = await statement('balance-sheet', JUL_AUG, '&currency=USD');
    expect(usd.checks[0]).toMatchObject({ pass: true, left: { label: 'Total assets', amount: '8784.70' }, right: { label: 'Liabilities + equity', amount: '8784.70' } });
  });

  it('July uses the rate of 31 July (280.50); a day in August uses the latest rate on or before it', async () => {
    const july = await statement('balance-sheet', JULY, '&currency=USD');
    expect(july).toMatchObject({ rate: '280.500000', rateDate: '2026-07-31' });
    expect(lineNamed(july, 'Total assets').amount).toBe(round2(dec('2383000').div('280.5')).toFixed(2));
    const mid = await statement('balance-sheet', { from: '2026-08-01', to: '2026-08-15' }, '&currency=USD');
    expect(mid).toMatchObject({ rate: '280.500000', rateDate: '2026-07-31' });
  });

  it('compare in USD uses the same single rate, so the change percent is the same as in PKR', async () => {
    const usd = await statement('balance-sheet', JUL_AUG, '&compare=true&currency=USD');
    const total = lineNamed(usd, 'Total assets');
    expect([total.amount, total.compareAmount]).toEqual(['8784.70', round2(dec('1400000').div('281')).toFixed(2)]);
    expect(changePercent(total.amount, total.compareAmount!)).toBe('+76.3');
  });

  it('the report tables convert only the money columns: a trial balance total of 2,798,500.00 is 9,959.07', async () => {
    const pkr = await report('trial-balance', JUL_AUG);
    const usd = await report('trial-balance', JUL_AUG, '&currency=USD');
    expect(usd).toMatchObject({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31' });
    expect(totalRow(usd)?.cells).toMatchObject({ account: 'Total', debit: round2(dec('2798500').div('281')).toFixed(2), credit: round2(dec('2798500').div('281')).toFixed(2) });
    expect(bodyRows(usd).map((r) => r.cells.code)).toEqual(bodyRows(pkr).map((r) => r.cells.code)); // text is not converted
    const profit = await report('profit-by-project', JUL_AUG, '&currency=USD');
    const p1 = bodyRows(profit).find((r) => String(r.cells.project).startsWith('P1'));
    expect(p1?.cells).toMatchObject({ revenue: round2(dec('400000').div('281')).toFixed(2), margin: 85 }); // a percent is not money
  });

  it('with no rate saved on or before the day, USD is refused as 400 rate_missing (PKR still works)', async () => {
    const before = { from: '2026-06-01', to: '2026-06-30' };
    for (const url of [`/statements/balance-sheet${range(before, '&currency=USD')}`, `/statements/income${range(before, '&currency=USD')}`, `/reports/trial-balance${range(before, '&currency=USD')}`, `/statements/balance-sheet${range({ from: '2026-07-01', to: '2026-07-30' }, '&currency=USD')}`]) {
      const res = await t.as(DIRECTOR).get(`${API}${url}`);
      expect([url, res.status, res.body.code]).toEqual([url, 400, 'rate_missing']);
      expect(res.body.message).toMatch(/No USD rate is saved on or before/);
    }
    await statement('balance-sheet', before); // PKR for the same range is fine
    expect((await statement('balance-sheet', { from: '2026-07-01', to: '2026-07-30' })).currency).toBe('PKR');
  });

  it('every one of the eleven types, with compare too, is refused in USD with 400 rate_missing when no rate is saved on or before the day, and answers in PKR (rate 1.000000) for the same query', async () => {
    const noRate = { from: '2026-06-01', to: '2026-06-30' }; // the first rate is saved for 31 July
    const queries: string[] = [];
    for (const type of STATEMENTS) for (const extra of ['', '&compare=true']) queries.push(`/statements/${type}${range(noRate, extra)}`);
    for (const type of REPORTS) queries.push(`/reports/${type}${range(noRate, type === 'general-ledger' ? `&accountId=${books.ids['1100']}` : '')}`);
    expect(queries).toHaveLength(STATEMENTS.length * 2 + REPORTS.length);
    for (const url of queries) {
      const usd = await t.as(DIRECTOR).get(`${API}${url}&currency=USD`);
      expect([url, usd.status, usd.body.code]).toEqual([url, 400, 'rate_missing']);
      expect(Object.keys(usd.body).sort()).toEqual(['code', 'message', 'statusCode']);
      const pkr = await t.as(DIRECTOR).get(`${API}${url}`);
      expect([url, pkr.status, pkr.body.currency, pkr.body.rate, pkr.body.rateDate]).toEqual([url, 200, 'PKR', '1.000000', null]);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------ warnings

describe('warnings', () => {
  it('a month with USD in the bank and no revaluation warns on the balance sheet and the cash flow, in words with the month', async () => {
    const september = { from: '2026-09-01', to: '2026-09-30' };
    for (const type of STATEMENTS) {
      const v = await statement(type, september);
      const expected = type === 'balance-sheet' || type === 'cash-flow' ? [{ code: 'usd_not_revalued', message: 'USD balances were not revalued in September 2026' }] : [];
      expect([type, v.warnings]).toEqual([type, expected]);
    }
  });

  it('a bad chart (the role of 2500 Loans removed) fails check 3 on the cash flow, names the account in a warning, and the other checks pass', async () => {
    const loans = books.ids['2500'];
    await t.as(FINANCE).patch(`${API}/accounts/${loans}`).send({ statementRole: null, reason: 'Test: an account with no statement role' }).expect(200);
    try {
      const cash = await statement('cash-flow', JUL_AUG);
      expect(cash.checks[0]).toEqual({
        label: 'Closing cash must equal cash and bank on the balance sheet',
        left: { label: 'Closing cash (cash flow)', amount: GOLDEN_BAD_CHART.check3.left },
        right: { label: 'Cash and bank (balance sheet)', amount: GOLDEN_BAD_CHART.check3.right },
        pass: false,
      });
      expect(amountOf(cash, 'sub:financing')).toBe(GOLDEN_BAD_CHART.cashFlow.financing);
      expect(amountOf(cash, 'cf:change')).toBe(GOLDEN_BAD_CHART.cashFlow.netChange);
      expect(amountOf(cash, 'cf:close')).toBe(GOLDEN_BAD_CHART.cashFlow.end);
      expect(cash.warnings).toEqual([{ code: 'unmapped_account', message: GOLDEN_BAD_CHART.warningMessage, accountId: loans }]);
      for (const type of STATEMENTS.filter((s) => s !== 'cash-flow')) {
        const v = await statement(type, JUL_AUG);
        expect([type, v.checks[0].pass]).toEqual([type, true]);
        expect(v.warnings.map((w) => w.code)).toEqual(['unmapped_account']);
      }
    } finally {
      await t.as(FINANCE).patch(`${API}/accounts/${loans}`).send({ statementRole: 'loan', reason: 'Test: put the role back' }).expect(200);
    }
    await expectGoldenSet(JUL_AUG, GOLDEN_JUL_AUG);
  });
});

// ------------------------------------------------------------------------------------------------------------------------ the reports

describe('the reports are the golden tables', () => {
  it('trial balance as at 31 August: 16 accounts, debits and credits both 2,798,500.00, check 6 passes, every row links to its account', async () => {
    const v = await report('trial-balance', JUL_AUG);
    expect(v.sections).toEqual([]);
    expect(v.table?.columns.map((c) => c.key)).toEqual(['code', 'account', 'debit', 'credit']);
    const rows = bodyRows(v).map((r) => [r.cells.code, r.cells.debit, r.cells.credit]);
    expect(rows).toEqual(GOLDEN_JUL_AUG.trialBalance.rows);
    expect(totalRow(v)?.cells).toEqual({ code: '', account: 'Total', debit: GOLDEN_JUL_AUG.trialBalance.totalDebit, credit: GOLDEN_JUL_AUG.trialBalance.totalCredit });
    for (const r of bodyRows(v)) expect(r.accountId).toBe(books.ids[String(r.cells.code)]);
    expect(v.checks).toEqual([GOLDEN_JUL_AUG.checks[5]]);
  });

  it('trial balance as at 31 July (the posted ledger from the beginning to that day)', async () => {
    const v = await report('trial-balance', JULY);
    expect(bodyRows(v).map((r) => [r.cells.code, r.cells.debit, r.cells.credit])).toEqual(GOLDEN_JULY.trialBalance.rows);
    expect(totalRow(v)?.cells).toMatchObject({ debit: '2658000.00', credit: '2658000.00' });
  });

  it('general ledger of 1100 for 1 July to 31 August: opening 1,100,000.00, eight posted lines, closing 1,595,000.00', async () => {
    const v = await report('general-ledger', JUL_AUG, `&accountId=${books.ids['1100']}`);
    expect(v.accountId).toBe(books.ids['1100']);
    expect(v.table?.columns.map((c) => c.key)).toEqual(['date', 'number', 'description', 'debit', 'credit', 'balance']);
    const rows = v.table!.rows;
    expect(rows[0]).toMatchObject({ id: 'opening', tone: 'muted', cells: { description: 'Opening balance', balance: '1100000.00' } });
    const lines = rows.filter((r) => r.id.startsWith('line-'));
    expect(lines.map((r) => [r.cells.date, r.cells.debit, r.cells.credit, r.cells.balance])).toEqual([
      ['2026-07-12', '250000.00', null, '1350000.00'],
      ['2026-07-25', null, '190000.00', '1160000.00'],
      ['2026-07-28', '500000.00', null, '1660000.00'],
      ['2026-07-30', null, '150000.00', '1510000.00'],
      ['2026-08-03', null, '60000.00', '1450000.00'],
      ['2026-08-10', null, '5000.00', '1445000.00'],
      ['2026-08-15', null, '50000.00', '1395000.00'],
      ['2026-08-20', '200000.00', null, '1595000.00'],
    ]);
    expect(lines.map((r) => [r.cells.number, r.entryId])).toEqual(['G5', 'G8', 'G9', 'G10', 'G13', 'G14', 'G15', 'G16'].map((g) => [books.entries[g].number, books.entries[g].id]));
    expect(rows[rows.length - 1]).toMatchObject({ id: 'closing', isTotal: true, cells: { description: 'Closing balance', balance: '1595000.00' } });
    // The posted lines only: the draft, pending and rejected entries of 9,999.00 are not there.
    expect(lines.some((r) => r.cells.debit === '9999.00' || r.cells.credit === '9999.00')).toBe(false);
  });

  it('general ledger needs an account (400 account_required) and the account must exist (400 unknown_account)', async () => {
    const missing = await t.as(DIRECTOR).get(`${API}/reports/general-ledger${range(JUL_AUG)}`);
    expect([missing.status, missing.body.code]).toEqual([400, 'account_required']);
    const unknown = await t.as(DIRECTOR).get(`${API}/reports/general-ledger${range(JUL_AUG, '&accountId=00000000-0000-4000-8000-000000000001')}`);
    expect([unknown.status, unknown.body.code]).toEqual([400, 'unknown_account']);
    const notUuid = await t.as(DIRECTOR).get(`${API}/reports/general-ledger${range(JUL_AUG, '&accountId=1100')}`);
    expect(notUuid.status).toBe(400);
  });

  it('profit by project: P1 340,000.00, P2 278,000.00, no project (209,500.00); the profits add up to the net profit 408,500.00', async () => {
    const v = await report('profit-by-project', JUL_AUG);
    expect(v.table?.columns.map((c) => c.key)).toEqual(['project', 'revenue', 'costs', 'profit', 'margin']);
    const rows = bodyRows(v);
    expect(rows.map((r) => [String(r.cells.project).split(' ')[0], r.cells.revenue, r.cells.costs, r.cells.profit])).toEqual(
      GOLDEN_REPORTS.profitByProject.map((p) => [p.project.split(' ')[0], p.revenue, p.costs, p.profit]),
    );
    expect(rows.map((r) => r.id)).toEqual([books.projects.P1, books.projects.P2, 'none']);
    expect(rows.map((r) => r.cells.margin)).toEqual([85, 100, -6983.3]);
    expect(rows[2].tone).toBe('danger');
    expect(totalRow(v)?.cells).toMatchObject({ project: 'Net profit', profit: GOLDEN_REPORTS.profitByProjectTotal });
    expect(totalRow(v)?.cells.profit).toBe(lineNamed(await statement('income', JUL_AUG), 'Net profit for the period').amount);
  });

  it('profit by client: no client is tagged in these books, so everything is "No client" and still adds up to 408,500.00', async () => {
    const v = await report('profit-by-project', JUL_AUG, '&by=client');
    expect(v.table?.columns[0]).toMatchObject({ key: 'client', label: 'Client' });
    const rows = bodyRows(v);
    expect(rows).toHaveLength(1);
    expect(rows[0].cells).toMatchObject({ client: 'No client', revenue: '681000.00', costs: '272500.00', profit: '408500.00' });
    expect(totalRow(v)?.cells).toMatchObject({ client: 'Net profit', profit: '408500.00' });
  });

  it('tax payable: account 2300 opens at 0.00, 10,000.00 added, nothing paid, closing 10,000.00', async () => {
    const v = await report('tax-payable', JUL_AUG);
    expect(v.table?.columns.map((c) => c.key)).toEqual(['code', 'account', 'opening', 'added', 'paid', 'closing']);
    expect(bodyRows(v)).toHaveLength(1);
    const t2300 = GOLDEN_REPORTS.taxPayable;
    expect(bodyRows(v)[0]).toMatchObject({ accountId: books.ids['2300'], cells: { code: t2300.code, opening: t2300.opening, added: t2300.added, paid: t2300.paid, closing: t2300.closing } });
    const august = await report('tax-payable', { from: '2026-08-01', to: '2026-08-31' });
    expect(bodyRows(august)[0].cells).toMatchObject({ opening: '10000.00', added: '0.00', paid: '0.00', closing: '10000.00' });
  });

  it('every report is a draft with no sections, no warnings, no compare and no snapshot fields; only the trial balance has a check', async () => {
    for (const type of REPORTS) {
      const extra = type === 'general-ledger' ? `&accountId=${books.ids['1100']}` : '';
      const v = await report(type, JUL_AUG, extra + '&compare=true&version=3');
      expect([type, v.status, v.sections, v.warnings, v.compare, v.snapshotVersion, v.integrity, v.checks.length]).toEqual([type, 'draft', [], [], undefined, undefined, undefined, type === 'trial-balance' ? 1 : 0]);
      expect(v.table?.rows.length).toBeGreaterThan(0);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------ refused requests

describe('the range rule: 400 invalid_range', () => {
  const urls = (from: string, to: string) => [
    `/statements/balance-sheet?from=${from}&to=${to}`,
    `/statements/cash-flow?from=${from}&to=${to}&compare=true`,
    `/reports/trial-balance?from=${from}&to=${to}`,
    `/reports/profit-by-project?from=${from}&to=${to}&by=client`,
  ];

  it('from after to', async () => {
    for (const url of urls('2026-08-31', '2026-07-01')) {
      const res = await t.as(DIRECTOR).get(`${API}${url}`);
      expect([url, res.status]).toEqual([url, 400]);
      expect(res.body).toMatchObject({ statusCode: 400, code: 'invalid_range', message: 'The range ends before it starts' });
    }
  });

  it('more than 3,660 days: exactly 3,660 is accepted, one more is refused', async () => {
    const tooLong = await t.as(DIRECTOR).get(`${API}/statements/income?from=2016-01-01&to=2026-01-09`);
    expect([tooLong.status, tooLong.body.code, tooLong.body.message]).toEqual([400, 'invalid_range', 'The range is longer than 3660 days']);
    for (const url of urls('2000-01-01', '2026-01-01')) expect([url, (await t.as(DIRECTOR).get(`${API}${url}`)).body.code]).toEqual([url, 'invalid_range']);
    const longest = await t.as(DIRECTOR).get(`${API}/statements/income?from=2016-01-01&to=2026-01-08`);
    expect(longest.status).toBe(200);
    expect(longest.body).toMatchObject({ from: '2016-01-01', to: '2026-01-08', status: 'draft' });
  });

  it('one day is a valid range', async () => {
    expect((await statement('balance-sheet', { from: '2026-08-31', to: '2026-08-31' })).sections.length).toBeGreaterThan(0);
  });
});

describe('hostile query strings are refused with 400 and change nothing', () => {
  const hostile: Array<[string, string]> = [
    ['a SQL statement in from', `/statements/balance-sheet?from=${encodeURIComponent("2026-07-01'; DROP TABLE journal_entries; --")}&to=2026-08-31`],
    ['a SQL statement in to', `/statements/income?from=2026-07-01&to=${encodeURIComponent("2026-08-31' OR '1'='1")}`],
    ['a nonexistent day', '/statements/income?from=2026-02-30&to=2026-03-31'],
    ['a month instead of a day', '/statements/income?from=2026-07&to=2026-08'],
    ['a time instead of a day', '/statements/income?from=2026-07-01T00:00:00Z&to=2026-08-31'],
    ['no range at all', '/statements/balance-sheet'],
    ['only from', '/statements/balance-sheet?from=2026-07-01'],
    ['empty from and to', '/statements/balance-sheet?from=&to='],
    ['from given twice (an array)', '/statements/balance-sheet?from=2026-07-01&from=2026-07-02&to=2026-08-31'],
    ['from as a list', '/statements/balance-sheet?from[]=2026-07-01&to=2026-08-31'],
    ['from as an object', '/statements/balance-sheet?from[a]=2026-07-01&to=2026-08-31'],
    ['an unknown currency', '/statements/balance-sheet?from=2026-07-01&to=2026-08-31&currency=EUR'],
    ['a lower-case currency', '/statements/balance-sheet?from=2026-07-01&to=2026-08-31&currency=usd'],
    ['compare=yes', '/statements/balance-sheet?from=2026-07-01&to=2026-08-31&compare=yes'],
    ['compare=1', '/statements/balance-sheet?from=2026-07-01&to=2026-08-31&compare=1'],
    ['version=0', '/statements/balance-sheet?from=2026-07-01&to=2026-07-31&version=0'],
    ['version=-1', '/statements/balance-sheet?from=2026-07-01&to=2026-07-31&version=-1'],
    ['version=1.5', '/statements/balance-sheet?from=2026-07-01&to=2026-07-31&version=1.5'],
    ['version=abc', '/statements/balance-sheet?from=2026-07-01&to=2026-07-31&version=abc'],
    ['version=1e3', '/statements/balance-sheet?from=2026-07-01&to=2026-07-31&version=1e3'],
    ['a report type on the statements route', '/statements/trial-balance?from=2026-07-01&to=2026-08-31'],
    ['a statement type on the reports route', '/reports/balance-sheet?from=2026-07-01&to=2026-08-31'],
    ['an unknown statement type', '/statements/profit?from=2026-07-01&to=2026-08-31'],
    ['a path trick as the type', `/statements/${encodeURIComponent('../reports/trial-balance')}?from=2026-07-01&to=2026-08-31`],
    ['a SQL statement as the type', `/statements/${encodeURIComponent("balance-sheet';--")}?from=2026-07-01&to=2026-08-31`],
    ['the word snapshots with no month', '/statements/snapshots?from=2026-07-01&to=2026-08-31'],
    ['a SQL statement as accountId', `/reports/general-ledger?from=2026-07-01&to=2026-08-31&accountId=${encodeURIComponent("1' OR '1'='1")}`],
    ['by=drop', '/reports/profit-by-project?from=2026-07-01&to=2026-08-31&by=drop'],
    ['by given twice (an array)', '/reports/profit-by-project?from=2026-07-01&to=2026-08-31&by=client&by=project'],
    ['a snapshot month that is not a month', '/statements/snapshots/2026-13'],
    ['a snapshot month with text', '/statements/snapshots/july'],
    ['a snapshot month with a SQL statement', `/statements/snapshots/${encodeURIComponent("2026-07';--")}`],
  ];

  it.each(hostile)('%s', async (_name, url) => {
    const entries = await prisma.journalEntry.count();
    const res = await t.as(DIRECTOR).get(`${API}${url}`);
    expect([url, res.status]).toEqual([url, 400]);
    expect(JSON.stringify(res.body)).not.toMatch(/prisma|select |insert |pg_|stack|node_modules/i);
    expect(await prisma.journalEntry.count()).toBe(entries);
  });

  it('validation errors list their issues in the house shape', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/statements/balance-sheet?from=nope&to=2026-08-31&currency=EUR`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ statusCode: 400, message: 'Validation failed' });
    expect(res.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(['currency', 'from']);
  });

  it('unknown extra parameters are ignored; the books are still all there afterwards', async () => {
    const view = await statement('balance-sheet', JUL_AUG, '&foo=bar&__proto__=x&constructor[prototype][polluted]=yes');
    expect(lineNamed(view, 'Total assets').amount).toBe('2468500.00');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(await prisma.journalEntry.count({ where: { status: 'posted' } })).toBe(17);
  });

  it('a snapshot version that does not exist is 404 (a whole month with no snapshot, and a range that is not one month)', async () => {
    for (const url of [`/statements/balance-sheet${range(JULY, '&version=1')}`, `/statements/income${range(JULY, '&version=7')}`, `/statements/balance-sheet${range(JUL_AUG, '&version=1')}`]) {
      const res = await t.as(DIRECTOR).get(`${API}${url}`);
      expect([url, res.status, res.body.code]).toEqual([url, 404, 'not_found']);
    }
  });

  it('a month the books know nothing about has no snapshot list (404)', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/statements/snapshots/2031-01`);
    expect([res.status, res.body.code]).toEqual([404, 'not_found']);
  });
});

// ------------------------------------------------------------------------------------------------------------------------ access

describe('who may read: Finance, the Director and the Owner; everybody else gets 404', () => {
  const window = range(JUL_AUG);
  const reads = [
    ...STATEMENTS.map((type) => `/statements/${type}${window}`),
    ...REPORTS.map((type) => `/reports/${type}${window}`),
    `/statements/snapshots/2026-07`,
  ];

  it.each([[FINANCE], [DIRECTOR], [OWNER]])('%s reads every statement and report', async (who) => {
    for (const type of STATEMENTS) expect((await t.as(who).get(`${API}/statements/${type}${window}`)).status).toBe(200);
    for (const type of REPORTS) {
      const extra = type === 'general-ledger' ? `&accountId=${books.ids['1100']}` : '';
      expect([type, (await t.as(who).get(`${API}/reports/${type}${window}${extra}`)).status]).toEqual([type, 200]);
    }
    expect(lineNamed(await statement('balance-sheet', JUL_AUG, '', who), 'Total assets').amount).toBe('2468500.00');
  });

  it.each([[CTO], [DEV], [SALES]])('%s (no statements.view) gets 404, not 403, on every route, and each refusal is audited', async (who) => {
    const denied = () => prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: who }, reason: 'missing_permission' } });
    const before = await denied();
    for (const url of reads) {
      const res = await t.as(who).get(`${API}${url}`);
      expect([url, res.status, res.body]).toEqual([url, 404, { statusCode: 404, code: 'not_found', message: 'Not found' }]);
    }
    expect(await denied()).toBe(before + reads.length);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: 'access.denied', actor: { empId: who }, reason: 'missing_permission' }, orderBy: { occurredAt: 'desc' } });
    expect(row).toMatchObject({ targetType: 'route', outcome: 'denied', details: { missing: 'statements.view' } });
  });

  it('the CTO cannot reach the statements by guessing the ledger reports either way: the answer for a refused route is the same as for a missing one', async () => {
    const refused = await t.as(CTO).get(`${API}/statements/balance-sheet${window}`);
    const missing = await t.as(CTO).get(`${API}/statements/no-such-thing${window}`);
    expect(refused.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(refused.body).toEqual(missing.body);
  });

  it('without a session it is 401', async () => {
    await t.anonymous().get(`${API}/statements/balance-sheet${window}`).expect(401);
    await t.anonymous().get(`${API}/reports/trial-balance${window}`).expect(401);
    await t.anonymous().get(`${API}/statements/snapshots/2026-07`).expect(401);
  });

  it('a read writes no audit row, but every read is a sensitive-view activity record (finance linked, no amounts, no dates)', async () => {
    await recorder.flush();
    const auditBefore = await prisma.auditLog.count();
    const viewsBefore = await prisma.activityEvent.count({ where: { employee: { empId: FINANCE }, action: 'sensitive_view' } });
    await statement('balance-sheet', JUL_AUG, '&compare=true&currency=USD', FINANCE);
    await statement('cash-flow', JULY, '', FINANCE);
    await report('trial-balance', JUL_AUG, '', FINANCE);
    await report('general-ledger', JUL_AUG, `&accountId=${books.ids['1100']}`, FINANCE);
    await recorder.flush();
    expect(await prisma.auditLog.count()).toBe(auditBefore);
    const views = await prisma.activityEvent.findMany({ where: { employee: { empId: FINANCE }, action: 'sensitive_view' }, orderBy: { occurredAt: 'asc' } });
    expect(views.length).toBe(viewsBefore + 4);
    const mine = views.slice(-4);
    expect(mine.map((v) => v.description)).toEqual(['Viewed the balance sheet', 'Viewed the cash flow statement', 'Viewed the trial balance', 'Viewed the general ledger']);
    for (const v of mine) {
      expect(v).toMatchObject({ module: 'Statements', financeLinked: true, details: { category: 'finance_statement' } });
      expect(JSON.stringify(v)).not.toMatch(/2468500|1595000|2026-0[78]-/);
    }
    expect(mine.map((v) => (v.details as { route: string }).route)).toEqual(['GET /statements/:type', 'GET /statements/:type', 'GET /reports/:type', 'GET /reports/:type']);
  });

  it('a refused read is no sensitive view (nothing was seen)', async () => {
    await recorder.flush();
    const before = await prisma.activityEvent.count({ where: { employee: { empId: CTO }, action: 'sensitive_view' } });
    await t.as(CTO).get(`${API}/statements/balance-sheet${window}`).expect(404);
    await recorder.flush();
    expect(await prisma.activityEvent.count({ where: { employee: { empId: CTO }, action: 'sensitive_view' } })).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------------------------------ invoices and bills

describe('the aging and bills reports (they add invoices and bills to the books, so they come last)', () => {
  let clientA = '';
  let invoiceNumbers: string[] = [];

  it('unpaid invoices by age: two open invoices of client A (11 and 52 days old at 31 August) are one row with 2 invoices', async () => {
    const first = await makeInvoice(t, { issueDate: '2026-08-20', amount: '100000.00', partyName: 'Client A' });
    clientA = first.partyId;
    const second = await makeInvoice(t, { issueDate: '2026-07-10', amount: '50000.00', partyId: clientA });
    const paid = await makeInvoice(t, { issueDate: '2026-06-01', amount: '70000.00', partyName: 'Client B', pay: { date: '2026-06-20' } }); // fully paid: not on the report
    invoiceNumbers = [first.number, second.number, paid.number];

    const v = await report('ar-aging', JUL_AUG);
    expect(v.table?.columns.map((c) => c.key)).toEqual(['client', 'invoices', 'd0_30', 'd31_60', 'd61_90', 'd90_plus', 'total']);
    const row = GOLDEN_REPORTS.agingExample.row;
    expect(bodyRows(v)).toHaveLength(1);
    expect(bodyRows(v)[0]).toMatchObject({ id: clientA, tone: 'warning', cells: { client: 'Client A', invoices: row.invoices, d0_30: row.bucket0to30, d31_60: row.bucket31to60, d61_90: row.bucket61to90, d90_plus: row.bucket90plus, total: row.total } });
    expect(totalRow(v)?.cells).toMatchObject({ client: 'Total', invoices: 2, total: '150000.00' });
    expect(v.checks).toEqual([]);
  });

  it('"as at" the report day: on 15 August the invoice of 20 August does not exist yet, and the other one is 36 days old', async () => {
    const v = await report('ar-aging', { from: '2026-08-01', to: '2026-08-15' });
    expect(bodyRows(v)[0].cells).toMatchObject({ client: 'Client A', invoices: 1, d0_30: '0.00', d31_60: '50000.00', total: '50000.00' });
  });

  it('the aging report in USD converts each bucket and the total from the exact PKR amounts', async () => {
    const v = await report('ar-aging', JUL_AUG, '&currency=USD');
    expect(bodyRows(v)[0].cells).toMatchObject({ invoices: 2, d0_30: round2(dec('100000').div('281')).toFixed(2), d31_60: round2(dec('50000').div('281')).toFixed(2), total: round2(dec('150000').div('281')).toFixed(2) });
  });

  it('bills to pay: sorted by due day, with the wording of the day count, and the total outstanding', async () => {
    const vendor = (await t.as(FINANCE).post(`${API}/parties`).send({ kind: 'vendor', name: 'Vendor V', currency: 'PKR' }).expect(201)).body.id as string;
    const bills: Array<{ number: string }> = [];
    for (const [billDate, dueDate, total] of [
      ['2026-08-10', '2026-09-03', '5000.00'],
      ['2026-08-01', '2026-08-25', '12000.00'],
    ]) {
      const made = await t.as(FINANCE).post(`${API}/bills`).send({ partyId: vendor, billDate, dueDate, accountCode: '5300', description: `Bill due ${dueDate}`, total }).expect(201);
      await approveEntry(t, made.body.entryId);
      bills.push({ number: made.body.number });
    }
    const v = await report('ap-due', JUL_AUG);
    expect(v.table?.columns.map((c) => c.key)).toEqual(['number', 'vendor', 'due', 'when', 'outstanding']);
    expect(bodyRows(v).map((r) => [r.cells.number, r.cells.vendor, r.cells.due, r.cells.when, r.cells.outstanding, r.tone])).toEqual([
      [bills[1].number, 'Vendor V', '2026-08-25', '6 days overdue', '12000.00', 'danger'],
      [bills[0].number, 'Vendor V', '2026-09-03', 'In 3 days', '5000.00', 'warning'],
    ]);
    expect(totalRow(v)?.cells).toMatchObject({ vendor: 'Total', outstanding: '17000.00' });
  });

  it('the invoices and bills are in the statements as ordinary posted entries: receivables and payables moved, all six checks still pass', async () => {
    expect(invoiceNumbers).toHaveLength(3);
    const bs = await statement('balance-sheet', JUL_AUG);
    expect(lineNamed(bs, 'Accounts receivable').amount).toBe('300000.00'); // 150,000 from the golden entries + the two open invoices
    expect(bs.checks[0].pass).toBe(true);
    for (const type of STATEMENTS) expect([type, (await statement(type, JUL_AUG)).checks.every((c) => c.pass)]).toEqual([type, true]);
    expect((await report('trial-balance', JUL_AUG)).checks[0].pass).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------------------ invariants

/*
 * Identities that hold for ANY books, so they are checked last, on the books as the invoices and bills above left them (the golden
 * figures no longer apply there). They are the ones Module 11 relies on too: the same numbers reached by two routes must agree.
 */
describe('invariants the books keep whatever is in them (shared with Module 11)', () => {
  const AUGUST = { from: '2026-08-01', to: '2026-08-31' };
  const netProfitOf = async (r: { from: string; to: string }) => lineNamed(await statement('income', r), 'Net profit for the period').amount;
  const sumOf = (v: FinancialStatementView, column: string) => bodyRows(v).reduce((sum, r) => sum.plus(String(r.cells[column] ?? '0')), dec(0)).toFixed(2);
  const chart = async () => (await t.as(DIRECTOR).get(`${API}/accounts`).expect(200)).body as Array<{ id: string; code: string; group: string; isBank: boolean; statementRole: string | null; balance: string }>;

  it('profit by project: the rows add up to the net profit of the income statement, for the whole range, for July and for August', async () => {
    for (const r of [JUL_AUG, JULY, AUGUST]) {
      const net = await netProfitOf(r);
      const byProject = await report('profit-by-project', r);
      expect([r.from, r.to, sumOf(byProject, 'profit')]).toEqual([r.from, r.to, net]);
      expect(totalRow(byProject)?.cells.profit).toBe(net);
    }
  });

  it('profit by client: the rows add up to the same net profit (a cost with no client is in "No client")', async () => {
    for (const r of [JUL_AUG, JULY, AUGUST]) {
      const net = await netProfitOf(r);
      const byClient = await report('profit-by-project', r, '&by=client');
      expect([r.from, r.to, sumOf(byClient, 'profit')]).toEqual([r.from, r.to, net]);
      expect(totalRow(byClient)?.cells.profit).toBe(net);
    }
  });

  it('trial balance: debits equal credits, equal the trial balance of Module 9, and the posted ledger itself balances', async () => {
    const trial = await report('trial-balance', JUL_AUG);
    const total = totalRow(trial)!.cells;
    expect(total.debit).toBe(total.credit);
    expect(sumOf(trial, 'debit')).toBe(total.debit); // the rows add up to the total row
    expect(sumOf(trial, 'credit')).toBe(total.credit);
    const m9 = (await t.as(DIRECTOR).get(`${API}/ledger/reports/trial-balance?date=${JUL_AUG.to}`).expect(200)).body as { totalDebit: string; totalCredit: string; balanced: boolean };
    expect([m9.totalDebit, m9.totalCredit, m9.balanced]).toEqual([total.debit, total.credit, true]);
    // The posted totals are GROSS (every posted debit and every posted credit); the trial balance NETS each account first. So the two
    // pairs are not equal to each other, but each pair balances and both sides lose exactly the same amount to netting.
    const gross = await t.app.get(LedgerQueryService).postedTotals(JUL_AUG.to);
    expect(gross.debit.toFixed(2)).toBe(gross.credit.toFixed(2));
    expect(gross.debit.minus(dec(String(total.debit))).toFixed(2)).toBe(gross.credit.minus(dec(String(total.credit))).toFixed(2));
    expect(gross.debit.gte(dec(String(total.debit)))).toBe(true);
  });

  it('cash on the balance sheet, the closing cash of the cash flow and check 3 all equal the bank balances GET /accounts shows', async () => {
    const accounts = await chart();
    const cash = accounts.filter((a) => a.statementRole === 'cash');
    expect(cash.map((a) => a.code).sort()).toEqual(['1100', '1110']);
    expect(accounts.filter((a) => a.isBank).map((a) => a.code).sort()).toEqual(cash.map((a) => a.code).sort()); // a bank account is cash
    const banks = cash.reduce((sum, a) => sum.plus(a.balance), dec(0)).toFixed(2);
    const bs = await statement('balance-sheet', JUL_AUG);
    const onSheet = cash.reduce((sum, a) => sum.plus(allLines(bs).find((l) => l.accountId === a.id)?.amount ?? '0'), dec(0)).toFixed(2);
    expect(onSheet).toBe(banks);
    const flow = await statement('cash-flow', JUL_AUG);
    expect(amountOf(flow, 'cf:close')).toBe(banks);
    expect(flow.checks[0]).toMatchObject({ pass: true, left: { amount: banks }, right: { amount: banks } });
  });

  it('every asset, liability and equity line of the balance sheet equals the balance GET /accounts shows for that account; retained earnings carries the prior-year profit on top', async () => {
    const accounts = await chart();
    const bs = await statement('balance-sheet', JUL_AUG);
    const lines = allLines(bs).filter((l) => l.key.startsWith('acc:'));
    expect(lines.length).toBeGreaterThanOrEqual(10);
    for (const line of lines) {
      const account = accounts.find((a) => a.id === line.accountId)!;
      expect([account.code, ['asset', 'liability', 'equity'].includes(account.group)]).toEqual([account.code, true]);
      if (account.statementRole === 'retained_earnings') {
        const prior = await netProfitOf({ from: '2020-01-01', to: '2026-06-30' }); // the finance year before 1 July 2026
        expect([account.code, dec(line.amount).minus(account.balance).toFixed(2)]).toEqual([account.code, prior]);
      } else {
        expect([account.code, line.amount]).toEqual([account.code, account.balance]);
      }
    }
    // a line of the balance sheet for every account that has a balance on a balance-sheet group, and for no other
    const withBalance = accounts.filter((a) => ['asset', 'liability', 'equity'].includes(a.group) && !dec(a.balance).isZero()).map((a) => a.id);
    for (const id of withBalance) expect(lines.some((l) => l.accountId === id), id).toBe(true);
  });
});
