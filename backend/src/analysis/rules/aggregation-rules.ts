/**
 * The pure rules of the shared figures behind the graphs (Module 11, design 4.2, rules A1 to A7; RECONCILIATION A.10, A.11, B6, B7).
 * No Nest, no Prisma, no database. Money is `Decimal` (`common/money.ts`), days are 'YYYY-MM-DD' and months 'YYYY-MM'.
 *
 * There is ONE aggregation service: `StatementDataService` in `backend/src/statements/`. A later task adds its database-reading
 * methods (`pnl`, `pnlByMonth`, `cashAt`, `receivables`, `displayRate`) and calls THESE functions on the rows it reads, so a graph, a
 * KPI card, a drill-down and a statement all go through the same arithmetic. Nothing here reads a database.
 *
 *  A1 classification   `classifyAccount` IS `classOf` of `finance/figures/account-classes.ts` (re-exported, not a second definition).
 *                      Order: oci (equity only), cash (bank flag), other_income (income + fx_gain_loss), revenue, expense, other.
 *  A2 definitions      from POSTED lines in PKR (base debit and credit):
 *                        revenue      = sum(credit - debit) over class revenue
 *                        other income = sum(credit - debit) over class other_income (negative = exchange loss)
 *                        expenses     = sum(debit - credit) over class expense
 *                        profit       = revenue + other income - expenses       (OCI never reaches profit)
 *                        cash at D    = sum(debit - credit) over class cash, lines dated on or before D
 *  A3 inputs           the service groups posted lines by account (and by month) in SQL and hands the grouped rows here. A row for an
 *                      account that is not in the chart, or a month outside the list asked for, is a bug in the caller: it throws a
 *                      RangeError instead of being dropped (a dropped row would make I1 to I6 quietly wrong).
 *  A5 aging            M9's rule: four buckets by days since the ISSUE date (0-30, 31-60, 61-90, 90+). "Overdue" (KPI card) is counted
 *                      from the DUE date: an open invoice whose due date is before the report day.
 *  A6 display currency one saved rate; each shown number is converted from its own exact PKR total, never line by line and then added
 *                      (`showMoney`). PKR is the default and returns the figure unchanged; the PKR figure and the rate always travel with it.
 *  A7 invariants       I1 to I6 of the design as pure checks (`invariantProfit` ... `invariantPostedTotals`), plus I7 (display
 *                      consistency) added by this task. Each returns an `InvariantResult`; the database tests call them on real data.
 */
import { dec, money, ZERO, type Decimal, type DecimalInput } from '../../common/money';
import { MONTH_PATTERN } from '../../common/pakistan-time';
import { classOf, type AccountClass, type AccountLike } from '../../finance/figures/account-classes';
import { isRealDay } from '../../statements/rules/statement-range';
import { PKR_DISPLAY, toDisplayAmount, usdDisplay, type DisplayCurrency } from '../../statements/rules/statement-usd';

export { PKR_DISPLAY, usdDisplay };
export type { AccountClass, AccountLike, DisplayCurrency };

/* ------------------------------------------------------------------ A1: classification */

/** The one class function (RECONCILIATION B6). Kept under the name the Module 11 design uses. */
export const classifyAccount = classOf;

/** A ledger account as the aggregation sees it: the shared class fields plus the id the grouped rows refer to. */
export interface AggregationAccount extends AccountLike {
  id: string;
  name?: string;
}

/** The class of every account, by id. */
export function accountClasses(accounts: readonly AggregationAccount[]): Map<string, AccountClass> {
  return new Map(accounts.map((a) => [a.id, classifyAccount(a)] as const));
}

/** The ids of the accounts in any of the given classes (the drill-down asks for "the lines of this class"). */
export function accountIdsOfClass(accounts: readonly AggregationAccount[], ...classes: AccountClass[]): Set<string> {
  const wanted = new Set<AccountClass>(classes);
  return new Set(accounts.filter((a) => wanted.has(classifyAccount(a))).map((a) => a.id));
}

function classOfRow(classes: ReadonlyMap<string, AccountClass>, accountId: string): AccountClass {
  const cls = classes.get(accountId);
  if (cls === undefined) throw new RangeError(`A ledger row names an account that is not in the chart: ${accountId}`);
  return cls;
}

