import { expect, test, type Page, type PlaywrightWorkerArgs } from '@playwright/test';
import { apiAs, openAs, PASSWORD, type ApiClient } from './auth-helpers';
import {
  CTO, DEV, DIRECTOR, FINANCE, OWNER, confirmAgain, expectNotFound, exportCsv, makeEntry, menuLink, toast, todayPk, watermarkOf,
} from './cycle3-helpers';
import { screenLoadsFromServer, stepUpApi } from './live-screen';

/**
 * Module 12 (audit log, settings, notices, backups and the home screens) against the real server, logged in for real. The
 * notices live in Module 14's notification core (m12-live.spec.ts tests the core itself); Module 12 adds its own notices,
 * the bell's server count and the daily summary to it. The database holds the demo books, the demo notices and the made-up
 * backup rows (seed-demo-books.ts). Modules 13 to 15 are switched on too (playwright.config.ts). A real backup needs a
 * folder (E2E_BACKUP_DIR); without it backups are switched off and that one test is skipped. Settings and preferences a
 * test changes are put back.
 */

type Playwright = PlaywrightWorkerArgs['playwright'];

interface Notice {
  id: string;
  title: string;
  body: string | null;
  read: boolean;
}

/** Email choices as the server keeps them. A PATCH sends both fields and replaces the whole list of switches. */
interface Prefs {
  email: Record<string, boolean>;
  dailySummary: boolean;
}

/** A person's newest notices (the latest 100), from the API (a poll: the server does not count it as activity). */
async function noticesOf(api: ApiClient): Promise<Notice[]> {
  const res = await api.get('/notifications');
  expect(res.status()).toBe(200);
  return (await res.json()) as Notice[];
}

const bell = (page: Page, unread?: number) => page.getByRole('button', { name: unread === undefined ? /^Notifications, \d+ unread$/ : `Notifications, ${unread} unread` });

/** The number box of a settings row, found by the row's label. */
const settingBox = (page: Page, label: string) =>
  page.locator('label', { hasText: new RegExp(`^${label}$`) }).locator('xpath=../..').locator('input[type="number"]');

/** Saves the open settings section: the button, then the reason the server keeps. */
async function saveSection(page: Page, section: string, reason: string) {
  await page.getByRole('button', { name: 'Save changes' }).click();
  const dialog = page.getByRole('dialog', { name: `Save ${section}` });
  await dialog.getByRole('textbox').fill(reason);
  await dialog.getByRole('button', { name: 'Save change', exact: true }).click();
}

async function alertRules(playwright: Playwright) {
  const res = await (await apiAs(playwright, DIRECTOR)).get('/settings/alert-rules');
  expect(res.status()).toBe(200);
  return (await res.json()) as { version: string | null; values: { largeExportRows: number; salaryViewsPerHour: number } };
}

/* ---------------- Notices ---------------- */

test('what needs the Director shows in the bell without any amount, and opening it goes to Approvals', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  const entry = await makeEntry(playwright, { description: `E2E bell ${Date.now()}`, amount: '10000', submit: true });
  const director = await apiAs(playwright, DIRECTOR);
  const title = `Journal entry ${entry.number} needs your approval`;
  try {
    await expect.poll(async () => (await noticesOf(director)).some((n) => n.title === title), { timeout: 60_000, intervals: [1_000, 2_000], message: title }).toBe(true);
    const notice = (await noticesOf(director)).find((n) => n.title === title)!;
    expect(notice.body).toBe('Prepared by Sana Malik.');
    expect(`${notice.title} ${notice.body}`).not.toMatch(/10,?000/); // no amount in a notice
    expect((await noticesOf(await apiAs(playwright, FINANCE))).some((n) => n.title === title)).toBe(false); // never the maker

    const { page, context } = await openAs(browser, DIRECTOR, '/');
    await bell(page).click();
    await page.getByRole('link', { name: new RegExp(title) }).click();
    await expect(page).toHaveURL(/\/approvals/);
    await expect.poll(async () => (await noticesOf(director)).find((n) => n.id === notice.id)?.read).toBe(true);
    await context.close();
  } finally {
    const rejected = await director.post(`/journal-entries/${entry.id}/reject`, { reason: 'Browser test: only the notice was needed' });
    expect(rejected.status(), await rejected.text()).toBe(200);
  }
});

