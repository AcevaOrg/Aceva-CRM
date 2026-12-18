import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttendanceMonthResponse, TeamMonthResponse, TeamTodayResponse, TodayResponse } from '@aceva/contracts';
import type { PrismaClient } from '../src/generated/prisma/client';
import { pkInstant } from '../src/common/pakistan-time';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt } from './m7-support';

/**
 * Stored daily hours (docs/PLAN-ATTENDANCE-SESSIONS.md, AC3): worked = the closed sessions added up, rounded down to whole
 * minutes once; the first 420 minutes (the schedule's regularMinutesPerDay, fixed at the day's first session) are regular,
 * the rest additional. April 2027 (5 April 2027 is a Monday). Official hours 7:00 PM to 2:00 AM, Monday to Friday.
 *
 * A person with an OPEN session must keep making requests or the 30-minute idle rule closes it: `walk()` moves the clock in
 * 15-minute steps and lets the people still at work make one ordinary request at each step. Check-outs happen some seconds
 * after the round minute (for example 00:00:20) so the totals are exact even though each request takes a few milliseconds.
 */
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const SQA1 = 'ACV-0011';

let t: TestApp;
let prisma: PrismaClient;
let as: ReturnType<typeof m7Personas>;

const ids = new Map<string, string>();
const idOf = async (empId: string) => {
  if (!ids.has(empId)) ids.set(empId, (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id);
  return ids.get(empId)!;
};
const dbDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const pk = (day: string, clock: string, seconds = 0) => {
  const [h, m] = clock.split(':').map(Number);
  return new Date(pkInstant(day, h * 60 + m).getTime() + seconds * 1000);
};
const recordOf = async (empId: string, day: string) =>
  prisma.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId: await idOf(empId), workDate: dbDay(day) } } });
type SessionRow = Awaited<ReturnType<PrismaClient['attendanceSession']['findMany']>>[number];
const effIn = (s: SessionRow) => s.correctedCheckInAt ?? s.checkInAt;
const effOut = (s: SessionRow) => s.correctedCheckOutAt ?? s.checkOutAt;
const sessionsOf = async (empId: string, day: string) =>
  (await prisma.attendanceSession.findMany({ where: { employeeId: await idOf(empId), workDate: dbDay(day) } })).sort((a, b) => effIn(a)!.getTime() - effIn(b)!.getTime());
const today = async (empId: string): Promise<TodayResponse> => (await (await as(empId)).get(`${API}/attendance/today`).expect(200)).body;
const checkIn = async (empId: string) => {
  const res = await (await as(empId)).post(`${API}/attendance/check-in`).send({});
  expect(res.status, `check-in of ${empId}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as TodayResponse;
};
const checkOut = async (empId: string) => {
  const res = await (await as(empId)).post(`${API}/attendance/check-out`).send({});
  expect(res.status, `check-out of ${empId}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as TodayResponse;
};
const month = async (empId: string, m: string): Promise<AttendanceMonthResponse> => (await (await as(empId)).get(`${API}/attendance/me?month=${m}`).expect(200)).body;
const hoursOf = async (empId: string, day: string) => {
  const r = await recordOf(empId, day);
  return r ? [r.workedMinutes, r.regularMinutes, r.additionalMinutes] : null;
};

/** Moves the clock forward in 15-minute steps; the people in `active` make one request (activity) at each step. */
async function walk(day: string, clock: string, active: string[], seconds = 0): Promise<void> {
  const target = pk(day, clock, seconds).getTime();
  for (;;) {
    const now = t.clock.now().getTime();
    if (now >= target) return;
    t.clock.set(new Date(Math.min(now + 15 * 60_000, target)));
    for (const empId of active) await (await as(empId)).get(`${API}/auth/me`).expect(200);
  }
}

/** AC3.7: the stored header equals the sessions (computed here independently of the server). */
async function expectHeaderMatchesSessions(empId: string, day: string): Promise<void> {
  const record = await recordOf(empId, day);
  const sessions = (await sessionsOf(empId, day)).filter((s) => s.state === 'active');
  const closed = sessions.filter((s) => effOut(s));
  const worked = Math.floor(closed.reduce((sum, s) => sum + (effOut(s)!.getTime() - effIn(s)!.getTime()), 0) / 60_000);
  const threshold = record!.regularThresholdMinutes ?? 420;
  const open = sessions.some((s) => !effOut(s));
  expect(record, `${empId} ${day}`).toMatchObject({
    openSession: open,
    workedMinutes: worked,
    regularMinutes: Math.min(worked, threshold),
    additionalMinutes: worked - Math.min(worked, threshold),
    autoCheckoutCount: sessions.filter((s) => s.closeReason === 'idle').length,
  });
  expect(record!.firstInAt?.toISOString()).toBe(effIn(sessions[0])!.toISOString());
  expect(record!.lastOutAt?.toISOString() ?? null).toBe(open ? null : new Date(Math.max(...closed.map((s) => effOut(s)!.getTime()))).toISOString());
}

/** The today card at 9:30 PM on Tuesday 6 April, read in the AC3.2 timeline and checked in AC3.3. */
let liveAt2130: TodayResponse | undefined;

const night = { start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5] };

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-04-05T02:00:00.000Z')); // 7:00 AM in Pakistan, Monday 5 April 2027
  await t.ensureFixtures();
  prisma = createTestPrisma();
  as = m7Personas(t);
  await prisma.holiday.deleteMany(); // this file uses its own calendar
});

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('set-up', () => {
  it('the Director saves 7:00 PM to 2:00 AM from Monday 5 April (regular minutes default to 420)', async () => {
    const res = await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send({ ...night, effectiveFrom: '2027-04-05', reason: 'Evening shift for the whole company' }).expect(201);
    expect(res.body.current).toMatchObject({ effectiveFrom: '2027-04-05', regularMinutesPerDay: 420 });
  });
});

