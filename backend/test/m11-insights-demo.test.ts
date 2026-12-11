import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  insightArAgingViewSchema,
  insightExpenseBreakdownViewSchema,
  insightKpisViewSchema,
  insightProfitByViewSchema,
  insightRevenueExpenseViewSchema,
  type FinancialStatementView,
  type InsightArAgingView,
  type InsightCashView,
  type InsightDrillView,
  type InsightExpenseBreakdownView,
  type InsightKpisView,
  type InsightProfitByView,
  type InsightRevenueExpenseView,
} from '@aceva/contracts';
import { Decimal, dec, round2 } from '../src/common/money';
import { pkInstant } from '../src/common/pakistan-time';
import type { PrismaClient } from '../src/generated/prisma/client';
import { DEMO_PURPOSE, buildDemoFinancePlan, demoAging, demoFigures, seedDemoFinance, type DemoEntry } from '../prisma/seed-demo-finance';
import { DEV_CHART } from '../prisma/seed-cycle3';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, OWNER, approveEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B3d, second file: the analysis graphs on the DEMO BOOKS (`prisma/seed-demo-finance.ts`, the books a person looks at by
 * hand: July to October 2026 plus the current month, one entry waiting). The golden file (`m11-insights.test.ts`) proves the exact
 * arithmetic on small hand-worked books; this one proves the graphs on the books people will really open: every month, all four age
 * groups, two projects, three clients, a USD invoice.
 *
 * The expected figures come from the PLAN of the demo (`buildDemoFinancePlan`, `demoFigures`, `demoAging`: plain sums over the plan, no
 * database and none of the statement code) and from the header of the seed file. Today is fixed at 24 Nov 2026 (the fake clock is set
 * before anybody signs in), so the cards do not depend on the day the test runs.
 *
 *   This month so far (1 to 24 Nov): revenue 600,000.00, expenses 195,000.00, profit 405,000.00
 *   The same days of October (1 to 24 Oct): revenue 1,250,000.00 (5 Oct 550,000 + 15 Oct 700,000), expenses 235,000.00 (rent 100,000,
 *     software 50,000, hosting bill 85,000; the 800,000 salaries are on the 28th, outside the days), profit 1,015,000.00
 *   Cash today 3,520,000.00; unpaid invoices 2,800,000.00; profit of the finance year to date 1,690,000.00
 */
const TODAY = '2026-11-24';
const FIRST = '2026-07-01';
const YTD = { from: FIRST, to: TODAY };

const plan = buildDemoFinancePlan(TODAY);
const expected = plan.expected;
const GROUP = new Map(DEV_CHART.map((a) => [a.code, a.group]));

let t: TestApp;
let prisma: PrismaClient;

// ------------------------------------------------------------------------------------------------------------------ plain sums over the plan

