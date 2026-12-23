import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttendanceDayView, AttendanceMonthResponse, AttendanceSessionView, TodayResponse } from '@aceva/contracts';
import type { PrismaClient } from '../src/generated/prisma/client';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import { SessionService } from '../src/auth/session/session.service';
import { pkInstant } from '../src/common/pakistan-time';
import { JobRunner } from '../src/jobs/job-runner.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { Client } from './helpers/app';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt } from './m7-support';

/**
 * Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md, acceptance criteria AC1 and AC2): check in and out at any time, many
 * times a day; the noon work day; lateness from the first check-in against the official 7:00 PM to 2:00 AM schedule; absence
 * only once the work day is over (noon the next day). March 2027 (1 March 2027 is a Monday). The clock only moves forward.
 *
 * A person with an OPEN session must keep making requests (activity) or the 30-minute idle rule closes it: `walk()` moves the
 * clock in 15-minute steps and lets the people still at work make one ordinary request at each step.
 * Check-outs happen some seconds after the round minute (for example 16:00:10) so the whole-minute totals are exact even though
 * each request takes a few milliseconds.
 */
const DIRECTOR = 'ACV-0003';
const DEV1 = 'ACV-0006'; // Karachi office
const DEV2 = 'ACV-0007'; // Karachi office
const DEV3 = 'ACV-0008'; // Remote office
const SALES1 = 'ACV-0009';
const FINANCE = 'ACV-0010';
const SQA1 = 'ACV-0011';
const SALES2 = 'ACV-0012';
const SQA2 = 'ACV-0013'; // Dadu office (no office networks)
const SALES3 = 'ACV-0014';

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
/** The person's sessions of a work day, in time order (effective check-in). */
const sessionsOf = async (empId: string, day: string) =>
  (await prisma.attendanceSession.findMany({ where: { employeeId: await idOf(empId), workDate: dbDay(day) } })).sort((a, b) => effIn(a)!.getTime() - effIn(b)!.getTime());
const today = async (empId: string): Promise<TodayResponse> => (await (await as(empId)).get(`${API}/attendance/today`).expect(200)).body;
const checkIn = async (empId: string, ip?: string) => {
  const r = (await as(empId)).post(`${API}/attendance/check-in`);
  return (ip ? r.set('X-Forwarded-For', ip) : r).send({});
};
const checkOut = async (empId: string) => (await as(empId)).post(`${API}/attendance/check-out`).send({});
const month = async (empId: string, m: string): Promise<AttendanceMonthResponse> => (await (await as(empId)).get(`${API}/attendance/me?month=${m}`).expect(200)).body;
const dayOfMonth = async (empId: string, m: string, date: string): Promise<AttendanceDayView> => (await month(empId, m)).days.find((d) => d.date === date)!;

/**
 * Moves the clock forward to `day clock` in 15-minute steps. At each step every person in `active` makes one ordinary request
 * (activity), so the 30-minute idle rule never closes the session they still have open.
 */
async function walk(day: string, clock: string, active: string[], seconds = 0): Promise<void> {
  const target = pk(day, clock, seconds).getTime();
  for (;;) {
    const now = t.clock.now().getTime();
    if (now >= target) return;
    t.clock.set(new Date(Math.min(now + 15 * 60_000, target)));
    for (const empId of active) await (await as(empId)).get(`${API}/auth/me`).expect(200);
  }
}

/** The day header must equal what its sessions say (AC3.7): computed here independently of the server. */
async function expectHeaderMatchesSessions(empId: string, day: string): Promise<void> {
  const record = await recordOf(empId, day);
  const sessions = (await sessionsOf(empId, day)).filter((s) => s.state === 'active');
  const closed = sessions.filter((s) => effOut(s));
  const workedMs = closed.reduce((sum, s) => sum + (effOut(s)!.getTime() - effIn(s)!.getTime()), 0);
  const worked = Math.floor(workedMs / 60_000);
  const threshold = record!.regularThresholdMinutes ?? 420;
  const open = sessions.some((s) => !effOut(s));
  expect(record).toMatchObject({
    openSession: open,
    workedMinutes: worked,
    regularMinutes: Math.min(worked, threshold),
    additionalMinutes: worked - Math.min(worked, threshold),
    autoCheckoutCount: sessions.filter((s) => s.closeReason === 'idle').length,
  });
  expect(record!.firstInAt?.toISOString()).toBe(effIn(sessions[0])!.toISOString());
  expect(record!.lastOutAt?.toISOString() ?? null).toBe(open ? null : new Date(Math.max(...closed.map((s) => effOut(s)!.getTime()))).toISOString());
}

