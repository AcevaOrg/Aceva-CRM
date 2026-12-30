import { createHash } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TodayResponse } from '@aceva/contracts';
import { Authenticated, FinanceScreen } from '../src/access/decorators';
import { AttendancePayrollPort } from '../src/attendance/attendance-payroll.port';
import { pkInstant } from '../src/common/pakistan-time';
import type { PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt } from './m7-support';

/**
 * Automatic check-out after more than 30 minutes without activity (docs/PLAN-ATTENDANCE-SESSIONS.md, AC4). The session is
 * closed at the LAST ACTIVITY (never at the moment the system noticed), by the minute sweeper or by the hooks at sign-in, at
 * the end of an idle web session and at check-in. May 2027 (3 May 2027 is a Monday); official hours 7:00 PM to 2:00 AM, but
 * check-in is allowed at any time, so the examples use the afternoon (14:00) like the plan does.
 *
 * Each person here uses their own real web sessions (t.signIn), so the test decides exactly when there is activity
 * (GET /auth/me counts; GET /attendance/today does not). In tests BACKGROUND_WORKERS is off (NODE_ENV=test), so the sweeper's
 * own timer does nothing and the tests call AttendanceIdleService.sweep() themselves.
 */

/** A finance screen: 10 minutes of inactivity ends the web session here (30 minutes elsewhere). */
@Controller('test-finance-idle')
class FinanceScreenController {
  @Get()
  @Authenticated()
  @FinanceScreen()
  screen() {
    return { ok: true };
  }
}

const DIRECTOR = 'ACV-0003';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const SALES1 = 'ACV-0009';
const FINANCE = 'ACV-0010';
const SQA1 = 'ACV-0011';
const SQA2 = 'ACV-0013';

const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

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
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const webRow = (web: SignedIn) => prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(web.cookie.split('=')[1]) } });
const recordOf = async (empId: string, day: string) =>
  prisma.attendanceRecord.findUnique({ where: { employeeId_workDate: { employeeId: await idOf(empId), workDate: dbDay(day) } } });
type SessionRow = Awaited<ReturnType<PrismaClient['attendanceSession']['findMany']>>[number];
const effIn = (s: SessionRow) => s.correctedCheckInAt ?? s.checkInAt;
const effOut = (s: SessionRow) => s.correctedCheckOutAt ?? s.checkOutAt;
const sessionsOf = async (empId: string, day: string) =>
  (await prisma.attendanceSession.findMany({ where: { employeeId: await idOf(empId), workDate: dbDay(day) } })).sort((a, b) => effIn(a)!.getTime() - effIn(b)!.getTime());
/** The person's only session of that day. */
const onlySession = async (empId: string, day: string) => {
  const all = await sessionsOf(empId, day);
  expect(all).toHaveLength(1);
  return all[0];
};
/** An ordinary request that counts as activity; returns the moment it was made. */
const activity = async (web: SignedIn): Promise<Date> => {
  const at = t.clock.now();
  await web.get(`${API}/auth/me`).expect(200);
  return at;
};
const checkInWith = async (web: SignedIn) => {
  const res = await web.post(`${API}/attendance/check-in`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as TodayResponse;
};
/** Within one second of `expected` (each request takes a few milliseconds). */
const expectNear = (actual: Date | null | undefined, expected: Date) => {
  expect(actual, `expected about ${expected.toISOString()}`).toBeTruthy();
  expect(Math.abs(actual!.getTime() - expected.getTime())).toBeLessThan(1000);
};
const autoAuditsFor = async (sessionId: string, action = 'attendance.auto_checked_out') =>
  (await prisma.auditLog.findMany({ where: { action } })).filter((a) => a.targetId === sessionId || JSON.stringify(a.details ?? {}).includes(sessionId));

async function idleService(): Promise<{ sweep(): Promise<unknown>; closeIfIdle(employeeId: string): Promise<{ open: boolean }> }> {
  const mod = await import('../src/attendance/attendance-idle.service');
  return t.app.get(mod.AttendanceIdleService);
}
async function idleSweeper(): Promise<{ run(): Promise<unknown> }> {
  const mod = await import('../src/attendance/attendance-idle.sweeper');
  return t.app.get(mod.AttendanceIdleSweeper) as unknown as { run(): Promise<unknown> };
}
const sweep = async () => (await idleService()).sweep();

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
}

