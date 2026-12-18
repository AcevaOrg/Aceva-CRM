import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import { AttendanceService } from '../src/attendance/attendance.service';
import { JobRunner } from '../src/jobs/job-runner.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt, workUntil } from './m7-support';

/**
 * M7 check-in and check-out (plan section 11), March 2027 (1 March 2027 is a Monday). Seeded development schedule:
 * 09:00-18:00 Monday to Friday, 15 minutes grace.
 */
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006'; // Karachi office
const DEV2 = 'ACV-0007'; // Karachi office
const DEV3 = 'ACV-0008'; // Remote office
const SQA1 = 'ACV-0011'; // Karachi office
const FINANCE = 'ACV-0010';

let t: TestApp;
let prisma: PrismaClient;
let as: ReturnType<typeof m7Personas>;

const idOf = async (empId: string) => (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id;
const recordOf = async (empId: string, day: string) =>
  prisma.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId: await idOf(empId), workDate: new Date(`${day}T00:00:00.000Z`) } } });

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-03-01T02:00:00.000Z')); // 07:00 in Pakistan, Monday 1 March 2027
  await t.ensureFixtures();
  prisma = createTestPrisma();
  as = m7Personas(t);
});

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('M7 check-in: the time comes from the server', () => {
  it('shows the day before working hours: schedule, grace end, check-in not open yet', async () => {
    const res = await (await as(DEV1)).get(`${API}/attendance/today`).expect(200);
    // Replaced rules (docs/PLAN-ATTENDANCE-SESSIONS.md): check-in is possible at any time (Q1), and before this old schedule's
    // 9:00 start the moment still belongs to the work day before (the work day starts at noon, or at an earlier schedule start):
    // Sunday 28 February, a day off. The official hours are still shown as information.
    expect(res.body).toMatchObject({ empId: DEV1, date: '2027-02-28', workingDay: false, checkIn: null, status: 'weekend', canCheckIn: true, canCheckOut: false, checkInAllowedHere: true, checkInWindow: 'before_hours' });
    expect(res.body.nextCheckIn).toEqual({ date: '2027-03-01', start: '09:00' });
    expect(res.body.schedule).toMatchObject({ start: '09:00', end: '18:00', graceMinutes: 15, graceEnd: '09:15', workingWeekdays: [1, 2, 3, 4, 5] });
    // The seeded schedule is an ordinary day shift (kept from the old m7-overnight "9:00 AM to 6:00 PM" test): it does not run
    // past midnight, and it has the default 7 regular hours.
    expect(res.body.schedule).toMatchObject({ endsNextDay: false, regularMinutesPerDay: 420 });
  });

  it('accepts a check-in before working hours (check-in at any time); it belongs to the work day before and refuses nothing', async () => {
    // Replaced rule (Q1): this was refused with 403 outside_working_hours. Another person checks in, so DEV1's day below is unchanged.
    pkAt(t, '2027-03-01', '08:58');
    const res = await (await as(FINANCE)).post(`${API}/attendance/check-in`).send({ time: '2027-03-01T04:30:00.000Z' }).expect(200);
    expect(res.body).toMatchObject({ date: '2027-02-28', lateMinutes: 0, canCheckIn: false, canCheckOut: true });
    expect(await recordOf(DEV1, '2027-03-01')).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: 'attendance.check_in_refused', reason: 'outside_working_hours' } })).toBe(0);
  });

  it('opens at the start of working hours', async () => {
    pkAt(t, '2027-03-01', '09:00');
    const res = await (await as(DEV1)).get(`${API}/attendance/today`).expect(200);
    expect(res.body).toMatchObject({ canCheckIn: true, checkInWindow: 'open', nextCheckIn: null });
    // From its 9:00 AM start the seeded day shift's work day is the same calendar day, and the shift ends the same evening.
    expect(res.body).toMatchObject({ date: '2027-03-01', workingDay: true });
    expect(res.body.schedule).toMatchObject({ start: '09:00', end: '18:00', endsNextDay: false });
  });

  it('a check-in exactly at start + grace (09:15) is on time and ignores any time sent by the browser', async () => {
    const at = pkAt(t, '2027-03-01', '09:15');
    const dev1 = await as(DEV1);
    const res = await dev1.post(`${API}/attendance/check-in`).send({ time: '2027-03-01T03:00:00.000Z', checkInAt: '2020-01-01T00:00:00.000Z', lateMinutes: 0 }).expect(200);
    expect(res.body).toMatchObject({ status: 'on_time', lateMinutes: 0, canCheckIn: false, canCheckOut: true });
    const record = await recordOf(DEV1, '2027-03-01');
    // Server time (within the few milliseconds the request took), never the time in the body.
    expect(Math.abs(record!.checkInAt!.getTime() - at.getTime())).toBeLessThan(5000);
    expect(record!.lateMinutes).toBe(0);
  });

  it('09:16 is one minute late', async () => {
    pkAt(t, '2027-03-01', '09:16');
    const dev2 = await as(DEV2);
    const res = await dev2.post(`${API}/attendance/check-in`).send({}).expect(200);
    expect(res.body).toMatchObject({ status: 'late', lateMinutes: 1 });
    expect((await recordOf(DEV2, '2027-03-01'))!.lateMinutes).toBe(1);
  });

  it('a second check-in the same day is refused (409 already_checked_in); the database allows one record per day', async () => {
    const res = await (await as(DEV1)).post(`${API}/attendance/check-in`).send({}).expect(409);
    expect(res.body.code).toBe('already_checked_in');
    await expect(prisma.attendanceRecord.create({ data: { employeeId: await idOf(DEV1), workDate: new Date('2027-03-01T00:00:00.000Z'), checkInAt: new Date() } })).rejects.toThrow();
  });

  it('check-out needs a check-in that day and happens once', async () => {
    // DEV1 and DEV2 work through the day (more than 30 minutes without activity would check them out automatically).
    await workUntil(t, as, [DEV1, DEV2], '2027-03-01', '17:30');
    const none = await (await as(DEV3)).post(`${API}/attendance/check-out`).send({}).expect(409);
    expect(none.body.code).toBe('not_checked_in');
    const ok = await (await as(DEV1)).post(`${API}/attendance/check-out`).send({ time: '2027-03-01T23:00:00.000Z' }).expect(200);
    // Replaced rule: after a check-out the person may check in again (many sessions a day), so canCheckIn is true.
    expect(ok.body).toMatchObject({ canCheckOut: false, canCheckIn: true });
    const again = await (await as(DEV1)).post(`${API}/attendance/check-out`).send({}).expect(409);
    expect(again.body.code).toBe('already_checked_out');
    const record = await recordOf(DEV1, '2027-03-01');
    expect(Math.abs(record!.checkOutAt!.getTime() - t.clock.now().getTime())).toBeLessThan(10_000);
  });

  it('the original times can never be changed or deleted directly in the database', async () => {
    const record = await recordOf(DEV1, '2027-03-01');
    await expect(prisma.attendanceRecord.update({ where: { id: record!.id }, data: { checkInAt: new Date('2027-03-01T03:00:00.000Z') } })).rejects.toThrow(/original check-in/);
    await expect(prisma.attendanceRecord.update({ where: { id: record!.id }, data: { checkOutAt: null } })).rejects.toThrow(/original check-in/);
    await expect(prisma.attendanceRecord.delete({ where: { id: record!.id } })).rejects.toThrow(/never deleted/);
  });

  it('writes audit rows for check-in and check-out', async () => {
    // Three: the early check-in above is now accepted (it was refused before check-in at any time).
    expect(await prisma.auditLog.count({ where: { action: 'attendance.checked_in' } })).toBe(3);
    expect(await prisma.auditLog.count({ where: { action: 'attendance.checked_out' } })).toBe(1);
  });
});

