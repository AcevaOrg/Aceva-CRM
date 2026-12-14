import {
  addDays,
  formatDistanceToNowStrict,
  isWeekend,
  startOfDay,
} from "date-fns";
import { COMPANY_DAY_CHANGES_AT_HOUR, companyDayOf, companyMonthOf, PAKISTAN_UTC_OFFSET_MS, pakistanCalendarDay } from "@aceva/contracts";

/** All times are stored in UTC and shown in Pakistan time (plan §22). */
export const TIME_ZONE = "Asia/Karachi";
const LOCALE = "en-GB";

type DateInput = string | number | Date;
const toDate = (d: DateInput) => (d instanceof Date ? d : new Date(d));

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, ...opts });

const F = {
  date: fmt({ day: "numeric", month: "short", year: "numeric" }),
  dateShort: fmt({ day: "numeric", month: "short" }),
  // People read a 12-hour clock ("6:30 PM", never "18:30"). Only inputs and the API use 24-hour "HH:MM".
  time: fmt({ hour: "numeric", minute: "2-digit", hourCycle: "h12" }),
  timeSeconds: fmt({ hour: "numeric", minute: "2-digit", second: "2-digit", hourCycle: "h12" }),
  clockValue: fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  weekday: fmt({ weekday: "short" }),
  weekdayLong: fmt({ weekday: "long", day: "numeric", month: "long" }),
  month: fmt({ month: "long", year: "numeric" }),
  monthShort: fmt({ month: "short" }),
};

/** 9 Nov 2026 ("—" when there is no date: the live directory carries no joining date, for example) */
export const formatDate = (d: DateInput) => (Number.isNaN(toDate(d).getTime()) ? "—" : F.date.format(toDate(d)));
/** 9 Nov */
export const formatDateShort = (d: DateInput) => F.dateShort.format(toDate(d));
/** Intl writes "9:02 am" here; the app writes "9:02 AM", kept on one line (the space does not break). */
const twelveHour = (f: Intl.DateTimeFormat, d: DateInput) =>
  f
    .formatToParts(toDate(d))
    .map((p) => (p.type === "dayPeriod" ? p.value.replace(/[.\s]/g, "").toUpperCase() : p.type === "literal" && !p.value.trim() ? " " : p.value))
    .join("");

/** 9:02 AM */
export const formatTime = (d: DateInput) => twelveHour(F.time, d);
/** 9:02:41 AM */
export const formatTimeWithSeconds = (d: DateInput) => twelveHour(F.timeSeconds, d);
/** "18:05" in Pakistan time: the value a time input or the API takes, not for reading. */
export const toClockValue = (d: DateInput) => F.clockValue.format(toDate(d));