/* ------------------------------------------------------------------ rows */

/** Posted lines of one account, summed in base PKR (debit and credit are separate sums, as the SQL returns them). */
export interface LedgerNet {
  accountId: string;
  debit: DecimalInput;
  credit: DecimalInput;
}

/** The same, for one calendar month ('YYYY-MM' of the entry date). */
export interface MonthlyLedgerNet extends LedgerNet {
  month: string;
}

const debitMinusCredit = (r: LedgerNet): Decimal => dec(r.debit).minus(dec(r.credit));

function assertMonths(months: readonly string[]): void {
  const seen = new Set<string>();
  for (const m of months) {
    if (!MONTH_PATTERN.test(m)) throw new RangeError(`Not a month in the form YYYY-MM: ${m}`);
    if (seen.has(m)) throw new RangeError(`The month ${m} is listed twice`);
    seen.add(m);
  }
}

/* ------------------------------------------------------------------ A2: profit and loss */

export interface Pnl {
  revenue: Decimal;
  otherIncome: Decimal;
  expenses: Decimal;
  profit: Decimal;
}

export const EMPTY_PNL: Readonly<Pnl> = Object.freeze({ revenue: ZERO, otherIncome: ZERO, expenses: ZERO, profit: ZERO });

/** Revenue, other income, expenses and net profit of the rows given (one window; the caller selected the dates). */
export function pnl(accounts: readonly AggregationAccount[], rows: Iterable<LedgerNet>): Pnl {
  const classes = accountClasses(accounts);
  let revenue = ZERO;
  let otherIncome = ZERO;
  let expenses = ZERO;
  for (const r of rows) {
    switch (classOfRow(classes, r.accountId)) {
      case 'revenue':
        revenue = revenue.minus(debitMinusCredit(r));
        break;
      case 'other_income':
        otherIncome = otherIncome.minus(debitMinusCredit(r));
        break;
      case 'expense':
        expenses = expenses.plus(debitMinusCredit(r));
        break;
      default:
        break; // cash, oci and every other account never reach profit
    }
  }
  return { revenue, otherIncome, expenses, profit: revenue.plus(otherIncome).minus(expenses) };
}

export interface MonthlyPnl extends Pnl {
  month: string;
}

/**
 * One row per month of `months`, in that order, zero filled: a month with no posted line is all zeros (the graph shows a flat point, not
 * a gap). A row whose month is not in the list throws a RangeError.
 */
export function pnlByMonth(accounts: readonly AggregationAccount[], rows: readonly MonthlyLedgerNet[], months: readonly string[]): MonthlyPnl[] {
  assertMonths(months);
  const byMonth = new Map<string, MonthlyLedgerNet[]>(months.map((m): [string, MonthlyLedgerNet[]] => [m, []]));
  for (const r of rows) {
    const list = byMonth.get(r.month);
    if (!list) throw new RangeError(`A ledger row is dated in ${r.month}, which is outside the months asked for`);
    list.push(r);
  }
  return months.map((month) => ({ month, ...pnl(accounts, byMonth.get(month)!) }));
}

/** The sum of several windows (the months of a range add up to the range: invariant I1). */
export function sumPnl(list: Iterable<Pnl>): Pnl {
  let revenue = ZERO;
  let otherIncome = ZERO;
  let expenses = ZERO;
  for (const p of list) {
    revenue = revenue.plus(p.revenue);
    otherIncome = otherIncome.plus(p.otherIncome);
    expenses = expenses.plus(p.expenses);
  }
  return { revenue, otherIncome, expenses, profit: revenue.plus(otherIncome).minus(expenses) };
}

export interface ExpenseAccountAmount {
  accountId: string;
  code: string;
  name: string;
  /** debit - credit of the expense account in the window; a refund can make it zero or negative. */
  amount: Decimal;
}

/**
 * Net amount of every expense account that has a row, largest first (ties by code, numbers compared as numbers). Accounts of any other
 * class are ignored. The sum of the amounts is the window's total expenses.
 */
