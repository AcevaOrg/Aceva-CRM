import { describe, expect, it } from 'vitest';
import { hoursBehind, hoursPeriod, monthRangeOf, requiredMinutesOn, weekRangeOf, type HoursBehindInput } from './attendance-hours';
import { attendanceWorkDayOf } from './shared';

/**
 * The calculation behind the "Weekly hours behind", "Monthly hours behind" and "Total hours this month" cards
 * (docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md, acceptance criteria H1 to H12). A 7-hour schedule, Monday to Friday.
 * The week is Monday 14 to Sunday 20 December 2026; it is viewed on Wednesday 16 December unless the test says otherwise.
 */
const H = 60;
const MON = '2026-12-14';
const TUE = '2026-12-15';
const WED = '2026-12-16';
const THU = '2026-12-17';
const FRI = '2026-12-18';
const SAT = '2026-12-19';

const base = (over: Partial<HoursBehindInput> = {}): HoursBehindInput => ({
  today: WED,
  schedules: [{ effectiveFrom: '2026-01-01', workingWeekdays: [1, 2, 3, 4, 5], regularMinutesPerDay: 7 * H }],
  holidays: [],
  leave: {},
  joiningDate: '2025-01-01',
  lastWorkingDay: null,
  workedMinutes: {},
  ...over,
});
const week = (input: HoursBehindInput) => hoursBehind(input).week;
const wed = { [MON]: 7 * H, [TUE]: 5 * H, [WED]: 3 * H };

describe('hours behind: the week', () => {
  it('H1 Mon 7h, Tue 5h, Wed 3h so far → required 21h, worked 15h, behind 2h, left today 4h', () => {
    expect(week(base({ workedMinutes: wed }))).toEqual({
      from: MON, to: '2026-12-20', requiredMinutes: 21 * H, workedMinutes: 15 * H, behindMinutes: 2 * H, leftTodayMinutes: 4 * H, aheadMinutes: 0,
    });
  });

  it('H2 the same, viewed Thursday before starting → required 28h, worked 15h, behind 6h, left today 7h', () => {
    expect(week(base({ today: THU, workedMinutes: wed }))).toMatchObject({ requiredMinutes: 28 * H, workedMinutes: 15 * H, behindMinutes: 6 * H, leftTodayMinutes: 7 * H, aheadMinutes: 0 });
  });

  it('H3 viewed Saturday after noon with 32h worked → required 35h, behind 3h, left today 0', () => {
    const worked = { [MON]: 7 * H, [TUE]: 7 * H, [WED]: 6 * H, [THU]: 6 * H, [FRI]: 6 * H };
    expect(week(base({ today: SAT, workedMinutes: worked }))).toMatchObject({ requiredMinutes: 35 * H, workedMinutes: 32 * H, behindMinutes: 3 * H, leftTodayMinutes: 0, aheadMinutes: 0 });
  });

  it('H4 Mon 9h, Tue 8h, Wed 5h → behind 0, left today 0, ahead 1h', () => {
    expect(week(base({ workedMinutes: { [MON]: 9 * H, [TUE]: 8 * H, [WED]: 5 * H } }))).toMatchObject({ requiredMinutes: 21 * H, workedMinutes: 22 * H, behindMinutes: 0, leftTodayMinutes: 0, aheadMinutes: 1 * H });
  });

  it('H5 Tuesday is a holiday; Mon 7h, Wed 7h → required 14h, behind 0', () => {
    expect(week(base({ holidays: [TUE], workedMinutes: { [MON]: 7 * H, [WED]: 7 * H } }))).toMatchObject({ requiredMinutes: 14 * H, workedMinutes: 14 * H, behindMinutes: 0, leftTodayMinutes: 0, aheadMinutes: 0 });
  });

  it.each([
    ['approved full day', 14 * H, { [TUE]: 1 }],
    ['approved half day', 17 * H + 30, { [TUE]: 0.5 }],
    ['waiting for approval (not in the approved leave)', 21 * H, {}],
  ])('H6 Tuesday leave %s → required %i minutes', (_label, required, leave) => {
    expect(week(base({ leave })).requiredMinutes).toBe(required);
  });

  it('H7 a person who joined on Wednesday → required 7h; work before joining is not counted', () => {
    expect(week(base({ joiningDate: WED, workedMinutes: { [MON]: 5 * H, [WED]: 2 * H } }))).toMatchObject({ requiredMinutes: 7 * H, workedMinutes: 2 * H, behindMinutes: 0, leftTodayMinutes: 5 * H });
  });

  it('H7 a person whose last working day was Monday → only Monday is required', () => {
    expect(week(base({ lastWorkingDay: MON, workedMinutes: { [MON]: 7 * H, [TUE]: 3 * H } }))).toMatchObject({ requiredMinutes: 7 * H, workedMinutes: 7 * H, behindMinutes: 0 });
  });

  it('H8 the schedule is 8h from Wednesday → required 22h (each day uses its own schedule)', () => {
    const schedules = [
      { effectiveFrom: WED, workingWeekdays: [1, 2, 3, 4, 5], regularMinutesPerDay: 8 * H }, // any order
      { effectiveFrom: '2026-01-01', workingWeekdays: [1, 2, 3, 4, 5], regularMinutesPerDay: 7 * H },
    ];
    expect(week(base({ schedules })).requiredMinutes).toBe(22 * H);
    expect(requiredMinutesOn(base({ schedules }), TUE)).toBe(7 * H);
    expect(requiredMinutesOn(base({ schedules }), WED)).toBe(8 * H);
  });

  it('H9 35h done Monday to Friday, then 3h on Saturday → worked 38h, required 35h, ahead 3h', () => {
    const worked = { [MON]: 7 * H, [TUE]: 7 * H, [WED]: 7 * H, [THU]: 7 * H, [FRI]: 7 * H, [SAT]: 3 * H };
    expect(week(base({ today: SAT, workedMinutes: worked }))).toMatchObject({ requiredMinutes: 35 * H, workedMinutes: 38 * H, behindMinutes: 0, leftTodayMinutes: 0, aheadMinutes: 3 * H });
  });

  it('H10 at 1:00 AM on a Monday the work day is still Sunday, so the previous week is shown', () => {
    const today = attendanceWorkDayOf(new Date('2026-12-21T01:00:00+05:00'));
    expect(today).toBe('2026-12-20');
    expect(week(base({ today }))).toMatchObject({ from: MON, to: '2026-12-20', requiredMinutes: 35 * H });
    // From noon on Monday the new week starts.
    const monday = attendanceWorkDayOf(new Date('2026-12-21T12:00:00+05:00'));
    expect(week(base({ today: monday }))).toMatchObject({ from: '2026-12-21', to: '2026-12-27', requiredMinutes: 7 * H });
  });

  it('H11 week 28 Dec to 3 Jan viewed on 1 January: the week counts both years, the month January only', () => {
    const worked = { '2026-12-28': 7 * H, '2026-12-29': 7 * H, '2026-12-30': 7 * H, '2026-12-31': 7 * H, '2027-01-01': 2 * H };
    const result = hoursBehind(base({ today: '2027-01-01', workedMinutes: worked }));
    expect(result.week).toMatchObject({ from: '2026-12-28', to: '2027-01-03', requiredMinutes: 35 * H, workedMinutes: 30 * H, behindMinutes: 0, leftTodayMinutes: 5 * H });
    expect(result.month).toMatchObject({ from: '2027-01-01', to: '2027-01-31', requiredMinutes: 7 * H, workedMinutes: 2 * H, behindMinutes: 0, leftTodayMinutes: 5 * H });
  });

  it('H12 a running 2h session counts as worked, and the figure is the same after check-out', () => {
    const running = week(base({ workedMinutes: { [MON]: 7 * H, [TUE]: 7 * H, [WED]: 2 * H } }));
    expect(running).toMatchObject({ workedMinutes: 16 * H, behindMinutes: 0, leftTodayMinutes: 5 * H });
    const closed = week(base({ workedMinutes: { [MON]: 7 * H, [TUE]: 7 * H, [WED]: 120 } }));
    expect(closed).toEqual(running);
  });
});

