import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttendanceMonthResponse, MyHoursResponse, TeamMonthResponse, TodayResponse } from '@aceva/contracts';
import type { PrismaClient } from '../src/generated/prisma/client';
import { dec } from '../src/common/money';
import { pkInstant } from '../src/common/pakistan-time';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt } from './m7-support';

/**
 * Hours behind (docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md): GET /attendance/me/hours (H13, H18) and the "Behind (month)" column of the
 * Team month summary (it matches the person's own figure, people below the viewer only, 403 without attendance.view_team).
 *
 * Official hours 7:00 PM to 2:00 AM, Monday to Friday, 7 regular hours a day, from Monday 1 March 2027. Before that the seeded 9 AM
 * to 6 PM schedule (also 7 regular hours) is in force. DEV1's March, crafted in the database:
 *   week 1 (Mon 1 to Fri 5): 7h every day except Tuesday 2nd, 5h   → 1,980 minutes
 *   Mon 8: 7h, Tue 9: 5h                                            →   720 minutes
 *   Wed 10: approved HALF-day leave (3h 30m required), and a real session from 7:00 PM, read at 9:00 PM (2h running)
 *   Thu 11: a leave still waiting for approval (does not lower the required hours, and is after today anyway)
 * Viewed on Wednesday 10 March at 9:00 PM:
 *   week  (Mon 8 to Wed 10):  required 420 + 420 + 210 = 1,050; worked 420 + 300 + 120 = 840; gap 210;
 *                             today 210 - 120 = 90 left today; behind 120
 *   month (Mon 1 to Wed 10):  required 5 × 420 + 1,050 = 3,150; worked 1,980 + 840 = 2,820; gap 330; left today 90; behind 240
 */
const CEO = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const FINANCE = 'ACV-0010';
/** The people who make requests while DEV1's session runs. */
const PEOPLE = [DEV1, DEV2, CTO, DIRECTOR];

let t: TestApp;
let prisma: PrismaClient;
let as: ReturnType<typeof m7Personas>;

const idOf = async (empId: string) => (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id;
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const pk = (d: string, hhmm: string, seconds = 0) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(pkInstant(d, h * 60 + m).getTime() + seconds * 1000);
};
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

