import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttendanceMonthResponse, CorrectionView } from '@aceva/contracts';
import type { PrismaClient } from '../src/generated/prisma/client';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import { AttendanceSessionsService } from '../src/attendance/attendance-sessions.service';
import { pkInstant } from '../src/common/pakistan-time';
import { utcPoolConfig } from '../src/prisma/connection';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { testDatabaseUrl } from './helpers/env';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt } from './m7-support';

/**
 * Corrections per session (docs/PLAN-ATTENDANCE-SESSIONS.md, AC6 and AC2.5): a request fixes one session (sessionId) or adds a
 * missing one; typed clock times are placed on the work day with the noon rule (12:00 to 23:59 on the day, 00:00 to 11:59 the
 * morning after); overlaps are refused when asking and again when approving; the routing (the Director for everyone below
 * the Director, never yourself), one pending request per day and the month lock stay as they were.
 * June 2027 (7 June 2027 is a Monday). The clock only moves forward.
 */
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const SQA1 = 'ACV-0011';
const D = '2027-06-07'; // the work day the corrections are about (Monday)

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
const iso = (day: string, clock: string) => pk(day, clock).toISOString();
const recordOf = async (empId: string, day: string) =>
  prisma.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId: await idOf(empId), workDate: dbDay(day) } } });
type SessionRow = Awaited<ReturnType<PrismaClient['attendanceSession']['findMany']>>[number];
const effIn = (s: SessionRow) => s.correctedCheckInAt ?? s.checkInAt;
const effOut = (s: SessionRow) => s.correctedCheckOutAt ?? s.checkOutAt;
const sessionsOf = async (empId: string, day: string) =>
  (await prisma.attendanceSession.findMany({ where: { employeeId: await idOf(empId), workDate: dbDay(day) } })).sort((a, b) => effIn(a)!.getTime() - effIn(b)!.getTime());
const ask = async (who: string, body: Record<string, unknown>) => (await as(who)).post(`${API}/attendance/corrections`).send(body);
const approve = async (who: string, id: string) => (await as(who)).post(`${API}/attendance/corrections/${id}/approve`).send({});
/** An approval that must succeed. */
const approved = async (who: string, id: string) => {
  const res = await approve(who, id);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res;
};
const cancel = async (who: string, id: string) => (await as(who)).post(`${API}/attendance/corrections/${id}/cancel`).send({}).expect(200);
const checkIn = async (empId: string) => (await as(empId)).post(`${API}/attendance/check-in`).send({}).expect(200);
const checkOut = async (empId: string) => (await as(empId)).post(`${API}/attendance/check-out`).send({}).expect(200);
const expectCode = (res: { status: number; body: { code?: string } }, statuses: number[], code: string) => {
  expect(statuses, JSON.stringify(res.body)).toContain(res.status);
  expect(res.body.code).toBe(code);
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
  expect(record, `${empId} ${day}`).toMatchObject({
    openSession: sessions.some((s) => !effOut(s)),
    workedMinutes: worked,
    regularMinutes: Math.min(worked, threshold),
    additionalMinutes: worked - Math.min(worked, threshold),
  });
  expect(record!.firstInAt!.toISOString()).toBe(effIn(sessions[0])!.toISOString());
}

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-06-07T03:00:00.000Z')); // 8:00 AM in Pakistan, Monday 7 June 2027 (seeded 9:00 AM to 6:00 PM)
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

describe('on the seeded 9:00 AM to 6:00 PM schedule the work day starts at 9:00 AM', () => {
  it('a correction typed 09:10 stays on its own day (not the morning after), on time', async () => {
    const res = await ask(DEV1, { date: '2027-06-04', addSession: true, checkIn: '09:10', checkOut: '17:00', reason: 'Forgot my phone at home' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body as CorrectionView).requested).toEqual({ checkIn: iso('2027-06-04', '09:10'), checkOut: iso('2027-06-04', '17:00') });
    await approved(DIRECTOR, res.body.id);
    const [session] = await sessionsOf(DEV1, '2027-06-04');
    expect(session).toMatchObject({ origin: 'correction', checkInAt: null, checkOutAt: null });
    expect(session.correctedCheckInAt!.toISOString()).toBe(iso('2027-06-04', '09:10'));
    expect(await recordOf(DEV1, '2027-06-04')).toMatchObject({ lateMinutes: 0, workedMinutes: 470 });
    expect(await recordOf(DEV1, '2027-06-03')).toBeNull();
  });
});

