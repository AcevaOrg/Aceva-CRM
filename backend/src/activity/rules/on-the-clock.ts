import type { ActivityActionName } from '@aceva/contracts';

/**
 * "On the clock": employee activity is recorded only between check-in and check-out. Pure functions: no Nest, no database.
 *
 *  - The time between check-in and check-out is read from the person's attendance record (the corrected times when a
 *    correction was approved, as everywhere in attendance). A night shift runs past midnight, so a record from the day
 *    before can still cover this morning.
 *  - Before check-in and after check-out nothing is recorded about what the person does: no screens, tabs, programs, "still
 *    here" signals or ordinary actions, and the active and idle time of the day does not count those hours either.
 *  - What stays recorded whatever the time, because it protects the company and the person (see keepsOffTheClock): signing in
 *    and out, refused attempts, views of salary or bank details, exports and downloads, security changes and records from
 *    connected tools.
 */

const MINUTE_MS = 60_000;

/**
 * A shift is at most 24 hours (the working-hours rule). A record that was never closed (no check-out, and the automatic
 * close did not run) stops counting after that long, so a forgotten check-out from last week does not switch recording on.
 */
export const LONGEST_SHIFT_MS = 24 * 3_600_000;

/**
 * The record of the check-out request itself is stamped a moment after the check-out (and a "still here" signal can already
 * be on its way when the button is pressed). This short margin keeps those; it is not a recording period.
 */
export const CHECK_OUT_GRACE_MS = 5_000;

/** From check-in to check-out (null: not checked out yet). */
export interface ClockSpan {
  from: Date;
  to: Date | null;
}

/** The attendance columns that say when a person was at work. */
export interface AttendanceTimes {
  checkInAt: Date | null;
  checkOutAt: Date | null;
  correctedCheckInAt: Date | null;
  correctedCheckOutAt: Date | null;
}

/** One attendance record as a span, or null when the person never checked in that day. */
export function spanOf(record: AttendanceTimes): ClockSpan | null {
  const from = record.correctedCheckInAt ?? record.checkInAt;
  if (!from) return null;
  return { from, to: record.correctedCheckOutAt ?? record.checkOutAt };
}

/** Was the person checked in at this moment? */
export function onTheClock(at: Date, spans: readonly ClockSpan[]): boolean {
  const t = at.getTime();
  return spans.some((s) => {
    const from = s.from.getTime();
    if (t < from) return false;
    return s.to ? t <= s.to.getTime() + CHECK_OUT_GRACE_MS : t - from < LONGEST_SHIFT_MS;
  });
}

/** Does this whole minute (starting at `minuteStart`, in ms) count as work time? A minute counts when its middle lies inside a span. */
export function minuteOnTheClock(minuteStart: number, spans: readonly ClockSpan[]): boolean {
  const middle = minuteStart + MINUTE_MS / 2;
  return spans.some((s) => {
    const from = s.from.getTime();
    if (middle < from) return false;
    return middle < (s.to ? s.to.getTime() : from + LONGEST_SHIFT_MS);
  });
}

/** Actions that are about safety, not about the work: they are written down even when the person is not checked in. */
const ALWAYS_RECORDED_ACTIONS = new Set<ActivityActionName>(['login', 'logout', 'login_failed', 'security', 'blocked', 'sensitive_view', 'export', 'download', 'print']);

/** The parts of a record the rule looks at. */
export interface RecordFacts {
  action: string;
  source?: string;
}

/**
 * Is this record kept whatever the time? Sign-ins and sign-outs, refused attempts, views of salary, bank or payslip data,
 * exports and downloads (these are also everything the alert rules look at), security changes, and records that come from a
 * connected sales tool (their time is not the person's working time).
 */
export function keepsOffTheClock(record: RecordFacts): boolean {
  if (record.source !== undefined && record.source !== 'aceva') return true;
  return ALWAYS_RECORDED_ACTIONS.has(record.action as ActivityActionName);
}