/** A wall-clock "HH:MM" (a schedule, an average) as people read it: "18:00" is "6:00 PM". Other text is returned as it is. */
export function formatClock(clock: string) {
  const match = /^(\d{1,2}):(\d{2})/.exec(clock);
  if (!match) return clock;
  const hour = Number(match[1]) % 24;
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

/** An hour of the day for a time axis: 8 is "8 AM", 20 is "8 PM". */
export const formatHour = (hour: number) => `${hour % 12 || 12} ${hour % 24 < 12 ? "AM" : "PM"}`;

/** 9 Nov 2026, 9:02 AM */
export const formatDateTime = (d: DateInput) => `${formatDate(d)}, ${formatTime(d)}`;
/** Mon */
export const formatWeekday = (d: DateInput) => F.weekday.format(toDate(d));
/** Monday 9 November */
export const formatWeekdayLong = (d: DateInput) => F.weekdayLong.format(toDate(d));
/** November 2026 */
export const formatMonth = (d: DateInput) => F.month.format(toDate(d));
/** Nov */
export const formatMonthShort = (d: DateInput) => F.monthShort.format(toDate(d));

/** "3 hours ago" / "in 2 days" */
export function formatRelative(d: DateInput) {
  return formatDistanceToNowStrict(toDate(d), { addSuffix: true });
}

/** "2026-11" → "November 2026" */
export function formatMonthKey(key: string) {
  const [y, m] = key.split("-").map(Number);
  return formatMonth(new Date(y, m - 1, 15));
}

export function monthKey(d: DateInput = new Date()) {
  const x = toDate(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}`;
}

/** The BROWSER's calendar date of a Date, 'YYYY-MM-DD': for local calendar cells and date inputs. Not a company day (companyDayIso). */
export function isoDay(d: DateInput) {
  const x = toDate(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}

/** By the Pakistan clock. Until 2:00 AM it is still the evening's shift, so 1 AM says "Good evening". */
export function greeting(d: Date = new Date()) {
  const h = new Date(d.getTime() + PAKISTAN_UTC_OFFSET_MS).getUTCHours();
  if (h < COMPANY_DAY_CHANGES_AT_HOUR) return "Good evening";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

/* ---------- Working days (tasks, leave, payroll) ---------- */

export function isWorkingDay(d: DateInput, holidays: string[] = []) {
  const x = toDate(d);
  return !isWeekend(x) && !holidays.includes(isoDay(x));
}

/** Add N working days, skipping weekends and holidays (plan §9 suggested deadline). */
export function addWorkingDays(start: DateInput, days: number, holidays: string[] = []) {
  let d = startOfDay(toDate(start));
  let added = 0;
  if (days === 0) {
    while (!isWorkingDay(d, holidays)) d = addDays(d, 1);
    return d;
  }
  while (added < days) {
    d = addDays(d, 1);
    if (isWorkingDay(d, holidays)) added++;
  }
  return d;
}

const DAY_MS = 86_400_000;

/** Whole days since 1970-01-01 of a calendar day (month 0 to 11), NaN when there is no such day. No time zone, no daylight saving. */
function dayNumberOf(year: number, month: number, day: number) {
  const t = new Date(0);
  t.setUTCFullYear(year, month, day);
  return t.getTime() / DAY_MS;
}

/* ---------- The company's day (working hours 7 PM to 2 AM) ---------- */

/*
 * Work runs from 7 PM to 2 AM Pakistan time, so the day changes at 2:00 AM, not at midnight: a message sent at 1 AM
 * belongs to the night before. The rule lives in @aceva/contracts and the server uses the same one (it also signs
 * everyone out at that hour). Records with a legal or accounting date (invoices, payments, bank entries) keep the
 * Pakistan calendar date instead: pkCalendarDay.
 */
const HOUR_MS = 3_600_000;

/** The company day of a moment, 'YYYY-MM-DD': a deadline at 1:30 AM on the 11th is on the 10th. */
export function companyDayIso(at: DateInput): string {
  return companyToday(at);
}

/** Today's company day, 'YYYY-MM-DD': at 1:00 AM on the 11th it is still the 10th. */
export function companyToday(now: DateInput = new Date()): string {
  return companyDayOf(toDate(now));
}

/**
 * Today's company day as a Date at the browser's midnight of that date, for date-fns calendar code (week grids, working-day
 * counting, date inputs) that works on local dates: at 1:00 AM on the 11th it is the 10th, 00:00.
 */
export function companyTodayDate(now: DateInput = new Date()): Date {
  const [y, m, d] = companyToday(now).split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** "Today", "Yesterday" or the date (formatted by `formatOlder`), by company day: 1 AM still belongs to the evening before. */
export function companyDayLabel(at: DateInput, now: DateInput = new Date(), formatOlder: (d: Date) => string = formatDate): string {
  const daysAgo = companyDayNumber(now) - companyDayNumber(at);
  if (daysAgo === 0) return "Today";
  if (daysAgo === 1) return "Yesterday";
  return formatOlder(companyDayDate(at));
}

/** Company days from `now` to `at`: 0 the same company day, 1 the next, -1 the one before. */
export function companyDaysUntil(at: DateInput, now: DateInput = new Date()): number {
  return companyDayNumber(at) - companyDayNumber(now);
}

/** Pakistan hours since the midnight that starts a company day's date: 19 is 7 PM, 25 is 1 AM the night after. */
export function hoursIntoCompanyDay(at: DateInput): number {
  const t = toDate(at).getTime();
  return (t - companyDayNumber(t) * DAY_MS + PAKISTAN_UTC_OFFSET_MS) / HOUR_MS;
}

/** This company month, 'YYYY-MM': at 1:00 AM on 1 January it is still December. */
export function companyMonthKey(now: DateInput = new Date()): string {
  return companyMonthOf(toDate(now));
}

/** The Pakistan calendar date, 'YYYY-MM-DD' (changes at midnight, whatever the browser's time zone). For record dates. */
export function pkCalendarDay(at: DateInput = new Date()): string {
  return pakistanCalendarDay(toDate(at));
}

/** The company day a moment belongs to, as a whole number of days (2:00 AM to 2:00 AM, Pakistan time). */
export function companyDayNumber(d: DateInput): number {
  const at = toDate(d);
  return Number.isNaN(at.getTime()) ? NaN : Date.parse(`${companyDayOf(at)}T00:00:00.000Z`) / DAY_MS;
}

/** Do two moments fall on the same company day? (11 PM and 1 AM the night after: yes. 1 AM and 3 AM: no.) */
export function isSameCompanyDay(a: DateInput, b: DateInput): boolean {
  return companyDayNumber(a) === companyDayNumber(b);
}

/** Noon (Pakistan time) of the company day a moment belongs to: format it to show that day's date. */
export function companyDayDate(d: DateInput): Date {
  return new Date(companyDayNumber(d) * DAY_MS + 12 * HOUR_MS - PAKISTAN_UTC_OFFSET_MS);
}

/** Monday to Friday? Day 0 (1970-01-01) was a Thursday. */
function isWeekdayNumber(n: number) {
  const w = (((n + 4) % 7) + 7) % 7;
  return w !== 0 && w !== 6;
}

/** A day number written exactly as isoDay writes a day, so a holiday string counts only when isoDay could have produced it. */
function dayKeyOf(n: number) {
  const t = new Date(n * DAY_MS);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Working days from a to b inclusive (0 when b is before a). Counted by arithmetic on calendar days (five a week, then the
 * few days left over, minus the holidays that fall on a weekday in the range), never day by day, so a far-off date costs
 * the same as a near one. The result is the same as walking the days one at a time with isWorkingDay.
 */
export function workingDaysBetween(a: DateInput, b: DateInput, holidays: string[] = []) {
  const from = toDate(a);
  const to = toDate(b);
  const first = dayNumberOf(from.getFullYear(), from.getMonth(), from.getDate());
  const last = dayNumberOf(to.getFullYear(), to.getMonth(), to.getDate());
  if (Number.isNaN(first) || Number.isNaN(last) || last < first) return 0;
  const weeks = Math.floor((last - first + 1) / 7);
  let count = weeks * 5;
  for (let n = first + weeks * 7; n <= last; n++) if (isWeekdayNumber(n)) count++;
  for (const holiday of new Set(holidays)) {
    const match = /^(\d+)-(\d{2})-(\d{2})$/.exec(holiday);
    if (!match) continue;
    const n = dayNumberOf(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    // A holiday on a weekend takes nothing off; "2026-02-30" is no day (it rolls over), so it never matches.
    if (n >= first && n <= last && isWeekdayNumber(n) && dayKeyOf(n) === holiday) count--;
  }
  return count;
}

export type DueTone = "overdue" | "today" | "soon" | "later" | "done";

/** Deadline chip text and tone (spec §3.5, DeadlineChip). Days are company days: at 1 AM, a 1:30 AM deadline is "Today". */
export function dueInfo(deadline: DateInput, now: Date = new Date()): { label: string; tone: DueTone } {
  const d = toDate(deadline);
  const days = companyDayNumber(d) - companyDayNumber(now);
  if (d.getTime() < now.getTime()) {
    const late = Math.max(1, -days);
    return { label: days === 0 ? "Overdue today" : `${late} day${late === 1 ? "" : "s"} overdue`, tone: "overdue" };
  }
  if (days === 0) return { label: `Today ${formatTime(d)}`, tone: "today" };
  if (days === 1) return { label: "Tomorrow", tone: "soon" };
  if (days <= 3) return { label: `In ${days} days`, tone: "soon" };
  return { label: formatDateShort(d), tone: "later" };
}
