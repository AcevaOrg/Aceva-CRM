import { expect, test } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';
import { screenLoadsFromServer } from './live-screen';

/** Module 8 (fixed salary payroll) screens against the real server, logged in for real. */
const DEV = 'ACV-0006';
const FINANCE = 'ACV-0010';

test.describe.configure({ mode: 'serial' });

const SCREENS: Array<{ who: string; path: string; endpoint: RegExp }> = [
  { who: DEV, path: '/payroll/payslips', endpoint: /\/api\/v1\/payroll\/me$/ },
  { who: FINANCE, path: '/payroll', endpoint: /\/api\/v1\/payroll\/months\/\d{4}-\d{2}$/ },
  { who: FINANCE, path: '/payroll?tab=salaries', endpoint: /\/api\/v1\/payroll\/salaries$/ },
  { who: FINANCE, path: '/payroll?tab=reports', endpoint: /\/api\/v1\/payroll\/months$/ },
];

for (const s of SCREENS) {
  test(`${s.path} as ${s.who} loads from the real API`, async ({ browser }) => {
    const { page, context } = await openAs(browser, s.who, '/');
    await screenLoadsFromServer(page, s.path, s.endpoint);
    await context.close();
  });
}

// The old payroll run detail and salary advances screens no longer exist (replaced by the fixed salary payroll), so their tests are gone.

test('payroll management is not reachable for a developer: the server answers 404', async ({ playwright }) => {
  const dev = await apiAs(playwright, DEV);
  for (const path of ['/payroll/months', '/payroll/salaries']) {
    expect((await dev.get(path)).status(), path).toBe(404);
  }
  expect((await dev.get('/payroll/me')).status()).toBe(200);
});
