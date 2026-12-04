import { describe, expect, it } from 'vitest';
import {
  correctionRequestSchema, leaveRequestSchema, leaveTypeRequestSchema, officeNetworkRequestSchema, workScheduleRequestSchema,
} from '@aceva/contracts';
import { clockLabel, pkInstant, pkMinutesSince } from '../common/pakistan-time';
import { averageClock, checkInAllowedFrom, checkInWindowAt, clockOf, ipInCidr, ipv4ToNumber, isOvernight, lateMinutesFor, leaveDaysFor, leaveYearOf, minuteOf, minuteOnShift, shiftNow } from './attendance-rules';

const schedule = { startMinute: 9 * 60, graceMinutes: 15 };

describe('M7 rules: late flag (start + grace)', () => {
  it('is on time up to and including start + grace, late from the next minute', () => {
    expect(lateMinutesFor(8 * 60 + 30, schedule, true)).toBe(0); // before the start
    expect(lateMinutesFor(9 * 60, schedule, true)).toBe(0);
    expect(lateMinutesFor(9 * 60 + 15, schedule, true)).toBe(0); // exactly 09:15
    expect(lateMinutesFor(9 * 60 + 16, schedule, true)).toBe(1); // 09:16
    expect(lateMinutesFor(11 * 60, schedule, true)).toBe(105);
  });
  it('is never late on a day that is not a working day', () => {
    expect(lateMinutesFor(13 * 60, schedule, false)).toBe(0);
  });
  it('formats and parses clock times', () => {
    expect(clockOf(555)).toBe('09:15');
    expect(minuteOf('18:00')).toBe(1080);
    expect(averageClock([9 * 60, 9 * 60 + 30])).toBe('09:15');
    expect(averageClock([])).toBeNull();
  });
});

describe('M7 rules: check-in only inside working hours', () => {
  const hours = { startMinute: 9 * 60, endMinute: 18 * 60 };
  it('is open from the start up to, not including, the end', () => {
    expect(checkInWindowAt(9 * 60 - 1, hours, true)).toBe('before_hours'); // 08:59
    expect(checkInWindowAt(9 * 60, hours, true)).toBe('open');
    expect(checkInWindowAt(18 * 60 - 1, hours, true)).toBe('open'); // 17:59
    expect(checkInWindowAt(18 * 60, hours, true)).toBe('after_hours');
    expect(checkInWindowAt(21 * 60, hours, true)).toBe('after_hours');
  });
  it('is closed all day on a day that is not a working day', () => {
    expect(checkInWindowAt(11 * 60, hours, false)).toBe('day_off');
  });
  it('is not limited while no work schedule has been set', () => {
    expect(checkInWindowAt(23 * 60, null, false)).toBe('open');
  });
  it('writes times on a 12-hour clock for messages', () => {
    expect([0, 540, 720, 725, 1080, 1439].map(clockLabel)).toEqual(['12:00 AM', '9:00 AM', '12:00 PM', '12:05 PM', '6:00 PM', '11:59 PM']);
  });
});

