import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { ActivitySummaryService } from '../src/activity/activity-summary.service';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, m7Personas, pkAt } from './m7-support';

/**
 * Module 4 rule: an employee's activity is recorded only between check-in and check-out. Before check-in and after
 * check-out nothing is recorded about what they do (screens, tabs, programs, "still here" signals, ordinary actions), and
 * the active and idle time of the day does not count those hours. Signing in, refused attempts, exports and security
 * changes are recorded whatever the time. March 2027 (1 March 2027 is a Monday); the clock only moves forward (m7-support).
 */
const DIRECTOR = 'ACV-0003';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let summaries: ActivitySummaryService;
let dispatcher: OutboxDispatcher;
let as: ReturnType<typeof m7Personas>;

const idOf = async (empId: string) => (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id;
/** Writes the recorder's buffer and delivers the sign-in events (they reach the activity table through the outbox). */
const flush = async () => {
  for (let i = 0; i < 2; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
};
const rows = (empId: string, where: Record<string, unknown> = {}) => prisma.activityEvent.findMany({ where: { employee: { empId }, ...where }, orderBy: { occurredAt: 'asc' } });
const beats = async (empId: string) => prisma.activityHeartbeat.count({ where: { employeeId: await idOf(empId) } });
/** What the sign-in itself writes (Module 2): always recorded. */
const SIGN_IN_RECORDS = ['login', 'security'];
const kinds = async (empId: string) => (await rows(empId)).map((r) => r.action);

/** What a person does on screen in one go: a screen, a tab change, a "still here" signal and one ordinary change (to the Director's own department). */
async function doThings(empId: string) {
  const who = await as(empId);
  await who.post(`${API}/activity/screen`).send({ screen: 'Tasks', path: '/tasks' }).expect(200);
  await who.post(`${API}/activity/browser`).send({ kind: 'away', how: 'tab', screen: 'Tasks', path: '/tasks' }).expect(200);
  await who.post(`${API}/activity/heartbeat`).send({ active: true }).expect(200);
  if (empId === DIRECTOR) await who.patch(`${API}/org/departments/dep-hr`).send({ name: `People ${t.clock.now().getTime()}`, reason: 'Activity rule test' }).expect(200);
  await flush();
}

beforeAll(async () => {
  t = await createTestApp({ activityOnlyWhenCheckedIn: 'on' });
  t.clock.set(new Date('2027-03-01T03:00:00.000Z')); // 8:00 AM in Pakistan, Monday 1 March 2027 (hours 9:00 AM to 6:00 PM)
  await t.ensureFixtures();
  prisma = createTestPrisma();
  as = m7Personas(t);
  recorder = t.app.get(ActivityRecorder);
  summaries = t.app.get(ActivitySummaryService);
  dispatcher = t.app.get(OutboxDispatcher);
  await prisma.systemSetting.upsert({ where: { section: 'alert-rules' }, update: { values: { outsideHours: false } }, create: { section: 'alert-rules', values: { outsideHours: false } } });
});

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('a day with hours 9:00 AM to 6:00 PM', () => {
  it('before check-in: signing in is recorded, what the person does is not', async () => {
    pkAt(t, '2027-03-01', '08:30');
    await doThings(DIRECTOR);
    const before = await rows(DIRECTOR);
    expect(before.map((r) => r.action)).toContain('login');
    expect(before.every((r) => SIGN_IN_RECORDS.includes(r.action))).toBe(true); // nothing but the sign-in and its security note
    expect(await beats(DIRECTOR)).toBe(0);
    expect(await prisma.activityEvent.count({ where: { employee: { empId: DIRECTOR }, action: { in: ['screen_view', 'browser', 'edit'] } } })).toBe(0);
  });

  it('the answer to the person is the same (the website is not told anything is wrong)', async () => {
    pkAt(t, '2027-03-01', '08:40');
    const who = await as(DIRECTOR);
    const res = await who.post(`${API}/activity/screen`).send({ screen: 'Home', path: '/' }).expect(200);
    expect(res.body.ok).toBe(true);
  });

  it('from check-in on: screens, tabs, "still here" signals and actions are recorded, and so is the check-in itself', async () => {
    pkAt(t, '2027-03-01', '09:00');
    const who = await as(DIRECTOR);
    await who.post(`${API}/attendance/check-in`).send({}).expect(200);
    await flush();
    expect((await rows(DIRECTOR, { module: 'Attendance' })).length).toBe(1); // the check-in request is the first thing recorded

    pkAt(t, '2027-03-01', '09:05');
    await doThings(DIRECTOR);
    expect(await kinds(DIRECTOR)).toEqual(expect.arrayContaining(['screen_view', 'browser', 'edit']));
    expect(await beats(DIRECTOR)).toBe(1);
  });

  it('a record made at 08:40, before check-in, stayed out even though it was written after the check-in', async () => {
    // The 08:40 screen above was buffered and written before the check-in; check the table holds nothing from before 9:00 AM except the sign-in.
    const early = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, occurredAt: { lt: new Date('2027-03-01T04:00:00.000Z') } } });
    expect(early.length).toBeGreaterThan(0);
    expect(early.every((r) => SIGN_IN_RECORDS.includes(r.action))).toBe(true);
  });

  it('after check-out: what the person does is not recorded; the check-out itself is', async () => {
    pkAt(t, '2027-03-01', '09:30');
    const who = await as(DIRECTOR);
    await who.post(`${API}/attendance/check-out`).send({}).expect(200);
    await flush();
    expect((await rows(DIRECTOR, { module: 'Attendance' })).length).toBe(2); // check-in and check-out

    // Signing in again (the session timed out meanwhile) is recorded whatever the time, so it is left out of the count.
    const worked = () => prisma.activityEvent.count({ where: { employee: { empId: DIRECTOR }, action: { not: 'login' } } });
    const eventsBefore = await worked();
    const beatsBefore = await beats(DIRECTOR);
    pkAt(t, '2027-03-01', '09:45');
    await doThings(DIRECTOR);
    pkAt(t, '2027-03-01', '15:00');
    await doThings(DIRECTOR);
    expect(await worked()).toBe(eventsBefore);
    expect(await beats(DIRECTOR)).toBe(beatsBefore);
  });

  it('people who never check in are not recorded either, but their refused attempts are', async () => {
    pkAt(t, '2027-03-01', '15:10');
    const who = await as(DEV1);
    await who.post(`${API}/activity/screen`).send({ screen: 'Tasks', path: '/tasks' }).expect(200);
    await who.post(`${API}/activity/heartbeat`).send({ active: true }).expect(200);
    await who.post(`${API}/activity/screen`).send({ screen: 'Ledger', path: '/finance/ledger' }).expect(200); // no finance access: a refused attempt
    pkAt(t, '2027-03-01', '15:25'); // the same session, 15 minutes later: a stretch the day's time must not count
    await who.post(`${API}/activity/heartbeat`).send({ active: true }).expect(200);
    await flush();
    const got = await rows(DEV1);
    expect(got.map((r) => r.action)).toContain('blocked');
    expect(got.every((r) => [...SIGN_IN_RECORDS, 'blocked'].includes(r.action))).toBe(true);
    expect(await beats(DEV1)).toBe(0);
  });

  it('exports are recorded even after check-out (they are about the company\'s data, not about the working time)', async () => {
    pkAt(t, '2027-03-01', '15:30');
    const who = await as(DIRECTOR);
    await who.post(`${API}/activity/export`).send({ rows: 20, format: 'xlsx', module: 'People', dataset: 'Staff list' }).expect(200);
    await flush();
    expect(await rows(DIRECTOR, { action: 'export' })).toHaveLength(1);
  });

  it('the day\'s active and idle time counts only the hours between check-in and check-out', async () => {
    // Signed in at 8:30 AM, checked in 9:00 to 9:30, and still making requests until 3:20 PM: without the rule that is hours.
    pkAt(t, '2027-03-01', '23:30');
    const summary = await summaries.summaryOf({ id: await idOf(DIRECTOR), empId: DIRECTOR }, '2027-03-01');
    expect(summary).toBeDefined();
    const counted = summary!.activeMinutes + summary!.idleMinutes;
    expect(counted).toBeGreaterThan(0);
    expect(counted).toBeLessThanOrEqual(31);
    expect(summary!.firstLogin).toBeDefined(); // the sign-in is still there
  });

  it('someone signed in without checking in has a summary with no counted time', async () => {
    const summary = await summaries.summaryOf({ id: await idOf(DEV1), empId: DEV1 }, '2027-03-01');
    expect(summary).toBeDefined();
    expect(summary!.activeMinutes + summary!.idleMinutes).toBe(0);
  });
});

