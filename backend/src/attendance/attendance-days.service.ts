import { Injectable } from '@nestjs/common';
import type { AttendanceDayStatus, AttendanceDayView, DayHoursView } from '@aceva/contracts';
import type { AttendanceRecord, AttendanceSession } from '../generated/prisma/client';
import { Clock } from '../common/clock';
import { addDays, dayOf, daysBetween, dbDate } from '../common/pakistan-time';
import { PrismaService } from '../prisma/prisma.service';
import { hoursOf, sessionView, sortSessions } from './attendance-sessions.service';
import { CalendarSlice, type Db, WorkCalendarService } from './work-calendar.service';

export interface EmployeeSpan {
  id: string;
  empId: string;
  fullName: string;
  joiningDate: string;
  lastWorkingDay: string | null;
}

export interface DayLeave {
  requestId: string;
  typeName: string;
  paid: boolean;
  halfDay: boolean;
  /** 1, or 0.5 for a half day. */
  fraction: number;
}

export interface DayEval {
  date: string;
  employed: boolean;
  working: boolean;
  weekend: boolean;
  holiday: string | null;
  record: AttendanceRecord | null;
  /** The day's sessions, oldest first (empty when none, or when the period was loaded without them). */
  sessions: AttendanceSession[];
  /** The first effective check-in of the day (the header's first_in_at). */
  effectiveIn: Date | null;
  /** The last effective check-out (null while a session is open). */
  effectiveOut: Date | null;
  /** A session of this day is open now. */
  open: boolean;
  /** Stored hours of the closed sessions (null with no record). Information only. */
  hours: DayHoursView | null;
  /** Sessions closed by the 30-minute inactivity rule (never missed check-outs, never change the status). */
  autoCheckouts: number;
  lateMinutes: number;
  /** The system closed the day and no correction replaced the check-out. */
  missedCheckout: boolean;
  /** Approved leave on this day (only on working days). */
  leave: DayLeave | null;
  status: AttendanceDayStatus;
  note: string | null;
}

export interface LoadedPeriod {
  from: string;
  to: string;
  today: string;
  slice: CalendarSlice;
  employees: EmployeeSpan[];
  records: Map<string, AttendanceRecord>;
  /** Sessions by day record id, oldest first (empty when loaded without extras). */
  sessions: Map<string, AttendanceSession[]>;
  /** Approved leave by employee id and day. */
  leaves: Map<string, DayLeave>;
  /** Earliest web sign-in by employee id and attendance work day. */
  firstLogins: Map<string, Date>;
  /** Latest correction by employee id and day. */
  corrections: Map<string, { id: string; status: 'pending' | 'approved' | 'rejected' | 'cancelled' }>;
}

const key = (employeeId: string, day: string) => `${employeeId}|${day}`;

/**
 * Reads everything needed to evaluate attendance for some people over some days, and evaluates each day the same way for the
 * month view, the team boards and the payroll port, so the numbers always agree.
 */
