import { describe, expect, it } from 'vitest';
import { attendanceWorkDayOf, attendanceWorkDayStart, instantOnWorkDay } from './shared';

/** Pakistan wall-clock time as a UTC instant (Pakistan is UTC+5, no daylight saving). */
const pk = (isoLocal: string) => new Date(`${isoLocal}+05:00`);

describe('attendance work day (noon cut-off, docs/PLAN-ATTENDANCE-SESSIONS.md D1)', () => {
  it.each([
    ['2026-12-15T15:00:00', '2026-12-15'], // early, before the 7 PM start
    ['2026-12-15T21:00:00', '2026-12-15'],
    ['2026-12-15T23:59:59', '2026-12-15'],
    ['2026-12-16T00:00:00', '2026-12-15'],
    ['2026-12-16T01:59:00', '2026-12-15'],
    ['2026-12-16T02:00:00', '2026-12-15'], // the official end does not change the day
    ['2026-12-16T02:10:00', '2026-12-15'],
    ['2026-12-16T11:59:59', '2026-12-15'],
    ['2026-12-16T12:00:00', '2026-12-16'],
    ['2026-12-31T23:30:00', '2026-12-31'],
    ['2027-01-01T03:00:00', '2026-12-31'], // across the year end
  ])('%s Pakistan time belongs to %s', (local, day) => {
    expect(attendanceWorkDayOf(pk(local))).toBe(day);
    expect(attendanceWorkDayOf(pk(local).getTime())).toBe(day);
  });

  it('starts at noon and lasts 24 hours', () => {
    expect(attendanceWorkDayStart('2026-12-15').toISOString()).toBe(pk('2026-12-15T12:00:00').toISOString());
    expect(attendanceWorkDayOf(attendanceWorkDayStart('2026-12-15'))).toBe('2026-12-15');
    expect(attendanceWorkDayOf(new Date(attendanceWorkDayStart('2026-12-16').getTime() - 1))).toBe('2026-12-15');
  });

  it.each([
    ['15:00', '2026-12-15T15:00:00'],
    ['12:00', '2026-12-15T12:00:00'],
    ['23:30', '2026-12-15T23:30:00'],
    ['00:00', '2026-12-16T00:00:00'],
    ['03:00', '2026-12-16T03:00:00'],
    ['11:59', '2026-12-16T11:59:00'],
  ])('a correction time %s typed for 2026-12-15 is %s', (clock, local) => {
    const at = instantOnWorkDay('2026-12-15', clock);
    expect(at.toISOString()).toBe(pk(local).toISOString());
    expect(attendanceWorkDayOf(at)).toBe('2026-12-15');
  });

  it('an old schedule that starts before noon moves the boundary to its start (9 AM to 6 PM)', () => {
    expect(instantOnWorkDay('2026-12-15', '09:10', 540).toISOString()).toBe(pk('2026-12-15T09:10:00').toISOString());
    expect(instantOnWorkDay('2026-12-15', '08:59', 540).toISOString()).toBe(pk('2026-12-16T08:59:00').toISOString());
    expect(instantOnWorkDay('2026-12-15', '03:00', 720).toISOString()).toBe(pk('2026-12-16T03:00:00').toISOString());
  });
});
