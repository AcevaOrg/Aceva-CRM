/**
 * Hours behind (docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md, Part A): how far a person is behind the regular hours of the current week and
 * month, counted up to and including today. One plain function used by the server (GET /attendance/me/hours, the Team month
 * summary) and by demo mode, so every screen shows the same figures.
 *
 * - Required for one day = the regularMinutesPerDay of the schedule in force that day, on a working weekday of that schedule that is
 *   not a public holiday, while the person is employed. Approved leave is taken off (a half day takes half).
 * - Worked = all worked minutes of the days (regular and additional, weekends and holidays too), the running session included.
 * - Gap = required - worked. When the gap is zero or less: behind 0, left today 0, ahead = worked - required. Otherwise today's
 *   not-yet-worked regular time is "left today" (never more than the gap) and the rest is behind.
 *
 * Days are attendance work days 'YYYY-MM-DD' (the day changes at noon Pakistan time). Week = Monday to Sunday, month = calendar month.
 */

const DAY_MS = 86_400_000;

/** One work schedule, as far as the hours need it. */
export interface HoursScheduleInput {
  /** The first day it is in force. */
  effectiveFrom: string;
  /** ISO weekdays, 1 = Monday ... 7 = Sunday. */
  workingWeekdays: readonly number[];
  regularMinutesPerDay: number;
}

export interface HoursBehindInput {
  /** Today's attendance work day. Days after it are never required. */
  today: string;
  /** Every schedule, in any order (each day uses the one in force that day). */
  schedules: readonly HoursScheduleInput[];
  /** Active public holidays. */
  holidays: readonly string[];
  /** APPROVED leave by day: 1 for a full day, 0.5 for a half day. Leave still waiting for approval is left out. */
  leave: Readonly<Record<string, number>>;
  joiningDate: string;
  lastWorkingDay: string | null;
  /** All worked minutes by work day (regular + additional), the running session included. */
  workedMinutes: Readonly<Record<string, number>>;
}

/** One period (a week or a month) counted up to and including today. Whole minutes. */
export interface HoursPeriodView {
  from: string;
  to: string;
  requiredMinutes: number;
  workedMinutes: number;
  behindMinutes: number;
  /** Today's regular time not worked yet: not behind until the work day is over. */
  leftTodayMinutes: number;
  aheadMinutes: number;
}

/** GET /attendance/me/hours: always the CURRENT week and month of the caller. */
export interface MyHoursResponse {
  /** The attendance day GET /attendance/today reports. */
  date: string;
  serverTime: string;
  /** False when no work schedule is in force today: the cards say "No work schedule set". */
  scheduleSet: boolean;
  week: HoursPeriodView;
  month: HoursPeriodView;
}

function addDaysTo(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** ISO weekday of a day: 1 = Monday ... 7 = Sunday. */
function isoWeekdayOf(day: string): number {
  const d = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Monday to Sunday around a day. */
export function weekRangeOf(day: string): { from: string; to: string } {
  const from = addDaysTo(day, 1 - isoWeekdayOf(day));
  return { from, to: addDaysTo(from, 6) };
}

/** The calendar month of a day, first to last day. */
export function monthRangeOf(day: string): { from: string; to: string } {
  const [y, m] = day.split('-').map(Number);
  const from = `${day.slice(0, 7)}-01`;
  const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { from, to };
}

/** The schedule in force on a day: the latest effectiveFrom on or before it (null when none). */
export function scheduleInForceOn(schedules: readonly HoursScheduleInput[], day: string): HoursScheduleInput | null {
  let found: HoursScheduleInput | null = null;
  for (const s of schedules) {
    if (s.effectiveFrom <= day && (!found || s.effectiveFrom >= found.effectiveFrom)) found = s;
  }
  return found;
}

const employedOn = (input: Pick<HoursBehindInput, 'joiningDate' | 'lastWorkingDay'>, day: string) =>
  day >= input.joiningDate && (!input.lastWorkingDay || day <= input.lastWorkingDay);

/** The regular minutes required on one day (0 on weekends, holidays, full leave and days outside the employment). */
export function requiredMinutesOn(input: Omit<HoursBehindInput, 'today' | 'workedMinutes'>, day: string): number {
  if (!employedOn(input, day)) return 0;
  const schedule = scheduleInForceOn(input.schedules, day);
  if (!schedule || !schedule.workingWeekdays.includes(isoWeekdayOf(day))) return 0;
  if (input.holidays.includes(day)) return 0;
  const leave = Math.min(1, Math.max(0, input.leave[day] ?? 0));
  return Math.round(schedule.regularMinutesPerDay * (1 - leave));
}

/** Worked minutes of one day (0 outside the employment). */
function workedOn(input: HoursBehindInput, day: string): number {
  if (!employedOn(input, day)) return 0;
  return Math.max(0, Math.floor(input.workedMinutes[day] ?? 0));
}

/**
 * One period, counted from `from` up to and including the earlier of `to` and today. A period that is over (to < today) is compared
 * with the whole period and has nothing left today; a period that starts after today requires nothing.
 */
export function hoursPeriod(input: HoursBehindInput, from: string, to: string): HoursPeriodView {
  const last = to < input.today ? to : input.today;
  let requiredMinutes = 0;
  let workedMinutes = 0;
  for (let d = from; d <= last; d = addDaysTo(d, 1)) {
    requiredMinutes += requiredMinutesOn(input, d);
    workedMinutes += workedOn(input, d);
  }
  const gap = requiredMinutes - workedMinutes;
  if (gap <= 0) return { from, to, requiredMinutes, workedMinutes, behindMinutes: 0, leftTodayMinutes: 0, aheadMinutes: workedMinutes - requiredMinutes };
  const todayCounts = input.today >= from && input.today <= to;
  const todayShort = todayCounts ? Math.max(0, requiredMinutesOn(input, input.today) - workedOn(input, input.today)) : 0;
  const leftTodayMinutes = Math.min(gap, todayShort);
  return { from, to, requiredMinutes, workedMinutes, behindMinutes: gap - leftTodayMinutes, leftTodayMinutes, aheadMinutes: 0 };
}

/** The current week and month for the cards on My attendance. */
export function hoursBehind(input: HoursBehindInput): { date: string; scheduleSet: boolean; week: HoursPeriodView; month: HoursPeriodView } {
  const week = weekRangeOf(input.today);
  const month = monthRangeOf(input.today);
  return {
    date: input.today,
    scheduleSet: scheduleInForceOn(input.schedules, input.today) !== null,
    week: hoursPeriod(input, week.from, week.to),
    month: hoursPeriod(input, month.from, month.to),
  };
}
