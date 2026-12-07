import { describe, expect, it } from 'vitest';
import { ACTIVITY_ACTIONS } from '@aceva/contracts';
import { CHECK_OUT_GRACE_MS, keepsOffTheClock, LONGEST_SHIFT_MS, minuteOnTheClock, onTheClock, spanOf, type ClockSpan } from './on-the-clock';

/** A moment in Pakistan time on Monday 1 March 2027, e.g. pk('09:05') or pk('01:30', '2027-03-02'). */
const pk = (time: string, day = '2027-03-01') => new Date(`${day}T${time.length === 5 ? `${time}:00` : time}+05:00`);
const day: ClockSpan = { from: pk('09:00'), to: pk('18:00') };

describe('spanOf: the check-in and check-out of an attendance record', () => {
  const none = { checkInAt: null, checkOutAt: null, correctedCheckInAt: null, correctedCheckOutAt: null };
  it('is the check-in and check-out', () => {
    expect(spanOf({ ...none, checkInAt: pk('09:10'), checkOutAt: pk('17:50') })).toEqual({ from: pk('09:10'), to: pk('17:50') });
  });
  it('is open while there is no check-out', () => {
    expect(spanOf({ ...none, checkInAt: pk('09:10') })).toEqual({ from: pk('09:10'), to: null });
  });
  it('uses the corrected times when a correction was approved, as attendance does everywhere', () => {
    expect(spanOf({ checkInAt: pk('09:40'), checkOutAt: pk('17:00'), correctedCheckInAt: pk('09:00'), correctedCheckOutAt: pk('18:00') })).toEqual({ from: pk('09:00'), to: pk('18:00') });
    expect(spanOf({ ...none, checkInAt: pk('09:40'), correctedCheckOutAt: pk('17:30') })).toEqual({ from: pk('09:40'), to: pk('17:30') });
  });
  it('is nothing for a day with no check-in (a record made only by a correction for a missed day, or none)', () => {
    expect(spanOf(none)).toBeNull();
    expect(spanOf({ ...none, checkOutAt: pk('17:00') })).toBeNull();
  });
});

describe('onTheClock: was the person checked in at that moment?', () => {
  it('is false before check-in and true from the very moment of check-in', () => {
    expect(onTheClock(pk('08:59:59'), [day])).toBe(false);
    expect(onTheClock(pk('09:00:00'), [day])).toBe(true);
    expect(onTheClock(pk('12:00'), [day])).toBe(true);
  });

  it('is false after check-out, except for the few seconds the check-out request itself needs', () => {
    expect(onTheClock(pk('18:00:00'), [day])).toBe(true);
    expect(onTheClock(new Date(pk('18:00').getTime() + CHECK_OUT_GRACE_MS), [day])).toBe(true);
    expect(onTheClock(new Date(pk('18:00').getTime() + CHECK_OUT_GRACE_MS + 1), [day])).toBe(false);
    expect(onTheClock(pk('18:01'), [day])).toBe(false);
    expect(onTheClock(pk('23:00'), [day])).toBe(false);
  });

  it('is true while checked in and not yet checked out, but not forever: a shift is at most 24 hours', () => {
    const open: ClockSpan = { from: pk('09:00'), to: null };
    expect(onTheClock(pk('20:00'), [open])).toBe(true);
    expect(onTheClock(new Date(pk('09:00').getTime() + LONGEST_SHIFT_MS - 1), [open])).toBe(true);
    expect(onTheClock(new Date(pk('09:00').getTime() + LONGEST_SHIFT_MS), [open])).toBe(false);
    expect(onTheClock(pk('10:00', '2027-03-08'), [open])).toBe(false); // a forgotten check-out from last week
  });

  it('a night shift covers the hours after midnight, and not the hours around it', () => {
    const night: ClockSpan = { from: pk('19:05'), to: pk('01:50', '2027-03-02') };
    expect(onTheClock(pk('18:00'), [night])).toBe(false);
    expect(onTheClock(pk('23:59'), [night])).toBe(true);
    expect(onTheClock(pk('00:30', '2027-03-02'), [night])).toBe(true);
    expect(onTheClock(pk('01:55', '2027-03-02'), [night])).toBe(false);
    expect(onTheClock(pk('09:00', '2027-03-02'), [night])).toBe(false);
  });

  it('knows several spans (the end of last night and the start of tonight)', () => {
    const lastNight: ClockSpan = { from: pk('19:00', '2027-02-28'), to: pk('02:00') };
    const tonight: ClockSpan = { from: pk('19:00'), to: null };
    expect(onTheClock(pk('01:00'), [lastNight, tonight])).toBe(true);
    expect(onTheClock(pk('10:00'), [lastNight, tonight])).toBe(false);
    expect(onTheClock(pk('21:00'), [lastNight, tonight])).toBe(true);
  });

  it('is false for a person with no check-in at all', () => {
    expect(onTheClock(pk('10:00'), [])).toBe(false);
  });
});

