import { expect, test, type Browser, type Locator, type Page, type Response } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';
import {
  CTO, DEV, DIRECTOR, FINANCE, OWNER, expectNotFound, exportCsv, makeEntry, makePostedEntry, menuLink, paisa, pkr, toast, todayPk, total, watermarkOf,
} from './cycle3-helpers';
import { screenLoadsFromServer } from './live-screen';

/**
 * Module 11 (the ledger spreadsheet and the graphs) against the real server, logged in for real. The graphs read the demo
 * books (seed-demo-books.ts); every entry these tests edit or correct they make themselves, dated today, so September and
 * October (used by the Module 7 to 9 tests) never move.
 */

/* ---------------- The spreadsheet on the screen ---------------- */

interface SheetRow {
  id: string;
  entryId: string;
  entryNumber: string;
  accountCode: string;
  description: string;
  status: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
}

/** Opens the spreadsheet in a window wide enough for every column (the grid only draws the columns that fit). */
async function openSheet(browser: Browser, who: string) {
  const opened = await openAs(browser, who, '/');
  await opened.page.setViewportSize({ width: 2800, height: 1200 });
  const responses = await screenLoadsFromServer(opened.page, '/finance/sheet', /\/api\/v1\/ledger\/rows$/);
  const rows: Response = responses.find((r) => new URL(r.url()).pathname.endsWith('/api/v1/ledger/rows'))!;
  return { ...opened, loaded: (await rows.json()) as { items: SheetRow[]; total: number; totals: { lines: number; debit: string; credit: string } } };
}

/** A toolbar box, found by one of the choices only it has. */
const selectWith = (page: Page, option: string) => page.locator('select').filter({ has: page.locator(`option[value="${option}"]`) });
const statusBox = (page: Page) => selectWith(page, 'in_books');
const periodBox = (page: Page) => selectWith(page, 'this_finance_year');
const groupBox = (page: Page) => selectWith(page, 'expense');
const viewBox = (page: Page) => selectWith(page, 'builtin:all-in-books');
const search = (page: Page) => page.getByRole('textbox', { name: 'Search every column' });
const cellOf = (page: Page, row: SheetRow, column: string) => page.locator(`.ag-row[row-id="${row.id}"] .ag-cell[col-id="${column}"]`);
const editor = (page: Page) => page.locator('.ag-cell-inline-editing input, .ag-popup-editor input');

async function typeIntoCell(page: Page, cell: Locator, value: string) {
  await cell.dblclick();
  await editor(page).first().fill(value);
  await editor(page).first().press('Enter');
}

/** Today's lines of one description, as the server gives them to Finance. */
async function todaysRows(playwright: Parameters<typeof apiAs>[0], status: string, description: string): Promise<SheetRow[]> {
  const finance = await apiAs(playwright, FINANCE);
  const res = await finance.get(`/ledger/rows?from=${todayPk()}&to=${todayPk()}&status=${status}&q=${encodeURIComponent(description)}`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).items;
}

/* ---------------- The graphs ---------------- */

interface Drill {
  count: number;
  truncated: boolean;
  total: { pkr: string; display: string };
  items: Array<{ amount: string }>;
}

const drillAnswer = (page: Page) =>
  page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/api/v1/insights/drill') && r.request().method() === 'GET', { timeout: 45_000 });

/** The lines behind a bar add up to the bar: in the server's answer and, when they fit on one page, on the screen. */
async function expectLinesAddUp(sheet: Locator, answer: Response) {
  expect(answer.status()).toBe(200);
  const drill: Drill = await answer.json();
  expect(drill.count).toBeGreaterThan(0);
  expect(drill.truncated).toBe(false);
  expect(total(drill.items.map((i) => i.amount))).toBe(paisa(drill.total.pkr));
  await expect(sheet).toContainText(`total ${pkr(drill.total.pkr)}`);
  if (drill.items.length <= 12) {
    const amounts = sheet.getByRole('table').locator('tbody tr td:last-child');
    await expect(amounts).toHaveCount(drill.items.length);
    expect(total(await amounts.allInnerTexts())).toBe(paisa(drill.total.pkr));
  }
}

