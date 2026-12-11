/**
 * The rules of the spreadsheet rows (Module 11, design 4.4, 5.1; RECONCILIATION A.4, A.5, B20). Pure: no Nest, no Prisma, no
 * database. The service loads the ledger lines and the facts of their entries and asks this file what to do with them.
 *
 *   - `normalizeRowQuery`   the filters of `GET /ledger/rows` (date, account, client, project, emp, status, group, currency, q,
 *                           page) checked and made safe; a wrong value is a 400 `bad_filter` or `bad_range`.
 *   - `statusWhere`         the entry filter of each status (`in_books` by default; `reversed` and `posted` as in `JournalService.list`).
 *   - `rowWhere`            the whole line filter in the shape Prisma takes (plain objects, no Prisma import) and `matchesFilters`,
 *                           the same rules in memory (the reference for the tests and for any caller that already has the rows).
 *   - `rowEditMode`         what an edit gesture on a row does: edit a draft in place, make correcting drafts, or nothing.
 *   - rule S1               a caller without `payroll.view` gets no payroll, payroll payment or advance lines (`hiddenSources`).
 *   - sorting, paging, the 20,000-line cap and `computeTotals`.
 *
 * Internal types only: nothing here imports a contracts file of Module 11; a later task maps these to the API views.
 */
import type { AccountGroup, JournalSource } from '@aceva/contracts';
import { ZERO, dec, money, type Decimal } from '../../common/money';
import { DAY_PATTERN, dbDate, lastDayOfMonth } from '../../common/pakistan-time';
import { monthLabel } from '../../statements/rules/statement-labels';
import { sheetBadRequest } from './sheet-rule-error';

/* ------------------------------------------------------------------ constants */

/** The most lines one view or one export holds. Above this the answer is 400 `too_many_rows` ("Narrow the dates"). */
export const SHEET_MAX_ROWS = 20_000;
/** Lines per page when the request does not say (design 5.1). */
export const SHEET_DEFAULT_PAGE_SIZE = 1_000;
/** The biggest page the server serves; the screen asks for 2,000 until it has `total` lines. */
export const SHEET_MAX_PAGE_SIZE = 2_000;
/** The most values in one comma list filter (accounts, clients, projects, employees). */
export const SHEET_MAX_LIST_VALUES = 100;
/** The longest search text. */
export const SHEET_MAX_QUERY_LENGTH = 100;

/** The permission that reads salary data. Without it the sheet hides payroll lines (rule S1). */
export const PAYROLL_VIEW_PERMISSION = 'payroll.view';
/** The permission to prepare entries: edit a draft of one's own, make correcting drafts. */
export const ENTRY_CREATE_PERMISSION = 'finance.entry_create';
/** The entry sources that can tag one employee's pay on a line. */
export const PAYROLL_SOURCES: readonly JournalSource[] = ['payroll', 'payroll_payment', 'advance'];
/**
 * How many entries of a reversal chain rule S1 looks at: the entry, the entry it reverses, the one that one reverses, and so on. A
 * chain that is longer than this is treated as payroll related (fail closed), so no depth can slip through. Both forms of the rule
 * (the Prisma filter of the rows and the SQL of the insights drill-down) use this number.
 */
export const REVERSAL_CHAIN_DEPTH = 5;

/** The status filter values; `in_books` is the default. */
export const SHEET_STATUS_FILTERS = ['in_books', 'all', 'draft', 'pending_approval', 'posted', 'rejected', 'reversed'] as const;
export type SheetStatusFilter = (typeof SHEET_STATUS_FILTERS)[number];

/** The status of an entry as it is stored. */
export type StoredEntryStatus = 'draft' | 'pending_approval' | 'posted' | 'rejected';
/** The status the screen shows: a posted entry whose reversal is posted shows `reversed`. */
export type ShownEntryStatus = StoredEntryStatus | 'reversed';
export type PeriodStatus = 'open' | 'closing' | 'closed';
/** The month an entry is dated in and its state. `null` or `undefined` means no period row yet, so open. */
export type EditPeriod = { month: string; status: PeriodStatus } | null | undefined;

