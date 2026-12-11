/**
 * The six reports as tables (Module 10, design 4.16, rule R19). Pure: no Nest, no Prisma, no database. The data layer reads the
 * rows (M9's `LedgerQueryService`, the figures and one new tax query) and hands them in; this file only shapes them into the
 * `table` of the answer envelope (`FinancialStatementTableView`). Money cells are decimal strings with two decimals in PKR (the
 * display currency is applied afterwards by `convertTable`), counts and margins are numbers, an empty money cell is null.
 *
 * The column keys are fixed (a screen and a CSV read them):
 *   trial-balance      code, account, debit, credit
 *   general-ledger     date, number, description, debit, credit, balance
 *   ar-aging           client, invoices, d0_30, d31_60, d61_90, d90_plus, total        (days since the issue date)
 *   ap-due             number, vendor, due, when, outstanding
 *   profit-by-project  project | client, revenue, costs, profit, margin
 *   tax-payable        code, account, opening, added, paid, closing
 *
 * Every report with a total ends with one row `isTotal`. Rows are sorted so the same data always gives the same table.
 */
import type { FinancialStatementTableView } from '@aceva/contracts';
import { Decimal, dec, money, ZERO, type DecimalInput } from '../../common/money';
import type { TrialBalance } from './trial-balance';

type Column = FinancialStatementTableView['columns'][number];
type Row = FinancialStatementTableView['rows'][number];

const sortText = (a: string, b: string) => a.localeCompare(b, 'en');

/** A money cell: two decimals, or null when the amount is zero and the side is simply not used (debit or credit of a ledger line). */
const cell = (value: DecimalInput) => money(value);
const cellOrNull = (value: DecimalInput) => (dec(value).isZero() ? null : money(value));

/* ------------------------------------------------------------------ trial balance */

export const TRIAL_BALANCE_COLUMNS: readonly Column[] = [
  { key: 'code', label: 'Code', kind: 'mono' },
  { key: 'account', label: 'Account' },
  { key: 'debit', label: 'Debit', align: 'right', kind: 'money' },
  { key: 'credit', label: 'Credit', align: 'right', kind: 'money' },
];

/** The trial balance as at `to` (rows and totals of `buildTrialBalance`). The total row carries the exact totals. */
export function trialBalanceTable(tb: TrialBalance): FinancialStatementTableView {
  const rows: Row[] = tb.rows.map((r) => ({
    id: r.accountId,
    accountId: r.accountId,
    cells: { code: r.code, account: r.name, debit: r.debit === null ? null : cell(r.debit), credit: r.credit === null ? null : cell(r.credit) },
  }));
  rows.push({ id: 'total', isTotal: true, cells: { code: '', account: 'Total', debit: cell(tb.totalDebit), credit: cell(tb.totalCredit) } });
  return { columns: [...TRIAL_BALANCE_COLUMNS], rows };
}

/* ------------------------------------------------------------------ general ledger */

export const GENERAL_LEDGER_COLUMNS: readonly Column[] = [
  { key: 'date', label: 'Date', kind: 'date' },
  { key: 'number', label: 'Entry', kind: 'mono' },
  { key: 'description', label: 'Description' },
  { key: 'debit', label: 'Debit', align: 'right', kind: 'money' },
  { key: 'credit', label: 'Credit', align: 'right', kind: 'money' },
  { key: 'balance', label: 'Balance', align: 'right', kind: 'money' },
];

/** One account's posted lines with a running balance (the shape of M9's `GeneralLedgerView`). */
export interface GeneralLedgerData {
  from: string;
  to: string;
  opening: string;
  lines: ReadonlyArray<{ date: string; entryId: string; entryNumber: string; description: string; debit: string; credit: string; balance: string }>;
  closing: string;
}

/**
 * An opening row (muted), one row per posted line with the entry it came from (`entryId`), and a closing row. A debit or credit
 * of zero is an empty cell: a line has one side only.
 */