describe('a night shift: 7:00 PM to 2:00 AM', () => {
  it('records from check-in, also after midnight, and stops at check-out', async () => {
    const director = await as(DIRECTOR);
    await director
      .post(`${API}/settings/work-schedule`)
      .send({ effectiveFrom: '2027-03-08', start: '19:00', end: '02:00', graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], reason: 'Evening shift for the whole company' })
      .expect(201);

    pkAt(t, '2027-03-08', '22:50');
    const who = await as(DEV2);
    await who.post(`${API}/activity/screen`).send({ screen: 'Tasks', path: '/tasks' }).expect(200); // before check-in
    await flush();
    expect((await kinds(DEV2)).every((a) => SIGN_IN_RECORDS.includes(a))).toBe(true);

    pkAt(t, '2027-03-08', '23:00');
    await (await as(DEV2)).post(`${API}/attendance/check-in`).send({}).expect(200);
    pkAt(t, '2027-03-08', '23:10');
    await (await as(DEV2)).post(`${API}/activity/screen`).send({ screen: 'Tasks', path: '/tasks' }).expect(200);
    // Since attendance sessions, more than 30 minutes without any request checks the person out automatically (at the last
    // activity). The person keeps working: an ordinary page read every 20 minutes (it records no screen and no "still here").
    for (const [d, hhmm] of [['2027-03-08', '23:30'], ['2027-03-08', '23:50'], ['2027-03-09', '00:10'], ['2027-03-09', '00:30'], ['2027-03-09', '00:50']]) {
      pkAt(t, d, hhmm);
      await (await as(DEV2)).get(`${API}/attendance/me?month=2027-03`).expect(200);
    }
    pkAt(t, '2027-03-09', '01:00'); // after midnight: the shift of Monday night is still running
    await (await as(DEV2)).post(`${API}/activity/screen`).send({ screen: 'Tasks', path: '/tasks' }).expect(200);
    await (await as(DEV2)).post(`${API}/activity/heartbeat`).send({ active: true }).expect(200);
    await flush();
    expect((await rows(DEV2, { action: 'screen_view' })).length).toBe(2);
    expect(await beats(DEV2)).toBe(1);

    pkAt(t, '2027-03-09', '01:15');
    await (await as(DEV2)).get(`${API}/attendance/me?month=2027-03`).expect(200);
    pkAt(t, '2027-03-09', '01:30');
    await (await as(DEV2)).post(`${API}/attendance/check-out`).send({}).expect(200);
    pkAt(t, '2027-03-09', '01:40');
    await (await as(DEV2)).post(`${API}/activity/screen`).send({ screen: 'Tasks', path: '/tasks' }).expect(200);
    await (await as(DEV2)).post(`${API}/activity/heartbeat`).send({ active: true }).expect(200);
    await flush();
    expect((await rows(DEV2, { action: 'screen_view' })).length).toBe(2);
    expect(await beats(DEV2)).toBe(1);
  });
});
