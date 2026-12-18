import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import { headerFrom } from '../src/attendance/attendance-sessions';
import { pkInstant } from '../src/common/pakistan-time';
import { SYSTEM_ACCOUNT_ROLES } from '../src/finance/ledger-posting.port';
import { PayrollItemSource, type PayrollLine, type PrismaClient } from '../src/generated/prisma/client';
import { runTotals, salaryEntryLines } from '../src/payroll/payroll-calc';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, setPay, TEST_SLABS } from './m8-support';

/**
 * Attendance hours in payroll (docs/PLAN-ATTENDANCE-SESSIONS.md 7.11, AC7 and AC4.17), with the REAL Module 7 and Module 9 ports.
 * Hours are INFORMATION ONLY: the same month is calculated once with no hours and once with sessions and hours, and every
 * money figure, the run totals, the salary entry in the Ledger and its line count must be identical.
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
/** Stored lines of the October run calculated BEFORE any session or hour existed. */
let before: PayrollLine[] = [];
let beforeTotals: Record<string, string> = {};

const as = (who: string) => t.as(who);
const at = (day: string, clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return pkInstant(day, h * 60 + m);
};

/** Every column of a line that is NOT an attendance-hours column (money, days, flags), for an exact comparison. */
const MONEY_AND_FACTS = [
  'employeeId', 'baseSalary', 'allowances', 'bonus', 'unpaidDays', 'unpaidDeduction', 'taxableIncome', 'tax',
  'advanceDeduction', 'otherDeductions', 'net', 'workingDays', 'presentDays', 'lateDays', 'absentDays', 'flags',
] as const;
const facts = (lines: PayrollLine[]) =>
  lines
    .map((l) => Object.fromEntries(MONEY_AND_FACTS.map((k) => [k, k === 'flags' ? l.flags : String(l[k])])))
    .sort((a, b) => String(a.employeeId).localeCompare(String(b.employeeId)));
const storedLines = (id: string) => prisma.payrollLine.findMany({ where: { runId: id }, orderBy: { employeeId: 'asc' } });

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
  dev1Id = await setPay(t, prisma, DEV1, { base: '100000', allowances: '10000', account: 'PK11HABB0000000000001111' });
  dev2Id = await setPay(t, prisma, DEV2, { base: '60000', account: 'PK11HABB0000000000002222' });
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
  await as(DIRECTOR).post(`${API}/settings/tax-slabs`).send(TEST_SLABS).expect(201);
  // One approved day of unpaid leave for DEV1 (Wednesday 14 October), so the unpaid deduction is part of the comparison.
  const unpaid = await prisma.leaveType.findUniqueOrThrow({ where: { key: 'unpaid' } });
  await prisma.leaveRequest.create({
    data: { employeeId: dev1Id, leaveTypeId: unpaid.id, fromDate: new Date('2026-10-14'), toDate: new Date('2026-10-14'), days: '1', reason: 'Family matter (test)', status: 'approved' },
  });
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