test('Finance sees the ledger as rows with a totals bar, with Import and without Export', async ({ browser }) => {
  const { page, context, loaded } = await openSheet(browser, FINANCE);
  await expect(page.getByRole('heading', { name: 'Spreadsheet', level: 1 })).toBeVisible();
  expect(loaded.totals.lines).toBeGreaterThan(0);
  expect(loaded.totals.debit).toBe(loaded.totals.credit); // every entry in the books balances
  await expect(page.getByText(/^Debit Σ/)).toContainText(pkr(loaded.totals.debit));
  await expect(page.getByText(/^Credit Σ/)).toContainText(pkr(loaded.totals.credit));
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0);
  await context.close();
});

test('a cell of a draft is edited in place; on a two-line entry the other side follows', async ({ browser, playwright }) => {
  const description = `E2E sheet draft ${Date.now()}`;
  const entry = await makeEntry(playwright, { description, amount: '10000', submit: false });
  const rows = await todaysRows(playwright, 'draft', description);
  const expense = rows.find((r) => r.accountCode === '5200')!;
  const bank = rows.find((r) => r.accountCode === '1100')!;

  const { page, context } = await openSheet(browser, FINANCE);
  await statusBox(page).selectOption('draft');
  await search(page).fill(description);
  await expect(cellOf(page, expense, 'debit')).toContainText('10,000.00');

  await cellOf(page, bank, 'debit').dblclick(); // the empty side of a line is never editable
  await expect(editor(page)).toHaveCount(0);

  await typeIntoCell(page, cellOf(page, expense, 'debit'), '12000');
  await expect(toast(page, `${entry.number} updated`)).toBeVisible();
  const saved = await (await (await apiAs(playwright, FINANCE)).get(`/journal-entries/${entry.id}`)).json();
  expect(saved.status).toBe('draft'); // nothing is submitted by an edit
  expect(saved.lines.map((l: { debit: string; credit: string }) => `${l.debit}/${l.credit}`).sort()).toEqual(['0.00/12000.00', '12000.00/0.00']);
  await context.close();
});

test('editing a posted cell makes a reversal and a corrected copy, and the copy cannot post before the reversal', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  const description = `E2E sheet posted ${Date.now()}`;
  const original = await makePostedEntry(playwright, description, '20000');
  const expense = (await todaysRows(playwright, 'in_books', description)).find((r) => r.accountCode === '5200' && r.entryId === original.id)!;

  const sheet = await openSheet(browser, FINANCE);
  const { page } = sheet;
  await search(page).fill(description);
  await typeIntoCell(page, cellOf(page, expense, 'debit'), '18000');

  const dialog = page.getByRole('dialog', { name: `${original.number} is posted` });
  await expect(dialog).toContainText('Posted entries are never changed.');
  await expect(dialog).toContainText('A reversing entry');
  await expect(dialog).toContainText('A corrected copy');
  await dialog.getByLabel('Reason (optional)').fill('Browser test: the amount was 18,000');
  await dialog.getByRole('checkbox', { name: 'Submit both for approval now' }).click();
  const answered = page.waitForResponse((r) => r.url().endsWith(`/journal-entries/${original.id}/correction`) && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Create correcting drafts' }).click();
  const answer = await answered;
  expect(answer.status()).toBe(201);
  const { reversal, corrected } = (await answer.json()) as { reversal: { id: string; number: string }; corrected: { id: string; number: string } };
  const created = toast(page, 'Correcting drafts created');
  await expect(created).toContainText(reversal.number);
  await expect(created).toContainText(corrected.number);
  await expect(created).toContainText('Both are waiting for the Director.');
  await sheet.context.close();

  // the order rule: approving only the copy would count the entry twice
  const director = await apiAs(playwright, DIRECTOR);
  const tooEarly = await director.post(`/journal-entries/${corrected.id}/approve`);
  expect(tooEarly.status()).toBe(409);
  expect(await tooEarly.json()).toMatchObject({ code: 'correction_needs_reversal' });

  const approver = await openAs(browser, DIRECTOR, `/finance/ledger/${corrected.id}`);
  const approve = approver.page.getByRole('button', { name: 'Approve and post' });
  await expect(approver.page.getByText(corrected.number).first()).toBeVisible();
  await expect(approve).toHaveCount(0);
  for (const next of [reversal, corrected]) {
    await approver.page.goto(`/finance/ledger/${next.id}`);
    await approve.click(); // 20,000 and 18,000 are below the "confirm again" amount
    await expect(toast(approver.page, `${next.number} posted`)).toBeVisible();
  }
  await approver.context.close();

  const after = await openSheet(browser, FINANCE);
  await search(after.page).fill(description);
  await expect(cellOf(after.page, expense, 'status')).toContainText('Reversed');
  await after.context.close();
});

