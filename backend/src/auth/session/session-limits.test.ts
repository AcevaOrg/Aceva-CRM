import { describe, expect, it } from 'vitest';
import {
  FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, IDLE_LOGOUT_TOLERANCE_MS, MAX_SESSION_MS, idleLimitMs, idleLogoutIsGenuine, nextNightlySignOut, sessionHardEnd,
} from './session-limits';

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 10, 14, 10, 0, 0);
const idleFor = (ms: number, financeScreen: boolean) => idleLogoutIsGenuine({ nowMs: NOW, lastActiveAtMs: NOW - ms, financeScreen });

describe('session limits', () => {
  it('are 30 minutes normally and 10 on a finance screen', () => {
    expect(idleLimitMs(false)).toBe(IDLE_LIMIT_MS);
    expect(idleLimitMs(true)).toBe(FINANCE_IDLE_LIMIT_MS);
    expect(IDLE_LIMIT_MS).toBe(30 * MINUTE);
    expect(FINANCE_IDLE_LIMIT_MS).toBe(10 * MINUTE);
  });

  it('the tolerance covers a heartbeat that reports use up to a minute after the last key press, plus the 5-second countdown', () => {
    expect(IDLE_LOGOUT_TOLERANCE_MS).toBeGreaterThanOrEqual(MINUTE + 5_000);
  });
});

describe('an idle logout claimed by the browser', () => {
  it('is believed once the session was idle for the limit (30 minutes) less the tolerance', () => {
    expect(idleFor(30 * MINUTE, false)).toBe(true);
    expect(idleFor(29 * MINUTE + 33_000, false)).toBe(true); // a heartbeat 27 seconds after the last key press, then the 30-minute countdown
    expect(idleFor(28 * MINUTE, false)).toBe(true); // exactly the limit less the tolerance
    expect(idleFor(28 * MINUTE - 1, false)).toBe(false);
  });

  it('uses 10 minutes on a finance screen', () => {
    expect(idleFor(10 * MINUTE, true)).toBe(true);
    expect(idleFor(8 * MINUTE, true)).toBe(true);
    expect(idleFor(8 * MINUTE - 1, true)).toBe(false);
    expect(idleFor(8 * MINUTE, false)).toBe(false); // the same 8 minutes is far too early on a normal screen
  });

  it('is refused when the person was active moments ago', () => {
    expect(idleFor(0, false)).toBe(false);
    expect(idleFor(MINUTE, false)).toBe(false);
    expect(idleFor(5 * MINUTE, true)).toBe(false);
  });

  it('is refused for a last-active time in the future', () => {
    expect(idleLogoutIsGenuine({ nowMs: NOW, lastActiveAtMs: NOW + 5 * MINUTE, financeScreen: false })).toBe(false);
  });
});

/** A Pakistan wall-clock time (UTC+5) as a UTC instant. */
const pk = (day: string, time: string) => new Date(`${day}T${time}:00.000+05:00`).getTime();

describe('the nightly 2:00 AM sign-out (Pakistan time)', () => {
  it('is the next 2:00 AM after the sign-in', () => {
    expect(nextNightlySignOut(pk('2026-12-10', '19:30'))).toBe(pk('2026-12-11', '02:00'));
    expect(nextNightlySignOut(pk('2026-12-11', '00:15'))).toBe(pk('2026-12-11', '02:00'));
    expect(nextNightlySignOut(pk('2026-12-11', '01:59'))).toBe(pk('2026-12-11', '02:00'));
  });

  it('a sign-in at or after 2:00 AM runs to the next night', () => {
    expect(nextNightlySignOut(pk('2026-12-11', '02:00'))).toBe(pk('2026-12-12', '02:00'));
    expect(nextNightlySignOut(pk('2026-12-11', '02:01'))).toBe(pk('2026-12-12', '02:00'));
    expect(nextNightlySignOut(pk('2026-12-31', '23:00'))).toBe(pk('2027-01-01', '02:00'));
  });

  it('ends an evening session at 2:00 AM, before its 12 hours are up', () => {
    expect(sessionHardEnd(pk('2026-12-10', '19:30'))).toBe(pk('2026-12-11', '02:00'));
    expect(sessionHardEnd(pk('2026-12-11', '01:00'))).toBe(pk('2026-12-11', '02:00'));
  });

  it('keeps the 12-hour limit when 2:00 AM is further away', () => {
    expect(sessionHardEnd(pk('2026-12-10', '09:00'))).toBe(pk('2026-12-10', '09:00') + MAX_SESSION_MS);
    expect(sessionHardEnd(pk('2026-12-10', '14:00'))).toBe(pk('2026-12-11', '02:00')); // exactly 12 hours: both agree
    expect(sessionHardEnd(pk('2026-12-11', '03:00'))).toBe(pk('2026-12-11', '15:00'));
  });
});
