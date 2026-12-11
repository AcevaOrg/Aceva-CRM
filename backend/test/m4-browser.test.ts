import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { companyDay } from '../src/common/pakistan-time';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/** Module 4 add-on: what the browser tab does inside Aceva (in front, in the background, which tab of a screen is open). */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const DEV4 = 'ACV-0013';
const FINANCE = 'ACV-0010';
const MINUTE = 60_000;

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;

const settle = () => recorder.flush();
const eventsOf = (empId: string, where: Record<string, unknown> = {}) =>
  prisma.activityEvent.findMany({ where: { employee: { empId }, ...where }, orderBy: { occurredAt: 'asc' } });
const browserRows = (empId: string) => eventsOf(empId, { action: 'browser' });
const beat = (empId: string) => t.as(empId).post('/api/v1/activity/heartbeat').send({ active: true }).expect(200);
const signal = (empId: string, body: Record<string, unknown>) => t.as(empId).post('/api/v1/activity/browser').send(body);

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await prisma.systemSetting.upsert({ where: { section: 'alert-rules' }, update: { values: { outsideHours: false } }, create: { section: 'alert-rules', values: { outsideHours: false } } });
  // Everyone is signed out at 2:00 AM Pakistan time and this file moves the clock forward as it goes: when 2:00 AM is less
  // than three hours away, start just after it so no session ends in the middle of the file.
  const untilTwo = (86_400_000 - ((t.clock.now().getTime() + 3 * 3_600_000) % 86_400_000)) % 86_400_000;
  if (untilTwo < 3 * 3_600_000) t.clock.advance(untilTwo + MINUTE);
  await t.signInAll();
  recorder = t.app.get(ActivityRecorder);
  await settle();
});
// The clock only ever moves forward in this file (an authenticator code works once).
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('M4 browser tab: the three signals are recorded in the words of the server', () => {
  it('records opening a tab, leaving the Aceva tab and coming back, and does not record the signal a second time as an action', async () => {
    await t.as(DEV1).post('/api/v1/activity/screen').send({ screen: 'Activity', path: '/activity' }).expect(200);
    const sent = [
      { kind: 'section', section: 'My activity', screen: 'Activity', path: '/activity' },
      { kind: 'away', how: 'tab', screen: 'Activity', path: '/activity', section: 'My activity' },
      { kind: 'back', awaySeconds: 840, screen: 'Activity', path: '/activity', section: 'My activity' },
    ];
    for (const body of sent) expect((await signal(DEV1, body).expect(200)).body).toEqual({ ok: true, recorded: true });
    await settle();

    const rows = await browserRows(DEV1);
    expect(rows.map((r) => r.description)).toEqual([
      'Opened the My activity tab on Activity',
      'Left the Aceva tab (another tab came to the front, or the window was minimised) on Activity › My activity',
      'Back on the Aceva tab after 14 min away (Activity › My activity)',
    ]);
    expect(rows[0]).toMatchObject({ action: 'browser', module: 'Activity', target: 'Activity', source: 'aceva', financeLinked: false });
    expect(rows[0].sessionId).not.toBeNull();
    expect(rows[0].details).toEqual({ kind: 'section', screen: 'Activity', path: '/activity', section: 'My activity' });
    expect(rows[1].details).toEqual({ kind: 'away', how: 'tab', screen: 'Activity', path: '/activity', section: 'My activity' });
    expect(rows[2].details).toEqual({ kind: 'back', awaySeconds: 840, screen: 'Activity', path: '/activity', section: 'My activity' });
    // the signal is not recorded again by the action recorder
    expect(await eventsOf(DEV1, { action: { notIn: ['login', 'logout', 'screen_view', 'browser'] } })).toEqual([]);
  });

  it('a signal from a finance screen is linked to finance, like the screen itself', async () => {
    await signal(FINANCE, { kind: 'away', how: 'window', screen: 'Ledger', path: '/finance/ledger' }).expect(200);
    await settle();
    const [row] = await browserRows(FINANCE);
    expect(row).toMatchObject({ action: 'browser', financeLinked: true, description: 'Aceva lost focus (another window or app is in front) on Ledger' });
  });

  it('refuses anything but labels and durations: no other tab, no page content, no keys, no made-up kinds', async () => {
    const bad: Array<Record<string, unknown>> = [
      { kind: 'away', how: 'tab', screen: 'Tasks', url: 'https://example.com/inbox', title: 'Inbox (3)' },
      { kind: 'away', how: 'elsewhere', screen: 'Tasks' },
      { kind: 'away', screen: 'Tasks' },
      { kind: 'back', awaySeconds: -5, screen: 'Tasks' },
      { kind: 'back', awaySeconds: 90_000, screen: 'Tasks' },
      { kind: 'back', screen: 'Tasks' },
      { kind: 'section', screen: 'Activity' },
      { kind: 'section', section: '', screen: 'Activity' },
      { kind: 'section', section: 'Alerts', screen: 'Activity', keys: 'typed text' },
      { kind: 'screenshot', screen: 'Tasks' },
      { screen: 'Tasks' },
      { kind: 'away', how: 'tab', screen: 'Tasks', path: 'tasks' },
    ];
    const before = await prisma.activityEvent.count({ where: { employee: { empId: DEV2 } } });
    for (const body of bad) await signal(DEV2, body).expect(400);
    await t.anonymous().post('/api/v1/activity/browser').send({ kind: 'section', section: 'Alerts', screen: 'Activity' }).expect(401);
    await settle();
    expect(await prisma.activityEvent.count({ where: { employee: { empId: DEV2 } } })).toBe(before);
  });

  it('a flood from one session is ignored after 30 signals a minute', async () => {
    const results: boolean[] = [];
    for (let i = 0; i < 33; i++) {
      const res = await signal(DEV2, { kind: 'section', section: `Tab ${i}`, screen: 'Tasks', path: '/tasks' }).expect(200);
      results.push(res.body.recorded);
    }
    expect(results.filter(Boolean)).toHaveLength(30);
    expect(results.slice(30)).toEqual([false, false, false]);
    await settle();
    expect(await browserRows(DEV2)).toHaveLength(30);
  });
});

