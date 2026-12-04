import { expect, test, type Page } from '@playwright/test';
import { loginViaUi } from './auth-helpers';

/**
 * Every screen of every module, opened in the real browser as the people who use it, against the real API.
 * A screen has to open without a crash, without a server error (5xx), without a refused request that is not an access
 * answer (400, 422, 429) and without an error in the page. The deeper flows of each module have their own specs; this one
 * makes sure no screen is left unvisited (Module 4 activity, Module 10/11 statements and insights, Module 16 integrations
 * included) and that a screen a person may not see answers with an access page, never a crash.
 *
 * Each person signs in here with a window of their own that is thrown away afterwards. The saved logins that the other
 * specs reuse (openAs) are left alone on purpose: this spec runs for many minutes, and a login saved here would be
 * stale by the time a later spec uses it (finance screens end a session after 10 idle minutes).
 */
const PEOPLE: Array<[string, string]> = [
  ['the CEO / Owner', 'ACV-0001'],
  ['the Director', 'ACV-0003'],
  ['the CTO', 'ACV-0004'],
  ['a developer', 'ACV-0006'],
  ['a salesperson', 'ACV-0009'],
  ['the finance officer', 'ACV-0010'],
];

const SCREENS = [
  '/', '/account', '/activity', '/announcements', '/approvals', '/attendance', '/audit',
  '/billing', '/billing/invoices/new', '/billing/subscriptions',
  '/finance/accounts', '/finance/banking', '/finance/bills', '/finance/close', '/finance/insights', '/finance/ledger', '/finance/ledger/new', '/finance/parties', '/finance/sheet', '/finance/statements',
  '/integrations', '/leave', '/meetings', '/messages', '/messages/channels', '/notifications', '/org',
  '/payroll', '/payroll/advances', '/payroll/payslips',
  '/people', '/people/accounts', '/people/new', '/people/ACV-0006',
  '/performance', '/sales', '/sales/leads', '/sales/pipeline', '/sales/reports', '/sales/targets', '/settings', '/tasks',
];

const REFUSED_NOT_ACCESS = new Set([400, 422, 429]);

async function visit(page: Page, path: string, problems: string[]) {
  const here = (m: string) => problems.push(`${path}: ${m}`);
  const onError = (e: Error) => here(`error in the page: ${e.message}`);
  const onConsole = (m: { type: () => string; text: () => string }) => {
    if (m.type() === 'error' && !/Failed to load resource/i.test(m.text())) here(`console error: ${m.text().slice(0, 200)}`);
  };
  const onResponse = (r: { url: () => string; status: () => number; request: () => { method: () => string } }) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/v1/')) return;
    const s = r.status();
    if (s >= 500) here(`server error ${s} ${r.request().method()} ${u.pathname}`);
    else if (REFUSED_NOT_ACCESS.has(s)) here(`refused ${s} ${r.request().method()} ${u.pathname}${u.search}`);
  };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  page.on('response', onResponse);
  try {
    await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (/\/login/.test(new URL(page.url()).pathname)) here('sent to the sign-in screen (the session was lost)');
    await page.waitForSelector('main#main', { timeout: 30_000 }).catch(() => here('the page frame (main) never appeared'));
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    if ((await page.getByText(/Something went wrong/i).count()) > 0) here('shows "Something went wrong"');
  } finally {
    page.off('pageerror', onError);
    page.off('console', onConsole);
    page.off('response', onResponse);
  }
}

for (const [label, empId] of PEOPLE) {
  test(`every screen opens cleanly as ${label} (${empId})`, async ({ browser }) => {
    test.setTimeout(900_000);
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginViaUi(page, empId);
    const problems: string[] = [];
    for (const path of SCREENS) await visit(page, path, problems);
    expect(problems, `${problems.length} problem(s) as ${empId}`).toEqual([]);
    await context.close();
  });
}
