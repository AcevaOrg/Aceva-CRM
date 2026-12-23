import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import { headerFrom } from '../src/attendance/attendance-sessions';
import { pkInstant } from '../src/common/pakistan-time';
import type { PayrollLine, PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, setSalary } from './payroll-support';

/**
 * Attendance hours in the fixed salary payroll (docs/PLAN-ATTENDANCE-SESSIONS.md 7.11, AC7 and AC4.17), with the REAL attendance
 * module. Hours are INFORMATION ONLY: the month is opened once with no hours and refreshed once with sessions and hours, and
 * every money figure and the month totals must be identical. The hours are copied onto the lines when the month is opened or
 * refreshed and frozen when it is locked.
 *
 * Sessions and day records are written directly with Prisma (the check-in API has its own tests): the day header is written
 * with the same headerFrom() the attendance module uses.
 * October 2026: 1 October is a Thursday; 31 October is a Saturday.
 */
const DIRECTOR = 'ACV-0003';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const FINANCE = 'ACV-0010';
const MONTH = '2026-10';

let t: TestApp;
let prisma: PrismaClient;
let runId = '';
let dev1Id = '';
let dev2Id = '';
let directorId = '';
/** Stored lines of the October month opened BEFORE any session or hour existed. */
let before: PayrollLine[] = [];
let beforeTotals: Record<string, unknown> = {};

const as = (who: string) => t.as(who);
const at = (day: string, clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return pkInstant(day, h * 60 + m);
};

/** Every column of a line that is NOT an attendance-hours column (money, days, flags, note), for an exact comparison. */
const MONEY_AND_FACTS = [
  'employeeId', 'baseSalary', 'allowances', 'bonus', 'unpaidDays', 'unpaidDeduction', 'taxableIncome', 'tax',
  'advanceDeduction', 'otherDeductions', 'net', 'workingDays', 'presentDays', 'lateDays', 'absentDays', 'flags', 'note',
] as const;
const facts = (lines: PayrollLine[]) =>
  lines
    .map((l) => Object.fromEntries(MONEY_AND_FACTS.map((k) => [k, k === 'flags' ? l.flags : String(l[k])])))
    .sort((a, b) => String(a.employeeId).localeCompare(String(b.employeeId)));
const storedLines = (id: string) => prisma.payrollLine.findMany({ where: { runId: id }, orderBy: { employeeId: 'asc' } });
const hoursOf = (l: { regularMinutes: number | null; additionalMinutes: number | null; autoCheckouts: number | null }) => ({
  regularMinutes: l.regularMinutes,
  additionalMinutes: l.additionalMinutes,
  autoCheckouts: l.autoCheckouts,
});
type LineView = { id: string; empId: string; regularMinutes: number | null; additionalMinutes: number | null; autoCheckouts: number | null };
const detail = async (month: string) => (await as(FINANCE).get(`${API}/payroll/months/${month}`).expect(200)).body as { totals: Record<string, unknown>; lines: LineView[] };
const viewOf = (lines: LineView[], empId: string) => lines.find((l) => l.empId === empId)!;

/** A day record with the first session's original times only (as a day looked before sessions existed). */
async function dayRecord(employeeId: string, day: string, firstIn: string, firstOut: string | null): Promise<string> {
  const r = await prisma.attendanceRecord.create({
    data: { employeeId, workDate: new Date(day), checkInAt: at(day, firstIn), checkOutAt: firstOut ? at(day, firstOut) : null },
  });
  return r.id;
}

