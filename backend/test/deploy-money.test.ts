import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addMonths } from '../src/billing/billing-dates';
import { BILLING_DAILY_JOB, BillingDailyService } from '../src/billing/billing-daily.service';
import { BILLING_CONSUMER } from '../src/billing/billing-events.consumer';
import { addDays, dayOf, pkDate } from '../src/common/pakistan-time';
import { OutboxConsumerRunner } from '../src/events/outbox-consumer-runner.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { LedgerQueryService } from '../src/finance/ledger-query.service';
import { JobRunner } from '../src/jobs/job-runner.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { collectedValue } from '../src/sales/sales-commission.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Money safety before deployment, against the real database:
 *  - a receipt or a vendor payment taken back by an APPROVED reversing entry counts neither as paid nor as committed; a
 *    reversal that is still a draft, waits for approval or was rejected changes nothing;
 *  - one recurring invoice that cannot be made (an archived client) does not stop the daily billing run, and tomorrow's
 *    run is scheduled.
 */
// Each test runs whole flows with several ledger approvals: more than the default 20 s.
vi.setConfig({ testTimeout: 90_000 });

const API = '/api/v1';
const DIRECTOR = 'ACV-0003';
const FINANCE = 'ACV-0010';

let t: TestApp;
let prisma: PrismaClient;
let runner: OutboxConsumerRunner;
let daily: BillingDailyService;
const acc: Record<string, string> = {};
const ids: Record<string, string> = {};
const today = pkDate(new Date());

const fin = () => t.as(FINANCE);
const approve = async (entryId: string) => {
  await t.stepUp(DIRECTOR);
  await t.as(DIRECTOR).post(`${API}/journal-entries/${entryId}/approve`).send({}).expect(200);
};
const reject = (entryId: string) => t.as(DIRECTOR).post(`${API}/journal-entries/${entryId}/reject`).send({ reason: 'The bank confirmed the money moved' }).expect(200);
/** A reversing DRAFT of a posted entry; submit() sends it for approval. */
const reverse = async (entryId: string): Promise<string> => (await fin().post(`${API}/journal-entries/${entryId}/reverse`).send({ reason: 'The cheque bounced' }).expect(201)).body.id;
const submit = (entryId: string) => fin().post(`${API}/journal-entries/${entryId}/submit`).send({}).expect(200);
const drain = async () => {
  await runner.drain(BILLING_CONSUMER);
  await runner.drain(BILLING_CONSUMER);
};
const detail = async (id: string) => (await fin().get(`${API}/billing/invoices/${id}`).expect(200)).body;
const overview = async () => (await fin().get(`${API}/billing/overview`).expect(200)).body;
const party = async (kind: 'client' | 'vendor', name: string): Promise<string> => (await fin().post(`${API}/parties`).send({ kind, name, currency: 'PKR' }).expect(201)).body.id;
const paidEvents = async (invoiceNumber: string) => prisma.outboxEvent.count({ where: { type: 'billing.invoice.paid', payload: { path: ['invoiceNumber'], equals: invoiceNumber } } });

async function issuedAndPosted(partyId: string, amount: string) {
  const draft = (
    await fin()
      .post(`${API}/billing/invoices`)
      .send({ requestKey: randomUUID(), partyId, issueDate: today, termsDays: 14, currency: 'PKR', lines: [{ description: 'Website build', quantity: '1', unitPrice: amount }] })
      .expect(201)
  ).body;
  const issued = (await fin().post(`${API}/billing/invoices/${draft.invoice.id}/issue`).send({}).expect(200)).body;
  await approve(issued.invoice.entryId);
  return { id: issued.invoice.id as string, number: issued.invoice.number as string };
}

/** A receipt for an invoice through billing. Returns the request (not yet checked) and its retry key. */
function receive(invoiceId: string, amount: string) {
  const requestKey = randomUUID();
  const request = fin().post(`${API}/billing/invoices/${invoiceId}/payments`).send({ requestKey, bankAccountId: acc['1100'], date: today, amount, method: 'cheque' });
  return { requestKey, request };
}