let sales2Web: Client;

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-02-26T03:00:00.000Z')); // 8:00 AM in Pakistan, Friday 26 February 2027 (seeded 9:00 AM to 6:00 PM)
  await t.ensureFixtures();
  prisma = createTestPrisma();
  as = m7Personas(t);
  // Module 5 seeds demo holidays; this file uses its own calendar.
  await prisma.holiday.deleteMany();
});

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('the seeded 9:00 AM to 6:00 PM schedule: the work day starts at 9:00 AM (the earlier of noon and the start)', () => {
  it('8:59 AM still belongs to the day before; a 9:10 AM check-in stays on its own day, on time', async () => {
    pkAt(t, '2027-02-26', '08:59');
    expect((await today(SALES1)).date).toBe('2027-02-25');
    pkAt(t, '2027-02-26', '09:10');
    const res = await checkIn(SALES1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-02-26', lateMinutes: 0, status: 'on_time' });
    expect((await sessionsOf(SALES1, '2027-02-26'))).toHaveLength(1);
    pkAt(t, '2027-02-26', '09:30', 10);
    expect((await checkOut(SALES1)).status).toBe(200);
    expect((await recordOf(SALES1, '2027-02-26'))!.workedMinutes).toBe(20);
  });
});

describe('set-up: the official hours are 7:00 PM to 2:00 AM, Monday to Friday, 15 minutes grace', () => {
  it('the Director saves the evening schedule from Monday 1 March', async () => {
    const night = { effectiveFrom: '2027-03-01', start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], reason: 'Evening shift for the whole company' };
    const res = await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send(night).expect(201);
    // Saved on Friday 26 February (the clock is there): the schedule is "upcoming" until Monday 1 March, and `current` is still the
    // seeded 9:00 AM to 6:00 PM one. (`current` is the schedule in effect today, as it always was.)
    expect(res.body.current).toMatchObject({ start: '09:00', end: '18:00' });
    expect(res.body.upcoming).toHaveLength(1);
    expect(res.body.upcoming[0]).toMatchObject({ effectiveFrom: '2027-03-01', start: '19:00', end: '02:00', regularMinutesPerDay: 420 });
  });
});

describe('AC2.7 days stored before the change keep their work_date', () => {
  it('a day recorded under the old 9:00 AM schedule (check-in 8:30 AM) stays on its stored date in the month view', async () => {
    // A one-row day from before sessions, as the migration's backfill leaves it: the header plus one backfilled session.
    const employeeId = await idOf(DEV3);
    const record = await prisma.attendanceRecord.create({
      data: {
        employeeId,
        workDate: dbDay('2027-02-16'),
        checkInAt: pk('2027-02-16', '08:30'),
        checkOutAt: pk('2027-02-16', '17:30'),
        lateMinutes: 0,
        firstInAt: pk('2027-02-16', '08:30'),
        lastOutAt: pk('2027-02-16', '17:30'),
        workedMinutes: 540,
        regularMinutes: 420,
        additionalMinutes: 120,
      },
    });
    await prisma.attendanceSession.create({
      data: { employeeId, recordId: record.id, workDate: dbDay('2027-02-16'), checkInAt: pk('2027-02-16', '08:30'), checkOutAt: pk('2027-02-16', '17:30'), origin: 'backfill', closeReason: 'manual', legacy: true },
    });
    const feb = await month(DEV3, '2027-02');
    const day16 = feb.days.find((d) => d.date === '2027-02-16')!;
    expect(day16).toMatchObject({ status: 'on_time', checkIn: pk('2027-02-16', '08:30').toISOString(), checkOut: pk('2027-02-16', '17:30').toISOString() });
    expect(day16.sessions).toHaveLength(1);
    expect(day16.sessions[0]).toMatchObject({ origin: 'backfill', open: false, minutes: 540 });
    expect(day16.hours).toMatchObject({ workedMinutes: 540, regularMinutes: 420, additionalMinutes: 120 });
    // The 8:30 AM check-in is NOT moved to the evening before by the new work-day rule.
    expect(feb.days.find((d) => d.date === '2027-02-15')!.sessions).toEqual([]);
    expect(await recordOf(DEV3, '2027-02-15')).toBeNull();
  });
});

