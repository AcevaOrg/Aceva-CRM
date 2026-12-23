import { describe, expect, it } from 'vitest';
import { instantOnWorkDay } from '@aceva/contracts';
import { pkInstant } from '../common/pakistan-time';
import { idleCloseAt, IDLE_CHECKOUT_MS, splitHours, workDayBoundary, workDayOf, workDayStart } from './attendance-rules';
import { addSessionRefusal, checkInRefusal, effectiveIn, effectiveOut, headerFrom, isOpen, MAX_SESSIONS_PER_DAY, MIN_CHECK_IN_GAP_MS, overlaps, sessionMinutes, type SessionTimes } from './attendance-sessions';

/** A Pakistan moment: day and 'HH:MM' (seconds optional). */
const pk = (day: string, clock: string, seconds = 0) => {
  const [h, m] = clock.split(':').map(Number);
  return new Date(pkInstant(day, h * 60 + m).getTime() + seconds * 1000);
};
const none = { checkInAt: null, checkOutAt: null, correctedCheckInAt: null, correctedCheckOutAt: null };
const session = (from: Date | null, to: Date | null, extra: Partial<SessionTimes> = {}): SessionTimes => ({ ...none, checkInAt: from, checkOutAt: to, ...extra });

// 7 PM schedule (the live one): the work day changes at noon. 9 AM schedule (the old seed): it changes at 9:00 AM.
const NIGHT = () => workDayBoundary(19 * 60);
const DAY = () => workDayBoundary(9 * 60);

describe('workDayOf: the noon work day (7 PM schedule, and no schedule)', () => {
  it('3 PM, 9 PM, 1:59 AM, 2:00 AM, 2:10 AM and 11:59 AM the next morning are all the same work day; 12:00 PM is the next', () => {
    for (const at of [pk('2027-03-02', '15:00'), pk('2027-03-02', '21:00'), pk('2027-03-03', '01:59'), pk('2027-03-03', '02:00'), pk('2027-03-03', '02:10'), pk('2027-03-03', '11:59', 59)]) {
      expect(workDayOf(at, NIGHT)).toBe('2027-03-02');
      expect(workDayOf(at)).toBe('2027-03-02');
    }
    expect(workDayOf(pk('2027-03-03', '12:00'), NIGHT)).toBe('2027-03-03');
    expect(workDayOf(pk('2027-03-03', '12:00'))).toBe('2027-03-03');
  });
  it('midnight belongs to the evening before; a month and a year change too', () => {
    expect(workDayOf(pk('2027-03-03', '00:00'), NIGHT)).toBe('2027-03-02');
    expect(workDayOf(pk('2027-04-01', '03:00'), NIGHT)).toBe('2027-03-31');
    expect(workDayOf(pk('2027-01-01', '11:00'))).toBe('2026-12-31');
  });
  it('a 7 PM schedule keeps noon: the boundary is never later than noon', () => {
    expect(workDayBoundary(19 * 60)).toBe(720);
    expect(workDayBoundary(null)).toBe(720);
    expect(workDayBoundary(undefined)).toBe(720);
    expect(workDayBoundary(12 * 60)).toBe(720);
  });
});