test('a CSV import lists every problem first and saves only the good entries, as drafts', async ({ browser, playwright }) => {
  const day = todayPk();
  const csv = [
    'ref,date,account,description,debit,credit,project',
    `A1,${day},5300,Internet top-up,15000.00,,`,
    `A1,${day},1100,Internet top-up,,15000.00,`,
    `A2,${day},5200,Ads for the portal launch,42000.00,,DEMO-WEB`,
    `A2,${day},2100,Ads for the portal launch,,40000.00,DEMO-WEB`,
    `A3,${day},5999,Team dinner,8000.00,,`,
    `A3,${day},1100,Team dinner,,8000.00,`,
    `A4,${day},5200,Printer paper,"1,250.00",,`,
    `A4,${day},1100,Printer paper,,1250.00,`,
    `A5,${day},5300,Internet top-up,15000.00,,`,
    `A5,${day},1100,Internet top-up,,15000.00,`,
  ].join('\r\n');

  const { page, context } = await openSheet(browser, FINANCE);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import entries' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'sample-import.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(dialog).toContainText('10 rows · 4 good rows in 2 of 5 entries · 6 rows need fixing');
  const preview = dialog.getByRole('table'); // 8 rows a page
  await expect(preview.getByText('Ready', { exact: true })).toHaveCount(4);
  await expect(preview).toContainText('Entry A2: debits 42,000.00 do not equal credits 40,000.00');
  await expect(preview).toContainText('Unknown account 5999');
  await expect(preview).toContainText('Another line of this entry has an error');
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(preview).toContainText('Same as entry A1 in this file (rows 2 to 3)');

  await dialog.getByRole('button', { name: 'Save 4 good rows as drafts' }).click();
  await expect(toast(page, '2 draft entries created')).toBeVisible();
  await expect(toast(page, '3 entries were not saved')).toBeVisible();

  const drafts = async (description: string) => (await todaysRows(playwright, 'draft', description)).length;
  expect(await drafts('Internet top-up')).toBe(2);
  expect(await drafts('Printer paper')).toBe(2);
  expect(await drafts('Team dinner')).toBe(0);
  expect(await drafts('Ads for the portal launch')).toBe(0);

  // an Excel file is refused by what is inside it, with a plain sentence
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'book.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]),
  });
  const refused = dialog.getByRole('alert');
  await expect(refused).toContainText("book.xlsx can't be imported");
  await expect(refused).toContainText('This looks like an Excel file. Save it as CSV (UTF-8) first');
  await context.close();
});

