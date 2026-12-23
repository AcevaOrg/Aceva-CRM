import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt, workUntil } from './m7-support';

/**
 * Working hours that run past midnight: 7:00 PM to 2:00 AM, Monday to Friday, 15 minutes grace. A shift belongs to the day it
 * STARTS: a check-in at 1:00 AM on Tuesday is the check-in of Monday's night. March 2027 (1 March 2027 is a Monday).
 * The clock only moves forward in this file (see m7-support).
 */
const DIRECTOR = 'ACV-0003';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const SQA1 = 'ACV-0011';

let t: TestApp;
let prisma: PrismaClient;
let as: ReturnType<typeof m7Personas>;

const idOf = async (empId: string) => (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id;
const recordOf = async (empId: string, day: string) =>
  prisma.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId: await idOf(empId), workDate: new Date(`${day}T00:00:00.000Z`) } } });
const today = async (empId: string) => (await (await as(empId)).get(`${API}/attendance/today`).expect(200)).body;
const checkIn = async (empId: string) => (await as(empId)).post(`${API}/attendance/check-in`).send({});
const checkOut = async (empId: string) => (await as(empId)).post(`${API}/attendance/check-out`).send({});
const monthDay = async (empId: string, month: string, date: string) =>
  ((await (await as(empId)).get(`${API}/attendance/me?month=${month}`).expect(200)).body.days as Array<{ date: string; status: string }>).find((d) => d.date === date)!;

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-03-01T02:00:00.000Z')); // 7:00 AM in Pakistan, Monday 1 March 2027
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

const night = { effectiveFrom: '2027-03-01', start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], reason: 'Evening shift for the whole company' };

describe('saving working hours that run past midnight', () => {
  it('accepts 7:00 PM to 2:00 AM and reads it back as an overnight shift', async () => {
    const res = await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send(night).expect(201);
    expect(res.body.current).toMatchObject({ effectiveFrom: '2027-03-01', start: '19:00', end: '02:00', endsNextDay: true, graceMinutes: 15, graceEnd: '19:15' });
    const saved = await prisma.workSchedule.findFirstOrThrow({ where: { effectiveFrom: new Date('2027-03-01T00:00:00.000Z') } });
    expect([saved.startMinute, saved.endMinute]).toEqual([1140, 1560]); // 2:00 AM is stored as 26:00, the morning after
    const old = res.body.history.find((s: { effectiveFrom: string }) => s.effectiveFrom === '2026-01-01');
    expect(old).toMatchObject({ start: '09:00', end: '18:00', endsNextDay: false });
  });

  it('still refuses the same start and end, and a grace period as long as the shift', async () => {
    const director = await as(DIRECTOR);
    await director.post(`${API}/settings/work-schedule`).send({ ...night, effectiveFrom: '2027-03-02', end: '19:00' }).expect(400);
    const grace = await director.post(`${API}/settings/work-schedule`).send({ ...night, effectiveFrom: '2027-03-02', start: '19:00', end: '19:30', graceMinutes: 30 }).expect(400);
    expect(grace.body.code).toBe('invalid_schedule');
    const nothingSaved = await prisma.workSchedule.count({ where: { effectiveFrom: new Date('2027-03-02T00:00:00.000Z') } });
    expect(nothingSaved).toBe(0);
  });

  it('is checked by the database too: no shift longer than 24 hours, none ending after the next day', async () => {
    const base = { effectiveFrom: new Date('2027-06-01T00:00:00.000Z'), graceMinutes: 0, workingWeekdays: [1], note: 'check' };
    await expect(prisma.workSchedule.create({ data: { ...base, startMinute: 100, endMinute: 1600 } })).rejects.toThrow(/work_schedules_hours|check constraint/i); // 25 hours
    await expect(prisma.workSchedule.create({ data: { ...base, startMinute: 1400, endMinute: 2881 } })).rejects.toThrow(/work_schedules_hours|check constraint/i);
    await expect(prisma.workSchedule.create({ data: { ...base, startMinute: 600, endMinute: 600 } })).rejects.toThrow(/work_schedules_hours|check constraint/i);
    expect(await prisma.workSchedule.count({ where: { effectiveFrom: new Date('2027-06-01T00:00:00.000Z') } })).toBe(0);
  });
});