/** A receipt that is recorded and approved. Returns the id of its journal entry. */
async function receiveAndApprove(invoiceId: string, amount: string): Promise<string> {
  const r = receive(invoiceId, amount);
  await r.request.expect(201);
  const entryId = (await prisma.payment.findUniqueOrThrow({ where: { requestKey: r.requestKey } })).journalEntryId!;
  await approve(entryId);
  return entryId;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  runner = t.app.get(OutboxConsumerRunner);
  daily = t.app.get(BillingDailyService);
  for (const a of await prisma.ledgerAccount.findMany()) acc[a.code] = a.id;
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
  await drain(); // the reader starts here
}, 180000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('a reversed receipt', () => {
  it('draft, waiting and rejected reversals change nothing; approved, the invoice is unpaid again and takes a replacement', async () => {
    const client = await party('client', 'Bounce Traders');
    const inv = await issuedAndPosted(client, '10000.00');
    const first = await receiveAndApprove(inv.id, '10000.00');
    await drain();
    expect((await detail(inv.id)).invoice).toMatchObject({ status: 'paid', paid: '10000.00', balance: '0.00' });
    expect(await paidEvents(inv.number)).toBe(1);
    expect(await prisma.invoiceReminder.count({ where: { invoiceId: inv.id, status: 'skipped', reason: 'Already paid' } })).toBe(8);

    const stillPaid = async () => {
      expect((await detail(inv.id)).invoice).toMatchObject({ status: 'paid', paid: '10000.00', pendingPayments: '0.00', balance: '0.00' });
      expect((await receive(inv.id, '10000.00').request.expect(400)).body.code).toBe('overpayment'); // no replacement yet
    };
    const rejected = await reverse(first);
    await stillPaid(); // a draft
    await submit(rejected);
    await stillPaid(); // waiting for approval
    await t.stepUp(FINANCE);
    expect((await fin().post(`${API}/billing/invoices/${inv.id}/cancel`).send({ reason: 'Trying while it waits' }).expect(409)).body.code).toBe('has_payments');
    await reject(rejected);
    await drain();
    await stillPaid(); // rejected

    const reversal = await reverse(first); // a rejected reversal does not block a new one
    await submit(reversal);
    const collectedBefore = Number((await overview()).collectedThisMonth);
    await approve(reversal);

    const open = await detail(inv.id);
    expect(open.invoice).toMatchObject({ status: 'issued', paid: '0.00', pendingPayments: '0.00', balance: '10000.00' });
    expect(open.payments.map((p: { entryStatus: string }) => p.entryStatus)).toEqual(['reversed']);
    expect((await fin().get(`${API}/invoices/${inv.id}`).expect(200)).body).toMatchObject({ status: 'unpaid', paid: '0.00', open: '10000.00' });
    const aging = (await fin().get(`${API}/ledger/reports/ar-aging?date=${today}`).expect(200)).body;
    expect(aging.items.find((i: { id: string }) => i.id === inv.id)).toMatchObject({ open: '10000.00' });
    expect(collectedBefore - Number((await overview()).collectedThisMonth)).toBeCloseTo(10000, 2);
    const customers = (await fin().get(`${API}/billing/customers`).expect(200)).body;
    expect(customers.find((c: { id: string }) => c.id === client)).toMatchObject({ outstanding: '10000.00', lastPaymentAt: null });

    // sales commission reads the same: nothing was collected
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    const none = await collectedValue(t.app.get(PrismaService), inv.id, row.total);
    expect([none.collected.toFixed(2), none.fullyPaidAt]).toEqual(['0.00', null]);

    await drain();
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).paidEventAt).toBeNull();
    expect(await prisma.invoiceReminder.count({ where: { invoiceId: inv.id, status: 'scheduled' } })).toBe(8);
    expect(await prisma.auditLog.count({ where: { action: 'billing.invoice.reopened', targetId: inv.number } })).toBe(1);

    const second = await receiveAndApprove(inv.id, '10000.00');
    await drain();
    expect((await detail(inv.id)).invoice).toMatchObject({ status: 'paid', paid: '10000.00', balance: '0.00' });
    expect(await paidEvents(inv.number)).toBe(2); // paid again is a new fact
    expect(await prisma.invoiceReminder.count({ where: { invoiceId: inv.id, status: 'scheduled' } })).toBe(0);
    const again = await collectedValue(t.app.get(PrismaService), inv.id, row.total);
    expect(again.collected.toFixed(2)).toBe('10000.00');
    expect(again.fullyPaidAt?.toISOString()).toBe((await prisma.journalEntry.findUniqueOrThrow({ where: { id: second } })).postedAt!.toISOString());
  });

  it('a reversal of the reversal gives the receipt back; after an approved reversal the invoice can be cancelled', async () => {
    const client = await party('client', 'Second Thoughts Ltd');
    const back = await issuedAndPosted(client, '3000.00');
    const receipt = await receiveAndApprove(back.id, '3000.00');
    const reversal = await reverse(receipt);
    await submit(reversal);
    await approve(reversal);
    await drain();
    expect((await detail(back.id)).invoice).toMatchObject({ paid: '0.00', balance: '3000.00' });
    const undo = await reverse(reversal);
    await submit(undo);
    expect((await detail(back.id)).invoice.paid).toBe('0.00'); // not until it is approved
    await approve(undo);
    await drain();
    expect((await detail(back.id)).invoice).toMatchObject({ status: 'paid', paid: '3000.00', balance: '0.00' });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: back.id } })).paidEventAt).not.toBeNull();

    const cancelled = await issuedAndPosted(client, '1500.00');
    const bounced = await receiveAndApprove(cancelled.id, '1500.00');
    const taken = await reverse(bounced);
    await submit(taken);
    await approve(taken);
    await t.stepUp(FINANCE);
    const c = (await fin().post(`${API}/billing/invoices/${cancelled.id}/cancel`).send({ reason: 'The order was dropped' }).expect(200)).body;
    expect(c.invoice).toMatchObject({ status: 'cancelled', cancelEntryStatus: 'pending_approval' });
  });
});