const ACCOUNT_GROUPS: readonly AccountGroup[] = ['asset', 'liability', 'equity', 'income', 'expense'];
const CURRENCIES = ['PKR', 'USD'] as const;
type SheetCurrency = (typeof CURRENCIES)[number];

/* ------------------------------------------------------------------ small helpers */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMP_ID = /^ACV-\d{4,}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

/** A real calendar day: the text shape is right and the day exists ('2026-02-30' is refused). */
export function isRealDay(day: string): boolean {
  return DAY_PATTERN.test(day) && Number(day.slice(8)) <= Number(lastDayOfMonth(day.slice(0, 7)).slice(8));
}

/** 20000 gives '20,000'. */
export function groupedInt(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** At most 40 characters of a value a person typed, for an error message. */
function shown(value: string): string {
  const chars = [...value];
  return chars.length <= 40 ? value : `${chars.slice(0, 40).join('')}...`;
}

const badFilter = (message: string) => sheetBadRequest('bad_filter', message);

/** Text, or null when the value is missing or blank. A list, an object or a boolean is refused. */
function asText(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string') throw badFilter(`${name} must be text`);
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

function asList(value: unknown, name: string, what: string, valid: (v: string) => boolean, normalise: (v: string) => string = (v) => v): string[] {
  const text = asText(value, name);
  if (text === null) return [];
  const parts = [...new Set(text.split(',').map((s) => s.trim()).filter((s) => s !== '').map(normalise))];
  if (parts.length > SHEET_MAX_LIST_VALUES) throw badFilter(`${name}: at most ${SHEET_MAX_LIST_VALUES} values`);
  for (const part of parts) if (!valid(part)) throw badFilter(`${name}: "${shown(part)}" is not ${what}`);
  return parts;
}

function asInteger(value: unknown, name: string, fallback: number, min: number, max: number): number {
  const text = asText(value, name);
  if (text === null) return fallback;
  if (!/^\d{1,9}$/.test(text)) throw badFilter(`${name} must be a whole number`);
  const n = Number(text);
  if (n < min || n > max) throw badFilter(`${name} must be from ${groupedInt(min)} to ${groupedInt(max)}`);
  return n;
}

/* ------------------------------------------------------------------ the query */

/** The query string of `GET /ledger/rows` before it is checked. Everything is `unknown` on purpose (a query can hold lists and objects). */
export interface SheetRowQueryInput {
  from?: unknown;
  to?: unknown;
  status?: unknown;
  account?: unknown;
  client?: unknown;
  project?: unknown;
  emp?: unknown;
  group?: unknown;
  currency?: unknown;
  q?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

/** The checked filters. Lists hold ids (accounts, clients, projects) or Emp-IDs, with no repeats. */
export interface SheetRowFilters {
  from: string | null;
  to: string | null;
  status: SheetStatusFilter;
  accountIds: string[];
  clientIds: string[];
  projectIds: string[];
  empIds: string[];
  group: AccountGroup | null;
  currency: SheetCurrency | null;
  q: string | null;
  page: number;
  pageSize: number;
}

/**
 * Checks and normalises the query. A missing value means "no filter"; `status` defaults to `in_books`, `page` to 1 and `pageSize` to
 * 1,000 (at most 2,000). Wrong days or a range that ends before it starts answer 400 `bad_range`; every other wrong value 400
 * `bad_filter`. The search text is trimmed, at most 100 characters and holds no control character (a NUL byte would be refused by the
 * database as well).
 */
export function normalizeRowQuery(raw: SheetRowQueryInput): SheetRowFilters {
  const from = asText(raw.from, 'from');
  const to = asText(raw.to, 'to');
  for (const [name, day] of [['from', from], ['to', to]] as const) {
    if (day !== null && !isRealDay(day)) throw sheetBadRequest('bad_range', `${name} must be a real day like 2026-11-19`);
  }
  if (from !== null && to !== null && from > to) throw sheetBadRequest('bad_range', 'The range ends before it starts');

  const statusText = asText(raw.status, 'status') ?? 'in_books';
  if (!(SHEET_STATUS_FILTERS as readonly string[]).includes(statusText)) throw badFilter(`status "${shown(statusText)}" is not one of ${SHEET_STATUS_FILTERS.join(', ')}`);

  const groupText = asText(raw.group, 'group');
  if (groupText !== null && !(ACCOUNT_GROUPS as readonly string[]).includes(groupText)) throw badFilter(`group "${shown(groupText)}" is not one of ${ACCOUNT_GROUPS.join(', ')}`);

  const currencyText = asText(raw.currency, 'currency')?.toUpperCase() ?? null;
  if (currencyText !== null && !(CURRENCIES as readonly string[]).includes(currencyText)) throw badFilter('currency is PKR or USD');

  const q = asText(raw.q, 'q');
  if (q !== null) {
    if (CONTROL_CHARACTERS.test(q)) throw badFilter('The search text cannot hold control characters');
    if ([...q].length > SHEET_MAX_QUERY_LENGTH) throw badFilter(`The search text is at most ${SHEET_MAX_QUERY_LENGTH} characters`);
  }

  const isUuid = (v: string) => UUID.test(v);
  return {
    from,
    to,
    status: statusText as SheetStatusFilter,
    accountIds: asList(raw.account, 'account', 'an account id', isUuid, (v) => v.toLowerCase()),
    clientIds: asList(raw.client, 'client', 'a client id', isUuid, (v) => v.toLowerCase()),
    projectIds: asList(raw.project, 'project', 'a project id', isUuid, (v) => v.toLowerCase()),
    empIds: asList(raw.emp, 'emp', 'an Emp-ID like ACV-0010', (v) => EMP_ID.test(v)),
    group: groupText as AccountGroup | null,
    currency: currencyText as SheetCurrency | null,
    q,
    page: asInteger(raw.page, 'page', 1, 1, 1_000_000),
    pageSize: asInteger(raw.pageSize, 'pageSize', SHEET_DEFAULT_PAGE_SIZE, 1, SHEET_MAX_PAGE_SIZE),
  };
}

/* ------------------------------------------------------------------ status */

/** The entry filter of one status. A reversed entry is a posted entry with a POSTED reversal (the same logic as `JournalService.list`). */
export interface EntryStatusWhere {
  status?: StoredEntryStatus;
  reversedBy?: { some: { status: 'posted' } };
  NOT?: { reversedBy: { some: { status: 'posted' } } };
}

/**
 * - `in_books`: every posted entry. Originals that were reversed stay in: they and their reversal cancel to zero, so totals of "the
 *   books" are right.
 * - `posted`: posted and NOT reversed. `reversed`: posted with a posted reversal.
 * - `draft`, `pending_approval`, `rejected`: as stored. `all`: no filter.
 */
export function statusWhere(status: SheetStatusFilter): EntryStatusWhere {
  switch (status) {
    case 'all':
      return {};
    case 'in_books':
      return { status: 'posted' };
    case 'posted':
      return { status: 'posted', NOT: { reversedBy: { some: { status: 'posted' } } } };
    case 'reversed':
      return { status: 'posted', reversedBy: { some: { status: 'posted' } } };
    default:
      if (status === 'draft' || status === 'pending_approval' || status === 'rejected') return { status };
      throw badFilter(`status "${shown(String(status))}" is not one of ${SHEET_STATUS_FILTERS.join(', ')}`);
  }
}

/** True when the filter can show lines that are not posted yet (the answer says `includesUnposted`, so the totals are read with care). */
export function includesUnposted(status: SheetStatusFilter): boolean {
  return status === 'all' || status === 'draft' || status === 'pending_approval' || status === 'rejected';
}

/** The status a row shows: a posted entry whose live reversal is posted is `reversed`. */
export function shownStatus(status: StoredEntryStatus, reversalStatus: StoredEntryStatus | null | undefined): ShownEntryStatus {
  return status === 'posted' && reversalStatus === 'posted' ? 'reversed' : status;
}

/* ------------------------------------------------------------------ rule S1 (payroll lines) */

/**
 * Rule S1 (defensive): a caller who lacks `payroll.view` gets no rows whose entry source is `payroll`, `payroll_payment` or
 * `advance`, because those lines can tag one employee's pay. Today every `sheet.view` holder also holds `payroll.view`, so this
 * changes nothing now; it keeps a future role from reading salaries through the sheet.
 */
export function canSeePayrollLines(permissions: readonly string[]): boolean {
  return permissions.includes(PAYROLL_VIEW_PERMISSION);
}

/** The sources this caller must not see (empty when they hold `payroll.view`). */
export function hiddenSources(permissions: readonly string[]): readonly JournalSource[] {
  return canSeePayrollLines(permissions) ? [] : PAYROLL_SOURCES;
}

/**
 * True when the entry is payroll related: its source is one of `PAYROLL_SOURCES`. An addition to the design, not a change: a REVERSAL
 * entry mirrors the lines (and the employee) of the entry it reverses, so a reversal of a payroll entry is payroll related as well when
 * the caller says what it reverses (`reversalOfSource`).
 */
export function isPayrollRelated(source: JournalSource, reversalOfSource?: JournalSource | null): boolean {
  return PAYROLL_SOURCES.includes(source) || (source === 'reversal' && reversalOfSource != null && PAYROLL_SOURCES.includes(reversalOfSource));
}

/**
 * The whole reversal chain version of `isPayrollRelated`: `chain` holds the sources of the entry and then of every entry it reverses,
 * nearest first (a reversal of a reversal of an advance is `['reversal', 'reversal', 'advance']`). Payroll related when any source in
 * the chain is a payroll source, or when the chain is longer than `REVERSAL_CHAIN_DEPTH` (fail closed).
 */
export function isPayrollChain(chain: readonly JournalSource[]): boolean {
  return chain.length > REVERSAL_CHAIN_DEPTH || chain.some((source) => PAYROLL_SOURCES.includes(source));
}

/** True when a caller with these permissions may see a row of an entry with this source. */
export function isRowVisible(row: { source: JournalSource; reversalOfSource?: JournalSource | null }, permissions: readonly string[]): boolean {
  return canSeePayrollLines(permissions) || !isPayrollRelated(row.source, row.reversalOfSource);
}

/* ------------------------------------------------------------------ the filter in two forms */

type DayBounds = { gte?: Date; lte?: Date };

/**
 * Rule S1 for an entry that is a reversal: the entry it reverses must not be a hidden source either, and neither may the entry
 * THAT one reverses, and so on (a reversal of a reversal of an advance mirrors the advance's lines and employee tag). The last
 * level the filter looks at (`REVERSAL_CHAIN_DEPTH`) must reverse nothing, so a longer chain is hidden (fail closed).
 */
export interface ReversalChainWhere {
  source: { notIn: JournalSource[] };
  reversalOfId?: null;
  OR?: Array<{ reversalOfId: null } | { reversalOf: ReversalChainWhere }>;
}

/** The filter of the entry a reversal reverses; `levels` is how many entries of the chain it may still look at, this one included. */
function reversalChainWhere(hidden: readonly JournalSource[], levels: number): ReversalChainWhere {
  const source = { notIn: [...hidden] };
  if (levels <= 1) return { source, reversalOfId: null };
  return { source, OR: [{ reversalOfId: null }, { reversalOf: reversalChainWhere(hidden, levels - 1) }] };
}

type EntryWhere =
  | EntryStatusWhere
  | { entryDate: DayBounds }
  | { currency: SheetCurrency }
  | { projectId: { in: string[] } }
  | { source: { notIn: JournalSource[] } }
  | { OR: Array<{ reversalOfId: null } | { reversalOf: ReversalChainWhere }> };

/** The where of `journalLine.findMany` (plain objects in the shape Prisma takes; this file does not import Prisma). */
export interface RowWhere {
  entry: { AND: EntryWhere[] };
  accountId?: { in: string[] };
  partyId?: { in: string[] };
  employee?: { empId: { in: string[] } };
  account?: { group: AccountGroup };
  AND?: Array<{
    OR: Array<
      | { description: { contains: string; mode: 'insensitive' } }
      | { entry: { number: { contains: string; mode: 'insensitive' } } }
      | { entry: { description: { contains: string; mode: 'insensitive' } } }
      | { party: { name: { contains: string; mode: 'insensitive' } } }
    >;
  }>;
}

/**
 * The line filter of a request. Every condition of the entry sits in one `AND` list so that two conditions never share a key. The
 * entry filter that keeps payroll out (rule S1) is explicit about entries that reverse nothing (`reversalOfId: null`), so the SQL
 * three-valued logic can never drop them.
 */
export function rowWhere(filters: SheetRowFilters, permissions: readonly string[]): RowWhere {
  const entry: EntryWhere[] = [statusWhere(filters.status)];
  if (filters.from !== null || filters.to !== null) {
    const bounds: DayBounds = {};
    if (filters.from !== null) bounds.gte = dbDate(filters.from);
    if (filters.to !== null) bounds.lte = dbDate(filters.to);
    entry.push({ entryDate: bounds });
  }
  if (filters.currency !== null) entry.push({ currency: filters.currency });
  if (filters.projectIds.length > 0) entry.push({ projectId: { in: [...filters.projectIds] } });
  const hidden = hiddenSources(permissions);
  if (hidden.length > 0) {
    entry.push({ source: { notIn: [...hidden] } });
    entry.push({ OR: [{ reversalOfId: null }, { reversalOf: reversalChainWhere(hidden, REVERSAL_CHAIN_DEPTH - 1) }] });
  }

  const where: RowWhere = { entry: { AND: entry } };
  if (filters.accountIds.length > 0) where.accountId = { in: [...filters.accountIds] };
  if (filters.clientIds.length > 0) where.partyId = { in: [...filters.clientIds] };
  if (filters.empIds.length > 0) where.employee = { empId: { in: [...filters.empIds] } };
  if (filters.group !== null) where.account = { group: filters.group };
  if (filters.q !== null) {
    const contains = { contains: filters.q, mode: 'insensitive' as const };
    where.AND = [{ OR: [{ description: contains }, { entry: { number: contains } }, { entry: { description: contains } }, { party: { name: contains } }] }];
  }
  return where;
}

/** What `matchesFilters` needs to know about one ledger line and its entry. */
export interface SheetRowFacts {
  /** The entry date, 'YYYY-MM-DD'. */
  date: string;
  entryStatus: StoredEntryStatus;
  /** The status of the entry's reversal that is not rejected, or null when it has none. */
  reversalStatus: StoredEntryStatus | null;
  source: JournalSource;
  /** The source of the entry this one reverses (a reversal entry only). */
  reversalOfSource?: JournalSource | null;
  currency: SheetCurrency;
  projectId: string | null;
  accountId: string;
  accountGroup: AccountGroup;
  partyId: string | null;
  partyName: string | null;
  /** The Emp-ID tagged on the line, or null. */
  empId: string | null;
  entryNumber: string;
  entryDescription: string;
  lineDescription: string | null;
}

function matchesStatus(row: SheetRowFacts, status: SheetStatusFilter): boolean {
  switch (status) {
    case 'all':
      return true;
    case 'in_books':
      return row.entryStatus === 'posted';
    case 'posted':
      return row.entryStatus === 'posted' && row.reversalStatus !== 'posted';
    case 'reversed':
      return row.entryStatus === 'posted' && row.reversalStatus === 'posted';
    default:
      return row.entryStatus === status;
  }
}

/** The same rules as `rowWhere`, applied to one row in memory. The search text matches the line text, the entry text, the number or the party name. */
export function matchesFilters(row: SheetRowFacts, filters: SheetRowFilters, permissions: readonly string[]): boolean {
  if (!isRowVisible(row, permissions)) return false;
  if (!matchesStatus(row, filters.status)) return false;
  if (filters.from !== null && row.date < filters.from) return false;
  if (filters.to !== null && row.date > filters.to) return false;
  if (filters.currency !== null && row.currency !== filters.currency) return false;
  if (filters.projectIds.length > 0 && (row.projectId === null || !filters.projectIds.includes(row.projectId))) return false;
  if (filters.accountIds.length > 0 && !filters.accountIds.includes(row.accountId)) return false;
  if (filters.clientIds.length > 0 && (row.partyId === null || !filters.clientIds.includes(row.partyId))) return false;
  if (filters.empIds.length > 0 && (row.empId === null || !filters.empIds.includes(row.empId))) return false;
  if (filters.group !== null && row.accountGroup !== filters.group) return false;
  if (filters.q !== null) {
    const needle = filters.q.toLowerCase();
    const haystack = [row.lineDescription, row.entryDescription, row.entryNumber, row.partyName];
    if (!haystack.some((text) => text !== null && text.toLowerCase().includes(needle))) return false;
  }
  return true;
}

/* ------------------------------------------------------------------ sorting and paging */

/** The database order that mirrors `compareSheetRows` (the same as `JournalService.list`; the entry number is text there, see below). */
export const SHEET_ORDER_BY = [{ entry: { entryDate: 'desc' as const } }, { entry: { number: 'desc' as const } }, { lineNo: 'asc' as const }] as const;

const ENTRY_NUMBER = /^JE-(\d{4})-(\d+)$/;

/**
 * Ascending order of two entry numbers ("JE-2026-0071"): the year, then the running number as a NUMBER, so JE-2026-10000 comes after
 * JE-2026-9999 (as text it would come before). Anything that is not an entry number is compared as text.
 */
export function compareEntryNumbers(a: string, b: string): number {
  const ma = ENTRY_NUMBER.exec(a);
  const mb = ENTRY_NUMBER.exec(b);
  if (ma !== null && mb !== null) {
    if (ma[1] !== mb[1]) return ma[1] < mb[1] ? -1 : 1;
    const sa = ma[2].replace(/^0+(?=\d)/, '');
    const sb = mb[2].replace(/^0+(?=\d)/, '');
    if (sa.length !== sb.length) return sa.length < sb.length ? -1 : 1;
    return sa === sb ? 0 : sa < sb ? -1 : 1;
  }
  return a === b ? 0 : a < b ? -1 : 1;
}

export interface SortableRow {
  date: string;
  entryNumber: string;
  lineNo: number;
}

/** The order of the sheet: date, newest first; entry number, newest first; then the lines of an entry in their own order. */
export function compareSheetRows(a: SortableRow, b: SortableRow): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const byNumber = compareEntryNumbers(a.entryNumber, b.entryNumber);
  if (byNumber !== 0) return -byNumber;
  return a.lineNo - b.lineNo;
}

/** A sorted copy of the rows (the input is not changed). */
export function sortRows<T extends SortableRow>(rows: readonly T[]): T[] {
  return [...rows].sort(compareSheetRows);
}

/** `skip` and `take` of a page (pages count from 1). */
export function pageWindow(page: number, pageSize: number): { skip: number; take: number } {
  return { skip: (page - 1) * pageSize, take: pageSize };
}

/** How many pages `total` lines take (0 for no lines). A page past the last is not an error: it is empty. */
export function pageCount(total: number, pageSize: number): number {
  return total <= 0 ? 0 : Math.ceil(total / pageSize);
}

/**
 * 400 `too_many_rows` when `total` is above the cap (default 20,000), carrying `{ total }`. The exported constant is the default;
 * a test passes a smaller `cap`. The export uses the same rule.
 */
export function assertRowCap(total: number, cap: number = SHEET_MAX_ROWS): void {
  if (total > cap) {
    throw sheetBadRequest('too_many_rows', `This view has ${groupedInt(total)} lines. Narrow the dates or add a filter so it has at most ${groupedInt(cap)}`, { total });
  }
}

/* ------------------------------------------------------------------ totals */

/** What `computeTotals` reads from a row: the amounts are decimal strings, the first two in the entry currency, the last two in PKR. */
export interface TotalsRow {
  currency: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
}

export interface SheetTotals {
  /** How many lines. */
  lines: number;
  /** The gross PKR debit and credit totals (the base amounts). */
  debit: string;
  credit: string;
  /** The entry-currency totals, one row per currency (PKR first, then the others by name). */
  byCurrency: Array<{ currency: string; debit: string; credit: string }>;
}

/** Exact totals of a set of rows (decimal arithmetic, never floating point). An empty set gives zeros and no currency rows. */
export function computeTotals(rows: readonly TotalsRow[]): SheetTotals {
  let debit = ZERO;
  let credit = ZERO;
  const per = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const r of rows) {
    debit = debit.plus(dec(r.baseDebit));
    credit = credit.plus(dec(r.baseCredit));
    const entry = per.get(r.currency) ?? { debit: ZERO, credit: ZERO };
    per.set(r.currency, { debit: entry.debit.plus(dec(r.debit)), credit: entry.credit.plus(dec(r.credit)) });
  }
  const byCurrency = [...per.entries()]
    .sort(([a], [b]) => (a === 'PKR' ? -1 : b === 'PKR' ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, t]) => ({ currency, debit: money(t.debit), credit: money(t.credit) }));
  return { lines: rows.length, debit: money(debit), credit: money(credit), byCurrency };
}