describe('the evening: check-in opens at 7:00 PM and stays open until midnight', () => {
  it('at 6:59 PM says when the official hours start and that they end the next morning; an early check-in is accepted', async () => {
    pkAt(t, '2027-03-01', '18:59');
    const res = await today(DEV1);
    // Replaced rule (Q1): check-in is possible at any time, so canCheckIn is true before the official start.
    expect(res).toMatchObject({ date: '2027-03-01', workingDay: true, canCheckIn: true, checkInWindow: 'before_hours', nextCheckIn: { date: '2027-03-01', start: '19:00' } });
    expect(res.schedule).toMatchObject({ start: '19:00', end: '02:00', endsNextDay: true });
    // Replaced rule (Q1): this check-in was refused with 403 outside_working_hours. Another person checks in early (on time) and
    // out again, so DEV1's evening below is unchanged.
    const early = await checkIn(DIRECTOR);
    expect(early.status).toBe(200);
    expect(early.body).toMatchObject({ date: '2027-03-01', lateMinutes: 0, status: 'on_time' });
    expect((await checkOut(DIRECTOR)).status).toBe(200);
    expect(await recordOf(DEV1, '2027-03-01')).toBeNull();
  });

  it('opens at 7:00 PM, and 7:15 PM is on time', async () => {
    pkAt(t, '2027-03-01', '19:00');
    expect(await today(DEV1)).toMatchObject({ canCheckIn: true, checkInWindow: 'open' });
    pkAt(t, '2027-03-01', '19:15');
    const res = await checkIn(DEV1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 0, status: 'on_time', canCheckIn: false, canCheckOut: true });
  });

  it('7:16 PM is one minute late, and nothing is planned to close the day at 2:00 AM', async () => {
    pkAt(t, '2027-03-01', '19:16');
    expect((await checkIn(DEV2)).body).toMatchObject({ lateMinutes: 1, status: 'late' });
    const record = await recordOf(DEV2, '2027-03-01');
    // Replaced rule (D2): the 2:00 AM close job is retired; nothing is planned.
    expect(await prisma.scheduledJob.findUnique({ where: { dedupeKey: `attendance.close:${record!.id}` } })).toBeNull();
  });

  it('shows a night shift that is still going as not over: nobody is absent from it yet', async () => {
    await workUntil(t, as, [DEV1, DEV2], '2027-03-01', '23:30'); // the two checked-in people work through the evening
    expect((await monthDay(DEV3, '2027-03', '2027-03-01')).status).toBe('future');
  });
});

