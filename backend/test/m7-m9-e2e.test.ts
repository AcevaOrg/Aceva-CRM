import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type Client, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { m7Personas, pkAt, workUntil } from './m7-support';
import { setSalary } from './payroll-support';

/**
 * Cycle 3 end to end, through the real HTTP API and the real modules (no fake ports):
 *   attendance (M7: check-in/out, a late day, an unpaid leave the Director approves in one step, decision D24)
 *   -> the month summary Module 7 gives payroll
 *   -> the fixed salary payroll of the month: opened by Finance, optional deductions, locked, paid, payslips (M8; it posts nothing)
 *   -> the month is closed (finance runs it, the Director approves, D25) and nothing more can be posted into it.
 * The CEO only views throughout (D25).
 * February 2027: 1 February is a Monday. Development schedule 09:00 to 18:00, 15 minutes grace.
 */
const API = '/api/v1';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const FINANCE = 'ACV-0010';
const MONTH = '2027-02';

let t: TestApp;
let prisma: PrismaClient;
let m7as: (empId: string) => Promise<Client>;
let CEO = '';
let lineOfDev2 = '';
let totals: { fixedSalary?: string; deductions?: string; net?: string } = {};

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  t.clock.set(new Date('2027-02-01T02:00:00.000Z')); // 07:00 in Pakistan, Monday 1 February 2027
  await t.ensureFixtures();
  CEO = 'ACV-0001';
  m7as = m7Personas(t);
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('Cycle 3 end to end: attendance -> payroll -> ledger -> payment -> month close', () => {
  it('M7: people check in and out on the server clock, and an unpaid leave goes straight to the Director (D24)', async () => {
    const unpaid = (await prisma.leaveType.findUniqueOrThrow({ where: { key: 'unpaid' } })).id;

    pkAt(t, '2027-02-01', '08:00');
    const asked = (await (await m7as(DEV1)).post(`${API}/leave/requests`).send({ leaveTypeId: unpaid, from: '2027-02-10', to: '2027-02-10', reason: 'Family matter' }).expect(201)).body;
    expect(asked.status).toBe('pending_manager');
    await (await m7as(DEV1)).post(`${API}/leave/requests/${asked.id}/approve`).send({}).expect((r) => expect([403, 404]).toContain(r.status)); // never your own
    await (await m7as(CTO)).post(`${API}/leave/requests/${asked.id}/approve`).send({}).expect(403); // the team lead only sees it (D24)
    expect((await (await m7as(DIRECTOR)).post(`${API}/leave/requests/${asked.id}/approve`).send({}).expect(200)).body.status).toBe('approved');

    pkAt(t, '2027-02-01', '09:05');
    await (await m7as(DEV2)).post(`${API}/attendance/check-in`).send({}).expect(200);
    pkAt(t, '2027-02-01', '09:10');
    const onTime = (await (await m7as(DEV1)).post(`${API}/attendance/check-in`).send({ checkInAt: '2027-02-01T03:00:00.000Z' }).expect(200)).body;
    expect(onTime.lateMinutes ?? onTime.record?.lateMinutes ?? 0).toBe(0);
    // Both keep working through the day: since the attendance sessions change, 30 minutes without any activity checks a person
    // out automatically (docs/ATTENDANCE-SESSIONS.md), so a jump of the test clock alone would end their sessions.
    await workUntil(t, m7as, [DEV1, DEV2], '2027-02-01', '18:05');
    await (await m7as(DEV1)).post(`${API}/attendance/check-out`).send({}).expect(200);
    await (await m7as(DEV2)).post(`${API}/attendance/check-out`).send({}).expect(200);

    pkAt(t, '2027-02-02', '09:30'); // 15 minutes after the grace period
    await (await m7as(DEV2)).post(`${API}/attendance/check-in`).send({}).expect(200);
    await workUntil(t, m7as, [DEV2], '2027-02-02', '18:10');
    await (await m7as(DEV2)).post(`${API}/attendance/check-out`).send({}).expect(200);
  }, 90_000); // several real sign-ins with authenticator codes (slow on a busy machine)

  it('M7 -> M8: the fixed salary payroll opens for the month and does not change with attendance', async () => {
    pkAt(t, '2027-03-01', '09:00');
    await t.signInAll(); // fresh sessions in March for the payroll and finance steps
    await setSalary(prisma, DEV1, '100000');
    await setSalary(prisma, DEV2, '60000');

    // Attendance still reports the month (the Director approved an unpaid leave for DEV1, DEV2 was late once) ...
    const [dev1, dev2] = await Promise.all([DEV1, DEV2].map((empId) => prisma.employee.findUniqueOrThrow({ where: { empId } })));
    const summary = await t.app.get(AttendancePayrollPort).monthSummary(MONTH, [dev1.id, dev2.id]);
    expect(summary.find((s) => s.empId === DEV1)!.unpaidLeaveDays.toFixed(1)).toBe('1.0');
    expect(summary.find((s) => s.empId === DEV2)!.lateDays).toBe(1);

    // ... but payroll is a fixed salary: no deduction for unpaid leave, lateness or absence.
    const opened = (await t.as(FINANCE).post(`${API}/payroll/months`).send({ month: MONTH }).expect(201)).body;
    expect(opened).toMatchObject({ month: MONTH, status: 'open' });
    const l1 = opened.lines.find((l: { empId: string }) => l.empId === DEV1);
    const l2 = opened.lines.find((l: { empId: string }) => l.empId === DEV2);
    expect(l1).toMatchObject({ fixedSalary: '100000.00', deductions: '0.00', net: '100000.00' });
    expect(l2).toMatchObject({ fixedSalary: '60000.00', deductions: '0.00', net: '60000.00' });

    // Finance enters the optional parts (advance, income tax, other deductions)
    await t.as(FINANCE).patch(`${API}/payroll/months/${MONTH}/lines/${l2.id}`).send({ advance: '10000', tax: '1500' }).expect(200);
    totals = (await t.as(FINANCE).get(`${API}/payroll/months/${MONTH}`).expect(200)).body.totals;
    expect(totals).toMatchObject({ fixedSalary: expect.any(String), deductions: '11500.00' });
    lineOfDev2 = l2.id;
  }, 120_000); // signs every test person in again for March

  it('M8: Finance locks the month; the Director and the Owner only look; the month stays open to attendance and leave', async () => {
    await t.as(DIRECTOR).post(`${API}/payroll/months/${MONTH}/lock`).expect(404); // not their duty
    await t.as(CEO).post(`${API}/payroll/months/${MONTH}/lock`).expect(404);
    const locked = (await t.as(FINANCE).post(`${API}/payroll/months/${MONTH}/lock`).expect(200)).body;
    expect(locked.status).toBe('locked');
    totals = locked.totals;
    // decision: payroll no longer locks attendance (the salary does not depend on it)
    expect(await prisma.attendancePeriod.findUnique({ where: { month: MONTH } })).toBeNull();
    // a locked month cannot be edited
    expect((await t.as(FINANCE).patch(`${API}/payroll/months/${MONTH}/lines/${lineOfDev2}`).send({ tax: '1' }).expect(409)).body.code).toBe('month_locked');
  });

  it('M8: payslips, payment tracking and the ledger stay separate: marking paid posts nothing', async () => {
    const entriesBefore = await prisma.journalEntry.count();
    const mine = (await t.as(DEV1).get(`${API}/payroll/me`).expect(200)).body;
    expect(mine[0]).toMatchObject({ month: MONTH, net: '100000.00', status: 'locked' });
    const pdf = await t.as(DEV1).get(`${API}/payroll/me/${MONTH}/payslip`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    await t.as(DEV2).get(`${API}/payroll/months/${MONTH}/lines/${lineOfDev2}/payslip`).expect(404); // not their payroll to read

    expect((await t.as(FINANCE).post(`${API}/payroll/months/${MONTH}/pay-all`).send({ paidOn: '2027-03-02', method: 'bank_transfer' }).expect(400)).body.code).toBe('future_date');
    const paid = (await t.as(FINANCE).post(`${API}/payroll/months/${MONTH}/pay-all`).send({ paidOn: '2027-03-01', method: 'bank_transfer', reference: 'BATCH-1' }).expect(200)).body;
    expect(paid.status).toBe('paid');
    expect(await prisma.journalEntry.count()).toBe(entriesBefore); // nothing was posted by payroll
  });

  it('M9: Finance closes February, the Director approves (D25), and nothing more can be posted into it', async () => {
    const asked = await t.as(FINANCE).post(`${API}/periods/${MONTH}/close`);
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    await t.as(FINANCE).post(`${API}/periods/${MONTH}/approve-close`).expect(404); // not the person who ran it, and not their duty
    await t.as(CEO).post(`${API}/periods/${MONTH}/approve-close`).expect(404); // the CEO only views
    expect((await t.as(DIRECTOR).post(`${API}/periods/${MONTH}/approve-close`).expect(200)).body.status).toBe('closed');

    const accounts = Object.fromEntries((await prisma.ledgerAccount.findMany()).map((a) => [a.code, a.id]));
    const late = await t.as(FINANCE).post(`${API}/journal-entries`).send({ date: '2027-02-20', description: 'Late office bill', lines: [{ accountId: accounts['5200'], debit: '10' }, { accountId: accounts['1100'], credit: '10' }] });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('period_closed');
  });

  it('the database itself refuses to unlock, reopen or post around the workflow', async () => {
    // a locked payroll month cannot be changed, and a paid one cannot be opened again, even written straight to the database
    await expect(prisma.payrollLine.update({ where: { id: lineOfDev2 }, data: { net: '1' } })).rejects.toThrow();
    await expect(prisma.payrollRun.update({ where: { month: MONTH }, data: { stage: 'draft' } })).rejects.toThrow(/paid/);
    // a closed month is not reopened by a direct update (only with a "reopened" event, which the API writes)
    await expect(prisma.financePeriod.update({ where: { month: MONTH }, data: { status: 'open' } })).rejects.toThrow(/approval workflow/);
    expect((await prisma.financePeriod.findUniqueOrThrow({ where: { month: MONTH } })).status).toBe('closed');
    // an entry is never written as posted, and never skips "pending approval"
    const maker = (await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } })).id;
    await expect(prisma.journalEntry.create({ data: { entryDate: new Date('2027-03-03'), description: 'Direct posted', makerId: maker, status: 'posted' } })).rejects.toThrow(/starts as a draft/);
    const draft = await prisma.journalEntry.create({ data: { entryDate: new Date('2027-03-03'), description: 'Direct draft', makerId: maker } });
    await expect(prisma.journalEntry.update({ where: { id: draft.id }, data: { status: 'posted', approvedBy: maker } })).rejects.toThrow(/cannot go from draft to posted/);
    // the person who locked the payroll month is on record
    const run = await prisma.payrollRun.findUniqueOrThrow({ where: { month: MONTH } });
    expect(run.reviewedBy).toBeNull();
    expect(run.approvedBy).not.toBeNull();
  });

  it('no salary figure reached the audit log or the outbox', async () => {
    const audit = JSON.stringify(await prisma.auditLog.findMany({ select: { action: true, details: true, reason: true } }));
    const outbox = JSON.stringify(await prisma.outboxEvent.findMany({ select: { type: true, payload: true } }));
    for (const secret of [totals.fixedSalary!, totals.net!, '100000.00', '48500.00']) {
      expect(audit, `audit log contains ${secret}`).not.toContain(secret);
      expect(outbox, `outbox contains ${secret}`).not.toContain(secret);
    }
    const types = new Set((await prisma.outboxEvent.findMany({ select: { type: true } })).map((e) => e.type));
    for (const type of ['leave.requested', 'leave.decided', 'payslip.issued']) expect(types).toContain(type);
  });
});