describe('M4 browser tab: not use, and shown live', () => {
  it('leaving the tab is not a sign of use; who is online shows the tab, the screen and since when', async () => {
    await t.as(DEV1).post('/api/v1/activity/screen').send({ screen: 'Activity', path: '/activity' }).expect(200);
    await signal(DEV1, { kind: 'section', section: 'Alerts', screen: 'Activity', path: '/activity' }).expect(200);
    await settle();
    t.clock.advance(6 * MINUTE); // five quiet minutes make a session idle
    await signal(DEV1, { kind: 'away', how: 'tab', screen: 'Activity', path: '/activity', section: 'Alerts' }).expect(200);
    await settle();

    const away = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV1);
    expect(away).toMatchObject({ currentScreen: 'Activity', currentSection: 'Alerts', tab: 'away', state: 'idle' }); // the away record did not make him active
    const [lastAway] = (await browserRows(DEV1)).slice(-1);
    expect(away.awaySince).toBe(lastAway.occurredAt.toISOString());

    await signal(DEV1, { kind: 'back', awaySeconds: 20, screen: 'Activity', path: '/activity', section: 'Alerts' }).expect(200);
    await settle();
    const front = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV1);
    expect(front).toMatchObject({ tab: 'front', currentSection: 'Alerts' });
    expect(front.awaySince).toBeUndefined();
  });

  it('a tab opened on another screen is not shown for the current screen', async () => {
    await t.as(DEV1).post('/api/v1/activity/screen').send({ screen: 'Tasks', path: '/tasks' }).expect(200);
    await settle();
    const online = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV1);
    expect(online).toMatchObject({ currentScreen: 'Tasks', tab: 'front' });
    expect(online.currentSection).toBeUndefined();
  });
});

