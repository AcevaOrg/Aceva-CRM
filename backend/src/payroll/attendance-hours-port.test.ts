import { describe, expect, it } from 'vitest';
import type { AuditService } from '../access/audit.service';
import type { SessionService } from '../auth/session/session.service';
import type { AttendanceDaysService } from '../attendance/attendance-days.service';
import { AttendancePayrollAdapter } from '../attendance/attendance-payroll.adapter';
import type { Clock } from '../common/clock';
import { pkInstant } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { WorkCalendarService } from '../attendance/work-calendar.service';

/**
 * The payroll port's attendance-hours parts without a database (docs/PLAN-ATTENDANCE-SESSIONS.md 7.6 "H4 rule" and 7.11):
 * lockMonth moves still-open sessions to legacy_unclosed BEFORE the lock row, with the header from headerFrom and one audit row
 * each; monthSummary sums the stored day totals over days of employment only. The database version is
 * test/m8-attendance-hours.test.ts.
 */
const NOW = new Date('2026-11-01T05:00:00.000Z');
const clock = { now: () => NOW } as unknown as Clock;
const at = (day: string, h: number, m = 0) => pkInstant(day, h * 60 + m);

type Call = [string, unknown];

function fakeTx(opts: { locked: boolean; open: Array<{ id: string; recordId: string; day: string; empId: string }>; daySessions: Record<string, unknown[]>; moved?: number }) {
  const calls: Call[] = [];
  const tx = {
    // The per-month advisory lock (review W5): recorded with the SQL text and the lock name.
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => (calls.push(['lock', { sql: sql.join('?'), values }]), 1),
    attendancePeriod: {
      findUnique: async (a: unknown) => (calls.push(['period.findUnique', a]), opts.locked ? { month: '2026-10' } : null),
      createMany: async (a: unknown) => (calls.push(['period.createMany', a]), { count: opts.locked ? 0 : 1 }),
    },
    attendanceSession: {
      findMany: async (a: unknown) => (
        calls.push(['session.findMany', a]),
        opts.open.map((s) => ({ id: s.id, recordId: s.recordId, workDate: new Date(s.day), employeeId: `emp-${s.empId}`, employee: { empId: s.empId } }))
      ),
      updateMany: async (a: unknown) => (calls.push(['session.updateMany', a]), { count: opts.moved ?? 1 }),
    },
    attendanceRecord: {
      findUniqueOrThrow: async (a: { where: { id: string } }) => (
        calls.push(['record.findUniqueOrThrow', a]), { regularThresholdMinutes: null, sessions: opts.daySessions[a.where.id] ?? [] }
      ),
      update: async (a: unknown) => (calls.push(['record.update', a]), {}),
    },
  };
  const audits: unknown[] = [];
  const audit = { record: async (entry: unknown) => (calls.push(['audit', entry]), audits.push(entry)) } as unknown as AuditService;
  return { tx: tx as unknown as Prisma.TransactionClient, calls, audits, audit };
}

/**
 * The adapter's own database client is used only after the caller's transaction, to wait for the month lock and to check that the
 * person has no open session before their web sessions are marked off the clock (security M2). `commit` resolves the wait.
 */
function afterCommitFakes(opts: { stillOpen?: string[] } = {}) {
  let commit!: () => void;
  const committed = new Promise<void>((resolve) => (commit = resolve));
  const events: string[] = [];
  const prisma = {
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      events.push(`wait:${sql.join('?')}:${String(values[0])}`);
      await committed;
      return 1;
    },
    attendanceSession: {
      findFirst: async (a: { where: { employeeId: string } }) => (opts.stillOpen?.includes(a.where.employeeId) ? { id: 'still-open' } : null),
    },
  } as unknown as PrismaService;
  const webSessions = { setOnTheClock: async (id: string, on: boolean) => void events.push(`clock:${id}:${on}`) } as unknown as SessionService;
  return { prisma, webSessions, events, commit };
}

