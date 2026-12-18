import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../access/audit.service';
import { SessionHooks, type AttendanceSessionHook } from '../auth/session/session-hooks';
import { SessionService } from '../auth/session/session.service';
import { Clock } from '../common/clock';
import { withDbRules } from '../common/db-rules';
import { dayOf, monthOf } from '../common/pakistan-time';
import { OutboxService } from '../events/outbox.service';
import type { AttendanceSession } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { idleCloseAt } from './attendance-rules';
import { effectiveIn } from './attendance-sessions';
import { AttendanceSessionsService, OPEN_SESSION_WHERE } from './attendance-sessions.service';
import { WorkCalendarService } from './work-calendar.service';

/**
 * Automatic check-out (docs/PLAN-ATTENDANCE-SESSIONS.md 7.6): after MORE than 30 minutes without activity, the person's open
 * attendance session is closed at their LAST activity (never "now", never before the check-in), on the server, whatever happened
 * to their browser. "Activity" is the newest last-active time over all their web sessions (SessionService.lastActivityOf).
 *
 * Called by the sweeper every minute (off when background workers are off) and, ungated, by three hooks: when a web session ends
 * for being idle and before a new one is created at sign-in (both through SessionHooks, registered here), and at the start of a
 * check-in. Whoever notices first closes it; the guarded update makes the others find nothing to do. Runs as the system (actor null).
 */
@Injectable()
export class AttendanceIdleService implements AttendanceSessionHook, OnModuleInit {
  private readonly logger = new Logger('AttendanceIdle');

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: AttendanceSessionsService,
    private readonly calendar: WorkCalendarService,
    private readonly webSessions: SessionService,
    private readonly hooks: SessionHooks,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
  ) {}

  /** Registers this service as the session code's attendance hook (Auth never imports Attendance). */
  onModuleInit(): void {
    this.hooks.register(this);
  }

  /**
   * Closes the person's open session when they have been inactive for more than 30 minutes. Answers whether they still have an
   * open session afterwards. A session in a locked month is never changed (the database refuses it too): the skip is audited once.
   */
  async closeIfIdle(employeeId: string): Promise<{ open: boolean }> {
    const { open } = await this.check(employeeId);
    return { open };
  }

  /**
   * Whether the person has an open attendance session right now, without changing anything (security M2). The 2:00 AM sign-out
   * asks this before it keeps a web session marked "on the clock": the attendance table is the truth, the mark only a hint.
   * One indexed read (the one-open-session index: active, no check-out of either kind).
   */
  async hasOpenSession(employeeId: string): Promise<boolean> {
    const open = await this.prisma.attendanceSession.findFirst({ where: { employeeId, ...OPEN_SESSION_WHERE }, select: { id: true } });
    return open !== null;
  }

  /** closeIfIdle, also saying whether this call closed the session. */
  private async check(employeeId: string): Promise<{ open: boolean; closed: boolean }> {
    const open = await this.sessions.openOf(employeeId);
    if (!open) return { open: false, closed: false };
    const checkIn = effectiveIn(open);
    if (!checkIn) return { open: true, closed: false };
    // "Now" is read BEFORE the last activity, so a request landing between the two reads makes the person look active, never
    // idle: a race errs on "not idle" (review).
    const now = this.clock.now();
    const last = await this.webSessions.lastActivityOf(employeeId);
    const closeAtMs = idleCloseAt({ nowMs: now.getTime(), checkInMs: checkIn.getTime(), lastActivityMs: last ? last.getTime() : null });
    if (closeAtMs === null) return { open: true, closed: false };
    const date = dayOf(open.workDate);
    if (await this.calendar.isMonthLocked(monthOf(date))) {
      // Never changed; it does not keep the person "on the clock" either (locking the month marks such sessions unclosed).
      await this.auditSkip(open, date, now);
      return { open: false, closed: false };
    }
    const closed = await this.closeAt(open, new Date(closeAtMs), last, now);
    // Not closed here: someone else (a check-out, another sweep) closed it a moment earlier. Either way it is no longer open.
    return { open: (await this.sessions.openOf(employeeId)) !== null, closed };
  }

  /** One close: session, header, audit and event in one transaction, then the web sessions are marked off the clock. */
  private async closeAt(open: AttendanceSession, closeAt: Date, last: Date | null, now: Date): Promise<boolean> {
    const date = dayOf(open.workDate);
    const employee = await this.prisma.employee.findUniqueOrThrow({ where: { id: open.employeeId }, select: { empId: true } });
    const closed = await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const result = await this.sessions.close(tx, { session: open, at: closeAt, reason: 'idle', actorId: null, lastActivityAt: last, autoClosedAt: now });
        if (!result.closed) return false;
        const idleMinutes = Math.max(0, Math.floor((now.getTime() - result.at.getTime()) / 60_000));
        await this.audit.record(
          {
            actorId: null,
            action: 'attendance.auto_checked_out',
            targetType: 'attendance_session',
            targetId: open.id,
            details: {
              empId: employee.empId,
              sessionId: open.id,
              date,
              lastActivityAt: last?.toISOString() ?? null,
              closedAt: result.at.toISOString(),
              detectedAt: now.toISOString(),
              idleMinutes,
              // No activity after the check-in at all: closed at the check-in time (0 minutes).
              noActivityAfterCheckIn: !last || last.getTime() <= (effectiveIn(open)?.getTime() ?? 0),
            },
          },
          tx,
        );
        await this.outbox.emit(
          { type: 'attendance.auto_checked_out', actor: 'system', payload: { empId: employee.empId as `ACV-${string}`, date, sessionId: open.id, closedAt: result.at.toISOString(), idleMinutes } },
          tx,
        );
        return true;
      }),
    );
    if (closed) {
      await this.offTheClock(open.employeeId);
      this.logger.log(`Checked out ${employee.empId} automatically (work day ${date}, idle since ${closeAt.toISOString()})`);
    }
    return closed;
  }

  /** The skipped close in a locked month: audited in its own write, once per session (the sweeper runs every minute). */
  private async auditSkip(open: AttendanceSession, date: string, now: Date): Promise<void> {
    const seen = await this.prisma.auditLog.count({ where: { action: 'attendance.auto_check_out_skipped', targetId: open.id } });
    if (seen > 0) return;
    await this.audit.record({
      actorId: null,
      action: 'attendance.auto_check_out_skipped',
      targetType: 'attendance_session',
      targetId: open.id,
      outcome: 'denied',
      reason: 'period_locked',
      details: { sessionId: open.id, date, detectedAt: now.toISOString() },
    });
  }

  /** Marks the person's web sessions off the clock. A failure is logged: it must never undo or block the check-out. */
  private async offTheClock(employeeId: string): Promise<void> {
    try {
      await this.webSessions.setOnTheClock(employeeId, false);
    } catch (error) {
      this.logger.warn(`Could not mark the web sessions off the clock: ${(error as Error).message}`);
    }
  }

  /** Checks every open session once. Returns how many were closed. One person's failure never stops the others. */
  async sweep(): Promise<number> {
    const open = await this.prisma.attendanceSession.findMany({ where: OPEN_SESSION_WHERE, select: { employeeId: true }, distinct: ['employeeId'] });
    let closed = 0;
    for (const { employeeId } of open) {
      try {
        if ((await this.check(employeeId)).closed) closed++;
      } catch (error) {
        this.logger.error(`Idle check failed for one person: ${(error as Error).message}`);
      }
    }
    return closed;
  }
}