describe('after midnight: still last night’s shift', () => {
  it('a person who checked in last evening sees the same day and checks out at 12:30 AM on it', async () => {
    // DEV1 and DEV2 work through the evening (more than 30 minutes without activity would check them out automatically).
    await workUntil(t, as, [DEV1, DEV2], '2027-03-02', '00:30');
    const before = await today(DEV1);
    expect(before).toMatchObject({ date: '2027-03-01', canCheckIn: false, canCheckOut: true, checkInWindow: 'open', status: 'on_time' });
    const res = await checkOut(DEV1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', canCheckOut: false });
    const record = await recordOf(DEV1, '2027-03-01');
    expect(record!.checkOutAt!.toISOString().startsWith('2027-03-01T19:30:')).toBe(true); // 12:30 AM Pakistan time (the clock may be a second or so ahead)
    expect(record!.missedCheckout).toBe(false);
    expect(await recordOf(DEV1, '2027-03-02')).toBeNull(); // nothing is created for the new calendar day
  });

  it('a person who has not checked in yet can still check in at 1:00 AM; it counts for Monday and is late from 7:15 PM', async () => {
    await workUntil(t, as, [DEV2], '2027-03-02', '01:00'); // DEV2 is still checked in and working
    const before = await today(SQA1);
    expect(before).toMatchObject({ date: '2027-03-01', canCheckIn: true, checkInWindow: 'open', status: 'future' });
    const res = await checkIn(SQA1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 345, status: 'late' }); // 1:00 AM is 25 hours after midnight: 1500 - 1155
    const record = await recordOf(SQA1, '2027-03-01');
    expect(record!.lateMinutes).toBe(345);
    expect(await recordOf(SQA1, '2027-03-02')).toBeNull();
    // Replaced rule (D2): no 2:00 AM close job is planned.
    expect(await prisma.scheduledJob.findUnique({ where: { dedupeKey: `attendance.close:${record!.id}` } })).toBeNull();
  });

  it('the team board shows Monday’s night until it ends, not an empty Tuesday', async () => {
    const board = await (await as(DIRECTOR)).get(`${API}/attendance/team`).expect(200);
    expect(board.body.date).toBe('2027-03-01');
    const row = (empId: string) => board.body.rows.find((r: { empId: string }) => r.empId === empId);
    expect(row(DEV1)?.state).toBe('checked_out');
    expect(row(DEV2)?.state).toBe('late');
    expect(row(DEV3)?.state).toBe('not_in');
  });

  it('closes nobody at 2:00 AM: a session that runs past the end of hours stays open and is no missed check-out', async () => {
    // Replaced rule (D2): the people who had not checked out were closed at 2:00 AM and marked missed check-out.
    await workUntil(t, as, [DEV2], '2027-03-02', '02:00'); // DEV2 is still checked in and working
    pkAt(t, '2027-03-02', '02:00', 5);
    await t.app.get(JobRunner).tick();
    const dev2 = await recordOf(DEV2, '2027-03-01');
    expect(dev2).toMatchObject({ missedCheckout: false, checkOutAt: null, openSession: true });
    expect(await recordOf(SQA1, '2027-03-01')).toMatchObject({ missedCheckout: false, checkOutAt: null });
    expect((await recordOf(DEV1, '2027-03-01'))!.missedCheckout).toBe(false); // checked out by hand
    expect(await prisma.auditLog.count({ where: { action: 'attendance.auto_closed' } })).toBe(0);
  });

  it('at 2:05 AM the official hours are over but the work day is not: the open session checks out, and a no-show is not absent yet', async () => {
    // Replaced rules (D1, D2, Q1): until noon a moment still belongs to Monday's work day, check-in is possible at any time, the
    // session left open at 2:00 AM checks out normally, and nobody is absent from Monday before the work day ends at noon.
    await workUntil(t, as, [DEV2], '2027-03-02', '02:05'); // DEV2 is still checked in and working
    const res = await today(DEV3);
    expect(res).toMatchObject({ date: '2027-03-01', canCheckIn: true, checkInWindow: 'before_hours', nextCheckIn: { date: '2027-03-02', start: '19:00' } });
    const out = await checkOut(DEV2);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ date: '2027-03-01', canCheckOut: false });
    expect((await monthDay(DEV3, '2027-03', '2027-03-01')).status).toBe('future');
    expect((await monthDay(DEV2, '2027-03', '2027-03-01')).status).toBe('late');
    expect((await monthDay(DEV1, '2027-03', '2027-03-01')).status).toBe('on_time');
  });

  it('a person who never checked in cannot check out, in the daytime either; from noon the no-show is absent', async () => {
    pkAt(t, '2027-03-02', '12:00');
    const res = await checkOut(DEV3);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('not_checked_in');
    // Moved here from 2:05 AM (D1): Monday's work day ended at noon.
    expect((await monthDay(DEV3, '2027-03', '2027-03-01')).status).toBe('absent');
  });
});