describe('M4 browser tab: one day in the browser', () => {
  it('the timeline gives the time away and the time on each screen; the daily summary counts no action for it', async () => {
    const worker = t.as(DEV3);
    // The scenario takes about 12 minutes and is read back as ONE company day, so it must not cross 2:00 AM in Pakistan:
    // when 2:00 AM is less than 15 minutes away, start just after it.
    const intoDay = (t.clock.now().getTime() + 3 * 3_600_000) % 86_400_000;
    if (intoDay > 86_400_000 - 15 * MINUTE) t.clock.advance(86_400_000 - intoDay + MINUTE);
    t.clock.advance(10_000 - (t.clock.now().getTime() % MINUTE)); // second :10 of a minute, so heartbeats fall in separate minutes
    await worker.post('/api/v1/activity/screen').send({ screen: 'Tasks', path: '/tasks' }).expect(200);
    for (let i = 0; i < 3; i++) {
      t.clock.advance(MINUTE);
      await beat(DEV3); // three minutes in front on Tasks
    }
    t.clock.advance(30_000);
    await signal(DEV3, { kind: 'away', how: 'tab', screen: 'Tasks', path: '/tasks' }).expect(200);
    for (let i = 0; i < 4; i++) {
      t.clock.advance(i === 0 ? 30_000 : MINUTE);
      await beat(DEV3); // four minutes with the tab in the background
    }
    t.clock.advance(30_000);
    await signal(DEV3, { kind: 'back', awaySeconds: 240, screen: 'Tasks', path: '/tasks' }).expect(200);
    for (let i = 0; i < 2; i++) {
      t.clock.advance(MINUTE);
      await beat(DEV3); // two more minutes in front
    }
    await worker.post('/api/v1/activity/screen').send({ screen: 'Activity', path: '/activity' }).expect(200);
    t.clock.advance(MINUTE);
    await beat(DEV3); // one minute on Activity
    await settle();

    const date = companyDay(t.clock.now());
    const res = await t.as(CTO).get('/api/v1/activity/timeline').query({ empId: DEV3, date }).expect(200);
    expect(res.body.browser).toEqual({
      awayMinutes: 4,
      awayCount: 1,
      longestAwayMinutes: 4,
      screens: [
        { screen: 'Tasks', minutes: 5 },
        { screen: 'Activity', minutes: 1 },
      ],
    });
    const words = res.body.events.filter((e: { action: string }) => e.action === 'browser').map((e: { description: string }) => e.description);
    expect(words).toEqual([
      'Left the Aceva tab (another tab came to the front, or the window was minimised) on Tasks',
      'Back on the Aceva tab after 4 min away (Tasks)',
    ]);
    expect(res.body.summary.actions).toBe(0); // opening screens and leaving the tab are not actions
  });

  it('the person sees their own day too; a colleague sees nothing of it', async () => {
    const date = companyDay(t.clock.now());
    const own = await t.as(DEV3).get('/api/v1/activity/timeline').query({ empId: DEV3, date }).expect(200);
    expect(own.body.browser).toMatchObject({ awayCount: 1 });
    await t.as(DEV1).get('/api/v1/activity/timeline').query({ empId: DEV3, date }).expect(403);
  });

  it('a day without a single browser signal still shows the time on screens', async () => {
    const worker = t.as(DEV4);
    t.clock.advance(10_000 - (t.clock.now().getTime() % MINUTE));
    await worker.post('/api/v1/activity/screen').send({ screen: 'Performance', path: '/performance' }).expect(200);
    for (let i = 0; i < 3; i++) {
      t.clock.advance(MINUTE);
      await beat(DEV4);
    }
    await settle();
    const res = await t.as(CTO).get('/api/v1/activity/timeline').query({ empId: DEV4, date: companyDay(t.clock.now()) }).expect(200);
    expect(res.body.browser).toEqual({ awayMinutes: 0, awayCount: 0, longestAwayMinutes: 0, screens: [{ screen: 'Performance', minutes: 3 }] });
  });
});