describe('a reversed vendor payment', () => {
  it('the same rule for bills: nothing changes until the reversal is approved; then the bill is unpaid and can be paid again', async () => {
    const vendor = await party('vendor', 'Cloud Host');
    const bill = (await fin().post(`${API}/bills`).send({ partyId: vendor, billDate: today, dueDate: addDays(today, 10), accountCode: '5300', description: 'Servers', total: '12000.00' }).expect(201)).body;
    await approve(bill.entryId);
    const pay = () => fin().post(`${API}/payments`).send({ direction: 'made', partyId: vendor, bankAccountId: acc['1100'], paymentDate: today, amount: '12000.00', allocations: [{ billId: bill.id, amount: '12000.00' }] });
    const view = async () => (await fin().get(`${API}/bills/${bill.id}`).expect(200)).body;
    const first = (await pay().expect(201)).body;
    await approve(first.entryId);
    expect(await view()).toMatchObject({ status: 'paid', paid: '12000.00', open: '0.00' });

    const rejected = await reverse(first.entryId);
    await submit(rejected);
    expect(await view()).toMatchObject({ status: 'paid', paid: '12000.00', open: '0.00' });
    expect((await pay().expect(400)).body.code).toBe('overpayment');
    await reject(rejected);
    expect(await view()).toMatchObject({ status: 'paid', paid: '12000.00', open: '0.00' });
    expect((await pay().expect(400)).body.code).toBe('overpayment');

    const reversal = await reverse(first.entryId);
    await submit(reversal);
    await approve(reversal);
    await drain();
    expect(await view()).toMatchObject({ status: 'unpaid', paid: '0.00', open: '12000.00' });
    const due = (await fin().get(`${API}/ledger/reports/ap-due?date=${today}`).expect(200)).body;
    expect(due.items.find((i: { id: string }) => i.id === bill.id)).toMatchObject({ open: '12000.00' });

    const replacement = (await pay().expect(201)).body;
    await approve(replacement.entryId);
    expect(await view()).toMatchObject({ status: 'paid', paid: '12000.00', open: '0.00' });
  });
});