describe('set-up: 7:00 PM to 2:00 AM from Monday 7 June, and the sessions of that evening', () => {
  it('the Director saves the evening schedule', async () => {
    const night = { effectiveFrom: D, start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], reason: 'Evening shift for the whole company' };
    await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send(night).expect(201);
  });

  it('DEV1 7-8 PM and 9-11 PM; DEV2 7:30-9 PM (15 late); DEV3 8-9 PM (45 late); SQA1 9-10 PM', async () => {
    pkAt(t, D, '19:00');
    await checkIn(DEV1);
    await walk(D, '19:30', [DEV1]);
    await checkIn(DEV2);
    await walk(D, '20:00', [DEV1, DEV2]);
    await checkIn(DEV3);
    await walk(D, '20:00', [DEV1, DEV2, DEV3], 10);
    await checkOut(DEV1);
    await walk(D, '21:00', [DEV2, DEV3]);
    await checkIn(DEV1);
    await checkIn(SQA1);
    await walk(D, '21:00', [DEV1, DEV2, DEV3, SQA1], 10);
    await checkOut(DEV2);
    await checkOut(DEV3);
    await walk(D, '22:00', [DEV1, SQA1], 10);
    await checkOut(SQA1);
    await walk(D, '23:00', [DEV1], 10);
    await checkOut(DEV1);
    expect(await sessionsOf(DEV1, D)).toHaveLength(2);
    expect(await recordOf(DEV1, D)).toMatchObject({ workedMinutes: 180, lateMinutes: 0 });
    expect((await recordOf(DEV2, D))!.lateMinutes).toBe(15);
    expect((await recordOf(DEV3, D))!.lateMinutes).toBe(45);
  });
});

describe('AC6.4 a request without a session id', () => {
  it('is refused on a day with several sessions (choose_session)', async () => {
    pkAt(t, '2027-06-08', '13:00');
    const res = await ask(DEV1, { date: D, checkOut: '23:30', reason: 'Worked a little longer' });
    expectCode(res, [400], 'choose_session');
    expect(await prisma.attendanceCorrection.count({ where: { employeeId: await idOf(DEV1), workDate: dbDay(D) } })).toBe(0);
  });

  it('works on a day with exactly one session (the old behaviour): it fixes that session', async () => {
    const [session] = await sessionsOf(DEV2, D);
    const res = await ask(DEV2, { date: D, checkIn: '19:00', reason: 'The gate reader was down' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ sessionId: session.id, addSession: false, approverEmpId: DIRECTOR });
    expect(res.body.requested.checkIn).toBe(iso(D, '19:00'));
    await approved(DIRECTOR, res.body.id);
    const [after] = await sessionsOf(DEV2, D);
    expect(after.correctedCheckInAt!.toISOString()).toBe(iso(D, '19:00'));
    expect(after.checkInAt!.toISOString()).toBe(session.checkInAt!.toISOString());
    expect((await recordOf(DEV2, D))!.lateMinutes).toBe(0);
    await expectHeaderMatchesSessions(DEV2, D);
  });
});

describe('AC6.1 fix the check-out of the second session', () => {
  it('goes to the routed approver (the Director, never the requester or their manager); approval sets corrected_check_out_at, keeps the original, updates the totals', async () => {
    const [, second] = await sessionsOf(DEV1, D);
    const res = await ask(DEV1, { date: D, sessionId: second.id, checkOut: '23:30', reason: 'Forgot to check out on time' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ empId: DEV1, date: D, status: 'pending', sessionId: second.id, addSession: false, approverEmpId: DIRECTOR, canDecide: false });
    expect(res.body.requested.checkOut).toBe(iso(D, '23:30'));

    expectCode(await approve(DEV1, res.body.id), [403], 'forbidden'); // no approval permission
    expectCode(await approve(CTO, res.body.id), [403], 'not_routed_approver');
    const decided = await approve(DIRECTOR, res.body.id);
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body).toMatchObject({ status: 'approved', decidedBy: DIRECTOR, sessionId: second.id });

    const after = (await sessionsOf(DEV1, D))[1];
    expect(after.id).toBe(second.id);
    expect(after.correctedCheckOutAt!.toISOString()).toBe(iso(D, '23:30'));
    expect(after.checkOutAt!.toISOString()).toBe(second.checkOutAt!.toISOString()); // original kept
    expect(after.correctedCheckInAt).toBeNull();
    expect(await recordOf(DEV1, D)).toMatchObject({ workedMinutes: 210, regularMinutes: 210, additionalMinutes: 0, lateMinutes: 0 });
    await expectHeaderMatchesSessions(DEV1, D);
  });
});

