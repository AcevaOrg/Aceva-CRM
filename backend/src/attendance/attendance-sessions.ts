/**
 * Pure rules of attendance work sessions (docs/PLAN-ATTENDANCE-SESSIONS.md 7.2 to 7.4). No database: unit-tested directly
 * (attendance-sessions.test.ts). A session is one check-in to check-out of a work day; the day header (attendance_records) holds
 * the totals that headerFrom() works out from the day's sessions, written in the same transaction as every session change.
 */
import { DEFAULT_REGULAR_MINUTES, splitHours } from './attendance-rules';

/** The parts of a session the rules look at (the Prisma row has them under the same names). */
export interface SessionTimes {
  checkInAt: Date | null;
  checkOutAt: Date | null;
  correctedCheckInAt: Date | null;
  correctedCheckOutAt: Date | null;
  /** 'legacy_unclosed': an old day that was never closed. It counts 0 minutes and is never "open". */
  state?: 'active' | 'legacy_unclosed' | string;
  /** 'idle' when the 30-minute inactivity rule closed it. */
  closeReason?: string | null;
}

export interface DayHeader {
  firstInAt: Date | null;
  lastOutAt: Date | null;
  openSession: boolean;
  workedMinutes: number;
  regularMinutes: number;
  additionalMinutes: number;
  autoCheckoutCount: number;
}

const MINUTE_MS = 60_000;

/** The check-in that counts: the corrected one when a correction was approved, else the original. */
export function effectiveIn(s: SessionTimes): Date | null {
  return s.correctedCheckInAt ?? s.checkInAt;
}

/** The check-out that counts: the corrected one when a correction was approved, else the original. */
export function effectiveOut(s: SessionTimes): Date | null {
  return s.correctedCheckOutAt ?? s.checkOutAt;
}

const isLegacyUnclosed = (s: SessionTimes) => s.state === 'legacy_unclosed';

/** Still running: checked in, not checked out, and not an old unclosed day. */
export function isOpen(s: SessionTimes): boolean {
  return !isLegacyUnclosed(s) && effectiveIn(s) !== null && effectiveOut(s) === null;
}

/** Milliseconds of a closed session (0 while open, for an old unclosed day, or with no check-in). */
function sessionMs(s: SessionTimes): number {
  if (isLegacyUnclosed(s)) return 0;
  const from = effectiveIn(s);
  const to = effectiveOut(s);
  if (!from || !to) return 0;
  return Math.max(0, to.getTime() - from.getTime());
}

/** Whole minutes of a closed session (rounded down), or null while it is open or never closed. */
export function sessionMinutes(s: SessionTimes): number | null {
  if (isLegacyUnclosed(s) || !effectiveIn(s) || !effectiveOut(s)) return null;
  return Math.floor(sessionMs(s) / MINUTE_MS);
}

/**
 * The day header from the day's sessions. Hours count CLOSED sessions only: their milliseconds are added first and rounded down
 * once, so 7 h 0 m 59 s is 420 minutes. `lastOutAt` is null while a session is open. `thresholdMinutes` is the regular-minutes
 * threshold fixed for the day at its first session (null: 420).
 */
export function headerFrom(sessions: readonly SessionTimes[], thresholdMinutes: number | null = DEFAULT_REGULAR_MINUTES): DayHeader {
  let firstInAt: Date | null = null;
  let lastOutAt: Date | null = null;
  let openSession = false;
  let totalMs = 0;
  let autoCheckoutCount = 0;
  for (const s of sessions) {
    const from = effectiveIn(s);
    const to = effectiveOut(s);
    if (from && (!firstInAt || from < firstInAt)) firstInAt = from;
    if (to && !isLegacyUnclosed(s) && (!lastOutAt || to > lastOutAt)) lastOutAt = to;
    if (isOpen(s)) openSession = true;
    if (s.closeReason === 'idle') autoCheckoutCount++;
    totalMs += sessionMs(s);
  }
  const workedMinutes = Math.floor(totalMs / MINUTE_MS);
  const { regularMinutes, additionalMinutes } = splitHours(workedMinutes, thresholdMinutes ?? DEFAULT_REGULAR_MINUTES);
  return { firstInAt, lastOutAt: openSession ? null : lastOutAt, openSession, workedMinutes, regularMinutes, additionalMinutes, autoCheckoutCount };
}

/** A time range; `to` null runs on for ever (an open session). Half-open: [from, to). */
export interface TimeRange {
  from: Date;
  to: Date | null;
}

/** The effective range of a session, or null when it takes no time slot (no check-in, or an old unclosed day). */
export function rangeOf(s: SessionTimes): TimeRange | null {
  if (isLegacyUnclosed(s)) return null;
  const from = effectiveIn(s);
  return from ? { from, to: effectiveOut(s) } : null;
}

/**
 * Do two sessions (or ranges) overlap? Half-open ranges, so back-to-back (one's check-out = the next check-in) does not; an open
 * session runs on for ever. Old unclosed days and sessions without a check-in never overlap anything (the database rule is the same).
 */
export function overlaps(a: SessionTimes | TimeRange, b: SessionTimes | TimeRange): boolean {
  const ra = 'from' in a ? a : rangeOf(a);
  const rb = 'from' in b ? b : rangeOf(b);
  if (!ra || !rb) return false;
  const aEnd = ra.to ? ra.to.getTime() : Number.POSITIVE_INFINITY;
  const bEnd = rb.to ? rb.to.getTime() : Number.POSITIVE_INFINITY;
  return ra.from.getTime() < bEnd && rb.from.getTime() < aEnd;
}

/** At most this many sessions per person per work day, live and added by corrections together (security M1). */
export const MAX_SESSIONS_PER_DAY = 30;
/** A new check-in must come at least this long after the day's last check-out (security M1: no check-in/out loops). */
export const MIN_CHECK_IN_GAP_MS = 30_000;

/** Why one more session cannot be added to a work day, or null when it can (the cap only; corrections use this). */
export function addSessionRefusal(daySessions: readonly SessionTimes[]): 'too_many_sessions' | null {
  return daySessions.length >= MAX_SESSIONS_PER_DAY ? 'too_many_sessions' : null;
}

/**
 * Why a check-in at `nowMs` is refused by the session limits, or null when it is allowed: the day already has 30 sessions
 * (`too_many_sessions`), or the day's last check-out (original or corrected) was less than 30 seconds ago (`too_soon_after_check_out`).
 */
export function checkInRefusal(daySessions: readonly SessionTimes[], nowMs: number): 'too_many_sessions' | 'too_soon_after_check_out' | null {
  const cap = addSessionRefusal(daySessions);
  if (cap) return cap;
  let lastOutMs: number | null = null;
  for (const s of daySessions) {
    const out = effectiveOut(s);
    if (out && (lastOutMs === null || out.getTime() > lastOutMs)) lastOutMs = out.getTime();
  }
  return lastOutMs !== null && nowMs - lastOutMs < MIN_CHECK_IN_GAP_MS ? 'too_soon_after_check_out' : null;
}