test('"Mark all read" clears the notices, also after a reload', async ({ browser, playwright }) => {
  const director = await apiAs(playwright, DIRECTOR);
  const waiting = (await noticesOf(director)).filter((n) => !n.read).map((n) => n.id);
  expect(waiting.length, 'the demo notices leave the Director something unread').toBeGreaterThan(0);

  const { page, context } = await openAs(browser, DIRECTOR, '/notifications');
  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(toast(page, 'All marked as read')).toBeVisible();
  await page.reload();
  const after = await noticesOf(director);
  for (const id of waiting) expect(after.find((n) => n.id === id)?.read, id).toBe(true);
  // the bell shows the server's number (a new notice may arrive meanwhile, for example a sign-in alert at night)
  await expect(async () => {
    const { count } = await (await director.get('/notifications/unread-count')).json();
    await page.reload();
    await expect(bell(page, count)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await context.close();
});

test('approval and security emails are locked on; another switch can be turned off and stays off', async ({ browser, playwright }) => {
  const director = await apiAs(playwright, DIRECTOR);
  const readPrefs = async () => (await (await director.get('/notifications/prefs')).json()) as Prefs;
  const original = await readPrefs();
  const refused = await director.patch('/notifications/prefs', { email: { ...original.email, security_alert: false }, dailySummary: original.dailySummary });
  expect(refused.status()).toBe(400);
  expect(await refused.json()).toMatchObject({ code: 'essential_notification' });
  expect(await readPrefs()).toEqual(original); // nothing was saved

  const { page, context } = await openAs(browser, DIRECTOR, '/notifications');
  try {
    for (const type of ['approval_waiting', 'security_alert']) {
      await expect(page.locator(`#pref-${type}`), type).toBeDisabled();
      await expect(page.locator(`#pref-${type}`), type).toBeChecked();
    }
    const assigned = page.locator('#pref-task_assigned');
    await expect(assigned).toBeChecked();
    await assigned.click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(page, 'Email preferences saved')).toBeVisible();
    await page.reload();
    await expect(assigned).not.toBeChecked();
  } finally {
    expect((await director.patch('/notifications/prefs', original)).status()).toBe(200); // the whole choice, as it was
    await context.close();
  }
});

/* ---------------- The audit log ---------------- */

test('the Director sees whether the audit log is intact, and searches it by person and date', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  await makeEntry(playwright, { description: `E2E audit search ${Date.now()}`, amount: '100', submit: false }); // something Finance did today
  const director = await apiAs(playwright, DIRECTOR);
  const integrity = async () => (await (await director.get('/audit/integrity')).json()).status as string;
  // The server checks the chain at 01:45 Pakistan time, and at once when it starts later in the day. A run started between
  // midnight and 01:45 has not checked yet: then the card must say so.
  await expect
    .poll(integrity, { timeout: 45_000, intervals: [2_000] })
    .not.toBe('never_checked')
    .catch(() => undefined);
  const status = await integrity();
  expect(status).not.toBe('broken');

  const { page, context } = await openAs(browser, DIRECTOR, '/');
  await screenLoadsFromServer(page, '/audit', /\/api\/v1\/audit$/);
  await expect(page.getByRole('heading', { name: 'Audit log', level: 1 })).toBeVisible();
  await expect(page.getByText(status === 'ok' ? 'Hash chain verified' : 'Never checked', { exact: true })).toBeVisible();
  await expect(page.getByText('Nobody can edit or delete this log. The app can only add rows.')).toBeVisible();

  const today = todayPk();
  const found = page.waitForResponse((r) => {
    const url = new URL(r.url());
    const q = url.searchParams;
    return url.pathname.endsWith('/api/v1/audit') && q.get('empId') === FINANCE && q.get('module') === 'Ledger' && q.get('from') === today && q.get('to') === today;
  });
  await page.locator('select').filter({ has: page.locator('option', { hasText: /^Anyone$/ }) }).selectOption(FINANCE);
  await page.getByRole('combobox', { name: 'Module' }).selectOption('Ledger');
  await page.getByLabel('From date').fill(today);
  await page.getByLabel('To date').fill(today);
  const res = await found;
  expect(res.status()).toBe(200);
  const rows: Array<{ empId: string; module: string }> = (await res.json()).items;
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((r) => r.empId === FINANCE && r.module === 'Ledger')).toBe(true);
  await expect(page.getByText(/Showing [\d,]+ of [\d,]+ matching rows/)).toBeVisible();
  await context.close();
});