beforeAll(async () => {
  t = await createTestApp({ extraControllers: [FinanceScreenController] });
  t.clock.set(new Date('2027-05-03T02:00:00.000Z')); // 7:00 AM in Pakistan, Monday 3 May 2027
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
  it('the Director saves 7:00 PM to 2:00 AM from Monday 3 May', async () => {
    const night = { effectiveFrom: '2027-05-03', start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], reason: 'Evening shift for the whole company' };
    await (await as(DIRECTOR)).post(`${API}/settings/work-schedule`).send(night).expect(201);
  });
});

describe('AC4.1 / AC4.5 / AC4.14 the sweeper closes a session at the last activity (browser closed, nothing more from it)', () => {
  let web: SignedIn;
  let lastActivity: Date;

  it('open session, last activity 14:00', async () => {
    pkAt(t, '2027-05-03', '13:29');
    web = await t.signIn(DEV1);
    pkAt(t, '2027-05-03', '13:30');
    const body = await checkInWith(web);
    expect(body).toMatchObject({ date: '2027-05-03', openSession: true });
    // One request in between: 13:30 to 14:00 is exactly the 30-minute web-session limit, and the few milliseconds each request
    // takes decided at random whether the session was still alive at 14:00 (a flaky test, not an app fault).
    pkAt(t, '2027-05-03', '13:45');
    await activity(web);
    pkAt(t, '2027-05-03', '14:00');
    lastActivity = await activity(web);
  });

  it('AC4.14 BACKGROUND_WORKERS is off in tests: the sweeper’s own timer run does nothing', async () => {
    pkAt(t, '2027-05-03', '14:31', 5);
    await (await idleSweeper()).run();
    const session = await onlySession(DEV1, '2027-05-03');
    expect(session.checkOutAt).toBeNull();
  });

  it('AC4.1 a sweep at 14:31 closes it at 14:00:00, close_reason idle, last_activity_at 14:00; 14:00 to 14:31 not counted', async () => {
    await sweep();
    const session = await onlySession(DEV1, '2027-05-03');
    expect(session.closeReason).toBe('idle');
    expectNear(session.checkOutAt, lastActivity);
    expect(session.checkOutAt!.getTime()).toBeLessThan(pk('2027-05-03', '14:00', 1).getTime());
    expect(session.lastActivityAt!.toISOString()).toBe(session.checkOutAt!.toISOString());
    expectNear(session.autoClosedAt, pk('2027-05-03', '14:31', 5));
    const record = await recordOf(DEV1, '2027-05-03');
    expect(record!.workedMinutes).toBe(Math.floor((session.checkOutAt!.getTime() - session.checkInAt!.getTime()) / 60_000));
    expect(record!.workedMinutes).toBeLessThanOrEqual(30);
    await expectHeaderMatchesSessions(DEV1, '2027-05-03');
  });

  it('AC4.12 the automatic close never writes a corrected time', async () => {
    const session = await onlySession(DEV1, '2027-05-03');
    expect(session.correctedCheckInAt).toBeNull();
    expect(session.correctedCheckOutAt).toBeNull();
  });

  it('AC4.9 the audit attendance.auto_checked_out has the session id, work day, last activity, detection time and idle minutes', async () => {
    const session = await onlySession(DEV1, '2027-05-03');
    const audits = await autoAuditsFor(session.id);
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull(); // the system
    const values = Object.values((audits[0].details ?? {}) as Record<string, unknown>);
    expect(values).toContain(session.id);
    expect(values).toContain('2027-05-03');
    const times = values.filter((v): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && v.includes('T')).map((v) => new Date(v).getTime());
    expect(times.some((v) => Math.abs(v - session.checkOutAt!.getTime()) < 1000)).toBe(true); // last activity
    expect(times.some((v) => Math.abs(v - session.autoClosedAt!.getTime()) < 1000)).toBe(true); // detection time
    expect(values).toContain(31); // idle minutes: 14:00 to 14:31
  });

  it('AC4.10 the day stays on time, missed_checkout is not set, auto_checkout_count goes up', async () => {
    const record = await recordOf(DEV1, '2027-05-03');
    expect(record).toMatchObject({ missedCheckout: false, autoCheckoutCount: 1, lateMinutes: 0, openSession: false });
    expect(record!.checkOutAt!.toISOString()).toBe((await onlySession(DEV1, '2027-05-03')).checkOutAt!.toISOString());
  });

  it('AC4.8 sweeping again finds nothing to do: still one close and one audit row', async () => {
    const before = await onlySession(DEV1, '2027-05-03');
    pkAt(t, '2027-05-03', '14:32');
    await sweep();
    await (await idleService()).closeIfIdle(await idOf(DEV1));
    const after = await onlySession(DEV1, '2027-05-03');
    expect(after.checkOutAt!.toISOString()).toBe(before.checkOutAt!.toISOString());
    expect(after.autoClosedAt!.toISOString()).toBe(before.autoClosedAt!.toISOString());
    expect(await autoAuditsFor(after.id)).toHaveLength(1);
    expect((await recordOf(DEV1, '2027-05-03'))!.autoCheckoutCount).toBe(1);
  });

  it('AC4.6 returning at 14:45 with the old web session is refused; after signing in again they must check in; 14:00 to 14:45 not counted', async () => {
    pkAt(t, '2027-05-03', '14:45');
    await web.get(`${API}/auth/me`).expect(401);
    const again = await t.signIn(DEV1);
    const card: TodayResponse = (await again.get(`${API}/attendance/today`).expect(200)).body;
    expect(card).toMatchObject({ openSession: false, canCheckIn: true, canCheckOut: false, autoCheckouts: 1, status: 'on_time', missedCheckout: false });
    expect(card.liveWorkedMinutes).toBe(card.hours.workedMinutes);
    expect(card.hours.workedMinutes).toBeLessThanOrEqual(30);
    expect(card.sessions[0]).toMatchObject({ closeReason: 'idle', open: false });
    expect(card.sessions[0].lastActivityAt).toBe(card.sessions[0].checkOut);
    pkAt(t, '2027-05-03', '14:46');
    const second = await checkInWith(again);
    expect(second.sessions).toHaveLength(2);
    pkAt(t, '2027-05-03', '14:50');
    await again.post(`${API}/attendance/check-out`).send({}).expect(200);
  });

  it('AC4.12 a correction on the automatically closed session works as usual', async () => {
    pkAt(t, '2027-05-03', '14:55');
    const first = (await sessionsOf(DEV1, '2027-05-03'))[0];
    const asked = await (await as(DEV1)).post(`${API}/attendance/corrections`).send({ date: '2027-05-03', sessionId: first.id, checkOut: '14:20', reason: 'I was still working until 2:20 PM' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await (await as(DIRECTOR)).post(`${API}/attendance/corrections/${asked.body.id}/approve`).send({}).expect(200);
    const fixed = (await sessionsOf(DEV1, '2027-05-03'))[0];
    expect(fixed.correctedCheckOutAt!.toISOString()).toBe(pk('2027-05-03', '14:20').toISOString());
    expect(fixed.checkOutAt!.toISOString()).toBe(first.checkOutAt!.toISOString()); // the original automatic close is kept
    await expectHeaderMatchesSessions(DEV1, '2027-05-03');
  });
});

describe('AC4.2 the limit is MORE than 30 minutes', () => {
  it('at 30:00 after the last activity nothing closes; at 30:01 it closes at the last activity', async () => {
    pkAt(t, '2027-05-03', '15:00');
    const web = await t.signIn(DEV2);
    await checkInWith(web);
    pkAt(t, '2027-05-03', '15:15'); // a request in between, so 15:00 to 15:30 is not exactly the 30-minute web-session limit
    await activity(web);
    pkAt(t, '2027-05-03', '15:30');
    const last = await activity(web);
    t.clock.set(new Date(last.getTime() + 30 * 60_000 - 1000)); // the limit itself (the sweep takes a few milliseconds)
    await sweep();
    expect((await onlySession(DEV2, '2027-05-03')).checkOutAt).toBeNull();
    t.clock.set(new Date(last.getTime() + 30 * 60_000 + 1000)); // 30:01
    await sweep();
    const session = await onlySession(DEV2, '2027-05-03');
    expect(session.closeReason).toBe('idle');
    expectNear(session.checkOutAt, last);
  });
});

describe('AC4.3 two devices: activity on either keeps the session open', () => {
  it('device B active at 16:20: nothing closes at 16:31; with no more activity it closes at 16:51, at 16:20', async () => {
    pkAt(t, '2027-05-03', '16:00');
    const phone = await t.signIn(SQA1, { userAgent: ANDROID_CHROME });
    const laptop = await t.signIn(SQA1, { userAgent: WINDOWS_CHROME });
    await checkInWith(phone);
    pkAt(t, '2027-05-03', '16:20');
    const last = await activity(laptop);
    pkAt(t, '2027-05-03', '16:31');
    await sweep();
    expect((await onlySession(SQA1, '2027-05-03')).checkOutAt).toBeNull();
    pkAt(t, '2027-05-03', '16:51');
    await sweep();
    const session = await onlySession(SQA1, '2027-05-03');
    expect(session.closeReason).toBe('idle');
    expectNear(session.checkOutAt, last);
  });
});

describe('AC4.7 sign-in closes an idle session first (the sweeper has not run)', () => {
  it('last activity 17:10, sign-in at 17:45: the old session is closed at 17:10 and the new web session is not on the clock', async () => {
    pkAt(t, '2027-05-03', '17:00');
    const web = await t.signIn(DEV3);
    await checkInWith(web);
    pkAt(t, '2027-05-03', '17:10');
    const last = await activity(web);
    pkAt(t, '2027-05-03', '17:45');
    const again = await t.signIn(DEV3);
    const session = await onlySession(DEV3, '2027-05-03');
    expect(session.closeReason).toBe('idle');
    expectNear(session.checkOutAt, last);
    expect((await webRow(again)).onTheClock).toBe(false);
    const card: TodayResponse = (await again.get(`${API}/attendance/today`).expect(200)).body;
    expect(card).toMatchObject({ openSession: false, canCheckIn: true, autoCheckouts: 1 });
  });
});

describe('AC4.13 finance screen: the web session ends at 10 minutes, attendance only after 30, at the last activity', () => {
  it('activity on a finance screen at 18:05; web session ended at 18:16 but still checked in; closed at 18:36 at 18:05', async () => {
    pkAt(t, '2027-05-03', '17:58');
    const web = await t.signIn(FINANCE);
    pkAt(t, '2027-05-03', '18:01');
    await checkInWith(web);
    pkAt(t, '2027-05-03', '18:05');
    const last = t.clock.now();
    await web.get(`${API}/test-finance-idle`).expect(200);
    pkAt(t, '2027-05-03', '18:16');
    await web.get(`${API}/test-finance-idle`).expect(401);
    expect((await webRow(web)).revokedReason).toBe('idle_timeout');
    expect((await onlySession(FINANCE, '2027-05-03')).checkOutAt).toBeNull(); // 11 minutes: attendance stays open
    pkAt(t, '2027-05-03', '18:36');
    await sweep();
    const session = await onlySession(FINANCE, '2027-05-03');
    expect(session.closeReason).toBe('idle');
    expectNear(session.checkOutAt, last);
  });
});

describe('AC4.15 a clicked logout does not check the person out (Q6)', () => {
  it('logout at 19:10 keeps the attendance session open; signing in again puts the new web session on the clock; check-out clears it', async () => {
    pkAt(t, '2027-05-03', '19:00');
    const web = await t.signIn(SALES1);
    await checkInWith(web);
    expect((await webRow(web)).onTheClock).toBe(true);
    pkAt(t, '2027-05-03', '19:05');
    await activity(web);
    pkAt(t, '2027-05-03', '19:10');
    await web.post(`${API}/auth/logout`).send({}).expect(200);
    expect((await onlySession(SALES1, '2027-05-03')).checkOutAt).toBeNull();
    pkAt(t, '2027-05-03', '19:20');
    const again = await t.signIn(SALES1);
    expect((await onlySession(SALES1, '2027-05-03')).checkOutAt).toBeNull();
    expect((await webRow(again)).onTheClock).toBe(true);
    pkAt(t, '2027-05-03', '19:25');
    await again.post(`${API}/attendance/check-out`).send({}).expect(200);
    const session = await onlySession(SALES1, '2027-05-03');
    expect(session.closeReason).toBe('manual');
    expect((await webRow(again)).onTheClock).toBe(false);
  });
});

describe('AC4.16 old attendance.close_day jobs do nothing', () => {
  it('a close_day job planned before the change runs as a no-op and writes attendance.close_day_retired', async () => {
    pkAt(t, '2027-05-03', '20:00');
    await (await as(SQA2)).post(`${API}/attendance/check-in`).send({}).expect(200);
    const record = await recordOf(SQA2, '2027-05-03');
    const closeAt = pk('2027-05-03', '20:30');
    await prisma.scheduledJob.create({
      data: { type: 'attendance.close_day', dedupeKey: `attendance.close:${record!.id}`, runAt: closeAt, payload: { recordId: record!.id, closeAt: closeAt.toISOString() } },
    });
    await walk('2027-05-03', '20:35', [SQA2]);
    await t.app.get(JobRunner).tick();
    const session = await onlySession(SQA2, '2027-05-03');
    expect(session.checkOutAt).toBeNull();
    expect((await recordOf(SQA2, '2027-05-03'))!.missedCheckout).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: 'attendance.close_day_retired' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'attendance.auto_closed' } })).toBe(0);
    await walk('2027-05-03', '20:40', [SQA2]);
    await (await as(SQA2)).post(`${API}/attendance/check-out`).send({}).expect(200);
  });
});