/** True when the gross PKR debits equal the gross PKR credits (invariant I6 over a set of posted rows). */
export function totalsBalance(totals: Pick<SheetTotals, 'debit' | 'credit'>): boolean {
  return dec(totals.debit).equals(dec(totals.credit));
}

/* ------------------------------------------------------------------ edit mode (design 4.4) */

export type EditModeName = 'draft' | 'correction' | 'locked';

/** Why a row is locked, as a stable code the screen can use. `ok` when it is not locked. */
export type EditLockCode =
  | 'ok'
  | 'system_entry'
  | 'not_maker'
  | 'no_permission'
  | 'period_closed'
  | 'period_closing'
  | 'waiting_approval'
  | 'rejected'
  | 'reversed'
  | 'being_corrected'
  | 'read_only';

export interface EditMode {
  mode: EditModeName;
  code: EditLockCode;
  /** The words for a locked row; null otherwise. */
  reason: string | null;
}

/** A reversal or a corrected copy of an entry, with its status. Only the ones that are not rejected count. */
export interface LinkedEntry {
  number: string;
  status: StoredEntryStatus;
}

/** What `rowEditMode` needs to know about the entry behind a row. */
export interface EditModeEntry {
  number: string;
  status: StoredEntryStatus;
  source: JournalSource;
  /** The Emp-ID of the person who made the entry. */
  makerEmpId: string;
  /** The number of the document a system entry was made from ("INV-2026-0012"), when known. */
  sourceDocument?: string | null;
  /** The reversal of this entry (one at most is not rejected). */
  reversedBy?: LinkedEntry | null;
  /** The corrected copy of this entry (one at most is not rejected). */
  correctedBy?: LinkedEntry | null;
}

