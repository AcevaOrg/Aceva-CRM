import { Injectable, Logger } from '@nestjs/common';
import {
  hoursBehind, hoursPeriod, monthRangeOf, scheduleInForceOn, weekRangeOf,
  type AttendanceMonthResponse, type CheckInWindow, type HoursBehindInput, type MyHoursResponse, type TeamMonthResponse, type TeamTodayResponse,
  type TeamTodayState, type TodayResponse,
} from '@aceva/contracts';
import { SessionService } from '../auth/session/session.service';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { ScopeService } from '../access/scope.service';
import { Clock } from '../common/clock';
import { isUniqueViolation, withDbRules } from '../common/db-rules';
import { addDays, dayOf, daysBetween, dbDate, firstDayOfMonth, lastDayOfMonth, monthOf, pkDate, pkMinuteOfDay, pkMinutesSince } from '../common/pakistan-time';
import type { AttendanceSession } from '../generated/prisma/client';
import { JobRunner } from '../jobs/job-runner.service';
import { PrismaService } from '../prisma/prisma.service';
import { averageClock, checkInAllowedFrom, clockOf, DEFAULT_REGULAR_MINUTES, shiftNow } from './attendance-rules';
import { AttendanceDaysService, type DayEval, type EmployeeSpan, type LoadedPeriod } from './attendance-days.service';
import { lockAttendanceMonth } from './attendance-month-lock';
import { checkInRefusal, effectiveIn, effectiveOut, isOpen } from './attendance-sessions';
import { AttendanceSessionsService, sessionView } from './attendance-sessions.service';
import { badRequest, conflict, forbidden, isOverlapError, notFound, periodLocked, tooManySessions, tooSoonAfterCheckOut } from './errors';
import { type CalendarSlice, scheduleView, WorkCalendarService } from './work-calendar.service';

/**
 * The old "close the day at the end of working hours" job. Retired (docs/PLAN-ATTENDANCE-SESSIONS.md 7.6, D2): nothing is closed
 * because the clock reaches the end of hours any more. Jobs planned before the change still run once and only write an audit row.
 */
export const CLOSE_DAY_JOB = 'attendance.close_day';
/** How far ahead "check-in opens again" is looked for. */
const NEXT_CHECK_IN_DAYS = 31;

/**
 * Check-in, check-out and the attendance views (plan section 11, docs/PLAN-ATTENDANCE-SESSIONS.md). A person checks in and out
 * at any time, many times a day: each check-in opens a work session, each check-out closes it. The work day of a session is the
 * work day of its check-in (WorkCalendarService / CalendarSlice.workDayOf: noon to noon for the 7 PM schedule).
 * The time ALWAYS comes from the server clock; anything the browser sends is ignored.
 */