describe('AC4.11 locked month: no change, audit attendance.auto_check_out_skipped', () => {
  it('an open session whose month got locked is left alone by the sweeper, and the skip is audited', async () => {
    pkAt(t, '2027-05-31', '21:00'); // Monday
    await (await as(DEV2)).post(`${API}/attendance/check-in`).send({}).expect(200);
    const session = await onlySession(DEV2, '2027-05-31');
    // The lock row written directly (as if the lock raced the check-in): lockMonth itself would first move the session aside (AC4.17).
    await prisma.attendancePeriod.create({ data: { month: '2027-05', lockedBy: await idOf(DIRECTOR), lockedAt: t.clock.now() } });
    pkAt(t, '2027-05-31', '21:32');
    await sweep();
    const after = await onlySession(DEV2, '2027-05-31');
    expect(after.checkOutAt).toBeNull();
    expect(after.closeReason).toBeNull();
    expect(after.updatedAt.toISOString()).toBe(session.updatedAt.toISOString());
    expect((await autoAuditsFor(session.id, 'attendance.auto_check_out_skipped')).length).toBeGreaterThanOrEqual(1);
    expect(await autoAuditsFor(session.id)).toHaveLength(0);
    expect((await recordOf(DEV2, '2027-05-31'))!.autoCheckoutCount).toBe(0);
  });
});