describe('AC3.1 totals of 5, 7, 8 and 9 hours (Monday 5 April)', () => {
  it('5 h → 300/0, 7 h → 420/0, 8 h → 420/60, 9 h → 420/120', async () => {
    pkAt(t, '2027-04-05', '19:00');
    for (const who of [DEV1, DEV2, DEV3, SQA1]) await checkIn(who);

    await walk('2027-04-06', '00:00', [DEV1, DEV2, DEV3, SQA1], 20);
    const five = await checkOut(DEV1);
    expect(five.hours).toEqual({ workedMinutes: 300, regularMinutes: 300, additionalMinutes: 0, thresholdMinutes: 420 });
    await walk('2027-04-06', '02:00', [DEV2, DEV3, SQA1], 20);
    expect((await checkOut(DEV2)).hours).toMatchObject({ workedMinutes: 420, regularMinutes: 420, additionalMinutes: 0 });
    await walk('2027-04-06', '03:00', [DEV3, SQA1], 20);
    expect((await checkOut(DEV3)).hours).toMatchObject({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60 });
    await walk('2027-04-06', '04:00', [SQA1], 20);
    expect((await checkOut(SQA1)).hours).toMatchObject({ workedMinutes: 540, regularMinutes: 420, additionalMinutes: 120 });

    expect(await hoursOf(DEV1, '2027-04-05')).toEqual([300, 300, 0]);
    expect(await hoursOf(DEV2, '2027-04-05')).toEqual([420, 420, 0]);
    expect(await hoursOf(DEV3, '2027-04-05')).toEqual([480, 420, 60]);
    expect(await hoursOf(SQA1, '2027-04-05')).toEqual([540, 420, 120]);
    for (const who of [DEV1, DEV2, DEV3, SQA1]) {
      expect((await recordOf(who, '2027-04-05'))!.regularThresholdMinutes ?? 420).toBe(420);
      await expectHeaderMatchesSessions(who, '2027-04-05');
    }
  }, 120_000); // many real requests while the clock walks; the first test also signs everybody in (slow on a busy machine)
});

