import { Injectable } from '@nestjs/common';
import type { AttendanceSessionView, DayHoursView } from '@aceva/contracts';
import { dayOf, dbDate, pkMinutesSince } from '../common/pakistan-time';
import type { AttendanceRecord, AttendanceSession, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_REGULAR_MINUTES, lateMinutesFor } from './attendance-rules';
import { effectiveIn, effectiveOut, headerFrom, isOpen, sessionMinutes, type DayHeader } from './attendance-sessions';
import { type Db, WorkCalendarService } from './work-calendar.service';

type Tx = Prisma.TransactionClient;

/** The one open session of a person: active, no check-out (original or corrected). */
export const OPEN_SESSION_WHERE = { checkOutAt: null, correctedCheckOutAt: null, state: 'active' } as const;

/** Sessions oldest first by their effective check-in (a session added by a correction has only a corrected check-in). */
export function sortSessions<T extends AttendanceSession>(sessions: readonly T[]): T[] {
  const at = (s: AttendanceSession) => (effectiveIn(s) ?? s.createdAt).getTime();
  return [...sessions].sort((a, b) => at(a) - at(b) || a.createdAt.getTime() - b.createdAt.getTime());
}

/** A session as the API shows it (no IP addresses, ever). */
export function sessionView(s: AttendanceSession): AttendanceSessionView {
  const corrected = s.correctedCheckInAt !== null || s.correctedCheckOutAt !== null;
  return {
    id: s.id,
    checkIn: effectiveIn(s)?.toISOString() ?? null,
    checkOut: effectiveOut(s)?.toISOString() ?? null,
    original: corrected ? { checkIn: s.checkInAt?.toISOString() ?? null, checkOut: s.checkOutAt?.toISOString() ?? null } : null,
    origin: s.origin,
    closeReason: s.closeReason,
    open: isOpen(s),
    unclosed: s.state === 'legacy_unclosed',
    lastActivityAt: s.closeReason === 'idle' ? (s.lastActivityAt?.toISOString() ?? null) : null,
    minutes: sessionMinutes(s),
  };
}

/** The stored hours of a day header. */
export function hoursOf(record: Pick<AttendanceRecord, 'workedMinutes' | 'regularMinutes' | 'additionalMinutes' | 'regularThresholdMinutes'>): DayHoursView {
  return {
    workedMinutes: record.workedMinutes,
    regularMinutes: record.regularMinutes,
    additionalMinutes: record.additionalMinutes,
    thresholdMinutes: record.regularThresholdMinutes ?? DEFAULT_REGULAR_MINUTES,
  };
}

/**
 * Writes attendance sessions and keeps the day header (attendance_records) equal to headerFrom(sessions), always in the SAME
 * transaction as the session change (docs/PLAN-ATTENDANCE-SESSIONS.md 7.3). The header's original check_in_at / check_out_at are
 * the FIRST session's original times: written once and never rewritten (the database trigger forbids it anyway).
 * The callers (check-in/out, the idle check-out, corrections) do the permission, lock and audit work; this class only writes.
 */