describe('AC4.17 locking a month with an open session moves it to legacy_unclosed first; the person can check in again', () => {
  it('lockMonth marks the open session legacy_unclosed (audited), and a check-in on the next work day is accepted', async () => {
    pkAt(t, '2027-06-30', '23:00'); // Wednesday
    await (await as(DEV3)).post(`${API}/attendance/check-in`).send({}).expect(200);
    const session = await onlySession(DEV3, '2027-06-30');
    pkAt(t, '2027-06-30', '23:05');
    const port = t.app.get(AttendancePayrollPort);
    const directorId = await idOf(DIRECTOR);
    await t.app.get(PrismaService).$transaction(async (tx) => port.lockMonth('2027-06', directorId, tx));
    const moved = await onlySession(DEV3, '2027-06-30');
    expect(moved).toMatchObject({ state: 'legacy_unclosed', checkOutAt: null, correctedCheckOutAt: null });
    expect(await autoAuditsFor(session.id, 'attendance.session_unclosed_at_lock')).toHaveLength(1);
    expect(await recordOf(DEV3, '2027-06-30')).toMatchObject({ openSession: false, workedMinutes: 0 });

    pkAt(t, '2027-07-01', '12:30');
    const res = await (await as(DEV3)).post(`${API}/attendance/check-in`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.date).toBe('2027-07-01');
    await sweep(); // the legacy_unclosed one is not "open": nothing happens to it
    expect(await onlySession(DEV3, '2027-06-30')).toMatchObject({ state: 'legacy_unclosed', checkOutAt: null, closeReason: null });
  });
});