describe('M4 browser tab: who sees it', () => {
  it('the CEO and the Director find the browser records in the activity search; a colleague cannot read them', async () => {
    for (const who of [OWNER, DIRECTOR]) {
      const res = await t.as(who).get('/api/v1/activity/events').query({ empId: DEV3, action: 'browser' }).expect(200);
      expect(res.body).toHaveLength(2);
      expect(res.body.every((e: { action: string; empId: string }) => e.action === 'browser' && e.empId === DEV3)).toBe(true);
    }
    // a colleague's search only ever returns their own records
    expect((await t.as(DEV1).get('/api/v1/activity/events').query({ empId: DEV3, action: 'browser' }).expect(200)).body).toEqual([]);
    // the browser records of one's own appear in "My activity"
    const mine = await t.as(DEV3).get('/api/v1/activity/me').expect(200);
    expect(mine.body.events.filter((e: { action: string }) => e.action === 'browser')).toHaveLength(2);
  });

  it('the records are insert-only like the rest of the tracking data', async () => {
    const [row] = await browserRows(DEV3);
    await expect(prisma.activityEvent.update({ where: { id: row.id }, data: { description: 'edited' } })).rejects.toThrow();
    await expect(prisma.activityEvent.delete({ where: { id: row.id } })).rejects.toThrow();
  });
});