const posted = (entries: readonly DemoEntry[] = plan.entries) => entries.filter((e) => e.state === 'posted');
const inDays = (e: DemoEntry, from: string, to: string) => e.date >= from && e.date <= to;
/** Revenue, expenses and profit of the posted entries dated from..to (income accounts credit-positive, expense accounts debit-positive). */
function planPnl(from: string, to: string, entries: readonly DemoEntry[] = plan.entries) {
  let revenue = dec(0);
  let expenses = dec(0);
  for (const e of posted(entries).filter((x) => inDays(x, from, to))) {
    for (const l of e.lines) {
      const group = GROUP.get(l.account);
      const net = dec(l.baseDebit).minus(l.baseCredit);
      if (group === 'income') revenue = revenue.minus(net);
      if (group === 'expense') expenses = expenses.plus(net);
    }
  }
  return { revenue: revenue.toFixed(2), expenses: expenses.toFixed(2), profit: revenue.minus(expenses).toFixed(2) };
}
/** The bank (1100) balance at the end of a day: debit minus credit of the posted entries dated on or before it. */
function planCash(day: string, entries: readonly DemoEntry[] = plan.entries): string {
  let total = dec(0);
  for (const e of posted(entries).filter((x) => x.date <= day)) for (const l of e.lines) if (l.account === '1100') total = total.plus(l.baseDebit).minus(l.baseCredit);
  return total.toFixed(2);
}
/** A change percent as the cards print it: one decimal, half away from zero, null when the base is under 0.50. */
function change(now: string, before: string): number | null {
  if (dec(before).abs().lt('0.50')) return null;
  return Number(dec(now).minus(before).div(dec(before).abs()).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1));
}
const usd = (pkr: string, rate: string): string => round2(dec(pkr).div(dec(rate))).toFixed(2);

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
const kpis = (params = {}, who?: string) => read<InsightKpisView>('/insights/kpis', params, who);
const revenueExpense = (params = {}) => read<InsightRevenueExpenseView>('/insights/revenue-expense', params);
const cash = (params = {}) => read<InsightCashView>('/insights/cash', params);
const breakdown = (params = {}) => read<InsightExpenseBreakdownView>('/insights/expense-breakdown', params);
const aging = (params = {}) => read<InsightArAgingView>('/insights/ar-aging', params);
const profitBy = (params = {}) => read<InsightProfitByView>('/insights/profit-by-project', params);
type LineDrill = Exclude<InsightDrillView, { kind: 'aging-bucket' }>;
const drill = async (params: Record<string, string | number | undefined>): Promise<LineDrill> => {
  const view = await read<InsightDrillView>('/insights/drill', params);
  if (view.kind === 'aging-bucket') throw new Error('A list of ledger lines was expected');
  return view;
};
const statement = (type: string, r: { from: string; to: string }) => read<FinancialStatementView>(`/statements/${type}`, r);
const report = (type: string, r: { from: string; to: string }, extra: Record<string, string> = {}) => read<FinancialStatementView>(`/reports/${type}`, { ...r, ...extra });
const lineAmount = (v: FinancialStatementView, label: string): string => {
  const found = v.sections.flatMap((s) => s.lines).find((l) => l.label === label);
  if (!found) throw new Error(`No line "${label}" in ${v.type}`);
  return found.amount;
};

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(pkInstant(TODAY, 12 * 60)); // set BEFORE anybody signs in: the sessions start at this moment
  await t.signInAll();
  prisma = createTestPrisma();
  const result = await seedDemoFinance(prisma, TODAY);
  expect(result).toEqual({ entriesCreated: 37, entriesSkipped: 0, posted: 36, pending: 1, invoices: 9, bills: 3, payments: 7 });
}, 600000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('the demo books are what the plan says (the oracle of this file)', () => {
  it('the plan\'s own sums: finance year to date profit 1,690,000.00, cash 3,520,000.00, one entry waiting, and the figures of the seed header', () => {
    expect(expected.figures.totals).toMatchObject({ revenue: '5850000.00', expenses: '4160000.00', profit: '1690000.00', cash: '3520000.00', receivables: '2800000.00' });
    expect(expected.figures.entriesPending).toBe(1);
    expect(planPnl('2026-11-01', TODAY)).toEqual({ revenue: '600000.00', expenses: '195000.00', profit: '405000.00' });
    expect(planPnl('2026-10-01', '2026-10-24')).toEqual({ revenue: '1250000.00', expenses: '235000.00', profit: '1015000.00' });
  });
});

describe('the five KPI cards on the demo books (24 Nov 2026)', () => {
  it('every card is the plan figure, and every change is against the same days of October (cash against the end of October)', async () => {
    const k = await kpis();
    const now = planPnl('2026-11-01', TODAY);
    const before = planPnl('2026-10-01', '2026-10-24');
    const cashBefore = planCash('2026-10-31');
    expect(k).toMatchObject({
      asOf: TODAY,
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      pkr: null,
      cash: expected.figures.totals.cash, // 3,520,000.00
      cashDelta: change(expected.figures.totals.cash, cashBefore),
      revenue: now.revenue,
      revenueDelta: change(now.revenue, before.revenue), // 600,000 against 1,250,000: -52.0
      expenses: now.expenses,
      expensesDelta: change(now.expenses, before.expenses), // 195,000 against 235,000: -17.0
      profit: now.profit,
      profitDelta: change(now.profit, before.profit), // 405,000 against 1,015,000: -60.1
      unpaidInvoices: expected.aging.total, // 2,800,000.00
      unpaidCount: Object.values(expected.aging.counts).reduce((a, b) => a + b, 0),
    });
    expect([k.revenueDelta, k.expensesDelta, k.profitDelta]).toEqual([-52, -17, -60.1]);
    expect(() => insightKpisViewSchema.parse(k)).not.toThrow();
  });

  it('overdue means the DUE date is before today: it is counted from the invoices of the plan', async () => {
    const k = await kpis();
    const paid = (invKey: string) =>
      plan.payments.filter((p) => p.paymentDate <= TODAY).flatMap((p) => p.allocations.filter((a) => a.invoice === invKey).map((a) => dec(a.amount))).reduce((s, a) => s.plus(a), dec(0));
    const open = plan.invoices.filter((inv) => inv.issueDate <= TODAY && dec(inv.total).minus(paid(inv.key)).gt(0));
    expect(open.length).toBe(k.unpaidCount);
    expect(k.overdueCount).toBe(open.filter((inv) => inv.dueDate < TODAY).length);
    expect(k.overdueCount).toBeGreaterThan(0);
    expect(k.overdueCount).toBeLessThanOrEqual(k.unpaidCount);
  });

  it('the Owner, the Director and Finance see the same cards', async () => {
    const director = await kpis({}, DIRECTOR);
    expect(await kpis({}, OWNER)).toEqual(director);
    expect(await kpis({}, 'ACV-0010')).toEqual(director);
  });
});