test('the audit export asks the CEO / Founder / Owner to confirm again, and the CSV starts with the watermark', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  const unconfirmed = await (await apiAs(playwright, OWNER)).get('/audit/export');
  expect(unconfirmed.status()).toBe(403);
  expect(await unconfirmed.json()).toMatchObject({ code: 'step_up_required' });

  const { page, context } = await openAs(browser, OWNER, '/');
  await screenLoadsFromServer(page, '/audit', /\/api\/v1\/audit$/);
  const { download, lines, text } = await exportCsv(page, OWNER, 'audit log');
  expect(download.suggestedFilename()).toBe('audit-all-all-HIGHLY-CONFIDENTIAL.csv');
  expect(watermarkOf(lines)).toMatch(/^HIGHLY CONFIDENTIAL, exported by ACV-0001 on .+ \(Pakistan time\)$/);
  expect(lines[1]).toBe('seq,at,emp_id,module,action,raw_action,outcome,record_type,record_id,summary,reason,changes,hash,prev_hash');
  expect(text).not.toContain(PASSWORD);
  await expect(toast(page, 'audit log exported')).toContainText('The export is logged.');
  await context.close();
});

test('Finance and the CTO cannot open the audit log; the CTO may only see whether it is intact', async ({ browser, playwright }) => {
  for (const who of [FINANCE, CTO]) {
    const { page, context } = await openAs(browser, who, '/');
    await expect(menuLink(page, 'Home').first()).toBeVisible();
    await expect(menuLink(page, 'Audit log'), who).toHaveCount(0);
    await expectNotFound(page, '/audit');
    await context.close();
  }

  // the audit log is not a finance screen: the server answers "forbidden" here
  for (const who of [FINANCE, CTO, DEV]) {
    const api = await apiAs(playwright, who);
    for (const path of ['/audit', '/audit/export']) {
      const res = await api.get(path);
      expect(res.status(), `${who} ${path}`).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'forbidden', message: 'You do not have access to this' });
    }
  }
  expect((await (await apiAs(playwright, FINANCE)).get('/backups/status')).status()).toBe(403);
  const cto = await (await apiAs(playwright, CTO)).get('/audit/integrity');
  expect(cto.status()).toBe(200);
  expect(['ok', 'never_checked']).toContain((await cto.json()).status);
});

/* ---------------- Settings ---------------- */

test('a changed setting keeps its reason; a window with older values is told that someone saved first', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  const start = (await alertRules(playwright)).values;
  const raised = start.largeExportRows + 100;
  const reason = `Browser test: raise the export limit ${Date.now()}`;
  const path = '/settings?section=alert-rules';
  const first = await openAs(browser, DIRECTOR, path);
  const second = await openAs(browser, DIRECTOR, path);
  try {
    for (const view of [first, second]) await expect(settingBox(view.page, 'Large download')).toHaveValue(String(start.largeExportRows));

    await settingBox(first.page, 'Large download').fill(String(raised));
    await saveSection(first.page, 'alert rules', reason);
    await confirmAgain(first.page, DIRECTOR); // the alert rules are starred
    await expect(toast(first.page, 'Alert rules saved')).toBeVisible();
    const history = first.page.getByRole('region', { name: 'Recent changes' });
    await expect(history).toContainText(reason);
    await expect(history).toContainText(String(raised));

    // the second window still holds the old version
    await settingBox(second.page, 'Many salary records opened').fill(String(start.salaryViewsPerHour + 1));
    await saveSection(second.page, 'alert rules', 'Browser test: from the older window');
    await confirmAgain(second.page, DIRECTOR); // each window is its own session
    await expect(toast(second.page, 'Someone else changed this setting')).toBeVisible();
    await expect(settingBox(second.page, 'Large download')).toHaveValue(String(raised));
    await expect(settingBox(second.page, 'Many salary records opened')).toHaveValue(String(start.salaryViewsPerHour));
    expect((await alertRules(playwright)).values).toMatchObject({ largeExportRows: raised, salaryViewsPerHour: start.salaryViewsPerHour });

    const director = await apiAs(playwright, DIRECTOR);
    const audit = await (await director.get('/audit?rawAction=settings.alert_rules.changed')).json();
    expect(audit.items.some((r: { reason?: string }) => r.reason === reason)).toBe(true);
  } finally {
    const now = await alertRules(playwright);
    if (now.values.largeExportRows !== start.largeExportRows) {
      const director = await apiAs(playwright, DIRECTOR);
      await stepUpApi(director, DIRECTOR);
      const restored = await director.patch('/settings/alert-rules', { value: { largeExportRows: start.largeExportRows }, reason: 'Browser test: restored', version: now.version });
      expect(restored.status(), await restored.text()).toBe(200);
    }
    await first.context.close();
    await second.context.close();
  }
});

