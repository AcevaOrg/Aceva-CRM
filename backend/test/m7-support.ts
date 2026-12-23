import type { Client, TestApp } from './helpers/app';
import { pkDate as pkDateOf, pkInstant } from '../src/common/pakistan-time';
import { lastNightlySignOutAtOrBefore } from '../src/auth/session/session-limits';

/**
 * Module 7 tests move the clock forward through days (check-in at 09:15, the missed check-out job at 18:00, the next day...).
 * Sessions end after 30 idle minutes, and a 2FA code can never be used for an older time step, so the clock only ever moves
 * FORWARD in these files, and a person is signed in again whenever their session would have timed out.
 *
 * The nightly 2:00 AM sign-out (docs/PLAN-ATTENDANCE-SESSIONS.md 7.7, D2) ends a web session signed in before that 2:00 AM unless the
 * person is checked in; a person who checks out after 2:00 AM is signed out at their next request. A browser learns it from a 401
 * and signs in again, and so does this helper: once a 2:00 AM has passed since a client signed in, the client is asked one harmless
 * question (`/auth/me`) first and is replaced by a fresh sign-in only if the server says it is signed out. A client that is still
 * checked in keeps working past 2:00 AM and is reused, which is the rule under test.
 */
export function m7Personas(t: TestApp) {
  const cache = new Map<string, { client: Client; last: number; created: number }>();
  return async function as(empId: string): Promise<Client> {
    const now = t.clock.now().getTime();
    const known = cache.get(empId);
    if (known && now >= known.last && now - known.last < 20 * 60_000 && now - known.created < 11 * 3600_000) {
      const nightlySignOutPassed = known.created < lastNightlySignOutAtOrBefore(now);
      if (!nightlySignOutPassed || (await known.client.get(`${API}/auth/me`)).status === 200) {
        known.last = now;
        return known.client;
      }
    }
    // `created` is read before the sign-in: a 2FA sign-in may nudge the clock forward, and an early value only means one more check.
    const created = t.clock.now().getTime();
    const client = await t.signIn(empId);
    cache.set(empId, { client, last: t.clock.now().getTime(), created });
    return client;
  };
}

/** Moves the fake clock to a Pakistan day and time ('HH:MM'). Refuses to go back in time (see above). */
export function pkAt(t: TestApp, day: string, clock: string, seconds = 0): Date {
  const [h, m] = clock.split(':').map(Number);
  const instant = new Date(pkInstant(day, h * 60 + m).getTime() + seconds * 1000);
  const now = t.clock.now().getTime();
  if (instant.getTime() < now - 120_000) throw new Error(`The clock may only move forward in M7 tests (asked for ${day} ${clock})`);
  // A sign-in with 2FA may have nudged the clock up to 30 seconds ahead: never step back (a used 2FA step cannot be reused).
  if (instant.getTime() > now) t.clock.set(instant);
  return t.clock.now();
}

export const API = '/api/v1';

/**
 * Moves the fake clock forward to a Pakistan day and time ('HH:MM') in steps of at most 15 minutes; at each step every person in
 * `empIds` reads their attendance month (an ordinary request, so it counts as activity). Since attendance sessions
 * (docs/PLAN-ATTENDANCE-SESSIONS.md 7.6), more than 30 minutes without any activity checks a person out automatically at their last
 * activity, so a test that keeps someone checked in through the day lets them work meanwhile.
 */
export async function workUntil(t: TestApp, as: (empId: string) => Promise<Client>, empIds: string[], day: string, clock: string): Promise<Date> {
  const [h, m] = clock.split(':').map(Number);
  const target = pkInstant(day, h * 60 + m).getTime();
  for (let now = t.clock.now().getTime(); now < target; now = t.clock.now().getTime()) {
    t.clock.set(new Date(Math.min(target, now + 15 * 60_000)));
    const month = pkDateOf(t.clock.now()).slice(0, 7);
    for (const empId of empIds) await (await as(empId)).get(`${API}/attendance/me?month=${month}`).expect(200);
  }
  return t.clock.now();
}