describe('workDayOf: an old schedule that starts before noon (9 AM to 6 PM)', () => {
  it('09:15 is its own day; 08:59 is still the day before', () => {
    expect(workDayBoundary(9 * 60)).toBe(540);
    expect(workDayOf(pk('2027-03-01', '09:15'), DAY)).toBe('2027-03-01');
    expect(workDayOf(pk('2027-03-01', '09:00'), DAY)).toBe('2027-03-01');
    expect(workDayOf(pk('2027-03-01', '08:59'), DAY)).toBe('2027-02-28');
    expect(workDayOf(pk('2027-03-01', '17:30'), DAY)).toBe('2027-03-01');
  });
  it('workDayStart gives the start of a work day', () => {
    expect(workDayStart('2027-03-01', DAY).toISOString()).toBe(pk('2027-03-01', '09:00').toISOString());
    expect(workDayStart('2027-03-01', NIGHT).toISOString()).toBe(pk('2027-03-01', '12:00').toISOString());
    expect(workDayStart('2027-03-01').toISOString()).toBe(pk('2027-03-01', '12:00').toISOString());
  });
  it('corrections place typed times with the same boundary', () => {
    expect(instantOnWorkDay('2027-03-01', '09:10', workDayBoundary(540)).toISOString()).toBe(pk('2027-03-01', '09:10').toISOString());
    expect(instantOnWorkDay('2027-03-01', '03:00', workDayBoundary(1140)).toISOString()).toBe(pk('2027-03-02', '03:00').toISOString());
    expect(instantOnWorkDay('2027-03-01', '12:00', workDayBoundary(1140)).toISOString()).toBe(pk('2027-03-01', '12:00').toISOString());
    expect(instantOnWorkDay('2027-03-01', '11:59', workDayBoundary(1140)).toISOString()).toBe(pk('2027-03-02', '11:59').toISOString());
  });
});

describe('splitHours: the first 7 hours are regular, the rest additional', () => {
  it("the owner's examples: 5, 7, 8 and 9 hours", () => {
    expect(splitHours(300, 420)).toEqual({ regularMinutes: 300, additionalMinutes: 0 });
    expect(splitHours(420, 420)).toEqual({ regularMinutes: 420, additionalMinutes: 0 });
    expect(splitHours(480, 420)).toEqual({ regularMinutes: 420, additionalMinutes: 60 });
    expect(splitHours(540, 420)).toEqual({ regularMinutes: 420, additionalMinutes: 120 });
  });
  it('uses 420 by default, another threshold when given, and always adds up', () => {
    expect(splitHours(500)).toEqual({ regularMinutes: 420, additionalMinutes: 80 });
    expect(splitHours(500, 480)).toEqual({ regularMinutes: 480, additionalMinutes: 20 });
    expect(splitHours(0, 420)).toEqual({ regularMinutes: 0, additionalMinutes: 0 });
  });
});

describe('sessions: effective times, open, minutes', () => {
  it('uses corrected times when present', () => {
    const s = session(pk('2027-03-01', '19:40'), pk('2027-03-02', '01:00'), { correctedCheckInAt: pk('2027-03-01', '19:00') });
    expect(effectiveIn(s)).toEqual(pk('2027-03-01', '19:00'));
    expect(effectiveOut(s)).toEqual(pk('2027-03-02', '01:00'));
    expect(sessionMinutes(s)).toBe(360);
    expect(isOpen(s)).toBe(false);
  });
  it('an open session has no minutes; an old unclosed day is not open and counts nothing', () => {
    expect(isOpen(session(pk('2027-03-01', '19:00'), null))).toBe(true);
    expect(sessionMinutes(session(pk('2027-03-01', '19:00'), null))).toBeNull();
    const legacy = session(pk('2027-02-01', '19:00'), null, { state: 'legacy_unclosed' });
    expect(isOpen(legacy)).toBe(false);
    expect(sessionMinutes(legacy)).toBeNull();
  });
  it('a session added by a correction has only corrected times', () => {
    const s = { ...none, correctedCheckInAt: pk('2027-03-01', '15:00'), correctedCheckOutAt: pk('2027-03-01', '17:00') };
    expect(sessionMinutes(s)).toBe(120);
  });
});