describe('AC6.2 / AC6.3 add a missing session', () => {
  it('an overlapping one is refused when asking (overlaps_session)', async () => {
    const res = await ask(DEV1, { date: D, addSession: true, checkIn: '19:30', checkOut: '20:30', reason: 'Forgot to check in again' });
    expectCode(res, [400, 409], 'overlaps_session');
  });

  it('a non-overlapping one is accepted; one pending request per day; on approval a session with origin = correction', async () => {
    const res = await ask(DEV1, { date: D, addSession: true, checkIn: '00:00', checkOut: '01:00', reason: 'Worked after midnight from home' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ addSession: true, sessionId: null, approverEmpId: DIRECTOR });
    expect(res.body.requested).toEqual({ checkIn: iso('2027-06-08', '00:00'), checkOut: iso('2027-06-08', '01:00') });

    const second = await ask(DEV1, { date: D, addSession: true, checkIn: '02:00', checkOut: '02:30', reason: 'And a bit more later' });
    expectCode(second, [409], 'correction_pending');

    await approved(DIRECTOR, res.body.id);
    const sessions = await sessionsOf(DEV1, D);
    expect(sessions).toHaveLength(3);
    const added = sessions[2];
    expect(added).toMatchObject({ origin: 'correction', checkInAt: null, checkOutAt: null });
    expect(added.correctedCheckInAt!.toISOString()).toBe(iso('2027-06-08', '00:00'));
    expect(added.correctedCheckOutAt!.toISOString()).toBe(iso('2027-06-08', '01:00'));
    expect((await recordOf(DEV1, D))!.workedMinutes).toBe(270);
    await expectHeaderMatchesSessions(DEV1, D);
  });
});