export function expenseByAccount(accounts: readonly AggregationAccount[], rows: Iterable<LedgerNet>): ExpenseAccountAmount[] {
  const byId = new Map(accounts.map((a) => [a.id, a] as const));
  const classes = accountClasses(accounts);
  const totals = new Map<string, Decimal>();
  for (const r of rows) {
    if (classOfRow(classes, r.accountId) !== 'expense') continue;
    totals.set(r.accountId, (totals.get(r.accountId) ?? ZERO).plus(debitMinusCredit(r)));
  }
  return [...totals.entries()]
    .map(([accountId, amount]) => {
      const a = byId.get(accountId)!;
      return { accountId, code: a.code, name: a.name ?? a.code, amount };
    })
    .sort((a, b) => b.amount.comparedTo(a.amount) || a.code.localeCompare(b.code, 'en', { numeric: true }));
}

/* ------------------------------------------------------------------ profit by project or client */

/** Posted lines grouped by the tag (project or client) and the account: `key` null = no tag. */
export interface ProfitByLine extends LedgerNet {
  key: string | null;
  label: string;
}

export interface ProfitByRow {
  key: string | null;
  label: string;
  /** Revenue plus other income (credit - debit of income accounts). */
  revenue: Decimal;
  /** Expenses (debit - credit of expense accounts). */
  costs: Decimal;
  profit: Decimal;
}

export interface ProfitByResult {
  /** Tagged groups, highest profit first (ties by label). */
  rows: ProfitByRow[];
  /** The group with no tag (`key` null); zeros when nothing is untagged. Never a bar. */
  untagged: ProfitByRow;
  /** All groups together: equals the net profit of the same window (invariant I1). */
  total: Decimal;
}

/**
 * Profit by tag. Lines are taken from the classes revenue, other_income and expense only (cash, OCI and the rest are left out, like
 * everywhere else). sum(rows) + untagged = net profit of the same lines.
 */
export function profitByKey(accounts: readonly AggregationAccount[], lines: Iterable<ProfitByLine>, untaggedLabel = 'Not tagged'): ProfitByResult {
  const classes = accountClasses(accounts);
  const groups = new Map<string, { key: string | null; label: string; revenue: Decimal; costs: Decimal }>();
  for (const l of lines) {
    const cls = classOfRow(classes, l.accountId);
    if (cls !== 'revenue' && cls !== 'other_income' && cls !== 'expense') continue;
    const id = l.key ?? '';
    const g = groups.get(id) ?? { key: l.key, label: l.label, revenue: ZERO, costs: ZERO };
    if (cls === 'expense') g.costs = g.costs.plus(debitMinusCredit(l));
    else g.revenue = g.revenue.minus(debitMinusCredit(l));
    groups.set(id, g);
  }
  const rowOf = (g: { key: string | null; label: string; revenue: Decimal; costs: Decimal }): ProfitByRow => ({ ...g, profit: g.revenue.minus(g.costs) });
  const tagged = [...groups.values()].filter((g) => g.key !== null).map(rowOf);
  tagged.sort((a, b) => b.profit.comparedTo(a.profit) || a.label.localeCompare(b.label, 'en') || String(a.key).localeCompare(String(b.key)));
  const none = groups.get('');
  const untagged: ProfitByRow = none ? rowOf(none) : { key: null, label: untaggedLabel, revenue: ZERO, costs: ZERO, profit: ZERO };
  const total = tagged.reduce((t, r) => t.plus(r.profit), untagged.profit);
  return { rows: tagged, untagged, total };
}

/* ------------------------------------------------------------------ A2: cash */

/** Cash and bank at one day: debit - credit over class cash of the rows given (all posted lines dated on or before that day). */
export function cashBalance(accounts: readonly AggregationAccount[], balances: Iterable<LedgerNet>): Decimal {
  const classes = accountClasses(accounts);
  let total = ZERO;
  for (const r of balances) if (classOfRow(classes, r.accountId) === 'cash') total = total.plus(debitMinusCredit(r));
  return total;
}

export interface MonthEndCash {
  month: string;
  /** The cash balance at the end of the month (for the last month of a range: at the last day asked for). */
  cash: Decimal;
  /** The change of cash during the month (what drill kind `cash-month` lists). */
  movement: Decimal;
}

