import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import { AuditService } from '../access/audit.service';
import { SessionService } from '../auth/session/session.service';
import { Clock } from '../common/clock';
import { dec, Decimal, ZERO } from '../common/money';
import { addDays, dayOf, dbDate, firstDayOfMonth, lastDayOfMonth, MONTH_PATTERN, pkDate } from '../common/pakistan-time';
import { PrismaService } from '../prisma/prisma.service';
import { AttendanceDaysService } from './attendance-days.service';
import { lockAttendanceMonth } from './attendance-month-lock';
import { AttendancePayrollPort, type AttendanceMonthSummary } from './attendance-payroll.port';
import { headerFrom } from './attendance-sessions';
import { OPEN_SESSION_WHERE } from './attendance-sessions.service';
import { WorkCalendarService } from './work-calendar.service';

/**
 * The real M7 implementation of the payroll port (Track A). Module 8 reads attendance only through this, so payroll never
 * re-implements attendance rules. The day rules are the same ones the attendance screens use (AttendanceDaysService).
 */
@Injectable()
export class AttendancePayrollAdapter extends AttendancePayrollPort {
  private readonly logger = new Logger('AttendancePayroll');

  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: WorkCalendarService,
    private readonly days: AttendanceDaysService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly webSessions: SessionService,
  ) {
    super();
  }

  async workingDays(from: string, to: string): Promise<number> {
    return this.calendar.workingDays(from, to);
  }

  async isMonthLocked(month: string): Promise<boolean> {
    return this.calendar.isMonthLocked(month);
  }

  async lockMonth(month: string, actorId: string, tx: Prisma.TransactionClient): Promise<void> {
    if (!MONTH_PATTERN.test(month)) throw new Error(`Not a month: ${month}`);
    // Plan 7.6, "H4 rule": a session of this month that is still open would otherwise stay open for ever (the lock freezes it)
    // and block the person's next check-in. So, in this transaction and BEFORE the lock row is written, it becomes
    // `legacy_unclosed` (0 hours until a payroll adjustment fixes it) and its day totals are rewritten. Idempotent: once the
    // month is locked there is nothing open left in it (and the database refuses any change to it anyway).
    // The month lock, exclusive (review W5): a check-in or correction of this month already running finishes first (its session
    // is then seen below), and any new one waits for this transaction and then finds the month locked. See attendance-month-lock.ts.
    await lockAttendanceMonth(tx, month, 'exclusive');
    const alreadyLocked = await tx.attendancePeriod.findUnique({ where: { month }, select: { month: true } });
    const unclosed = alreadyLocked ? [] : await this.unclosePendingSessions(month, actorId, tx);
    // Their web sessions are marked off the clock once this transaction commits (security M2). Not awaited: it waits for the commit.
    if (unclosed.length) void this.offTheClockAfterCommit(month, unclosed);
    const created = await tx.attendancePeriod.createMany({ data: [{ month, lockedBy: actorId, lockedAt: this.clock.now() }], skipDuplicates: true });
    if (created.count > 0) {
      await this.audit.record({ actorId, action: 'attendance.month_locked', targetType: 'attendance_period', targetId: month, details: { month } }, tx);
    }
  }

  /**
   * After the caller's transaction ends, marks the web sessions of the people whose session lockMonth unclosed as off the clock.
   * lockMonth runs inside the caller's transaction and has no commit hook, so this waits for the month lock that transaction
   * holds exclusively until it commits or rolls back (one short statement on its own connection, nothing held meanwhile). Then
   * each person is marked off only if they really have no open session (so a rolled-back lock changes nothing). Every error is
   * logged and swallowed: the mark is only a hint (the 2:00 AM sign-out asks hasOpenSession), and it must never fail the lock.
   */
  private async offTheClockAfterCommit(month: string, employeeIds: string[]): Promise<void> {
    try {
      await lockAttendanceMonth(this.prisma, month, 'shared');
      for (const employeeId of employeeIds) {
        try {
          const open = await this.prisma.attendanceSession.findFirst({ where: { employeeId, ...OPEN_SESSION_WHERE }, select: { id: true } });
          if (!open) await this.webSessions.setOnTheClock(employeeId, false);
        } catch (error) {
          this.logger.warn(`Could not mark the web sessions off the clock after the ${month} lock: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      this.logger.warn(`Could not wait for the ${month} lock to commit: ${(error as Error).message}`);
    }
  }

  /**
   * Moves every still-open session whose work day is in `month` to `legacy_unclosed`, rewrites its day header and audits it.
   * Returns the employee ids whose session it moved.
   */
  private async unclosePendingSessions(month: string, actorId: string, tx: Prisma.TransactionClient): Promise<string[]> {
    const open = await tx.attendanceSession.findMany({
      where: {
        workDate: { gte: dbDate(firstDayOfMonth(month)), lte: dbDate(lastDayOfMonth(month)) },
        state: 'active',
        checkOutAt: null,
        correctedCheckOutAt: null,
      },
      select: { id: true, recordId: true, workDate: true, employeeId: true, employee: { select: { empId: true } } },
      orderBy: { workDate: 'asc' },
    });
    const now = this.clock.now();
    const moved: string[] = [];
    for (const s of open) {
      // Guarded: a check-out that wins the race leaves nothing to do here.
      const changed = await tx.attendanceSession.updateMany({
        where: { id: s.id, state: 'active', checkOutAt: null, correctedCheckOutAt: null },
        data: { state: 'legacy_unclosed', updatedBy: actorId, updatedAt: now },
      });
      if (!changed.count) continue;
      moved.push(s.employeeId);
      // The day header comes from the one header rule (headerFrom): the unclosed session counts 0 minutes and is not "open".
      const day = await tx.attendanceRecord.findUniqueOrThrow({ where: { id: s.recordId }, select: { regularThresholdMinutes: true, sessions: true } });
      await tx.attendanceRecord.update({ where: { id: s.recordId }, data: { ...headerFrom(day.sessions, day.regularThresholdMinutes), updatedBy: actorId } });
      await this.audit.record(
        {
          actorId,
          action: 'attendance.session_unclosed_at_lock',
          targetType: 'attendance_session',
          targetId: s.id,
          details: { sessionId: s.id, empId: s.employee.empId, workDate: dayOf(s.workDate) },
        },
        tx,
      );
    }
    return moved;
  }

  async monthSummary(month: string, employeeIds: string[], tx?: Prisma.TransactionClient): Promise<AttendanceMonthSummary[]> {
    if (!MONTH_PATTERN.test(month)) throw new Error(`Not a month: ${month}`);
    if (!employeeIds.length) return [];
    const db = tx ?? this.prisma;
    const from = firstDayOfMonth(month);
    const to = lastDayOfMonth(month);
    const period = await this.days.load(employeeIds, from, to, pkDate(this.clock.now()), db, false);
    const monthWorkingDays = period.slice.workingDayList(from, to);
    const byId = new Map(period.employees.map((e) => [e.id, e]));

    return employeeIds
      .filter((id) => byId.has(id))
      .map((id) => {
        const employee = byId.get(id)!;
        let presentDays = 0;
        let lateDays = 0;
        let absentDays = 0;
        let missedCheckouts = 0;
        let paidLeaveDays: Decimal = ZERO;
        let unpaidLeaveDays: Decimal = ZERO;
        // Hours (information only): the stored day totals, every work day of employment, weekends and holidays included (plan 7.4).
        let regularMinutes = 0;
        let additionalMinutes = 0;
        let autoCheckouts = 0;
        for (let d = from; d <= to; d = addDays(d, 1)) {
          const day = this.days.evaluate(period, employee, d);
          if (!day.employed) continue;
          if (day.record) {
            regularMinutes += day.record.regularMinutes;
            additionalMinutes += day.record.additionalMinutes;
            autoCheckouts += day.record.autoCheckoutCount;
          }
          if (day.missedCheckout) missedCheckouts++;
          if (!day.working) continue;
          if (day.effectiveIn) {
            presentDays++;
            if (day.lateMinutes > 0) lateDays++;
          }
          if (day.leave) {
            if (day.leave.paid) paidLeaveDays = paidLeaveDays.plus(dec(day.leave.fraction));
            else unpaidLeaveDays = unpaidLeaveDays.plus(dec(day.leave.fraction));
          } else if (!day.effectiveIn && d < period.today) {
            absentDays++;
          }
        }
        return {
          employeeId: id,
          empId: employee.empId,
          workingDays: monthWorkingDays.length,
          presentDays,
          lateDays,
          absentDays,
          missedCheckouts,
          paidLeaveDays,
          unpaidLeaveDays,
          regularMinutes,
          additionalMinutes,
          autoCheckouts,
        };
      });
  }
}
