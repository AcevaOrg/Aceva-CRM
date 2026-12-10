/**
 * The finance year and the date presets of the statement and graph screens (shared design 4.4). Pure, no Nest and no database.
 * Days are 'YYYY-MM-DD' strings and no Date object leaves this file. The start month is `finance_settings.finance_year_start_month`
 * (1 to 12, default 7: the finance year runs July to June).
 */
import { DAY_PATTERN, lastDayOfMonth } from './pakistan-time';

export interface DayRange {
  from: string;
  to: string;
}

export interface DatePresets {
  /** The first day of the current month to today. */
  thisMonth: DayRange;
  /** The whole previous calendar month. */
  lastMonth: DayRange;
  /** The first day of the current quarter OF THE FINANCE YEAR (quarters start on the start month) to today. */
  thisQuarter: DayRange;
  /** The first day of the current finance year to today. */
  financeYearToDate: DayRange;
  /** The first day of the month 11 months back (twelve calendar months, the current one included) to today. */
  last12Months: DayRange;
}

const two = (n: number) => String(n).padStart(2, '0');
const monthKey = (year: number, month: number) => `${String(year).padStart(4, '0')}-${two(month)}`;

/** A month moved by `delta` months (year and month number, month 1 to 12). */
function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function parseDay(day: string): { year: number; month: number } {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`Not a day in the form YYYY-MM-DD: ${day}`);
  const [year, month, dayOfMonth] = day.split('-').map(Number);
  if (dayOfMonth > Number(lastDayOfMonth(day.slice(0, 7)).slice(8))) throw new RangeError(`Not a real calendar day: ${day}`);
  return { year, month };
}

function checkStartMonth(startMonth: number): void {
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) throw new RangeError(`The finance year start month must be 1 to 12, not ${startMonth}`);
}

/**
 * The finance year that holds `day`, first to last day. With start month 7: 2026-11-19 gives 2026-07-01 to 2027-06-30 and
 * 2026-06-30 gives 2025-07-01 to 2026-06-30. With start month 1 the finance year is the calendar year.
 */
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