/**
 * Cash at the end of each month: `opening` is every posted line dated BEFORE the first day of the range, `rows` the lines inside the
 * range grouped by month. The last month holds only the days up to the range end, so its value is the cash at that day.
 */
export function cashAtMonthEnds(accounts: readonly AggregationAccount[], opening: Iterable<LedgerNet>, rows: readonly MonthlyLedgerNet[], months: readonly string[]): MonthEndCash[] {
  assertMonths(months);
  const classes = accountClasses(accounts);
  const movements = new Map<string, Decimal>(months.map((m): [string, Decimal] => [m, ZERO]));
  for (const r of rows) {
    const current = movements.get(r.month);
    if (current === undefined) throw new RangeError(`A ledger row is dated in ${r.month}, which is outside the months asked for`);
    if (classOfRow(classes, r.accountId) === 'cash') movements.set(r.month, current.plus(debitMinusCredit(r)));
  }
  let running = cashBalance(accounts, opening);
  return months.map((month) => {
    const movement = movements.get(month)!;
    running = running.plus(movement);
    return { month, cash: running, movement };
  });
}

/* ------------------------------------------------------------------ A5: receivables aging */

export const AGING_BUCKET_KEYS = ['0-30', '31-60', '61-90', '90+'] as const;
export type AgingBucketKey = (typeof AGING_BUCKET_KEYS)[number];

export const AGING_BUCKET_LABELS: Readonly<Record<AgingBucketKey, string>> = {
  '0-30': '0 to 30 days',
  '31-60': '31 to 60 days',
  '61-90': '61 to 90 days',
  '90+': 'Over 90 days',
};

/** M9's bucket of an age in whole days since the issue date: up to 30, up to 60, up to 90, then 90+. A negative age is a bug. */
export function agingBucketOf(ageDays: number): AgingBucketKey {
  if (!Number.isInteger(ageDays) || ageDays < 0) throw new RangeError(`An age in days is a whole number of 0 or more, not ${ageDays}`);
  return ageDays <= 30 ? '0-30' : ageDays <= 60 ? '31-60' : ageDays <= 90 ? '61-90' : '90+';
}

const MS_PER_DAY = 86_400_000;

/** Whole days from `from` to `to` (negative when `to` is earlier). Both must be real days. */
export function daysSince(from: string, to: string): number {
  if (!isRealDay(from) || !isRealDay(to)) throw new RangeError(`Not real days like 2026-11-19: ${from}, ${to}`);
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / MS_PER_DAY);
}

/** An invoice with something still to pay, as the service reads it (posted, not cancelled, payments dated up to the report day applied). */
export interface OpenInvoice {
  id: string;
  number: string;
  entryId?: string | null;
  partyId?: string | null;
  partyName: string;
  issueDate: string;
  dueDate: string;
  /** What is still open, in PKR. Zero or less = paid, left out. */
  openBase: DecimalInput;
}

export interface AgingItem {
  invoiceId: string;
  number: string;
  entryId: string | null;
  partyId: string | null;
  partyName: string;
  issueDate: string;
  dueDate: string;
  ageDays: number;
  bucket: AgingBucketKey;
  /** Open amount in PKR. */
  open: Decimal;
  /** Due date before the report day. */
  overdue: boolean;
}

export interface AgingBucketTotal {
  key: AgingBucketKey;
  label: string;
  amount: Decimal;
  count: number;
}

export interface AgingSummary {
  asOf: string;
  buckets: AgingBucketTotal[];
  total: Decimal;
  /** Open invoices (the KPI "unpaid count"). */
  openCount: number;
  /** Open invoices whose DUE date is before the report day (the KPI "overdue count"). */
  overdueCount: number;
  /** Oldest issue date first, then number. */
  items: AgingItem[];
}

/**
 * Receivables aging as at `asOf`. An invoice issued after `asOf` does not exist yet and an invoice with nothing open is paid: both are
 * left out. Ageing counts days from the ISSUE date; a day exactly 30 old is still in 0-30. Overdue means the due date is strictly
 * before `asOf` (an invoice due today is not overdue yet).
 */