describe('M7 missed check-out: the system closes the day at the end of working hours', () => {
  it('accepts a check-in after working hours too (check-in at any time), and says when the official hours start again', async () => {
    // Replaced rule (Q1): this was refused with 403 outside_working_hours. 18:00 is 525 minutes after 9:00 + 15 minutes grace.
    await workUntil(t, as, [DEV2], '2027-03-01', '18:00'); // DEV2 is still checked in and working
    const dev3 = await as(DEV3);
    const res = await dev3.post(`${API}/attendance/check-in`).send({}).expect(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 525, status: 'late' });
    expect(await recordOf(DEV3, '2027-03-01')).not.toBeNull();
    const today = await dev3.get(`${API}/attendance/today`).expect(200);
    expect(today.body).toMatchObject({ canCheckIn: false, checkInWindow: 'after_hours', nextCheckIn: { date: '2027-03-02', start: '09:00' } });
    await dev3.post(`${API}/attendance/check-out`).send({}).expect(200);
  });

  it('no longer closes a day at 18:00: the old close job is retired (it only writes an audit row) and the person checks out later', async () => {
    // Replaced rule (D2, plan 7.6): the end of working hours closes nothing and marks no missed check-out. No close job is planned.
    const dev2Record = await recordOf(DEV2, '2027-03-01');
    expect(await prisma.scheduledJob.findUnique({ where: { dedupeKey: `attendance.close:${dev2Record!.id}` } })).toBeNull();
    await t.app.get(JobRunner).tick();
    const open = await recordOf(DEV2, '2027-03-01');
    expect(open).toMatchObject({ missedCheckout: false, checkOutAt: null, autoClosedAt: null, openSession: true });
    const dev1 = await recordOf(DEV1, '2027-03-01');
    expect(dev1!.missedCheckout).toBe(false);

    // A close job planned before the change does nothing but say so.
    await t.app.get(AttendanceService).closeDay(dev2Record!.id, '2027-03-01T13:00:00.000Z');
    expect((await recordOf(DEV2, '2027-03-01'))!.checkOutAt).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: 'attendance.auto_closed' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'attendance.close_day_retired', targetId: dev2Record!.id } })).toBe(1);

    // The person can still check out (the session stayed open).
    await (await as(DEV2)).post(`${API}/attendance/check-out`).send({}).expect(200);
  });

  it('the month view shows on time and late; a check-in at the start is on time', async () => {
    pkAt(t, '2027-03-02', '09:00');
    await (await as(SQA1)).post(`${API}/attendance/check-in`).send({}).expect(200);
    const res = await (await as(DEV2)).get(`${API}/attendance/me?month=2027-03`).expect(200);
    const day1 = res.body.days.find((d: { date: string }) => d.date === '2027-03-01');
    // Replaced rule (D2): nothing marks a missed check-out any more, so the late day stays late.
    expect(day1).toMatchObject({ status: 'late', lateMinutes: 1, missedCheckout: false });
    expect(day1.firstLogin).not.toBeNull(); // the session started that day
    const sqa = await (await as(SQA1)).get(`${API}/attendance/today`).expect(200);
    expect(sqa.body).toMatchObject({ status: 'on_time', lateMinutes: 0 });
    expect(res.body.days).toHaveLength(31);
    expect(res.body.days.find((d: { date: string }) => d.date === '2027-03-06').status).toBe('weekend');
    expect(res.body.days.find((d: { date: string }) => d.date === '2027-03-03').status).toBe('future');
  });
});

