/** The fixed session limits (plan section 6). Pure values and rules: no Nest, no database. */
import { COMPANY_DAY_CHANGES_AT_HOUR, PAKISTAN_UTC_OFFSET_MS } from '@aceva/contracts';

export const IDLE_LIMIT_MS = 30 * 60_000; // normal screens
export const FINANCE_IDLE_LIMIT_MS = 10 * 60_000; // finance screens
export const MAX_SESSION_MS = 12 * 3_600_000; // in any case

/**
 * A person who is NOT checked in is signed out at 2:00 AM Pakistan time, when the company's day changes (working hours 7 PM to
 * 2 AM), so a session nobody closed never runs overnight. The web app starts a new day in the chat at the same hour.
 * A person with an open attendance session (the session is "on the clock") keeps working past 2:00 AM: only the 12-hour
 * limit and the idle limits end their session (attendance plan D2, section 7.7).
 */
export const NIGHTLY_SIGN_OUT_HOUR_PK = COMPANY_DAY_CHANGES_AT_HOUR;
const PK_OFFSET_MS = PAKISTAN_UTC_OFFSET_MS;
const DAY_MS = 86_400_000;

/** The first 2:00 AM Pakistan time strictly after `nowMs` (a sign-in at exactly 2:00 AM gets the next night's). */
export function nextNightlySignOut(nowMs: number): number {
  const pkNow = nowMs + PK_OFFSET_MS;
  let cutoff = Math.floor(pkNow / DAY_MS) * DAY_MS + NIGHTLY_SIGN_OUT_HOUR_PK * 3_600_000;
  if (cutoff <= pkNow) cutoff += DAY_MS;
  return cutoff - PK_OFFSET_MS;
}

/**
 * The most recent 2:00 AM Pakistan time at or before `nowMs`. A session signed in before it has had its nightly sign-out
 * moment (nextNightlySignOut(createdAt) <= now exactly when createdAt < this), which is how the sweeper finds them.
 */
export function lastNightlySignOutAtOrBefore(nowMs: number): number {
  return nextNightlySignOut(nowMs) - DAY_MS;
}

/**
 * The end stored by sign-ins BEFORE the attendance change: after 12 hours, or at the next 2:00 AM if that is sooner.
 * Sessions stored that way keep that end (their stored absoluteExpiresAt is the 2:00 AM), whatever the attendance says.
 */
export function sessionHardEnd(createdAtMs: number): number {
  return Math.min(createdAtMs + MAX_SESSION_MS, nextNightlySignOut(createdAtMs));
}

/** The end a NEW sign-in stores (absoluteExpiresAt): exactly 12 hours later. The database refuses anything later. */
export function newSessionAbsoluteEnd(createdAtMs: number): number {
  return createdAtMs + MAX_SESSION_MS;
}

/** The 12-hour limit (or an earlier stored end) has been reached. Never later than 12 hours after sign-in. */
export function hardLimitReached(input: { nowMs: number; createdAtMs: number; absoluteExpiresAtMs: number }): boolean {
  return input.nowMs >= Math.min(input.absoluteExpiresAtMs, input.createdAtMs + MAX_SESSION_MS);
}

/** The 2:00 AM sign-out applies: the first 2:00 AM after sign-in has come, and the person is not checked in. */
export function nightlySignOutDue(input: { nowMs: number; createdAtMs: number; onTheClock: boolean }): boolean {
  return !input.onTheClock && input.nowMs >= nextNightlySignOut(input.createdAtMs);
}

/**
 * Why a session must end now, or null while it may go on. In this order: the 12-hour limit (or a stored earlier end) or the
 * 2:00 AM sign-out of a person not checked in ('max_duration', as the 2:00 AM end always was), then more idle time than the
 * limit ('idle_timeout'). Exactly at the idle limit the session still lives.
 */
export function sessionEndReason(input: {
  nowMs: number;
  createdAtMs: number;
  absoluteExpiresAtMs: number;
  lastActiveAtMs: number;
  idleLimitMs: number;
  onTheClock: boolean;
}): 'max_duration' | 'idle_timeout' | null {
  if (hardLimitReached(input) || nightlySignOutDue(input)) return 'max_duration';
  if (input.nowMs - input.lastActiveAtMs > input.idleLimitMs) return 'idle_timeout';
  return null;
}

/**
 * The browser counts idle time from the last mouse or key press; the server from the last request that counted as
 * activity. A "still here" heartbeat that reports use can move the server's time up to a minute past the last press,
 * and the browser checks its countdown every 5 seconds. So when the browser says "I logged out for being idle", the
 * server believes it if the session was idle for at least the limit minus this much.
 */
export const IDLE_LOGOUT_TOLERANCE_MS = 2 * 60_000;

export function idleLimitMs(financeScreen: boolean): number {
  return financeScreen ? FINANCE_IDLE_LIMIT_MS : IDLE_LIMIT_MS;
}

/**
 * Is the browser's "I logged out because I was idle" believable? True when the session was idle for at least the limit
 * (10 minutes on a finance screen, 30 otherwise) minus the tolerance. A person who clicks log out a minute after their
 * last click, with a script that says "idle", is recorded as a normal clicked logout.
 */
export function idleLogoutIsGenuine(input: { nowMs: number; lastActiveAtMs: number; financeScreen: boolean }): boolean {
  return input.nowMs - input.lastActiveAtMs >= idleLimitMs(input.financeScreen) - IDLE_LOGOUT_TOLERANCE_MS;
}