describe('the daily billing run with a rule that cannot be billed', () => {
  it('an archived client stops only its own invoice: the rest of the run happens, the failure is visible, tomorrow is scheduled', async () => {
    const gone = await party('client', 'Gone Ltd');
    const stays = await party('client', 'Stays Ltd');
    const start = addMonths(today, -1);
    const recurring = async (partyId: string): Promise<string> =>
      (
        await fin()
          .post(`${API}/billing/invoices`)
          .send({ requestKey: randomUUID(), partyId, kind: 'recurring', period: 'monthly', periodStart: start, issueDate: start, termsDays: 14, currency: 'PKR', lines: [{ description: 'Maintenance', quantity: '1', unitPrice: '2500.00' }] })
          .expect(201)
      ).body.recurringRule.id;
    const bad = await recurring(gone); // made first, so it is billed first
    const good = await recurring(stays);
    const badBefore = await prisma.recurringBillingRule.findUniqueOrThrow({ where: { id: bad } });
    await prisma.party.update({ where: { id: gone }, data: { archivedAt: new Date() } });
    // something for a later step of the same run
    const sub = (
      await t
        .as(DIRECTOR)
        .post(`${API}/billing/subscriptions`)
        .send({ vendor: 'Apollo', product: 'Apollo.io', category: 'sales_tools', ownerEmpId: DIRECTOR, plan: 'Basic', cost: '18145.00', currency: 'PKR', period: 'monthly', renewalDate: addDays(today, 5), alertDaysBefore: 7 })
        .expect(201)
    ).body;

    const jobs = t.app.get(JobRunner);
    const key = (day: string) => `${BILLING_DAILY_JOB}:${day}`;
    await jobs.schedule(BILLING_DAILY_JOB, key(today), new Date(t.clock.now().getTime() - 1000), { day: today }, null);
    await jobs.tick();

    const todayJob = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: key(today) } });
    expect(todayJob.lastError).toContain('1 billing item(s) failed');
    expect(todayJob.status).toBe('pending'); // today is tried again later
    expect(await prisma.scheduledJob.findUnique({ where: { dedupeKey: key(addDays(today, 1)) } })).toMatchObject({ type: BILLING_DAILY_JOB, status: 'pending' });

    const billed = async (ruleId: string) => prisma.invoice.count({ where: { recurringRuleId: ruleId } });
    expect([await billed(bad), await billed(good)]).toEqual([1, 2]); // only the draft made with the rule, and one more
    const badAfter = await prisma.recurringBillingRule.findUniqueOrThrow({ where: { id: bad } });
    expect([badAfter.status, dayOf(badAfter.nextPeriodStart)]).toEqual(['active', dayOf(badBefore.nextPeriodStart)]);
    expect(await prisma.subscriptionRenewalEvent.count({ where: { subscriptionId: sub.id, kind: 'alert' } })).toBe(1);

    const audited = () => prisma.auditLog.findMany({ where: { action: 'billing.daily.failed', targetId: bad } });
    const told = () => prisma.notification.findMany({ where: { recipientId: ids[FINANCE], title: 'A recurring invoice could not be made' } });
    expect((await audited()).map((a) => a.reason)).toEqual(['unknown_party']);
    expect(await told()).toHaveLength(1);
    expect((await told())[0].body).toContain('Gone Ltd');

    // running the day again duplicates nothing
    expect(await daily.run(today)).toMatchObject({ recurringDrafts: 0, renewalAlerts: 0, failures: 1 });
    expect([await billed(bad), await billed(good)]).toEqual([1, 2]);
    expect(await audited()).toHaveLength(1);
    expect(await told()).toHaveLength(1);

    // once the cause is fixed, the missed period is billed
    await prisma.party.update({ where: { id: gone }, data: { archivedAt: null } });
    expect(await daily.run(today)).toMatchObject({ recurringDrafts: 1, failures: 0 });
    expect(await billed(bad)).toBe(2);
  });
});

