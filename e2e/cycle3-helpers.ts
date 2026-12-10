import { readFileSync } from 'node:fs';
import { type Download, type Locator, type Page, type PlaywrightWorkerArgs, expect } from '@playwright/test';
import { type ApiClient, apiAs, nextCode, PASSWORD } from './auth-helpers';

/** Shared steps of the Module 10, 11 and 12 browser tests (and of the Module 9 rule that they changed). */

type Playwright = PlaywrightWorkerArgs['playwright'];

export const OWNER = 'ACV-0001'; // the CEO / Founder / Owner: sees everything, view only
export const DIRECTOR = 'ACV-0003'; // the only approver and administrator
export const CTO = 'ACV-0004';
export const DEV = 'ACV-0006'; // developer (no finance, no team)
export const FINANCE = 'ACV-0010'; // prepares, never approves

/** Today as the system counts days: the calendar day in Pakistan, 'YYYY-MM-DD'. */
export const todayPk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

/* ---------------- Money as text (never through a float) ---------------- */

/** "-1250000.5" as the screens write an exact amount: "−PKR 1,250,000.50". */
export function pkr(amount: string): string {
  const negative = amount.startsWith('-');
  const [whole, fraction = ''] = amount.replace('-', '').split('.');
  return `${negative ? '−' : ''}PKR ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}

/** An amount, from the server ("-4500.00") or from the screen ("−PKR 4,500.00", "(4,500.00)"), as whole paisa. */
export function paisa(text: string): bigint {
  const digits = text.replace(/[^\d.]/g, '');
  const [whole = '0', fraction = ''] = digits.split('.');
  const value = BigInt(whole || '0') * BigInt(100) + BigInt(fraction.padEnd(2, '0').slice(0, 2) || '0');
  return /[-−(]/.test(text) ? -value : value;
}

export const total = (amounts: string[]) => amounts.reduce((sum, a) => sum + paisa(a), BigInt(0));

/* ---------------- The screen ---------------- */

export const toast = (page: Page, text: RegExp | string): Locator => page.locator('[data-sonner-toast]').filter({ hasText: text }).first();

/** A link in the left menu. */
export const menuLink = (page: Page, name: string): Locator => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });

/** What a person without access sees on a hidden screen: the same "not found" as for a page that does not exist. */
export async function expectNotFound(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByText('Page not found'), path).toBeVisible();
}

/** "Confirm it's you": the SERVER checks the password and the authenticator code. */
export async function confirmAgain(page: Page, empId: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" });
  await dialog.locator('#stepup-pw').fill(PASSWORD);
  await dialog.locator('input[aria-label="Digit 1"]').click();
  await page.keyboard.type(await nextCode(empId));
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Presses Export on a screen, picks CSV, confirms again and returns the downloaded file. */
export async function exportCsv(page: Page, empId: string, title: string): Promise<{ download: Download; text: string; lines: string[] }> {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Export ${title}` });
  await dialog.getByRole('radio', { name: 'CSV' }).click();
  const downloading = page.waitForEvent('download', { timeout: 90_000 });
  downloading.catch(() => undefined); // reported by the await below; this stops a second report when an earlier step fails
  await dialog.getByRole('button', { name: 'Confirm and export' }).click();
  await confirmAgain(page, empId);
  const download = await downloading;
  const text = readFileSync((await download.path())!, 'utf8').replace(/^﻿/, '');
  return { download, text, lines: text.split(/\r?\n/).filter((l) => l.length > 0) };
}

/** The first line of an exported file is the watermark, as one quoted cell: who exported it, and when. */
export const watermarkOf = (lines: string[]) => lines[0].replace(/^"|"$/g, '');

/* ---------------- Data, made through the real API ---------------- */

export async function accountIds(api: ApiClient): Promise<Record<string, string>> {
  const res = await api.get('/accounts');
  expect(res.status()).toBe(200);
  const accounts: Array<{ id: string; code: string }> = await res.json();
  return Object.fromEntries(accounts.map((a) => [a.code, a.id]));
}

export interface NewEntry {
  id: string;
  number: string;
}

/** A two-line PKR entry made by Finance, dated today: `debit` gets the amount, `credit` pays it. */
export async function makeEntry(
  playwright: Playwright,
  opts: { description: string; amount: string; debit?: string; credit?: string; submit: boolean },
): Promise<NewEntry> {
  const finance = await apiAs(playwright, FINANCE);
  const ids = await accountIds(finance);
  const res = await finance.post('/journal-entries', {
    date: todayPk(),
    description: opts.description,
    submit: opts.submit,
    lines: [
      { accountId: ids[opts.debit ?? '5200'], debit: opts.amount },
      { accountId: ids[opts.credit ?? '1100'], credit: opts.amount },
    ],
  });
  expect(res.status(), await res.text()).toBe(201);
  const { id, number } = await res.json();
  return { id, number };
}

/** A POSTED entry: made by Finance, approved by the Director. Keep the amount at or below PKR 50,000 (no "confirm again"). */
export async function makePostedEntry(playwright: Playwright, description: string, amount: string): Promise<NewEntry> {
  const entry = await makeEntry(playwright, { description, amount, submit: true });
  const director = await apiAs(playwright, DIRECTOR);
  const approved = await director.post(`/journal-entries/${entry.id}/approve`);
  expect(approved.status(), await approved.text()).toBe(200);
  return entry;
}

/** The status of a month: open, reopened, closing or closed. */
export async function monthStatus(playwright: Playwright, month: string): Promise<string> {
  const res = await (await apiAs(playwright, FINANCE)).get(`/periods/${month}`);
  expect(res.status()).toBe(200);
  return (await res.json()).status;
}

/** Closes a month if it is not closed yet: Finance runs the close, the Director approves it. */
export async function ensureClosed(playwright: Playwright, month: string): Promise<void> {
  const status = await monthStatus(playwright, month);
  if (status === 'closed') return;
  if (status !== 'closing') {
    const run = await (await apiAs(playwright, FINANCE)).post(`/periods/${month}/close`);
    expect(run.status(), await run.text()).toBe(200);
  }
  const approved = await (await apiAs(playwright, DIRECTOR)).post(`/periods/${month}/approve-close`);
  expect(approved.status(), await approved.text()).toBe(200);
}
