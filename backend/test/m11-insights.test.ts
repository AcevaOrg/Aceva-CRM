import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  insightArAgingViewSchema,
  insightCashViewSchema,
  insightDrillViewSchema,
  insightExpenseBreakdownViewSchema,
  insightKpisViewSchema,
  insightProfitByViewSchema,
  insightProfitTrendViewSchema,
  insightRevenueExpenseViewSchema,
  type FinancialStatementView,
  type InsightArAgingView,
  type InsightCashView,
  type InsightDrillView,
  type InsightExpenseBreakdownView,
  type InsightKpisView,
  type InsightProfitByView,
  type InsightProfitTrendView,
  type InsightRevenueExpenseView,
} from '@aceva/contracts';
import { invariantAging, invariantCash, invariantDisplay, invariantDrill, invariantExpenses, invariantProfit, invariantPostedTotals, usdDisplay, type InvariantResult } from '../src/analysis/rules/aggregation-rules';
import { InsightsService } from '../src/analysis/insights.service';
import { dec, round2 } from '../src/common/money';
import { addDays, pkInstant } from '../src/common/pakistan-time';
import { PermissionService } from '../src/access/permission.service';
import { LedgerQueryService } from '../src/finance/ledger-query.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { GOLDEN_ALL_ENTRIES, GOLDEN_JUL_AUG, GOLDEN_REPORTS, GOLDEN_UNPOSTED_ENTRY } from '../src/statements/rules/golden-fixtures';
import { StatementDataService } from '../src/statements/statement-data.service';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, makeClient, makeInvoice, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { leaveUnposted, loadGolden, type GoldenBooks } from './m10-support';

/**
 * Module 11, task B3d: the analysis graphs, `GET /insights/*` (design 4.3, 4.2 rules A1 to A7, 5.5), through the real endpoints. The books are
 * the golden entries of Module 10 (design 4.19, June to August 2026, with the OCI entry G17 and the three kinds of entry that are NOT posted)
 * plus a small September and October of our own. Every expected figure is worked out HERE by plain sums (comments below), never read from the
 * service, and every figure is also compared with the two other routes to the same number: Module 9's `LedgerQueryService` and Module 10's own
 * statements and reports (the "same numbers" rule, invariants I1 to I7).
 *
 * Today is fixed: the fake clock is set to 24 Nov 2026, 12:00 Pakistan time, BEFORE anybody signs in (so the cards and the default ranges do not
 * depend on the day the test runs). Every other date is explicit.
 *
 *   Golden (design 4.19)   Jun   G1 profit of the old year 100,000 revenue
 *                          Jul   revenue 400,000 + 278,000, exchange gain 2,500, costs salary 200,000, office 60,000, depreciation 7,500
 *                          Aug   exchange gain 500, loan interest 5,000 (a loss of 4,500)
 *                          cash  1,100,000 at 30 Jun, 1,790,500 at 31 Jul, 1,876,000 at 31 Aug
 *   Ours (Sep and Oct)     INV-A  1 Sep  100,000 (project P1, due 15 Sep, PAID in full on 10 Sep)
 *                          INV-B 20 Sep   60,000 (no project, due 5 Oct, unpaid)
 *                          12 Sep software refund 500 (cash in, a NEGATIVE expense account)      15 Sep office rent 12,345.67
 *                          25 Sep direct sale 20,000 to the client "Direct Client" (project P2)   26 Sep supplies 8,000 (a VENDOR on the line)
 *                          10 Oct salaries 150,000 (a month with no revenue: a loss)
 *   Not posted             draft, waiting and rejected entries of 9,999.00 on 12 Aug (they must change nothing)
 *
 *   Month     revenue     other     expenses      profit        cash at the end of the month
 *   2026-04         0.00     0.00         0.00          0.00             0.00
 *   2026-05         0.00     0.00         0.00          0.00             0.00
 *   2026-06   100,000.00     0.00         0.00    100,000.00     1,100,000.00
 *   2026-07   678,000.00 2,500.00   267,500.00    413,000.00     1,790,500.00
 *   2026-08         0.00   500.00     5,000.00     -4,500.00     1,876,000.00
 *   2026-09   180,000.00     0.00    19,845.67    160,154.33     1,976,154.33   (cash: +100,000 payment, +500 refund, -12,345.67, +20,000, -8,000)
 *   2026-10         0.00     0.00   150,000.00   -150,000.00     1,976,154.33
 *
 * The story: PKR is the default on every route; the series are exact, zero filled and negative where the month lost; the cards; the five
 * invariants against the ledger and Module 10; the display in USD with and without a saved rate; the aging as at a PAST day; every kind of
 * drill-down and its exact total; who may read (everybody else gets 404, audited); bad requests; and, LAST (it moves the clock), the
 * 10-minute idle rule.
 */
const TODAY = '2026-11-24';
const CTO = 'ACV-0004';
const SALES = 'ACV-0009';
const DEV = 'ACV-0006';
const LONG = 180_000;

const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' };

let t: TestApp;
let prisma: PrismaClient;
let db: PrismaService;
let books: GoldenBooks;
let ledger: LedgerQueryService;
let data: StatementDataService;
let insights: InsightsService;
const ids: { clientA: string; clientB: string; direct: string; vendor: string; invoiceA: string; invoiceB: string; entryA: string; entryB: string } = {
  clientA: '',
  clientB: '',
  direct: '',
  vendor: '',
  invoiceA: '',
  invoiceB: '',
  entryA: '',
  entryB: '',
};

// ------------------------------------------------------------------------------------------------------------------ exact money (cents)

const cents = (amount: string): bigint => {
  const negative = amount.startsWith('-');
  const [whole, fraction = ''] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(`${fraction}00`.slice(0, 2));
  return negative ? -value : value;
};
const text = (c: bigint): string => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;
const sum = (...amounts: string[]): string => text(amounts.reduce((s, a) => s + cents(a), 0n));
const neg = (amount: string): string => text(-cents(amount));
/** USD as the graphs print it: round2(PKR / rate), half away from zero. */
const usd = (pkr: string, rate: string): string => round2(dec(pkr).div(dec(rate))).toFixed(2);

// ------------------------------------------------------------------------------------------------------------------ the plan (hand-worked)

const MONTHS = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
const PLAN = {
  revenue: ['0.00', '0.00', '100000.00', '678000.00', '0.00', '180000.00', '0.00'],
  otherIncome: ['0.00', '0.00', '0.00', '2500.00', '500.00', '0.00', '0.00'],
  expenses: ['0.00', '0.00', '0.00', '267500.00', '5000.00', '19845.67', '150000.00'],
  profit: ['0.00', '0.00', '100000.00', '413000.00', '-4500.00', '160154.33', '-150000.00'],
  cash: ['0.00', '0.00', '1100000.00', '1790500.00', '1876000.00', '1976154.33', '1976154.33'],
};
const planAt = (month: string) => MONTHS.indexOf(month);

/** The windows the invariants are checked on. */
const WINDOWS = [
  { name: 'July to August', from: '2026-07-01', to: '2026-08-31' },
  { name: 'July', from: '2026-07-01', to: '2026-07-31' },
  { name: 'August', from: '2026-08-01', to: '2026-08-31' },
  { name: 'June to October', from: '2026-06-01', to: '2026-10-31' },
  { name: 'a range that starts and ends inside a month', from: '2026-07-10', to: '2026-09-18' },
  { name: 'the whole life of the books to today', from: '2026-01-01', to: TODAY },
];

// ------------------------------------------------------------------------------------------------------------------ requests

const qs = (params: Record<string, string | number | undefined>): string => {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};
const read = async <T>(path: string, params: Record<string, string | number | undefined> = {}, who: string = DIRECTOR): Promise<T> => {
  const url = `${API}${path}${qs(params)}`;
  const res = await t.as(who).get(url);
  expect(res.status, `${who} GET ${url}: ${JSON.stringify(res.body).slice(0, 400)}`).toBe(200);
  return res.body as T;
};
const refusal = (path: string, params: Record<string, string | number | undefined>, who: string = DIRECTOR) => t.as(who).get(`${API}${path}${qs(params)}`);

const kpis = (params = {}, who?: string) => read<InsightKpisView>('/insights/kpis', params, who);
const revenueExpense = (params = {}, who?: string) => read<InsightRevenueExpenseView>('/insights/revenue-expense', params, who);
const profitTrend = (params = {}, who?: string) => read<InsightProfitTrendView>('/insights/profit-trend', params, who);
const cash = (params = {}, who?: string) => read<InsightCashView>('/insights/cash', params, who);
const breakdown = (params = {}, who?: string) => read<InsightExpenseBreakdownView>('/insights/expense-breakdown', params, who);
const aging = (params = {}, who?: string) => read<InsightArAgingView>('/insights/ar-aging', params, who);
const profitBy = (params = {}, who?: string) => read<InsightProfitByView>('/insights/profit-by-project', params, who);
type LineDrill = Exclude<InsightDrillView, { kind: 'aging-bucket' }>;
type InvoiceDrill = Extract<InsightDrillView, { kind: 'aging-bucket' }>;
/** A drill-down of ledger lines (every kind but the aging bucket). */
const drill = async (params: Record<string, string | number | undefined>, who?: string): Promise<LineDrill> => {
  const view = await read<InsightDrillView>('/insights/drill', params, who);
  if (view.kind === 'aging-bucket') throw new Error('A list of ledger lines was expected, not invoices');
  return view;
};
/** The invoices of one aging bucket. */
const invoicesOf = async (params: Record<string, string | number | undefined>, who?: string): Promise<InvoiceDrill> => {
  const view = await read<InsightDrillView>('/insights/drill', { ...params, kind: 'aging-bucket' }, who);
  if (view.kind !== 'aging-bucket') throw new Error('A list of invoices was expected');
  return view;
};