export interface EditModeActor {
  empId: string;
  permissions: readonly string[];
}

const SOURCE_SHORT: Record<JournalSource, string> = {
  manual: 'manual entry',
  invoice: 'invoice',
  bill: 'bill',
  payment: 'payment',
  transfer: 'transfer',
  payroll: 'payroll',
  payroll_payment: 'payroll payment',
  advance: 'salary advance',
  reversal: 'reversal',
  revaluation: 'revaluation',
  opening: 'opening balance',
  daily_expense: 'daily expenses',
};

const SOURCE_PHRASE: Record<JournalSource, string> = {
  manual: 'a manual entry',
  invoice: 'an invoice',
  bill: 'a bill',
  payment: 'a payment',
  transfer: 'a transfer',
  payroll: 'payroll',
  payroll_payment: 'a payroll payment',
  advance: 'a salary advance',
  reversal: 'a reversal',
  revaluation: 'a revaluation',
  opening: 'an opening balance',
  daily_expense: 'the daily expenses of a month',
};

/** The words for a source in a refusal ("an invoice"), shared with the correction rules. */
export function sourcePhrase(source: JournalSource): string {
  return SOURCE_PHRASE[source];
}

/** True for a reversal or a corrected copy that counts: it exists and is not rejected (a rejected one does not block a new one). */
export const isLiveLink = (linked: LinkedEntry | null | undefined): linked is LinkedEntry => linked !== null && linked !== undefined && linked.status !== 'rejected';

