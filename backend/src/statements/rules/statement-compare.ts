/**
 * Compare with the previous period and the change percent (Module 10, design 4.11, rule R13). Pure: no Nest, no Prisma, no database.
 * Days are 'YYYY-MM-DD' strings and months 'YYYY-MM'; no Date object leaves this file.
 *
 *   previousPeriod('2026-07-01', '2026-08-31')  = 2026-05-01 to 2026-06-30   (whole months: the same number of whole months before)
 *   previousPeriod('2026-11-01', '2026-11-19')  = 2026-10-13 to 2026-10-31   (any other range: the same number of days, ending the day before)
 *
 * Amounts here are the contract's decimal strings ("2468500.00", an empty string on a heading line), so the same code serves a
 * live statement, a stored snapshot and the export. `changePercent` is the ONE implementation in `@aceva/contracts`
 * (RECONCILIATION B18); nothing is re-implemented here. Its sign is the ASCII hyphen-minus: "-101.1", never U+2212, so a
 * spreadsheet reads the CSV column as a number.
 *
 * The balance sheet compares the POSITION at the previous period's end date (the caller builds the previous balance sheet at
 * `previousPeriod(...).to`); the income statement and the others compare the whole previous range. Reports take no compare column.
 */
import { changePercent, type FinancialStatementLineView, type FinancialStatementSectionView } from '@aceva/contracts';
import { addDays, DAY_PATTERN, lastDayOfMonth } from '../../common/pakistan-time';
import type { DayRange } from '../../common/finance-year';

export type { DayRange };

const MS_PER_DAY = 86_400_000;

/** A real calendar day ('2026-02-30' and '2026-13-01' are refused). */
function assertDay(day: string): void {
  if (!DAY_PATTERN.test(day) || Number(day.slice(8)) > Number(lastDayOfMonth(day.slice(0, 7)).slice(8))) {
    throw new RangeError(`Not a real calendar day in the form YYYY-MM-DD: ${day}`);
  }
}

function assertRange(from: string, to: string): void {
  assertDay(from);
  assertDay(to);
  if (from > to) throw new RangeError(`The range ends before it starts: ${from} to ${to}`);
}

/** Days from `from` to `to`, both included. */
function dayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / MS_PER_DAY) + 1;
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/** A month moved by `delta` months: shiftMonth('2026-01', -1) = '2025-12'. */
function shiftMonth(month: string, delta: number): string {
  const index = monthIndex(month) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

export interface WholeMonthSpan {
  firstMonth: string;
  lastMonth: string;
  /** How many calendar months the range covers (1 for a single month). */
  count: number;
}

/**
 * The range as whole calendar months: `from` is the first day of a month and `to` the last day of its month. Null for any
 * other range (a part month, a range from the 15th).
 */
export function wholeMonthSpan(from: string, to: string): WholeMonthSpan | null {
  assertRange(from, to);
  if (from.slice(8) !== '01' || to !== lastDayOfMonth(to.slice(0, 7))) return null;
  const firstMonth = from.slice(0, 7);
  const lastMonth = to.slice(0, 7);
  return { firstMonth, lastMonth, count: monthIndex(lastMonth) - monthIndex(firstMonth) + 1 };
}

/** Every month the range touches, first to last: monthsInRange('2026-07-15', '2026-09-02') = ['2026-07', '2026-08', '2026-09']. */
export function monthsInRange(from: string, to: string): string[] {
  assertRange(from, to);
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = shiftMonth(m, 1)) months.push(m);
  return months;
}

/**
 * The period a statement is compared with (design 4.11). Whole calendar months give the same number of whole months directly
 * before; any other range gives the same number of days ending the day before `from`. Throws a RangeError for a bad day or a
 * range that ends before it starts (the request schema refuses those first).
 */
export function previousPeriod(from: string, to: string): DayRange {
  const span = wholeMonthSpan(from, to);
  if (span) {
    return { from: `${shiftMonth(span.firstMonth, -span.count)}-01`, to: lastDayOfMonth(shiftMonth(span.firstMonth, -1)) };
  }
  const end = addDays(from, -1);
  return { from: addDays(end, -(dayCount(from, to) - 1)), to: end };
}