const adapter = (audit: AuditService, days?: Partial<AttendanceDaysService>, fakes = afterCommitFakes()) =>
  new AttendancePayrollAdapter(fakes.prisma, {} as WorkCalendarService, (days ?? {}) as AttendanceDaysService, audit, clock, fakes.webSessions);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('lockMonth: still-open sessions become legacy_unclosed before the month is locked (H4)', () => {
  it('moves the open session, rewrites the day header from the closed sessions, audits it, THEN writes the lock row', async () => {
    const day = '2026-10-31';
    const f = fakeTx({
      locked: false,
      open: [{ id: 's-open', recordId: 'r-31', day, empId: 'ACV-0007' }],
      daySessions: {
        // After the move: a closed 3-hour session and the now-unclosed one.
        'r-31': [
          { checkInAt: at(day, 14), checkOutAt: at(day, 17), correctedCheckInAt: null, correctedCheckOutAt: null, state: 'active', closeReason: 'manual' },
          { checkInAt: at(day, 20), checkOutAt: null, correctedCheckInAt: null, correctedCheckOutAt: null, state: 'legacy_unclosed', closeReason: null },
        ],
      },
    });
    await adapter(f.audit).lockMonth('2026-10', 'director-id', f.tx);

    const order = f.calls.map((c) => c[0]);
    // The exclusive month lock comes first (W5), before anything is read or moved.
    expect(order).toEqual(['lock', 'period.findUnique', 'session.findMany', 'session.updateMany', 'record.findUniqueOrThrow', 'record.update', 'audit', 'period.createMany', 'audit']);
    expect(f.calls[0][1]).toEqual({ sql: 'SELECT pg_advisory_xact_lock(hashtextextended(?::text, 0))', values: ['attendance_month:2026-10'] });
    // Only active sessions with no check-out at all, in the month's work days.
    const where = (f.calls[2][1] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ state: 'active', checkOutAt: null, correctedCheckOutAt: null });
    expect(where.workDate).toEqual({ gte: new Date('2026-10-01'), lte: new Date('2026-10-31') });
    // The guarded move.
    expect(f.calls[3][1]).toMatchObject({ where: { id: 's-open', state: 'active', checkOutAt: null, correctedCheckOutAt: null }, data: { state: 'legacy_unclosed', updatedBy: 'director-id' } });
    // The header: not open, the closed session's 3 hours, last out from the closed one, first in kept.
    expect((f.calls[5][1] as { data: unknown }).data).toMatchObject({
      openSession: false,
      workedMinutes: 180,
      regularMinutes: 180,
      additionalMinutes: 0,
      lastOutAt: at(day, 17),
      firstInAt: at(day, 14),
      autoCheckoutCount: 0,
    });
    expect(f.audits[0]).toEqual({
      actorId: 'director-id',
      action: 'attendance.session_unclosed_at_lock',
      targetType: 'attendance_session',
      targetId: 's-open',
      details: { sessionId: 's-open', empId: 'ACV-0007', workDate: day },
    });
    expect(f.audits[1]).toMatchObject({ action: 'attendance.month_locked', targetId: '2026-10' });
  });

  it('a session closed in the meantime (guarded update finds nothing) is left alone: no header change, no audit', async () => {
    const f = fakeTx({ locked: false, open: [{ id: 's1', recordId: 'r1', day: '2026-10-30', empId: 'ACV-0006' }], daySessions: {}, moved: 0 });
    await adapter(f.audit).lockMonth('2026-10', 'director-id', f.tx);
    expect(f.calls.map((c) => c[0])).toEqual(['lock', 'period.findUnique', 'session.findMany', 'session.updateMany', 'period.createMany', 'audit']);
  });

  it('is idempotent: an already locked month touches no session and writes no audit', async () => {
    const f = fakeTx({ locked: true, open: [{ id: 's1', recordId: 'r1', day: '2026-10-30', empId: 'ACV-0006' }], daySessions: {} });
    await adapter(f.audit).lockMonth('2026-10', 'director-id', f.tx);
    expect(f.calls.map((c) => c[0])).toEqual(['lock', 'period.findUnique', 'period.createMany']);
    expect(f.audits).toHaveLength(0);
  });

  it('marks the web sessions of the people it unclosed off the clock, only AFTER the caller’s transaction ends (M2)', async () => {
    const f = fakeTx({
      locked: false,
      open: [
        { id: 's-a', recordId: 'r-a', day: '2026-10-30', empId: 'ACV-0006' },
        { id: 's-b', recordId: 'r-b', day: '2026-10-31', empId: 'ACV-0007' },
      ],
      daySessions: {},
    });
    // ACV-0007 has an open session again by the time of the check (for example the lock rolled back): left alone.
    const fakes = afterCommitFakes({ stillOpen: ['emp-ACV-0007'] });
    await adapter(f.audit, undefined, fakes).lockMonth('2026-10', 'director-id', f.tx);
    await flush();
    // Still inside the caller's transaction: it only waits for the month lock (shared), nothing is marked yet.
    expect(fakes.events).toEqual(['wait:SELECT pg_advisory_xact_lock_shared(hashtextextended(?::text, 0)):attendance_month:2026-10']);
    fakes.commit();
    await flush();
    expect(fakes.events.slice(1)).toEqual(['clock:emp-ACV-0006:false']);
  });

  it('with nothing unclosed it does not wait or mark anyone', async () => {
    const f = fakeTx({ locked: false, open: [], daySessions: {} });
    const fakes = afterCommitFakes();
    await adapter(f.audit, undefined, fakes).lockMonth('2026-10', 'director-id', f.tx);
    await flush();
    expect(fakes.events).toEqual([]);
  });

  it('a failure while marking is logged, never thrown (the lock itself already succeeded)', async () => {
    const f = fakeTx({ locked: false, open: [{ id: 's-a', recordId: 'r-a', day: '2026-10-30', empId: 'ACV-0006' }], daySessions: {} });
    const fakes = afterCommitFakes();
    (fakes.webSessions as unknown as { setOnTheClock: () => Promise<void> }).setOnTheClock = async () => {
      throw new Error('redis down');
    };
    await expect(adapter(f.audit, undefined, fakes).lockMonth('2026-10', 'director-id', f.tx)).resolves.toBeUndefined();
    fakes.commit();
    await flush();
  });

  it('refuses something that is not a month', async () => {
    const f = fakeTx({ locked: false, open: [], daySessions: {} });
    await expect(adapter(f.audit).lockMonth('2026-13', 'x', f.tx)).rejects.toThrow('Not a month');
  });
});

