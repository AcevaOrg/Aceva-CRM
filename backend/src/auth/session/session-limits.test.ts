import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, IDLE_LOGOUT_TOLERANCE_MS, MAX_SESSION_MS, idleLimitMs, idleLogoutIsGenuine, lastNightlySignOutAtOrBefore,
  newSessionAbsoluteEnd, nextNightlySignOut, nightlySignOutDue, sessionEndReason, sessionHardEnd,
} from './session-limits';
import { sessionCookieOptions } from './session-cookie';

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

describe('a new sign-in stores exactly 12 hours (attendance plan D2)', () => {
  it('whatever the time of day: the 2:00 AM no longer shortens the stored end', () => {
    for (const at of [pk('2026-12-10', '09:00'), pk('2026-12-10', '19:30'), pk('2026-12-11', '01:00'), pk('2026-12-11', '03:00')]) {
      expect(newSessionAbsoluteEnd(at)).toBe(at + MAX_SESSION_MS);
    }
  });

  it('the latest 2:00 AM at or before a moment', () => {
    expect(lastNightlySignOutAtOrBefore(pk('2026-12-11', '02:00'))).toBe(pk('2026-12-11', '02:00'));
    expect(lastNightlySignOutAtOrBefore(pk('2026-12-11', '01:59'))).toBe(pk('2026-12-10', '02:00'));
    expect(lastNightlySignOutAtOrBefore(pk('2026-12-11', '14:00'))).toBe(pk('2026-12-11', '02:00'));
    // signed in before it <=> the 2:00 AM sign-out has come (what the sweeper's query relies on)
    for (const created of [pk('2026-12-10', '19:30'), pk('2026-12-11', '01:59'), pk('2026-12-11', '02:00'), pk('2026-12-11', '02:30')]) {
      for (const now of [pk('2026-12-11', '01:59'), pk('2026-12-11', '02:00'), pk('2026-12-11', '03:00'), pk('2026-12-12', '02:00')]) {
        if (now < created) continue;
        expect(created < lastNightlySignOutAtOrBefore(now), `${created} ${now}`).toBe(now >= nextNightlySignOut(created));
      }
    }
  });
});

describe('the 2:00 AM sign-out applies only to a person who is not checked in', () => {
  const evening = pk('2026-12-10', '19:30');
  it('not checked in: due from the first 2:00 AM after sign-in', () => {
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '01:59'), createdAtMs: evening, onTheClock: false })).toBe(false);
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '02:00'), createdAtMs: evening, onTheClock: false })).toBe(true);
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '03:00'), createdAtMs: evening, onTheClock: false })).toBe(true);
  });

  it('checked in: never due', () => {
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '02:00'), createdAtMs: evening, onTheClock: true })).toBe(false);
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '07:00'), createdAtMs: evening, onTheClock: true })).toBe(false);
  });

  it('a sign-in at or after 2:00 AM is not due that same night', () => {
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '03:00'), createdAtMs: pk('2026-12-11', '02:00'), onTheClock: false })).toBe(false);
    expect(nightlySignOutDue({ nowMs: pk('2026-12-11', '14:00'), createdAtMs: pk('2026-12-11', '02:30'), onTheClock: false })).toBe(false);
  });
});

describe('why a session ends', () => {
  const created = pk('2026-12-10', '19:30');
  const base = { createdAtMs: created, absoluteExpiresAtMs: newSessionAbsoluteEnd(created), idleLimitMs: IDLE_LIMIT_MS };
  const at = (now: number, extra: { lastActiveAtMs?: number; onTheClock?: boolean; absoluteExpiresAtMs?: number; idleLimitMs?: number } = {}) =>
    sessionEndReason({ ...base, nowMs: now, lastActiveAtMs: now, onTheClock: false, ...extra });

  it('a checked-in person keeps working past 2:00 AM until the 12 hours are up', () => {
    expect(at(pk('2026-12-11', '02:00'), { onTheClock: true })).toBeNull();
    expect(at(pk('2026-12-11', '07:29'), { onTheClock: true })).toBeNull();
    expect(at(pk('2026-12-11', '07:30'), { onTheClock: true })).toBe('max_duration');
  });

  it('a person not checked in ends at 2:00 AM with the same reason as before', () => {
    expect(at(pk('2026-12-11', '01:59'))).toBeNull();
    expect(at(pk('2026-12-11', '02:00'))).toBe('max_duration');
  });

  it('the idle limits still apply when checked in: 30 minutes, or 10 on a finance screen', () => {
    const now = pk('2026-12-11', '03:00');
    expect(at(now, { onTheClock: true, lastActiveAtMs: now - 30 * MINUTE })).toBeNull(); // exactly the limit
    expect(at(now, { onTheClock: true, lastActiveAtMs: now - 30 * MINUTE - 1 })).toBe('idle_timeout');
    expect(at(now, { onTheClock: true, lastActiveAtMs: now - 11 * MINUTE, idleLimitMs: FINANCE_IDLE_LIMIT_MS })).toBe('idle_timeout');
  });

  it('a session stored before the change keeps its stored 2:00 AM end, even when checked in', () => {
    expect(at(pk('2026-12-11', '02:00'), { onTheClock: true, absoluteExpiresAtMs: sessionHardEnd(created) })).toBe('max_duration');
  });

  it('a stored end later than 12 hours (refused by the database for new rows) is never honoured', () => {
    expect(at(created + MAX_SESSION_MS, { onTheClock: true, absoluteExpiresAtMs: created + 20 * 3_600_000 })).toBe('max_duration');
  });

  it('the 12-hour limit wins over idleness (the same order as before)', () => {
    const now = created + MAX_SESSION_MS;
    expect(at(now, { onTheClock: true, lastActiveAtMs: now - 60 * MINUTE })).toBe('max_duration');
  });
});