test('a shared saved view can be used by the Director, and only its owner can change it', async ({ browser, playwright }) => {
  const name = `E2E expenses ${Date.now()}`;
  const finance = await openSheet(browser, FINANCE);
  await periodBox(finance.page).selectOption('last_month');
  await groupBox(finance.page).selectOption('expense');
  await finance.page.getByRole('button', { name: 'Save view' }).click();
  const dialog = finance.page.getByRole('dialog', { name: 'Save this view' });
  await dialog.locator('#view-name').fill(name);
  await dialog.getByRole('switch', { name: 'Share with finance and management' }).click();
  const stored = finance.page.waitForResponse((r) => r.url().endsWith('/api/v1/sheet/views') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Save view' }).click();
  const { id } = (await (await stored).json()) as { id: string };
  await expect(toast(finance.page, `View “${name}” saved`)).toBeVisible();
  await expect(finance.page.getByRole('button', { name: 'Delete view' })).toBeVisible(); // its owner
  await finance.context.close();

  try {
    const director = await openSheet(browser, DIRECTOR);
    await viewBox(director.page).selectOption({ label: `${name} (shared by ${FINANCE})` });
    await expect(periodBox(director.page)).toHaveValue('last_month');
    await expect(groupBox(director.page)).toHaveValue('expense');
    await expect(director.page.getByRole('button', { name: 'Rename or share view' })).toHaveCount(0);
    await expect(director.page.getByRole('button', { name: 'Delete view' })).toHaveCount(0);
    await director.context.close();
    const change = await (await apiAs(playwright, DIRECTOR)).patch(`/sheet/views/${id}`, { name: 'Taken over' });
    expect(change.status()).toBe(403);
    expect(await change.json()).toMatchObject({ code: 'not_owner' });
  } finally {
    expect((await (await apiAs(playwright, FINANCE)).delete(`/sheet/views/${id}`)).status()).toBe(204);
  }
});

test('the Director sees five cards and six graphs, and a bar opens the lines that add up to it', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  const { page, context } = await openAs(browser, DIRECTOR, '/');
  await screenLoadsFromServer(page, '/finance/insights', /\/api\/v1\/insights\/kpis$/);
  await page.getByRole('combobox', { name: 'Date range' }).selectOption('fy');
  for (const card of ['Cash in bank', 'Revenue this month', 'Expenses this month', 'Profit this month', 'Unpaid invoices']) {
    await expect(page.getByText(card, { exact: true }).first(), card).toBeVisible();
  }
  const graphs = ['Revenue and expenses by month', 'Net profit by month', 'Cash and bank at each month end', 'Expenses by category', 'Unpaid invoices by age', 'Profit by project'];
  for (const graph of graphs) await expect(page.getByRole('img', { name: graph, exact: true }).locator('canvas').first(), graph).toBeVisible();

  // a graph is drawn on a canvas, so the bar is clicked where it is: the two project bars fill the upper and lower half,
  // and the top one is the most profitable project
  const chart = page.getByRole('img', { name: 'Profit by project', exact: true });
  const behind = page.getByRole('dialog').filter({ hasText: 'revenue and direct costs' });
  const answer = drillAnswer(page);
  answer.catch(() => undefined); // reported by the await below
  await chart.scrollIntoViewIfNeeded();
  await expect
    .poll(
      async () => {
        for (const height of [0.25, 0.22, 0.28, 0.19, 0.31]) {
          if (await behind.isVisible()) return true;
          const box = (await chart.boundingBox())!;
          await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * height);
          await behind.waitFor({ state: 'visible', timeout: 1_000 }).catch(() => undefined);
        }
        return behind.isVisible();
      },
      { timeout: 30_000, message: 'the lines behind the top bar of "Profit by project"' },
    )
    .toBe(true);
  await expectLinesAddUp(behind, await answer);
  await page.keyboard.press('Escape');
  await expect(behind).toBeHidden();

  // the lines with no project open the same way, from the sentence under the graph
  const untagged = drillAnswer(page);
  await page.getByRole('button', { name: /^Not tagged to a project:/ }).click();
  await expectLinesAddUp(page.getByRole('dialog', { name: 'Not tagged to a project' }), await untagged);
  await page.keyboard.press('Escape');

  // USD is only a display choice, at one saved rate; PKR is what opens
  await expect(page.getByRole('radio', { name: 'PKR', exact: true })).toBeChecked();
  await page.getByRole('radio', { name: 'USD', exact: true }).click();
  await expect(page.getByText(/Shown in USD at PKR [\d.]+ per USD/)).toBeVisible();
  await page.getByRole('radio', { name: 'PKR', exact: true }).click();
  await expect(page.getByText(/Shown in USD at PKR/)).toHaveCount(0);
  await context.close();

  // the graphs and the statements show the same numbers (one figure service)
  const director = await apiAs(playwright, DIRECTOR);
  const { financeYearStartMonth } = await (await director.get('/settings/finance')).json();
  const [year, month] = todayPk().split('-').map(Number);
  const from = `${month >= financeYearStartMonth ? year : year - 1}-${String(financeYearStartMonth).padStart(2, '0')}-01`;
  const trend = await (await director.get(`/insights/profit-trend?from=${from}&to=${todayPk()}`)).json();
  const income = await (await director.get(`/statements/income?from=${from}&to=${todayPk()}`)).json();
  const net = income.sections.flatMap((s: { lines: Array<{ key: string; amount: string }> }) => s.lines).find((l: { key: string }) => l.key === 'total:net');
  expect(total(trend.profit)).toBe(paisa(net.amount));
});