describe('AC1 many sessions a day, at any time (Monday 1 March)', () => {
  it('AC1.1 / AC2.1 a check-in at 3:00 PM is accepted (no window check), on work day Monday, on time', async () => {
    pkAt(t, '2027-03-01', '15:00');
    const res = await checkIn(DEV1);
    expect(res.status).toBe(200);
    const body = res.body as TodayResponse;
    expect(body).toMatchObject({ date: '2027-03-01', status: 'on_time', lateMinutes: 0, openSession: true, canCheckIn: false, canCheckOut: true, autoCheckouts: 0 });
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]).toMatchObject({ open: true, origin: 'live', closeReason: null, checkOut: null, minutes: null, unclosed: false });
    const [session] = await sessionsOf(DEV1, '2027-03-01');
    expect(session).toMatchObject({ origin: 'live', state: 'active', closeReason: null, checkOutAt: null });
    expect(body.sessions[0].id).toBe(session.id);
    const record = await recordOf(DEV1, '2027-03-01');
    expect(record!.checkInAt!.toISOString()).toBe(session.checkInAt!.toISOString()); // the day's original = the first session's
    expect(session.recordId).toBe(record!.id);
    await expectHeaderMatchesSessions(DEV1, '2027-03-01');
  });

  it('AC1.4 with no open session a check-out is 409 (not_checked_in with no session; already_checked_out with closed ones)', async () => {
    await walk('2027-03-01', '16:00', [DEV1], 10); // DEV1 works meanwhile: an hour without activity would check the open session out
    const none = await checkOut(SQA2);
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('not_checked_in');

    const out = await checkOut(DEV1);
    expect(out.status).toBe(200);
    const body = out.body as TodayResponse;
    expect(body).toMatchObject({ openSession: false, canCheckIn: true, canCheckOut: false });
    expect(body.sessions[0]).toMatchObject({ open: false, closeReason: 'manual', minutes: 60 });
    expect(body.hours).toEqual({ workedMinutes: 60, regularMinutes: 60, additionalMinutes: 0, thresholdMinutes: 420 });

    const again = await checkOut(DEV1);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('already_checked_out');
    const [session] = await sessionsOf(DEV1, '2027-03-01');
    expect(effOut(session)!.getTime()).toBeGreaterThanOrEqual(effIn(session)!.getTime()); // never before the check-in
    await expectHeaderMatchesSessions(DEV1, '2027-03-01');
  });

  it('AC1.2 after a closed session a new check-in gives 200 and a second open session; lateness unchanged', async () => {
    pkAt(t, '2027-03-01', '17:00');
    const res = await checkIn(DEV1);
    expect(res.status).toBe(200);
    const body = res.body as TodayResponse;
    expect(body).toMatchObject({ date: '2027-03-01', lateMinutes: 0, status: 'on_time', openSession: true });
    expect(body.sessions).toHaveLength(2);
    expect(body.sessions.map((s: AttendanceSessionView) => s.open)).toEqual([false, true]);
    expect(await sessionsOf(DEV1, '2027-03-01')).toHaveLength(2);
    expect((await recordOf(DEV1, '2027-03-01'))!.lateMinutes).toBe(0);
  });

  it('AC1.3 with an open session a check-in is 409 already_checked_in and adds no row', async () => {
    const res = await checkIn(DEV1);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('already_checked_in');
    expect(await sessionsOf(DEV1, '2027-03-01')).toHaveLength(2);
  });

  it('AC1.3 two check-ins at the same moment create exactly one session', async () => {
    const dev2 = await as(DEV2);
    const results = await Promise.all([dev2.post(`${API}/attendance/check-in`).send({}), dev2.post(`${API}/attendance/check-in`).send({})]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('already_checked_in');
    expect(await sessionsOf(DEV2, '2027-03-01')).toHaveLength(1);
    expect(await prisma.attendanceSession.count({ where: { employeeId: await idOf(DEV2), checkOutAt: null, correctedCheckOutAt: null, state: 'active' } })).toBe(1);
  });

  it('AC1.5 two check-outs in one day both succeed; the day record keeps the FIRST session’s original check-out', async () => {
    await walk('2027-03-01', '18:00', [DEV1, DEV2], 10); // both have an open session since 5:00 PM and keep working
    const first = (await sessionsOf(DEV1, '2027-03-01'))[0];
    const res = await checkOut(DEV1);
    expect(res.status).toBe(200);
    expect((res.body as TodayResponse).hours).toMatchObject({ workedMinutes: 120, regularMinutes: 120, additionalMinutes: 0 });
    const record = await recordOf(DEV1, '2027-03-01');
    expect(record!.checkOutAt!.toISOString()).toBe(first.checkOutAt!.toISOString()); // never rewritten (C1)
    const sessions = await sessionsOf(DEV1, '2027-03-01');
    expect(record!.lastOutAt!.toISOString()).toBe(sessions[1].checkOutAt!.toISOString());
    expect(sessions.every((s) => s.closeReason === 'manual')).toBe(true);
    await expectHeaderMatchesSessions(DEV1, '2027-03-01');
    expect((await checkOut(DEV2)).status).toBe(200);
  });

  it('AC1.7 every check-in and check-out writes its own audit row with the session id', async () => {
    const sessionIds = (await sessionsOf(DEV1, '2027-03-01')).map((s) => s.id).sort();
    const actorId = await idOf(DEV1);
    const ins = await prisma.auditLog.findMany({ where: { action: 'attendance.checked_in', actorId } });
    const outs = await prisma.auditLog.findMany({ where: { action: 'attendance.checked_out', actorId } });
    expect(ins.map((a) => (a.details as { sessionId?: string }).sessionId).sort()).toEqual(sessionIds);
    expect(outs.map((a) => (a.details as { sessionId?: string }).sessionId).sort()).toEqual(sessionIds);
  });
});