describe('overnight working hours (7 PM to 2 AM): the rules', () => {
  const night = { startMinute: 19 * 60, endMinute: 26 * 60, graceMinutes: 15 }; // 1140 to 1560
  const day = { startMinute: 9 * 60, endMinute: 18 * 60, graceMinutes: 15 };
  const working = (schedule: typeof night | null) => ({ schedule, working: true });
  const off = (schedule: typeof night | null) => ({ schedule, working: false });

  it('knows which shifts run past midnight', () => {
    expect(isOvernight(night)).toBe(true);
    expect(isOvernight(day)).toBe(false);
    expect(isOvernight({ endMinute: 24 * 60 })).toBe(false); // ending exactly at midnight is still the same day
  });

  it('shows past-midnight times as clock times', () => {
    expect(clockOf(1560)).toBe('02:00');
    expect(clockOf(1140)).toBe('19:00');
    expect(clockOf(1440)).toBe('00:00');
    expect(clockLabel(1560)).toBe('2:00 AM');
  });

  it('is open from the start until midnight on the day the shift starts', () => {
    expect(checkInWindowAt(19 * 60 - 1, night, true)).toBe('before_hours'); // 6:59 PM
    expect(checkInWindowAt(19 * 60, night, true)).toBe('open');
    expect(checkInWindowAt(23 * 60 + 59, night, true)).toBe('open');
    expect(checkInWindowAt(10 * 60, night, true)).toBe('before_hours');
    expect(checkInWindowAt(19 * 60, night, false)).toBe('day_off');
  });

  it('after midnight, belongs to the shift that started the day before until its end', () => {
    const at = (h: number, m = 0, yesterday = working(night), today = working(night)) => shiftNow(h * 60 + m, today, yesterday);
    expect(at(0, 0)).toEqual({ dayOffset: -1, window: 'open' }); // 12:00 AM
    expect(at(1, 30)).toEqual({ dayOffset: -1, window: 'open' });
    expect(at(1, 59)).toEqual({ dayOffset: -1, window: 'open' });
    expect(at(2, 0)).toEqual({ dayOffset: 0, window: 'before_hours' }); // the night shift ended at 2:00 AM
    expect(at(12, 0)).toEqual({ dayOffset: 0, window: 'before_hours' });
    expect(at(19, 0)).toEqual({ dayOffset: 0, window: 'open' });
    // The morning after a Friday night is a Saturday: the tail still belongs to Friday, which was a working day.
    expect(at(1, 0, working(night), off(night))).toEqual({ dayOffset: -1, window: 'open' });
    // The morning after a day off is not part of any shift.
    expect(at(1, 0, off(night), working(night))).toEqual({ dayOffset: 0, window: 'before_hours' });
    expect(at(1, 0, off(night), off(night))).toEqual({ dayOffset: 0, window: 'day_off' });
  });

  it('an ordinary shift never reaches into the next day, and no schedule means no limits', () => {
    expect(shiftNow(30, working(day), working(day))).toEqual({ dayOffset: 0, window: 'before_hours' });
    expect(shiftNow(30, working(null), working(null))).toEqual({ dayOffset: 0, window: 'open' });
  });

  it('counts lateness from the evening the shift started, also after midnight', () => {
    const day1 = '2027-03-01';
    const minutes = (iso: string) => pkMinutesSince(day1, new Date(iso));
    expect(lateMinutesFor(minutes('2027-03-01T14:15:00.000Z'), night, true)).toBe(0); // 7:15 PM Pakistan time
    expect(lateMinutesFor(minutes('2027-03-01T14:16:00.000Z'), night, true)).toBe(1);
    expect(minutes('2027-03-01T20:00:00.000Z')).toBe(1500); // 1:00 AM on 2 March
    expect(lateMinutesFor(minutes('2027-03-01T20:00:00.000Z'), night, true)).toBe(1500 - 1155);
  });

  it('puts a typed clock time on the right morning of a night shift', () => {
    expect(minuteOnShift(minuteOf('19:30'), night)).toBe(1170);
    expect(minuteOnShift(minuteOf('01:30'), night)).toBe(1530);
    expect(minuteOnShift(minuteOf('09:00'), day)).toBe(540);
    expect(minuteOnShift(minuteOf('01:30'), null)).toBe(90);
    expect(pkInstant('2027-03-01', minuteOnShift(minuteOf('01:30'), night)).toISOString()).toBe('2027-03-01T20:30:00.000Z');
  });

  it('averages check-in times in the evening and after midnight together', () => {
    expect(averageClock([1140, 1200])).toBe('19:30');
    expect(averageClock([1440 + 30, 1140])).toBe('21:45');
  });
});

describe('M7 rules: office-only check-in', () => {
  it('matches single IPv4 addresses and CIDR ranges', () => {
    expect(ipv4ToNumber('10.0.0.1')).toBe(167772161);
    expect(ipv4ToNumber('::ffff:10.0.0.1')).toBe(167772161);
    expect(ipv4ToNumber('300.1.1.1')).toBeNull();
    expect(ipv4ToNumber('::1')).toBeNull();
    expect(ipInCidr('203.0.113.7', '203.0.113.7')).toBe(true);
    expect(ipInCidr('203.0.113.8', '203.0.113.7')).toBe(false);
    expect(ipInCidr('203.0.113.200', '203.0.113.0/24')).toBe(true);
    expect(ipInCidr('203.0.114.1', '203.0.113.0/24')).toBe(false);
    expect(ipInCidr('10.20.30.40', '10.0.0.0/8')).toBe(true);
    expect(ipInCidr('11.0.0.1', '10.0.0.0/8')).toBe(false);
    expect(ipInCidr('1.2.3.4', '0.0.0.0/0')).toBe(true);
    expect(ipInCidr(null, '10.0.0.0/8')).toBe(false);
  });
  it('restricts only when switched on AND the office has networks', () => {
    expect(checkInAllowedFrom('1.1.1.1', false, ['10.0.0.0/8'])).toBe(true);
    expect(checkInAllowedFrom('1.1.1.1', true, [])).toBe(true); // e.g. the Remote office
    expect(checkInAllowedFrom('1.1.1.1', true, ['10.0.0.0/8'])).toBe(false);
    expect(checkInAllowedFrom('10.1.1.1', true, ['192.168.0.0/16', '10.0.0.0/8'])).toBe(true);
  });
});