describe('Attendance hours reach payroll as information only (AC7)', () => {
  it('calculating the month with NO hours: lines carry 0 hours (the baseline for the money comparison)', async () => {
    runId = (await as(FINANCE).post(`${API}/payroll/runs`).send({ month: MONTH }).expect(201)).body.id;
    await as(FINANCE).post(`${API}/payroll/runs/${runId}/calculate`).expect(200);
    // A bonus and a deduction, so every kind of salary entry line is in the comparison.
    await as(FINANCE).post(`${API}/payroll/runs/${runId}/items`).send({ empId: DEV1, kind: 'bonus', label: 'Project bonus', amount: '5000.00' }).expect(201);
    await as(FINANCE).post(`${API}/payroll/runs/${runId}/items`).send({ empId: DEV2, kind: 'deduction', label: 'Laptop damage', amount: '1000.00' }).expect(201);
    beforeTotals = (await as(FINANCE).post(`${API}/payroll/runs/${runId}/calculate`).expect(200)).body.totals;
    before = await storedLines(runId);
    expect(before).toHaveLength(2);
    for (const l of before) expect([l.regularMinutes, l.additionalMinutes, l.autoCheckouts]).toEqual([0, 0, 0]);
    const dev1 = before.find((l) => l.employeeId === dev1Id)!;
    expect(String(dev1.unpaidDays)).toBe('1');
    expect(dev1.presentDays).toBe(3);
  });

  it('AC7.1: monthSummary sums the stored day totals; calculating stores them on the line', async () => {
    // DEV1: 9 h (7 regular + 2 additional), two sessions of 3 h and 4 h (7 regular), and 10 h 30 m closed by the idle rule.
    await addSessions(dev1Id, '2026-10-05', [{ in: '09:00', out: '18:00' }]);
    await addSessions(dev1Id, '2026-10-06', [{ in: '09:00', out: '12:00' }, { in: '13:00', out: '17:00' }]);
    await addSessions(dev1Id, '2026-10-07', [{ in: '09:00', out: '19:30', idle: true }]);
    // DEV2: 4 h on Monday, and a session on Saturday 31 October that is still open (counts 0 until it is closed).
    await addSessions(dev2Id, '2026-10-05', [{ in: '10:00', out: '14:00' }]);
    await dayRecord(dev2Id, '2026-10-31', '20:00', null);
    await addSessions(dev2Id, '2026-10-31', [{ in: '20:00', out: null }]);
    expect((await prisma.attendanceRecord.findUniqueOrThrow({ where: { employeeId_workDate: { employeeId: dev2Id, workDate: new Date('2026-10-31') } } })).openSession).toBe(true);

    const port = t.app.get(AttendancePayrollPort);
    const summaries = await port.monthSummary(MONTH, [dev1Id, dev2Id]);
    const s1 = summaries.find((s) => s.employeeId === dev1Id)!;
    const s2 = summaries.find((s) => s.employeeId === dev2Id)!;
    expect({ regular: s1.regularMinutes, additional: s1.additionalMinutes, auto: s1.autoCheckouts }).toEqual({ regular: 420 + 420 + 420, additional: 120 + 0 + 210, auto: 1 });
    expect({ regular: s2.regularMinutes, additional: s2.additionalMinutes, auto: s2.autoCheckouts }).toEqual({ regular: 240, additional: 0, auto: 0 });
    // The day facts are computed exactly as before.
    expect(s1.presentDays).toBe(3);
    expect(s1.unpaidLeaveDays.toString()).toBe('1');

    await as(FINANCE).post(`${API}/payroll/runs/${runId}/calculate`).expect(200);
    const after = await storedLines(runId);
    expect(after.find((l) => l.employeeId === dev1Id)).toMatchObject({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
    expect(after.find((l) => l.employeeId === dev2Id)).toMatchObject({ regularMinutes: 240, additionalMinutes: 0, autoCheckouts: 0 });
    const view = (await as(FINANCE).get(`${API}/payroll/runs/${runId}/lines`).expect(200)).body.lines;
    expect(view.find((l: { empId: string }) => l.empId === DEV1)).toMatchObject({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
  });

  it('AC7.2: money identical: every amount, day fact, flag and the run totals are the same with and without hours', async () => {
    const after = await storedLines(runId);
    expect(facts(after)).toEqual(facts(before));
    const run = (await as(FINANCE).get(`${API}/payroll/runs/${runId}`).expect(200)).body;
    expect(run.totals).toEqual(beforeTotals);
    expect(await prisma.payrollItem.count({ where: { runId } })).toBe(2); // the two added above, nothing for hours
  });

  it('AC7.2 + AC7.3: approval posts the salary entry computed from the NO-hours lines; no overtime item, line or setting', async () => {
    await as(FINANCE).post(`${API}/payroll/runs/${runId}/prepare`).expect(200);
    await t.stepUp(DIRECTOR);
    const approved = (await as(DIRECTOR).post(`${API}/payroll/runs/${runId}/approve`).expect(200)).body;
    expect(approved.totals).toEqual(beforeTotals);

    const entries = await prisma.journalEntry.findMany({ where: { source: 'payroll', sourceRef: runId }, include: { lines: { include: { account: true } } } });
    expect(entries).toHaveLength(1);
    const posted = entries[0].lines.map((l) => [l.account.systemRole, Number(l.debit) > 0 ? 'debit' : 'credit', (Number(l.debit) || Number(l.credit)).toFixed(2)]).sort();
    const expected = salaryEntryLines(runTotals(before)).map((l) => [l.role, l.side, l.amount.toFixed(2)]).sort();
    expect(posted).toEqual(expected); // same accounts, sides and amounts as the entry the no-hours lines give
    expect(entries[0].lines).toHaveLength(expected.length); // and the same line count
    expect(expected.map((l) => l[0]).sort()).toEqual(['payroll_deductions', 'salary_expense', 'salary_payable', 'tax_payable']);

    // AC7.3: nothing about overtime or additional hours exists anywhere money is made.
    const overtime = /overtime|additional|extra hours/i;
    for (const l of entries[0].lines) {
      expect(l.description ?? '').not.toMatch(overtime);
      expect(l.account.name).not.toMatch(overtime);
    }
    for (const i of await prisma.payrollItem.findMany()) expect(i.label).not.toMatch(overtime);
    expect(Object.values(PayrollItemSource).sort()).toEqual(['adjustment', 'commission', 'manual']);
    expect(Object.values(SYSTEM_ACCOUNT_ROLES).join(' ')).not.toMatch(overtime);
    expect(await prisma.ledgerAccount.count({ where: { name: { contains: 'overtime', mode: 'insensitive' } } })).toBe(0);
    for (const s of await prisma.systemSetting.findMany()) expect(JSON.stringify(s.values)).not.toMatch(/overtime/i);
    for (const s of await prisma.moduleSetting.findMany()) expect(JSON.stringify(s.value)).not.toMatch(/overtime/i);

    // The payslip is unchanged: no hours on it.
    const slip = (await as(DEV1).get(`${API}/payslips/me/${MONTH}`).expect(200)).body;
    expect(JSON.stringify(slip)).not.toMatch(/regularMinutes|additionalMinutes|autoCheckouts|hours/i);
  });

  it('AC4.17: locking the month moved the still-open session to legacy_unclosed first, audited, and the person can check in again', async () => {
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

  it('AC4.17 (control): before a lock, an open session DOES block a second open session of the same person', async () => {
    // DEV2 now has the open 1 December session: another open one is refused by the database.
    const day = '2026-12-02';
    const recordId = await dayRecord(dev2Id, day, '19:00', null);
    await expect(prisma.attendanceSession.create({ data: { employeeId: dev2Id, recordId, workDate: new Date(day), checkInAt: at(day, '19:00'), origin: 'live' } })).rejects.toThrow();
  });

  it('AC7.4: approved lines never change; lines without hours show null ("not recorded"), not 0', async () => {
    // The approved October lines are frozen by the database, hours included.
    const line = (await storedLines(runId))[0];
    await expect(prisma.payrollLine.update({ where: { id: line.id }, data: { regularMinutes: 1 } })).rejects.toThrow();
    const approvedView = (await as(FINANCE).get(`${API}/payroll/runs/${runId}/lines`).expect(200)).body.lines;
    expect(approvedView.find((l: { empId: string }) => l.empId === DEV1)).toMatchObject({ regularMinutes: 1260, additionalMinutes: 330, autoCheckouts: 1 });
    expect(facts(await storedLines(runId))).toEqual(facts(before));

    // A line calculated before the hours existed has nulls (simulated on a calculated November run): the view says null.
    const november = (await as(FINANCE).post(`${API}/payroll/runs`).send({ month: '2026-11' }).expect(201)).body.id;
    await as(FINANCE).post(`${API}/payroll/runs/${november}/calculate`).expect(200);
    await prisma.payrollLine.updateMany({ where: { runId: november }, data: { regularMinutes: null, additionalMinutes: null, autoCheckouts: null } });
    const old = (await as(FINANCE).get(`${API}/payroll/runs/${november}/lines`).expect(200)).body.lines;
    expect(old.length).toBeGreaterThan(0);
    for (const l of old) expect({ r: l.regularMinutes, a: l.additionalMinutes, c: l.autoCheckouts }).toEqual({ r: null, a: null, c: null });
  });
});