describe('the remember-me cookie', () => {
  const env = { NODE_ENV: 'test' } as never;
  it('lives until the absolute end, and never longer than 12 hours', () => {
    const now = pk('2026-12-10', '19:30');
    expect(sessionCookieOptions(env, true, newSessionAbsoluteEnd(now), now).maxAge).toBe(MAX_SESSION_MS);
    expect(sessionCookieOptions(env, true, now + 3_600_000, now).maxAge).toBe(3_600_000);
    expect(sessionCookieOptions(env, true, now + 20 * 3_600_000, now).maxAge).toBe(MAX_SESSION_MS);
    expect(sessionCookieOptions(env, true, now - 1, now).maxAge).toBe(0);
    expect(sessionCookieOptions(env, false, newSessionAbsoluteEnd(now), now).maxAge).toBeUndefined();
  });
});

/** The browser's own timer: which screens use the 10-minute limit (frontend/src/hooks/use-session-timers.ts). */
describe('the browser idle limit uses 10 minutes on the finance screens, and on Home while it shows the finance cards', () => {
  const text = readFileSync(resolve(process.cwd(), '../frontend/src/hooks/use-session-timers.ts'), 'utf8');
  type Pure = {
    isFinanceRoute: (pathname: string) => boolean;
    usesFinanceIdleLimit: (pathname: string, home: { financeCardsLive: boolean; seesInsights: boolean }) => boolean;
  };
  /** The file compiled in memory; its imports (React, the router, the session) are never called by the two pure functions. */
  const hook = ((): Pure => {
    const { outputText } = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const module = { exports: {} as Record<string, unknown> };
    new Function('module', 'exports', 'require', outputText)(module, module.exports, () => ({}));
    return module.exports as unknown as Pure;
  })();
  const shown = { financeCardsLive: true, seesInsights: true };

  it('Home counts as a finance screen only when the cards are live AND the viewer may see them', () => {
    expect(hook.usesFinanceIdleLimit('/', shown)).toBe(true);
    expect(hook.usesFinanceIdleLimit('/', { ...shown, financeCardsLive: false })).toBe(false); // demo figures, or no Module 11
    expect(hook.usesFinanceIdleLimit('/', { ...shown, seesInsights: false })).toBe(false); // no finance card for this person
  });

  it('the finance routes keep the limit whatever Home shows, and other screens never get it', () => {
    for (const path of ['/finance', '/finance/insights', '/payroll', '/payroll/runs/PR-1', '/billing']) {
      expect(hook.usesFinanceIdleLimit(path, { financeCardsLive: false, seesInsights: false }), path).toBe(true);
    }
    for (const path of ['/tasks', '/people', '/audit', '/financeX', '/approvals']) expect(hook.usesFinanceIdleLimit(path, shown), path).toBe(false);
  });

  it('the timer asks it with Module 11 being live and the viewer holding insights.view, and sends that answer with the idle sign-out', () => {
    expect(text).toMatch(/const seesInsights = useCan\("insights\.view"\);/);
    expect(text).toMatch(/const onFinanceScreen = usesFinanceIdleLimit\(pathname, \{ financeCardsLive: HOME_FINANCE_LIVE, seesInsights \}\);/);
    expect(text).toMatch(/const limitMin = onFinanceScreen \? 10 : 30;/);
    expect(text).toMatch(/signOutIdle\(onFinanceScreen\)/);
  });
});