@Injectable()
export class AttendanceService {
  private readonly logger = new Logger('Attendance');

  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: WorkCalendarService,
    private readonly days: AttendanceDaysService,
    private readonly scope: ScopeService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    private readonly sessions: AttendanceSessionsService,
    private readonly webSessions: SessionService,
  ) {
    this.jobs.register(CLOSE_DAY_JOB, async (payload) => this.closeDay(String(payload.recordId), String(payload.closeAt)));
  }

  today(): string {
    return pkDate(this.clock.now());
  }

  /**
   * Where a moment falls against the OFFICIAL hours, for information only (check-in is allowed at any time; the official hours decide
   * lateness and absence): 'open' inside them, else before, after or a day off. After midnight the tail of last night's overnight
   * shift counts as inside. `slice` must cover yesterday and today.
   */
  private officialWindow(now: Date, slice: CalendarSlice): { date: string; window: CheckInWindow } {
    const calendarDay = pkDate(now);
    const yesterday = addDays(calendarDay, -1);
    const shiftOf = (d: string) => ({ schedule: slice.scheduleOn(d), working: slice.isWorkingDay(d) });
    const shift = shiftNow(pkMinuteOfDay(now), shiftOf(calendarDay), shiftOf(yesterday));
    return { date: shift.dayOffset === -1 ? yesterday : calendarDay, window: shift.window };
  }

  /** Tells the person's web sessions whether they are checked in (the 2:00 AM sign-out waits while they are). Never fails the request. */
  private async onTheClock(employeeId: string, on: boolean): Promise<void> {
    try {
      await this.webSessions.setOnTheClock(employeeId, on);
    } catch (error) {
      this.logger.warn(`Could not mark the web sessions ${on ? 'on' : 'off'} the clock: ${(error as Error).message}`);
    }
  }

  private async officeNetworks(employeeId: string): Promise<string[]> {
    const employee = await this.prisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { officeId: true } });
    const rows = await this.prisma.officeNetwork.findMany({ where: { officeId: employee.officeId, archivedAt: null }, select: { cidr: true } });
    return rows.map((r) => r.cidr);
  }

  // ------------------------------------------------------------------ today

  /** When the official hours start again: later today, or the start of the next working day (information only). */
  private async nextCheckIn(date: string, window: CheckInWindow, todayStartMinute: number | undefined): Promise<TodayResponse['nextCheckIn']> {
    if (window === 'open') return null;
    if (window === 'before_hours' && todayStartMinute !== undefined) return { date, start: clockOf(todayStartMinute) };
    const from = addDays(date, 1);
    const to = addDays(date, NEXT_CHECK_IN_DAYS);
    const slice = await this.calendar.slice(from, to);
    const day = slice.workingDayList(from, to)[0];
    return day ? { date: day, start: clockOf(slice.scheduleOn(day)!.startMinute) } : null;
  }

  /**
   * The person's attendance card. The day is the work day it is now, or the work day of the session still open (a session that
   * runs past noon stays on the day it started). `checkIn` is the first effective check-in, `checkOut` the last check-out.
   */
  async todayFor(actor: Actor, client: RequestInfo): Promise<TodayResponse> {
    const now = this.clock.now();
    const calendarDay = pkDate(now);
    const yesterday = addDays(calendarDay, -1);
    const [slice, open] = await Promise.all([this.calendar.slice(yesterday, calendarDay), this.sessions.openOf(actor.id)]);
    const date = open ? dayOf(open.workDate) : slice.workDayOf(now);
    const official = this.officialWindow(now, slice);
    const [period, lockedMonths] = await Promise.all([this.days.load([actor.id], date, date, calendarDay), this.calendar.lockedMonthsIn(date, date)]);
    const locked = lockedMonths.includes(monthOf(date));
    const employee = period.employees[0];
    const day = this.days.evaluate(period, employee, date);
    const schedule = period.slice.scheduleOn(date);
    const allowed = checkInAllowedFrom(client.ip, !!schedule?.officeOnlyCheckIn, schedule?.officeOnlyCheckIn ? await this.officeNetworks(actor.id) : []);
    // The work day of a new check-in (the open session aside) decides employment and the lock for the check-in button.
    const checkInDay = slice.workDayOf(now);
    const checkInLocked = checkInDay === date ? locked : await this.calendar.isMonthLocked(monthOf(checkInDay));
    const employedForCheckIn = checkInDay >= employee.joiningDate && (!employee.lastWorkingDay || checkInDay <= employee.lastWorkingDay);
    const hours = day.hours ?? { workedMinutes: 0, regularMinutes: 0, additionalMinutes: 0, thresholdMinutes: schedule?.regularMinutesPerDay ?? DEFAULT_REGULAR_MINUTES };
    return {
      empId: actor.empId,
      date,
      serverTime: now.toISOString(),
      workingDay: day.working,
      holiday: day.holiday,
      leave: day.leave ? day.leave.typeName : null,
      schedule: schedule ? scheduleView(schedule) : null,
      checkIn: day.effectiveIn?.toISOString() ?? null,
      checkOut: day.effectiveOut?.toISOString() ?? null,
      lateMinutes: day.lateMinutes,
      missedCheckout: day.missedCheckout,
      status: day.status,
      sessions: day.sessions.map(sessionView),
      openSession: !!open,
      hours,
      liveWorkedMinutes: liveMinutes(day.sessions, now),
      autoCheckouts: day.autoCheckouts,
      canCheckIn: employedForCheckIn && !open && !checkInLocked && allowed,
      canCheckOut: !!open && !locked,
      checkInAllowedHere: allowed,
      checkInWindow: official.window,
      nextCheckIn: await this.nextCheckIn(official.date, official.window, slice.scheduleOn(official.date)?.startMinute),
    };
  }

  /**
   * The caller's hours behind for the CURRENT week (Monday to Sunday) and month, up to and including today (attendance-hours.ts in
   * the contracts). Only the caller's own figures: the route takes no employee. Read only, so a locked month works too.
   * Today is the day GET /attendance/today reports (the open session's work day while one runs).
   */
  async myHours(actor: Actor): Promise<MyHoursResponse> {
    const now = this.clock.now();
    const calendarDay = pkDate(now);
    const [slice, open] = await Promise.all([this.calendar.slice(addDays(calendarDay, -1), calendarDay), this.sessions.openOf(actor.id)]);
    const date = open ? dayOf(open.workDate) : slice.workDayOf(now);
    const week = weekRangeOf(date);
    const month = monthRangeOf(date);
    const from = week.from < month.from ? week.from : month.from;
    // Stored day totals and approved leave are enough; the running session comes from `open`.
    const period = await this.days.load([actor.id], from, date, calendarDay, this.prisma, false);
    const employee = period.employees[0];
    if (!employee) throw notFound('Employee not found');
    const evals = daysBetween(from, date).map((d) => this.days.evaluate(period, employee, d));
    return { ...hoursBehind(hoursInputOf(period, employee, evals, date, now, open)), serverTime: now.toISOString() };
  }

  // ------------------------------------------------------------------ check-in / check-out

  /**
   * Check in now: opens a work session on the work day it is now. Allowed at ANY time (decision Q1); refused only while a session
   * is open, outside the person's employment, in a locked month, from outside the office network when the schedule asks for it,
   * and by the session limits (security M1): 30 sessions a day at most, and not within 30 seconds of the day's last check-out.
   */
  async checkIn(actor: Actor, client: RequestInfo): Promise<TodayResponse> {
    // First, an open session left idle for more than 30 minutes is closed at its last activity (the check-in hook, plan 7.6).
    // Through the session code's guarded call: a failing idle check is logged there and never fails the check-in (review W4).
    await this.webSessions.closeIdleAttendance(actor.id);
    const now = this.clock.now();
    const calendarDay = pkDate(now);
    const [employee, slice] = await Promise.all([
      this.prisma.employee.findUniqueOrThrow({ where: { id: actor.id }, select: { joiningDate: true, lastWorkingDay: true } }),
      this.calendar.slice(addDays(calendarDay, -1), calendarDay),
    ]);
    const date = slice.workDayOf(now);
    if (date < dayOf(employee.joiningDate) || (employee.lastWorkingDay && date > dayOf(employee.lastWorkingDay))) {
      throw badRequest('not_employed', 'You can check in only while you work here');
    }
    if (await this.calendar.isMonthLocked(monthOf(date))) throw periodLocked(monthOf(date));
    if (await this.sessions.openOf(actor.id)) throw conflict('already_checked_in', 'You are already checked in. Check out first');
    const schedule = slice.scheduleOn(date);
    const working = slice.isWorkingDay(date);

    if (schedule?.officeOnlyCheckIn && !checkInAllowedFrom(client.ip, true, await this.officeNetworks(actor.id))) {
      await this.audit.record({ actorId: actor.id, action: 'attendance.check_in_refused', targetType: 'employee', targetId: actor.empId, outcome: 'denied', reason: 'outside_office_network', details: { date }, ...client });
      throw forbidden('outside_office_network', 'Check-in is only allowed from the office network');
    }

    try {
      await withDbRules(() =>
        this.prisma.$transaction(async (tx) => {
          // The month lock first (W5: a lockMonth of this month waits for this check-in, or this check-in sees the month locked).
          await lockAttendanceMonth(tx, monthOf(date), 'shared');
          if (await this.calendar.isMonthLocked(monthOf(date), tx)) throw periodLocked(monthOf(date));
          // The limits read inside the transaction (the one-open-session index keeps a person's check-ins one at a time).
          const refusal = checkInRefusal(await this.sessions.ofDay(actor.id, date, tx), now.getTime());
          if (refusal === 'too_many_sessions') throw tooManySessions();
          if (refusal === 'too_soon_after_check_out') throw tooSoonAfterCheckOut();
          const { session, record } = await this.sessions.open(tx, { employeeId: actor.id, date, at: now, ip: client.ip, actorId: actor.id });
          await this.audit.record(
            { actorId: actor.id, action: 'attendance.checked_in', targetType: 'attendance_record', targetId: record.id, details: { date, sessionId: session.id, lateMinutes: record.lateMinutes, workingDay: working }, ...client },
            tx,
          );
        }),
      );
    } catch (error) {
      // The one-open-session index: two check-ins at the same moment make exactly one session.
      if (isUniqueViolation(error) || isOverlapError(error)) throw conflict('already_checked_in', 'You are already checked in. Check out first');
      throw error;
    }
    await this.onTheClock(actor.id, true);
    return this.todayFor(actor, client);
  }

  /** Check out now: closes the person's one open session, whatever the clock says (it keeps its own work day). */
  async checkOut(actor: Actor, client: RequestInfo): Promise<TodayResponse> {
    const now = this.clock.now();
    const open = await this.sessions.openOf(actor.id);
    if (!open) {
      // Nothing to close. A locked month answers period_locked first, as before sessions (locking the month marks a session
      // that was still open as legacy_unclosed, so "already checked out" would be misleading there). Otherwise say why.
      const date = await this.calendar.workDayOf(now);
      if (await this.calendar.isMonthLocked(monthOf(date))) throw periodLocked(monthOf(date));
      const any = await this.prisma.attendanceSession.count({ where: { employeeId: actor.id, workDate: dbDate(date) } });
      if (any === 0) throw conflict('not_checked_in', 'Check in first');
      throw conflict('already_checked_out', 'You have already checked out');
    }
    const date = dayOf(open.workDate);
    if (await this.calendar.isMonthLocked(monthOf(date))) throw periodLocked(monthOf(date));
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const result = await this.sessions.close(tx, { session: open, at: now, ip: client.ip, reason: 'manual', actorId: actor.id });
        if (!result.closed) throw conflict('already_checked_out', 'You have already checked out');
        await this.audit.record({ actorId: actor.id, action: 'attendance.checked_out', targetType: 'attendance_record', targetId: open.recordId, details: { date, sessionId: open.id }, ...client }, tx);
      }),
    );
    await this.onTheClock(actor.id, false);
    return this.todayFor(actor, client);
  }

  /**
   * The old missed check-out job, retired: it no longer closes anything (nothing is closed because the clock reaches the end of
   * hours, decision D2). A job planned before the change runs once and writes `attendance.close_day_retired`.
   */
  async closeDay(recordId: string, closeAtIso: string): Promise<void> {
    await this.audit.record({ actorId: null, action: 'attendance.close_day_retired', targetType: 'attendance_record', targetId: recordId, details: { plannedCloseAt: closeAtIso } });
  }

  // ------------------------------------------------------------------ views

  /** One person's month. The route's @Scope already checked the reporting line; another person's month also needs attendance.view_team. */
  async month(actor: Actor, target: { id: string; empId: string }, month: string): Promise<AttendanceMonthResponse> {
    if (target.id !== actor.id && !(await this.permissions.can(actor.id, 'attendance.view_team'))) {
      throw forbidden('forbidden', 'You do not have access to this');
    }
    const from = firstDayOfMonth(month);
    const to = lastDayOfMonth(month);
    const today = this.today();
    const period = await this.days.load([target.id], from, to, today);
    const employee = period.employees[0];
    if (!employee) throw notFound('Employee not found');
    const evals = daysBetween(from, to).map((d) => this.days.evaluate(period, employee, d));
    const totals = { workingDays: 0, present: 0, late: 0, leave: 0, absent: 0, missedCheckouts: 0, autoCheckouts: 0, workedMinutes: 0, regularMinutes: 0, additionalMinutes: 0 };
    for (const d of evals) {
      if (!d.employed) continue;
      if (d.missedCheckout) totals.missedCheckouts++;
      // Hours count on every day, weekends and holidays included (decision Q3).
      totals.autoCheckouts += d.autoCheckouts;
      totals.workedMinutes += d.hours?.workedMinutes ?? 0;
      totals.regularMinutes += d.hours?.regularMinutes ?? 0;
      totals.additionalMinutes += d.hours?.additionalMinutes ?? 0;
      if (!d.working) continue;
      totals.workingDays++;
      if (d.effectiveIn) totals.present++;
      if (d.effectiveIn && d.lateMinutes > 0) totals.late++;
      if (d.leave) totals.leave += d.leave.fraction;
      if (d.status === 'absent') totals.absent++;
    }
    return {
      empId: employee.empId,
      month,
      locked: await this.calendar.isMonthLocked(month),
      days: evals.map((d) => this.days.view(period, employee, d)),
      totals,
    };
  }

  private async peopleBelow(actorId: string, from: string, to: string): Promise<string[]> {
    const rows = await this.prisma.employee.findMany({
      where: {
        ...this.scope.employeeWhere(actorId, 'below'),
        joiningDate: { lte: dbDate(to) },
        OR: [{ lastWorkingDay: null }, { lastWorkingDay: { gte: dbDate(from) } }],
      },
      select: { id: true },
      orderBy: { empId: 'asc' },
    });
    return rows.map((r) => r.id);
  }

  /** Who is in today (or on `date`) among the people below the caller. */
  async teamToday(actor: Actor, date?: string): Promise<TeamTodayResponse> {
    const today = this.today();
    // By default the attendance work day it is now: until noon that is still yesterday on the 7 PM schedule.
    const day = date ?? (await this.calendar.workDayOf(this.clock.now()));
    if (day > today) throw badRequest('future_date', 'Choose today or a past day');
    const ids = await this.peopleBelow(actor.id, day, day);
    const period = await this.days.load(ids, day, day, today);
    const rows = period.employees.map((e) => {
      const d = this.days.evaluate(period, e, day);
      let state: TeamTodayState;
      // At work now only with an open session. Any other day with a check-in is no longer at work: checked out, or a session
      // never closed (legacy_unclosed, no check-out) that reads as checked out too, never as "in" (gap a; no new state needed).
      if (d.open) state = d.lateMinutes > 0 ? 'late' : 'in';
      else if (d.effectiveIn) state = 'checked_out';
      else if (d.leave) state = 'leave';
      else if (!d.working) state = 'off';
      else state = 'not_in';
      return {
        empId: e.empId,
        name: e.fullName,
        state,
        checkIn: d.effectiveIn?.toISOString() ?? null,
        checkOut: d.effectiveOut?.toISOString() ?? null,
        firstLogin: this.days.firstLogin(period, e.id, day)?.toISOString() ?? null,
        lateMinutes: d.lateMinutes,
        leaveTypeName: d.leave?.typeName ?? null,
        workedMinutes: d.hours?.workedMinutes ?? 0,
      };
    });
    return { date: day, workingDay: period.slice.isWorkingDay(day), rows };
  }

  /** The month table for the people below the caller, with first login next to check-in (plan: gaps are easy to spot). */
  async teamMonth(actor: Actor, month: string): Promise<TeamMonthResponse> {
    const from = firstDayOfMonth(month);
    const to = lastDayOfMonth(month);
    const today = this.today();
    const ids = await this.peopleBelow(actor.id, from, to);
    const period = await this.days.load(ids, from, to, today);
    const now = this.clock.now();
    const workDay = period.slice.workDayOf(now);
    return {
      month,
      monthWorkingDays: period.slice.workingDayList(from, to).length,
      rows: period.employees.map((e) => this.teamRow(period, e, now, workDay)),
    };
  }

  private teamRow(period: LoadedPeriod, e: EmployeeSpan, now: Date, workDay: string) {
    const row = {
      empId: e.empId,
      name: e.fullName,
      present: 0,
      late: 0,
      leave: 0,
      absent: 0,
      missedCheckouts: 0,
      autoCheckouts: 0,
      workedMinutes: 0,
      regularMinutes: 0,
      additionalMinutes: 0,
      workingDays: 0,
      avgCheckIn: null as string | null,
      avgLoginGapMin: null as number | null,
      behindMinutes: null as number | null,
    };
    const checkIns: number[] = [];
    const gaps: number[] = [];
    const lastCounted = period.to < period.today ? period.to : period.today;
    const evals: DayEval[] = [];
    for (let d = period.from; d <= period.to; d = addDays(d, 1)) {
      const day = this.days.evaluate(period, e, d);
      evals.push(day);
      if (!day.employed) continue;
      if (day.missedCheckout) row.missedCheckouts++;
      row.autoCheckouts += day.autoCheckouts;
      row.workedMinutes += day.hours?.workedMinutes ?? 0;
      row.regularMinutes += day.hours?.regularMinutes ?? 0;
      row.additionalMinutes += day.hours?.additionalMinutes ?? 0;
      if (!day.working) continue;
      if (d <= lastCounted) row.workingDays++;
      if (day.effectiveIn) {
        row.present++;
        checkIns.push(pkMinutesSince(d, day.effectiveIn));
        const login = this.days.firstLogin(period, e.id, d);
        if (login) gaps.push(Math.round((login.getTime() - day.effectiveIn.getTime()) / 60_000));
      }
      if (day.effectiveIn && day.lateMinutes > 0) row.late++;
      if (day.leave) row.leave += day.leave.fraction;
      if (day.status === 'absent') row.absent++;
    }
    row.avgCheckIn = averageClock(checkIns);
    row.avgLoginGapMin = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null;
    row.behindMinutes = this.teamBehind(period, e, evals, now, workDay);
    return row;
  }

  /**
   * "Behind (month)" for one person in the team summary: the same calculation as their own Monthly hours behind card. The current
   * month counts up to today (the open session's work day while one runs, as on their own screen); a past month the whole month.
   * A month that has not started yet by the work day (the 1st of a month from 2 AM to noon) owes nothing yet: 0.
   * Null when no work schedule is in force.
   */
  private teamBehind(period: LoadedPeriod, e: EmployeeSpan, evals: DayEval[], now: Date, workDay: string): number | null {
    const openDay = evals.find((d) => d.open && d.date <= workDay);
    const open = openDay?.sessions.find(isOpen) ?? null;
    const today = openDay ? openDay.date : workDay;
    const input = hoursInputOf(period, e, evals, today, now, open);
    const lastCounted = period.to < today ? period.to : today;
    if (lastCounted < period.from) return scheduleInForceOn(input.schedules, period.from) ? 0 : null;
    if (!scheduleInForceOn(input.schedules, lastCounted)) return null;
    return hoursPeriod(input, period.from, period.to).behindMinutes;
  }
}

