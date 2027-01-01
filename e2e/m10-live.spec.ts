import { expect, test, type Page, type PlaywrightWorkerArgs } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';
import {
  CTO, DEV, DIRECTOR, FINANCE, OWNER, accountIds, ensureClosed, expectNotFound, exportCsv, menuLink, monthStatus, toast, todayPk, watermarkOf,
} from './cycle3-helpers';
import { screenLoadsFromServer, stepUpApi } from './live-screen';

/**
 * Module 10 (financial statements) against the real server, logged in for real. The data are the demo books
 * (seed-demo-books.ts): their July to October 2026 figures are fixed, whatever day the tests run. These tests close JULY and
 * AUGUST 2026 only (the Module 7 to 9 tests use September and October). Each test prepares what it needs; the one that
 * changes an account's statement role needs July still open, so it comes before the closing ones.
 */
// These screens were under the "From the books" tab, which is no longer shown.
test.skip(true, 'The "From the books" tab is hidden');

const FY_START = '2026-07-01'; // the demo books begin the finance year here
const JUL_AUG = 'from=2026-07-01&to=2026-08-31';
const JULY = 'from=2026-07-01&to=2026-07-31';

const STATEMENTS = ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive'];
const REPORTS = ['trial-balance', 'general-ledger', 'ar-aging', 'ap-due', 'profit-by-project', 'tax-payable'];
/** The five statements and the trial balance check themselves; the other reports have no check. */
const WITH_CHECK = [...STATEMENTS, 'trial-balance'];

const checksOf = (page: Page) => page.getByRole('region', { name: 'Built-in checks' });
/** One line of the statement on the screen, found by its exact label. */
const line = (page: Page, label: string) => page.locator('article li').filter({ has: page.getByText(label, { exact: true }) });
const finalButton = (page: Page) => page.getByRole('button', { name: 'Mark final', exact: true });

/** The saved version of July that the server shows now: 0 while there is none (it is made a few seconds after the close). */
async function julySnapshotVersion(playwright: PlaywrightWorkerArgs['playwright']): Promise<number> {
  const res = await (await apiAs(playwright, DIRECTOR)).get(`/statements/balance-sheet?${JULY}`);
  expect(res.status()).toBe(200);
  const body = await res.json();
  return body.status === 'snapshot' ? Number(body.snapshotVersion) : 0;
}

for (const type of [...STATEMENTS, ...REPORTS]) {
  test(`the ${type} screen loads from the real API, in PKR, with its built-in check green`, async ({ browser }) => {
    const kind = STATEMENTS.includes(type) ? 'statements' : 'reports';
    const { page, context } = await openAs(browser, DIRECTOR, '/');
    await screenLoadsFromServer(page, `/finance/statements?type=${type}&from=${FY_START}&to=${todayPk()}`, new RegExp(`/api/v1/${kind}/${type}$`));
    await expect(page.getByText('Amounts in PKR')).toBeVisible();
    if (WITH_CHECK.includes(type)) await expect(checksOf(page)).toContainText('Every built-in check passes');
    else await expect(checksOf(page)).toHaveCount(0);
    await context.close();
  });
}

