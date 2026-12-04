import { expect, test } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';

/**
 * Costs and sales values are kept in PKR (docs/PKR-ONLY-COSTING.md), and a new notification pops up while the tab is open
 * (docs/NOTIFICATION-POPUPS.md). Both in the real browser against the real API.
 */
const DIRECTOR = 'ACV-0003';
const DEV = 'ACV-0006';
const SALES = 'ACV-0009';

test.describe.configure({ mode: 'serial' });

const run = Date.now();

test('the subscription form takes the cost in PKR with no currency choice, and the API refuses USD', async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  const director = await apiAs(playwright, DIRECTOR);
  const body = { vendor: `PKR Check Tool ${run}`, product: 'Sales tool', category: 'sales_tools', ownerEmpId: DIRECTOR, plan: 'Basic', cost: '18145.00', period: 'monthly', renewalDate: '2027-01-15', alertDaysBefore: 7 };
  // a USD cost is refused, in any form; no currency named means PKR
  for (const currency of ['USD', 'EUR']) expect((await director.post('/billing/subscriptions', { ...body, currency })).status(), currency).toBe(400);
  const made = await director.post('/billing/subscriptions', body);
  expect(made.status(), await made.text()).toBe(201);
  expect(await made.json()).toMatchObject({ cost: '18145.00', currency: 'PKR' });

  const { page, context } = await openAs(browser, DIRECTOR, '/billing/subscriptions');
  await expect(page.getByText(`PKR Check Tool ${run}`).first()).toBeVisible();
  await expect(page.getByText(/USD/)).toHaveCount(0); // nothing on the register is in dollars
  await page.getByRole('button', { name: 'Add subscription' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Cost (PKR)')).toBeVisible();
  await expect(sheet.getByText('USD')).toHaveCount(0);
  await expect(sheet.getByRole('radio')).toHaveCount(0); // no currency switch
  await context.close();
});

test('a deal and a monthly target are kept in PKR: USD is refused, no currency named means PKR', async ({ playwright }) => {
  const hira = await apiAs(playwright, SALES);
  const lead = await hira.post('/sales/leads', { fullName: 'Pkr Buyer', source: 'referral', email: `pkr.${run}@pkr-e2e.test`, company: { name: 'PKR E2E', website: `pkr-${run}.test` } });
  expect(lead.status(), await lead.text()).toBe(201);
  const leadId = (await lead.json()).id;
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const deal = { leadId, service: 'website', value: '250000.00', expectedClose: day(30), nextStep: 'Call back', nextStepDate: day(2) };
  expect((await hira.post('/sales/deals', { ...deal, currency: 'USD' })).status()).toBe(400);
  const made = await hira.post('/sales/deals', deal);
  expect(made.status(), await made.text()).toBe(201);
  const created = await made.json();
  expect(created).toMatchObject({ value: '250000.00', currency: 'PKR' });
  expect((await hira.patch(`/sales/deals/${created.id}`, { currency: 'USD', version: created.version })).status()).toBe(400);

  const director = await apiAs(playwright, DIRECTOR);
  const month = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 7);
  expect((await director.put('/sales/targets/monthly', { empId: SALES, month, wonValue: { amount: '1000000', currency: 'USD' } })).status()).toBe(400);
  const target = await director.put('/sales/targets/monthly', { empId: SALES, month, wonValue: { amount: '1000000' } });
  expect(target.status(), await target.text()).toBe(200);
  expect((await target.json()).monthly).toMatchObject({ wonValue: { amount: '1000000.00', currency: 'PKR' } });
});

test('a new notification pops up on an open page, View opens its page and marks it read; nothing pops up for older ones', async ({ browser, playwright }) => {
  // Real timing: the outbox reader runs every 10 s, and the website looks for new notifications every 30 s.
  test.setTimeout(180_000);
  const { page, context } = await openAs(browser, DIRECTOR, '/');
  await page.waitForSelector('main#main');
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const before = await page.locator('[data-sonner-toast]').count();
  expect(before, 'nothing pops up for the notifications that were already there').toBe(0);

  // The developer asks for leave; the Director is told (a notification with an Approvals link).
  const dev = await apiAs(playwright, DEV);
  const types: Array<{ id: string; key: string }> = await (await dev.get('/leave/types')).json();
  const unpaid = types.find((x) => x.key === 'unpaid')!;
  const next = new Date(Date.now() + 49 * 86_400_000);
  let asked: Awaited<ReturnType<typeof dev.post>>;
  let tries = 0;
  do {
    if (tries > 0) next.setUTCDate(next.getUTCDate() + 1);
    while ([0, 6].includes(next.getUTCDay())) next.setUTCDate(next.getUTCDate() + 1);
    const day = next.toISOString().slice(0, 10);
    asked = await dev.post('/leave/requests', { leaveTypeId: unpaid.id, from: day, to: day, reason: 'Browser test: pop-up' });
  } while (++tries < 7 && asked.status() === 400 && (await asked.text()).includes('no_working_days'));
  expect(asked.status(), await asked.text()).toBe(201);

  const toast = page.locator('[data-sonner-toast]:has-text("A leave request is waiting for your approval")');
  await toast.first().waitFor({ state: 'visible', timeout: 120_000 });
  await toast.first().getByRole('button', { name: 'View' }).click();
  await page.waitForURL(/\/approvals/, { timeout: 20_000 });

  const director = await apiAs(playwright, DIRECTOR);
  await expect
    .poll(async () => {
      const list: Array<{ title: string; read: boolean }> = await (await director.get('/notifications')).json();
      return list.filter((n) => n.title === 'A leave request is waiting for your approval').every((n) => n.read);
    }, { timeout: 20_000, intervals: [1_000] })
    .toBe(true);
  await context.close();
});