describe('headerFrom: the day header from the sessions', () => {
  it('7 h 0 m 59 s is 420 / 0 (seconds are added first, then rounded down once)', () => {
    const h = headerFrom([session(pk('2027-03-01', '19:00'), pk('2027-03-02', '02:00', 59))], 420);
    expect(h).toMatchObject({ workedMinutes: 420, regularMinutes: 420, additionalMinutes: 0, openSession: false });
  });
  it('seconds of several sessions are added before rounding', () => {
    // 30 s + 30 s = one minute.
    const h = headerFrom([session(pk('2027-03-01', '19:00'), pk('2027-03-01', '19:00', 30)), session(pk('2027-03-01', '20:00'), pk('2027-03-01', '20:00', 30))], 420);
    expect(h.workedMinutes).toBe(1);
  });
  it('two 4-hour sessions with a gap: 480 = 420 + 60; the gap is not counted', () => {
    const h = headerFrom([session(pk('2027-03-01', '15:00'), pk('2027-03-01', '19:00')), session(pk('2027-03-01', '20:00'), pk('2027-03-02', '00:00'))], 420);
    expect(h).toEqual({ firstInAt: pk('2027-03-01', '15:00'), lastOutAt: pk('2027-03-02', '00:00'), openSession: false, workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60, autoCheckoutCount: 0 });
  });
  it('an open session is not in the stored total and there is no last check-out while it runs', () => {
    const h = headerFrom([session(pk('2027-03-01', '15:00'), pk('2027-03-01', '18:00')), session(pk('2027-03-01', '19:00'), null)], 420);
    expect(h).toMatchObject({ openSession: true, lastOutAt: null, workedMinutes: 180, firstInAt: pk('2027-03-01', '15:00') });
  });
  it('counts automatic check-outs, takes the earliest effective check-in, and uses 420 for a null threshold', () => {
    const h = headerFrom(
      [
        session(pk('2027-03-01', '20:00'), pk('2027-03-02', '04:00'), { closeReason: 'idle' }),
        { ...none, correctedCheckInAt: pk('2027-03-01', '16:00'), correctedCheckOutAt: pk('2027-03-01', '17:00'), closeReason: 'correction' },
      ],
      null,
    );
    expect(h).toMatchObject({ firstInAt: pk('2027-03-01', '16:00'), workedMinutes: 540, regularMinutes: 420, additionalMinutes: 120, autoCheckoutCount: 1 });
  });
  it('no sessions: an empty header', () => {
    expect(headerFrom([], 420)).toEqual({ firstInAt: null, lastOutAt: null, openSession: false, workedMinutes: 0, regularMinutes: 0, additionalMinutes: 0, autoCheckoutCount: 0 });
  });
});

describe('overlaps', () => {
  const a = session(pk('2027-03-01', '19:00'), pk('2027-03-01', '21:00'));
  it('back-to-back does not overlap; a shared minute does', () => {
    expect(overlaps(a, session(pk('2027-03-01', '21:00'), pk('2027-03-01', '22:00')))).toBe(false);
    expect(overlaps(a, session(pk('2027-03-01', '20:59'), pk('2027-03-01', '22:00')))).toBe(true);
    expect(overlaps(a, session(pk('2027-03-01', '18:00'), pk('2027-03-01', '19:00')))).toBe(false);
    expect(overlaps(a, session(pk('2027-03-01', '19:30'), pk('2027-03-01', '20:00')))).toBe(true);
  });
  it('an open session runs on for ever; old unclosed days never overlap', () => {
    expect(overlaps(session(pk('2027-03-01', '18:00'), null), session(pk('2027-03-02', '09:00'), pk('2027-03-02', '10:00')))).toBe(true);
    expect(overlaps(session(pk('2027-03-01', '22:00'), null), a)).toBe(false);
    expect(overlaps(session(pk('2027-03-01', '18:00'), null, { state: 'legacy_unclosed' }), a)).toBe(false);
  });
  it('accepts plain ranges too', () => {
    expect(overlaps({ from: pk('2027-03-01', '20:00'), to: null }, a)).toBe(true);
  });
});

