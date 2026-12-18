/**
 * Pure Module 7 rules (plan section 11). No database, so they are unit-tested directly (attendance-rules.test.ts).
 * All days are Pakistan days ('YYYY-MM-DD'); minutes are minutes after midnight in Pakistan.
 */
import { ATTENDANCE_DAY_CHANGES_AT_MINUTE, PAKISTAN_UTC_OFFSET_MS, type CheckInWindow } from '@aceva/contracts';

export const MINUTES_PER_DAY = 1440;
const DAY_MS = 86_400_000;

export interface ScheduleRule {
  startMinute: number;
  /**
   * Minutes after the midnight of the day the shift STARTS. More than 1440 means the shift runs past midnight and ends the next
   * morning: 7 PM to 2 AM is 1140 to 1560. A shift belongs to the day it starts (a 1 AM check-in is last night's shift).
   */
  endMinute: number;
  graceMinutes: number;
  workingWeekdays: number[];
  officeOnlyCheckIn: boolean;
}

/**
 * Minutes late for a check-in at `minuteOfDay`: 0 up to and including start + grace (so 09:15 with a 09:00 start and 15 minutes
 * grace is on time), then the minutes after start + grace. A check-in on a day that is not a working day is never late.
 */
export function lateMinutesFor(minuteOfDay: number, schedule: Pick<ScheduleRule, 'startMinute' | 'graceMinutes'>, workingDay: boolean): number {
  if (!workingDay) return 0;
  const limit = schedule.startMinute + schedule.graceMinutes;
  return minuteOfDay > limit ? minuteOfDay - limit : 0;
}

/** Does the shift run past midnight (it ends on the morning after the day it starts)? */
export function isOvernight(schedule: Pick<ScheduleRule, 'endMinute'>): boolean {
  return schedule.endMinute > MINUTES_PER_DAY;
}

/**
 * Check-in is possible only inside working hours: on a working day, from the start up to (not including) the end.
 * A shift that runs past midnight is open from its start to midnight here; its part after midnight is handled by shiftNow().
 * For example 7 PM to 2 AM on a working day: open from 7 PM until midnight here.
 * With no schedule there are no working hours to hold anyone to (a new installation has none until the Director adds one),
 * so it stays open. Check-out is never limited by this.
 */
export function checkInWindowAt(minuteOfDay: number, schedule: Pick<ScheduleRule, 'startMinute' | 'endMinute'> | null, workingDay: boolean): CheckInWindow {
  if (!schedule) return 'open';
  if (!workingDay) return 'day_off';
  if (minuteOfDay < schedule.startMinute) return 'before_hours';
  return minuteOfDay < Math.min(schedule.endMinute, MINUTES_PER_DAY) ? 'open' : 'after_hours';
}

export interface ShiftDay {
  schedule: Pick<ScheduleRule, 'startMinute' | 'endMinute'> | null;
  working: boolean;
}

/**
 * Which shift a moment belongs to, and whether check-in is open. Normally the moment belongs to today's shift. But the part of
 * yesterday's overnight shift that falls after midnight (7 PM to 2 AM: midnight to 2 AM) belongs to YESTERDAY, which is why a
 * person checking in at 1 AM is checking in for last night. That tail needs yesterday to be a working day; it does not matter
 * whether today is one. Between the end of the tail and today's start, check-in is 'before_hours' (it opens again at the start).
 */
export function shiftNow(minuteOfDay: number, today: ShiftDay, yesterday: ShiftDay): { dayOffset: 0 | -1; window: CheckInWindow } {
  const y = yesterday.schedule;
  if (y && yesterday.working && isOvernight(y) && minuteOfDay < y.endMinute - MINUTES_PER_DAY) return { dayOffset: -1, window: 'open' };
  return { dayOffset: 0, window: checkInWindowAt(minuteOfDay, today.schedule, today.working) };
}

/**
 * A clock time typed for a shift's day, as minutes after the midnight of the day the shift STARTS. On an overnight shift a time
 * before the start is in the morning after (1:30 AM is 1530 on a 7 PM shift); on any other shift it stays as it is.
 */
export function minuteOnShift(clockMinute: number, schedule: Pick<ScheduleRule, 'startMinute' | 'endMinute'> | null): number {
  return schedule && isOvernight(schedule) && clockMinute < schedule.startMinute ? clockMinute + MINUTES_PER_DAY : clockMinute;
}

