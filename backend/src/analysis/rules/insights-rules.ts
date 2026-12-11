/**
 * The pure rules behind the insight cards and graphs (Module 11, design 4.3 and 5.5; RECONCILIATION A.4, A.10, B18).
 * No Nest, no Prisma, no database. The figures come from `aggregation-rules.ts` (the one set of definitions); this file only turns
 * them into what the seven read routes return: five KPI cards, the six series, the breakdowns and the drill-down lists.
 *
 * Money rules (currency rule of the common brief):
 *   - PKR is the default and the truth. Every figure is built from exact PKR `Decimal`s and written with `money()`.
 *   - USD is an OPTIONAL display: each shown number is `round2(its own PKR figure / rate)` at ONE rate; nothing is converted line by line
 *     and added up. The answer always names the currency and the rate, and in USD it carries the exact PKR figures too (`pkr`), so the
 *     screen can show both. A change percent is always taken from the exact PKR figures (the same in either currency).
 *   - Drill-down lines are ALWAYS PKR so they add up exactly to the PKR total of the bar (decision D8).
 *
 * Change percent has ONE implementation, `changePercent` of `@aceva/contracts` (RECONCILIATION B18). `pctChange` is that function with
 * the KPI minimum base of 0.50 PKR, so the cards, the screen and a CSV can never drift from the statements.
 */
import { CHANGE_PERCENT_KPI_MIN_BASE, changePercent } from '@aceva/contracts';
import { Decimal, dec, money, ZERO, type DecimalInput } from '../../common/money';
import type { DayRange } from '../../common/finance-year';
import { lastDayOfMonth, MONTH_PATTERN } from '../../common/pakistan-time';
import { isRealDay } from '../../statements/rules/statement-range';
import { monthsInRange } from '../../statements/rules/statement-compare';
import { monthLabel } from '../../statements/rules/statement-labels';
import {
  AGING_BUCKET_KEYS,
  AGING_BUCKET_LABELS,
  PKR_DISPLAY,
  classifyAccount,
  showMoney,
  type AccountClass,
  type AgingBucketKey,
  type AgingSummary,
  type AggregationAccount,
  type DisplayCurrency,
  type ExpenseAccountAmount,
  type MonthEndCash,
  type MonthlyPnl,
  type Pnl,
  type ProfitByResult,
  type ProfitByRow,
} from './aggregation-rules';

export { PKR_DISPLAY };
export type { DisplayCurrency };

/* ------------------------------------------------------------------ constants */

/** The expense breakdown shows this many slices unless told otherwise; at most `MAX_BREAKDOWN_TOP`. */
export const DEFAULT_BREAKDOWN_TOP = 6;
export const MAX_BREAKDOWN_TOP = 12;
/** A drill-down lists at most this many lines, newest first; its total is always exact. */
export const DRILL_MAX_LINES = 1000;
/** The slice that holds the expense accounts outside the top N. */
export const OTHER_SLICE_KEY = 'other';
export const OTHER_SLICE_NAME = 'Everything else';
/** The drill key of lines that carry no project or client. */
export const NONE_KEY = 'none';

export type { DayRange };

const two = (n: number) => String(n).padStart(2, '0');

function assertDay(day: string): void {
  if (!isRealDay(day)) throw new RangeError(`Not a real day like 2026-11-19: ${day}`);
}