describe('M7 check-in on a day that is not a working day', () => {
  it('is accepted (any day, never late), and the official hours still point to the next working day', async () => {
    // Replaced rule (Q1): a check-in on a day off was refused with 403 outside_working_hours.
    pkAt(t, '2027-03-06', '13:00'); // Saturday
    const dev1 = await as(DEV1);
    const res = await dev1.post(`${API}/attendance/check-in`).send({}).expect(200);
    expect(res.body).toMatchObject({ date: '2027-03-06', workingDay: false, lateMinutes: 0 });
    expect(await recordOf(DEV1, '2027-03-06')).not.toBeNull();
    const today = await dev1.get(`${API}/attendance/today`).expect(200);
    expect(today.body).toMatchObject({ workingDay: false, canCheckIn: false, checkInWindow: 'day_off', nextCheckIn: { date: '2027-03-08', start: '09:00' } });
    await dev1.post(`${API}/attendance/check-out`).send({}).expect(200);
  });
});

describe('M7 office-only check-in (management decides; off by default)', () => {
  it('only the Director (settings.manage) changes the schedule or office networks', async () => {
    // A new schedule must start at or after noon (the attendance day changes at noon, OQ1), so this one runs 12:00 to 21:00.
    const body = { effectiveFrom: '2027-03-08', start: '12:00', end: '21:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], officeOnlyCheckIn: true, reason: 'Office staff check in from the office' };
    for (const who of [CTO, DEV1, FINANCE]) await (await as(who)).post(`${API}/settings/work-schedule`).send(body).expect(403);
    for (const who of [CTO, DEV1]) await (await as(who)).post(`${API}/settings/office-networks`).send({ officeCode: 'off-khi', cidr: '203.0.113.0/24', reason: 'Karachi office line' }).expect(403);
    const director = await as(DIRECTOR);
    await director.post(`${API}/settings/work-schedule`).send({ ...body, effectiveFrom: '2027-03-05' }).expect(400); // the past keeps its schedule
    await director.post(`${API}/settings/work-schedule`).send({ ...body, reason: 'no' }).expect(400);
    const morning = await director.post(`${API}/settings/work-schedule`).send({ ...body, start: '09:00', end: '18:00' }).expect(400);
    expect(morning.body).toMatchObject({ code: 'schedule_starts_before_noon', message: 'Working hours must start at or after 12:00 PM because the attendance day changes at noon.' });
    const res = await director.post(`${API}/settings/work-schedule`).send(body).expect(201);
    expect(res.body.upcoming).toHaveLength(1);
    expect(res.body.current).toMatchObject({ effectiveFrom: '2026-01-01', officeOnlyCheckIn: false });
    const dup = await director.post(`${API}/settings/work-schedule`).send(body).expect(409);
    expect(dup.body.code).toBe('schedule_exists');
    await director.post(`${API}/settings/office-networks`).send({ officeCode: 'off-khi', cidr: '203.0.113.0/24', reason: 'Karachi office line' }).expect(201);
    await director.post(`${API}/settings/office-networks`).send({ officeCode: 'off-nowhere', cidr: '203.0.113.0/24', reason: 'Karachi office line' }).expect(400);
    expect(await prisma.auditLog.count({ where: { action: 'settings.work_schedule.created' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'settings.office_network.created' } })).toBe(1);
    // Everyone can read the schedule.
    await (await as(DEV1)).get(`${API}/settings/work-schedule`).expect(200);
  });

  it('office staff must use the office network; the Remote office (no networks) is not restricted', async () => {
    pkAt(t, '2027-03-08', '12:00'); // Monday: the new schedule (from noon) is in force
    const dev1 = await as(DEV1);
    const today = await dev1.get(`${API}/attendance/today`).set('X-Forwarded-For', '198.51.100.9').expect(200);
    expect(today.body).toMatchObject({ checkInAllowedHere: false, canCheckIn: false });
    const refused = await dev1.post(`${API}/attendance/check-in`).set('X-Forwarded-For', '198.51.100.9').send({}).expect(403);
    expect(refused.body.code).toBe('outside_office_network');
    expect(await recordOf(DEV1, '2027-03-08')).toBeNull();
    await dev1.post(`${API}/attendance/check-in`).set('X-Forwarded-For', '203.0.113.50').send({}).expect(200);
    expect((await recordOf(DEV1, '2027-03-08'))!.checkInIp).toBe('203.0.113.50');
    await (await as(DEV3)).post(`${API}/attendance/check-in`).set('X-Forwarded-For', '198.51.100.9').send({}).expect(200);
  });
});

describe('M7 locked month (the payroll lock, through the port)', () => {
  it('locks idempotently inside a transaction, with one audit row', async () => {
    const port = t.app.get(AttendancePayrollPort);
    const directorId = await idOf(DIRECTOR);
    expect(await port.isMonthLocked('2027-03')).toBe(false);
    const db = t.app.get(PrismaService);
    await db.$transaction(async (tx) => port.lockMonth('2027-03', directorId, tx));
    await db.$transaction(async (tx) => port.lockMonth('2027-03', directorId, tx));
    expect(await port.isMonthLocked('2027-03')).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'attendance.month_locked', targetId: '2027-03' } })).toBe(1);
  });

  it('refuses check-in and check-out in a locked month (409 period_locked), and the database refuses too', async () => {
    const res = await (await as(DEV2)).post(`${API}/attendance/check-in`).set('X-Forwarded-For', '203.0.113.51').send({}).expect(409);
    expect(res.body.code).toBe('period_locked');
    const out = await (await as(DEV1)).post(`${API}/attendance/check-out`).send({}).expect(409);
    expect(out.body.code).toBe('period_locked');
    await expect(prisma.attendanceRecord.create({ data: { employeeId: await idOf(DEV2), workDate: new Date('2027-03-08T00:00:00.000Z'), checkInAt: new Date() } })).rejects.toThrow(/period_locked/);
  });

  it('the missed check-out job does nothing in a locked month', async () => {
    pkAt(t, '2027-03-08', '18:05');
    await t.app.get(JobRunner).tick();
    const record = await recordOf(DEV1, '2027-03-08');
    expect(record!.checkOutAt).toBeNull();
    expect(record!.missedCheckout).toBe(false);
  });
});