export function generalLedgerTable(data: GeneralLedgerData): FinancialStatementTableView {
  const rows: Row[] = [
    { id: 'opening', tone: 'muted', cells: { date: data.from, number: '', description: 'Opening balance', debit: null, credit: null, balance: cell(data.opening) } },
    ...data.lines.map((l, i) => ({
      id: `line-${i + 1}`,
      entryId: l.entryId,
      cells: { date: l.date, number: l.entryNumber, description: l.description, debit: cellOrNull(l.debit), credit: cellOrNull(l.credit), balance: cell(l.balance) },
    })),
    { id: 'closing', isTotal: true, cells: { date: data.to, number: '', description: 'Closing balance', debit: null, credit: null, balance: cell(data.closing) } },
  ];
  return { columns: [...GENERAL_LEDGER_COLUMNS], rows };
}

/* ------------------------------------------------------------------ unpaid invoices by age */

export const AR_AGING_COLUMNS: readonly Column[] = [
  { key: 'client', label: 'Client' },
  { key: 'invoices', label: 'Invoices', align: 'right', kind: 'number' },
  { key: 'd0_30', label: '0-30 days', align: 'right', kind: 'money' },
  { key: 'd31_60', label: '31-60 days', align: 'right', kind: 'money' },
  { key: 'd61_90', label: '61-90 days', align: 'right', kind: 'money' },
  { key: 'd90_plus', label: 'Over 90 days', align: 'right', kind: 'money' },
  { key: 'total', label: 'Total', align: 'right', kind: 'money' },
];