test('Finance reads the fixed demo months in PKR; comparing and the USD switch change only the view', async ({ browser }) => {
  const { page, context } = await openAs(browser, FINANCE, '/');
  await screenLoadsFromServer(page, `/finance/statements?type=income&${JUL_AUG}`, /\/api\/v1\/statements\/income$/);
  await expect(line(page, 'Total revenue')).toContainText('2,500,000.00');
  await expect(line(page, 'Net profit for the period')).toContainText('520,000.00');

  // October against September, with a real minus sign
  await page.goto('/finance/statements?type=income&from=2026-10-01&to=2026-10-31&compare=1');
  await expect(page.getByText(/Compared with/)).toBeVisible();
  await expect(line(page, 'Total revenue')).toContainText('−16.7%');
  await expect(line(page, 'Net profit for the period')).toContainText('−60.9%');

  // PKR is what opens; USD is a switch that converts at one saved rate and says which
  await page.goto(`/finance/statements?type=balance-sheet&from=${FY_START}&to=${todayPk()}`);
  await expect(page.getByText('Amounts in PKR')).toBeVisible();
  const usd = page.getByRole('switch', { name: 'Also show in USD' });
  await expect(usd).not.toBeChecked();
  await usd.click();
  await expect(page.getByText(/Amounts in USD \(converted at [\d.]+ PKR per USD/)).toBeVisible();
  await expect(checksOf(page)).toContainText('Every built-in check passes');
  await usd.click();
  await expect(page.getByText('Amounts in PKR')).toBeVisible();
  await context.close();
});

test('who may print, export and mark final: Finance neither, the Owner exports, only the Director marks final', async ({ browser, playwright }) => {
  const cases = [
    { who: FINANCE, mayExport: false, mayFinal: false, note: 'View only. The Director marks statements final.' },
    { who: OWNER, mayExport: true, mayFinal: false, note: 'View and export only. The Director marks statements final.' },
    { who: DIRECTOR, mayExport: true, mayFinal: true, note: null },
  ];
  for (const c of cases) {
    const { page, context } = await openAs(browser, c.who, '/');
    await screenLoadsFromServer(page, `/finance/statements?type=income&${JUL_AUG}`, /\/api\/v1\/statements\/income$/);
    await expect(line(page, 'Net profit for the period')).toBeVisible();
    for (const name of ['Print', 'Export']) await expect(page.getByRole('button', { name, exact: true }), `${c.who} ${name}`).toHaveCount(c.mayExport ? 1 : 0);
    await expect(finalButton(page), `${c.who} Mark final`).toHaveCount(c.mayFinal ? 1 : 0);
    if (c.note) await expect(page.getByText(c.note)).toBeVisible();
    await context.close();
  }

  // the server says the same, with "not found" (never "forbidden")
  const finance = await apiAs(playwright, FINANCE);
  const refused = await finance.get(`/statements/income/export?${JUL_AUG}`);
  expect(refused.status()).toBe(404);
  expect(await refused.json()).toMatchObject({ code: 'not_found' });
  for (const who of [FINANCE, OWNER]) {
    const api = await apiAs(playwright, who);
    expect((await api.post('/statements/income/mark-final', { from: '2026-07-01', to: '2026-08-31' })).status(), who).toBe(404);
  }
});

test('the CTO and a developer cannot open the statements: "not found", on the screen and from the server', async ({ browser, playwright }) => {
  const allowed = await openAs(browser, DIRECTOR, '/');
  await expect(menuLink(allowed.page, 'Statements').first()).toBeVisible(); // so the missing link below means something
  await allowed.context.close();

  const cto = await openAs(browser, CTO, '/');
  await expect(menuLink(cto.page, 'Home').first()).toBeVisible();
  await expect(menuLink(cto.page, 'Statements')).toHaveCount(0);
  await expectNotFound(cto.page, '/finance/statements');
  await cto.context.close();

  for (const who of [CTO, DEV]) {
    const api = await apiAs(playwright, who);
    for (const path of [`/statements/balance-sheet?${JUL_AUG}`, `/reports/trial-balance?${JUL_AUG}`, `/statements/balance-sheet/export?${JUL_AUG}`, '/statements/snapshots/2026-07']) {
      const res = await api.get(path);
      expect(res.status(), `${who} ${path}`).toBe(404);
      expect(await res.json(), `${who} ${path}`).toMatchObject({ code: 'not_found' });
    }
  }
});

// The Accounts screen it used was taken out of the Finance menu (accounts are added in the ledger now).
test.skip('an account without a statement role turns the cash flow check red until Finance gives it back', async ({ browser, playwright }) => {
  test.skip((await monthStatus(playwright, '2026-07')) === 'closed', 'July is closed in this database, so the role of an account used in it is locked.');
  const finance = await apiAs(playwright, FINANCE);
  const loans = (await accountIds(finance))['2500'];
  const cashFlow = `/finance/statements?type=cash-flow&from=${FY_START}&to=${todayPk()}`;
  try {
    const books = await openAs(browser, FINANCE, '/finance/accounts');
    await books.page.getByRole('button', { name: /^Edit the statement role of 2500 / }).click();
    const dialog = books.page.getByRole('dialog', { name: /^Statement role of 2500/ });
    await dialog.getByLabel('Statement role', { exact: true }).selectOption({ label: 'Not mapped yet' });
    await dialog.getByLabel(/^Reason for the change/).fill('Browser test: checking the warning');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(books.page, /Account 2500 .* updated/)).toBeVisible();
    await expect(books.page.getByText('Role not set')).toBeVisible();
    await expect(books.page.getByText(/1 account has no statement role yet/)).toBeVisible();

    await books.page.goto(cashFlow);
    await expect(checksOf(books.page)).toContainText('A built-in check failed');
    const warnings = books.page.getByRole('region', { name: 'Warnings' });
    await expect(warnings).toContainText(/2500 .* has movements but no statement role/);
    await expect(warnings.getByRole('link', { name: 'Set its statement role in the chart of accounts' })).toBeVisible();
    await books.context.close();

    const director = await openAs(browser, DIRECTOR, cashFlow);
    await expect(checksOf(director.page)).toContainText('A built-in check failed');
    await expect(finalButton(director.page)).toBeDisabled(); // a failing statement cannot be marked final
    await director.context.close();
  } finally {
    const restored = await finance.patch(`/accounts/${loans}`, { statementRole: 'loan', reason: 'Browser test: restored' });
    expect(restored.status(), await restored.text()).toBe(200);
  }
  const after = await openAs(browser, DIRECTOR, cashFlow);
  await expect(checksOf(after.page)).toContainText('Every built-in check passes');
  await after.context.close();
});