export function buildAging(invoices: Iterable<OpenInvoice>, asOf: string): AgingSummary {
  if (!isRealDay(asOf)) throw new RangeError(`The report day must be a real day like 2026-11-19, not ${asOf}`);
  const buckets: AgingBucketTotal[] = AGING_BUCKET_KEYS.map((key) => ({ key, label: AGING_BUCKET_LABELS[key], amount: ZERO, count: 0 }));
  const items: AgingItem[] = [];
  for (const inv of invoices) {
    const open = dec(inv.openBase);
    if (open.lte(0)) continue;
    const ageDays = daysSince(inv.issueDate, asOf);
    if (ageDays < 0) continue;
    if (!isRealDay(inv.dueDate)) throw new RangeError(`Invoice ${inv.number} has a due date that is not a real day: ${inv.dueDate}`);
    const bucket = agingBucketOf(ageDays);
    const slot = buckets.find((b) => b.key === bucket)!;
    slot.amount = slot.amount.plus(open);
    slot.count++;
    items.push({
      invoiceId: inv.id,
      number: inv.number,
      entryId: inv.entryId ?? null,
      partyId: inv.partyId ?? null,
      partyName: inv.partyName,
      issueDate: inv.issueDate,
      dueDate: inv.dueDate,
      ageDays,
      bucket,
      open,
      overdue: inv.dueDate < asOf,
    });
  }
  items.sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number, 'en', { numeric: true }));
  const total = buckets.reduce((t, b) => t.plus(b.amount), ZERO);
  return { asOf, buckets, total, openCount: items.length, overdueCount: items.filter((i) => i.overdue).length, items };
}

/* ------------------------------------------------------------------ A6: display currency */

/** A figure as shown and as it is: `amount` is in the display currency, `pkr` the exact PKR figure it came from. */
export interface MoneyShown {
  amount: string;
  pkr: string;
}

/**
 * One shown number, converted from ITS OWN exact PKR figure at the one rate of `display` (never per line and then added). PKR returns
 * the figure unchanged. USD is `round2(pkr / rate)`, half away from zero.
 */
export function showMoney(pkr: DecimalInput, display: DisplayCurrency = PKR_DISPLAY): MoneyShown {
  const exact = money(pkr);
  return { amount: toDisplayAmount(exact, display), pkr: exact };
}

/* ------------------------------------------------------------------ A7: invariants */

export type InvariantId = 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7';

export interface InvariantResult {
  id: InvariantId;
  ok: boolean;
  /** True when fewer than two figures were given, so nothing could be compared (ok is then true). */
  skipped: boolean;
  /** Plain words naming the figures that disagree; null when ok. */
  message: string | null;
  values: Array<{ label: string; amount: string }>;
}

interface NamedAmount {
  label: string;
  value: DecimalInput | null | undefined;
}

/** All the figures given must be equal to the paisa. Figures that are null or undefined were not available and are skipped. */
function allEqual(id: InvariantId, title: string, entries: readonly NamedAmount[]): InvariantResult {
  const values = entries.filter((e) => e.value !== null && e.value !== undefined).map((e) => ({ label: e.label, amount: money(e.value) }));
  if (values.length < 2) return { id, ok: true, skipped: true, message: null, values };
  const first = values[0];
  const different = values.filter((v) => v.amount !== first.amount);
  if (different.length === 0) return { id, ok: true, skipped: false, message: null, values };
  const list = values.map((v) => `${v.label} ${v.amount}`).join(', ');
  return { id, ok: false, skipped: false, message: `${id}: ${title} must be the same figure, but they are: ${list}`, values };
}

const sumOf = (list: Iterable<DecimalInput>): Decimal => {
  let total = ZERO;
  for (const v of list) total = total.plus(dec(v));
  return total;
};

export interface ProfitInvariantInput {
  /** The profit of each month of the range. */
  monthly: readonly DecimalInput[];
  /** The profit of the whole range in one query. */
  range: DecimalInput;
  /** Module 10's net profit for the same dates. */
  statementNetProfit?: DecimalInput | null;
  byProject?: Pick<ProfitByResult, 'rows' | 'untagged'> | null;
  byClient?: Pick<ProfitByResult, 'rows' | 'untagged'> | null;
}