describe('monthSummary: hours are sums of the stored day totals over days of employment (information only)', () => {
  it('adds regular, additional and automatic check-outs of every employed day, weekends included; other fields unchanged', async () => {
    const employee = { id: 'e1', empId: 'ACV-0006', fullName: 'Dev', joiningDate: '2026-10-01', lastWorkingDay: null };
    const rec = (regularMinutes: number, additionalMinutes: number, autoCheckoutCount: number) => ({ regularMinutes, additionalMinutes, autoCheckoutCount });
    const byDay: Record<string, { employed: boolean; working: boolean; record: ReturnType<typeof rec> | null; effectiveIn: Date | null }> = {
      '2026-10-05': { employed: true, working: true, record: rec(420, 120, 0), effectiveIn: at('2026-10-05', 9) },
      '2026-10-06': { employed: true, working: true, record: rec(420, 0, 0), effectiveIn: at('2026-10-06', 9) },
      '2026-10-07': { employed: true, working: true, record: rec(420, 210, 1), effectiveIn: at('2026-10-07', 9) },
      '2026-10-10': { employed: true, working: false, record: rec(60, 0, 0), effectiveIn: at('2026-10-10', 15) }, // Saturday: counted
      '2026-10-20': { employed: false, working: true, record: null, effectiveIn: null }, // not employed: never counted
    };
    const days = {
      load: async () => ({ today: '2026-11-01', employees: [employee], slice: { workingDayList: () => new Array(22).fill('d') } }),
      evaluate: (_p: unknown, _e: unknown, d: string) => {
        const x = byDay[d] ?? { employed: true, working: true, record: null, effectiveIn: null };
        return { date: d, employed: x.employed, working: x.working, record: x.record, effectiveIn: x.effectiveIn, lateMinutes: 0, missedCheckout: false, leave: null };
      },
    } as unknown as AttendanceDaysService;
    const [s] = await adapter({} as AuditService, days).monthSummary('2026-10', ['e1']);
    expect({ regular: s.regularMinutes, additional: s.additionalMinutes, auto: s.autoCheckouts }).toEqual({ regular: 1320, additional: 330, auto: 1 });
    expect(s.workingDays).toBe(22);
    expect(s.presentDays).toBe(3); // the Saturday is not a working day: presence counted exactly as before
  });
});