// Module 10, read through its real endpoints
const range = (r: { from: string; to: string }) => ({ from: r.from, to: r.to });
const statement = (type: string, r: { from: string; to: string }, extra: Record<string, string> = {}) => read<FinancialStatementView>(`/statements/${type}`, { ...range(r), ...extra });
const report = (type: string, r: { from: string; to: string }, extra: Record<string, string> = {}) => read<FinancialStatementView>(`/reports/${type}`, { ...range(r), ...extra });
const lineAmount = (v: FinancialStatementView, label: string, fallback = '0.00'): string => v.sections.flatMap((s) => s.lines).find((l) => l.label === label)?.amount ?? fallback;
const lineByCode = (v: FinancialStatementView, code: string): string | undefined => v.sections.flatMap((s) => s.lines).find((l) => l.code === code)?.amount;
const lineByKey = (v: FinancialStatementView, key: string): string | undefined => v.sections.flatMap((s) => s.lines).find((l) => l.key === key)?.amount;
const tableTotal = (v: FinancialStatementView) => v.table!.rows.find((r) => r.isTotal)!.cells;

const expectInvariant = (result: InvariantResult): void => {
  expect(result.message, result.message ?? '').toBeNull();
  expect(result.ok).toBe(true);
};

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(pkInstant(TODAY, 12 * 60)); // 24 Nov 2026, noon in Pakistan: set BEFORE signing in, so every session starts at this moment
  await t.signInAll();
  prisma = createTestPrisma();
  db = t.app.get(PrismaService);
  ledger = t.app.get(LedgerQueryService);
  data = t.app.get(StatementDataService);
  insights = t.app.get(InsightsService);

  // the golden books of Module 10 (G1 to G18 incl. the OCI entry), then the entries that are NOT posted: they must change no figure
  books = await loadGolden(t, { entries: GOLDEN_ALL_ENTRIES });
  for (const state of ['draft', 'pending', 'rejected'] as const) await leaveUnposted(t, books, GOLDEN_UNPOSTED_ENTRY, state);

  // September and October of our own
  ids.clientA = await makeClient(t, 'Insight Client A');
  ids.clientB = await makeClient(t, 'Insight Client B');
  ids.direct = await makeClient(t, 'Direct Client');
  ids.vendor = ((await t.as(FINANCE).post(`${API}/parties`).send({ kind: 'vendor', name: 'Insight Vendor', currency: 'PKR' }).expect(201)).body as { id: string }).id;
  const invoiceA = await makeInvoice(t, { issueDate: '2026-09-01', dueDate: '2026-09-15', amount: '100000.00', partyId: ids.clientA, projectId: books.projects.P1, pay: { date: '2026-09-10' } });
  const invoiceB = await makeInvoice(t, { issueDate: '2026-09-20', dueDate: '2026-10-05', amount: '60000.00', partyId: ids.clientB });
  ids.invoiceA = invoiceA.id;
  ids.invoiceB = invoiceB.id;
  ids.entryA = invoiceA.entryId;
  ids.entryB = invoiceB.entryId;
  await postEntry(t, { date: '2026-09-12', memo: 'Software refund', lines: [{ account: '1100', debit: '500.00' }, { account: '5300', credit: '500.00' }] });
  await postEntry(t, { date: '2026-09-15', memo: 'Office rent', lines: pair('12345.67', '5200') });
  await postEntry(t, {
    date: '2026-09-25',
    memo: 'Direct sale',
    projectId: books.projects.P2,
    lines: [
      { account: '1100', debit: '20000.00' },
      { account: '4100', credit: '20000.00', partyId: ids.direct },
    ],
  });
  await postEntry(t, {
    date: '2026-09-26',
    memo: 'Office supplies from a vendor',
    lines: [
      { account: '5200', debit: '8000.00', partyId: ids.vendor },
      { account: '1100', credit: '8000.00' },
    ],
  });
  await postEntry(t, { date: '2026-10-10', memo: 'October salaries', lines: pair('150000.00', '5100', '2200') });
}, 900000);