describe('a report "as at" a past day, with a receipt that was reversed later', () => {
  it('shows the invoice paid on that day and open from the day of the reversal, in step with the ledger', async () => {
    const [issueDay, payDay, between] = [addDays(today, -10), addDays(today, -6), addDays(today, -3)];
    const client = await party('client', 'Later Bounce Co');
    const draft = (
      await fin()
        .post(`${API}/billing/invoices`)
        .send({ requestKey: randomUUID(), partyId: client, issueDate: issueDay, termsDays: 30, currency: 'PKR', lines: [{ description: 'Support', quantity: '1', unitPrice: '4000.00' }] })
        .expect(201)
    ).body;
    const id = draft.invoice.id as string;
    await approve((await fin().post(`${API}/billing/invoices/${id}/issue`).send({ issueDate: issueDay }).expect(200)).body.invoice.entryId);
    const requestKey = randomUUID();
    await fin().post(`${API}/billing/invoices/${id}/payments`).send({ requestKey, bankAccountId: acc['1100'], date: payDay, amount: '4000.00', method: 'cheque' }).expect(201);
    const receipt = (await prisma.payment.findUniqueOrThrow({ where: { requestKey } })).journalEntryId!;
    await approve(receipt);
    const reversal = await reverse(receipt); // the reversing entry is dated today
    await submit(reversal);
    await approve(reversal);

    const agingItem = async (day: string) => ((await fin().get(`${API}/ledger/reports/ar-aging?date=${day}`).expect(200)).body.items as Array<{ id: string }>).find((i) => i.id === id);
    /** What the ledger itself says this client owes at the end of a day. */
    const receivable = async (day: string) => {
      const r = await prisma.journalLine.aggregate({
        where: { partyId: client, account: { systemRole: 'accounts_receivable' }, entry: { status: 'posted', entryDate: { lte: new Date(`${day}T00:00:00.000Z`) } } },
        _sum: { baseDebit: true, baseCredit: true },
      });
      return (Number(r._sum.baseDebit ?? 0) - Number(r._sum.baseCredit ?? 0)).toFixed(2);
    };
    expect(await agingItem(addDays(today, -8))).toMatchObject({ open: '4000.00' }); // issued, not paid yet
    expect(await receivable(addDays(today, -8))).toBe('4000.00');
    expect(await agingItem(between)).toBeUndefined(); // paid on that day: the reversal is dated later
    expect(await receivable(between)).toBe('0.00');
    expect(await agingItem(today)).toMatchObject({ open: '4000.00' }); // taken back today
    expect(await receivable(today)).toBe('4000.00');

    const totals = async (asOf?: string) => {
      const row = (await t.app.get(LedgerQueryService).allocationTotals('invoice', [id], undefined, asOf)).get(id)!;
      return [row.paid.toFixed(2), row.committed.toFixed(2)];
    };
    expect(await totals(between)).toEqual(['4000.00', '0.00']); // "committed" is always today's: the amount is free again
    expect(await totals(today)).toEqual(['0.00', '0.00']);
    expect(await totals()).toEqual(['0.00', '0.00']);
    expect((await detail(id)).invoice).toMatchObject({ paid: '0.00', balance: '4000.00' });
  });
});