test('closing a month saves a snapshot the screen shows; reopening keeps it for the record', async ({ browser, playwright }) => {
  test.setTimeout(240_000); // two closes, each followed by the background job that saves the snapshot
  await ensureClosed(playwright, '2026-07');
  await expect.poll(() => julySnapshotVersion(playwright), { timeout: 90_000, intervals: [1_000, 2_000, 3_000] }).toBeGreaterThan(0);
  const first = await julySnapshotVersion(playwright);
  const sheet = `/finance/statements?type=balance-sheet&${JULY}`;

  const view = await openAs(browser, DIRECTOR, sheet);
  await expect(view.page.getByText(new RegExp(`Closed-month snapshot v${first}\\b`)).first()).toBeVisible();
  await expect(view.page.getByText('Verified', { exact: true })).toBeVisible();
  await expect(finalButton(view.page)).toBeDisabled(); // one whole closed month is already fixed
  await view.page.getByRole('button', { name: 'Saved versions' }).click();
  await expect(view.page.getByText(`Version ${first} · current`)).toBeVisible();

  // a closed month locks the chart: an account used in it keeps its role
  const finance = await apiAs(playwright, FINANCE);
  const locked = await finance.patch(`/accounts/${(await accountIds(finance))['2500']}`, { statementRole: null, reason: 'Browser test: this must be refused' });
  expect(locked.status()).toBe(409);
  expect(await locked.json()).toMatchObject({ code: 'mapping_locked' });

  const director = await apiAs(playwright, DIRECTOR);
  await stepUpApi(director, DIRECTOR);
  const reopened = await director.post('/periods/2026-07/reopen', { reason: 'Browser test: reopen July' });
  expect(reopened.status(), await reopened.text()).toBe(200);
  await view.page.goto(sheet);
  await expect(view.page.getByText('Draft', { exact: true })).toBeVisible();
  await expect(view.page.getByRole('status').filter({ hasText: /July 2026 was reopened on .* is kept for the record/ })).toBeVisible();
  await view.page.getByRole('button', { name: 'Saved versions' }).click();
  await expect(view.page.getByText(`Version ${first} · superseded`)).toBeVisible();

  await ensureClosed(playwright, '2026-07');
  await expect.poll(() => julySnapshotVersion(playwright), { timeout: 90_000, intervals: [1_000, 2_000, 3_000] }).toBeGreaterThan(first);
  const second = await julySnapshotVersion(playwright);
  await view.page.goto(sheet);
  await expect(view.page.getByText(new RegExp(`Closed-month snapshot v${second}\\b`)).first()).toBeVisible();
  await view.page.getByRole('button', { name: 'Saved versions' }).click();
  await expect(view.page.getByText(`Version ${first} · superseded`)).toBeVisible();
  await expect(view.page.getByText(`Version ${second} · current`)).toBeVisible();
  await view.context.close();
});