describe('AC2.5 a correction that adds an earlier first session recomputes lateness from it', () => {
  it('DEV3 (first check-in 8:00 PM, 45 late) adds 7:00 to 7:50 PM: on time; the day record’s original stays the live one', async () => {
    const live = (await sessionsOf(DEV3, D))[0];
    const res = await ask(DEV3, { date: D, addSession: true, checkIn: '19:00', checkOut: '19:50', reason: 'Was in a meeting room without the laptop' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await approved(DIRECTOR, res.body.id);
    const record = await recordOf(DEV3, D);
    expect(record!.lateMinutes).toBe(0);
    expect(record!.firstInAt!.toISOString()).toBe(iso(D, '19:00'));
    expect(record!.checkInAt!.toISOString()).toBe(live.checkInAt!.toISOString()); // originals never rewritten
    await expectHeaderMatchesSessions(DEV3, D);
    const month: AttendanceMonthResponse = (await (await as(DEV3)).get(`${API}/attendance/me?month=2027-06`).expect(200)).body;
    const day = month.days.find((d) => d.date === D)!;
    expect(day).toMatchObject({ status: 'on_time', lateMinutes: 0, checkIn: iso(D, '19:00') });
    expect(day.sessions.map((s) => s.origin)).toEqual(['correction', 'live']);
  });
});

describe('AC6.3 self-approval is impossible', () => {
  it('the CTO’s own request goes to the Director; the CTO cannot approve it', async () => {
    const res = await ask(CTO, { date: D, addSession: true, checkIn: '19:00', checkOut: '20:00', reason: 'Client visit in the evening' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.approverEmpId).toBe(DIRECTOR);
    expectCode(await approve(CTO, res.body.id), [403], 'self_approval');
    expect(await sessionsOf(CTO, D)).toHaveLength(0);
  });
});

describe('AC6.5 typed times are placed on work day D by the noon rule', () => {
  it('12:00 → D 12:00, 15:00 → D 15:00, 23:30 → D 23:30, 03:00 → D+1 03:00, 11:59 → D+1 11:59', async () => {
    // SQA1 worked 9:00 to 10:00 PM on D. Each request is cancelled before the next (one pending request per day).
    const cases: Array<[string, string, string, string]> = [
      ['12:00', '15:00', iso(D, '12:00'), iso(D, '15:00')],
      ['23:30', '03:00', iso(D, '23:30'), iso('2027-06-08', '03:00')],
      ['04:00', '11:59', iso('2027-06-08', '04:00'), iso('2027-06-08', '11:59')],
    ];
    for (const [inAt, outAt, expectedIn, expectedOut] of cases) {
      const res = await ask(SQA1, { date: D, addSession: true, checkIn: inAt, checkOut: outAt, reason: 'Checking where typed times land' });
      expect(res.status, `${inAt}-${outAt}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.requested).toEqual({ checkIn: expectedIn, checkOut: expectedOut });
      await cancel(SQA1, res.body.id);
    }
  });

  it('a check-out typed 23:00 comes BEFORE a check-in typed 03:00 (the morning after): refused', async () => {
    const res = await ask(SQA1, { date: D, addSession: true, checkIn: '03:00', checkOut: '23:00', reason: 'Wrong order of times' });
    expectCode(res, [400], 'invalid_times');
  });

  it('a check-in that has not happened yet on today’s work day is refused (future_time)', async () => {
    const res = await ask(SQA1, { date: '2027-06-08', addSession: true, checkIn: '23:00', checkOut: '23:30', reason: 'Tonight is not over yet' });
    expectCode(res, [400], 'future_time');
  });
});

describe('AC6.2 overlap is checked again at approval', () => {
  it('a session that appeared after the request (written directly, the app bypassed) makes the approval fail with overlaps_session', async () => {
    const res = await ask(DEV3, { date: D, addSession: true, checkIn: '22:00', checkOut: '23:00', reason: 'Worked late from home' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const record = await recordOf(DEV3, D);
    await prisma.attendanceSession.create({
      data: { employeeId: await idOf(DEV3), recordId: record!.id, workDate: dbDay(D), origin: 'correction', correctedCheckInAt: pk(D, '22:30'), correctedCheckOutAt: pk(D, '23:30'), closeReason: 'correction' },
    });
    const decided = await approve(DIRECTOR, res.body.id);
    expectCode(decided, [400, 409], 'overlaps_session');
    expect((await prisma.attendanceCorrection.findUniqueOrThrow({ where: { id: res.body.id } })).status).toBe('pending');
    expect(await sessionsOf(DEV3, D)).toHaveLength(3); // the two from before + the direct one, nothing from the request
  });
});

describe('two writers of one day, and a corrected open session (review of 2b0095c)', () => {
  it('a header rewrite waits for another change of the same day and counts it', async () => {
    const [session] = await sessionsOf(SQA1, D);
    const before = (await recordOf(SQA1, D))!;
    expect(before.workedMinutes).toBe(60);
    const other = new Client(utcPoolConfig(testDatabaseUrl()));
    await other.connect();
    try {
      // Another transaction makes the session an hour longer and writes its totals, but has not committed yet.
      await other.query('BEGIN');
      await other.query('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [new Date(effOut(session)!.getTime() + 3600_000), session.id]);
      await other.query('UPDATE attendance_records SET worked_minutes = 120, regular_minutes = 120 WHERE id = $1', [before.id]);
      const rewrite = t.app.get(PrismaService).$transaction((tx) => t.app.get(AttendanceSessionsService).rewriteHeader(tx, before.id, null), { timeout: 30_000 });
      await expect
        .poll(async () => (await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0].n, { timeout: 15_000 })
        .toBeGreaterThan(0);
      await other.query('COMMIT');
      await rewrite;
    } finally {
      await other.end();
    }
    expect((await recordOf(SQA1, D))!.workedMinutes).toBe(120);
    await expectHeaderMatchesSessions(SQA1, D);
  });

  it('an open session whose check-in was corrected to an earlier time closes at its original check-in at the earliest', async () => {
    const day = '2027-06-08';
    await checkIn(SQA1);
    const [live] = await sessionsOf(SQA1, day);
    const session = await prisma.attendanceSession.update({ where: { id: live.id }, data: { correctedCheckInAt: new Date(live.checkInAt!.getTime() - 30 * 60_000) } });
    // The last activity is a moment before the stored check-in (the request of the check-in itself).
    const at = new Date(live.checkInAt!.getTime() - 5);
    const result = await t.app.get(PrismaService).$transaction((tx) => t.app.get(AttendanceSessionsService).close(tx, { session, at, reason: 'idle', actorId: null, lastActivityAt: at, autoClosedAt: t.clock.now() }));
    expect(result).toMatchObject({ closed: true, at: live.checkInAt });
    expect((await recordOf(SQA1, day))!).toMatchObject({ openSession: false, workedMinutes: 30 });
    await expectHeaderMatchesSessions(SQA1, day);
  });
});

describe('AC6.3 locked month', () => {
  it('asking and approving are refused once payroll locked June (409 period_locked)', async () => {
    pkAt(t, '2027-06-08', '13:30');
    const pending = (await prisma.attendanceCorrection.findFirstOrThrow({ where: { employeeId: await idOf(DEV3), status: 'pending' } })).id;
    const port = t.app.get(AttendancePayrollPort);
    await t.app.get(PrismaService).$transaction(async (tx) => port.lockMonth('2027-06', await idOf(DIRECTOR), tx));
    const [session] = await sessionsOf(DEV2, D);
    expectCode(await ask(DEV2, { date: D, sessionId: session.id, checkOut: '21:30', reason: 'Stayed until 9:30 PM' }), [409], 'period_locked');
    expectCode(await approve(DIRECTOR, pending), [409], 'period_locked');
  });
});