/** Sessions of a day (times on that calendar day, Pakistan time), then the day header written from them with headerFrom(). */
async function addSessions(employeeId: string, day: string, sessions: Array<{ in: string; out: string | null; idle?: boolean }>): Promise<void> {
  const record = await prisma.attendanceRecord.findUniqueOrThrow({ where: { employeeId_workDate: { employeeId, workDate: new Date(day) } } });
  for (const s of sessions) {
    await prisma.attendanceSession.create({
      data: {
        employeeId,
        recordId: record.id,
        workDate: new Date(day),
        checkInAt: at(day, s.in),
        checkOutAt: s.out ? at(day, s.out) : null,
        origin: 'live',
        closeReason: s.out ? (s.idle ? 'idle' : 'manual') : null,
      },
    });
  }
  const all = await prisma.attendanceSession.findMany({ where: { recordId: record.id } });
  await prisma.attendanceRecord.update({ where: { id: record.id }, data: headerFrom(all, record.regularThresholdMinutes) });
}

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  await t.signInAll();
  dev1Id = await setSalary(prisma, DEV1, '100000');
  dev2Id = await setSalary(prisma, DEV2, '60000');
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
  // The days people came in, as they looked before sessions existed (no hours on them).
  await dayRecord(dev1Id, '2026-10-05', '09:00', '18:00');
  await dayRecord(dev1Id, '2026-10-06', '09:00', '12:00');
  await dayRecord(dev1Id, '2026-10-07', '09:00', '19:30');
  await dayRecord(dev2Id, '2026-10-05', '10:00', '14:00');
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('Attendance hours reach the fixed salary payroll as information only (AC7)', () => {
  it('opening the month with NO hours: lines carry 0 hours (the baseline for the money comparison)', async () => {
    await as(FINANCE).post(`${API}/payroll/months`).send({ month: MONTH }).expect(201);
    runId = (await prisma.payrollRun.findUniqueOrThrow({ where: { month: MONTH } })).id;
    // Deductions and a note, so every money column is in the comparison.
    const opened = await detail(MONTH);
    await as(FINANCE).patch(`${API}/payroll/months/${MONTH}/lines/${viewOf(opened.lines, DEV1).id}`).send({ advance: '20000', tax: '4500.50', other: '1500.25', note: 'Advance taken on the 5th' }).expect(200);
    await as(FINANCE).patch(`${API}/payroll/months/${MONTH}/lines/${viewOf(opened.lines, DEV2).id}`).send({ other: '1000' }).expect(200);
    beforeTotals = (await detail(MONTH)).totals;
    before = await storedLines(runId);
    expect(before.length).toBeGreaterThanOrEqual(2);
    for (const id of [dev1Id, dev2Id]) expect(hoursOf(before.find((l) => l.employeeId === id)!)).toEqual({ regularMinutes: 0, additionalMinutes: 0, autoCheckouts: 0 });
  });

  it('AC7.1: monthSummary sums the stored day totals; refreshing the open month copies them onto the lines', async () => {
    // DEV1: 9 h (7 regular + 2 additional), two sessions of 3 h and 4 h (7 regular), and 10 h 30 m closed by the idle rule.
    await addSessions(dev1Id, '2026-10-05', [{ in: '09:00', out: '18:00' }]);
    await addSessions(dev1Id, '2026-10-06', [{ in: '09:00', out: '12:00' }, { in: '13:00', out: '17:00' }]);
    await addSessions(dev1Id, '2026-10-07', [{ in: '09:00', out: '19:30', idle: true }]);
    // DEV2: 4 h on Monday, and a session on Saturday 31 October that is still open (counts 0 until it is closed).
    await addSessions(dev2Id, '2026-10-05', [{ in: '10:00', out: '14:00' }]);
    await dayRecord(dev2Id, '2026-10-31', '20:00', null);
    await addSessions(dev2Id, '2026-10-31', [{ in: '20:00', out: null }]);
    expect((await prisma.attendanceRecord.findUniqueOrThrow({ where: { employeeId_workDate: { employeeId: dev2Id, workDate: new Date('2026-10-31') } } })).openSession).toBe(true);

    const summaries = await t.app.get(AttendancePayrollPort).monthSummary(MONTH, [dev1Id, dev2Id]);
    const s1 = summaries.find((s) => s.employeeId === dev1Id)!;
    const s2 = summaries.find((s) => s.employeeId === dev2Id)!;
    expect({ regular: s1.regularMinutes, additional: s1.additionalMinutes, auto: s1.autoCheckouts }).toEqual({ regular: 420 + 420 + 420, additional: 120 + 0 + 210, auto: 1 });
    expect({ regular: s2.regularMinutes, additional: s2.additionalMinutes, auto: s2.autoCheckouts }).toEqual({ regular: 240, additional: 0, auto: 0 });
    expect(s1.presentDays).toBe(3);

    // Until the month is refreshed the lines keep the figures they were opened with.
    expect(hoursOf(viewOf((await detail(MONTH)).lines, DEV1))).toEqual({ regularMinutes: 0, additionalMinutes: 0, autoCheckouts: 0 });
    await as(FINANCE).post(`${API}/payroll/months/${MONTH}/refresh`).expect(200);
    const after = await storedLines(runId);
    expect(hoursOf(after.find((l) => l.employeeId === dev1Id)!)).toEqual({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
    expect(hoursOf(after.find((l) => l.employeeId === dev2Id)!)).toEqual({ regularMinutes: 240, additionalMinutes: 0, autoCheckouts: 0 });
    expect(hoursOf(viewOf((await detail(MONTH)).lines, DEV1))).toEqual({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
  });

  it('AC7.2: money identical: every amount, day fact, flag, note and the month totals are the same with and without hours', async () => {
    expect(facts(await storedLines(runId))).toEqual(facts(before));
    expect((await detail(MONTH)).totals).toEqual(beforeTotals);
  });

  it('AC7.2 + AC7.3: locking freezes the latest hours with the same money; nothing is posted and nothing is called overtime', async () => {
    // A last session after the refresh: the lock picks it up (DEV2, 2 h on Tuesday 6 October).
    await dayRecord(dev2Id, '2026-10-06', '10:00', '12:00');
    await addSessions(dev2Id, '2026-10-06', [{ in: '10:00', out: '12:00' }]);
    const locked = (await as(FINANCE).post(`${API}/payroll/months/${MONTH}/lock`).expect(200)).body as { totals: Record<string, unknown>; lines: LineView[] };
    expect(hoursOf(viewOf(locked.lines, DEV2))).toEqual({ regularMinutes: 360, additionalMinutes: 0, autoCheckouts: 0 });
    expect(hoursOf(viewOf(locked.lines, DEV1))).toEqual({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
    expect(locked.totals).toEqual(beforeTotals);
    expect(facts(await storedLines(runId))).toEqual(facts(before));

    // After the lock, new attendance changes nothing on the frozen lines, and the database refuses a direct change.
    await dayRecord(dev1Id, '2026-10-08', '09:00', '17:00');
    await addSessions(dev1Id, '2026-10-08', [{ in: '09:00', out: '17:00' }]);
    expect(hoursOf(viewOf((await detail(MONTH)).lines, DEV1))).toEqual({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
    const line = (await storedLines(runId)).find((l) => l.employeeId === dev1Id)!;
    await expect(prisma.payrollLine.update({ where: { id: line.id }, data: { regularMinutes: 1 } })).rejects.toThrow();

    // AC7.3: the fixed salary payroll posts nothing to the ledger, and nothing anywhere is about overtime.
    expect(await prisma.journalEntry.count({ where: { source: 'payroll' } })).toBe(0);
    expect(await prisma.ledgerAccount.count({ where: { name: { contains: 'overtime', mode: 'insensitive' } } })).toBe(0);
    for (const s of await prisma.systemSetting.findMany()) expect(JSON.stringify(s.values)).not.toMatch(/overtime/i);
    for (const s of await prisma.moduleSetting.findMany()) expect(JSON.stringify(s.value)).not.toMatch(/overtime/i);
  });

  it('AC4.17: the fixed salary lock leaves attendance open; the attendance month lock unclosed the open session first, audited, and the person can check in again', async () => {
    // Since the fixed salary payroll (main), locking a payroll month no longer locks the attendance month.
    expect(await prisma.attendancePeriod.findUnique({ where: { month: MONTH } })).toBeNull();
    // The attendance month lock itself still works when it is called (here directly, through the port).
    await t.app.get(PrismaService).$transaction((tx) => t.app.get(AttendancePayrollPort).lockMonth(MONTH, directorId, tx));

    const session = await prisma.attendanceSession.findFirstOrThrow({ where: { employeeId: dev2Id, workDate: new Date('2026-10-31') } });
    expect(session).toMatchObject({ state: 'legacy_unclosed', checkOutAt: null, correctedCheckOutAt: null });
    const header = await prisma.attendanceRecord.findUniqueOrThrow({ where: { id: session.recordId } });
    expect(header).toMatchObject({ openSession: false, lastOutAt: null, workedMinutes: 0, regularMinutes: 0, additionalMinutes: 0 });
    expect(header.firstInAt?.toISOString()).toBe(at('2026-10-31', '20:00').toISOString()); // the check-in itself is kept
    const audits = await prisma.auditLog.findMany({ where: { action: 'attendance.session_unclosed_at_lock' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: directorId, targetType: 'attendance_session', targetId: session.id });
    expect(audits[0].details).toEqual({ sessionId: session.id, empId: DEV2, workDate: '2026-10-31' });
    // The lock row is there and the month is frozen.
    expect(await prisma.attendancePeriod.findUnique({ where: { month: MONTH } })).not.toBeNull();
    await expect(prisma.attendanceSession.update({ where: { id: session.id }, data: { correctedCheckOutAt: at('2026-10-31', '23:00') } })).rejects.toThrow();

    // Locking again changes nothing and writes no second audit row (idempotent).
    await t.app.get(PrismaService).$transaction((tx) => t.app.get(AttendancePayrollPort).lockMonth(MONTH, directorId, tx));
    expect(await prisma.auditLog.count({ where: { action: 'attendance.session_unclosed_at_lock' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'attendance.month_locked', targetId: MONTH } })).toBe(1);

    // The person can check in again on a later work day: a new open session is accepted by the one-open-session rule and the
    // overlap rule, because the unclosed one no longer counts. (Written directly: the check-in API has its own tests.)
    const day = '2026-12-01';
    const recordId = await dayRecord(dev2Id, day, '19:00', null);
    const fresh = await prisma.attendanceSession.create({ data: { employeeId: dev2Id, recordId, workDate: new Date(day), checkInAt: at(day, '19:00'), origin: 'live' } });
    expect(fresh.state).toBe('active');
  });

  it('AC4.17 (control): an open session in an unlocked month DOES block a second open session of the same person', async () => {
    // DEV2 now has the open 1 December session: another open one is refused by the database.
    const day = '2026-12-02';
    const recordId = await dayRecord(dev2Id, day, '19:00', null);
    await expect(prisma.attendanceSession.create({ data: { employeeId: dev2Id, recordId, workDate: new Date(day), checkInAt: at(day, '19:00'), origin: 'live' } })).rejects.toThrow();
  });

  it('AC7.4: lines made before attendance hours existed show null ("not recorded"), not 0', async () => {
    // Simulated on an open November month: the stored hours are cleared, as on a line from before this change.
    await as(FINANCE).post(`${API}/payroll/months`).send({ month: '2026-11' }).expect(201);
    const november = (await prisma.payrollRun.findUniqueOrThrow({ where: { month: '2026-11' } })).id;
    await prisma.payrollLine.updateMany({ where: { runId: november }, data: { regularMinutes: null, additionalMinutes: null, autoCheckouts: null } });
    const old = (await detail('2026-11')).lines;
    expect(old.length).toBeGreaterThan(0);
    for (const l of old) expect(hoursOf(l)).toEqual({ regularMinutes: null, additionalMinutes: null, autoCheckouts: null });
  });
});
