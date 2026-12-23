import { z } from 'zod';

/**
 * Small primitives shared by the M7, M8 and M9 contracts (owner: Track A). Module contract files import these instead of
 * defining their own, so a day, a month or an amount means the same thing everywhere.
 */

/** Pakistan is UTC+5 all year (no daylight saving): a UTC instant plus this is the Pakistan wall-clock time. */
export const PAKISTAN_UTC_OFFSET_MS = 5 * 3_600_000;

/**
 * Working hours are 7 PM to 2 AM Pakistan time, so the company's day changes at 2:00 AM, not at midnight: everyone still
 * signed in is signed out then (server), and the chat starts a new day then (web).
 */
export const COMPANY_DAY_CHANGES_AT_HOUR = 2;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A UTC instant plus this, read as UTC, is the company-day clock: midnight on it is 2:00 AM in Pakistan. */
const COMPANY_DAY_SHIFT_MS = PAKISTAN_UTC_OFFSET_MS - COMPANY_DAY_CHANGES_AT_HOUR * HOUR_MS;
const ms = (at: Date | number) => (typeof at === 'number' ? at : at.getTime());

/** The Pakistan calendar date ('YYYY-MM-DD') of a moment: changes at midnight. For records (invoices, payments, entries). */
export function pakistanCalendarDay(at: Date | number): string {
  return new Date(ms(at) + PAKISTAN_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

/** The company day ('YYYY-MM-DD') of a moment: changes at 2:00 AM Pakistan time, so 1:00 AM on the 11th is the 10th. */
export function companyDayOf(at: Date | number): string {
  return new Date(ms(at) + COMPANY_DAY_SHIFT_MS).toISOString().slice(0, 10);
}

/** The company month ('YYYY-MM') of a moment: 1:00 AM on 1 January is still December. */
export function companyMonthOf(at: Date | number): string {
  return companyDayOf(at).slice(0, 7);
}

/** When a company day starts: 2:00 AM Pakistan time on that date, as a UTC instant. */
export function companyDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - COMPANY_DAY_SHIFT_MS);
}

/** When a company day ends (not included): 2:00 AM Pakistan time on the next date. */
export function companyDayEnd(day: string): Date {
  return new Date(companyDayStart(day).getTime() + DAY_MS);
}

/**
 * The ATTENDANCE work day changes at 12:00 noon Pakistan time (owner decision D1, docs/PLAN-ATTENDANCE-SESSIONS.md): a session
 * that starts between 12:00 PM on day D and 11:59 AM on day D+1 belongs to work day D. So a 3 PM (early), a 9 PM and a 2:10 AM
 * check-in all belong to the same evening. Only attendance uses it; the rest of the app keeps the 2:00 AM company day.
 */
export const ATTENDANCE_DAY_CHANGES_AT_MINUTE = 720;
const ATTENDANCE_DAY_SHIFT_MS = PAKISTAN_UTC_OFFSET_MS - ATTENDANCE_DAY_CHANGES_AT_MINUTE * 60_000;

/** The attendance work day ('YYYY-MM-DD') of a moment: 11:59 AM on the 11th is the 10th, 12:00 PM on the 11th is the 11th. */
export function attendanceWorkDayOf(at: Date | number): string {
  return new Date(ms(at) + ATTENDANCE_DAY_SHIFT_MS).toISOString().slice(0, 10);
}

/** When an attendance work day starts: 12:00 noon Pakistan time on that date, as a UTC instant. It ends 24 hours later (not included). */
export function attendanceWorkDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - ATTENDANCE_DAY_SHIFT_MS);
}

/**
 * A clock time typed for work day D ('HH:MM', Pakistan time) as an instant: 12:00 to 23:59 is on D, 00:00 to 11:59 is on D+1.
 * Used by attendance corrections (15:00 is the same evening, 03:00 the morning after).
 *
 * `boundaryMinute` is where work day D starts on its own calendar date. It is noon for every schedule that starts at or after noon
 * (the live 7 PM schedule, and every new schedule: Settings refuses earlier starts). Only an OLD schedule that starts before noon
 * (for example 9 AM to 6 PM) moves it earlier, to its start, so a 9:10 check-in stays on its own day (the server passes
 * min(720, schedule start); see docs/PLAN-ATTENDANCE-SESSIONS.md 7.1).
 */
export function instantOnWorkDay(day: string, clock: string, boundaryMinute: number = ATTENDANCE_DAY_CHANGES_AT_MINUTE): Date {
  const [h, m] = clock.split(':').map(Number);
  const minute = h * 60 + m;
  const offsetDays = minute < boundaryMinute ? 1 : 0;
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + offsetDays * DAY_MS + minute * 60_000 - PAKISTAN_UTC_OFFSET_MS);
}

/** A Pakistan calendar day, 'YYYY-MM-DD'. */
export const daySchema = z.iso.date();

/** A month, 'YYYY-MM'. */
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month looks like 2026-11');

/** A time of day in Pakistan, 'HH:MM' (24 hours). */
export const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time looks like 09:15');

/**
 * Money as a decimal STRING with at most 2 decimals (never a float), e.g. "1250.00".
 * Responses always carry exactly 2 decimals.
 */
export const moneySchema = z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/, 'An amount looks like 1250.00');

/** A positive amount. */
export const positiveMoneySchema = moneySchema.refine((v) => Number(v) > 0, 'The amount must be more than zero');

/** An exchange rate: PKR for 1 unit of the currency, up to 6 decimals. */
export const rateSchema = z.string().trim().regex(/^\d{1,9}(\.\d{1,6})?$/, 'A rate looks like 278.500000').refine((v) => Number(v) > 0, 'The rate must be more than zero');

export const currencySchema = z.enum(['PKR', 'USD']);
export type Currency = z.infer<typeof currencySchema>;

/**
 * What the company's own costs and sales values are kept in: rupees only (subscriptions and their monthly costs, sales deals and
 * sales targets). USD stays a choice only in the finance books (bank accounts, clients and vendors, invoices, bills, payments).
 * Leaving it out means PKR; any other currency is refused. Existing rows are still read as they are saved.
 */
export const pkrOnlySchema = z.literal('PKR', { error: 'Costs and sales values are kept in PKR (Pakistani rupees)' });
/** The same, for a field that may be left out of an update (no default: leaving it out changes nothing). */
export const pkrOnlyDefaultSchema = pkrOnlySchema.default('PKR');

/** Decisions that refuse something always need a reason (5 to 500 characters). */
export const decisionReasonSchema = z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(500);

/** An optional note on an approval. */
export const decisionNoteSchema = z.object({ note: z.string().trim().max(500).optional() });
export const rejectSchema = z.object({ reason: decisionReasonSchema });

/** A page of results (spec section 7.2). */
export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