/** I1: sum of monthly profit = profit of the range = statement net profit = sum of project rows + untagged = same for clients. */
export function invariantProfit(v: ProfitInvariantInput): InvariantResult {
  const tagged = (r: Pick<ProfitByResult, 'rows' | 'untagged'> | null | undefined) => (r ? sumOf(r.rows.map((x) => x.profit)).plus(r.untagged.profit) : null);
  return allEqual('I1', 'profit', [
    { label: 'sum of the months', value: sumOf(v.monthly) },
    { label: 'the whole range', value: v.range },
    { label: 'income statement', value: v.statementNetProfit },
    { label: 'profit by project', value: tagged(v.byProject) },
    { label: 'profit by client', value: tagged(v.byClient) },
  ]);
}

export interface ExpenseInvariantInput {
  monthly: readonly DecimalInput[];
  /** The expense breakdown: slices, notShown, and the total it states (all PKR). */
  breakdown?: { slices: readonly DecimalInput[]; notShown: DecimalInput; total: DecimalInput } | null;
  /** Module 10's total expenses for the same dates. */
  statementExpenses?: DecimalInput | null;
  /** The KPI card's expenses next to the figure of the same days from the series. */
  kpi?: { cardExpenses: DecimalInput; seriesExpenses: DecimalInput } | null;
}

/** I2: sum of monthly expenses = sum(slices) + notShown = the breakdown total = statement total; and the KPI card = the series for its days. */
export function invariantExpenses(v: ExpenseInvariantInput): InvariantResult {
  const slicesPlusNotShown = v.breakdown ? sumOf(v.breakdown.slices).plus(dec(v.breakdown.notShown)) : null;
  const base = allEqual('I2', 'expenses', [
    { label: 'sum of the months', value: sumOf(v.monthly) },
    { label: 'slices plus not shown', value: slicesPlusNotShown },
    { label: 'breakdown total', value: v.breakdown?.total },
    { label: 'income statement', value: v.statementExpenses },
  ]);
  if (!v.kpi) return base;
  const card = allEqual('I2', 'KPI expenses', [
    { label: 'the card', value: v.kpi.cardExpenses },
    { label: 'the series for the same days', value: v.kpi.seriesExpenses },
  ]);
  const messages = [base.message, card.message].filter((m): m is string => m !== null);
  return {
    id: 'I2',
    ok: base.ok && card.ok,
    skipped: base.skipped && card.skipped,
    message: messages.length ? messages.join('; ') : null,
    values: [...base.values, ...card.values],
  };
}

export interface CashInvariantInput {
  /** `cashBalance` of the rows up to the day. */
  cashAt: DecimalInput;
  /** The balance of every bank account on the same day (M9's accounts list). Null when not available. */
  bankBalances?: readonly DecimalInput[] | null;
  /** Module 10's balance sheet cash and cash-flow closing cash. */
  balanceSheetCash?: DecimalInput | null;
  cashFlowClosing?: DecimalInput | null;
}

/** I3: cash at a day = sum of the bank account balances = balance sheet cash = cash-flow closing cash. */
export function invariantCash(v: CashInvariantInput): InvariantResult {
  return allEqual('I3', 'cash', [
    { label: 'cash at the day', value: v.cashAt },
    { label: 'sum of bank accounts', value: v.bankBalances ? sumOf(v.bankBalances) : null },
    { label: 'balance sheet', value: v.balanceSheetCash },
    { label: 'cash flow closing', value: v.cashFlowClosing },
  ]);
}

export interface AgingInvariantInput {
  aging: Pick<AgingSummary, 'total' | 'buckets' | 'items'>;
  /** Module 10's ar-aging report total. */
  statementTotal?: DecimalInput | null;
  /** The KPI card "unpaid invoices". */
  kpiUnpaid?: DecimalInput | null;
}

