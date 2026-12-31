import { expect, test } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';
import { screenLoadsFromServer } from './live-screen';

/** Module 7 (attendance and leave) screens against the real server, logged in for real. */
const DEV = 'ACV-0006';
const DIRECTOR = 'ACV-0003';

test.describe.configure({ mode: 'serial' });

const SCREENS: Array<{ who: string; path: string; endpoint: RegExp }> = [
  { who: DEV, path: '/attendance', endpoint: /\/api\/v1\/attendance\/(today|me)$/ },
  { who: DEV, path: '/leave', endpoint: /\/api\/v1\/leave\/(requests|types|balances\/.+|calendar)$/ },
  { who: DIRECTOR, path: '/attendance', endpoint: /\/api\/v1\/attendance\/(team|today|me)(\/summary)?$/ },
];

for (const s of SCREENS) {
  test(`${s.path} as ${s.who} loads from the real API`, async ({ browser }) => {
    const { page, context } = await openAs(browser, s.who, '/');
    await screenLoadsFromServer(page, s.path, s.endpoint);
    await context.close();
  });
}

test('My attendance shows the three hours cards from the server, and the month total next to "Hours by day"', async ({ browser, playwright }) => {
  const { page, context } = await openAs(browser, DEV, '/');
  await screenLoadsFromServer(page, '/attendance', /\/api\/v1\/attendance\/me\/hours$/);
  for (const name of ['Weekly hours behind', 'Monthly hours behind', 'Total hours this month']) await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByTestId('month-worked')).toBeVisible();
  const api = await apiAs(playwright, DEV);
  const hours = await api.get('/attendance/me/hours');
  expect(hours.status()).toBe(200);
  const body = await hours.json();
  expect(body.date).toBe((await (await api.get('/attendance/today')).json()).date);
  for (const p of [body.week, body.month]) {
    // When not ahead, Required - Worked = Behind + Left today; when ahead, nothing is behind or left.
    if (p.aheadMinutes > 0) expect([p.behindMinutes, p.leftTodayMinutes]).toEqual([0, 0]);
    else expect(p.requiredMinutes - p.workedMinutes).toBe(p.behindMinutes + p.leftTodayMinutes);
  }
  await context.close();
});

test('checking in on the attendance screen is recorded by the server, with the server time, at any time of day', async ({ browser, playwright }) => {
  const { page, context } = await openAs(browser, DEV, '/');
  await screenLoadsFromServer(page, '/attendance', /\/api\/v1\/attendance\/today$/);
  const api = await apiAs(playwright, DEV);
  const before = await (await api.get('/attendance/today')).json();
  // Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md): check-in is possible at any time; the official hours only decide
  // lateness and absence. So whatever the real clock says, check-in is offered unless a session is already open.
  expect(before.canCheckIn).toBe(!before.openSession);
  if (before.canCheckIn) {
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/attendance/check-in') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /^Check in/ }).first().click();
    expect((await saved).status()).toBe(200);
  }
  const after = await (await api.get('/attendance/today')).json();
  expect(after.checkIn).toBeTruthy(); // recorded on the server, not only in the browser
  expect(after.openSession).toBe(true);
  expect(after.canCheckIn).toBe(false);
  expect(after.sessions.length).toBeGreaterThan(0);
  expect(after.sessions[after.sessions.length - 1]).toMatchObject({ open: true, checkOut: null });
  await context.close();
});

test('checking out and in again the same work day opens a second session; the hours come from the server', async ({ playwright }) => {
  test.setTimeout(120_000); // waits out the 30 seconds between a check-out and the next check-in
  const api = await apiAs(playwright, DEV);
  const start = await (await api.get('/attendance/today')).json();
  if (!start.openSession) expect((await api.post('/attendance/check-in', {})).status()).toBe(200);
  const out = await api.post('/attendance/check-out', {});
  expect(out.status(), await out.text()).toBe(200);
  const closed = await out.json();
  expect(closed).toMatchObject({ openSession: false, canCheckIn: true, canCheckOut: false });
  // regular + additional always equals worked; regular never exceeds the day's threshold (7 hours by default)
  expect(closed.hours.regularMinutes + closed.hours.additionalMinutes).toBe(closed.hours.workedMinutes);
  expect(closed.hours.regularMinutes).toBeLessThanOrEqual(closed.hours.thresholdMinutes);
  expect(closed.liveWorkedMinutes).toBe(closed.hours.workedMinutes); // nothing running
  const tooSoon = await api.post('/attendance/check-in', {});
  expect(tooSoon.status(), await tooSoon.text()).toBe(409); // not within 30 seconds of the check-out
  expect((await tooSoon.json()).code).toBe('too_soon_after_check_out');
  await new Promise((resolve) => setTimeout(resolve, 31_000));
  const again = await api.post('/attendance/check-in', {});
  expect(again.status(), await again.text()).toBe(200);
  const reopened = await again.json();
  expect(reopened.sessions).toHaveLength(closed.sessions.length + 1);
  expect(reopened.openSession).toBe(true);
  const twice = await api.post('/attendance/check-in', {});
  expect(twice.status()).toBe(409); // one open session at a time
  expect((await twice.json()).code).toBe('already_checked_in');
  expect((await api.post('/attendance/check-out', {})).status()).toBe(200); // leave the day closed for the next run
});

test('a leave request sent through the API is stored and listed for the requester (it waits for the Director, D24)', async ({ playwright }) => {
  const dev = await apiAs(playwright, DEV);
  const types: Array<{ id: string; key: string }> = await (await dev.get('/leave/types')).json();
  const unpaid = types.find((x) => x.key === 'unpaid')!;
  const next = new Date(Date.now() + 14 * 86_400_000);
  while ([0, 6].includes(next.getUTCDay())) next.setUTCDate(next.getUTCDate() + 1);
  const day = next.toISOString().slice(0, 10);
  const asked = await dev.post('/leave/requests', { leaveTypeId: unpaid.id, from: day, to: day, reason: 'Browser test leave' });
  expect([201, 409]).toContain(asked.status()); // 409: an earlier run already asked for this day
  const mine = await (await dev.get('/leave/requests?scope=mine')).json();
  expect(mine.items.length).toBeGreaterThan(0);
});