// ------------------------------------------------------------------------------------------------ working in another tool

describe('working in another tool: the companion keeps the person checked in', () => {
  it('stays checked in through two hours of "still working" heartbeats and is checked out 30 minutes after the last one', async () => {
    const day = '2027-09-06';
    t.clock.set(pk(day, '14:00'));
    const web = await t.signIn(SQA2);
    await checkInWith(web);
    // What the page sends each minute while the companion says a work tool is in front. Nothing else happens in Aceva.
    let last = t.clock.now();
    for (let minute = 5; minute <= 120; minute += 5) {
      t.clock.set(new Date(pk(day, '14:00').getTime() + minute * 60_000));
      await web.post(`${API}/activity/heartbeat`).send({ active: true }).expect(200);
      last = t.clock.now();
      await sweep();
      expect((await onlySession(SQA2, day)).checkOutAt, `after ${minute} minutes`).toBeNull();
    }
    // The person stops: an open Aceva tab still says "here", but not "used".
    t.clock.set(new Date(last.getTime() + 20 * 60_000));
    await web.post(`${API}/activity/heartbeat`).send({ active: false }).expect(200);
    await sweep();
    expect((await onlySession(SQA2, day)).checkOutAt).toBeNull();
    t.clock.set(new Date(last.getTime() + 31 * 60_000));
    await sweep();
    expectNear(effOut(await onlySession(SQA2, day)), last);
  });
});