afterAll(async () => {
  insights.drillLimit = 1000;
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ the plan checks itself

describe('the hand-worked plan', () => {
  it('adds up: profit is revenue plus other income minus expenses in every month, and the books hold what the plan says (a sanity check of the oracle itself)', () => {
    MONTHS.forEach((_, i) => expect(sum(PLAN.revenue[i], PLAN.otherIncome[i], neg(PLAN.expenses[i]))).toBe(PLAN.profit[i]));
    expect(sum(...PLAN.profit)).toBe('518654.33');
    expect(PLAN.cash[planAt('2026-09')]).toBe(sum(PLAN.cash[planAt('2026-08')], '100000.00', '500.00', '-12345.67', '20000.00', '-8000.00'));
  });
});

// ------------------------------------------------------------------------------------------------------------------ PKR is the default

const ROUTES: Array<{ name: string; path: string; params: Record<string, string>; schema: { parse: (v: unknown) => unknown } }> = [
  { name: 'kpis', path: '/insights/kpis', params: {}, schema: insightKpisViewSchema },
  { name: 'revenue-expense', path: '/insights/revenue-expense', params: { from: '2026-06-01', to: '2026-10-31' }, schema: insightRevenueExpenseViewSchema },
  { name: 'profit-trend', path: '/insights/profit-trend', params: { from: '2026-06-01', to: '2026-10-31' }, schema: insightProfitTrendViewSchema },
  { name: 'cash', path: '/insights/cash', params: { from: '2026-06-01', to: '2026-10-31' }, schema: insightCashViewSchema },
  { name: 'expense-breakdown', path: '/insights/expense-breakdown', params: { from: '2026-06-01', to: '2026-10-31' }, schema: insightExpenseBreakdownViewSchema },
  { name: 'ar-aging', path: '/insights/ar-aging', params: { to: '2026-09-30' }, schema: insightArAgingViewSchema },
  { name: 'profit-by-project', path: '/insights/profit-by-project', params: { from: '2026-06-01', to: '2026-10-31' }, schema: insightProfitByViewSchema },
  { name: 'drill', path: '/insights/drill', params: { kind: 'profit-month', key: '2026-07', from: '2026-06-01', to: '2026-10-31' }, schema: insightDrillViewSchema },
];

describe('PKR is the default on every route (the currency rule): PKR, rate 1.000000, no rate day, no separate PKR copy; every answer fits its contract', () => {
  for (const route of ROUTES) {
    it(`GET ${route.path}: no currency means PKR, ?currency=PKR is the same answer, the contract accepts it, and no browser or proxy keeps it`, async () => {
      const url = `${API}${route.path}${qs(route.params)}`;
      const plain = await t.as(DIRECTOR).get(url);
      expect([route.name, plain.status]).toEqual([route.name, 200]);
      expect(plain.body).toMatchObject({ currency: 'PKR', rate: '1.000000', rateDate: null });
      if (route.name !== 'drill') expect(plain.body.pkr).toBeNull();
      expect(plain.headers['cache-control']).toBe('private, no-store');
      expect(() => route.schema.parse(plain.body)).not.toThrow();
      const explicit = await t.as(DIRECTOR).get(`${url}${url.includes('?') ? '&' : '?'}currency=PKR`);
      expect(explicit.status).toBe(200);
      expect(explicit.body).toEqual(plain.body);
      if (route.name !== 'drill') expect(JSON.stringify(plain.body)).not.toMatch(/\$|USD/); // no dollar sign anywhere unless USD was asked for (a drill line may name a USD entry)
    });
  }
});

// ------------------------------------------------------------------------------------------------------------------ the series

describe('revenue and expenses by month: exact to the paisa, zero filled, a loss stays negative', () => {
  const RANGE = { from: '2026-04-01', to: '2026-10-31' };

  it('April to October: seven months, the plan figure in every parallel array, empty months are 0.00 (not missing), and the three negative-or-empty cases', async () => {
    const v = await revenueExpense(RANGE);
    expect(v.months).toEqual(MONTHS);
    expect(v.revenue).toEqual(PLAN.revenue);
    expect(v.otherIncome).toEqual(PLAN.otherIncome);
    expect(v.expenses).toEqual(PLAN.expenses);
    expect(v.profit).toEqual(PLAN.profit);
    expect(v.profit[planAt('2026-08')]).toBe('-4500.00'); // August: only an exchange gain of 500 against interest of 5,000
    expect(v.profit[planAt('2026-10')]).toBe('-150000.00'); // October: salaries and no revenue
    expect([v.revenue[0], v.expenses[0], v.profit[0], v.revenue[1], v.expenses[1], v.profit[1]]).toEqual(Array(6).fill('0.00')); // April and May hold no entry
  });

  it('profit-trend is the profit array of the same figures; the cash series is the plan at every month end (April and May are 0.00, June has the opening 1,100,000.00)', async () => {
    const trend = await profitTrend(RANGE);
    expect(trend.months).toEqual(MONTHS);
    expect(trend.profit).toEqual(PLAN.profit);
    const c = await cash(RANGE);
    expect(c.months).toEqual(MONTHS);
    expect(c.cash).toEqual(PLAN.cash);
  });

  it('the draft, the waiting and the rejected entry of 9,999.00 on 12 August change nothing (August expenses are only the 5,000.00 interest, cash is the golden 1,876,000.00)', async () => {
    const v = await revenueExpense({ from: '2026-08-01', to: '2026-08-31' });
    expect([v.months, v.expenses, v.profit]).toEqual([['2026-08'], ['5000.00'], ['-4500.00']]);
    expect((await cash({ from: '2026-08-01', to: '2026-08-31' })).cash).toEqual(['1876000.00']);
    expect(await prisma.journalEntry.count({ where: { status: { in: ['draft', 'pending_approval', 'rejected'] } } })).toBeGreaterThanOrEqual(3);
  });

  it('a range with no entry at all (before the books begin) is all zeros, month by month, for every series', async () => {
    const empty = { from: '2025-01-15', to: '2025-04-10' };
    const v = await revenueExpense(empty);
    expect(v.months).toEqual(['2025-01', '2025-02', '2025-03', '2025-04']);
    for (const key of ['revenue', 'otherIncome', 'expenses', 'profit'] as const) expect([key, v[key]]).toEqual([key, Array(4).fill('0.00')]);
    expect((await cash(empty)).cash).toEqual(Array(4).fill('0.00'));
    const b = await breakdown(empty);
    expect(b).toMatchObject({ total: '0.00', notShown: '0.00', slices: [] });
    const p = await profitBy(empty);
    expect(p.rows).toEqual([]);
    expect(p.untagged).toMatchObject({ key: null, revenue: '0.00', costs: '0.00', profit: '0.00' });
  });

  it('a range that starts and ends inside a month holds only its own days: 10 July to 15 August (the first and the last month are partial)', async () => {
    // July 10..31: revenue G4 278,000; exchange gain 2,500 (G12, 31 Jul); costs G6 60,000 + G7 200,000 + G11 7,500; profit 13,000
    // Aug 1..15: loan interest 5,000 only (the exchange gain of 500 is dated 31 Aug)
    const r = { from: '2026-07-10', to: '2026-08-15' };
    const v = await revenueExpense(r);
    expect(v.months).toEqual(['2026-07', '2026-08']);
    expect(v.revenue).toEqual(['278000.00', '0.00']);
    expect(v.otherIncome).toEqual(['2500.00', '0.00']);
    expect(v.expenses).toEqual(['267500.00', '5000.00']);
    expect(v.profit).toEqual(['13000.00', '-5000.00']);
    // cash: 31 Jul 1,790,500; then 3 Aug -60,000, 10 Aug -5,000, 15 Aug -50,000 = 1,675,500 at 15 Aug (the last month ends at `to`)
    expect((await cash(r)).cash).toEqual(['1790500.00', '1675500.00']);
  });

  it('the default range is the last six calendar months up to today (June to November 2026 at the fixed day 24 Nov): the months come back without asking', async () => {
    const v = await revenueExpense();
    expect(v.months).toEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    expect(v.profit).toEqual([...PLAN.profit.slice(2), '0.00']); // November holds nothing yet
    expect((await cash()).cash).toEqual([...PLAN.cash.slice(2), '1976154.33']);
  });

  it('each month on its own equals the same month inside a longer range (a month never depends on the range around it)', async () => {
    for (const month of ['2026-07', '2026-08', '2026-09']) {
      const first = `${month}-01`;
      const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
      const single = await revenueExpense({ from: first, to: last });
      expect([month, single.profit[0], single.revenue[0], single.expenses[0]]).toEqual([month, PLAN.profit[planAt(month)], PLAN.revenue[planAt(month)], PLAN.expenses[planAt(month)]]);
    }
  });
});

describe('the exchange gain is other income, the OCI entry never reaches profit, the bank accounts are cash', () => {
  it('July to August: revenue 678,000.00 (the exchange gain of 3,000.00 is NOT in it), other income 3,000.00, expenses 272,500.00, profit 408,500.00 (the golden figure)', async () => {
    const v = await revenueExpense({ from: '2026-07-01', to: '2026-08-31' });
    expect([sum(...v.revenue), sum(...v.otherIncome), sum(...v.expenses), sum(...v.profit)]).toEqual(['678000.00', '3000.00', '272500.00', GOLDEN_JUL_AUG.income.totals.netProfit]);
    expect(GOLDEN_JUL_AUG.income.totals.netProfit).toBe('408500.00');
  });

  it('the equipment surplus of G17 (20,000.00 to the OCI reserve, 25 Aug) is in no profit, no revenue and no cash figure', async () => {
    const august = await revenueExpense({ from: '2026-08-01', to: '2026-08-31' });
    expect([august.revenue, august.otherIncome, august.expenses, august.profit]).toEqual([['0.00'], ['500.00'], ['5000.00'], ['-4500.00']]);
    const lines = await drill({ kind: 'profit-month', key: '2026-08', from: '2026-08-01', to: '2026-08-31' });
    expect(lines.items.map((i) => i.accountCode).sort()).toEqual(['4900', '5860']);
    const row = await prisma.journalEntry.findFirstOrThrow({ where: { description: { contains: 'Equipment revaluation' } }, select: { status: true } });
    expect(row.status).toBe('posted');
  });

  it('cash is the two bank accounts together: the PKR account 1,595,000.00 and the USD account 281,000.00 at 31 August', async () => {
    const c = await cash({ from: '2026-07-01', to: '2026-08-31' });
    expect(c.cash).toEqual(['1790500.00', '1876000.00']);
    expect(GOLDEN_JUL_AUG.balanceSheet.totals.cash).toBe('1876000.00');
  });
});

// ------------------------------------------------------------------------------------------------------------------ the invariants

describe('the invariants I1 to I7: a graph, the ledger and the statements of Module 10 give the same number', () => {
  const ledgerProfit = async (from: string, to: string): Promise<string> => {
    const accounts = await prisma.ledgerAccount.findMany({ select: { id: true, group: true } });
    const balances = await ledger.balances({ from, to });
    let total = dec(0);
    for (const a of accounts) {
      const b = balances.get(a.id);
      if (!b) continue;
      if (a.group === 'income') total = total.plus(b.baseCredit).minus(b.baseDebit);
      if (a.group === 'expense') total = total.minus(b.baseDebit).plus(b.baseCredit);
    }
    return total.toFixed(2);
  };

  for (const w of WINDOWS) {
    it(`I1 profit, ${w.name}: the months add up to the range, the range is the net profit of Module 10's income statement and of Module 9's ledger, and the projects and the clients (with the untagged) add up to it`, async () => {
      const months = await revenueExpense(w);
      const trend = await profitTrend(w);
      expect(trend.profit).toEqual(months.profit);
      const monthly = months.profit;
      const rangeProfit = (await data.pnl(db, w.from, w.to)).profit.toFixed(2);
      const income = await statement('income', w);
      const net = lineAmount(income, 'Net profit for the period');
      const byProject = await profitBy({ ...w, by: 'project' });
      const byClient = await profitBy({ ...w, by: 'client' });
      expectInvariant(
        invariantProfit({
          monthly,
          range: rangeProfit,
          statementNetProfit: net,
          byProject: { rows: byProject.rows.map((r) => ({ ...r, key: r.key, revenue: dec(r.revenue), costs: dec(r.costs), profit: dec(r.profit) })), untagged: { ...byProject.untagged, revenue: dec(byProject.untagged.revenue), costs: dec(byProject.untagged.costs), profit: dec(byProject.untagged.profit) } },
          byClient: { rows: byClient.rows.map((r) => ({ ...r, key: r.key, revenue: dec(r.revenue), costs: dec(r.costs), profit: dec(r.profit) })), untagged: { ...byClient.untagged, revenue: dec(byClient.untagged.revenue), costs: dec(byClient.untagged.costs), profit: dec(byClient.untagged.profit) } },
        }),
      );
      expect(sum(...monthly)).toBe(net);
      expect(rangeProfit).toBe(net);
      expect(await ledgerProfit(w.from, w.to)).toBe(net);
      // and the pieces: revenue and the exchange line of the income statement, the costs of the profit report of Module 9
      expect(sum(...months.revenue)).toBe(lineAmount(income, 'Total revenue'));
      expect(sum(...months.otherIncome)).toBe(lineAmount(income, 'Exchange gain or loss'));
      const projectReport = await report('profit-by-project', w);
      expect(sum(...months.expenses)).toBe(tableTotal(projectReport).costs);
    });

    it(`I1 by project and by client, ${w.name}: each row is the row of Module 9's ledger query (revenue, costs, profit), and the untagged group is the "No project" or "No client" row`, async () => {
      for (const by of ['project', 'client'] as const) {
        const mine = await profitBy({ ...w, by });
        const m9 = by === 'project' ? await ledger.profitByProject(w.from, w.to) : await ledger.profitByClient(w.from, w.to);
        const shown = (r: { revenue: string; costs: string; profit: string }) => [r.revenue, r.costs, r.profit];
        const tagged = m9.rows.filter((r) => r.id !== null);
        expect(mine.rows.map((r) => [r.key, ...shown(r)]).sort()).toEqual(tagged.map((r) => [r.id, r.income, r.expense, r.profit]).sort());
        const none = m9.rows.find((r) => r.id === null);
        expect(shown(mine.untagged)).toEqual(none ? [none.income, none.expense, none.profit] : ['0.00', '0.00', '0.00']);
        expect(mine.untagged.label).toBe(by === 'project' ? 'No project' : 'No client');
        // sorted high to low, ties by label, the untagged group never a bar
        const profits = mine.rows.map((r) => cents(r.profit));
        expect(profits).toEqual([...profits].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)));
      }
    });

    it(`I2 expenses, ${w.name}: the months, the slices plus what is not shown, the breakdown total, Module 10's costs and the 12 slices of the largest accounts all agree`, async () => {
      const months = await revenueExpense(w);
      const b = await breakdown({ ...w, top: 12 });
      const projectReport = await report('profit-by-project', w);
      expectInvariant(invariantExpenses({ monthly: months.expenses, breakdown: { slices: b.slices.map((s) => s.amount), notShown: b.notShown, total: b.total }, statementExpenses: tableTotal(projectReport).costs }));
      expect(b.total).toBe(sum(...months.expenses));
      // each slice is the account's own line of the income statement (a cost is negative there)
      const income = await statement('income', w);
      for (const s of b.slices) expect([s.code, s.amount]).toEqual([s.code, neg(lineByCode(income, s.code!)!)]);
    });

    it(`I3 cash, ${w.name}: cash at the last day is the sum of the bank balances of Module 9, the closing cash of the cash flow, and the cash on the balance sheet`, async () => {
      const c = await cash(w);
      const last = c.cash[c.cash.length - 1];
      const banks = await prisma.ledgerAccount.findMany({ where: { isBank: true }, select: { id: true } });
      const balances = await ledger.balances({ to: w.to }, banks.map((b) => b.id));
      const bankBalances = [...balances.values()].map((b) => b.baseDebit.minus(b.baseCredit));
      const cashFlow = await statement('cash-flow', w);
      expectInvariant(invariantCash({ cashAt: last, bankBalances, balanceSheetCash: cashFlow.checks[0].right.amount, cashFlowClosing: lineByKey(cashFlow, 'cf:close') }));
      expect((await data.cashAt(db, w.to)).toFixed(2)).toBe(last);
      expect(cashFlow.checks[0].pass).toBe(true);
    });
  }

  it('I4 unpaid invoices: the aging total is the total of its buckets, of the invoices of the drill lists, of Module 10\'s ar-aging report and of the ledger of Module 9, on several days', async () => {
    for (const day of ['2026-08-31', '2026-09-05', '2026-09-10', '2026-09-30', '2026-10-31', TODAY]) {
      const a = await aging({ to: day });
      const m9 = await ledger.receivablesAging(day);
      const reportView = await report('ar-aging', { from: '2026-01-01', to: day });
      const invoices: string[] = [];
      for (const bucket of a.buckets) {
        const d = await invoicesOf({ key: bucket.key, to: day });
        invoices.push(...d.items.map((i) => i.open));
        expect([day, bucket.key, d.total.pkr, d.count]).toEqual([day, bucket.key, bucket.amount, bucket.count]);
      }
      const summary = { total: dec(a.total), buckets: a.buckets.map((b) => ({ ...b, amount: dec(b.amount) })), items: invoices.map((open) => ({ open: dec(open) })) };
      expectInvariant(invariantAging({ aging: summary as never, statementTotal: tableTotal(reportView).total, kpiUnpaid: day === TODAY ? (await kpis()).unpaidInvoices : null }));
      expect([day, a.total]).toEqual([day, m9.total]);
      expect([day, a.buckets.map((b) => b.amount)]).toEqual([day, m9.buckets.map((b) => b.amount)]);
      expect([day, a.buckets.map((b) => b.count)]).toEqual([day, m9.buckets.map((b) => b.count)]);
      expect([day, a.openCount]).toEqual([day, m9.items.length]);
      expect((await data.receivables(db, day)).total.toFixed(2)).toBe(m9.total);
    }
  });

  it('I6 the posted totals: the gross debit and credit of every posted line are equal, and equal the posted totals of the ledger (the figure the month-close check uses)', async () => {
    const lines = await read<{ totals: { debit: string; credit: string } }>('/ledger/rows', { from: '2026-01-01', to: '2026-12-31', pageSize: 10 });
    const posted = await ledger.postedTotals('2026-12-31');
    expectInvariant(invariantPostedTotals({ debit: lines.totals.debit, credit: lines.totals.credit, postedDebit: posted.debit, postedCredit: posted.credit }));
    expect(lines.totals.debit).toBe(lines.totals.credit);
  });

  it('I7 the display: in USD every shown figure is round2(its own PKR figure / the rate), the parts differ from a shown total only by their own rounding', async () => {
    const window = { from: '2026-06-01', to: '2026-08-31' };
    const pkr = await breakdown({ ...window, top: 12 });
    const shown = await breakdown({ ...window, top: 12, currency: 'USD' });
    expectInvariant(invariantDisplay({ pkrTotal: pkr.total, display: usdDisplay('281', '2026-08-31'), shownTotal: shown.total, shownParts: shown.slices.map((s) => s.amount) }));
    expect(shown.total).toBe(usd(pkr.total, '281'));
  });
});