test('only the Director marks a statement final, and only when every month of the range is closed', async ({ browser, playwright }) => {
  await ensureClosed(playwright, '2026-07');
  await ensureClosed(playwright, '2026-08');
  const before = await (await (await apiAs(playwright, DIRECTOR)).get(`/statements/income?${JUL_AUG}`)).json();
  test.skip(before.status !== 'draft', 'July and August are already marked final in this database.');

  // September is open: the server refuses and the screen shows its words
  const view = await openAs(browser, DIRECTOR, '/finance/statements?type=income&from=2026-08-01&to=2026-09-30');
  await expect(finalButton(view.page)).toBeEnabled();
  await finalButton(view.page).click();
  await expect(view.page.getByRole('alert').filter({ hasText: 'Every month of the range must be closed' })).toContainText('Not closed: September 2026');

  await view.page.goto(`/finance/statements?type=income&${JUL_AUG}`);
  await expect(line(view.page, 'Net profit for the period')).toContainText('520,000.00');
  await expect(finalButton(view.page)).toBeEnabled();
  await finalButton(view.page).click();
  await expect(toast(view.page, 'Income statement marked final')).toBeVisible();
  await expect(view.page.getByText(/Final · (Bilal Ahmed|ACV-0003)/)).toBeVisible();
  await expect(view.page.getByText('Verified', { exact: true })).toBeVisible();
  await expect(finalButton(view.page)).toBeDisabled();

  // each statement is marked on its own: the cash flow of the same range is still a draft
  await view.page.goto(`/finance/statements?type=cash-flow&${JUL_AUG}`);
  await expect(view.page.getByText('Draft', { exact: true })).toBeVisible();
  await view.context.close();
});

test('an export asks to confirm again, and the CSV starts with the watermark', async ({ browser, playwright }) => {
  test.setTimeout(120_000); // a fresh authenticator code for "confirm again"
  // without "confirm again" the server refuses, whatever the screen does
  const owner = await apiAs(playwright, OWNER);
  const unconfirmed = await owner.get(`/statements/income/export?${JUL_AUG}`);
  expect(unconfirmed.status()).toBe(403);
  expect(await unconfirmed.json()).toMatchObject({ code: 'step_up_required' });

  const { page, context } = await openAs(browser, DIRECTOR, `/finance/statements?type=income&${JUL_AUG}`);
  await expect(line(page, 'Net profit for the period')).toBeVisible();
  const { download, lines, text } = await exportCsv(page, DIRECTOR, 'Income statement');
  expect(download.suggestedFilename()).toBe('statements-income-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.csv');
  expect(watermarkOf(lines)).toMatch(/^HIGHLY CONFIDENTIAL, exported by ACV-0003 on .+ \(Pakistan time\)$/);
  expect(lines[1]).toBe('Income statement,2026-07-01 to 2026-08-31,PKR'); // PKR unless the person asked for USD
  expect(text).toMatch(/^Net profit for the period,[^,\r\n]*,520000\.00\r?$/m);
  expect(text).not.toContain('USD');
  await expect(toast(page, 'Income statement exported')).toContainText('The export is logged.');
  await context.close();
});