describe('revenue, expenses, profit and cash by month: the figures of the seed header', () => {
  it('July to the current month: every month is the plan figure (July 250,000, August 270,000, September 550,000, October 215,000, November 405,000 profit)', async () => {
    const v = await revenueExpense(YTD);
    const months = expected.figures.months;
    expect(v.months).toEqual(months.map((m) => m.month));
    expect(v.revenue).toEqual(months.map((m) => m.revenue));
    expect(v.expenses).toEqual(months.map((m) => m.expenses));
    expect(v.profit).toEqual(months.map((m) => m.profit));
    expect(v.profit).toEqual(['250000.00', '270000.00', '550000.00', '215000.00', '405000.00']);
    expect(v.otherIncome).toEqual(Array(5).fill('0.00'));
    expect(() => insightRevenueExpenseViewSchema.parse(v)).not.toThrow();
  });

  it('cash at each month end is the bank balance of the plan, and the last month ends at today (3,520,000.00)', async () => {
    const c = await cash(YTD);
    const ends = ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', TODAY].map((d) => planCash(d));
    expect(c.cash).toEqual(ends);
    expect(c.cash[4]).toBe(expected.figures.totals.cash);
  });

  it('the waiting entry (240,000.00 software licence) is in no figure; the finance year to date profit is 1,690,000.00 and equals the income statement of Module 10', async () => {
    const v = await revenueExpense(YTD);
    expect(v.profit.reduce((s, p) => s.plus(p), dec(0)).toFixed(2)).toBe('1690000.00');
    expect(lineAmount(await statement('income', YTD), 'Net profit for the period')).toBe('1690000.00');
    const pending = plan.entries.find((e) => e.state === 'pending')!;
    expect(pending.lines.some((l) => l.baseDebit === '240000.00')).toBe(true);
    const b = await breakdown(YTD);
    expect(b.slices.find((s) => s.code === '5300')?.amount).toBe('415000.00'); // software, without the 240,000.00 that waits
  });
});

describe('unpaid invoices by age on the demo books: all four age groups are filled, and they are right on any past day', () => {
  it('today: 600,000.00 / 700,000.00 / 1,200,000.00 / 300,000.00 (2,800,000.00), the counts of the plan, and the invoices of each group add up to it', async () => {
    const a = await aging();
    expect(a.asOf).toBe(TODAY);
    expect(a.buckets.map((b) => b.amount)).toEqual([expected.aging.buckets.d0_30, expected.aging.buckets.d31_60, expected.aging.buckets.d61_90, expected.aging.buckets.d90_plus]);
    expect(a.buckets.map((b) => b.amount)).toEqual(['600000.00', '700000.00', '1200000.00', '300000.00']);
    expect(a.buckets.map((b) => b.count)).toEqual([expected.aging.counts.d0_30, expected.aging.counts.d31_60, expected.aging.counts.d61_90, expected.aging.counts.d90_plus]);
    expect(a.buckets.every((b) => b.count > 0)).toBe(true);
    expect(a.total).toBe('2800000.00');
    expect(() => insightArAgingViewSchema.parse(a)).not.toThrow();
    for (const bucket of a.buckets) {
      const d = await read<InsightDrillView>('/insights/drill', { kind: 'aging-bucket', key: bucket.key });
      if (d.kind !== 'aging-bucket') throw new Error('invoices expected');
      expect(d.items.reduce((s, i) => s.plus(i.open), dec(0)).toFixed(2)).toBe(bucket.amount);
      expect([d.count, d.total.pkr]).toEqual([bucket.count, bucket.amount]);
    }
  });

  it('as at five other days (payments dated after the day do not count yet): the same four groups as the plan, to the paisa', async () => {
    for (const day of ['2026-08-15', '2026-09-30', '2026-10-15', '2026-11-05', '2026-11-20']) {
      const oracle = demoAging(plan, day);
      const a = await aging({ to: day });
      expect([day, a.buckets.map((b) => b.amount)]).toEqual([day, [oracle.buckets.d0_30, oracle.buckets.d31_60, oracle.buckets.d61_90, oracle.buckets.d90_plus]]);
      expect([day, a.buckets.map((b) => b.count)]).toEqual([day, [oracle.counts.d0_30, oracle.counts.d31_60, oracle.counts.d61_90, oracle.counts.d90_plus]]);
      expect([day, a.total]).toEqual([day, oracle.total]);
      expect([day, (await report('ar-aging', { from: FIRST, to: day })).table!.rows.find((r) => r.isTotal)!.cells.total]).toEqual([day, oracle.total]);
    }
  });

  it('the USD invoice (USD 2,500.00 booked at 280.000000 = PKR 700,000.00) is in the 61-90 group in PKR, and the aging in USD converts each group from its exact PKR amount', async () => {
    const usdAging = await aging({ currency: 'USD' });
    expect(usdAging).toMatchObject({ currency: 'USD', rate: '280.000000', rateDate: '2026-09-20' });
    expect(usdAging.buckets.map((b) => b.amount)).toEqual(['600000.00', '700000.00', '1200000.00', '300000.00'].map((p) => usd(p, '280')));
    expect(usdAging.total).toBe(usd('2800000.00', '280'));
    expect(usdAging.pkr?.total).toBe('2800000.00');
  });
});