const AGE_BUCKETS = ['d0_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
type AgeBucket = (typeof AGE_BUCKETS)[number];

/** Days since the issue date: 0 to 30, 31 to 60, 61 to 90, over 90 (the M9 rule). */
export function ageBucket(ageDays: number): AgeBucket {
  return ageDays <= 30 ? 'd0_30' : ageDays <= 60 ? 'd31_60' : ageDays <= 90 ? 'd61_90' : 'd90_plus';
}

/** One open invoice as M9's aging gives it: the open amount in base PKR (a USD invoice at its booking rate) and its age. */
export interface AgingInvoice {
  partyId: string;
  partyName: string;
  ageDays: number;
  openBase: string;
}

type Buckets = Record<AgeBucket, Decimal>;
const emptyBuckets = (): Buckets => ({ d0_30: ZERO, d31_60: ZERO, d61_90: ZERO, d90_plus: ZERO });
const bucketsTotal = (b: Buckets) => AGE_BUCKETS.reduce((t, k) => t.plus(b[k]), ZERO);

/**
 * One row per client: the number of open invoices and the open amount in each age bucket, biggest total first (then by name),
 * and a total row. A client with anything over 60 days is flagged `danger`, over 30 days `warning`.
 */
export function arAgingTable(invoices: readonly AgingInvoice[]): FinancialStatementTableView {
  const byClient = new Map<string, { name: string; count: number; buckets: Buckets }>();
  const all = emptyBuckets();
  for (const inv of invoices) {
    const row = byClient.get(inv.partyId) ?? { name: inv.partyName, count: 0, buckets: emptyBuckets() };
    const bucket = ageBucket(inv.ageDays);
    const amount = dec(inv.openBase);
    row.count += 1;
    row.buckets[bucket] = row.buckets[bucket].plus(amount);
    all[bucket] = all[bucket].plus(amount);
    byClient.set(inv.partyId, row);
  }

  const cells = (label: string, count: number, b: Buckets): Row['cells'] => ({
    client: label,
    invoices: count,
    d0_30: cell(b.d0_30),
    d31_60: cell(b.d31_60),
    d61_90: cell(b.d61_90),
    d90_plus: cell(b.d90_plus),
    total: cell(bucketsTotal(b)),
  });

  const rows: Row[] = [...byClient.entries()]
    .sort(([, a], [, b]) => bucketsTotal(b.buckets).comparedTo(bucketsTotal(a.buckets)) || sortText(a.name, b.name))
    .map(([partyId, r]) => {
      const tone: Row['tone'] = !r.buckets.d61_90.isZero() || !r.buckets.d90_plus.isZero() ? 'danger' : !r.buckets.d31_60.isZero() ? 'warning' : undefined;
      return { id: partyId, ...(tone ? { tone } : {}), cells: cells(r.name, r.count, r.buckets) };
    });
  rows.push({ id: 'total', isTotal: true, cells: cells('Total', invoices.length, all) });
  return { columns: [...AR_AGING_COLUMNS], rows };
}

/* ------------------------------------------------------------------ bills to pay */

export const AP_DUE_COLUMNS: readonly Column[] = [
  { key: 'number', label: 'Bill', kind: 'mono' },
  { key: 'vendor', label: 'Vendor' },
  { key: 'due', label: 'Due', kind: 'date' },
  { key: 'when', label: 'When' },
  { key: 'outstanding', label: 'Outstanding', align: 'right', kind: 'money' },
];

/** One unpaid vendor bill as M9's `billsToPay` gives it: the open amount in base PKR and the due day. */
export interface DueBill {
  id: string;
  number: string;
  partyName: string;
  dueDate: string;
  openBase: string;
}

/** Whole days from `a` to `b` ('YYYY-MM-DD'). */
function daysFromTo(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00.000Z`) - Date.parse(`${a}T00:00:00.000Z`)) / 86_400_000);
}

const plural = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** "3 days overdue", "Due today", "In 5 days" (a bill due `daysUntilDue` days after the report date). */
export function dueWording(daysUntilDue: number): string {
  if (daysUntilDue < 0) return `${plural(-daysUntilDue)} overdue`;
  if (daysUntilDue === 0) return 'Due today';
  return `In ${plural(daysUntilDue)}`;
}

/**
 * Open bills, earliest due first, as at the report day `to`: overdue bills are `danger`, bills due within seven days `warning`.
 * The last row is the total outstanding.
 */
export function apDueTable(bills: readonly DueBill[], to: string): FinancialStatementTableView {
  const sorted = [...bills].sort((a, b) => sortText(a.dueDate, b.dueDate) || sortText(a.number, b.number));
  let total = ZERO;
  const rows: Row[] = sorted.map((b) => {
    const days = daysFromTo(to, b.dueDate);
    total = total.plus(dec(b.openBase));
    const tone: Row['tone'] = days < 0 ? 'danger' : days <= 7 ? 'warning' : undefined;
    return { id: b.id, ...(tone ? { tone } : {}), cells: { number: b.number, vendor: b.partyName, due: b.dueDate, when: dueWording(days), outstanding: cell(b.openBase) } };
  });
  rows.push({ id: 'total', isTotal: true, cells: { number: '', vendor: 'Total', due: '', when: '', outstanding: cell(total) } });
  return { columns: [...AP_DUE_COLUMNS], rows };
}

/* ------------------------------------------------------------------ profit by project or client */

/** One row of M9's `ProfitView`: income minus expenses of a project or a client. `id` is null for "No project" or "No client". */
export interface ProfitRow {
  id: string | null;
  label: string;
  income: string;
  expense: string;
  profit: string;
}

/** Profit divided by revenue as a percentage with one decimal; null when there is no revenue to divide by. */
export function marginPercent(profit: DecimalInput, revenue: DecimalInput): number | null {
  const r = dec(revenue);
  if (!r.gt(0)) return null;
  return Number(dec(profit).div(r).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1));
}

/**
 * Revenue, costs, profit and margin per project (or client): the most profitable first, "No project" (or "No client", the row
 * with a null id) last, and a total row named "Net profit" (the profits add up to the net profit of the period). Project mode has
 * no client column: a finance project has no client.
 */
export function profitTable(rows: readonly ProfitRow[], by: 'project' | 'client' = 'project'): FinancialStatementTableView {
  const columns: Column[] = [
    { key: by, label: by === 'project' ? 'Project' : 'Client' },
    { key: 'revenue', label: 'Revenue', align: 'right', kind: 'money' },
    { key: 'costs', label: 'Costs', align: 'right', kind: 'money' },
    { key: 'profit', label: 'Profit', align: 'right', kind: 'money' },
    { key: 'margin', label: 'Margin', align: 'right', kind: 'percent' },
  ];
  const sorted = [...rows].sort((a, b) => {
    if ((a.id === null) !== (b.id === null)) return a.id === null ? 1 : -1;
    return dec(b.profit).comparedTo(dec(a.profit)) || sortText(a.label, b.label);
  });
  let revenue = ZERO;
  let costs = ZERO;
  const body: Row[] = sorted.map((r) => {
    revenue = revenue.plus(dec(r.income));
    costs = costs.plus(dec(r.expense));
    const tone: Row['tone'] = dec(r.profit).lt(0) ? 'danger' : undefined;
    return { id: r.id ?? 'none', ...(tone ? { tone } : {}), cells: { [by]: r.label, revenue: cell(r.income), costs: cell(r.expense), profit: cell(r.profit), margin: marginPercent(r.profit, r.income) } };
  });
  const net = revenue.minus(costs);
  body.push({ id: 'total', isTotal: true, cells: { [by]: 'Net profit', revenue: cell(revenue), costs: cell(costs), profit: cell(net), margin: marginPercent(net, revenue) } });
  return { columns, rows: body };
}

/* ------------------------------------------------------------------ tax payable */

export const TAX_PAYABLE_COLUMNS: readonly Column[] = [
  { key: 'code', label: 'Code', kind: 'mono' },
  { key: 'account', label: 'Tax account' },
  { key: 'opening', label: 'Opening', align: 'right', kind: 'money' },
  { key: 'added', label: 'Withheld or charged', align: 'right', kind: 'money' },
  { key: 'paid', label: 'Paid or adjusted', align: 'right', kind: 'money' },
  { key: 'closing', label: 'Closing', align: 'right', kind: 'money' },
];

/**
 * What one tax account did in the range, from the posted ledger in base PKR: `beforeFrom` is debit minus credit before `from`,
 * `debits` and `credits` are the sums of the lines from `from` to `to`. `kind` is the account's statement role.
 */
export interface TaxAccountMovement {
  accountId: string;
  code: string;
  name: string;
  kind: 'tax_payable' | 'tax_asset';
  beforeFrom: DecimalInput;
  debits: DecimalInput;
  credits: DecimalInput;
}

/**
 * Tax payable summary (design 4.16). A tax PAYABLE account is credit-natural: opening = the balance before `from`, added =
 * credits in the range, paid or adjusted = debits in the range. A tax ASSET account (tax paid in advance) swaps the sides.
 * closing = opening + added - paid. Accounts by code; there is no total row (a payable and an asset are not added together).
 */
export function taxPayableTable(accounts: readonly TaxAccountMovement[]): FinancialStatementTableView {
  const rows: Row[] = [...accounts]
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
    .map((a) => {
      const natural = a.kind === 'tax_payable' ? -1 : 1;
      const opening = dec(a.beforeFrom).times(natural);
      const added = a.kind === 'tax_payable' ? dec(a.credits) : dec(a.debits);
      const paid = a.kind === 'tax_payable' ? dec(a.debits) : dec(a.credits);
      return {
        id: a.accountId,
        accountId: a.accountId,
        cells: { code: a.code, account: a.name, opening: cell(opening), added: cell(added), paid: cell(paid), closing: cell(opening.plus(added).minus(paid)) },
      };
    });
  return { columns: [...TAX_PAYABLE_COLUMNS], rows };
}