test('the Director exports the spreadsheet after confirming again: a watermarked CSV of the same rows', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, context, loaded } = await openSheet(browser, DIRECTOR);
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0); // the Director approves, he does not prepare
  const { download, lines } = await exportCsv(page, DIRECTOR, 'Ledger spreadsheet');
  expect(download.suggestedFilename()).toMatch(/^ledger-sheet-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}-CONFIDENTIAL\.csv$/);
  expect(download.suggestedFilename()).not.toContain('HIGHLY');
  expect(watermarkOf(lines)).toMatch(/^Confidential, exported by ACV-0003 on .+ \(Pakistan time\)$/);
  expect(lines[1]).toBe('date,entry,status,source,account_code,account,description,client_or_vendor,project,employee,currency,rate,debit,credit,base_debit,base_credit');
  expect(lines.length - 2).toBe(loaded.total);
  await expect(toast(page, 'Ledger spreadsheet exported')).toContainText('The export is logged.');
  await context.close();
});

test('the CEO / Founder / Owner views and exports, but cannot edit, import or correct', async ({ browser, playwright }) => {
  const { page, context, loaded } = await openSheet(browser, OWNER);
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
  await expect(page.getByText('View only. The finance person edits and imports entries; the Director approves them.')).toBeVisible();
  await page.locator('.ag-cell[col-id="debit"]').filter({ hasText: /\d/ }).first().dblclick();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await context.close();

  const row = loaded.items.find((r) => r.status === 'posted')!;
  const owner = await apiAs(playwright, OWNER);
  expect((await owner.patch(`/journal-entries/${row.entryId}/lines/${row.id}`, { description: 'The owner tries' })).status()).toBe(404);
  expect((await owner.post(`/journal-entries/${row.entryId}/correction`, { edits: [{ lineId: row.id, description: 'The owner tries' }] })).status()).toBe(404);
});

test('the CTO and a developer get "not found"; Finance cannot take the ledger out as a file', async ({ browser, playwright }) => {
  const cto = await openAs(browser, CTO, '/');
  await expect(menuLink(cto.page, 'Home').first()).toBeVisible();
  for (const name of ['Spreadsheet', 'Insights']) await expect(menuLink(cto.page, name), name).toHaveCount(0);
  for (const path of ['/finance/sheet', '/finance/insights']) await expectNotFound(cto.page, path);
  await cto.context.close();

  const range = `from=2026-07-01&to=${todayPk()}`;
  for (const who of [CTO, DEV]) {
    const api = await apiAs(playwright, who);
    for (const path of [`/ledger/rows?${range}`, `/ledger/rows/export?${range}`, '/insights/kpis', '/sheet/views']) {
      expect((await api.get(path)).status(), `${who} ${path}`).toBe(404);
    }
  }
  const refused = await (await apiAs(playwright, FINANCE)).get(`/ledger/rows/export?${range}`);
  expect(refused.status()).toBe(404);
  expect(await refused.json()).toMatchObject({ code: 'not_found' });
});