@Injectable()
export class AttendanceSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: WorkCalendarService,
  ) {}

  /** The person's open session, if any (whatever its work day). */
  openOf(employeeId: string, db: Db = this.prisma): Promise<AttendanceSession | null> {
    return db.attendanceSession.findFirst({ where: { employeeId, ...OPEN_SESSION_WHERE }, orderBy: { createdAt: 'desc' } });
  }

  /** The sessions of one work day, oldest first. */
  async ofDay(employeeId: string, date: string, db: Db = this.prisma): Promise<AttendanceSession[]> {
    return sortSessions(await db.attendanceSession.findMany({ where: { employeeId, workDate: dbDate(date) } }));
  }

  /**
   * The day header row for a person and work day, created when missing. A new header fixes the day's regular-minutes threshold
   * from the schedule in force that day (420 with none) and its schedule id; neither changes afterwards (M1).
   * A header that already exists WITHOUT a threshold (made before sessions, for example by a leave or an old correction) gets
   * it here when its first session is about to be written; a header that already has sessions keeps what it has.
   */
  async ensureRecord(tx: Tx, employeeId: string, date: string, actorId: string | null): Promise<AttendanceRecord> {
    const existing = await tx.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId, workDate: dbDate(date) } } });
    if (existing) {
      if (existing.regularThresholdMinutes !== null || (await tx.attendanceSession.count({ where: { recordId: existing.id } })) > 0) return existing;
      const schedule = await this.calendar.scheduleOn(date, tx);
      await tx.attendanceRecord.updateMany({
        where: { id: existing.id, regularThresholdMinutes: null },
        data: { regularThresholdMinutes: schedule?.regularMinutesPerDay ?? DEFAULT_REGULAR_MINUTES, scheduleId: existing.scheduleId ?? schedule?.id ?? null, updatedBy: actorId },
      });
      return tx.attendanceRecord.findUniqueOrThrow({ where: { id: existing.id } });
    }
    const schedule = await this.calendar.scheduleOn(date, tx);
    return tx.attendanceRecord.create({
      data: {
        employeeId,
        workDate: dbDate(date),
        scheduleId: schedule?.id ?? null,
        regularThresholdMinutes: schedule?.regularMinutesPerDay ?? DEFAULT_REGULAR_MINUTES,
        createdBy: actorId,
      },
    });
  }

  /**
   * Opens a live session (the check-in button) on work day `date` at `at`. The day's original check-in is filled once, from its
   * first live session. The one-open-session index refuses a second open session (the caller maps that to already_checked_in).
   */
  async open(tx: Tx, input: { employeeId: string; date: string; at: Date; ip: string | null; actorId: string }): Promise<{ session: AttendanceSession; record: AttendanceRecord }> {
    const record = await this.ensureRecord(tx, input.employeeId, input.date, input.actorId);
    if (record.checkInAt === null) {
      await tx.attendanceRecord.updateMany({ where: { id: record.id, checkInAt: null }, data: { checkInAt: input.at, checkInIp: input.ip, updatedBy: input.actorId } });
    }
    const session = await tx.attendanceSession.create({
      data: {
        employeeId: input.employeeId,
        recordId: record.id,
        workDate: dbDate(input.date),
        checkInAt: input.at,
        checkInIp: input.ip,
        origin: 'live',
        createdBy: input.actorId,
      },
    });
    return { session, record: await this.rewriteHeader(tx, record.id, input.actorId) };
  }

  /**
   * Closes an open session at `at` (never before its check-in, neither the corrected nor the original one: the database refuses a
   * check-out before the original). One guarded update (`where check_out_at is null`), so of two
   * closes at the same moment (a check-out and the idle sweeper, two sweeps) exactly one wins: false means someone else closed it.
   * The day's original check-out is filled once, when its first session (the one holding the original check-in) closes.
   */
  async close(
    tx: Tx,
    input: { session: AttendanceSession; at: Date; ip?: string | null; reason: 'manual' | 'idle'; actorId: string | null; lastActivityAt?: Date | null; autoClosedAt?: Date | null },
  ): Promise<{ closed: boolean; at: Date; record: AttendanceRecord | null }> {
    const ins = [effectiveIn(input.session), input.session.checkInAt].filter((x): x is Date => x !== null);
    const at = new Date(Math.max(input.at.getTime(), ...ins.map((x) => x.getTime())));
    const updated = await tx.attendanceSession.updateMany({
      where: { id: input.session.id, ...OPEN_SESSION_WHERE },
      data: {
        checkOutAt: at,
        checkOutIp: input.ip ?? null,
        closeReason: input.reason,
        lastActivityAt: input.reason === 'idle' ? (input.lastActivityAt ?? null) : null,
        autoClosedAt: input.reason === 'idle' ? (input.autoClosedAt ?? null) : null,
        updatedBy: input.actorId,
      },
    });
    if (updated.count === 0) return { closed: false, at, record: null };
    if (input.session.checkInAt) {
      await tx.attendanceRecord.updateMany({
        where: { id: input.session.recordId, checkOutAt: null, checkInAt: input.session.checkInAt },
        data: { checkOutAt: at, checkOutIp: input.ip ?? null, updatedBy: input.actorId },
      });
    }
    return { closed: true, at, record: await this.rewriteHeader(tx, input.session.recordId, input.actorId) };
  }

  /**
   * Rewrites the day header from the day's sessions (headerFrom). Lateness is recomputed from the first effective check-in, but
   * only when that check-in changed (a correction adding an earlier session, the day's first session), so a stored day keeps its
   * lateness otherwise. The threshold is the one fixed for the day (null: 420).
   * The day row is locked before the sessions are read, so of two writers of one day (an approval and a check-out) the second
   * reads what the first committed. NO KEY UPDATE, as the update below takes: a session insert's foreign key never waits for it.
   */
  async rewriteHeader(tx: Tx, recordId: string, actorId: string | null): Promise<AttendanceRecord> {
    await tx.$executeRaw`SELECT 1 FROM attendance_records WHERE id = ${recordId}::uuid FOR NO KEY UPDATE`;
    const record = await tx.attendanceRecord.findUniqueOrThrow({ where: { id: recordId } });
    const sessions = await tx.attendanceSession.findMany({ where: { recordId } });
    const header: DayHeader = headerFrom(sessions, record.regularThresholdMinutes);
    let lateMinutes = record.lateMinutes;
    if ((header.firstInAt?.getTime() ?? null) !== (record.firstInAt?.getTime() ?? null)) {
      lateMinutes = header.firstInAt ? await this.lateFor(tx, dayOf(record.workDate), header.firstInAt) : 0;
    }
    return tx.attendanceRecord.update({
      where: { id: recordId },
      data: {
        firstInAt: header.firstInAt,
        lastOutAt: header.lastOutAt,
        openSession: header.openSession,
        workedMinutes: header.workedMinutes,
        regularMinutes: header.regularMinutes,
        additionalMinutes: header.additionalMinutes,
        autoCheckoutCount: header.autoCheckoutCount,
        lateMinutes,
        updatedBy: actorId,
      },
    });
  }

  /** Minutes late for a first check-in on work day `date`, against the official schedule (0 on a day off or with no schedule). */
  async lateFor(db: Db, date: string, firstIn: Date): Promise<number> {
    const slice = await this.calendar.slice(date, date, db);
    const schedule = slice.scheduleOn(date);
    // Minutes since the midnight that starts the work day, so a 1:00 AM first check-in on a 7 PM shift is 345 minutes late.
    return schedule ? lateMinutesFor(pkMinutesSince(date, firstIn), schedule, slice.isWorkingDay(date)) : 0;
  }
}