describe('expense breakdown and profit by project or client on the demo books', () => {
  it('salaries 3,200,000.00, office 545,000.00 and software 415,000.00 make the 4,160,000.00; the top 1 keeps salaries and sums the rest (960,000.00)', async () => {
    const b = await breakdown(YTD);
    expect(b.slices.map((s) => [s.code, s.amount])).toEqual([
      ['5100', '3200000.00'],
      ['5200', '545000.00'],
      ['5300', '415000.00'],
    ]);
    expect(b).toMatchObject({ total: '4160000.00', notShown: '0.00' });
    expect(b.slices.map((s) => s.share)).toEqual([76.9, 13.1, 10]);
    const one = await breakdown({ ...YTD, top: 1 });
    expect(one.slices.map((s) => [s.key === 'other' ? 'other' : s.code, s.amount])).toEqual([
      ['5100', '3200000.00'],
      ['other', '960000.00'],
    ]);
    expect(() => insightExpenseBreakdownViewSchema.parse(one)).not.toThrow();
  });

  it('by project: DEMO-WEB 3,370,000.00 (revenue 3,450,000.00, costs 80,000.00) and DEMO-APP 2,315,000.00 (2,400,000.00 and 85,000.00) are the bars; "No project" -3,995,000.00 is apart; together 1,690,000.00', async () => {
    const p = await profitBy({ ...YTD, by: 'project' });
    expect(p.rows.map((r) => [r.label.split(' ')[0], r.revenue, r.costs, r.profit])).toEqual([
      ['DEMO-WEB', '3450000.00', '80000.00', '3370000.00'],
      ['DEMO-APP', '2400000.00', '85000.00', '2315000.00'],
    ]);
    expect(p.untagged).toMatchObject({ key: null, label: 'No project', revenue: '0.00', costs: '3995000.00', profit: '-3995000.00' });
    expect(p.rows.reduce((s, r) => s.plus(r.profit), dec(p.untagged.profit)).toFixed(2)).toBe('1690000.00');
    expect(() => insightProfitByViewSchema.parse(p)).not.toThrow();
  });

  it('by client: Lakeview 3,450,000.00, Northgate 1,700,000.00, Harbor 700,000.00; "No client" -4,160,000.00; the rows plus untagged are the net profit', async () => {
    const p = await profitBy({ ...YTD, by: 'client' });
    expect(Object.fromEntries(p.rows.map((r) => [r.label, r.profit]))).toEqual({ 'Lakeview Logistics': '3450000.00', 'Northgate Retail': '1700000.00', 'Harbor Analytics': '700000.00' });
    expect(p.untagged.profit).toBe('-4160000.00');
    expect(p.rows.map((r) => r.profit)).toEqual(['3450000.00', '1700000.00', '700000.00']); // highest first
    expect(p.rows.reduce((s, r) => s.plus(r.profit), dec(p.untagged.profit)).toFixed(2)).toBe('1690000.00');
    const m10 = await report('profit-by-project', YTD, { by: 'client' });
    expect(m10.table!.rows.find((r) => r.isTotal)!.cells.profit).toBe('1690000.00');
  });
});