describe('AC1.1 / AC2 the evening and the night of Monday 1 March', () => {
  it('AC1.1 7:00 PM and 7:10 PM check-ins are on time (grace to 7:15 PM)', async () => {
    pkAt(t, '2027-03-01', '19:00');
    expect((await checkIn(SALES3)).body).toMatchObject({ date: '2027-03-01', lateMinutes: 0, status: 'on_time' });
    await walk('2027-03-01', '19:10', [SALES3]);
    const res = await checkIn(SQA1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 0, status: 'on_time' });
    await walk('2027-03-01', '19:30', [SALES3, SQA1]);
    expect((await checkOut(SQA1)).status).toBe(200);
  });

  it('AC2.1 a first check-in at 9:00 PM is on Monday and 105 minutes late', async () => {
    await walk('2027-03-01', '21:00', [SALES3]);
    const res = await checkIn(SALES1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 105, status: 'late' });
    expect((await recordOf(SALES1, '2027-03-01'))!.lateMinutes).toBe(105);
    await walk('2027-03-01', '21:05', [SALES3, SALES1]);
    expect((await checkOut(SALES1)).status).toBe(200);
  });

  it('AC1.1 an 11:00 PM check-in is accepted', async () => {
    await walk('2027-03-01', '23:00', [SALES3]);
    const res = await checkIn(DEV3);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 225, status: 'late' });
  });

  it('AC1.8 a 1:00 AM check-in belongs to Monday (345 minutes late), and its web session is not signed out at 2:00 AM', async () => {
    await walk('2027-03-02', '01:00', [SALES3, DEV3]);
    sales2Web = await as(SALES2);
    const res = await sales2Web.post(`${API}/attendance/check-in`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 345, status: 'late' });
    expect(await recordOf(SALES2, '2027-03-02')).toBeNull();
  });

  it('AC2.1 / AC2.2 Monday 7:00 PM to 1:55 AM; 1:59, 2:00 and 2:10 AM are still Monday; a new session at 2:10 AM is on Monday, lateness from 7:00 PM kept', async () => {
    await walk('2027-03-02', '01:55', [SALES3, DEV3, SALES2], 10);
    expect((await checkOut(SALES3)).status).toBe(200);
    // DEV2 has no open session: `date` on the today card is the work day.
    for (const clock of ['01:59', '02:00', '02:10']) {
      await walk('2027-03-02', clock, [DEV3, SALES2]);
      expect((await today(DEV2)).date, clock).toBe('2027-03-01');
    }
    const res = await checkIn(SALES3);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 0, status: 'on_time' });
    expect((res.body as TodayResponse).sessions).toHaveLength(2);
    expect(await recordOf(SALES3, '2027-03-02')).toBeNull();
    await walk('2027-03-02', '02:30', [DEV3, SALES2, SALES3]);
    expect((await checkOut(SALES3)).status).toBe(200);
    await expectHeaderMatchesSessions(SALES3, '2027-03-01');
  });

  it('AC1.8 nothing is closed because the clock reached 2:00 AM: no missed check-out, the web session still works', async () => {
    // Past 2:00 AM (the walk above went to 2:30 AM with these people active): the job runner and the session sweeper run.
    await t.app.get(JobRunner).tick();
    await t.app.get(SessionService).sweepExpired();
    for (const empId of [DEV3, SALES2]) {
      const [session] = await sessionsOf(empId, '2027-03-01');
      expect(session.checkOutAt).toBeNull();
      expect(session.closeReason).toBeNull();
      expect((await recordOf(empId, '2027-03-01'))!.missedCheckout).toBe(false);
    }
    expect(await prisma.auditLog.count({ where: { action: 'attendance.auto_closed' } })).toBe(0);
    await sales2Web.get(`${API}/auth/me`).expect(200); // the same web session, signed in at 1:00 AM
  });

  it('AC2.3 an 11:00 PM to 3:00 AM session counts 4 hours on the day it started', async () => {
    await walk('2027-03-02', '03:00', [DEV3, SALES2], 20);
    const res = await checkOut(DEV3);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01' });
    const record = await recordOf(DEV3, '2027-03-01');
    expect(record).toMatchObject({ workedMinutes: 240, regularMinutes: 240, additionalMinutes: 0, openSession: false });
    expect(await recordOf(DEV3, '2027-03-02')).toBeNull();
    await expectHeaderMatchesSessions(DEV3, '2027-03-01');
  });

  it('AC1.8 the 1:00 AM to 4:00 AM session closes only when the person checks out: 180 minutes on Monday', async () => {
    await walk('2027-03-02', '04:00', [SALES2], 20);
    const res = await sales2Web.post(`${API}/attendance/check-out`).send({});
    expect(res.status).toBe(200);
    const [session] = await sessionsOf(SALES2, '2027-03-01');
    expect(session.closeReason).toBe('manual');
    expect((await recordOf(SALES2, '2027-03-01'))!.workedMinutes).toBe(180);
  });

  it('AC1.1 an 11:30 AM check-in is accepted and still belongs to Monday (late from 7:15 PM the evening before)', async () => {
    pkAt(t, '2027-03-02', '11:30');
    const res = await checkIn(SQA2);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-01', lateMinutes: 975, status: 'late' }); // 35:30 after Monday midnight - 19:15
    pkAt(t, '2027-03-02', '11:45');
    expect((await checkOut(SQA2)).status).toBe(200);
  });

  it('AC2.4 a working day with no session is "not in yet" at 11:59 AM the next day', async () => {
    pkAt(t, '2027-03-02', '11:59');
    expect((await dayOfMonth(FINANCE, '2027-03', '2027-03-01')).status).toBe('future');
    expect((await today(DEV2)).date).toBe('2027-03-01');
  });

  it('AC2.4 / AC2.1 from 12:00 PM it is absent, and the work day is Tuesday; a 12:00 PM check-in is Tuesday, on time', async () => {
    pkAt(t, '2027-03-02', '12:00');
    expect((await today(DEV2)).date).toBe('2027-03-02');
    expect((await dayOfMonth(FINANCE, '2027-03', '2027-03-01')).status).toBe('absent');
    const res = await checkIn(FINANCE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-02', status: 'on_time', lateMinutes: 0 });
    pkAt(t, '2027-03-02', '12:10');
    expect((await checkOut(FINANCE)).status).toBe(200);
  });

  it('AC2.2 after Monday’s night, Tuesday stays "not in yet"; arriving at 9:00 PM Tuesday is late on Tuesday', async () => {
    expect((await dayOfMonth(SALES3, '2027-03', '2027-03-02')).status).toBe('future');
    pkAt(t, '2027-03-02', '21:00');
    const res = await checkIn(SALES3);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-03-02', lateMinutes: 105, status: 'late' });
    await walk('2027-03-02', '21:10', [SALES3]);
    expect((await checkOut(SALES3)).status).toBe(200);
    // Monday keeps its two sessions and its lateness.
    expect((await recordOf(SALES3, '2027-03-01'))!.lateMinutes).toBe(0);
    expect(await sessionsOf(SALES3, '2027-03-01')).toHaveLength(2);
  });
});