/**
 * The input of the hours-behind calculation (attendance-hours.ts) for one person: every schedule, the loaded holidays, approved leave
 * and the stored worked minutes of the evaluated days, plus the running session (`open`) up to `now`, on its own work day.
 */
function hoursInputOf(period: LoadedPeriod, employee: EmployeeSpan, evals: readonly DayEval[], today: string, now: Date, open: AttendanceSession | null): HoursBehindInput {
  const leave: Record<string, number> = {};
  const workedMinutes: Record<string, number> = {};
  for (const d of evals) {
    if (d.leave) leave[d.date] = d.leave.fraction;
    if (d.hours?.workedMinutes) workedMinutes[d.date] = d.hours.workedMinutes;
  }
  const since = open ? effectiveIn(open) : null;
  if (open && since && isOpen(open)) {
    const day = dayOf(open.workDate);
    workedMinutes[day] = (workedMinutes[day] ?? 0) + Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  }
  return {
    today,
    schedules: period.slice.schedules.map((s) => ({ effectiveFrom: dayOf(s.effectiveFrom), workingWeekdays: s.workingWeekdays, regularMinutesPerDay: s.regularMinutesPerDay })),
    holidays: [...period.slice.holidays.keys()],
    leave,
    joiningDate: employee.joiningDate,
    lastWorkingDay: employee.lastWorkingDay,
    workedMinutes,
  };
}

/**
 * Worked minutes of a day INCLUDING the running session up to `now`, for the card only (never stored): the closed sessions'
 * milliseconds plus the open one's, rounded down once.
 */
function liveMinutes(sessions: readonly AttendanceSession[], now: Date): number {
  let ms = 0;
  for (const s of sessions) {
    if (s.state === 'legacy_unclosed') continue;
    const from = effectiveIn(s);
    if (!from) continue;
    const to = effectiveOut(s) ?? now;
    ms += Math.max(0, to.getTime() - from.getTime());
  }
  return Math.floor(ms / 60_000);
}