describe('M7 rules: leave days', () => {
  it('counts working days, a half day is 0.5 of a single working day', () => {
    expect(leaveDaysFor(3, false)).toBe(3);
    expect(leaveDaysFor(1, true)).toBe(0.5);
    expect(leaveDaysFor(0, true)).toBe(0);
    expect(leaveDaysFor(0, false)).toBe(0);
    expect(leaveYearOf('2027-12-31')).toBe(2027);
  });
});

describe('M7 contracts: request schemas', () => {
  it('correction: needs a time and a reason', () => {
    expect(correctionRequestSchema.safeParse({ date: '2027-03-02', checkIn: '09:05', reason: 'Forgot to check in' }).success).toBe(true);
    expect(correctionRequestSchema.safeParse({ date: '2027-03-02', reason: 'Forgot to check in' }).success).toBe(false);
    expect(correctionRequestSchema.safeParse({ date: '2027-03-02', checkIn: '09:05', reason: 'no' }).success).toBe(false);
    // The order of the two times is the server's job (a night shift has a check-out of 01:30 after a check-in at 19:10).
    expect(correctionRequestSchema.safeParse({ date: '2027-03-02', checkIn: '19:10', checkOut: '01:30', reason: 'Night shift' }).success).toBe(true);
    expect(correctionRequestSchema.safeParse({ date: '2027-3-2', checkIn: '09:05', reason: 'Forgot to check in' }).success).toBe(false);
    expect(correctionRequestSchema.safeParse({ date: '2027-03-02', checkIn: '24:00', reason: 'Forgot to check in' }).success).toBe(false);
  });
  it('leave: dates in order, half day only on one day', () => {
    const id = '3f1c6a52-3b8e-4c55-9c0d-2c6a1f9f1a01';
    expect(leaveRequestSchema.safeParse({ leaveTypeId: id, from: '2027-05-03', to: '2027-05-04', reason: 'Family' }).success).toBe(true);
    expect(leaveRequestSchema.safeParse({ leaveTypeId: id, from: '2027-05-04', to: '2027-05-03', reason: 'Family' }).success).toBe(false);
    expect(leaveRequestSchema.safeParse({ leaveTypeId: id, from: '2027-05-03', to: '2027-05-04', halfDay: true, reason: 'Family' }).success).toBe(false);
    expect(leaveRequestSchema.safeParse({ leaveTypeId: 'casual', from: '2027-05-03', to: '2027-05-03', reason: 'Family' }).success).toBe(false);
    expect(leaveRequestSchema.safeParse({ leaveTypeId: id, from: '2027-05-03', to: '2027-05-03', reason: '' }).success).toBe(false);
  });
  it('settings: schedule hours, leave types, office networks', () => {
    const base = { effectiveFrom: '2027-04-01', start: '09:00', end: '18:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], reason: 'Summer hours' };
    expect(workScheduleRequestSchema.safeParse(base).success).toBe(true);
    // An end earlier than the start is a shift that runs past midnight (7 PM to 2 AM); only the same time is refused.
    expect(workScheduleRequestSchema.safeParse({ ...base, end: '08:00' }).success).toBe(true);
    expect(workScheduleRequestSchema.safeParse({ ...base, start: '19:00', end: '02:00' }).success).toBe(true);
    expect(workScheduleRequestSchema.safeParse({ ...base, start: '19:00', end: '19:00' }).success).toBe(false);
    expect(workScheduleRequestSchema.safeParse({ ...base, workingWeekdays: [] }).success).toBe(false);
    expect(workScheduleRequestSchema.safeParse({ ...base, workingWeekdays: [1, 1] }).success).toBe(false);
    expect(workScheduleRequestSchema.safeParse({ ...base, workingWeekdays: [8] }).success).toBe(false);
    expect(workScheduleRequestSchema.safeParse({ ...base, reason: 'x' }).success).toBe(false);
    expect(leaveTypeRequestSchema.safeParse({ key: 'maternity', name: 'Maternity', yearlyDays: 90, paid: true, reason: 'Company policy' }).success).toBe(true);
    expect(leaveTypeRequestSchema.safeParse({ key: 'maternity', name: 'Maternity', yearlyDays: 1.3, paid: true, reason: 'Company policy' }).success).toBe(false);
    expect(leaveTypeRequestSchema.safeParse({ key: 'Bad Key', name: 'Maternity', yearlyDays: null, paid: true, reason: 'Company policy' }).success).toBe(false);
    expect(officeNetworkRequestSchema.safeParse({ officeCode: 'off-khi', cidr: '203.0.113.0/24', reason: 'Karachi office line' }).success).toBe(true);
    expect(officeNetworkRequestSchema.safeParse({ officeCode: 'off-khi', cidr: '203.0.113.0/33', reason: 'Karachi office line' }).success).toBe(false);
    expect(officeNetworkRequestSchema.safeParse({ officeCode: 'off-khi', cidr: 'fe80::1', reason: 'Karachi office line' }).success).toBe(false);
  });
});