describe('idleCloseAt: the 30-minute inactivity rule', () => {
  const checkInMs = pk('2027-03-01', '13:00').getTime();
  const last = pk('2027-03-01', '14:00').getTime();
  it('at exactly 30:00 nothing closes; at 30:01 it closes at the last activity', () => {
    expect(idleCloseAt({ nowMs: last + IDLE_CHECKOUT_MS, checkInMs, lastActivityMs: last })).toBeNull();
    expect(idleCloseAt({ nowMs: last + IDLE_CHECKOUT_MS + 1000, checkInMs, lastActivityMs: last })).toBe(last);
    expect(idleCloseAt({ nowMs: pk('2027-03-01', '14:31').getTime(), checkInMs, lastActivityMs: last })).toBe(last);
  });
  it('never closes before the check-in: activity from before the check-in counts from the check-in', () => {
    const before = pk('2027-03-01', '12:00').getTime();
    expect(idleCloseAt({ nowMs: checkInMs + 60_000, checkInMs, lastActivityMs: before })).toBeNull();
    expect(idleCloseAt({ nowMs: checkInMs + IDLE_CHECKOUT_MS + 1000, checkInMs, lastActivityMs: before })).toBe(checkInMs);
  });
  it('with no activity at all it closes at the check-in (0 minutes), 30 minutes later', () => {
    expect(idleCloseAt({ nowMs: checkInMs + IDLE_CHECKOUT_MS, checkInMs, lastActivityMs: null })).toBeNull();
    expect(idleCloseAt({ nowMs: checkInMs + IDLE_CHECKOUT_MS + 1, checkInMs, lastActivityMs: null })).toBe(checkInMs);
  });
});

describe('session limits (security M1): at most 30 sessions a day, and 30 seconds after the last check-out', () => {
  const day = '2027-03-01';
  /** n closed one-minute sessions from 13:00, one a minute apart (13:00-13:01, 13:02-13:03, ...). */
  const closedSessions = (n: number) => Array.from({ length: n }, (_, i) => session(pk(day, '13:00', i * 120), pk(day, '13:00', i * 120 + 60)));
  it('the limits are 30 sessions and 30 seconds', () => {
    expect(MAX_SESSIONS_PER_DAY).toBe(30);
    expect(MIN_CHECK_IN_GAP_MS).toBe(30_000);
  });
  it('a first check-in of the day is allowed', () => {
    expect(checkInRefusal([], pk(day, '13:00').getTime())).toBeNull();
  });
  it('29 seconds after the last check-out is too soon; 30 seconds is allowed', () => {
    const out = pk(day, '14:00');
    const day1 = [session(pk(day, '13:00'), out)];
    expect(checkInRefusal(day1, out.getTime())).toBe('too_soon_after_check_out');
    expect(checkInRefusal(day1, out.getTime() + 29_999)).toBe('too_soon_after_check_out');
    expect(checkInRefusal(day1, out.getTime() + 30_000)).toBeNull();
  });
  it('the newest check-out counts, a corrected one included', () => {
    const corrected = session(pk(day, '15:00'), pk(day, '15:30'), { correctedCheckOutAt: pk(day, '16:00') });
    const sessions = [session(pk(day, '13:00'), pk(day, '14:00')), corrected];
    expect(checkInRefusal(sessions, pk(day, '16:00', 10).getTime())).toBe('too_soon_after_check_out');
    expect(checkInRefusal(sessions, pk(day, '16:00', 30).getTime())).toBeNull();
  });
  it('an old unclosed session (no check-out) gives no gap', () => {
    expect(checkInRefusal([session(pk(day, '13:00'), null, { state: 'legacy_unclosed' })], pk(day, '13:00', 1).getTime())).toBeNull();
  });
  it('29 sessions: one more is allowed; 30: the next check-in and an added session are refused (too_many_sessions)', () => {
    const later = pk(day, '18:00').getTime();
    expect(checkInRefusal(closedSessions(29), later)).toBeNull();
    expect(addSessionRefusal(closedSessions(29))).toBeNull();
    expect(checkInRefusal(closedSessions(30), later)).toBe('too_many_sessions');
    expect(addSessionRefusal(closedSessions(30))).toBe('too_many_sessions');
    expect(addSessionRefusal(closedSessions(31))).toBe('too_many_sessions');
  });
  it('the cap is checked first: 30 sessions and a check-out a moment ago is too_many_sessions', () => {
    const sessions = closedSessions(30);
    const lastOut = effectiveOut(sessions[29])!.getTime();
    expect(checkInRefusal(sessions, lastOut + 1_000)).toBe('too_many_sessions');
  });
});