/* ------------------------------------------------------------------ change percent */

/** The text shown beside a line: "+76.3%", "-101.1%", or null when there is no percentage (the screen prints a dash). */
export function formatChange(percent: string | null): string | null {
  return percent === null ? null : `${percent}%`;
}

/**
 * The change from `previous` to `amount` as text with a sign and a percent sign ("+76.3%"), or null when `previous` is zero (an
 * amount against 0.00 has no percentage). Statements use the default `minBase` of '0'; a KPI card passes the contract's
 * CHANGE_PERCENT_KPI_MIN_BASE.
 */
export function changeText(amount: string, previous: string, minBase = '0'): string | null {
  return formatChange(changePercent(amount, previous, minBase));
}

/** A line with its previous-period amount. A heading line carries the empty string in both. */
export type CompareLine = FinancialStatementLineView & { compareAmount: string };
export type CompareSection = { title: string; lines: CompareLine[] };

/** The change of one merged line ("+76.3%"), or null for a heading line or an amount against zero. */
export function lineChange(line: Pick<CompareLine, 'amount' | 'compareAmount'>, minBase = '0'): string | null {
  if (line.amount === '' || line.compareAmount === '') return null;
  return changeText(line.amount, line.compareAmount, minBase);
}

/* ------------------------------------------------------------------ merge */

const ZERO_AMOUNT = '0.00';

/** An account line: it has a code and is not a total (headings and totals keep the place their own period gave them). */
const isAccountLine = (l: FinancialStatementLineView) => l.code !== undefined && l.amount !== '' && l.isTotal !== true && l.isSubtotal !== true;

const compareCodes = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/**
 * One section. `previousByKey` and `currentKeys` cover EVERY section of their period, so a line that moved to another section
 * (an account whose role changed) still finds its previous amount, and is not shown twice.
 */
function mergeLines(
  current: readonly FinancialStatementLineView[],
  previous: readonly FinancialStatementLineView[],
  previousByKey: ReadonlyMap<string, FinancialStatementLineView>,
  currentKeys: ReadonlySet<string>,
): CompareLine[] {
  const out: CompareLine[] = current.map((l) => ({ ...l, compareAmount: previousByKey.get(l.key)?.amount ?? (l.amount === '' ? '' : ZERO_AMOUNT) }));

  // A line that only the previous period has is shown with 0.00 now. It keeps the place it had: right after the nearest line before
  // it (in the previous period) that is also in the merged list, then past the account lines with a smaller code.
  previous.forEach((p, i) => {
    if (currentKeys.has(p.key)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const found = out.findIndex((o) => o.key === previous[j].key);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    if (isAccountLine(p)) {
      while (at < out.length && isAccountLine(out[at]) && compareCodes(out[at].code as string, p.code as string) < 0) at++;
    }
    out.splice(at, 0, { ...p, amount: p.amount === '' ? '' : ZERO_AMOUNT, compareAmount: p.amount });
  });
  return out;
}

/**
 * Join the current and the previous period by line `key` as a UNION (design 4.11): a line in one period only appears in both with
 * "0.00" in the other, a heading keeps the empty string. Sections are joined by title (current order first, then any section
 * only the previous period has). Inside a section the current order is kept and a previous-only line stays where it stood, with
 * account lines ordered by code.
 */
export function mergeCompare(current: readonly FinancialStatementSectionView[], previous: readonly FinancialStatementSectionView[]): CompareSection[] {
  const previousByKey = new Map(previous.flatMap((s) => s.lines).map((l) => [l.key, l] as const));
  const currentKeys = new Set(current.flatMap((s) => s.lines).map((l) => l.key));
  const previousByTitle = new Map(previous.map((s) => [s.title, s]));
  const merged: CompareSection[] = current.map((s) => ({ title: s.title, lines: mergeLines(s.lines, previousByTitle.get(s.title)?.lines ?? [], previousByKey, currentKeys) }));
  const currentTitles = new Set(current.map((s) => s.title));
  for (const s of previous) if (!currentTitles.has(s.title)) merged.push({ title: s.title, lines: mergeLines([], s.lines, previousByKey, currentKeys) });
  return merged;
}