const myHours = async (empId: string, query = ''): Promise<MyHoursResponse> => {
  const res = await (await as(empId)).get(`${API}/attendance/me/hours${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const teamMonth = async (empId: string, month: string): Promise<TeamMonthResponse> => (await (await as(empId)).get(`${API}/attendance/team/summary?month=${month}`).expect(200)).body;
const myMonth = async (empId: string, month: string): Promise<AttendanceMonthResponse> => (await (await as(empId)).get(`${API}/attendance/me?month=${month}`).expect(200)).body;
const today = async (empId: string): Promise<TodayResponse> => (await (await as(empId)).get(`${API}/attendance/today`).expect(200)).body;

/** Moves the clock forward in 15-minute steps; the people in `active` make one ordinary request (activity) at each step. */
async function walk(d: string, clock: string, active: string[], seconds = 0): Promise<void> {
  const target = pk(d, clock, seconds).getTime();
  for (;;) {
    const now = t.clock.now().getTime();
    if (now >= target) return;
    t.clock.set(new Date(Math.min(now + 15 * 60_000, target)));
    for (const empId of active) await (await as(empId)).get(`${API}/auth/me`).expect(200);
  }
}

/** A crafted, closed 7 PM day of `minutes` worked (7 regular hours, the rest additional). */
const crafted = (employeeId: string, d: string, minutes: number) => {
  const checkIn = pk(d, '19:00');
  const checkOut = new Date(checkIn.getTime() + minutes * 60_000);
  const regular = Math.min(420, minutes);
  return {
    employeeId, workDate: day(d), checkInAt: checkIn, checkOutAt: checkOut, firstInAt: checkIn, lastOutAt: checkOut,
    workedMinutes: minutes, regularMinutes: regular, additionalMinutes: minutes - regular, regularThresholdMinutes: 420,
  };
};

const night = { start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5] };

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-03-01T02:00:00.000Z')); // 7:00 AM in Pakistan, Monday 1 March 2027
  await t.ensureFixtures();
  prisma = createTestPrisma();
  as = m7Personas(t);
  await prisma.holiday.deleteMany(); // this file uses its own calendar

  const dev1 = await idOf(DEV1);
  await prisma.attendanceRecord.createMany({
    data: [
      crafted(dev1, '2027-03-01', 420),
      crafted(dev1, '2027-03-02', 300),
      crafted(dev1, '2027-03-03', 420),
      crafted(dev1, '2027-03-04', 420),
      crafted(dev1, '2027-03-05', 420),
      crafted(dev1, '2027-03-08', 420),
      crafted(dev1, '2027-03-09', 300),
    ],
  });
  const types = Object.fromEntries((await prisma.leaveType.findMany()).map((tp) => [tp.key, tp.id]));
  await prisma.leaveRequest.createMany({
    data: [
      { employeeId: dev1, leaveTypeId: types.casual, fromDate: day('2027-03-10'), toDate: day('2027-03-10'), days: dec('0.5'), halfDay: true, reason: 'Crafted for the test', status: 'approved' },
      { employeeId: dev1, leaveTypeId: types.casual, fromDate: day('2027-03-11'), toDate: day('2027-03-11'), days: dec('1'), reason: 'Crafted for the test', status: 'pending_manager' },
    ],
  });
});

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('set-up', () => {
  it('the Director saves 7:00 PM to 2:00 AM from Monday 1 March (7 regular hours a day)', async () => {
    const res = await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send({ ...night, effectiveFrom: '2027-03-01', reason: 'Evening shift for the whole company' }).expect(201);
    expect(res.body.current).toMatchObject({ effectiveFrom: '2027-03-01', regularMinutesPerDay: 420 });
  });
});

describe('GET /attendance/me/hours', () => {
  let running: MyHoursResponse;

  it('H13 a signed-out request is refused with 401', async () => {
    await t.anonymous().get(`${API}/attendance/me/hours`).expect(401);
  });

  it('while a 2-hour session runs on Wednesday 10 March: the week, the month and the split', async () => {
    // Everybody signs in first (a sign-in may nudge the clock a few seconds), then stays active so nobody signs in again later.
    pkAt(t, '2027-03-10', '18:50');
    for (const who of PEOPLE) await as(who);
    pkAt(t, '2027-03-10', '19:00');
    const res = await (await as(DEV1)).post(`${API}/attendance/check-in`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await walk('2027-03-10', '21:00', PEOPLE, 10);

    running = await myHours(DEV1);
    expect(running.date).toBe('2027-03-10');
    expect(running.date).toBe((await today(DEV1)).date); // the same attendance day as /attendance/today
    expect(running.scheduleSet).toBe(true);
    // The test clock runs on from where it was set: the server time is a moment before "now", never after.
    const lag = t.clock.now().getTime() - Date.parse(running.serverTime);
    expect(lag).toBeGreaterThanOrEqual(0);
    expect(lag).toBeLessThan(30_000);
    expect(running.week).toEqual({ from: '2027-03-08', to: '2027-03-14', requiredMinutes: 1050, workedMinutes: 840, behindMinutes: 120, leftTodayMinutes: 90, aheadMinutes: 0 });
    expect(running.month).toEqual({ from: '2027-03-01', to: '2027-03-31', requiredMinutes: 3150, workedMinutes: 2820, behindMinutes: 240, leftTodayMinutes: 90, aheadMinutes: 0 });
  }, 120_000);

  it('H18 total hours this month = the stored March hours + the running session', async () => {
    const stored = (await myMonth(DEV1, '2027-03')).totals.workedMinutes;
    const card = await today(DEV1);
    expect(card.openSession).toBe(true);
    const runningSession = card.liveWorkedMinutes - card.hours.workedMinutes;
    expect(stored).toBe(2700);
    expect(runningSession).toBe(120);
    expect(running.month.workedMinutes).toBe(stored + runningSession);
  });

  it('H13 only your own figures: ?empId= changes nothing, and another person gets their own', async () => {
    // The same figures (the server time moves on a little between two requests).
    const figures = (h: MyHoursResponse) => ({ ...h, serverTime: '' });
    expect(figures(await myHours(DEV1, `?empId=${DEV2}`))).toEqual(figures(running));
    expect(figures(await myHours(DEV1, `?empId=${DEV2}&emp_id=${DEV2}`))).toEqual(figures(running));
    // DEV2 has nothing stored in March: Monday and Tuesday are behind, today's 7 hours are still to come.
    const other = await myHours(DEV2, `?empId=${DEV1}`);
    expect(other.week).toMatchObject({ requiredMinutes: 1260, workedMinutes: 0, behindMinutes: 840, leftTodayMinutes: 420 });
    // 1 to 10 March: 8 working days, today's included.
    expect(other.month).toMatchObject({ requiredMinutes: 8 * 420, workedMinutes: 0, behindMinutes: 7 * 420, leftTodayMinutes: 420 });
  });

  it('the Team "Behind (month)" column matches the person\'s own monthly figure (session still running)', async () => {
    const cto = await teamMonth(CTO, '2027-03');
    expect(cto.rows.find((r) => r.empId === DEV1)?.behindMinutes).toBe(running.month.behindMinutes);
    expect(cto.rows.find((r) => r.empId === DEV2)?.behindMinutes).toBe((await myHours(DEV2)).month.behindMinutes);
    const director = await teamMonth(DIRECTOR, '2027-03');
    expect(director.rows.find((r) => r.empId === DEV1)?.behindMinutes).toBe(running.month.behindMinutes);
  });

  it('H12/H18 after check-out the figures stay the same and equal the stored hours', async () => {
    await walk('2027-03-10', '21:00', PEOPLE, 20);
    const out = await (await as(DEV1)).post(`${API}/attendance/check-out`).send({});
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect((out.body as TodayResponse).hours.workedMinutes).toBe(120);
    const after = await myHours(DEV1);
    expect(after.week).toEqual(running.week);
    expect(after.month).toEqual(running.month);
    expect(after.month.workedMinutes).toBe((await myMonth(DEV1, '2027-03')).totals.workedMinutes);
  });

  it('the next morning before noon is still Wednesday; from noon Thursday the waiting leave does not lower the required hours', async () => {
    pkAt(t, nextDay('2027-03-10'), '11:00');
    expect((await myHours(DEV1)).date).toBe('2027-03-10');
    pkAt(t, '2027-03-11', '12:30');
    const thursday = await myHours(DEV1);
    expect(thursday.date).toBe('2027-03-11');
    // Wednesday's 90 minutes are now behind; Thursday's 7 hours (the leave is still waiting) are left today.
    expect(thursday.week).toMatchObject({ requiredMinutes: 1050 + 420, workedMinutes: 840, behindMinutes: 210, leftTodayMinutes: 420 });
  });
});

describe('Team "Behind (month)" column: who sees it', () => {
  it('only people below the viewer appear, each with a figure', async () => {
    const cto = await teamMonth(CTO, '2027-03');
    const ctoIds = cto.rows.map((r) => r.empId);
    expect(ctoIds).toContain(DEV1);
    for (const above of [CEO, DIRECTOR, CTO, FINANCE]) expect(ctoIds).not.toContain(above);
    for (const r of cto.rows) expect(typeof r.behindMinutes).toBe('number');

    const directorIds = (await teamMonth(DIRECTOR, '2027-03')).rows.map((r) => r.empId);
    expect(directorIds).toEqual(expect.arrayContaining([CTO, DEV1, FINANCE]));
    for (const notBelow of [CEO, DIRECTOR]) expect(directorIds).not.toContain(notBelow);
  });

  it('a past month is compared with the whole month (February 2027: 20 weekdays of 7 hours, nothing worked)', async () => {
    const feb = await teamMonth(CTO, '2027-02');
    expect(feb.rows.find((r) => r.empId === DEV1)?.behindMinutes).toBe(20 * 420);
  });

  it('a month that has not started yet by the work day owes nothing yet: 0, not "no schedule" (the 1st of a month before noon)', async () => {
    const april = await teamMonth(CTO, '2027-04');
    expect(april.rows.length).toBeGreaterThan(0);
    for (const r of april.rows) expect(r.behindMinutes, r.empId).toBe(0);
  });

  it('without attendance.view_team the summary is refused (403)', async () => {
    await (await as(FINANCE)).get(`${API}/attendance/team/summary?month=2027-03`).expect(403);
    await (await as(DEV1)).get(`${API}/attendance/team/summary?month=2027-03`).expect(403);
  });
});