const lockedMode = (code: EditLockCode, reason: string): EditMode => ({ mode: 'locked', code, reason });

/** The words for a month that takes no new entries, or null when it is open. */
export function periodRefusal(period: EditPeriod): { code: 'period_closed' | 'period_closing'; message: string } | null {
  if (period === null || period === undefined || period.status === 'open') return null;
  const label = monthLabel(period.month);
  return period.status === 'closed'
    ? { code: 'period_closed', message: `${label} is closed. Ask the Director to reopen it` }
    : { code: 'period_closing', message: `${label} is waiting for its close approval. New entries wait until the close is approved or rejected` };
}

function systemPostedReason(entry: EditModeEntry): string {
  if (entry.source === 'reversal') return 'A reversal cannot be corrected. Make a new entry';
  const from = entry.sourceDocument ? entry.sourceDocument : SOURCE_PHRASE[entry.source];
  return `Made from ${from}. Correct it there`;
}

/**
 * What an edit gesture on a row does (design 4.4). `period` is the month the ENTRY is dated in; it matters for a draft only: a posted
 * entry in a closed month is still corrected, because the correcting drafts are dated today (the date is checked when they are made).
 *
 * | Entry                                                                                                   | Result     |
 * | draft, manual, the actor made it, holds `finance.entry_create`, month open                              | draft      |
 * | draft, any other case ("Only ACV-0010 can edit this draft", "Made by the system (payroll)", closed month) | locked     |
 * | pending_approval                                                                                        | locked     |
 * | rejected                                                                                                | locked     |
 * | posted with a posted reversal ("Reversed by JE-2026-0071")                                              | locked     |
 * | posted, made by the system (invoice, bill, payment, ..., reversal)                                       | locked     |
 * | posted, a live reversal or corrected copy exists ("Already being corrected by JE-2026-0072")            | locked     |
 * | posted, the actor lacks `finance.entry_create` (Owner, Director)                                        | locked     |
 * | posted, manual, nothing above                                                                           | correction |
 *
 * The posted checks run in the order of the table, so the first matching reason is the one shown.
 */