// ------------------------------------------------------------------------------------------------------------------ the cards

describe('the five KPI cards (today is 24 November 2026)', () => {
  it('this month so far is empty, against October 1 to 24: no revenue to compare (null), expenses -100.0%, profit +100.0% (from a loss of 150,000.00 to nothing), cash unchanged, one unpaid invoice that is overdue', async () => {
    const k = await kpis();
    expect(k).toMatchObject({
      asOf: TODAY,
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      pkr: null,
      cash: '1976154.33', // every bank movement up to today
      cashDelta: 0, // the same as at the end of October (nothing moved in November)
      revenue: '0.00',
      revenueDelta: null, // October 1..24 had no revenue: nothing to compare with (the base is under 0.50)
      expenses: '0.00',
      expensesDelta: -100, // 150,000.00 on 10 October
      profit: '0.00',
      profitDelta: 100, // from -150,000.00 to 0.00: a change against a negative base uses its absolute value
      unpaidInvoices: '60000.00', // INV-B: INV-A was paid on 10 September
      unpaidCount: 1,
      overdueCount: 1, // due 5 October, before today
    });
    expect(() => insightKpisViewSchema.parse(k)).not.toThrow();
  });

  it('the cards are the series for the same days: this month so far equals pnl of the first of the month to today, the same days last month equal pnl of 1 to 24 October', async () => {
    const k = await kpis();
    const now = await data.pnl(db, '2026-11-01', TODAY);
    const before = await data.pnl(db, '2026-10-01', '2026-10-24');
    expect([k.revenue, k.expenses, k.profit]).toEqual([now.revenue.toFixed(2), now.expenses.toFixed(2), now.profit.toFixed(2)]);
    expect(before.expenses.toFixed(2)).toBe('150000.00');
    const october = await revenueExpense({ from: '2026-10-01', to: '2026-10-24' });
    expect([october.expenses[0], october.profit[0]]).toEqual(['150000.00', '-150000.00']);
  });

  it('the cash card is the cash series at today and the unpaid card is the aging at today (the same functions, so the cards cannot drift from the graphs)', async () => {
    const k = await kpis();
    expect(k.cash).toBe((await cash({ from: '2026-11-01', to: TODAY })).cash[0]);
    const a = await aging();
    expect([k.unpaidInvoices, k.unpaidCount, k.overdueCount]).toEqual([a.total, a.openCount, a.overdueCount]);
    expect(a.asOf).toBe(TODAY);
  });

  it('an invoice due today is not overdue yet, and the count of overdue invoices never exceeds the open ones', async () => {
    const k = await kpis();
    expect(k.overdueCount).toBeLessThanOrEqual(k.unpaidCount);
    const aged = await aging({ to: '2026-10-05' }); // INV-B is due on 5 October: due today, not overdue
    expect([aged.openCount, aged.overdueCount]).toEqual([1, 0]);
    expect((await aging({ to: '2026-10-06' })).overdueCount).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------------------------ USD

describe('USD is an optional display at one saved rate; PKR stays the truth', () => {
  const WIDE = { from: '2026-06-01', to: '2026-08-31' };

  it('with a rate saved (281.00 on 31 August): every figure is round2(its PKR figure / 281), the answer says the rate and its day and carries the PKR figures', async () => {
    const pkr = await revenueExpense(WIDE);
    const v = await revenueExpense({ ...WIDE, currency: 'USD' });
    expect(v).toMatchObject({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31', months: ['2026-06', '2026-07', '2026-08'] });
    expect(v.profit).toEqual(PLAN.profit.slice(2, 5).map((p) => usd(p, '281')));
    expect(v.profit[1]).toBe('1469.75'); // 413,000.00 / 281
    expect(v.profit[2]).toBe('-16.01'); // -4,500.00 / 281, half away from zero
    const { pkr: copy, ...shown } = v;
    expect(copy).toEqual({ months: pkr.months, revenue: pkr.revenue, otherIncome: pkr.otherIncome, expenses: pkr.expenses, profit: pkr.profit });
    expect(() => insightRevenueExpenseViewSchema.parse(v)).not.toThrow(); // the contract itself re-checks every conversion
    expect(shown.revenue).toEqual(pkr.revenue.map((x) => usd(x, '281')));
  });

  it('the rate is the latest one on or before the LAST day of the answer: to 30 August uses the rate of 31 July (280.50), to 31 August uses 281.00', async () => {
    const early = await revenueExpense({ from: '2026-07-01', to: '2026-08-30', currency: 'USD' });
    expect([early.rate, early.rateDate]).toEqual(['280.500000', '2026-07-31']);
    expect(early.profit[0]).toBe(usd('413000.00', '280.5'));
    const late = await revenueExpense({ from: '2026-07-01', to: '2026-08-31', currency: 'USD' });
    expect([late.rate, late.rateDate]).toEqual(['281.000000', '2026-08-31']);
  });

  it('every route converts from the exact PKR figures and the contract accepts it (KPI cards, the six graphs and the drill-down)', async () => {
    const rate = '281';
    const window = { from: '2026-07-01', to: '2026-08-31' };
    const k = await kpis({ currency: 'USD' });
    expect(k).toMatchObject({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31' }); // the latest rate saved on or before today
    expect(k.pkr?.cash).toBe('1976154.33');
    expect(k.cash).toBe(usd('1976154.33', k.rate));
    expect(() => insightKpisViewSchema.parse(k)).not.toThrow();
    const trend = await profitTrend({ ...window, currency: 'USD' });
    expect(trend.profit).toEqual([usd('413000.00', rate), usd('-4500.00', rate)]);
    const c = await cash({ ...window, currency: 'USD' });
    expect(c.cash).toEqual([usd('1790500.00', rate), usd('1876000.00', rate)]);
    const b = await breakdown({ ...window, currency: 'USD', top: 12 });
    expect(b.total).toBe(usd('272500.00', rate)); // 969.75: the total from the exact total, not the sum of the rounded slices
    expect(() => insightExpenseBreakdownViewSchema.parse(b)).not.toThrow();
    const p = await profitBy({ ...window, currency: 'USD', by: 'project' });
    expect(p.rows.map((r) => r.profit)).toEqual([usd('340000.00', rate), usd('278000.00', rate)]);
    expect(p.untagged.profit).toBe(usd('-209500.00', rate));
    const a = await aging({ to: '2026-08-31', currency: 'USD' });
    expect(a.pkr).not.toBeNull();
    expect(() => insightArAgingViewSchema.parse(a)).not.toThrow();
    const d = await drill({ kind: 'revenue-month', key: '2026-07', ...window, currency: 'USD' });
    expect(d.total).toEqual({ pkr: '678000.00', display: usd('678000.00', rate) });
    expect(d.items.map((i) => i.amount)).toEqual(['278000.00', '400000.00']); // the lines stay in PKR so they add up to the PKR total
    expect(() => insightDrillViewSchema.parse(d)).not.toThrow();
  });

  it('with no rate saved on or before the last day: 400 rate_missing on EVERY route (nothing is guessed), and the same query in PKR works', async () => {
    const before = { from: '2026-06-01', to: '2026-06-30' }; // the first rate is saved for 31 July
    const queries: Array<[string, Record<string, string | number>]> = [
      ['/insights/revenue-expense', before],
      ['/insights/profit-trend', before],
      ['/insights/cash', before],
      ['/insights/expense-breakdown', before],
      ['/insights/ar-aging', { to: '2026-06-30' }],
      ['/insights/profit-by-project', { ...before, by: 'client' }],
      ['/insights/drill', { kind: 'cash-month', key: '2026-06', ...before }],
      ['/insights/drill', { kind: 'aging-bucket', key: '0-30', to: '2026-06-30' }],
    ];
    for (const [path, params] of queries) {
      const usdRes = await refusal(path, { ...params, currency: 'USD' });
      expect([path, usdRes.status, usdRes.body.code]).toEqual([path, 400, 'rate_missing']);
      expect(Object.keys(usdRes.body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(usdRes.body.message).toMatch(/No USD rate is saved on or before 30 Jun 2026/);
      const pkrRes = await refusal(path, params);
      expect([path, pkrRes.status, pkrRes.body.currency, pkrRes.body.rate]).toEqual([path, 200, 'PKR', '1.000000']);
    }
  });

  it('the rate of the day is the data service\'s `displayRate`: PKR is 1.000000 and no rate day, USD is the saved rate, none saved is a 400', async () => {
    expect(await data.displayRate(db, 'PKR', '2026-06-30')).toEqual({ currency: 'PKR', rate: '1.000000', rateDate: null });
    expect(await data.displayRate(db, 'USD', '2026-08-31')).toEqual({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31' });
    expect(await data.displayRate(db, 'USD', '2026-09-15')).toEqual({ currency: 'USD', rate: '281.000000', rateDate: '2026-08-31' });
    await expect(data.displayRate(db, 'USD', '2026-07-30')).rejects.toMatchObject({ status: 400, response: { code: 'rate_missing' } });
  });

  it('USD is a display only: nothing is stored (no saved rate row appears, no audit row), and the statements of Module 10 still hold the exact PKR figures', async () => {
    const before = { rates: await prisma.exchangeRate.count(), audit: await prisma.auditLog.count() };
    await revenueExpense({ from: '2026-07-01', to: '2026-08-31', currency: 'USD' });
    await kpis({ currency: 'USD' });
    expect({ rates: await prisma.exchangeRate.count(), audit: await prisma.auditLog.count() }).toEqual(before);
    const income = await statement('income', { from: '2026-07-01', to: '2026-08-31' });
    expect([income.currency, lineAmount(income, 'Net profit for the period')]).toEqual(['PKR', '408500.00']);
  });
});

// ------------------------------------------------------------------------------------------------------------------ aging as at a past day

describe('unpaid invoices by age "as at" a past day (a payment dated after that day is not paid yet)', () => {
  it('INV-A (100,000.00, issued 1 Sep, paid 10 Sep): as at 5 Sep it is open, 4 days old, due 15 Sep; as at 10 Sep (the day of the payment) it is paid and gone', async () => {
    const fifth = await aging({ to: '2026-09-05' });
    expect(fifth).toMatchObject({ asOf: '2026-09-05', total: '100000.00', openCount: 1, overdueCount: 0 });
    expect(fifth.buckets.map((b) => [b.key, b.amount, b.count])).toEqual([['0-30', '100000.00', 1], ['31-60', '0.00', 0], ['61-90', '0.00', 0], ['90+', '0.00', 0]]);
    const tenth = await aging({ to: '2026-09-10' });
    expect(tenth).toMatchObject({ asOf: '2026-09-10', total: '0.00', openCount: 0, overdueCount: 0 });
    expect((await ledger.receivablesAging('2026-09-05')).total).toBe('100000.00'); // the ledger of Module 9 says the same
    expect((await ledger.receivablesAging('2026-09-10')).total).toBe('0.00');
    // the aging report of Module 10 and the cards use the same day
    expect(tableTotal(await report('ar-aging', { from: '2026-09-01', to: '2026-09-05' })).total).toBe('100000.00');
    expect(tableTotal(await report('ar-aging', { from: '2026-09-01', to: '2026-09-10' })).total).toBe('0.00');
  });

  it('the invoice list of the 0-30 bucket as at 5 Sep is INV-A with its number, dates, age and entry', async () => {
    const d = await invoicesOf({ key: '0-30', to: '2026-09-05' });
    expect(d).toMatchObject({ key: '0-30', asOf: '2026-09-05', count: 1, truncated: false, total: { pkr: '100000.00', display: '100000.00' } });
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatchObject({ invoiceId: ids.invoiceA, partyName: 'Insight Client A', issueDate: '2026-09-01', dueDate: '2026-09-15', ageDays: 4, open: '100000.00', entryId: ids.entryA });
    expect(await prisma.invoice.count({ where: { id: ids.invoiceA } })).toBe(1);
  });

  it('INV-B (60,000.00, issued 20 Sep, due 5 Oct): it does not exist yet on 19 Sep, ages through the buckets and becomes overdue after its due day', async () => {
    const cases: Array<[string, string, number, number]> = [
      ['2026-09-19', '0.00', 0, 0],
      ['2026-09-30', '60000.00', 1, 0],
      ['2026-10-31', '60000.00', 1, 1],
      ['2026-11-19', '60000.00', 1, 1],
      [TODAY, '60000.00', 1, 1],
    ];
    for (const [day, total, open, overdue] of cases) {
      const a = await aging({ to: day });
      expect([day, a.total, a.openCount, a.overdueCount]).toEqual([day, total, open, overdue]);
    }
    expect((await aging({ to: '2026-09-30' })).buckets[0].amount).toBe('60000.00'); // 10 days old
    expect((await aging({ to: '2026-10-31' })).buckets[1].amount).toBe('60000.00'); // 41 days old
    expect((await aging({ to: TODAY })).buckets[2].amount).toBe('60000.00'); // 65 days old
  });

  it('a day after today is read as at today (a future day cannot age an invoice further than it is)', async () => {
    const future = await aging({ to: '2027-02-01' });
    expect(future.asOf).toBe(TODAY);
    expect((await invoicesOf({ key: '61-90', to: '2027-02-01' })).asOf).toBe(TODAY);
  });
});

// ------------------------------------------------------------------------------------------------------------------ expense breakdown

describe('the expense breakdown: top N, everything else, and what is not shown', () => {
  it('July to August with the top 12: the four accounts, largest first, with their shares of 272,500.00 (one decimal, adding to 100.0)', async () => {
    const b = await breakdown({ from: '2026-07-01', to: '2026-08-31', top: 12 });
    expect(b.total).toBe('272500.00');
    expect(b.notShown).toBe('0.00');
    expect(b.slices.map((s) => [s.code, s.name, s.amount, s.share])).toEqual([
      ['5100', 'Salary expense', '200000.00', 73.4],
      ['5200', 'Office expenses', '60000.00', 22],
      ['5800', 'Depreciation', '7500.00', 2.8],
      ['5860', 'Finance costs (loan interest)', '5000.00', 1.8],
    ]);
    expect(b.slices.every((s) => s.key === books.ids[s.code!])).toBe(true);
    expect(b.slices.reduce((s, x) => s + x.share, 0)).toBeCloseTo(100, 5);
  });

  it('the top 2 keeps the two largest and sums the rest into one slice "Everything else" (12,500.00); the default is the top 6', async () => {
    const two = await breakdown({ from: '2026-07-01', to: '2026-08-31', top: 2 });
    expect(two.slices.map((s) => [s.key === 'other' ? 'other' : s.code, s.name, s.amount])).toEqual([
      ['5100', 'Salary expense', '200000.00'],
      ['5200', 'Office expenses', '60000.00'],
      ['other', 'Everything else', '12500.00'],
    ]);
    expect(two.slices[2].code).toBeNull();
    expect(two.total).toBe('272500.00');
    expect((await breakdown({ from: '2026-07-01', to: '2026-08-31' })).slices).toHaveLength(4); // six would be the most; there are four accounts
  });

  it('a refund makes an expense account negative: it is in no slice, it is in notShown (-500.00), and slices plus notShown still equal the total', async () => {
    const b = await breakdown({ from: '2026-06-01', to: '2026-10-31', top: 12 });
    expect(b.slices.map((s) => [s.code, s.amount])).toEqual([
      ['5100', '350000.00'], // 200,000 in July and 150,000 in October
      ['5200', '80345.67'], // 60,000 + rent 12,345.67 + supplies 8,000
      ['5800', '7500.00'],
      ['5860', '5000.00'],
    ]);
    expect(b.notShown).toBe('-500.00'); // 5300: the refund of the 12th of September
    expect(b.total).toBe('442345.67');
    expect(sum(...b.slices.map((s) => s.amount), b.notShown)).toBe(b.total);
    expect(b.total).toBe(sum(...PLAN.expenses));
  });

  it('the total in USD comes from the exact PKR total: the slices may differ from it by cents, the total does not', async () => {
    const pkr = await breakdown({ from: '2026-06-01', to: '2026-10-31', top: 3 });
    const shown = await breakdown({ from: '2026-06-01', to: '2026-10-31', top: 3, currency: 'USD' });
    expect(shown.total).toBe(usd(pkr.total, shown.rate));
    expect(shown.pkr?.total).toBe(pkr.total);
    expect(shown.slices.map((s) => [s.key, s.amount, s.share])).toEqual(pkr.slices.map((s) => [s.key, usd(s.amount, shown.rate), s.share]));
  });
});

// ------------------------------------------------------------------------------------------------------------------ profit by project and by client

describe('profit by project and by client', () => {
  it('July to August (the golden figures): P1 340,000.00 and P2 278,000.00 are the bars, "No project" (-209,500.00) is apart, together 408,500.00', async () => {
    const p = await profitBy({ from: '2026-07-01', to: '2026-08-31', by: 'project' });
    expect(p.by).toBe('project');
    expect(p.rows.map((r) => [r.label.split(' ')[0], r.revenue, r.costs, r.profit])).toEqual([
      ['P1', '400000.00', '60000.00', '340000.00'],
      ['P2', '278000.00', '0.00', '278000.00'],
    ]);
    expect(p.rows.map((r) => r.key)).toEqual([books.projects.P1, books.projects.P2]);
    expect(p.untagged).toEqual({ key: null, label: 'No project', revenue: GOLDEN_REPORTS.profitByProject[2].revenue, costs: GOLDEN_REPORTS.profitByProject[2].costs, profit: '-209500.00' });
    expect(sum(...p.rows.map((r) => r.profit), p.untagged.profit)).toBe(GOLDEN_REPORTS.profitByProjectTotal);
    expect(p.rows.map((r) => r.label.split(' ')[0])).toEqual(GOLDEN_REPORTS.profitByProject.slice(0, 2).map((r) => r.project));
  });

  it('June to October: P1 440,000.00 (G3, G6 and INV-A), P2 298,000.00 (G4 and the direct sale), "No project" -219,345.67; the default is by project', async () => {
    const p = await profitBy({ from: '2026-06-01', to: '2026-10-31' });
    expect(p.by).toBe('project');
    expect(p.rows.map((r) => r.profit)).toEqual(['440000.00', '298000.00']);
    expect(p.untagged.profit).toBe('-219345.67');
    expect(sum(...p.rows.map((r) => r.profit), p.untagged.profit)).toBe('518654.33');
  });

  it('by client: the client with a tagged line is one bar (Direct Client 20,000.00); a VENDOR on a line is "No client", and so are the lines of every other entry; the rows plus untagged are the net profit', async () => {
    const p = await profitBy({ from: '2026-09-01', to: '2026-09-30', by: 'client' });
    const direct = p.rows.find((r) => r.label === 'Direct Client');
    expect(direct).toMatchObject({ key: ids.direct, revenue: '20000.00', costs: '0.00', profit: '20000.00' });
    expect(p.rows.every((r) => r.label !== 'Insight Vendor')).toBe(true);
    const total = sum(...p.rows.map((r) => r.profit), p.untagged.profit);
    expect(total).toBe(PLAN.profit[planAt('2026-09')]);
    // the 8,000.00 of supplies from the vendor is in the untagged costs
    const noClient = await drill({ kind: 'client', key: 'none', from: '2026-09-01', to: '2026-09-30' });
    expect(noClient.items.find((i) => i.description.includes('vendor'))?.amount).toBe('-8000.00');
  });

  it('a project with no line in the range is not a bar (no empty rows), and the bars are sorted by profit even when the order of the entries is not', async () => {
    const p = await profitBy({ from: '2026-09-01', to: '2026-09-30', by: 'project' });
    expect(p.rows.map((r) => r.profit)).toEqual(['100000.00', '20000.00']);
    expect(p.rows.map((r) => r.label.split(' ')[0])).toEqual(['P1', 'P2']);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the drill-down

describe('the drill-down: the lines behind a bar add up to the bar, to the paisa, for every kind', () => {
  const R = { from: '2026-06-01', to: '2026-10-31' };
  const lineSum = (d: InsightDrillView): string => sum(...(d.items as Array<{ amount?: string; open?: string }>).map((i) => i.amount ?? i.open ?? '0.00'));

  it('revenue-month: July is the two service-income lines (400,000.00 and 278,000.00), and the exchange gain is not one of them', async () => {
    const d = await drill({ kind: 'revenue-month', key: '2026-07', ...R });
    expect(d).toMatchObject({ kind: 'revenue-month', key: '2026-07', title: 'Revenue, July 2026', from: R.from, to: R.to, count: 2, truncated: false, total: { pkr: '678000.00', display: '678000.00' } });
    expect(d.items.map((i) => [i.date, i.accountCode, i.amount])).toEqual([
      ['2026-07-10', '4100', '278000.00'],
      ['2026-07-05', '4100', '400000.00'],
    ]);
    expect(lineSum(d)).toBe(d.total.pkr);
  });

  it('expense-month: July is the three cost lines (60,000.00, 200,000.00, 7,500.00)', async () => {
    const d = await drill({ kind: 'expense-month', key: '2026-07', ...R });
    expect(d).toMatchObject({ count: 3, total: { pkr: '267500.00' } });
    expect(d.items.map((i) => [i.accountCode, i.amount]).sort()).toEqual([['5100', '200000.00'], ['5200', '60000.00'], ['5800', '7500.00']]);
    expect(lineSum(d)).toBe('267500.00');
  });

  it('profit-month: July holds six lines, the incomes positive and the costs negative, adding to the profit of the month 413,000.00; the negative month August to -4,500.00', async () => {
    const d = await drill({ kind: 'profit-month', key: '2026-07', ...R });
    expect(d.count).toBe(6);
    expect(d.items.map((i) => i.amount).sort()).toEqual(['-200000.00', '-60000.00', '-7500.00', '2500.00', '278000.00', '400000.00'].sort());
    expect([lineSum(d), d.total.pkr]).toEqual(['413000.00', '413000.00']);
    const august = await drill({ kind: 'profit-month', key: '2026-08', ...R });
    expect([august.count, lineSum(august), august.total.pkr]).toEqual([2, '-4500.00', '-4500.00']);
  });

  it('cash-month: August is the movement of the bank accounts (-60,000, -5,000, -50,000, +200,000 and +500) = 85,500.00, the change of the cash series', async () => {
    const d = await drill({ kind: 'cash-month', key: '2026-08', ...R });
    expect(d.count).toBe(5);
    expect(d.items.map((i) => i.amount).sort()).toEqual(['-5000.00', '-50000.00', '-60000.00', '200000.00', '500.00'].sort());
    expect(d.total.pkr).toBe('85500.00');
    expect(d.total.pkr).toBe(sum(PLAN.cash[planAt('2026-08')], neg(PLAN.cash[planAt('2026-07')])));
    expect(lineSum(d)).toBe('85500.00');
  });

  it('expense-account: one account, or "other" (the slices beyond the top N, exactly the "Everything else" slice of the breakdown)', async () => {
    const window = { from: '2026-07-01', to: '2026-08-31' };
    const salary = await drill({ kind: 'expense-account', key: books.ids['5100'], ...window });
    expect(salary).toMatchObject({ count: 1, title: 'Expenses: Salary expense', total: { pkr: '200000.00' } });
    const other = await drill({ kind: 'expense-account', key: 'other', top: 2, ...window });
    expect(other).toMatchObject({ count: 2, title: 'Expenses: everything else', total: { pkr: '12500.00' } });
    expect(other.items.map((i) => i.accountCode).sort()).toEqual(['5800', '5860']);
    expect(lineSum(other)).toBe((await breakdown({ ...window, top: 2 })).slices[2].amount);
    const none = await drill({ kind: 'expense-account', key: 'other', top: 12, ...window }); // nothing is beyond the top 12
    expect([none.count, none.total.pkr, none.items]).toEqual([0, '0.00', []]);
    // an expense account with no line in the days is an empty list; an account that is not an expense account is not found
    expect((await drill({ kind: 'expense-account', key: books.ids['5300'], ...window })).count).toBe(0);
    expect((await refusal('/insights/drill', { kind: 'expense-account', key: books.ids['4100'], ...window })).status).toBe(404);
  });

  it('project: P1 over June to October is G3 (+400,000.00), G6 (-60,000.00) and INV-A (+100,000.00); "none" is every other profit line', async () => {
    const p1 = await drill({ kind: 'project', key: books.projects.P1, ...R });
    expect(p1).toMatchObject({ count: 3, title: expect.stringContaining('Project P1'), total: { pkr: '440000.00' } });
    expect(p1.items.map((i) => i.amount).sort()).toEqual(['-60000.00', '100000.00', '400000.00'].sort());
    const none = await drill({ kind: 'project', key: 'none', from: '2026-07-01', to: '2026-08-31' });
    expect(none).toMatchObject({ title: 'Lines with no project', count: 5, total: { pkr: '-209500.00' } });
    expect(lineSum(none)).toBe('-209500.00');
  });

  it('client: Direct Client has the one line of the direct sale; "none" has every line without a client (a vendor is not a client)', async () => {
    const direct = await drill({ kind: 'client', key: ids.direct, ...R });
    expect(direct).toMatchObject({ count: 1, title: 'Client Direct Client', total: { pkr: '20000.00' } });
    expect(direct.items[0]).toMatchObject({ date: '2026-09-25', accountCode: '4100', partyName: 'Direct Client', description: 'Direct sale', amount: '20000.00' });
    const none = await drill({ kind: 'client', key: 'none', ...R });
    expect(none.items.find((i) => i.partyName === 'Insight Vendor')?.amount).toBe('-8000.00');
    expect(none.total.pkr).toBe(lineSum(none));
  });

  it('every kind and every bar of June to October: the lines add up to the bar they sit behind (I5)', async () => {
    const months = await revenueExpense(R);
    const c = await cash(R);
    for (const [i, month] of months.months.entries()) {
      const params = { key: month, ...R };
      const checks: Array<[string, string]> = [
        ['revenue-month', months.revenue[i]],
        ['expense-month', months.expenses[i]],
        ['profit-month', months.profit[i]],
        ['cash-month', sum(c.cash[i], neg(i === 0 ? '0.00' : c.cash[i - 1]))],
      ];
      for (const [kind, bar] of checks) {
        const d = await drill({ kind, ...params });
        expectInvariant(invariantDrill({ total: d.total.pkr, items: d.items.map((x) => ({ amount: (x as { amount: string }).amount })), truncated: d.truncated }));
        expect([month, kind, d.total.pkr, lineSum(d)]).toEqual([month, kind, bar, bar]);
      }
    }
    // slices of the breakdown
    const slices = await breakdown({ ...R, top: 3 });
    for (const s of slices.slices) {
      const d = await drill({ kind: 'expense-account', key: s.key, top: 3, ...R });
      expect([s.key, d.total.pkr, lineSum(d)]).toEqual([s.key, s.amount, s.amount]);
    }
    // bars of the profit graph
    for (const by of ['project', 'client'] as const) {
      const p = await profitBy({ ...R, by });
      for (const row of [...p.rows, p.untagged]) {
        const d = await drill({ kind: by, key: row.key ?? 'none', ...R });
        expect([by, row.label, d.total.pkr, lineSum(d)]).toEqual([by, row.label, row.profit, row.profit]);
      }
    }
  });

  it('the list is cut at the limit but the total stays exact: with the limit at 2 the 3 lines of P1 come back as 2 (the newest), truncated is true, count is 3 and total is the whole 440,000.00 (never the sum of the page)', async () => {
    insights.drillLimit = 2;
    try {
      const d = await drill({ kind: 'project', key: books.projects.P1, ...R });
      expect(d).toMatchObject({ count: 3, truncated: true, total: { pkr: '440000.00', display: '440000.00' } });
      expect(d.items).toHaveLength(2);
      expect(lineSum(d)).not.toBe(d.total.pkr); // the page alone does NOT add up: only the aggregate is exact
      expect(d.items.map((i) => i.date)).toEqual(['2026-09-01', '2026-07-15']); // the two newest of 1 Sep (INV-A), 15 Jul (G6), 5 Jul (G3)
      expect(() => insightDrillViewSchema.parse(d)).not.toThrow();
      const open = await invoicesOf({ key: '0-30', to: '2026-09-30' });
      expect(open).toMatchObject({ count: 1, truncated: false });
    } finally {
      insights.drillLimit = 1000;
    }
    const full = await drill({ kind: 'project', key: books.projects.P1, ...R });
    expect([full.truncated, full.items.length]).toEqual([false, 3]);
  });

  it('a month drill asked with no range is that whole month; a month outside the range is an empty list, not an error', async () => {
    const whole = await drill({ kind: 'expense-month', key: '2026-07' });
    expect([whole.from, whole.to, whole.total.pkr]).toEqual(['2026-07-01', '2026-07-31', '267500.00']);
    const outside = await drill({ kind: 'expense-month', key: '2026-07', from: '2026-09-01', to: '2026-10-31' });
    expect([outside.count, outside.total.pkr, outside.truncated, outside.items]).toEqual([0, '0.00', false, []]);
  });

  it('the data service answers the same through its own methods (it is the one aggregation service, not a copy)', async () => {
    const lines = await data.drill(db, 'expense-month', '2026-07', R.from, R.to);
    expect(lines).toMatchObject({ kind: 'lines', count: 3 });
    if (lines.kind !== 'lines') throw new Error('lines expected');
    expect(lines.total.toFixed(2)).toBe('267500.00');
    const months = await data.pnlByMonth(db, '2026-04-01', '2026-10-31');
    expect(months.map((m) => [m.month, m.profit.toFixed(2)])).toEqual(MONTHS.map((m, i) => [m, PLAN.profit[i]]));
    const ends = await data.cashAtMonthEnds(db, '2026-04-01', '2026-10-31');
    expect(ends.map((m) => m.cash.toFixed(2))).toEqual(PLAN.cash);
    expect((await data.expenseBreakdown(db, '2026-07-01', '2026-08-31')).map((r) => [r.code, r.amount.toFixed(2)])).toEqual([['5100', '200000.00'], ['5200', '60000.00'], ['5800', '7500.00'], ['5860', '5000.00']]);
    const grouped = await data.profitByProjectOrClient(db, '2026-07-01', '2026-08-31', 'project');
    expect([grouped.rows.map((r) => r.profit.toFixed(2)), grouped.untagged.profit.toFixed(2), grouped.total.toFixed(2)]).toEqual([['340000.00', '278000.00'], '-209500.00', '408500.00']);
  });

  it('a hostile key or kind never reaches the database as SQL: every one is a 400 (a project key must be an id or none)', async () => {
    for (const params of [
      { kind: 'project', key: "x'; DROP TABLE journal_lines; --" },
      { kind: 'project', key: '1100' },
      { kind: 'client', key: 'all' },
      { kind: 'expense-account', key: 'salary' },
      { kind: 'revenue-month', key: '2026-13' },
      { kind: 'revenue-month', key: '2026-07-01' },
      { kind: 'aging-bucket', key: '30-60' },
      { kind: 'sheet', key: '2026-07' },
      { key: '2026-07' },
      { kind: 'cash-month' },
    ]) {
      const res = await refusal('/insights/drill', { ...R, ...params });
      expect([JSON.stringify(params), res.status]).toEqual([JSON.stringify(params), 400]);
    }
    expect(await prisma.journalLine.count()).toBeGreaterThan(30); // the table is still there
    expect((await refusal('/insights/drill', { kind: 'project', key: '11111111-1111-4111-8111-111111111111', ...R })).status).toBe(404);
    expect((await refusal('/insights/drill', { kind: 'client', key: '11111111-1111-4111-8111-111111111111', ...R })).status).toBe(404);
    expect((await refusal('/insights/drill', { kind: 'client', key: ids.vendor, ...R })).status).toBe(404); // a vendor is not a client
  });
});

// ------------------------------------------------------------------------------------------------------------------ bad requests

describe('bad requests are refused with a 400 and never reach the books', () => {
  it('a day that does not exist, a reversed range, a range of more than 3,660 days: 400 (the limit itself is accepted)', async () => {
    for (const path of ['/insights/revenue-expense', '/insights/profit-trend', '/insights/cash', '/insights/expense-breakdown', '/insights/profit-by-project', '/insights/ar-aging']) {
      for (const params of [{ from: '2026-02-30', to: '2026-03-01' }, { from: '2026-09-01', to: '2026-08-01' }, { from: '2015-01-01', to: '2026-11-24' }, { from: '2026-13-01', to: '2026-13-02' }, { from: 'yesterday', to: 'today' }]) {
        const res = await refusal(path, params);
        expect([path, JSON.stringify(params), res.status]).toEqual([path, JSON.stringify(params), 400]);
      }
    }
    // exactly 3,660 days apart is allowed, one more is not
    const longest = await refusal('/insights/revenue-expense', { from: addDays(TODAY, -3660), to: TODAY });
    expect(longest.status).toBe(200);
    expect(longest.body.months.length).toBeGreaterThan(118);
    expect((await refusal('/insights/revenue-expense', { from: addDays(TODAY, -3661), to: TODAY })).status).toBe(400);
  });

  it('a range completed by the defaults is checked too: a start after today (the end is today) is 400 invalid_range', async () => {
    const res = await refusal('/insights/revenue-expense', { from: '2027-01-01' });
    expect([res.status, res.body.code]).toEqual([400, 'invalid_range']);
    const open = await refusal('/insights/cash', { to: '2026-09-30' }); // only an end: the six months before it
    expect(open.status).toBe(200);
    expect(open.body.months).toEqual(['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']);
  });

  it('another currency, a top outside 1 to 12, an unknown "by" are 400; unknown fields are ignored', async () => {
    expect((await refusal('/insights/kpis', { currency: 'EUR' })).status).toBe(400);
    expect((await refusal('/insights/kpis', { currency: 'usd' })).status).toBe(400);
    for (const top of ['0', '13', '-1', '1.5', 'six']) expect([top, (await refusal('/insights/expense-breakdown', { top })).status]).toEqual([top, 400]);
    for (const top of ['1', '12']) expect([top, (await refusal('/insights/expense-breakdown', { top })).status]).toEqual([top, 200]);
    expect((await refusal('/insights/profit-by-project', { by: 'employee' })).status).toBe(400);
    expect((await refusal('/insights/kpis', { currency: 'PKR', sneaky: '1; DROP TABLE x' })).status).toBe(200);
  });

  it('a read changes nothing: no audit row, no new entry, no event (the books are the same after the whole set of graphs)', async () => {
    const before = { audit: await prisma.auditLog.count(), entries: await prisma.journalEntry.count(), events: await prisma.journalEntryEvent.count(), outbox: await prisma.outboxEvent.count() };
    for (const route of ROUTES) await t.as(DIRECTOR).get(`${API}${route.path}${qs(route.params)}`).expect(200);
    expect({ audit: await prisma.auditLog.count(), entries: await prisma.journalEntry.count(), events: await prisma.journalEntryEvent.count(), outbox: await prisma.outboxEvent.count() }).toEqual(before);
  });
});

// ------------------------------------------------------------------------------------------------------------------ who may read

describe('who may read: Finance, the Director and the Owner; the CTO, Sales and a developer get 404 and the refusal is written down', () => {
  const denialCount = (who: string) => prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: who } } });
  const lastDenial = (who: string) =>
    prisma.auditLog.findFirstOrThrow({ where: { action: 'access.denied', actor: { empId: who } }, orderBy: { occurredAt: 'desc' }, select: { reason: true, outcome: true, targetType: true, targetId: true, details: true } });

  it('the Owner, the Director and Finance read every route, and they see the same numbers (nothing is scoped by person)', async () => {
    for (const route of ROUTES) {
      const url = `${API}${route.path}${qs(route.params)}`;
      const bodies = [];
      for (const who of [OWNER, DIRECTOR, FINANCE]) {
        const res = await t.as(who).get(url);
        expect([route.name, who, res.status]).toEqual([route.name, who, 200]);
        bodies.push(res.body);
      }
      expect([route.name, bodies[1]]).toEqual([route.name, bodies[0]]);
      expect([route.name, bodies[2]]).toEqual([route.name, bodies[0]]);
    }
  });

  it('the CTO, Sales and a developer get 404 on every route (not 403, so the screens do not show they exist) and every refusal is an audit row naming the missing keys', async () => {
    for (const who of [CTO, SALES, DEV]) {
      for (const route of ROUTES) {
        const before = await denialCount(who);
        const res = await t.as(who).get(`${API}${route.path}${qs(route.params)}`);
        expect([route.name, who, res.status, res.body]).toEqual([route.name, who, 404, NOT_FOUND]);
        expect([route.name, who, (await denialCount(who)) - before]).toEqual([route.name, who, 1]);
        expect(await lastDenial(who)).toEqual({
          reason: 'missing_permission',
          outcome: 'denied',
          targetType: 'route',
          targetId: `GET /api/v1${route.path}`,
          details: { missing: 'finance.view,insights.view' },
        });
      }
    }
  });

  it('the refused request is refused before the query is read (a bad query from the CTO is still 404, not 400), and nobody signed in is 401', async () => {
    const hostile = await t.as(CTO).get(`${API}/insights/drill?kind=nonsense&key=%27`);
    expect([hostile.status, hostile.body]).toEqual([404, NOT_FOUND]);
    for (const route of ROUTES) {
      const res = await t.as(null).get(`${API}${route.path}${qs(route.params)}`);
      expect([route.name, res.status, res.body.code]).toEqual([route.name, 401, 'unauthenticated']);
    }
  });

  it('a signed-in person may use the insights routes only with BOTH keys: the key set of each role (finance.view and insights.view) is the one the catalogue gives', async () => {
    const holders = new Map<string, string[]>();
    for (const who of [OWNER, DIRECTOR, FINANCE, CTO, SALES, DEV]) {
      const person = await prisma.employee.findUniqueOrThrow({ where: { empId: who }, select: { id: true } });
      const access = await t.app.get(PermissionService).getEffectiveAccess(person.id);
      holders.set(who, [...access.permissions].filter((k) => k === 'finance.view' || k === 'insights.view'));
    }
    for (const who of [OWNER, DIRECTOR, FINANCE]) expect([who, holders.get(who)?.sort()]).toEqual([who, ['finance.view', 'insights.view']]);
    for (const who of [CTO, SALES, DEV]) expect([who, holders.get(who)]).toEqual([who, []]);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the idle rule (LAST)

describe('the finance-screen idle rule (LAST: it moves the clock and ends sessions)', () => {
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
  const tokenOf = (s: SignedIn) => s.cookie.split('=')[1];
  const minutes = (n: number) => n * 60_000;

  it('a session idle for more than 10 minutes is refused (401) and ended as idle_timeout on every insights route; one used 2 minutes ago, and a normal screen at 11 minutes, are fine', async () => {
    const stale: Array<{ route: (typeof ROUTES)[number]; session: SignedIn }> = [];
    const people = [OWNER, DIRECTOR, FINANCE]; // spread over three people: a sign-in code can be used once per 30 seconds
    for (const [i, route] of ROUTES.entries()) stale.push({ route, session: await t.signIn(people[i % people.length]) });
    const control = await t.signIn(FINANCE); // used again at 9 minutes: never idle for 10
    const normal = await t.signIn(SALES); // a normal screen has the 30-minute limit

    t.clock.advance(minutes(9));
    expect((await control.get(`${API}/insights/kpis`)).status).toBe(200); // 9 minutes idle: fine, and an insights read counts as activity (it is used again now)
    t.clock.advance(minutes(2)); // the stale sessions have been idle for 11 minutes, the control for 2

    for (const { route, session } of stale) {
      const res = await session.get(`${API}${route.path}${qs(route.params)}`);
      expect([route.name, res.status, res.body]).toEqual([route.name, 401, { statusCode: 401, code: 'unauthenticated', message: 'Please log in' }]);
      const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(tokenOf(session)) } });
      expect([route.name, row.revokedReason]).toEqual([route.name, 'idle_timeout']);
      expect(row.revokedAt).not.toBeNull();
    }
    for (const route of ROUTES) expect([route.name, (await control.get(`${API}${route.path}${qs(route.params)}`)).status]).toEqual([route.name, 200]); // 2 minutes idle: fine
    expect((await normal.get(`${API}/auth/me`)).status).toBe(200);
    // the graphs are NOT polled in the background: nothing marks them as "not activity" (a poll would never end a session)
    t.clock.advance(minutes(11));
    expect((await control.get(`${API}/insights/kpis`)).status).toBe(401); // the control session itself is now idle for 11 minutes
  }, LONG);
});

// the golden constant that pins the oracle to Module 10 (kept at the end so a failure above shows first)
describe('the golden figures the plan rests on', () => {
  it('Module 10 and this module agree on the July to August cash and profit constants (a guard against a drifting fixture)', () => {
    expect(GOLDEN_JUL_AUG.balanceSheet.totals.cash).toBe(PLAN.cash[planAt('2026-08')]);
    expect(sum(PLAN.profit[planAt('2026-07')], PLAN.profit[planAt('2026-08')])).toBe(GOLDEN_JUL_AUG.income.totals.netProfit);
    expect(GOLDEN_UNPOSTED_ENTRY.lines.some((l) => l.code === '5200')).toBe(true);
  });
});