describe('a correction on a night shift', () => {
  it('reads 1:30 AM as the morning after the work day, and keeps the lateness from the evening', async () => {
    pkAt(t, '2027-03-02', '12:10');
    const asked = await (await as(DEV3)).post(`${API}/attendance/corrections`).send({ date: '2027-03-01', checkIn: '19:10', checkOut: '01:30', reason: 'The gate reader was down all night' }).expect(201);
    expect(asked.body.requested).toMatchObject({ checkIn: '2027-03-01T14:10:00.000Z', checkOut: '2027-03-01T20:30:00.000Z' }); // 7:10 PM and 1:30 AM on 2 March
    const approved = await (await as(DIRECTOR)).post(`${API}/attendance/corrections/${asked.body.id}/approve`).send({}).expect(200);
    expect(approved.body.status).toBe('approved');
    const record = await recordOf(DEV3, '2027-03-01');
    expect(record).toMatchObject({ lateMinutes: 0 });
    expect(record!.correctedCheckInAt!.toISOString()).toBe('2027-03-01T14:10:00.000Z');
    expect(record!.correctedCheckOutAt!.toISOString()).toBe('2027-03-01T20:30:00.000Z');
    expect((await monthDay(DEV3, '2027-03', '2027-03-01')).status).toBe('on_time');
  });

  it('refuses a time that has not happened yet', async () => {
    const res = await (await as(DEV1)).post(`${API}/attendance/corrections`).send({ date: '2027-03-02', checkOut: '01:30', reason: 'Tonight’s shift is not over' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('future_time');
  });
});

describe('Friday night runs into Saturday', () => {
  it('Friday 7:30 PM: check-in for Friday', async () => {
    pkAt(t, '2027-03-05', '19:30');
    expect((await checkIn(DEV1)).body).toMatchObject({ date: '2027-03-05', lateMinutes: 15, status: 'late' });
  });

  it('Saturday 1:00 AM is still Friday’s shift even though Saturday is a weekend: check-in and check-out work', async () => {
    await workUntil(t, as, [DEV1], '2027-03-06', '00:50'); // DEV1 works through Friday evening
    expect(await today(DEV3)).toMatchObject({ date: '2027-03-05', workingDay: true, canCheckIn: true, checkInWindow: 'open' });
    pkAt(t, '2027-03-06', '01:00');
    expect((await checkIn(DEV3)).status).toBe(200);
    expect(await recordOf(DEV3, '2027-03-05')).not.toBeNull();
    expect((await checkOut(DEV1)).status).toBe(200);
    expect((await recordOf(DEV1, '2027-03-05'))!.checkOutAt!.toISOString().startsWith('2027-03-05T20:00:')).toBe(true); // 1:00 AM on Saturday
    expect(await recordOf(DEV1, '2027-03-06')).toBeNull();
  });

  it('Saturday after 2:00 AM is still Friday’s work day until noon; the weekend is a day off where check-in is still possible', async () => {
    // Replaced rules (D1, Q1): a moment belongs to the work day until noon, and check-in is possible on any day. The official
    // hours (checkInWindow, nextCheckIn) are unchanged information.
    pkAt(t, '2027-03-06', '02:10');
    const sat = await today(DEV2);
    expect(sat).toMatchObject({ date: '2027-03-05', workingDay: true, canCheckIn: true, checkInWindow: 'day_off' });
    expect(sat.nextCheckIn).toEqual({ date: '2027-03-08', start: '19:00' });
    pkAt(t, '2027-03-06', '20:00');
    expect(await today(DEV2)).toMatchObject({ date: '2027-03-06', canCheckIn: true, checkInWindow: 'day_off' });
    // Sunday 1:00 AM belongs to Saturday's work day, a day off: the check-in is accepted and is never late.
    pkAt(t, '2027-03-07', '01:00');
    expect(await today(DEV2)).toMatchObject({ date: '2027-03-06', canCheckIn: true, checkInWindow: 'day_off' });
    const sunday = await checkIn(DEV2);
    expect(sunday.status).toBe(200);
    expect(sunday.body).toMatchObject({ date: '2027-03-06', workingDay: false, lateMinutes: 0 });
  });
});

describe('an ordinary day shift is not changed by any of this', () => {
  it('a new 9:00 AM to 6:00 PM schedule is refused: working hours must start at or after noon', async () => {
    // Replaced rule (OQ1, approved): a new schedule that starts before noon is refused, because the attendance day changes at noon.
    // The old 9:00 to 6:00 behaviour is still covered by the seeded schedule in m7-checkin.test.ts.
    const refused = await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send({ ...night, effectiveFrom: '2027-03-08', start: '09:00', end: '18:00', reason: 'Back to day hours' }).expect(400);
    expect(refused.body.code).toBe('schedule_starts_before_noon');
    expect(await prisma.workSchedule.count({ where: { effectiveFrom: new Date('2027-03-08T00:00:00.000Z') } })).toBe(0);
  });
});