describe('AC2.6 weekend and holiday sessions keep today’s status rules; present and absent counts do not change', () => {
  it('a session on a holiday (Thursday 4 March) and on Saturday 6 March are accepted, never late', async () => {
    await (await as(DIRECTOR)).post(`${API}/holidays`).send({ date: '2027-03-04', name: 'Test Holiday', reason: 'Announced by management' }).expect(201);
    pkAt(t, '2027-03-04', '20:00');
    const holiday = await checkIn(DEV2);
    expect(holiday.status).toBe(200);
    expect(holiday.body).toMatchObject({ date: '2027-03-04', lateMinutes: 0 });
    pkAt(t, '2027-03-04', '20:20');
    expect((await checkOut(DEV2)).status).toBe(200);

    pkAt(t, '2027-03-06', '14:00'); // Saturday
    const saturday = await checkIn(DEV1);
    expect(saturday.status).toBe(200);
    expect(saturday.body).toMatchObject({ date: '2027-03-06', lateMinutes: 0, workingDay: false });
    // 20 minutes, not exactly 30: the fake clock keeps running in real time, so a gap of exactly 30 minutes plus a fresh sign-in is a
    // race with the 30-minute idle rule that a slow machine loses (the open session is then checked out at the last activity).
    pkAt(t, '2027-03-06', '14:20');
    expect((await checkOut(DEV1)).status).toBe(200);
  });

  it('the month shows them with the day type; present counts only working days, absent is unchanged', async () => {
    const dev2 = await month(DEV2, '2027-03');
    const thu = dev2.days.find((d) => d.date === '2027-03-04')!;
    expect(thu).toMatchObject({ status: 'on_time', lateMinutes: 0, note: 'Test Holiday' });
    expect(thu.sessions).toHaveLength(1);
    // Working days so far: Mon 1 (present), Tue 2, Wed 3, Fri 5 (absent: each work day ended at noon the day after).
    expect(dev2.totals).toMatchObject({ present: 1, absent: 3 });

    const dev1 = await month(DEV1, '2027-03');
    expect(dev1.days.find((d) => d.date === '2027-03-06')).toMatchObject({ status: 'on_time', lateMinutes: 0, note: 'Weekend' });
    expect(dev1.days.find((d) => d.date === '2027-03-04')!.status).toBe('holiday');
    expect(dev1.totals).toMatchObject({ present: 1, absent: 3 });
    expect((await dayOfMonth(SQA1, '2027-03', '2027-03-04')).status).toBe('holiday');
  });
});