/** A month moved by `delta` months ('2026-01' by -1 gives '2025-12'). */
function shiftMonth(month: string, delta: number): string {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`Not a month in the form YYYY-MM: ${month}`);
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + delta;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${two((index % 12) + 1)}`;
}

/* ------------------------------------------------------------------ months and windows */

/**
 * Every calendar month the range touches, first to last, partial months included:
 * monthsBetween('2026-06-10', '2026-11-19') = 2026-06, 2026-07, 2026-08, 2026-09, 2026-10, 2026-11. Each month's value is for the days of
 * that month INSIDE the range (`monthWindow`). Throws a RangeError for a day that does not exist or a range that ends before it starts.
 */
export function monthsBetween(from: string, to: string): string[] {
  return monthsInRange(from, to);
}

/** The days of `month` that lie inside the range, or null when the month does not touch it. */
export function monthWindow(month: string, from: string, to: string): DayRange | null {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`Not a month in the form YYYY-MM: ${month}`);
  assertDay(from);
  assertDay(to);
  const first = `${month}-01`;
  const last = lastDayOfMonth(month);
  const start = first > from ? first : from;
  const end = last < to ? last : to;
  return start > end ? null : { from: start, to: end };
}

/**
 * The same days of the month before: sameDaysLastMonth('2026-11-19') = 2026-10-01 to 2026-10-19. The day is capped to the shorter month:
 * ('2026-03-31') = 2026-02-01 to 2026-02-28 (2028-02-29 in a leap year).
 */
export function sameDaysLastMonth(today: string): DayRange {
  assertDay(today);
  const last = shiftMonth(today.slice(0, 7), -1);
  const day = Math.min(Number(today.slice(8)), Number(lastDayOfMonth(last).slice(8)));
  return { from: `${last}-01`, to: `${last}-${two(day)}` };
}

export interface KpiWindows {
  today: string;
  /** The calendar month so far (Pakistan time): the first of the month to today. */
  month: DayRange;
  /** The same days of last month, the comparison for revenue, expenses and profit. */
  previous: DayRange;
  /** The last day of last month, the comparison for cash. */
  lastMonthEnd: string;
}

/** The dates a KPI card reads. `today` is the Pakistan day (the caller supplies it). */
export function kpiWindows(today: string): KpiWindows {
  assertDay(today);
  const month = today.slice(0, 7);
  return { today, month: { from: `${month}-01`, to: today }, previous: sameDaysLastMonth(today), lastMonthEnd: lastDayOfMonth(shiftMonth(month, -1)) };
}

/** The default range of the series routes: the last 6 calendar months, the current one included, up to today. */
export function defaultInsightRange(today: string): DayRange {
  assertDay(today);
  return { from: `${shiftMonth(today.slice(0, 7), -5)}-01`, to: today };
}

/* ------------------------------------------------------------------ change percent */

const plain = (value: DecimalInput): string => dec(value).toFixed();

/**
 * The KPI change from `before` to `now` as text with a sign and one decimal ("+25.0", "-101.1"), or null when `|before|` is under PKR 0.50
 * (a card against almost nothing says nothing). `(now - before) / |before| * 100`, halves away from zero. This is `changePercent` of the
 * contracts with the KPI minimum base, nothing more: 12,500 against 10,000 is "+25.0"; 5 against 0.20 is null.
 */
export function pctChange(now: DecimalInput, before: DecimalInput): string | null {
  return changePercent(plain(now), plain(before), CHANGE_PERCENT_KPI_MIN_BASE);
}

/** The same as a number for the card response (`25`, `-101.1`), or null. */
export function kpiDelta(now: DecimalInput, before: DecimalInput): number | null {
  const text = pctChange(now, before);
  return text === null ? null : Number(text);
}

/* ------------------------------------------------------------------ the display envelope */

/** What every answer says about its currency: PKR with rate 1.000000 by default, or USD at one saved rate. */
export interface DisplayEnvelope {
  currency: DisplayCurrency['currency'];
  /** PKR per 1 USD with six decimals; "1.000000" for PKR. */
  rate: string;
  rateDate: string | null;
}

export const envelopeOf = (display: DisplayCurrency): DisplayEnvelope => ({ currency: display.currency, rate: display.rate, rateDate: display.rateDate });

/** The answer in the display currency plus, for USD, the exact PKR figures in the same shape (`pkr` is null for PKR). */
export type WithDisplay<T> = DisplayEnvelope & T & { pkr: T | null };

/** Build a body once with PKR formatting and, for USD, once more with each number converted from its own PKR figure. */
function withDisplay<T extends object>(display: DisplayCurrency, build: (fmt: (value: DecimalInput) => string) => T): WithDisplay<T> {
  const pkr = build((v) => money(v));
  if (display.currency === 'PKR') return { ...envelopeOf(display), ...pkr, pkr: null };
  return { ...envelopeOf(display), ...build((v) => showMoney(v, display).amount), pkr };
}

/* ------------------------------------------------------------------ KPI cards */

export interface KpiInput {
  /** Today (Pakistan time). */
  asOf: string;
  /** The month so far: `pnl` of `kpiWindows(...).month`. */
  thisMonth: Pnl;
  /** The same days last month: `pnl` of `kpiWindows(...).previous`. */
  previousMonth: Pnl;
  cashToday: DecimalInput;
  cashLastMonthEnd: DecimalInput;
  receivables: Pick<AgingSummary, 'total' | 'openCount' | 'overdueCount'>;
}

export interface KpiBody {
  asOf: string;
  cash: string;
  cashDelta: number | null;
  revenue: string;
  revenueDelta: number | null;
  expenses: string;
  expensesDelta: number | null;
  profit: string;
  profitDelta: number | null;
  unpaidInvoices: string;
  unpaidCount: number;
  overdueCount: number;
}

export type FinanceKpis = WithDisplay<KpiBody>;

/**
 * The five cards. Revenue, expenses and profit are this month so far with a change against the same days last month; cash is today with a
 * change against the end of last month; unpaid invoices is the receivables total with the count of open invoices and how many are overdue
 * (due date before today). A negative profit is shown as it is; a change against a negative base uses its absolute value.
 */
export function buildKpis(input: KpiInput, display: DisplayCurrency = PKR_DISPLAY): FinanceKpis {
  const delta = {
    cash: kpiDelta(input.cashToday, input.cashLastMonthEnd),
    revenue: kpiDelta(input.thisMonth.revenue, input.previousMonth.revenue),
    expenses: kpiDelta(input.thisMonth.expenses, input.previousMonth.expenses),
    profit: kpiDelta(input.thisMonth.profit, input.previousMonth.profit),
  };
  return withDisplay(display, (fmt) => ({
    asOf: input.asOf,
    cash: fmt(input.cashToday),
    cashDelta: delta.cash,
    revenue: fmt(input.thisMonth.revenue),
    revenueDelta: delta.revenue,
    expenses: fmt(input.thisMonth.expenses),
    expensesDelta: delta.expenses,
    profit: fmt(input.thisMonth.profit),
    profitDelta: delta.profit,
    unpaidInvoices: fmt(input.receivables.total),
    unpaidCount: input.receivables.openCount,
    overdueCount: input.receivables.overdueCount,
  }));
}

/* ------------------------------------------------------------------ the series */

export interface RevenueExpenseBody {
  months: string[];
  revenue: string[];
  otherIncome: string[];
  expenses: string[];
  profit: string[];
}

/** Revenue, other income, expenses and profit by month: parallel arrays, one entry per month of the range (empty months are zeros). */
export function revenueExpenseSeries(monthly: readonly MonthlyPnl[], display: DisplayCurrency = PKR_DISPLAY): WithDisplay<RevenueExpenseBody> {
  return withDisplay(display, (fmt) => ({
    months: monthly.map((m) => m.month),
    revenue: monthly.map((m) => fmt(m.revenue)),
    otherIncome: monthly.map((m) => fmt(m.otherIncome)),
    expenses: monthly.map((m) => fmt(m.expenses)),
    profit: monthly.map((m) => fmt(m.profit)),
  }));
}

export interface ProfitTrendBody {
  months: string[];
  profit: string[];
}

/** The profit array of the same function, thinner. A negative month stays negative. */
export function profitTrendSeries(monthly: readonly MonthlyPnl[], display: DisplayCurrency = PKR_DISPLAY): WithDisplay<ProfitTrendBody> {
  return withDisplay(display, (fmt) => ({ months: monthly.map((m) => m.month), profit: monthly.map((m) => fmt(m.profit)) }));
}

export interface CashSeriesBody {
  months: string[];
  cash: string[];
}

/** Cash and bank at each month end (the last month: at the end of the range). */
export function cashSeries(monthEnds: readonly MonthEndCash[], display: DisplayCurrency = PKR_DISPLAY): WithDisplay<CashSeriesBody> {
  return withDisplay(display, (fmt) => ({ months: monthEnds.map((m) => m.month), cash: monthEnds.map((m) => fmt(m.cash)) }));
}

/* ------------------------------------------------------------------ expense breakdown */

/** The `top` of a request: missing gives 6; otherwise a whole number from 1 to 12 (anything else is a RangeError, the route says 400). */
export function breakdownTop(top?: number | null): number {
  if (top === undefined || top === null) return DEFAULT_BREAKDOWN_TOP;
  if (!Number.isInteger(top) || top < 1 || top > MAX_BREAKDOWN_TOP) throw new RangeError(`top must be a whole number from 1 to ${MAX_BREAKDOWN_TOP}`);
  return top;
}

export interface BreakdownSplit {
  /** The top N expense accounts with a positive net amount, largest first. */
  kept: ExpenseAccountAmount[];
  /** The positive accounts beyond the top N (the slice "Everything else"). */
  rest: ExpenseAccountAmount[];
  /** The sum of the accounts whose net is zero or negative (normally 0.00). They are in no slice. */
  notShown: Decimal;
  /** Total expenses: sum of every expense account = sum(slices) + notShown (invariant I2). */
  total: Decimal;
}

const byAmountThenCode = (a: ExpenseAccountAmount, b: ExpenseAccountAmount) => b.amount.comparedTo(a.amount) || a.code.localeCompare(b.code, 'en', { numeric: true });

/** Which expense accounts are slices and which are "everything else". The drill-down uses the same split, so the two always agree. */
export function splitExpenses(rows: readonly ExpenseAccountAmount[], top?: number | null): BreakdownSplit {
  const n = breakdownTop(top);
  const sorted = [...rows].sort(byAmountThenCode);
  const positive = sorted.filter((r) => r.amount.gt(0));
  const notShown = sorted.filter((r) => !r.amount.gt(0)).reduce((t, r) => t.plus(r.amount), ZERO);
  const kept = positive.slice(0, n);
  const rest = positive.slice(n);
  const total = positive.reduce((t, r) => t.plus(r.amount), notShown);
  return { kept, rest, notShown, total };
}

export interface BreakdownSlice {
  /** The account id, or 'other'. */
  key: string;
  /** Null for the "Everything else" slice. */
  code: string | null;
  name: string;
  amount: string;
  /** A percent of the sum of the slices, one decimal. */
  share: number;
}

export interface ExpenseBreakdownBody {
  total: string;
  notShown: string;
  slices: BreakdownSlice[];
}

/**
 * The expense breakdown: the top N accounts with a positive net amount, largest first, the rest summed into one slice "Everything else".
 * sum(slices) + notShown = total expenses. Example, top 2, Salary 900,000.00, Office 45,000.00, Software 30,000.00: slices Salary
 * 900,000.00, Office 45,000.00, Everything else 30,000.00, total 975,000.00 (USD 3,439.15 at 283.50: converted from the total).
 */
export function expenseBreakdown(rows: readonly ExpenseAccountAmount[], top: number | null | undefined, display: DisplayCurrency = PKR_DISPLAY): WithDisplay<ExpenseBreakdownBody> {
  const split = splitExpenses(rows, top);
  const other = split.rest.reduce((t, r) => t.plus(r.amount), ZERO);
  const parts = [
    ...split.kept.map((r) => ({ key: r.accountId, code: r.code as string | null, name: r.name, amount: r.amount })),
    ...(split.rest.length ? [{ key: OTHER_SLICE_KEY, code: null as string | null, name: OTHER_SLICE_NAME, amount: other }] : []),
  ];
  const sliceTotal = parts.reduce((t, p) => t.plus(p.amount), ZERO);
  const shareOf = (amount: Decimal): number => (sliceTotal.isZero() ? 0 : amount.div(sliceTotal).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toNumber());
  return withDisplay(display, (fmt) => ({
    total: fmt(split.total),
    notShown: fmt(split.notShown),
    slices: parts.map((p) => ({ key: p.key, code: p.code, name: p.name, amount: fmt(p.amount), share: shareOf(p.amount) })),
  }));
}

/* ------------------------------------------------------------------ unpaid invoices by age */

export interface AgingBody {
  asOf: string;
  total: string;
  openCount: number;
  overdueCount: number;
  buckets: Array<{ key: AgingBucketKey; label: string; amount: string; count: number }>;
}

/** The four issue-date buckets (M9's rule) with the total; the bucket amounts are converted one by one from their own PKR amounts. */
export function agingSeries(aging: AgingSummary, display: DisplayCurrency = PKR_DISPLAY): WithDisplay<AgingBody> {
  return withDisplay(display, (fmt) => ({
    asOf: aging.asOf,
    total: fmt(aging.total),
    openCount: aging.openCount,
    overdueCount: aging.overdueCount,
    buckets: aging.buckets.map((b) => ({ key: b.key, label: b.label, amount: fmt(b.amount), count: b.count })),
  }));
}

/* ------------------------------------------------------------------ profit by project or client */

export type ProfitBy = 'project' | 'client';

export interface ProfitByShown {
  key: string | null;
  label: string;
  revenue: string;
  costs: string;
  profit: string;
}

export interface ProfitByBody {
  by: ProfitBy;
  /** Tagged groups, highest profit first. */
  rows: ProfitByShown[];
  /** The group with no project or client: shown apart, never a bar. */
  untagged: ProfitByShown;
}

/** Rows highest profit first; the untagged group is separate. sum(rows) + untagged = net profit (I1). Each number is converted on its own. */
export function profitBySeries(by: ProfitBy, result: Pick<ProfitByResult, 'rows' | 'untagged'>, display: DisplayCurrency = PKR_DISPLAY): WithDisplay<ProfitByBody> {
  return withDisplay(display, (fmt) => {
    const shown = (r: ProfitByRow): ProfitByShown => ({ key: r.key, label: r.label, revenue: fmt(r.revenue), costs: fmt(r.costs), profit: fmt(r.profit) });
    return { by, rows: result.rows.map(shown), untagged: shown(result.untagged) };
  });
}

/* ------------------------------------------------------------------ drill-down */

export const DRILL_KINDS = ['revenue-month', 'expense-month', 'profit-month', 'cash-month', 'expense-account', 'project', 'client', 'aging-bucket'] as const;
export type DrillKind = (typeof DRILL_KINDS)[number];

const MONTH_KINDS: ReadonlySet<DrillKind> = new Set<DrillKind>(['revenue-month', 'expense-month', 'profit-month', 'cash-month']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why a drill key does not fit its kind, or null when it does. */
export function drillKeyProblem(kind: DrillKind, key: string): string | null {
  if (!(DRILL_KINDS as readonly string[]).includes(kind)) return `Unknown drill-down kind ${String(kind)}`;
  if (MONTH_KINDS.has(kind)) return MONTH_PATTERN.test(key) ? null : 'The key of this drill-down is a month like 2026-11';
  if (kind === 'expense-account') return key === OTHER_SLICE_KEY || UUID.test(key) ? null : "The key is an account or 'other'";
  if (kind === 'project' || kind === 'client') return key === NONE_KEY || UUID.test(key) ? null : `The key is a ${kind} or 'none'`;
  return (AGING_BUCKET_KEYS as readonly string[]).includes(key) ? null : 'The key is an age bucket: 0-30, 31-60, 61-90 or 90+';
}

/**
 * The days a drill-down reads: a month drill is that month inside the range (null when the month is outside it), every other kind the
 * whole range. (The aging drill is "as at" a day and reads no range.)
 */
export function drillWindow(kind: DrillKind, key: string, from: string, to: string): DayRange | null {
  if (MONTH_KINDS.has(kind)) return monthWindow(key, from, to);
  assertDay(from);
  assertDay(to);
  return from > to ? null : { from, to };
}

/**
 * What one line contributes to a drill-down of this kind, or null when the line does not belong to it (wrong account class).
 *   revenue-month     credit - debit on revenue accounts
 *   expense-month     debit - credit on expense accounts
 *   profit-month      credit - debit on revenue, other income and expense accounts (so the lines add up to the month's profit)
 *   cash-month        debit - credit on cash accounts (the movement)
 *   expense-account   debit - credit on expense accounts
 *   project / client  credit - debit on revenue, other income and expense accounts (the profit effect)
 * The aging drill lists invoices, not lines (`shapeAgingDrill`).
 */
export function drillAmount(kind: DrillKind, cls: AccountClass, debit: DecimalInput, credit: DecimalInput): Decimal | null {
  const debitMinusCredit = dec(debit).minus(dec(credit));
  switch (kind) {
    case 'revenue-month':
      return cls === 'revenue' ? debitMinusCredit.negated() : null;
    case 'expense-month':
    case 'expense-account':
      return cls === 'expense' ? debitMinusCredit : null;
    case 'profit-month':
    case 'project':
    case 'client':
      return cls === 'revenue' || cls === 'other_income' || cls === 'expense' ? debitMinusCredit.negated() : null;
    case 'cash-month':
      return cls === 'cash' ? debitMinusCredit : null;
    case 'aging-bucket':
      return null;
  }
}

/**
 * The expense accounts a drill key stands for, using the SAME split as the breakdown: 'other' is every positive account beyond the top N;
 * an account id is that account (null when it is not an expense account of the list).
 */
export function expenseDrillAccountIds(rows: readonly ExpenseAccountAmount[], top: number | null | undefined, key: string): string[] | null {
  if (key === OTHER_SLICE_KEY) return splitExpenses(rows, top).rest.map((r) => r.accountId);
  return rows.some((r) => r.accountId === key) ? [key] : null;
}

/** A posted ledger line as the drill query returns it (PKR base amounts). */
export interface DrillLine {
  lineId: string;
  entryId: string;
  entryNumber: string;
  date: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  description: string;
  partyName: string | null;
  debit: DecimalInput;
  credit: DecimalInput;
}

export interface DrillItem extends Omit<DrillLine, 'accountId' | 'debit' | 'credit'> {
  /** What the line adds to the bar, in PKR (see `drillAmount`). */
  amount: Decimal;
}

/** The lines that belong to the drill kind, with their amounts; a line of another class is dropped. */
export function drillItems(accounts: readonly AggregationAccount[], kind: DrillKind, lines: readonly DrillLine[]): DrillItem[] {
  const classes = new Map(accounts.map((a) => [a.id, classifyAccount(a)] as const));
  const items: DrillItem[] = [];
  for (const l of lines) {
    const cls = classes.get(l.accountId);
    if (cls === undefined) throw new RangeError(`A ledger line names an account that is not in the chart: ${l.accountId}`);
    const amount = drillAmount(kind, cls, l.debit, l.credit);
    if (amount === null) continue;
    items.push({
      lineId: l.lineId,
      entryId: l.entryId,
      entryNumber: l.entryNumber,
      date: l.date,
      accountCode: l.accountCode,
      accountName: l.accountName,
      description: l.description,
      partyName: l.partyName,
      amount,
    });
  }
  return items;
}

/** The title of a drill-down. `label` is the name of the account, project or client when the key is an id. */
export function drillTitle(kind: DrillKind, key: string, label?: string): string {
  switch (kind) {
    case 'revenue-month':
      return `Revenue, ${monthLabel(key)}`;
    case 'expense-month':
      return `Expenses, ${monthLabel(key)}`;
    case 'profit-month':
      return `Profit, ${monthLabel(key)}`;
    case 'cash-month':
      return `Cash movement, ${monthLabel(key)}`;
    case 'expense-account':
      return key === OTHER_SLICE_KEY ? `Expenses: ${OTHER_SLICE_NAME.toLowerCase()}` : `Expenses: ${label ?? 'account'}`;
    case 'project':
      return key === NONE_KEY ? 'Lines with no project' : `Project ${label ?? ''}`.trim();
    case 'client':
      return key === NONE_KEY ? 'Lines with no client' : `Client ${label ?? ''}`.trim();
    case 'aging-bucket':
      return `Unpaid invoices aged ${AGING_BUCKET_LABELS[key as AgingBucketKey] ?? key}`;
  }
}

export interface DrillItemView {
  lineId: string;
  entryId: string;
  entryNumber: string;
  date: string;
  accountCode: string;
  accountName: string;
  description: string;
  partyName: string | null;
  /** PKR. */
  amount: string;
}

export interface DrillView extends DisplayEnvelope {
  kind: DrillKind;
  key: string;
  title: string;
  from: string;
  to: string;
  /** How many lines there are (not the length of `items` when cut). */
  count: number;
  truncated: boolean;
  /** Always exact (an aggregate, not the sum of the page): the PKR figure and the same shown in the display currency. */
  total: { pkr: string; display: string };
  items: DrillItemView[];
}

export interface ShapeDrillInput {
  kind: DrillKind;
  key: string;
  title: string;
  from: string;
  to: string;
  items: readonly DrillItem[];
  display?: DisplayCurrency;
  /** When the caller loaded only the newest lines but counted and summed them all in SQL. Without it both come from `items`. */
  exact?: { count: number; total: DecimalInput };
  /** The line limit; the route uses `DRILL_MAX_LINES`. */
  limit?: number;
}

/**
 * The drill-down answer: lines newest first (date, then entry number, both descending, then line id), cut at the limit, `total` exact. Lines
 * are in PKR so they add up to the PKR total of the bar (I5); the header carries the converted figure and the rate.
 */
export function shapeDrill(input: ShapeDrillInput): DrillView {
  const display = input.display ?? PKR_DISPLAY;
  const limit = input.limit ?? DRILL_MAX_LINES;
  const sorted = [...input.items].sort((a, b) => b.date.localeCompare(a.date) || b.entryNumber.localeCompare(a.entryNumber, 'en', { numeric: true }) || a.lineId.localeCompare(b.lineId));
  const exactTotal = input.exact ? dec(input.exact.total) : sorted.reduce((t, i) => t.plus(i.amount), ZERO);
  const count = input.exact ? input.exact.count : sorted.length;
  const shown = sorted.slice(0, limit);
  return {
    ...envelopeOf(display),
    kind: input.kind,
    key: input.key,
    title: input.title,
    from: input.from,
    to: input.to,
    count,
    truncated: count > shown.length,
    total: { pkr: money(exactTotal), display: showMoney(exactTotal, display).amount },
    items: shown.map((i) => ({
      lineId: i.lineId,
      entryId: i.entryId,
      entryNumber: i.entryNumber,
      date: i.date,
      accountCode: i.accountCode,
      accountName: i.accountName,
      description: i.description,
      partyName: i.partyName,
      amount: money(i.amount),
    })),
  };
}

export interface AgingDrillItemView {
  invoiceId: string;
  number: string;
  partyName: string;
  issueDate: string;
  dueDate: string;
  ageDays: number;
  /** What is still open, PKR. */
  open: string;
  entryId: string | null;
}

export interface AgingDrillView extends DisplayEnvelope {
  kind: 'aging-bucket';
  key: AgingBucketKey;
  title: string;
  asOf: string;
  count: number;
  truncated: boolean;
  total: { pkr: string; display: string };
  items: AgingDrillItemView[];
}

/** The invoices of one age bucket, oldest first; they add up to the bucket (I5). */
export function shapeAgingDrill(aging: AgingSummary, key: AgingBucketKey, display: DisplayCurrency = PKR_DISPLAY, limit = DRILL_MAX_LINES): AgingDrillView {
  if (!(AGING_BUCKET_KEYS as readonly string[]).includes(key)) throw new RangeError(`Not an age bucket: ${String(key)}`);
  const inBucket = aging.items.filter((i) => i.bucket === key);
  const total = inBucket.reduce((t, i) => t.plus(i.open), ZERO);
  const shown = inBucket.slice(0, limit);
  return {
    ...envelopeOf(display),
    kind: 'aging-bucket',
    key,
    title: drillTitle('aging-bucket', key),
    asOf: aging.asOf,
    count: inBucket.length,
    truncated: inBucket.length > shown.length,
    total: { pkr: money(total), display: showMoney(total, display).amount },
    items: shown.map((i) => ({ invoiceId: i.invoiceId, number: i.number, partyName: i.partyName, issueDate: i.issueDate, dueDate: i.dueDate, ageDays: i.ageDays, open: money(i.open), entryId: i.entryId })),
  };
}