describe('M4 browser companion: which website is in front', () => {
  const site = (empId: string, host: string | null, own?: boolean) => signal(empId, { kind: 'site', host, ...(own ? { own: true } : {}) });
  const siteRows = async (empId: string) => (await browserRows(empId)).filter((r) => (r.details as { kind?: string } | null)?.kind === 'site');

  it('records the host name of the website in front, worded by the server, and nothing else', async () => {
    t.clock.advance(10_000 - (t.clock.now().getTime() % MINUTE)); // second :10 of a minute
    await site(DEV4, 'github.com').expect(200, { ok: true, recorded: true });
    t.clock.advance(1000); // a second apart, so the records have a clear order
    await site(DEV4, 'GitHub.com ').expect(200); // the browser may send it in any case; it is stored in lower case
    t.clock.advance(1000);
    await site(DEV4, null).expect(200);
    t.clock.advance(1000);
    await site(DEV4, 'localhost', true).expect(200);
    await settle();

    const rows = await siteRows(DEV4);
    expect(rows.map((r) => r.description)).toEqual([
      'In front: github.com',
      'In front: github.com',
      'In front: another app, or a page that is not a website',
      'In front: the Aceva tab',
    ]);
    expect(rows.map((r) => r.target)).toEqual(['github.com', 'github.com', 'Not a website', 'Aceva']);
    expect(rows[0]).toMatchObject({ action: 'browser', module: 'System', source: 'aceva', financeLinked: false });
    expect(rows[0].details).toEqual({ kind: 'site', host: 'github.com' });
    expect(rows[2].details).toEqual({ kind: 'site', host: null });
    expect(rows[3].details).toEqual({ kind: 'site', host: 'localhost', own: true });
    // reporting a website is not an action of the person
    expect(await eventsOf(DEV4, { action: { notIn: ['login', 'logout', 'screen_view', 'browser'] } })).toEqual([]);
  });

  it('refuses a web address, a path, a port, a page title or any extra field: only a host name is stored', async () => {
    const bad: Array<Record<string, unknown>> = [
      { kind: 'site', host: 'https://github.com/org/private-repo' },
      { kind: 'site', host: 'github.com/notifications?id=7' },
      { kind: 'site', host: 'github.com:8443' },
      { kind: 'site', host: 'Inbox (3) - someone@example.com' },
      { kind: 'site', host: '' },
      { kind: 'site' },
      { kind: 'site', host: 'github.com', title: 'Pull requests' },
      { kind: 'site', host: 'github.com', url: 'https://github.com/x' },
      { kind: 'site', host: 'github.com', own: 'yes' },
      { kind: 'site', host: 42 },
    ];
    const before = await prisma.activityEvent.count({ where: { employee: { empId: DEV4 } } });
    for (const body of bad) await signal(DEV4, body).expect(400);
    await settle();
    expect(await prisma.activityEvent.count({ where: { employee: { empId: DEV4 } } })).toBe(before);
    await t.anonymous().post('/api/v1/activity/browser').send({ kind: 'site', host: 'github.com' }).expect(401);
  });

  it('the day shows how long each website was in front, and how long another app was', async () => {
    const step = (seconds: number) => t.clock.advance(seconds * 1000);
    // Start from a clean minute so the heartbeats fall in separate minutes.
    t.clock.advance(MINUTE + 10_000 - (t.clock.now().getTime() % MINUTE));
    await site(DEV4, 'localhost', true).expect(200); //                T0: the Aceva tab
    for (let i = 0; i < 2; i++) {
      step(60);
      await beat(DEV4);
    }
    step(20);
    await site(DEV4, 'github.com').expect(200); //                    T0+140: github.com (the Aceva tab had 140 s)
    for (let i = 0; i < 3; i++) {
      step(60);
      await beat(DEV4);
    }
    step(40);
    await site(DEV4, null).expect(200); //                            T0+360: another app (github.com had 220 s)
    step(60);
    await beat(DEV4);
    step(20);
    await site(DEV4, 'localhost', true).expect(200); //               T0+440: the Aceva tab again (the other app had 80 s)
    step(60);
    await beat(DEV4); //                                              T0+500: the last heartbeat (the Aceva tab: 60 s more)
    await settle();

    const res = await t.as(CTO).get('/api/v1/activity/timeline').query({ empId: DEV4, date: companyDay(t.clock.now()) }).expect(200);
    // The Aceva tab: 57 s left over from the first test, then 140 + 60 s = 257 s. github.com: 220 s now plus 2 s from the first test
    // = 222 s. Both round to 4 minutes; the longer one (the Aceva site) comes first.
    expect(res.body.browser.sites).toEqual([
      { host: 'localhost', minutes: 4, own: true },
      { host: 'github.com', minutes: 4 },
    ]);
    expect(res.body.browser.elsewhereMinutes).toBe(1); // 80 s now plus 1 s from the first test
    const words = res.body.events.filter((e: { action: string }) => e.action === 'browser').map((e: { description: string }) => e.description);
    expect(words).toContain('In front: github.com');
    expect(words).toContain('In front: the Aceva tab');
    // the owner finds them in the search too
    const found = await t.as(OWNER).get('/api/v1/activity/events').query({ empId: DEV4, action: 'browser' }).expect(200);
    expect(found.body.some((e: { description: string }) => e.description === 'In front: github.com')).toBe(true);
  });

  it('online now shows the website in front; a site report is not use, so an idle person stays idle', async () => {
    t.clock.advance(6 * MINUTE); // five quiet minutes make a session idle
    await site(DEV4, 'youtube.com').expect(200);
    await settle();
    const online = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV4);
    const [last] = (await siteRows(DEV4)).slice(-1);
    expect(online).toMatchObject({ state: 'idle', site: { host: 'youtube.com', since: last.occurredAt.toISOString() } });
    expect(online.site.own).toBeUndefined();
    expect(online.tab).toBe('front'); // the tab signals are separate: no away report was made
  });

  it('a person without the companion has no site fields; a newer site report never hides the "away" record', async () => {
    const without = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV1);
    expect(without).toBeDefined();
    expect(without.site).toBeUndefined();
    await signal(DEV4, { kind: 'away', how: 'tab', screen: 'Performance', path: '/performance' }).expect(200);
    await site(DEV4, 'github.com').expect(200);
    await settle();
    const dev4 = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV4);
    expect(dev4).toMatchObject({ tab: 'away', site: { host: 'github.com' } });
  });

  it('site reports have their own limit of 20 a minute; a flood of them never blocks the "left the tab" records', async () => {
    t.clock.advance(61_000); // a fresh minute for this session's limit
    await beat(DEV4); // the person is still working (the test clock has moved on since the last use)
    const results: boolean[] = [];
    for (let i = 0; i < 22; i++) results.push((await site(DEV4, `site${i}.example`).expect(200)).body.recorded);
    expect(results.filter(Boolean)).toHaveLength(20);
    expect(results.slice(20)).toEqual([false, false]);
    expect((await signal(DEV4, { kind: 'section', section: 'Alerts', screen: 'Activity', path: '/activity' }).expect(200)).body.recorded).toBe(true);
  });
});