describe('minuteOnTheClock: does a minute of the day count as work time?', () => {
  const minute = (time: string, onDay?: string) => pk(time, onDay).getTime();
  it('counts the minutes whose middle lies between check-in and check-out', () => {
    expect(minuteOnTheClock(minute('08:59'), [day])).toBe(false); // 08:59 to 09:00
    expect(minuteOnTheClock(minute('09:00'), [day])).toBe(true);
    expect(minuteOnTheClock(minute('17:59'), [day])).toBe(true);
    expect(minuteOnTheClock(minute('18:00'), [day])).toBe(false);
  });
  it('splits a minute in which the person checked in by where its middle is', () => {
    const late: ClockSpan = { from: pk('09:00:20'), to: pk('09:10') };
    expect(minuteOnTheClock(minute('09:00'), [late])).toBe(true); // middle 09:00:30 is after the check-in
    const later: ClockSpan = { from: pk('09:00:40'), to: pk('09:10') };
    expect(minuteOnTheClock(minute('09:00'), [later])).toBe(false);
  });
  it('an open span counts up to 24 hours', () => {
    const open: ClockSpan = { from: pk('09:00'), to: null };
    expect(minuteOnTheClock(minute('22:00'), [open])).toBe(true);
    expect(minuteOnTheClock(minute('10:00', '2027-03-02'), [open])).toBe(false);
  });
});

describe('keepsOffTheClock: what is recorded whatever the time', () => {
  it('keeps signing in and out, refused attempts, views of pay, exports, downloads and security changes', () => {
    for (const action of ['login', 'logout', 'login_failed', 'security', 'blocked', 'sensitive_view', 'export', 'download', 'print']) {
      expect(keepsOffTheClock({ action }), action).toBe(true);
    }
  });

  it('does not keep the ordinary work: screens, tabs and programs, and changes', () => {
    for (const action of ['screen_view', 'browser', 'create', 'edit', 'delete', 'submit', 'assign', 'approve', 'reject', 'comment', 'upload']) {
      expect(keepsOffTheClock({ action }), action).toBe(false);
    }
  });

  it('keeps what a connected sales tool reports (their time is not the person\'s working time)', () => {
    expect(keepsOffTheClock({ action: 'email_sent', source: 'mailbox' })).toBe(true);
    expect(keepsOffTheClock({ action: 'edit', source: 'aceva' })).toBe(false);
  });

  it('decides every action there is: nothing new can slip through unnoticed', () => {
    // The two lists together are all of ACTIVITY_ACTIONS: a new kind of record must be put on one side on purpose.
    const kept = ACTIVITY_ACTIONS.filter((a) => keepsOffTheClock({ action: a }));
    const gated = ACTIVITY_ACTIONS.filter((a) => !keepsOffTheClock({ action: a }));
    expect(kept.length + gated.length).toBe(ACTIVITY_ACTIONS.length);
    expect(kept.sort()).toEqual(['blocked', 'download', 'export', 'login', 'login_failed', 'logout', 'print', 'security', 'sensitive_view']);
    // The sales tool actions arrive from a tool (source is not "aceva"); by themselves they are work records.
    expect(gated.sort()).toEqual(['approve', 'assign', 'bounce', 'browser', 'call', 'comment', 'create', 'delete', 'edit', 'email_check', 'email_sent', 'reject', 'reply', 'screen_view', 'submit', 'upload']);
  });
});