export function rowEditMode(entry: EditModeEntry, actor: EditModeActor, period: EditPeriod): EditMode {
  const canPrepare = actor.permissions.includes(ENTRY_CREATE_PERMISSION);
  switch (entry.status) {
    case 'draft': {
      if (entry.source !== 'manual') {
        return lockedMode('system_entry', entry.source === 'reversal' ? 'A reversal cannot be edited here' : `Made by the system (${SOURCE_SHORT[entry.source]})`);
      }
      if (entry.makerEmpId !== actor.empId) return lockedMode('not_maker', `Only ${entry.makerEmpId} can edit this draft`);
      if (!canPrepare) return lockedMode('no_permission', 'Only the finance person who prepares entries can edit a draft');
      const refusal = periodRefusal(period);
      if (refusal !== null) return lockedMode(refusal.code, refusal.message);
      return { mode: 'draft', code: 'ok', reason: null };
    }
    case 'pending_approval':
      return lockedMode('waiting_approval', 'Waiting for approval. The approver can reject it so it can be fixed');
    case 'rejected':
      return lockedMode('rejected', 'Rejected. Make a new entry');
    case 'posted': {
      if (entry.reversedBy?.status === 'posted') return lockedMode('reversed', `Reversed by ${entry.reversedBy.number}`);
      if (entry.source !== 'manual') return lockedMode('system_entry', systemPostedReason(entry));
      const live = isLiveLink(entry.correctedBy) ? entry.correctedBy : isLiveLink(entry.reversedBy) ? entry.reversedBy : null;
      if (live !== null) return lockedMode('being_corrected', `Already being corrected by ${live.number}`);
      if (!canPrepare) return lockedMode('read_only', 'Posted: read-only. The finance person makes corrections');
      return { mode: 'correction', code: 'ok', reason: null };
    }
  }
}