@Injectable()
export class AttendanceDaysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: WorkCalendarService,
    private readonly clock: Clock,
  ) {}

  /**
   * The attendance work day it is now. A work day is over (people can be absent from it) only when the next one has started:
   * noon the day after for the 7 PM schedule, so nobody is absent before then (docs/PLAN-ATTENDANCE-SESSIONS.md 7.5).
   */
  workDayNow(slice: CalendarSlice): string {
    return slice.workDayOf(this.clock.now());
  }

  async load(employeeIds: string[], from: string, to: string, today: string, db: Db = this.prisma, extras = true): Promise<LoadedPeriod> {
    const [slice, people, records, leaves, logins, corrections, sessions] = await Promise.all([
      this.calendar.slice(from, to, db),
      db.employee.findMany({
        where: { id: { in: employeeIds } },
        select: { id: true, empId: true, fullName: true, joiningDate: true, lastWorkingDay: true },
        orderBy: { empId: 'asc' },
      }),
      db.attendanceRecord.findMany({ where: { employeeId: { in: employeeIds }, workDate: { gte: dbDate(from), lte: dbDate(to) } } }),
      db.leaveRequest.findMany({
        where: { employeeId: { in: employeeIds }, status: 'approved', fromDate: { lte: dbDate(to) }, toDate: { gte: dbDate(from) } },
        select: { id: true, employeeId: true, fromDate: true, toDate: true, halfDay: true, leaveType: { select: { name: true, paid: true } } },
      }),
      // Sign-ins of the work days: from noon (or an old schedule's start) before `from` to the start of the day after `to`, with a
      // day of margin on each side; each is placed on its work day below.
      extras
        ? db.session.findMany({
            where: { employeeId: { in: employeeIds }, createdAt: { gte: new Date(dbDate(from).getTime() - 86_400_000), lt: new Date(dbDate(addDays(to, 2)).getTime()) } },
            select: { employeeId: true, createdAt: true },
          })
        : Promise.resolve([]),
      extras
        ? db.attendanceCorrection.findMany({
            where: { employeeId: { in: employeeIds }, workDate: { gte: dbDate(from), lte: dbDate(to) } },
            select: { id: true, employeeId: true, workDate: true, status: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve([]),
      extras ? db.attendanceSession.findMany({ where: { employeeId: { in: employeeIds }, workDate: { gte: dbDate(from), lte: dbDate(to) } } }) : Promise.resolve([]),
    ]);

    const period: LoadedPeriod = {
      from,
      to,
      today,
      slice,
      employees: people.map((p) => ({
        id: p.id,
        empId: p.empId,
        fullName: p.fullName,
        joiningDate: dayOf(p.joiningDate),
        lastWorkingDay: p.lastWorkingDay ? dayOf(p.lastWorkingDay) : null,
      })),
      records: new Map(records.map((r) => [key(r.employeeId, dayOf(r.workDate)), r])),
      sessions: new Map(),
      leaves: new Map(),
      firstLogins: new Map(),
      corrections: new Map(),
    };
    for (const l of leaves) {
      const start = dayOf(l.fromDate) < from ? from : dayOf(l.fromDate);
      const end = dayOf(l.toDate) > to ? to : dayOf(l.toDate);
      for (const d of daysBetween(start, end)) {
        if (!slice.isWorkingDay(d)) continue;
        period.leaves.set(key(l.employeeId, d), { requestId: l.id, typeName: l.leaveType.name, paid: l.leaveType.paid, halfDay: l.halfDay, fraction: l.halfDay ? 0.5 : 1 });
      }
    }
    for (const s of logins) {
      const day = slice.workDayOf(s.createdAt);
      if (day < from || day > to) continue;
      const k = key(s.employeeId, day);
      const seen = period.firstLogins.get(k);
      if (!seen || s.createdAt < seen) period.firstLogins.set(k, s.createdAt);
    }
    const byRecord = new Map<string, AttendanceSession[]>();
    for (const s of sessions) byRecord.set(s.recordId, [...(byRecord.get(s.recordId) ?? []), s]);
    for (const [recordId, list] of byRecord) period.sessions.set(recordId, sortSessions(list));
    for (const c of corrections) period.corrections.set(key(c.employeeId, dayOf(c.workDate)), { id: c.id, status: c.status });
    return period;
  }

  /** One day of one person. */
  evaluate(period: LoadedPeriod, employee: EmployeeSpan, date: string): DayEval {
    const { slice, today } = period;
    const working = slice.isWorkingDay(date);
    const weekend = slice.isWeekend(date);
    const holiday = slice.holiday(date);
    const employed = date >= employee.joiningDate && (!employee.lastWorkingDay || date <= employee.lastWorkingDay);
    const record = employed ? (period.records.get(key(employee.id, date)) ?? null) : null;
    const leave = employed ? (period.leaves.get(key(employee.id, date)) ?? null) : null;
    const sessions = record ? (period.sessions.get(record.id) ?? []) : [];
    // The header (written with every session change) says when the day started and ended; a row the header was never written
    // for falls back to its own original and corrected times.
    const open = !!record && record.openSession;
    const effectiveIn = record ? (record.firstInAt ?? record.correctedCheckInAt ?? record.checkInAt) : null;
    const effectiveOut = !record || open ? null : (record.lastOutAt ?? record.correctedCheckOutAt ?? record.checkOutAt);
    // Only the old 2:00 AM close set this flag; automatic check-outs never do (decision D3).
    const missedCheckout = !!record && record.missedCheckout && !record.correctedCheckOutAt;
    const lateMinutes = effectiveIn && working ? record!.lateMinutes : 0;

    let status: AttendanceDayStatus;
    let note: string | null = holiday;
    if (!employed) {
      status = 'future';
      note = date < employee.joiningDate ? 'Not yet joined' : 'Left the company';
    } else if (effectiveIn) {
      status = missedCheckout ? 'missed_checkout' : lateMinutes > 0 ? 'late' : 'on_time';
      if (leave) note = leave.halfDay ? `${leave.typeName} (half day)` : leave.typeName;
      else if (!working) note = holiday ?? 'Weekend';
    } else if (leave) {
      status = 'leave';
      note = leave.halfDay ? `${leave.typeName} (half day)` : leave.typeName;
    } else if (holiday) {
      status = 'holiday';
    } else if (!working) {
      status = 'weekend';
    } else if (date >= today || date >= this.workDayNow(slice)) {
      // The work day is not over yet (it ends where the next one starts): "not in yet", not absent.
      status = 'future';
    } else {
      status = 'absent';
    }
    const hours = record ? hoursOf(record) : null;
    const autoCheckouts = record?.autoCheckoutCount ?? 0;
    return { date, employed, working, weekend, holiday, record, sessions, effectiveIn, effectiveOut, open, hours, autoCheckouts, lateMinutes, missedCheckout, leave, status, note };
  }

  view(period: LoadedPeriod, employee: EmployeeSpan, day: DayEval): AttendanceDayView {
    const r = day.record;
    const corrected = !!r && (r.correctedCheckInAt !== null || r.correctedCheckOutAt !== null || day.sessions.some((s) => s.correctedCheckInAt !== null || s.correctedCheckOutAt !== null));
    const correction = period.corrections.get(key(employee.id, day.date)) ?? null;
    return {
      empId: employee.empId,
      date: day.date,
      status: day.status,
      checkIn: day.effectiveIn?.toISOString() ?? null,
      checkOut: day.effectiveOut?.toISOString() ?? null,
      original: corrected ? { checkIn: r!.checkInAt?.toISOString() ?? null, checkOut: r!.checkOutAt?.toISOString() ?? null } : null,
      lateMinutes: day.lateMinutes,
      missedCheckout: day.missedCheckout,
      firstLogin: period.firstLogins.get(key(employee.id, day.date))?.toISOString() ?? null,
      correctionId: correction?.id ?? null,
      correctionStatus: correction?.status ?? null,
      note: day.note,
      sessions: day.sessions.map(sessionView),
      hours: day.effectiveIn ? day.hours : null,
      autoCheckouts: day.autoCheckouts,
    };
  }

  firstLogin(period: LoadedPeriod, employeeId: string, day: string): Date | null {
    return period.firstLogins.get(key(employeeId, day)) ?? null;
  }
}
