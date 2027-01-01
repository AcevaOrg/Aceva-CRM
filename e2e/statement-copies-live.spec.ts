import { expect, test, type Page } from '@playwright/test';
import { openAs } from './auth-helpers';
import { DIRECTOR, FINANCE, OWNER, exportCsv, watermarkOf } from './cycle3-helpers';
import { screenLoadsFromServer } from './live-screen';

/**
 * Edited copies of the statements (Module 10), in the browser against the real server and the demo books (July to August 2026:
 * revenue 2,500,000.00, net profit 520,000.00). A copy is changed, saved, exported and deleted; the books' statement never changes.
 */
// These screens were under the "From the books" tab, which is no longer shown.
test.skip(true, 'The "From the books" tab is hidden');

const JUL_AUG = 'from=2026-07-01&to=2026-08-31';
const STATEMENTS = ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive'];
const statementLine = (page: Page, label: string) => page.locator('article li').filter({ has: page.getByText(label, { exact: true }) });
const amountBox = (page: Page, label: string) => page.getByRole('textbox', { name: `Amount: ${label}`, exact: true });

async function open(page: Page, type: string) {
  await screenLoadsFromServer(page, `/finance/statements?type=${type}&${JUL_AUG}&compare=1`, new RegExp(`/api/v1/statements/${type}$`));
  await expect(page.locator('article')).toBeVisible();
}

/** The figures on the paper, line by line: "Total revenue 2,500,000.00 0.00". */
const totalsOnPaper = (page: Page) => page.locator('article li').evaluateAll((items) => items.map((li) => [...li.querySelectorAll(':scope > span')].slice(0, 3).map((s) => s.textContent?.trim()).join(' | ')));

test('a new copy of each of the five statements adds up to the same totals as the books', async ({ browser }) => {
  const { page, context } = await openAs(browser, DIRECTOR, '/');
  for (const type of STATEMENTS) {
    await open(page, type);
    const before = await totalsOnPaper(page);
    await page.getByRole('button', { name: 'Edit a copy' }).click();
    await page.getByRole('button', { name: 'Save copy' }).click();
    await expect(page.getByText('Edited copy', { exact: true }).first()).toBeVisible();
    await expect.poll(() => totalsOnPaper(page), { message: type }).toEqual(before);
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete copy' }).click();
    await expect(page.getByRole('button', { name: 'Edit a copy' })).toBeVisible();
  }
  await context.close();
});

test('the Director changes a copy, saves, reopens, exports and deletes it; the books stay as they are', async ({ browser }, info) => {
  const { page, context } = await openAs(browser, DIRECTOR, '/');
  await open(page, 'income');
  await expect(statementLine(page, 'Total revenue')).toContainText('2,500,000.00');

  await page.getByRole('button', { name: 'Edit a copy' }).click();
  await page.getByRole('textbox', { name: 'Name of this copy' }).fill('For the bank');
  const sales = page.getByRole('textbox', { name: /^Amount: / }).first();
  const salesBefore = Number((await sales.inputValue()).replace(/,/g, ''));
  await sales.fill((salesBefore + 1000).toFixed(2));
  await page.getByRole('button', { name: 'Add line' }).nth(1).click();
  await amountBox(page, 'New line').first().fill('-500');
  await expect(page.getByText('2,501,000.00')).toBeVisible();
  await page.screenshot({ path: info.outputPath('editor.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save copy' }).click();

  await expect(page.getByText('Edited copy: For the bank')).toBeVisible();
  await expect(statementLine(page, 'Total revenue')).toContainText('2,501,000.00');
  await expect(statementLine(page, 'Net profit for the period')).toContainText('520,500.00');
  await expect(page.locator('article footer')).toContainText('Edited copy, not the books');
  await page.screenshot({ path: info.outputPath('copy.png'), fullPage: true });

  // The statement built from the books is exactly as before
  await page.getByRole('button', { name: 'Back to the statement' }).click();
  await expect(statementLine(page, 'Total revenue')).toContainText('2,500,000.00');
  await expect(statementLine(page, 'Net profit for the period')).toContainText('520,000.00');

  await page.getByRole('button', { name: /^Edited copies \(1\)/ }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name of this copy' }).fill('For the bank, final');
  await page.getByRole('button', { name: 'Save copy' }).click();
  await expect(page.getByText('Edited copy: For the bank, final')).toBeVisible();

  const file = await exportCsv(page, DIRECTOR, 'For the bank, final');
  expect(file.download.suggestedFilename()).toBe('statements-income-2026-07-01-2026-08-31-edited-copy-HIGHLY-CONFIDENTIAL.csv');
  expect(watermarkOf(file.lines)).toContain('HIGHLY CONFIDENTIAL');
  expect(file.text).toContain('Edited copy, not the books');
  expect(file.text).toContain('2501000.00');

  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete copy' }).click();
  await expect(page.getByRole('button', { name: /^Edited copies$/ })).toBeVisible();
  await context.close();
});

test('Finance can edit a copy; the Owner can only read', async ({ browser }) => {
  for (const [who, mayEdit] of [
    [FINANCE, true],
    [OWNER, false],
  ] as const) {
    const { page, context } = await openAs(browser, who, '/');
    await open(page, 'balance-sheet');
    await expect(page.getByRole('button', { name: 'Edit a copy' }), who).toHaveCount(mayEdit ? 1 : 0);
    await context.close();
  }
});