describe('hours behind: the month and the rules around it', () => {
  it('the month counts up to today only, with the same split (December 2026, viewed Wednesday 16th)', () => {
    // 1 to 16 December 2026: 12 weekdays (Tue 1 to Fri 4, Mon 7 to Fri 11, Mon 14 to Wed 16).
    const worked: Record<string, number> = {};
    for (const d of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']) worked[d] = 7 * H;
    Object.assign(worked, wed);
    expect(hoursBehind(base({ workedMinutes: worked })).month).toEqual({
      from: '2026-12-01', to: '2026-12-31', requiredMinutes: 84 * H, workedMinutes: 78 * H, behindMinutes: 2 * H, leftTodayMinutes: 4 * H, aheadMinutes: 0,
    });
  });

  it('when not ahead, required - worked = behind + left today', () => {
    for (const today of [MON, TUE, WED, THU, FRI, SAT]) {
      const w = week(base({ today, workedMinutes: { [MON]: 6 * H, [TUE]: 3 * H, [WED]: 1 * H } }));
      expect(w.aheadMinutes).toBe(0);
      expect(w.requiredMinutes - w.workedMinutes).toBe(w.behindMinutes + w.leftTodayMinutes);
    }
  });

  it('weekend and holiday work still counts as worked', () => {
    expect(week(base({ today: SAT, holidays: [TUE], workedMinutes: { [TUE]: 4 * H, [SAT]: 2 * H } }))).toMatchObject({ requiredMinutes: 28 * H, workedMinutes: 6 * H, behindMinutes: 22 * H, leftTodayMinutes: 0 });
  });

  it('no schedule: nothing is required and scheduleSet is false', () => {
    const result = hoursBehind(base({ schedules: [], workedMinutes: wed }));
    expect(result.scheduleSet).toBe(false);
    expect(result.week).toMatchObject({ requiredMinutes: 0, workedMinutes: 15 * H, behindMinutes: 0, aheadMinutes: 15 * H });
  });

  it('a schedule that starts later than today is not set yet', () => {
    expect(hoursBehind(base({ schedules: [{ effectiveFrom: THU, workingWeekdays: [1, 2, 3, 4, 5], regularMinutesPerDay: 420 }] })).scheduleSet).toBe(false);
  });

  it('a past month is compared with the whole month and has nothing left today', () => {
    const november = hoursPeriod(base({ workedMinutes: { '2026-11-30': 3 * H } }), '2026-11-01', '2026-11-30');
    // November 2026: 21 weekdays.
    expect(november).toMatchObject({ requiredMinutes: 21 * 7 * H, workedMinutes: 3 * H, behindMinutes: 21 * 7 * H - 3 * H, leftTodayMinutes: 0 });
  });

  it('a period after today requires nothing', () => {
    expect(hoursPeriod(base(), '2027-01-01', '2027-01-31')).toMatchObject({ requiredMinutes: 0, workedMinutes: 0, behindMinutes: 0, leftTodayMinutes: 0, aheadMinutes: 0 });
  });

  it('week and month ranges', () => {
    expect(weekRangeOf('2026-12-20')).toEqual({ from: MON, to: '2026-12-20' });
    expect(weekRangeOf(MON)).toEqual({ from: MON, to: '2026-12-20' });
    expect(monthRangeOf('2027-02-14')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(monthRangeOf('2028-02-14')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
});