describe('every bar of the demo months has lines behind it that add up to it', () => {
  it('revenue, expenses, profit and cash of each month: the lines of the drill-down add up to the bar (I5), and the cash movement is the change of the cash series', async () => {
    const months = await revenueExpense(YTD);
    const c = await cash(YTD);
    for (const [i, month] of months.months.entries()) {
      const bars: Array<[string, string]> = [
        ['revenue-month', months.revenue[i]],
        ['expense-month', months.expenses[i]],
        ['profit-month', months.profit[i]],
        ['cash-month', dec(c.cash[i]).minus(i === 0 ? planCash('2026-06-30') : c.cash[i - 1]).toFixed(2)],
      ];
      for (const [kind, bar] of bars) {
        const d = await drill({ kind, key: month, ...YTD });
        const lines = d.items.reduce((s, x) => s.plus(x.amount), dec(0)).toFixed(2);
        expect([month, kind, d.total.pkr, lines, d.truncated]).toEqual([month, kind, bar, bar, false]);
        expect(d.count).toBe(d.items.length);
      }
    }
  });

  it('the project bars: the DEMO-WEB lines add up to 3,370,000.00, the USD invoice line is listed in PKR (700,000.00)', async () => {
    const web = (await profitBy({ ...YTD, by: 'project' })).rows[0];
    const d = await drill({ kind: 'project', key: web.key!, ...YTD });
    expect([d.total.pkr, d.items.reduce((s, x) => s.plus(x.amount), dec(0)).toFixed(2)]).toEqual(['3370000.00', '3370000.00']);
    const september = await drill({ kind: 'revenue-month', key: '2026-09', ...YTD });
    expect(september.items.map((i) => i.amount)).toContain('700000.00'); // 20 Sep: USD 2,500.00 at 280.000000, shown in PKR
    expect(september.items.map((i) => i.amount)).toContain('800000.00');
  });
});

describe('USD on the demo books', () => {
  it('the cards in USD at the one saved rate (280.000000, saved on 20 Sep): each card converted from its own PKR figure, the PKR cards inside, and no rate before 20 Sep', async () => {
    const k = await kpis({ currency: 'USD' });
    expect(k).toMatchObject({ currency: 'USD', rate: '280.000000', rateDate: '2026-09-20', cash: usd('3520000.00', '280'), unpaidInvoices: usd('2800000.00', '280') });
    expect(k.cash).toBe('12571.43');
    expect(k.pkr?.cash).toBe('3520000.00');
    expect(() => insightKpisViewSchema.parse(k)).not.toThrow();
    const res = await t.as(DIRECTOR).get(`${API}/insights/cash?from=2026-07-01&to=2026-09-19&currency=USD`);
    expect([res.status, res.body.code]).toEqual([400, 'rate_missing']);
    expect((await t.as(DIRECTOR).get(`${API}/insights/cash?from=2026-07-01&to=2026-09-20&currency=USD`)).status).toBe(200);
  });
});

describe('the books move: approving the waiting entry changes every graph at once', () => {
  it('after the Director approves the 240,000.00 licence the software slice, the month of the entry, the cash and the cards are the plan with that entry posted', async () => {
    const waiting = plan.entries.find((e) => e.state === 'pending')!;
    const row = await prisma.journalEntry.findFirstOrThrow({ where: { purpose: DEMO_PURPOSE, sourceRef: waiting.ref }, select: { id: true, status: true } });
    expect(row.status).toBe('pending_approval');
    await approveEntry(t, row.id);

    const after = plan.entries.map((e) => (e.ref === waiting.ref ? { ...e, state: 'posted' as const } : e));
    const figures = demoFigures(after);
    const v = await revenueExpense(YTD);
    expect(v.expenses).toEqual(figures.months.map((m) => m.expenses));
    expect(v.profit).toEqual(figures.months.map((m) => m.profit));
    const b = await breakdown(YTD);
    expect(b.slices.find((s) => s.code === '5300')?.amount).toBe('655000.00'); // 415,000.00 + 240,000.00
    expect(b.total).toBe(figures.totals.expenses);
    expect((await cash(YTD)).cash[4]).toBe(planCash(TODAY, after));
    const k = await kpis();
    const now = planPnl('2026-11-01', TODAY, after);
    expect([k.expenses, k.profit]).toEqual([now.expenses, now.profit]);
    expect(lineAmount(await statement('income', YTD), 'Net profit for the period')).toBe(figures.totals.profit);
  });
});