test('retention keeps the plan minimums; the Owner only views; the CTO does not see the finance sections', async ({ browser, playwright }) => {
  const director = await openAs(browser, DIRECTOR, '/settings?section=retention');
  await expect(director.page.getByText('No automatic deletion yet', { exact: false })).toBeVisible();
  await director.page.getByRole('spinbutton', { name: 'Finance records (years)' }).fill('5');
  await expect(director.page.getByText("The plan's minimum is 10 years.")).toBeVisible();
  await expect(director.page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await director.page.getByRole('button', { name: 'Reset' }).click();
  await director.context.close();
  // the server refuses a shorter time too
  const api = await apiAs(playwright, DIRECTOR);
  const current = await (await api.get('/settings/retention')).json();
  const short = await api.patch('/settings/retention', { value: { financeYears: 5 }, reason: 'Browser test: below the minimum', version: current.version });
  expect(short.status()).toBe(400);
  expect(await short.text()).toContain('below_policy_floor');

  const owner = await openAs(browser, OWNER, '/settings?section=company');
  await expect(owner.page.getByText('View only. The Director changes settings.')).toBeVisible();
  await expect(owner.page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await owner.context.close();
  const ownerChange = await (await apiAs(playwright, OWNER)).patch('/settings/alert-rules', { value: { largeExportRows: 10 }, reason: 'Browser test: the owner tries', version: null });
  expect(ownerChange.status()).toBe(403);

  const cto = await openAs(browser, CTO, '/settings?section=alert-rules');
  const sections = cto.page.getByRole('navigation', { name: 'Settings sections' });
  await expect(sections.getByRole('button', { name: 'Alert rules' })).toBeVisible();
  for (const hidden of ['Approval rules', 'Finance year', 'Chart of accounts', 'Tax slabs']) await expect(sections.getByRole('button', { name: hidden }), hidden).toHaveCount(0);
  await cto.context.close();
  const hidden = await (await apiAs(playwright, CTO)).get('/settings/approval-limits');
  expect(hidden.status()).toBe(404);
  expect(await hidden.json()).toMatchObject({ code: 'not_found' });
});

/* ---------------- Backups ---------------- */

async function backupStatus(playwright: Playwright) {
  const res = await (await apiAs(playwright, DIRECTOR)).get('/backups/status');
  expect(res.status()).toBe(200);
  return (await res.json()) as { configured: boolean; running: boolean; recent: Array<{ id: string; ok: boolean; status?: string; trigger?: string }> };
}

test('the backups panel says what is set up; the Director runs backups, the Owner only views', async ({ browser, playwright }) => {
  const status = await backupStatus(playwright);
  expect(status.configured).toBe(!!process.env.E2E_BACKUP_DIR); // off unless a folder was passed in

  const director = await openAs(browser, DIRECTOR, '/');
  await screenLoadsFromServer(director.page, '/settings?section=backups', /\/api\/v1\/backups\/status$/);
  await expect(director.page.getByText(status.configured ? 'Not off-site: the copies are stored on this server' : 'Backups are not set up on this server')).toBeVisible();
  await expect(director.page.getByText(/Demo data: a made-up result/)).toBeVisible();
  if (!status.configured) await expect(director.page.getByRole('button', { name: 'Back up now' })).toBeDisabled();
  await director.context.close();

  const owner = await openAs(browser, OWNER, '/settings?section=backups');
  await expect(owner.page.getByText('View only. The Director and the CTO run backups and record restore tests.')).toBeVisible();
  await expect(owner.page.getByRole('button', { name: 'Back up now' })).toHaveCount(0);
  await expect(owner.page.getByRole('button', { name: 'Record a restore test' })).toHaveCount(0);
  await owner.context.close();
  expect((await (await apiAs(playwright, OWNER)).post('/backups/run')).status()).toBe(403);
});

test('a backup started by hand finishes and is listed', async ({ browser, playwright }) => {
  test.skip(!process.env.E2E_BACKUP_DIR, 'Backups are off: pass E2E_BACKUP_DIR (and pg_dump) to run this test.');
  test.setTimeout(420_000);
  // the nightly copy of today may still be catching up when the server has just started
  await expect.poll(async () => (await backupStatus(playwright)).running, { timeout: 180_000, intervals: [3_000] }).toBe(false);

  const { page, context } = await openAs(browser, DIRECTOR, '/settings?section=backups');
  const accepted = page.waitForResponse((r) => r.url().endsWith('/api/v1/backups/run') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Back up now' }).click();
  const answer = await accepted;
  expect(answer.status(), await answer.text()).toBe(202);
  const { runId } = await answer.json();
  await expect(toast(page, 'Backup finished')).toBeVisible({ timeout: 180_000 });
  await expect(page.getByText('Started by hand').first()).toBeVisible();
  const run = (await backupStatus(playwright)).recent.find((r) => r.id === runId);
  expect(run).toMatchObject({ ok: true, trigger: 'manual' });
  await context.close();
});

/* ---------------- Home ---------------- */

/** What each person's home screen shows and, just as much, what it does not. */
const HOMES = [
  {
    role: 'the CEO / Founder / Owner (view only)',
    who: OWNER,
    cards: ['Waiting for the Director', 'Revenue vs expenses', 'Security alerts', 'Backups'],
    words: ['Cash in bank', 'View only. You see every approval; the Director makes the decision.'],
    hidden: ['Waiting for you', 'My tasks'],
    finance: true,
  },
  {
    role: 'the Director',
    who: DIRECTOR,
    cards: ['Waiting for you', 'Revenue vs expenses', 'Payroll', 'Sales pipeline', 'Billing'],
    // Modules 13 and 15 are switched on here, so these two cards are the modules' own widgets, with their own figures
    words: ['Cash in bank', 'Collected this month', 'Lost this month'],
    hidden: ['Waiting for the Director'],
    finance: true,
  },
  { role: 'the CTO', who: CTO, cards: ['Team workload', 'Security alerts', 'Backups'], words: [], hidden: ['Revenue vs expenses', 'Payroll', 'Waiting for the Director'], finance: false },
  {
    role: 'a developer',
    who: DEV,
    cards: ['My tasks', 'My leave', 'My performance'],
    words: [],
    hidden: ['Revenue vs expenses', 'Payroll', 'Waiting for you', 'Waiting for the Director', 'Security alerts', 'Backups', 'Team workload'],
    finance: false,
  },
];

for (const home of HOMES) {
  test(`the home screen of ${home.role} shows that role's cards and no others`, async ({ browser }) => {
    const { page, context } = await openAs(browser, home.who, '/notifications');
    await screenLoadsFromServer(page, '/', /\/api\/v1\/dashboard\/home$/);
    const main = page.locator('main');
    for (const card of home.cards) await expect(main.getByRole('heading', { name: card, exact: true }), card).toBeVisible();
    for (const words of home.words) await expect(main.getByText(words, { exact: true }).first(), words).toBeVisible();
    for (const card of home.hidden) await expect(main.getByRole('heading', { name: card, exact: true }), card).toHaveCount(0);
    // a card of a module that is switched on is never the note that stands in for it
    await expect(main.getByText(/Available when Module (13|14|15) is switched on/)).toHaveCount(0);
    if (!home.finance) await expect(main.getByText('Cash in bank', { exact: true })).toHaveCount(0);
    if (home.who === OWNER) {
      // the Owner decides nothing here and does not check in
      await expect(main.getByRole('button', { name: /approve/i })).toHaveCount(0);
      await expect(main.getByRole('button', { name: /^Check (in|out)/ })).toHaveCount(0);
    }
    await context.close();
  });
}
