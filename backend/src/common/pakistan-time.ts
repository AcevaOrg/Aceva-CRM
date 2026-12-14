/**
 * Pakistan local dates and times (plan section 22: stored in UTC, shown in Pakistan time).
 * Pakistan Standard Time is UTC+5 all year (no daylight saving), so plain arithmetic is exact.
 * Days are 'YYYY-MM-DD' strings, months 'YYYY-MM'. Shared by M7, M8 and M9.
 *
 * Two kinds of day:
 *  - the Pakistan CALENDAR day (pkDate), which changes at midnight: for records with a legal or accounting date;
 *  - the COMPANY day (companyDay), which changes at 2:00 AM because work runs 7 PM to 2 AM: for "today" in work
 *    (tasks, sales, activity). The rule is shared with the web app through @aceva/contracts.
 */
import { companyDayEnd, companyDayOf, companyDayStart, PAKISTAN_UTC_OFFSET_MS } from '@aceva/contracts';

export const PKT_OFFSET_MS = PAKISTAN_UTC_OFFSET_MS;
const DAY_MS = 86_400_000;

/**
 * The first company day (env COMPANY_DAY_FROM, set at start-up). Days before it are calendar days (midnight to midnight),
 * as their stored reports were built; that day runs from midnight to 2:00 AM the next morning (26 hours), so no moment is
 * lost or counted twice. Null: every day is a company day.
 */
let companyDayFrom: string | null = null;
export function setCompanyDayFrom(day: string | null): void {
  companyDayFrom = day;
}

/** The company day ('YYYY-MM-DD') of an instant: 1:00 AM on the 11th is still the 10th. */
export function companyDay(instant: Date): string {
  const calendarDay = pkDate(instant);
  return companyDayFrom && calendarDay <= companyDayFrom ? calendarDay : companyDayOf(instant);
}

/** The company month ('YYYY-MM') of an instant: 1:00 AM on 1 January is still December. */
export function companyMonth(instant: Date): string {
  return monthOf(companyDay(instant));
}

/** A company day as UTC instants, [start, end): 2:00 AM Pakistan time on that date to 2:00 AM on the next. */
export function companyDayRange(day: string): { start: Date; end: Date } {
  if (companyDayFrom && day < companyDayFrom) return { start: pkInstant(day), end: pkInstant(addDays(day, 1)) };
  if (companyDayFrom && day === companyDayFrom) return { start: pkInstant(day), end: companyDayEnd(day) };
  return { start: companyDayStart(day), end: companyDayEnd(day) };
}

/** A company month as UTC instants, [start, end): 2:00 AM on the 1st to 2:00 AM on the 1st of the next month. */
export function companyMonthRange(month: string): { start: Date; end: Date } {
  return { start: companyDayRange(firstDayOfMonth(month)).start, end: companyDayRange(firstDayOfMonth(nextMonth(month))).start };
}

/** The Pakistan calendar day of an instant. */
export function pkDate(instant: Date): string {
  return new Date(instant.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

/** Minutes after midnight in Pakistan of an instant (0..1439). */
export function pkMinuteOfDay(instant: Date): number {
  const local = new Date(instant.getTime() + PKT_OFFSET_MS);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

/** Whole minutes from the Pakistan midnight at the start of `day` to `instant`: 1500 for 1:00 AM the morning after, negative before it. */
export function pkMinutesSince(day: string, instant: Date): number {
  return Math.floor((instant.getTime() - pkInstant(day).getTime()) / 60_000);
}

/** Minutes after midnight as people read a clock: 540 is "9:00 AM", 1080 is "6:00 PM". For messages; the API stays 'HH:MM'. */
export function clockLabel(minuteOfDay: number): string {
  const hour = Math.floor(minuteOfDay / 60) % 24;
  return `${hour % 12 || 12}:${String(minuteOfDay % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The Pakistan clock time of an instant, for messages: "6:30 PM". */
export function pkClockLabel(instant: Date): string {
  return clockLabel(pkMinuteOfDay(instant));
}

/** The UTC instant of a Pakistan day plus minutes after midnight. */
export function pkInstant(day: string, minuteOfDay = 0): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - PKT_OFFSET_MS + minuteOfDay * 60_000);
}

/** A day as the Date that Prisma uses for a @db.Date column (midnight UTC of that calendar day). */
export function dbDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** A @db.Date value back to 'YYYY-MM-DD'. */
export function dayOf(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** ISO weekday of a day: 1 = Monday ... 7 = Sunday. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function monthOf(day: string): string {
  return day.slice(0, 7);
}

export function firstDayOfMonth(month: string): string {
  return `${month}-01`;
}

export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DAY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