/** 'HH:MM' for minutes after midnight; past midnight it wraps (1560 is '02:00', the morning after). */
export function clockOf(minute: number): string {
  const m = ((Math.round(minute) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Minutes after midnight for 'HH:MM'. */
export function minuteOf(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return h * 60 + m;
}

/** An IPv4 address as a 32-bit unsigned number, or null when the text is not an IPv4 address ('::ffff:' prefixes are accepted). */
export function ipv4ToNumber(ip: string | null | undefined): number | null {
  if (!ip) return null;
  const text = ip.trim().replace(/^::ffff:/i, '');
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

/** Is `ip` inside `cidr`? `cidr` is a single IPv4 address (exact match) or an IPv4 range like 203.0.113.0/24. */
export function ipInCidr(ip: string | null | undefined, cidr: string): boolean {
  const address = ipv4ToNumber(ip);
  if (address === null) return false;
  const [base, bitsText] = cidr.trim().split('/');
  const network = ipv4ToNumber(base);
  if (network === null) return false;
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const size = 2 ** (32 - bits);
  return Math.floor(address / size) === Math.floor(network / size);
}

/**
 * Office-only check-in (plan section 11, "management decides"): only when the schedule switches it on AND the person's office has
 * networks configured; an office without networks (for example Remote) is not restricted.
 */
export function checkInAllowedFrom(ip: string | null | undefined, officeOnly: boolean, officeNetworks: string[]): boolean {
  if (!officeOnly || officeNetworks.length === 0) return true;
  return officeNetworks.some((cidr) => ipInCidr(ip, cidr));
}

/** Leave days for a range: working days counted, a half day is 0.5 (single working day only). */
export function leaveDaysFor(workingDayCount: number, halfDay: boolean): number {
  if (halfDay) return workingDayCount === 1 ? 0.5 : 0;
  return workingDayCount;
}

/** Calendar-year leave year (development default, docs/M7-M9-DECISIONS.md). */
export function leaveYearOf(day: string): number {
  return Number(day.slice(0, 4));
}

/** Average of clock minutes, as 'HH:MM' (null for none). */
export function averageClock(minutes: number[]): string | null {
  if (!minutes.length) return null;
  return clockOf(minutes.reduce((a, b) => a + b, 0) / minutes.length);
}

// ------------------------------------------------------------------ attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md)

/**
 * Where work day D starts on its own calendar date, in minutes after midnight: 12:00 noon (decision D1), or earlier when the
 * schedule in force on D starts before noon. Only an OLD schedule can (Settings refuses a new one that starts before noon), for
 * example the 9 AM to 6 PM one: there the work day starts at 9:00, so a 9:15 check-in stays on its own day. No schedule: noon.
 */
export function workDayBoundary(scheduleStartMinute: number | null | undefined): number {
  return scheduleStartMinute === null || scheduleStartMinute === undefined ? ATTENDANCE_DAY_CHANGES_AT_MINUTE : Math.min(ATTENDANCE_DAY_CHANGES_AT_MINUTE, scheduleStartMinute);
}

/** For each calendar day, where its work day starts (see workDayBoundary). Leaving it out means noon every day. */
export type WorkDayBoundaryOf = (calendarDay: string) => number;
const NOON_EVERY_DAY: WorkDayBoundaryOf = () => ATTENDANCE_DAY_CHANGES_AT_MINUTE;

/**
 * THE attendance work day of a moment ('YYYY-MM-DD'). With noon boundaries (the live 7 PM schedule and every new one) it is
 * attendanceWorkDayOf from the contracts: 12:00 PM on D to 11:59 AM on D+1 is work day D, so 3 PM, 9 PM and 2:10 AM are one
 * evening. A calendar day whose schedule starts before noon starts its work day at that start instead (workDayBoundary).
 * Every place that decides which work day a moment belongs to calls this one function.
 */
export function workDayOf(instant: Date | number, boundaryOf: WorkDayBoundaryOf = NOON_EVERY_DAY): string {
  const ms = typeof instant === 'number' ? instant : instant.getTime();
  const local = new Date(ms + PAKISTAN_UTC_OFFSET_MS);
  const calendarDay = local.toISOString().slice(0, 10);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (minute >= boundaryOf(calendarDay)) return calendarDay;
  return new Date(Date.parse(`${calendarDay}T00:00:00.000Z`) - DAY_MS).toISOString().slice(0, 10);
}

/** When work day `day` starts, as an instant (it ends where the next work day starts). */
export function workDayStart(day: string, boundaryOf: WorkDayBoundaryOf = NOON_EVERY_DAY): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + boundaryOf(day) * 60_000 - PAKISTAN_UTC_OFFSET_MS);
}

/** The default regular minutes of a day (7 hours) when there is no schedule, or for a day stored before the setting existed. */
export const DEFAULT_REGULAR_MINUTES = 420;

/**
 * A day's worked minutes split at the threshold: regular = min(worked, threshold), additional = the rest. Information only.
 * Regular + additional always equals worked.
 */
export function splitHours(workedMinutes: number, thresholdMinutes: number = DEFAULT_REGULAR_MINUTES): { regularMinutes: number; additionalMinutes: number } {
  const worked = Math.max(0, Math.floor(workedMinutes));
  const regularMinutes = Math.min(worked, Math.max(0, thresholdMinutes));
  return { regularMinutes, additionalMinutes: worked - regularMinutes };
}

/** Attendance closes after MORE than this long without activity (30:00 is still open, 30:01 closes). */
export const IDLE_CHECKOUT_MS = 30 * 60_000;

/**
 * When an open session should be closed for inactivity, or null when it should stay open. The close time is the last activity,
 * never "now" and never before the check-in. With no activity after the check-in at all (or none known), it is the check-in time
 * (0 minutes). The 30 minutes are counted from that same moment, so a session is never closed within 30 minutes of its check-in.
 */
export function idleCloseAt(input: { nowMs: number; checkInMs: number; lastActivityMs: number | null }): number | null {
  const from = input.lastActivityMs === null ? input.checkInMs : Math.max(input.lastActivityMs, input.checkInMs);
  return input.nowMs - from > IDLE_CHECKOUT_MS ? from : null;
}