describe('M4 Windows helper: which program is in front', () => {
  const program = (empId: string, app: string | null) => signal(empId, { kind: 'app', app });
  const appRows = async (empId: string) => (await browserRows(empId)).filter((r) => (r.details as { kind?: string } | null)?.kind === 'app');

  it('records the name of the program in front, worded by the server, and nothing else', async () => {
    t.clock.advance(61_000);
    await beat(DEV4); // the person is still working (the test clock has moved on since the last use)
    t.clock.advance(10_000 - (t.clock.now().getTime() % MINUTE) + MINUTE); // second :10 of a fresh minute
    await program(DEV4, 'Microsoft Excel').expect(200, { ok: true, recorded: true });
    t.clock.advance(1000);
    await program(DEV4, null).expect(200);
    t.clock.advance(1000);
    await program(DEV4, ' Visual Studio Code ').expect(200); // surrounding spaces are not kept
    await settle();

    const rows = await appRows(DEV4);
    expect(rows.map((r) => r.description)).toEqual([
      'In front: Microsoft Excel (a program on the computer)',
      'In front: no program (the screen is locked, or a system window)',
      'In front: Visual Studio Code (a program on the computer)',
    ]);
    expect(rows.map((r) => r.target)).toEqual(['Microsoft Excel', 'No program', 'Visual Studio Code']);
    expect(rows[0]).toMatchObject({ action: 'browser', module: 'System', source: 'aceva', financeLinked: false });
    expect(rows[0].details).toEqual({ kind: 'app', app: 'Microsoft Excel' });
    expect(rows[1].details).toEqual({ kind: 'app', app: null });
    // reporting a program is not an action of the person
    expect(await eventsOf(DEV4, { action: { notIn: ['login', 'logout', 'screen_view', 'browser'] } })).toEqual([]);
  });

  it('refuses a path, a title or an address in the NAME of the program, and any extra field', async () => {
    const bad: Array<Record<string, unknown>> = [
      { kind: 'app', app: 'C:\\Program Files\\Microsoft Office\\excel.exe' },
      { kind: 'app', app: 'Budget 2026.xlsx - Excel / confidential' },
      { kind: 'app', app: 'Re: salary slip - someone@example.com' },
      { kind: 'app', app: 'https://bank.example/login' },
      { kind: 'app', app: 'Invoice: client "Acme"' },
      { kind: 'app', app: '' },
      { kind: 'app', app: 'x'.repeat(61) },
      { kind: 'app' },
      { kind: 'app', app: 42 },
      { kind: 'app', app: 'Excel', window: 'Budget' },
      { kind: 'app', app: 'Excel', host: 'github.com' },
    ];
    const before = await prisma.activityEvent.count({ where: { employee: { empId: DEV4 } } });
    for (const body of bad) await signal(DEV4, body).expect(400);
    await settle();
    expect(await prisma.activityEvent.count({ where: { employee: { empId: DEV4 } } })).toBe(before);
    await t.anonymous().post('/api/v1/activity/browser').send({ kind: 'app', app: 'Microsoft Excel' }).expect(401);
  });

  it('the day shows how long each program was in front; the minutes of "no program" are not listed', async () => {
    const step = (seconds: number) => t.clock.advance(seconds * 1000);
    t.clock.advance(MINUTE + 10_000 - (t.clock.now().getTime() % MINUTE)); // second :10 of a fresh minute, so heartbeats fall in separate minutes
    await program(DEV4, 'Microsoft Excel').expect(200); //             T0
    for (let i = 0; i < 2; i++) {
      step(60);
      await beat(DEV4);
    }
    step(20);
    await program(DEV4, 'Visual Studio Code').expect(200); //          T0+140 (Excel had 140 s)
    for (let i = 0; i < 3; i++) {
      step(60);
      await beat(DEV4);
    }
    step(40);
    await program(DEV4, null).expect(200); //                          T0+360 (Visual Studio Code had 220 s)
    step(60);
    await beat(DEV4);
    step(20);
    await program(DEV4, 'Microsoft Excel').expect(200); //             T0+440 (no program for 80 s)
    step(60);
    await beat(DEV4); //                                               T0+500: the last heartbeat (Excel: 60 s more)
    await settle();

    const res = await t.as(CTO).get('/api/v1/activity/timeline').query({ empId: DEV4, date: companyDay(t.clock.now()) }).expect(200);
    // Visual Studio Code: 58 s left over from the first test + 220 s = 278 s; Microsoft Excel: 1 s from the first test + 140 + 60 s = 201 s
    expect(res.body.browser.apps).toEqual([
      { app: 'Visual Studio Code', minutes: 5 },
      { app: 'Microsoft Excel', minutes: 3 },
    ]);
    expect(res.body.browser.sites).toBeDefined(); // the websites of the earlier tests are untouched
    const words = res.body.events.filter((e: { action: string }) => e.action === 'browser').map((e: { description: string }) => e.description);
    expect(words).toContain('In front: Microsoft Excel (a program on the computer)');
    const found = await t.as(OWNER).get('/api/v1/activity/events').query({ empId: DEV4, action: 'browser' }).expect(200);
    expect(found.body.some((e: { description: string }) => e.description === 'In front: Visual Studio Code (a program on the computer)')).toBe(true);
  });

  it('online now shows the program in front next to the website; a program report is not use', async () => {
    t.clock.advance(6 * MINUTE); // five quiet minutes make a session idle
    await program(DEV4, 'Notepad').expect(200);
    await settle();
    const online = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV4);
    const [last] = (await appRows(DEV4)).slice(-1);
    expect(online).toMatchObject({ state: 'idle', app: { name: 'Notepad', since: last.occurredAt.toISOString() } });
    expect(online.site).toBeDefined(); // the website report is separate and still there
    const without = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV1);
    expect(without?.app).toBeUndefined();
  });

  it('program reports have their own limit of 20 a minute: a flood never hides the website or tab records', async () => {
    t.clock.advance(61_000);
    await beat(DEV4);
    const results: boolean[] = [];
    for (let i = 0; i < 22; i++) results.push((await program(DEV4, `Program ${i}`).expect(200)).body.recorded);
    expect(results.filter(Boolean)).toHaveLength(20);
    expect(results.slice(20)).toEqual([false, false]);
    expect((await signal(DEV4, { kind: 'site', host: 'github.com' }).expect(200)).body.recorded).toBe(true);
    expect((await signal(DEV4, { kind: 'section', section: 'Alerts', screen: 'Activity', path: '/activity' }).expect(200)).body.recorded).toBe(true);
  });

  it('keeps the window title cleaned (links, emails and long numbers hidden) and keeps none for browsers and password managers', async () => {
    t.clock.advance(61_000); // a fresh minute for this session's limit
    await beat(DEV4);
    const sent: Array<{ app: string | null; title: string }> = [
      { app: 'Microsoft Outlook', title: 'Re: salary slip - someone@example.com - 0300-1234567' },
      { app: 'Google Chrome', title: 'Inbox (3) - private mail' },
      { app: 'KeePassXC', title: 'Passwords.kdbx - KeePassXC' },
      { app: 'Microsoft Excel', title: '  Budget 2026.xlsx   -   Excel ' },
      { app: null, title: 'Lock screen' },
      { app: 'Notepad', title: 'https://bank.example/login?token=abc' },
    ];
    for (const s of sent) {
      expect((await signal(DEV4, { kind: 'app', app: s.app, title: s.title }).expect(200)).body.recorded).toBe(true);
      t.clock.advance(1000);
    }
    await settle();

    const rows = (await appRows(DEV4)).slice(-sent.length);
    expect(rows.map((r) => r.description)).toEqual([
      'In front: Microsoft Outlook (a program on the computer), window title: Re: salary slip - [email] - [number]',
      'In front: Google Chrome (a program on the computer)',
      'In front: KeePassXC (a program on the computer)',
      'In front: Microsoft Excel (a program on the computer), window title: Budget 2026.xlsx - Excel',
      'In front: no program (the screen is locked, or a system window)',
      'In front: Notepad (a program on the computer), window title: [link]',
    ]);
    expect(rows[0].details).toEqual({ kind: 'app', app: 'Microsoft Outlook', title: 'Re: salary slip - [email] - [number]' });
    expect(rows[1].details).toEqual({ kind: 'app', app: 'Google Chrome' }); // a browser: no title, ever
    expect(rows[2].details).toEqual({ kind: 'app', app: 'KeePassXC' }); // a password manager: no title, ever
    expect(rows[4].details).toEqual({ kind: 'app', app: null });
    // nothing that was hidden is anywhere in what was stored
    const stored = JSON.stringify(rows.map((r) => [r.description, r.target, r.details]));
    for (const secret of ['someone@example.com', '0300', '1234567', 'bank.example', 'token=abc', 'private mail', 'Passwords.kdbx', 'Lock screen']) expect(stored).not.toContain(secret);
  });

  it('refuses a title that is not text or is endless, and cuts a long one to 150 characters', async () => {
    t.clock.advance(61_000);
    await beat(DEV4);
    for (const title of [42, 'x'.repeat(501), { text: 'a' }]) await signal(DEV4, { kind: 'app', app: 'Notepad', title }).expect(400);
    await signal(DEV4, { kind: 'app', app: 'Notepad', title: 'y'.repeat(400) }).expect(200);
    await settle();
    const [last] = (await appRows(DEV4)).slice(-1);
    expect((last.details as { title: string }).title).toHaveLength(150);
  });

  it('shows the title of the program in front now, and the day lists the titles inside each program', async () => {
    t.clock.advance(61_000);
    await beat(DEV4);
    await program(DEV4, null).expect(200);
    t.clock.advance(1000);
    await signal(DEV4, { kind: 'app', app: 'Microsoft Excel', title: 'Budget 2026.xlsx - Excel' }).expect(200);
    await settle();
    const online = (await t.as(CTO).get('/api/v1/activity/online').expect(200)).body.find((s: { empId: string }) => s.empId === DEV4);
    const [last] = (await appRows(DEV4)).slice(-1);
    expect(online.app).toEqual({ name: 'Microsoft Excel', title: 'Budget 2026.xlsx - Excel', since: last.occurredAt.toISOString() });

    const res = await t.as(CTO).get('/api/v1/activity/timeline').query({ empId: DEV4, date: companyDay(t.clock.now()) }).expect(200);
    const apps = res.body.browser.apps as Array<{ app: string; minutes: number; titles?: Array<{ title: string; minutes: number }> }>;
    expect(apps.find((a) => a.app === 'Microsoft Excel')?.titles?.some((x) => x.title === 'Budget 2026.xlsx - Excel')).toBe(true);
    expect(apps.find((a) => a.app === 'Google Chrome')?.titles).toBeUndefined();
    expect(apps.find((a) => a.app === 'KeePassXC')?.titles).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('someone@example.com');
    // the person sees the same words about themselves
    const mine = await t.as(DEV4).get('/api/v1/activity/me').expect(200);
    expect(mine.body.events.some((e: { description: string }) => e.description.endsWith('window title: Budget 2026.xlsx - Excel'))).toBe(true);
  });
});
