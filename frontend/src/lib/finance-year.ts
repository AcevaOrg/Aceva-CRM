/**
 * The finance year and the one-click periods of the statement screens. This is the FRONTEND COPY of `backend/src/common/finance-year.ts`
 * (shared design 4.4): `financeYearOf` and `datePresets` must give the same answers. Days are 'YYYY-MM-DD' text; no Date leaves this
 * file except inside `todayInPakistan`. The start month is `finance_settings.finance_year_start_month` (1 to 12, default 7: July to
 * June); the screens read it from `GET /settings/finance` in live mode and use 7 in mock mode.
 *
 * There is no frontend test runner, so the vectors of the backend test (`finance-year.test.ts`) are kept here as a table:
 *
 *   financeYearOf(day, start)        from        to
 *   ('2026-11-19', 7)                2026-07-01  2027-06-30
 *   ('2026-06-30', 7)                2025-07-01  2026-06-30
 *   ('2026-07-01', 7)                2026-07-01  2027-06-30
 *   ('2027-06-30', 7)                2026-07-01  2027-06-30
 *   ('2026-01-15', 1)                2026-01-01  2026-12-31
 *   ('2027-03-01', 4)                2026-04-01  2027-03-31
 *   ('2026-11-30', 12)               2025-12-01  2026-11-30
 *   ('2027-03-01', 3)                2027-03-01  2028-02-29   (a leap year ends on 29 February)
 *
 *   datePresets(today, start)        thisMonth              lastMonth              thisQuarter            financeYearToDate
 *   ('2026-11-19', 7)                2026-11-01..2026-11-19 2026-10-01..2026-10-31 2026-10-01..2026-11-19 2026-07-01..2026-11-19
 *   ('2026-07-01', 7)                2026-07-01..2026-07-01 2026-06-01..2026-06-30 2026-07-01..2026-07-01 2026-07-01..2026-07-01
 *   ('2026-06-30', 7)                2026-06-01..2026-06-30 2026-05-01..2026-05-31 2026-04-01..2026-06-30 2025-07-01..2026-06-30
 *   ('2027-01-05', 7)                2027-01-01..2027-01-05 2026-12-01..2026-12-31 2027-01-01..2027-01-05 2026-07-01..2027-01-05
 *   ('2026-11-19', 1)                2026-11-01..2026-11-19 2026-10-01..2026-10-31 2026-10-01..2026-11-19 2026-01-01..2026-11-19
 *   ('2026-11-19', 2) thisQuarter    2026-11-01..2026-11-19   (the quarter follows the finance year, not the calendar)
 *
 * `lastFinanceYear` is an extra of the screen (the "Last finance year" period): the finance year before the one that holds today.
 * No imports on purpose: this file can be loaded outside Next for a check.
 */

export interface DayRange {
  from: string;
  to: string;
}

export interface DatePresets {
  thisMonth: DayRange;
  lastMonth: DayRange;
  thisQuarter: DayRange;
  financeYearToDate: DayRange;
  last12Months: DayRange;
}

const two = (n: number) => String(n).padStart(2, "0");
const monthKey = (year: number, month: number) => `${String(year).padStart(4, "0")}-${two(month)}`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The last day of 'YYYY-MM'. */
function lastDayOfMonth(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${key}-${two(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/** A month moved by `delta` months (year and month number, month 1 to 12). */
function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function parseDay(day: string): { year: number; month: number } {
  if (!DAY.test(day)) throw new RangeError(`Not a day in the form YYYY-MM-DD: ${day}`);
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > Number(lastDayOfMonth(day.slice(0, 7)).slice(8))) throw new RangeError(`Not a real calendar day: ${day}`);
  return { year, month };
}

function checkStartMonth(startMonth: number): void {
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) throw new RangeError(`The finance year start month must be 1 to 12, not ${startMonth}`);
}

/** The finance year that holds `day`, first to last day. */
export function financeYearOf(day: string, startMonth: number): DayRange {
  const { year, month } = parseDay(day);
  checkStartMonth(startMonth);
  const startYear = month >= startMonth ? year : year - 1;
  const end = shiftMonth(startYear, startMonth, 11);
  return { from: `${monthKey(startYear, startMonth)}-01`, to: lastDayOfMonth(monthKey(end.year, end.month)) };
}

/** The ranges the screens offer as one-click periods, all ending today except last month. */
export function datePresets(today: string, startMonth: number): DatePresets {
  const { year, month } = parseDay(today);
  const financeYear = financeYearOf(today, startMonth);

  const previous = shiftMonth(year, month, -1);
  const previousKey = monthKey(previous.year, previous.month);

  const monthsIntoFinanceYear = (month - startMonth + 12) % 12;
  const quarterStart = shiftMonth(Number(financeYear.from.slice(0, 4)), startMonth, Math.floor(monthsIntoFinanceYear / 3) * 3);

  const twelve = shiftMonth(year, month, -11);

  return {
    thisMonth: { from: `${monthKey(year, month)}-01`, to: today },
    lastMonth: { from: `${previousKey}-01`, to: lastDayOfMonth(previousKey) },
    thisQuarter: { from: `${monthKey(quarterStart.year, quarterStart.month)}-01`, to: today },
    financeYearToDate: { from: financeYear.from, to: today },
    last12Months: { from: `${monthKey(twelve.year, twelve.month)}-01`, to: today },
  };
}

/** The whole finance year before the one that holds `today`. */
export function lastFinanceYear(today: string, startMonth: number): DayRange {
  const current = financeYearOf(today, startMonth);
  const { year, month } = parseDay(current.from);
  const before = shiftMonth(year, month, -1);
  return financeYearOf(`${monthKey(before.year, before.month)}-01`, startMonth);
}

/** Today's calendar day in Pakistan ('YYYY-MM-DD'), the day the books use, whatever time zone the browser is in. */
export function todayInPakistan(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