describe('AC3.2 to AC3.4 (Tuesday 6 April)', () => {
  it('AC3.2 two 4-hour sessions with a gap: 480 = 420 regular + 60 additional; the gap is not counted', async () => {
    pkAt(t, '2027-04-06', '15:00');
    await checkIn(DEV1);
    await walk('2027-04-06', '19:00', [DEV1]);
    for (const who of [DEV2, DEV3, SQA1]) await checkIn(who);
    await walk('2027-04-06', '19:00', [DEV1, DEV2, DEV3, SQA1], 10);
    expect((await checkOut(DEV1)).hours.workedMinutes).toBe(240);
    await walk('2027-04-06', '20:00', [DEV2, DEV3, SQA1]);
    await checkIn(DEV1);
    await walk('2027-04-06', '20:00', [DEV1, DEV2, DEV3, SQA1], 10);
    await checkOut(DEV2); // 19:00 to 20:00 (AC3.3 below)
    await checkOut(DEV3); // 19:00 to 20:00 (corrected in AC3.4 below)
    await walk('2027-04-06', '21:00', [DEV1, SQA1]);
    await checkIn(DEV2);
    await walk('2027-04-06', '21:30', [DEV1, SQA1, DEV2]);
    liveAt2130 = await today(DEV2); // checked in the AC3.3 test below
    const stored = await recordOf(DEV2, '2027-04-06');
    expect(stored).toMatchObject({ openSession: true, workedMinutes: 60, lastOutAt: null }); // AC3.3: the open session is not stored
    await walk('2027-04-06', '22:00', [DEV1, SQA1, DEV2], 10);
    await checkOut(DEV2);
    await walk('2027-04-07', '00:00', [DEV1, SQA1], 10);
    const out = await checkOut(DEV1);
    expect(out.hours).toEqual({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60, thresholdMinutes: 420 });
    expect(out.sessions.map((s) => s.minutes)).toEqual([240, 240]);
    expect(await hoursOf(DEV1, '2027-04-06')).toEqual([480, 420, 60]);
    await expectHeaderMatchesSessions(DEV1, '2027-04-06');
  }, 120_000);

  it('AC3.3 an open session is not in the stored total; the today card counts it live and marks it live', async () => {
    expect(liveAt2130).toBeDefined();
    expect(liveAt2130!.openSession).toBe(true);
    expect(liveAt2130!.hours.workedMinutes).toBe(60); // only the closed 7:00 to 8:00 PM session
    expect(liveAt2130!.liveWorkedMinutes).toBe(90); // + the running 9:00 to 9:30 PM
    expect(liveAt2130!.sessions.map((s) => s.open)).toEqual([false, true]);
    expect(liveAt2130!.sessions[1].minutes).toBeNull();
    // Afterwards both sessions are closed: 120 stored.
    expect(await hoursOf(DEV2, '2027-04-06')).toEqual([120, 120, 0]);
    await expectHeaderMatchesSessions(DEV2, '2027-04-06');
  });

  it('AC3.4 7 h 0 m 59 s gives 420/0 (rounded down once)', async () => {
    await walk('2027-04-07', '02:00', [SQA1], 59);
    expect((await checkOut(SQA1)).hours).toMatchObject({ workedMinutes: 420, regularMinutes: 420, additionalMinutes: 0 });
    expect(await hoursOf(SQA1, '2027-04-06')).toEqual([420, 420, 0]);
  });

  it('AC3.4 corrected times are used when present (a 1-hour session corrected to 7:00 PM to 2:00 AM → 420/0)', async () => {
    pkAt(t, '2027-04-07', '13:00');
    const [session] = await sessionsOf(DEV3, '2027-04-06');
    expect(await hoursOf(DEV3, '2027-04-06')).toEqual([60, 60, 0]);
    const asked = await (await as(DEV3)).post(`${API}/attendance/corrections`).send({ date: '2027-04-06', sessionId: session.id, checkIn: '19:00', checkOut: '02:00', reason: 'Forgot to check out, worked until 2 AM' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await (await as(DIRECTOR)).post(`${API}/attendance/corrections/${asked.body.id}/approve`).send({}).expect(200);
    const [after] = await sessionsOf(DEV3, '2027-04-06');
    expect(after.correctedCheckInAt!.toISOString()).toBe(pk('2027-04-06', '19:00').toISOString());
    expect(after.correctedCheckOutAt!.toISOString()).toBe(pk('2027-04-07', '02:00').toISOString());
    expect(after.checkInAt!.toISOString()).toBe(session.checkInAt!.toISOString()); // originals kept
    expect(after.checkOutAt!.toISOString()).toBe(session.checkOutAt!.toISOString());
    expect(await hoursOf(DEV3, '2027-04-06')).toEqual([420, 420, 0]);
    await expectHeaderMatchesSessions(DEV3, '2027-04-06');
  });
});


describe('AC3.5 the same rule on a holiday and on a Saturday', () => {
  it('8 h on a holiday → 420/60; 9 h on a Saturday → 420/120; never late', async () => {
    await (await as(DIRECTOR)).post(`${API}/holidays`).send({ date: '2027-04-08', name: 'Test Holiday', reason: 'Announced by management' }).expect(201);
    pkAt(t, '2027-04-08', '19:00');
    expect((await checkIn(DEV2)).lateMinutes).toBe(0);
    await walk('2027-04-09', '03:00', [DEV2], 20);
    expect((await checkOut(DEV2)).hours).toMatchObject({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60 });

    pkAt(t, '2027-04-10', '14:00'); // Saturday
    expect((await checkIn(DEV1)).lateMinutes).toBe(0);
    await walk('2027-04-10', '23:00', [DEV1], 20);
    expect((await checkOut(DEV1)).hours).toMatchObject({ workedMinutes: 540, regularMinutes: 420, additionalMinutes: 120 });
    expect(await hoursOf(DEV2, '2027-04-08')).toEqual([480, 420, 60]);
    expect(await hoursOf(DEV1, '2027-04-10')).toEqual([540, 420, 120]);
  }, 120_000);
});

describe('AC3.6 the threshold is fixed at the day’s first session', () => {
  let before: Array<{ id: string; workedMinutes: number; regularMinutes: number; additionalMinutes: number; regularThresholdMinutes: number | null }> = [];

  it('a schedule with 480 regular minutes saved later the same day does not change that day (420/60), nor any earlier day', async () => {
    pkAt(t, '2027-04-12', '15:00');
    await checkIn(DEV1);
    await walk('2027-04-12', '16:00', [DEV1], 10); // one hour at work: still active every 15 minutes (the 30-minute idle rule)
    await checkOut(DEV1);
    before = await prisma.attendanceRecord.findMany({
      where: { workDate: { lt: dbDay('2027-04-12') } },
      select: { id: true, workedMinutes: true, regularMinutes: true, additionalMinutes: true, regularThresholdMinutes: true },
      orderBy: { id: 'asc' },
    });
    expect(before.length).toBeGreaterThan(5);

    pkAt(t, '2027-04-12', '16:30');
    const saved = await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send({ ...night, effectiveFrom: '2027-04-12', regularMinutesPerDay: 480, reason: 'Eight regular hours from today' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect(saved.body.current).toMatchObject({ effectiveFrom: '2027-04-12', regularMinutesPerDay: 480 });

    pkAt(t, '2027-04-12', '17:00');
    await checkIn(DEV1);
    await walk('2027-04-13', '00:00', [DEV1], 10);
    const out = await checkOut(DEV1);
    expect(out.hours).toEqual({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60, thresholdMinutes: 420 });
    expect((await recordOf(DEV1, '2027-04-12'))!.regularThresholdMinutes).toBe(420);
    await expectHeaderMatchesSessions(DEV1, '2027-04-12');
  }, 120_000);

  it('the next day, whose first session starts under the new schedule, uses 480 (480/0)', async () => {
    pkAt(t, '2027-04-13', '19:00');
    await checkIn(DEV2);
    await walk('2027-04-14', '03:00', [DEV2], 20);
    expect((await checkOut(DEV2)).hours).toEqual({ workedMinutes: 480, regularMinutes: 480, additionalMinutes: 0, thresholdMinutes: 480 });
    expect((await recordOf(DEV2, '2027-04-13'))!.regularThresholdMinutes).toBe(480);
  }, 120_000);

  it('every earlier day kept its hours and threshold', async () => {
    const after = await prisma.attendanceRecord.findMany({
      where: { workDate: { lt: dbDay('2027-04-12') } },
      select: { id: true, workedMinutes: true, regularMinutes: true, additionalMinutes: true, regularThresholdMinutes: true },
      orderBy: { id: 'asc' },
    });
    expect(after).toEqual(before);
  });
});

describe('AC3.8 month view and team month: per day and per month, totals = sum of the days', () => {
  it('my month lists worked / regular / additional / automatic check-outs per day; the totals add up', async () => {
    pkAt(t, '2027-04-14', '13:00');
    const dev1 = await month(DEV1, '2027-04');
    const byDay = new Map(dev1.days.map((d) => [d.date, d]));
    expect(byDay.get('2027-04-05')!.hours).toEqual({ workedMinutes: 300, regularMinutes: 300, additionalMinutes: 0, thresholdMinutes: 420 });
    expect(byDay.get('2027-04-06')!.hours).toMatchObject({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60 });
    expect(byDay.get('2027-04-06')!.sessions).toHaveLength(2);
    expect(byDay.get('2027-04-10')!.hours).toMatchObject({ workedMinutes: 540, regularMinutes: 420, additionalMinutes: 120 });
    expect(byDay.get('2027-04-12')!.hours).toMatchObject({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60, thresholdMinutes: 420 });
    expect(byDay.get('2027-04-07')!.hours).toBeNull(); // no session that day
    expect(byDay.get('2027-04-07')!.sessions).toEqual([]);
    const sum = (k: 'workedMinutes' | 'regularMinutes' | 'additionalMinutes') => dev1.days.reduce((a, d) => a + (d.hours?.[k] ?? 0), 0);
    expect(dev1.totals).toMatchObject({ workedMinutes: 1800, regularMinutes: 1560, additionalMinutes: 240, autoCheckouts: 0 });
    expect(dev1.totals.workedMinutes).toBe(sum('workedMinutes'));
    expect(dev1.totals.regularMinutes).toBe(sum('regularMinutes'));
    expect(dev1.totals.additionalMinutes).toBe(sum('additionalMinutes'));
    expect(dev1.totals.autoCheckouts).toBe(dev1.days.reduce((a, d) => a + d.autoCheckouts, 0));

    const dev2 = await month(DEV2, '2027-04');
    expect(dev2.totals).toMatchObject({ workedMinutes: 1500, regularMinutes: 1440, additionalMinutes: 60, autoCheckouts: 0 });
  });

  it('the team month (CTO) gives the same totals per person; the team board gives the day’s worked minutes', async () => {
    const cto = await as(CTO);
    const summary: TeamMonthResponse = (await cto.get(`${API}/attendance/team/summary?month=2027-04`).expect(200)).body;
    const row = (empId: string) => summary.rows.find((r) => r.empId === empId)!;
    expect(row(DEV1)).toMatchObject({ workedMinutes: 1800, regularMinutes: 1560, additionalMinutes: 240, autoCheckouts: 0 });
    expect(row(DEV2)).toMatchObject({ workedMinutes: 1500, regularMinutes: 1440, additionalMinutes: 60, autoCheckouts: 0 });
    expect(row(DEV3)).toMatchObject({ workedMinutes: 900, regularMinutes: 840, additionalMinutes: 60 }); // 480 + 420 (corrected)
    expect(row(SQA1)).toMatchObject({ workedMinutes: 960, regularMinutes: 840, additionalMinutes: 120 }); // 540 + 420

    const board: TeamTodayResponse = (await cto.get(`${API}/attendance/team?date=2027-04-06`).expect(200)).body;
    expect(board.rows.find((r) => r.empId === DEV1)!.workedMinutes).toBe(480);
    expect(board.rows.find((r) => r.empId === DEV2)!.workedMinutes).toBe(120);
  });
});

describe('AC3.7 every stored header equals its sessions', () => {
  it('after all of the above', async () => {
    const sessions = await prisma.attendanceSession.findMany({ include: { employee: { select: { empId: true } } } });
    const days = new Set(sessions.map((s) => `${s.employee.empId}|${s.workDate.toISOString().slice(0, 10)}`));
    expect(days.size).toBeGreaterThan(10);
    for (const key of days) {
      const [empId, day] = key.split('|');
      await expectHeaderMatchesSessions(empId, day);
    }
  });
});