describe('security M1: at most 30 sessions a day, and no check-in within 30 seconds of a check-out (Sunday 7 March)', () => {
  const day = '2027-03-07';
  /** Sets the clock to `clock` (+ seconds) on Sunday 7 March. */
  const at = (clock: string, seconds = 0) => t.clock.set(pk(day, clock, seconds));
  let pendingAdd: string;

  it('a check-in 20 seconds after a check-out is 409 too_soon_after_check_out and adds no row; 31 seconds after, it is accepted', async () => {
    at('13:00');
    expect((await checkIn(FINANCE)).status).toBe(200);
    at('13:01');
    expect((await checkOut(FINANCE)).status).toBe(200);
    at('13:01', 20);
    const soon = await checkIn(FINANCE);
    expect(soon.status).toBe(409);
    expect(soon.body.code).toBe('too_soon_after_check_out');
    expect(await sessionsOf(FINANCE, day)).toHaveLength(1);
    at('13:01', 31);
    expect((await checkIn(FINANCE)).status).toBe(200);
    at('13:02');
    expect((await checkOut(FINANCE)).status).toBe(200);
    expect(await sessionsOf(FINANCE, day)).toHaveLength(2);
  });

  it('sessions 3 to 29 are accepted (one a minute apart)', async () => {
    for (let n = 3; n <= 29; n++) {
      const minute = 4 + (n - 3) * 2; // 13:04, 13:06, ... 13:56
      at(`13:${String(minute).padStart(2, '0')}`);
      expect((await checkIn(FINANCE)).status).toBe(200);
      at(`13:${String(minute + 1).padStart(2, '0')}`);
      expect((await checkOut(FINANCE)).status).toBe(200);
    }
    expect(await sessionsOf(FINANCE, day)).toHaveLength(29);
    await expectHeaderMatchesSessions(FINANCE, day);
  }, 120_000); // 54 requests: more than the 20-second default on a busy machine

  it('with 29 sessions a correction adding one is accepted as a request', async () => {
    at('13:58');
    const res = await (await as(FINANCE)).post(`${API}/attendance/corrections`).send({ date: day, addSession: true, checkIn: '12:10', checkOut: '12:20', reason: 'Forgot to check in before lunch' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ addSession: true, sessionId: null, status: 'pending' });
    pendingAdd = res.body.id;
  });

  it('the 30th session is accepted; the 31st check-in is 409 too_many_sessions and adds no row', async () => {
    at('13:59');
    expect((await checkIn(FINANCE)).status).toBe(200);
    at('14:00');
    expect((await checkOut(FINANCE)).status).toBe(200);
    at('14:05');
    const res = await checkIn(FINANCE);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('too_many_sessions');
    expect(await sessionsOf(FINANCE, day)).toHaveLength(30);
    expect((await today(FINANCE)).openSession).toBe(false);
  });

  it('a new add-session correction is refused at request time (409 too_many_sessions)', async () => {
    const res = await (await as(FINANCE)).post(`${API}/attendance/corrections`).send({ date: day, addSession: true, checkIn: '12:30', checkOut: '12:40', reason: 'Another forgotten one' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('too_many_sessions');
  });

  it('approving the earlier add-session request is refused too (409 too_many_sessions): nothing is added, it stays pending', async () => {
    const res = await (await as(DIRECTOR)).post(`${API}/attendance/corrections/${pendingAdd}/approve`).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('too_many_sessions');
    expect(await sessionsOf(FINANCE, day)).toHaveLength(30);
    expect((await prisma.attendanceCorrection.findUniqueOrThrow({ where: { id: pendingAdd } })).status).toBe('pending');
    await (await as(FINANCE)).post(`${API}/attendance/corrections/${pendingAdd}/cancel`).send({}).expect(200);
    await expectHeaderMatchesSessions(FINANCE, day);
  });
});

describe('AC1.7 office network, employment dates and the month lock apply to each session', () => {
  it('set-up: office-only check-in from Monday 8 March, the Karachi office network, and SQA2 leaving on 8 March', async () => {
    const director = await as(DIRECTOR);
    const officeOnly = { effectiveFrom: '2027-03-08', start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], officeOnlyCheckIn: true, reason: 'Office staff check in from the office' };
    await director.post(`${API}/settings/work-schedule`).send(officeOnly).expect(201);
    await director.post(`${API}/settings/office-networks`).send({ officeCode: 'off-khi', cidr: '203.0.113.0/24', reason: 'Karachi office line' }).expect(201);
    await prisma.employee.update({ where: { id: await idOf(SQA2) }, data: { lastWorkingDay: dbDay('2027-03-08'), status: 'on_notice' } });
  });

  it('office network: refused from outside (audited), accepted from the office, and checked again for the next session', async () => {
    pkAt(t, '2027-03-08', '19:00');
    const refused = await checkIn(DEV1, '198.51.100.9');
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('outside_office_network');
    expect(await prisma.auditLog.count({ where: { action: 'attendance.check_in_refused', reason: 'outside_office_network', actorId: await idOf(DEV1) } })).toBe(1);
    expect(await sessionsOf(DEV1, '2027-03-08')).toHaveLength(0);

    expect((await checkIn(DEV1, '203.0.113.50')).status).toBe(200);
    expect((await sessionsOf(DEV1, '2027-03-08'))[0].checkInIp).toBe('203.0.113.50');
    pkAt(t, '2027-03-08', '19:20');
    expect((await checkOut(DEV1)).status).toBe(200);

    pkAt(t, '2027-03-08', '19:30');
    const second = await checkIn(DEV1, '198.51.100.9');
    expect(second.status).toBe(403);
    expect(second.body.code).toBe('outside_office_network');
    expect(await prisma.auditLog.count({ where: { action: 'attendance.check_in_refused', reason: 'outside_office_network', actorId: await idOf(DEV1) } })).toBe(2);
    expect((await checkIn(DEV1, '203.0.113.50')).status).toBe(200);
    pkAt(t, '2027-03-08', '19:40');
    expect((await checkOut(DEV1)).status).toBe(200);
    expect(await sessionsOf(DEV1, '2027-03-08')).toHaveLength(2);
  });

  it('employment: the last working day’s work day runs to 11:59 AM the next morning; from 12:00 PM check-in is refused', async () => {
    pkAt(t, '2027-03-08', '23:00');
    expect((await checkIn(SQA2)).status).toBe(200);
    pkAt(t, '2027-03-08', '23:10');
    expect((await checkOut(SQA2)).status).toBe(200);
    pkAt(t, '2027-03-09', '11:00');
    const morning = await checkIn(SQA2);
    expect(morning.status).toBe(200);
    expect(morning.body.date).toBe('2027-03-08');
    pkAt(t, '2027-03-09', '11:10');
    expect((await checkOut(SQA2)).status).toBe(200);
    pkAt(t, '2027-03-09', '12:30');
    const after = await checkIn(SQA2);
    expect(after.status).toBe(400);
    expect(after.body.code).toBe('not_employed');
    expect(await recordOf(SQA2, '2027-03-09')).toBeNull();
  });

  it('month lock: once March is locked a new session is refused (409 period_locked)', async () => {
    pkAt(t, '2027-03-09', '13:00');
    const port = t.app.get(AttendancePayrollPort);
    const directorId = await idOf(DIRECTOR);
    await t.app.get(PrismaService).$transaction(async (tx) => port.lockMonth('2027-03', directorId, tx));
    const res = await checkIn(DEV3);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('period_locked');
    expect(await recordOf(DEV3, '2027-03-09')).toBeNull();
  });
});

describe('AC1.4 / AC3.7 consistency of everything stored in this file', () => {
  it('no session ends before it starts, and every day header equals its sessions', async () => {
    const sessions = await prisma.attendanceSession.findMany({ include: { employee: { select: { empId: true } } } });
    expect(sessions.length).toBeGreaterThan(15);
    for (const s of sessions) {
      if (effOut(s)) expect(effOut(s)!.getTime()).toBeGreaterThanOrEqual(effIn(s)!.getTime());
    }
    const days = new Set(sessions.map((s) => `${s.employee.empId}|${s.workDate.toISOString().slice(0, 10)}`));
    for (const key of days) {
      const [empId, day] = key.split('|');
      await expectHeaderMatchesSessions(empId, day);
    }
  });
});