/** I4: aging total = sum of its buckets = sum of its invoices = the statement report total = the KPI "unpaid invoices". */
export function invariantAging(v: AgingInvariantInput): InvariantResult {
  return allEqual('I4', 'unpaid invoices', [
    { label: 'aging total', value: v.aging.total },
    { label: 'sum of buckets', value: sumOf(v.aging.buckets.map((b) => b.amount)) },
    { label: 'sum of invoices', value: sumOf(v.aging.items.map((i) => i.open)) },
    { label: 'statement report', value: v.statementTotal },
    { label: 'KPI card', value: v.kpiUnpaid },
  ]);
}

export interface DrillInvariantInput {
  /** The bar or slice the lines sit behind (PKR). */
  total: DecimalInput;
  /** The lines shown (PKR). */
  items: ReadonlyArray<{ amount: DecimalInput }>;
  /** When the list was cut at the line limit, the page cannot add up; the total is still exact (the design says so). */
  truncated?: boolean;
}

/** I5: the lines of a drill-down add up to the bar or slice they sit behind. A cut list is not checked (skipped). */
export function invariantDrill(v: DrillInvariantInput): InvariantResult {
  if (v.truncated) return { id: 'I5', ok: true, skipped: true, message: null, values: [{ label: 'the bar', amount: money(v.total) }] };
  return allEqual('I5', 'a drill-down', [
    { label: 'the bar', value: v.total },
    { label: 'sum of the lines', value: sumOf(v.items.map((i) => i.amount)) },
  ]);
}

export interface PostedTotalsInvariantInput {
  /** Gross base debit and credit of all posted sheet rows. */
  debit: DecimalInput;
  credit: DecimalInput;
  /** `LedgerQueryService.postedTotals(day)`, the figure the month-close trial balance check uses. */
  postedDebit?: DecimalInput | null;
  postedCredit?: DecimalInput | null;
}

/** I6: over all posted rows gross debit = gross credit, and both equal the posted totals of the month-close check. */
export function invariantPostedTotals(v: PostedTotalsInvariantInput): InvariantResult {
  return allEqual('I6', 'the debit and credit totals of the posted rows', [
    { label: 'debit', value: v.debit },
    { label: 'credit', value: v.credit },
    { label: 'posted debit', value: v.postedDebit },
    { label: 'posted credit', value: v.postedCredit },
  ]);
}

export interface DisplayInvariantInput {
  pkrTotal: DecimalInput;
  display: DisplayCurrency;
  /** The total as shown. */
  shownTotal: string;
  /** The parts as shown (slices, months), each converted from its own PKR figure. */
  shownParts?: readonly string[];
}

/**
 * I7 (added by this task; the design lists I1 to I6): the shown total is `round2(PKR total / rate)` exactly, and the shown parts may differ
 * from it only by the rounding of each part: at most half a cent per part and half a cent for the total, so floor((n + 1) / 2) cents.
 * With PKR as the display the parts add up exactly.
 */
export function invariantDisplay(v: DisplayInvariantInput): InvariantResult {
  const expected = toDisplayAmount(money(v.pkrTotal), v.display);
  const values: InvariantResult['values'] = [
    { label: 'expected total', amount: expected },
    { label: 'shown total', amount: v.shownTotal },
  ];
  if (v.shownTotal !== expected) {
    return { id: 'I7', ok: false, skipped: false, message: `I7: the shown total ${v.shownTotal} is not the PKR total ${money(v.pkrTotal)} converted at ${v.display.rate} (${expected})`, values };
  }
  if (!v.shownParts || v.shownParts.length === 0) return { id: 'I7', ok: true, skipped: false, message: null, values };
  const drift = sumOf(v.shownParts).minus(dec(v.shownTotal)).abs();
  const allowed = v.display.currency === 'PKR' ? ZERO : dec(Math.floor((v.shownParts.length + 1) / 2)).div(100);
  values.push({ label: 'sum of the parts', amount: money(sumOf(v.shownParts)) });
  if (drift.gt(allowed)) {
    return { id: 'I7', ok: false, skipped: false, message: `I7: the shown parts differ from the shown total by ${money(drift)}, more than the rounding allowance of ${money(allowed)}`, values };
  }
  return { id: 'I7', ok: true, skipped: false, message: null, values };
}
