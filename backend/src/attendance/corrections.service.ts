import { Injectable, Logger } from '@nestjs/common';
import { instantOnWorkDay, type CorrectionListQuery, type CorrectionRequest, type CorrectionView, type Page } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { HierarchyCache } from '../access/hierarchy.service';
import { SessionService } from '../auth/session/session.service';
import { PermissionService } from '../access/permission.service';
import { Clock } from '../common/clock';
import { isUniqueViolation, withDbRules } from '../common/db-rules';
import { addDays, dayOf, dbDate, monthOf, pkDate } from '../common/pakistan-time';
import { OutboxService } from '../events/outbox.service';
import type { AttendanceCorrection, AttendanceSession, Employee, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { lockAttendanceMonth } from './attendance-month-lock';
import { addSessionRefusal, effectiveIn, effectiveOut, isOpen, overlaps, type TimeRange } from './attendance-sessions';
import { AttendanceSessionsService, OPEN_SESSION_WHERE, sortSessions } from './attendance-sessions.service';
import { badRequest, conflict, forbidden, isOverlapError, notFound, overlapsSession, periodLocked, sessionNotFound, tooManySessions } from './errors';
import { RoutingHelper } from './routing.helper';
import { type CalendarSlice, type Db, WorkCalendarService } from './work-calendar.service';

type CorrectionRow = AttendanceCorrection & {
  employee: Pick<Employee, 'empId' | 'fullName'>;
  record: { checkInAt: Date | null; checkOutAt: Date | null } | null;
  session: { checkInAt: Date | null; checkOutAt: Date | null } | null;
};

/** What a correction aims at: one session of the day, or a new one (add). */
type Target = { kind: 'session'; session: AttendanceSession } | { kind: 'add' };

/**
 * Attendance corrections (plan section 11, per session since docs/PLAN-ATTENDANCE-SESSIONS.md 7.8): the employee asks to fix one
 * session of a work day (`sessionId`, which may be left out when the day has exactly one), or to add a missing one (`addSession`),
 * with a reason. Typed clock times are placed on the work day with instantOnWorkDay (15:00 the same evening, 03:00 the morning
 * after on the 7 PM schedule). Originals are never changed: an approval fills the session's corrected_check_in_at /
 * corrected_check_out_at (or adds a session with origin = correction), rewrites the day header and recomputes the lateness.
 * The approver is the Director for everyone below the Director (decision D23), otherwise the routed manager; both are
 * Module 1 routed steps (stand-ins and leavers handled there), never the person themselves. See RoutingHelper.directorRoute.
 */
@Injectable()
export class CorrectionsService {
  private readonly logger = new Logger('AttendanceCorrections');

  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: WorkCalendarService,
    private readonly routing: RoutingHelper,
    private readonly hierarchy: HierarchyCache,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    private readonly sessions: AttendanceSessionsService,
    private readonly webSessions: SessionService,
  ) {}

  /** Tells the person's web sessions whether they are checked in after an approval changed that. Never fails the approval. */
  private async onTheClock(employeeId: string, on: boolean): Promise<void> {
    try {
      await this.webSessions.setOnTheClock(employeeId, on);
    } catch (error) {
      this.logger.warn(`Could not mark the web sessions ${on ? 'on' : 'off'} the clock: ${(error as Error).message}`);
    }
  }

  private today(): string {
    return pkDate(this.clock.now());
  }

  private async view(rows: CorrectionRow[], actor: Actor, canDecideAny: boolean): Promise<CorrectionView[]> {
    const today = this.today();
    const deciders = new Map<string, string | null>();
    const decidedBy = new Map(
      (await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.decidedBy).filter((v): v is string => !!v) } }, select: { id: true, empId: true } })).map((e) => [e.id, e.empId]),
    );
    const out: CorrectionView[] = [];
    for (const r of rows) {
      let approver: string | null = null;
      if (r.status === 'pending') {
        if (!deciders.has(r.employee.empId)) deciders.set(r.employee.empId, (await this.routing.directorRoute(r.employee.empId, today)).approver);
        approver = deciders.get(r.employee.empId) ?? null;
      }
      out.push({
        id: r.id,
        empId: r.employee.empId,
        name: r.employee.fullName,
        date: dayOf(r.workDate),
        // The fixed session's original times (the day's first session's for an old request without a session; none when adding one).
        original: r.addSession
          ? { checkIn: null, checkOut: null }
          : r.session
            ? { checkIn: r.session.checkInAt?.toISOString() ?? null, checkOut: r.session.checkOutAt?.toISOString() ?? null }
            : { checkIn: r.record?.checkInAt?.toISOString() ?? null, checkOut: r.record?.checkOutAt?.toISOString() ?? null },
        requested: { checkIn: r.requestedCheckInAt?.toISOString() ?? null, checkOut: r.requestedCheckOutAt?.toISOString() ?? null },
        sessionId: r.sessionId,
        addSession: r.addSession,
        reason: r.reason,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        decidedBy: r.decidedBy ? (decidedBy.get(r.decidedBy) ?? null) : null,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        decisionNote: r.decisionNote,
        approverEmpId: approver,
        canDecide: canDecideAny && approver === actor.empId && r.employee.empId !== actor.empId,
      });
    }
    return out;
  }

  private readonly include = {
    employee: { select: { empId: true, fullName: true } },
    record: { select: { checkInAt: true, checkOutAt: true } },
    session: { select: { checkInAt: true, checkOutAt: true } },
  } as const;

  // ------------------------------------------------------------------ the session rules

  /** Where work day `day` starts on its own date (noon, or an old schedule's earlier start), for placing typed times. */
  private place(slice: CalendarSlice, day: string, clock: string | undefined): Date | null {
    return clock ? instantOnWorkDay(day, clock, slice.boundaryOf(day)) : null;
  }

  /**
   * Which session a request or an approval fixes. With a session id: that session, if it is the person's and on that work day.
   * Adding: none. Neither: the day's only session; no session yet adds one (the old "forgot to check in" day). With several,
   * a new request must choose (choose_session); an older request approved after more sessions appeared fixes the first one.
   */
  private resolveTarget(daySessions: AttendanceSession[], sessionId: string | null | undefined, add: boolean, whenSeveral: 'refuse' | 'first'): Target {
    if (add) return { kind: 'add' };
    if (sessionId) {
      const found = daySessions.find((s) => s.id === sessionId);
      if (!found) throw sessionNotFound();
      return { kind: 'session', session: found };
    }
    if (daySessions.length === 0) return { kind: 'add' };
    if (daySessions.length > 1 && whenSeveral === 'refuse') throw badRequest('choose_session', 'This day has several sessions: choose the one to fix, or add a missing one');
    return { kind: 'session', session: daySessions[0] };
  }

  /** Refuses a range that overlaps another session of the person (around that work day; old unclosed days never overlap). */
  private async assertNoOverlap(db: Db, employeeId: string, date: string, range: TimeRange, exceptId: string | null): Promise<void> {
    const around = await db.attendanceSession.findMany({ where: { employeeId, workDate: { gte: dbDate(addDays(date, -1)), lte: dbDate(addDays(date, 1)) } } });
    // An open session of an earlier day (still running) can overlap too.
    const open = await db.attendanceSession.findFirst({ where: { employeeId, ...OPEN_SESSION_WHERE } });
    for (const other of open ? [...around, open] : around) {
      if (other.id !== exceptId && overlaps(range, other)) throw overlapsSession();
    }
  }

  async list(actor: Actor, query: CorrectionListQuery): Promise<Page<CorrectionView>> {
    // The permission checks and the routing are independent reads: together (a round trip each otherwise).
    const team = query.scope !== 'mine';
    const [canDecide, canViewTeam, decidable] = await Promise.all([
      this.permissions.can(actor.id, 'attendance.approve_correction'),
      team ? this.permissions.can(actor.id, 'attendance.view_team') : false,
      team ? this.routing.decidableWhere(actor.id, this.today()) : undefined,
    ]);
    let rows: CorrectionRow[];
    if (query.scope === 'mine') {
      rows = await this.prisma.attendanceCorrection.findMany({
        where: { employeeId: actor.id, ...(query.status ? { status: query.status } : {}) },
        include: this.include,
        orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
      });
    } else {
      if (!(canDecide || canViewTeam)) throw forbidden('forbidden', 'You do not have access to this');
      rows = await this.prisma.attendanceCorrection.findMany({
        where: { employee: decidable!, ...(query.status ? { status: query.status } : {}) },
        include: this.include,
        orderBy: [{ createdAt: 'desc' }],
      });
    }
    const [viewed, downline] = await Promise.all([this.view(rows, actor, canDecide), query.scope === 'team' ? this.hierarchy.getDownlineIds(actor.id) : undefined]);
    let items = viewed;
    if (downline) {
      // Outside the caller's own line, only what is routed to them (as a stand-in) right now.
      const below = new Set(downline);
      items = items.filter((item, i) => below.has(rows[i].employeeId) || item.canDecide);
    }
    const start = (query.page - 1) * query.pageSize;
    return { items: items.slice(start, start + query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize };
  }

  async create(actor: Actor, dto: CorrectionRequest, client: RequestInfo): Promise<CorrectionView> {
    const now = this.clock.now();
    const today = pkDate(now);
    if (dto.date > today) throw badRequest('future_date', 'You can ask for a correction of today or a past day only');
    const employee = await this.prisma.employee.findUniqueOrThrow({ where: { id: actor.id }, select: { joiningDate: true, lastWorkingDay: true } });
    if (dto.date < dayOf(employee.joiningDate) || (employee.lastWorkingDay && dto.date > dayOf(employee.lastWorkingDay))) {
      throw badRequest('not_employed', 'You did not work here on that day');
    }
    if (await this.calendar.isMonthLocked(monthOf(dto.date))) throw periodLocked(monthOf(dto.date));
    // Typed times on the work day: on the 7 PM schedule 12:00 to 23:59 is that evening, 00:00 to 11:59 the morning after. Placed
    // this way a check-in always lies inside work day D (from its start to the start of D+1), so no separate check is needed.
    const slice = await this.calendar.slice(dto.date, addDays(dto.date, 1));
    const requestedIn = this.place(slice, dto.date, dto.checkIn);
    const requestedOut = this.place(slice, dto.date, dto.checkOut);
    if ((requestedIn && requestedIn > now) || (requestedOut && requestedOut > now)) throw badRequest('future_time', 'A requested time cannot be later than now');

    const daySessions = await this.sessions.ofDay(actor.id, dto.date);
    const target = this.resolveTarget(daySessions, dto.sessionId, !!dto.addSession, 'refuse');
    const finalIn = requestedIn ?? (target.kind === 'session' ? effectiveIn(target.session) : null);
    const finalOut = requestedOut ?? (target.kind === 'session' ? effectiveOut(target.session) : null);
    if (target.kind === 'add' && !finalIn) throw badRequest('invalid_times', 'A missing session needs its check-in time');
    // Security M1: an added session counts towards the 30 sessions a day (checked again at approval).
    if (target.kind === 'add' && addSessionRefusal(daySessions)) throw tooManySessions();
    if (finalIn && finalOut && finalOut < finalIn) throw badRequest('invalid_times', 'Check-out cannot be before check-in');
    if (finalIn) await this.assertNoOverlap(this.prisma, actor.id, dto.date, { from: finalIn, to: finalOut }, target.kind === 'session' ? target.session.id : null);

    const record = await this.prisma.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId: actor.id, workDate: dbDate(dto.date) } } });
    const pending = await this.prisma.attendanceCorrection.count({ where: { employeeId: actor.id, workDate: dbDate(dto.date), status: 'pending' } });
    if (pending) throw conflict('correction_pending', 'There is already a pending correction for this day');
    const route = await this.routing.directorRoute(actor.empId, today);
    if (!route.approver) throw badRequest('no_approver', 'There is nobody above you to approve a correction');
    const approverEmpId = route.approver; // never null from here on (the request is refused above), which the event requires
    const sessionId = target.kind === 'session' ? target.session.id : null;
    // Stored as what the request resolved to (security L2): a request made on a day with no session is an add, and stays one, so
    // a later live session of that day can never become its target at approval.
    const addSession = target.kind === 'add';

    let id: string;
    try {
      id = await withDbRules(() =>
        this.prisma.$transaction(async (tx) => {
          const created = await tx.attendanceCorrection.create({
            data: { employeeId: actor.id, workDate: dbDate(dto.date), recordId: record?.id ?? null, sessionId, addSession, requestedCheckInAt: requestedIn, requestedCheckOutAt: requestedOut, reason: dto.reason, createdBy: actor.id },
            select: { id: true },
          });
          await this.audit.record(
            { actorId: actor.id, action: 'attendance.correction_requested', targetType: 'attendance_correction', targetId: created.id, reason: dto.reason, details: { date: dto.date, checkIn: dto.checkIn ?? null, checkOut: dto.checkOut ?? null, sessionId, addSession, approver: route.approver }, ...client },
            tx,
          );
          await this.outbox.emit({ type: 'attendance.correction.requested', actor: actor.empId, payload: { empId: actor.empId, date: dto.date, approverEmpId } }, tx);
          return created.id;
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('correction_pending', 'There is already a pending correction for this day');
      throw error;
    }
    return this.one(actor, id);
  }

  async one(actor: Actor, id: string): Promise<CorrectionView> {
    const row = await this.prisma.attendanceCorrection.findUnique({ where: { id }, include: this.include });
    if (!row) throw notFound('Correction not found');
    const canDecide = await this.permissions.can(actor.id, 'attendance.approve_correction');
    const [view] = await this.view([row], actor, canDecide);
    const visible = row.employeeId === actor.id || row.decidedBy === actor.id || view.canDecide || (await this.hierarchy.getDownlineIds(actor.id)).includes(row.employeeId);
    if (!visible) throw notFound('Correction not found');
    return view;
  }

  private async pendingFor(actor: Actor, id: string) {
    const row = await this.prisma.attendanceCorrection.findUnique({ where: { id }, include: { employee: { select: { id: true, empId: true } } } });
    if (!row) throw notFound('Correction not found');
    return row;
  }

  /** The checks every decision makes: still pending, not the requester, the currently routed approver, month not locked. */
  private async assertDecider(actor: Actor, row: { status: string; workDate: Date; employee: { empId: string } }) {
    if (row.employee.empId === actor.empId) throw forbidden('self_approval', 'You cannot decide your own correction');
    const route = await this.routing.directorRoute(row.employee.empId, this.today());
    if (route.approver !== actor.empId) throw forbidden('not_routed_approver', "Only the person's routed approver can decide this correction");
    if (row.status !== 'pending') throw conflict('invalid_transition', 'This correction was already decided');
    const month = monthOf(dayOf(row.workDate));
    if (await this.calendar.isMonthLocked(month)) throw periodLocked(month);
  }

  async approve(actor: Actor, id: string, note: string | undefined, client: RequestInfo): Promise<CorrectionView> {
    const row = await this.pendingFor(actor, id);
    await this.assertDecider(actor, row);
    const date = dayOf(row.workDate);
    const now = this.clock.now();
    const slice = await this.calendar.slice(date, addDays(date, 1));
    // Set when the approval changes whether the person is at work: false = closed their running session, true = added the running one.
    let clockChange = null as boolean | null;

    try {
      await withDbRules(() =>
        this.prisma.$transaction(async (tx) => {
          // The month lock first (W5), then the lock re-read inside the transaction: a lockMonth of this month and this approval
          // never interleave.
          await lockAttendanceMonth(tx, monthOf(date), 'shared');
          if (await this.calendar.isMonthLocked(monthOf(date), tx)) throw periodLocked(monthOf(date));
          const record = await this.sessions.ensureRecord(tx, row.employeeId, date, actor.id);
          const daySessions = sortSessions(await tx.attendanceSession.findMany({ where: { recordId: record.id } }));
          const target = this.resolveTarget(daySessions, row.sessionId, row.addSession, 'first');
          let sessionId: string;
          // The request keeps "adds a session" (sessionId stays null); a fixed session is linked, also for an old request without one.
          let linkSessionId: string | null = null;
          if (target.kind === 'session') {
            const s = target.session;
            const correctedIn = row.requestedCheckInAt ?? s.correctedCheckInAt;
            const correctedOut = row.requestedCheckOutAt ?? s.correctedCheckOutAt;
            const from = correctedIn ?? s.checkInAt;
            const to = correctedOut ?? s.checkOutAt;
            if (from && to && to < from) throw conflict('invalid_times', 'With this correction the check-out would be before the check-in');
            if (from) await this.assertNoOverlap(tx, row.employeeId, date, { from, to }, s.id);
            // The person's running session closed by this correction: they are no longer at work (M2).
            if (isOpen(s) && to) clockChange = false;
            await tx.attendanceSession.update({
              where: { id: s.id },
              data: {
                correctedCheckInAt: correctedIn,
                correctedCheckOutAt: correctedOut,
                // A session closed by the correction says so; an old unclosed day with a check-out now counts again.
                closeReason: s.closeReason ?? (to ? 'correction' : null),
                state: s.state === 'legacy_unclosed' && to ? 'active' : s.state,
                updatedBy: actor.id,
              },
            });
            sessionId = s.id;
            linkSessionId = s.id;
          } else {
            const from = row.requestedCheckInAt;
            const to = row.requestedCheckOutAt;
            if (!from) throw conflict('invalid_times', 'A missing session needs its check-in time');
            if (to && to < from) throw conflict('invalid_times', 'With this correction the check-out would be before the check-in');
            // Security M1: the 30-session cap holds for added sessions too (sessions may have been added since the request).
            if (addSessionRefusal(daySessions)) throw tooManySessions();
            await this.assertNoOverlap(tx, row.employeeId, date, { from, to }, null);
            // With no check-out it is the running session only on the work day it is now; an earlier day stays unclosed (0 minutes).
            const running = !to && slice.workDayOf(now) === date && !(await tx.attendanceSession.findFirst({ where: { employeeId: row.employeeId, ...OPEN_SESSION_WHERE } }));
            const created = await tx.attendanceSession.create({
              data: {
                employeeId: row.employeeId,
                recordId: record.id,
                workDate: row.workDate,
                correctedCheckInAt: from,
                correctedCheckOutAt: to,
                origin: 'correction',
                closeReason: to ? 'correction' : null,
                state: to || running ? 'active' : 'legacy_unclosed',
                createdBy: actor.id,
              },
            });
            sessionId = created.id;
            // An added session that is the running one puts the person at work (M2).
            if (running) clockChange = true;
          }
          // A one-session day keeps the corrected times on the day record too, as before sessions existed.
          const after = await tx.attendanceSession.findMany({ where: { recordId: record.id } });
          if (after.length === 1) {
            await tx.attendanceRecord.update({ where: { id: record.id }, data: { correctedCheckInAt: after[0].correctedCheckInAt, correctedCheckOutAt: after[0].correctedCheckOutAt, updatedBy: actor.id } });
          }
          const header = await this.sessions.rewriteHeader(tx, record.id, actor.id);
          await this.decide(tx, row.id, { status: 'approved', decidedBy: actor.id, decidedAt: now, decisionNote: note ?? null, updatedBy: actor.id, recordId: record.id, ...(linkSessionId ? { sessionId: linkSessionId } : {}) });
          await this.audit.record(
            { actorId: actor.id, action: 'attendance.correction_approved', targetType: 'attendance_correction', targetId: row.id, reason: note ?? null, details: { empId: row.employee.empId, date, sessionId, addSession: target.kind === 'add', lateMinutes: header.lateMinutes }, ...client },
            tx,
          );
          await this.outbox.emit({ type: 'attendance.correction.decided', actor: actor.empId, payload: { correctionId: row.id, empId: row.employee.empId, date, decision: 'approved', byEmpId: actor.empId } }, tx);
        }),
      );
    } catch (error) {
      if (isOverlapError(error)) throw overlapsSession();
      throw error;
    }
    // After the commit only: the web sessions' "on the clock" mark follows the attendance table (security M2).
    if (clockChange !== null) await this.onTheClock(row.employeeId, clockChange);
    return this.one(actor, id);
  }

  async reject(actor: Actor, id: string, reason: string, client: RequestInfo): Promise<CorrectionView> {
    const row = await this.pendingFor(actor, id);
    await this.assertDecider(actor, row);
    const date = dayOf(row.workDate);
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        await this.decide(tx, row.id, { status: 'rejected', decidedBy: actor.id, decidedAt: this.clock.now(), decisionNote: reason, updatedBy: actor.id });
        await this.audit.record({ actorId: actor.id, action: 'attendance.correction_rejected', targetType: 'attendance_correction', targetId: row.id, reason, details: { empId: row.employee.empId, date }, ...client }, tx);
        await this.outbox.emit({ type: 'attendance.correction.decided', actor: actor.empId, payload: { correctionId: row.id, empId: row.employee.empId, date, decision: 'rejected', byEmpId: actor.empId } }, tx);
      }),
    );
    return this.one(actor, id);
  }

  async cancel(actor: Actor, id: string, client: RequestInfo): Promise<CorrectionView> {
    const row = await this.pendingFor(actor, id);
    if (row.employeeId !== actor.id) throw notFound('Correction not found');
    if (row.status !== 'pending') throw conflict('invalid_transition', 'Only a pending correction can be cancelled');
    const month = monthOf(dayOf(row.workDate));
    if (await this.calendar.isMonthLocked(month)) throw periodLocked(month);
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        await this.decide(tx, row.id, { status: 'cancelled', decidedBy: actor.id, decidedAt: this.clock.now(), updatedBy: actor.id });
        await this.audit.record({ actorId: actor.id, action: 'attendance.correction_cancelled', targetType: 'attendance_correction', targetId: row.id, details: { date: dayOf(row.workDate) }, ...client }, tx);
      }),
    );
    return this.one(actor, id);
  }

  /** Moves a pending correction on; 409 state_changed if someone else decided it meanwhile (no double decisions). */
  private async decide(tx: Prisma.TransactionClient, id: string, data: Prisma.AttendanceCorrectionUncheckedUpdateManyInput) {
    const updated = await tx.attendanceCorrection.updateMany({ where: { id, status: 'pending' }, data });
    if (updated.count === 0) throw conflict('state_changed', 'This correction was decided meanwhile');
  }
}
