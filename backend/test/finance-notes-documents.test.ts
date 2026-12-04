import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { BillingDailyService } from '../src/billing/billing-daily.service';
import { BILLING_CONSUMER } from '../src/billing/billing-events.consumer';
import { CustomerEmailService } from '../src/billing/customer-email.service';
import { addDays, pkDate } from '../src/common/pakistan-time';
import { OutboxConsumerRunner } from '../src/events/outbox-consumer-runner.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Bills, payments and invoices have a note (migration 20261215090000_finance_notes): a longer free-text note, saved with the
 * record, changed at any time through its own route (it is not accounting data), at most 2000 characters (the API and the
 * database both check it), and never a payment card number. An invoice has TWO notes: "notes" is printed for the customer,
 * "internalNotes" is private, for our team only, and must never reach the invoice document, a customer email or an export.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const DEV = 'ACV-0006';
const FINANCE = 'ACV-0010';
const API = '/api/v1';
const PRIVATE = 'INTERNALONLY123';
const PUBLIC = 'CUSTOMERVISIBLE456';
const CARD = 'Paid with card 4111 1111 1111 1111';
const CLIENT_EMAIL = 'accounts@notes-client.test';

let t: TestApp;
let prisma: PrismaClient;
let runner: OutboxConsumerRunner;
let daily: BillingDailyService;
let mail: CustomerEmailService;
const acc: Record<string, string> = {};
const ids: Record<string, string> = {};
const today = pkDate(new Date());
let vendor = '';
let client = '';

const fin = () => t.as(FINANCE);
const approve = async (entryId: string, who = DIRECTOR) => (await t.as(who).post(`${API}/journal-entries/${entryId}/approve`).send({}).expect(200)).body;
const drain = () => runner.drain(BILLING_CONSUMER);

// ---- bills
const makeBill = (over: Record<string, unknown> = {}, who = FINANCE) =>
  t.as(who).post(`${API}/bills`).send({ partyId: vendor, billDate: today, dueDate: addDays(today, 14), accountCode: '5300', description: 'Notes test bill', total: '100.00', ...over });
const savedBillNotes = async (id: string) => (await prisma.bill.findUniqueOrThrow({ where: { id }, select: { notes: true } })).notes;
const putBillNotes = (id: string, body: Record<string, unknown>, who = FINANCE) => t.as(who).put(`${API}/bills/${id}/notes`).send(body);

// ---- payments (made to the vendor, no allocation unless given)
const makePayment = (over: Record<string, unknown> = {}, who = FINANCE) =>
  t.as(who).post(`${API}/payments`).send({ direction: 'made', partyId: vendor, bankAccountId: acc['1100'], paymentDate: today, amount: '50.00', allocations: [], ...over });
const savedPaymentNotes = async (id: string) => (await prisma.payment.findUniqueOrThrow({ where: { id }, select: { notes: true } })).notes;
const putPaymentNotes = (id: string, body: Record<string, unknown>, who = FINANCE) => t.as(who).put(`${API}/payments/${id}/notes`).send(body);

// ---- invoices: Module 9's own route, and Module 13's billing routes
const makeInvoice = (over: Record<string, unknown> = {}, who = FINANCE) =>
  t.as(who).post(`${API}/invoices`).send({ partyId: client, issueDate: today, dueDate: addDays(today, 10), lines: [{ description: 'Notes test work', quantity: '1', unitPrice: '100.00', accountCode: '4100' }], ...over });
const draftBody = (over: Record<string, unknown> = {}) => ({ requestKey: randomUUID(), partyId: client, issueDate: today, termsDays: 14, currency: 'PKR', lines: [{ description: 'Website build', quantity: '1', unitPrice: '10000.00' }], ...over });
const draftReq = (over: Record<string, unknown> = {}, who = FINANCE) => t.as(who).post(`${API}/billing/invoices`).send(draftBody(over));
const draft = async (over: Record<string, unknown> = {}) => (await draftReq(over).expect(201)).body;
const issued = async (over: Record<string, unknown> = {}) => {
  const d = await draft(over);
  return (await fin().post(`${API}/billing/invoices/${d.invoice.id}/issue`).send({}).expect(200)).body;
};
const patchBody = (over: Record<string, unknown> = {}) => ({ partyId: client, issueDate: today, termsDays: 14, currency: 'PKR', lines: [{ description: 'Website build', quantity: '1', unitPrice: '10000.00' }], ...over });
const patchDraft = (id: string, over: Record<string, unknown> = {}, who = FINANCE) => t.as(who).patch(`${API}/billing/invoices/${id}`).send(patchBody(over));
const putInternal = (id: string, body: Record<string, unknown>, who = FINANCE) => t.as(who).put(`${API}/billing/invoices/${id}/internal-notes`).send(body);
const detail = async (id: string, who = FINANCE) => (await t.as(who).get(`${API}/billing/invoices/${id}`).expect(200)).body;
const savedInternal = async (id: string) => (await prisma.invoice.findUniqueOrThrow({ where: { id }, select: { internalNotes: true } })).internalNotes;
const savedCustomerNotes = async (id: string) => (await prisma.invoice.findUniqueOrThrow({ where: { id }, select: { notes: true } })).notes;

/** The audit rows of one action on one target, oldest first. */
const auditRows = (action: string, targetId: string) => prisma.auditLog.findMany({ where: { action, targetId }, orderBy: { occurredAt: 'asc' } });
const countLike = async (table: string, columns: string[], word: string) => {
  const like = `%${word}%`;
  const where = columns.map((c) => `${c}::text LIKE $1`).join(' OR ');
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, like);
  return rows[0].n;
};

async function billingSettings(value: Record<string, unknown>) {
  const current = (await t.as(DIRECTOR).get(`${API}/settings/modules/billing`).expect(200)).body;
  await t.stepUp(DIRECTOR);
  return t.as(DIRECTOR).put(`${API}/settings/modules/billing`).send({ value: { ...current.value, ...value }, version: current.version, reason: 'Notes test settings' });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  runner = t.app.get(OutboxConsumerRunner);
  daily = t.app.get(BillingDailyService);
  mail = t.app.get(CustomerEmailService);
  for (const a of await prisma.ledgerAccount.findMany()) acc[a.code] = a.id;
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
  vendor = (await fin().post(`${API}/parties`).send({ kind: 'vendor', name: 'Notes Vendor', currency: 'PKR' }).expect(201)).body.id;
  client = (await fin().post(`${API}/billing/customers`).send({ name: 'Notes Client Ltd', contactName: 'Sana Malik', email: CLIENT_EMAIL, currency: 'PKR', termsDays: 14 }).expect(201)).body.id;
  await drain(); // the billing reader starts here
}, 180000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// =================================================================================================================== bills

describe('a bill keeps the note it was written with', () => {
  it('has no note when none is given (null, never an empty string)', async () => {
    const b = (await makeBill().expect(201)).body;
    expect(b.notes).toBeNull();
    expect(await savedBillNotes(b.id)).toBeNull();
  });

  it('saves the note, trims it, and shows it on the create answer, the single read and the list', async () => {
    const b = (await makeBill({ notes: '   Paid by cheque, receipt follows.   ' }).expect(201)).body;
    expect(b.notes).toBe('Paid by cheque, receipt follows.');
    expect(await savedBillNotes(b.id)).toBe('Paid by cheque, receipt follows.');
    expect((await fin().get(`${API}/bills/${b.id}`).expect(200)).body.notes).toBe('Paid by cheque, receipt follows.');
    const list = (await fin().get(`${API}/bills`).query({ pageSize: 200 }).expect(200)).body.items as Array<{ id: string; notes: string | null }>;
    expect(list.find((x) => x.id === b.id)?.notes).toBe('Paid by cheque, receipt follows.');
  });

  it('keeps line breaks, accents and symbols exactly as written', async () => {
    const text = 'Line one\nLine two: PKR 25,000 — agreed by phone.\n\nÜmlaut & "quotes" <ok>';
    const b = (await makeBill({ notes: text }).expect(201)).body;
    expect(b.notes).toBe(text);
    expect(await savedBillNotes(b.id)).toBe(text);
  });

  it('treats a blank or spaces-only note as no note', async () => {
    for (const notes of ['', '   ', '\n\n']) {
      const b = (await makeBill({ notes }).expect(201)).body;
      expect(b.notes, JSON.stringify(notes)).toBeNull();
      expect(await savedBillNotes(b.id)).toBeNull();
    }
  });

  it('accepts exactly 2000 characters and refuses 2001 (400, no bill and no entry made)', async () => {
    const ok = (await makeBill({ notes: 'a'.repeat(2000) }).expect(201)).body;
    expect(ok.notes).toHaveLength(2000);
    expect((await makeBill({ notes: `  ${'b'.repeat(2000)}  ` }).expect(201)).body.notes).toHaveLength(2000); // counted after trimming
    const bills = await prisma.bill.count();
    const entries = await prisma.journalEntry.count();
    const res = await makeBill({ notes: 'a'.repeat(2001) }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/notes/i);
    expect(await prisma.bill.count()).toBe(bills);
    expect(await prisma.journalEntry.count()).toBe(entries);
  });

  it('refuses a note that is not text', async () => {
    await makeBill({ notes: 12345 }).expect(400);
    await makeBill({ notes: ['a'] }).expect(400);
    await makeBill({ notes: { a: 1 } }).expect(400);
  });

  it('refuses a payment card number in the note (400, nothing made), but accepts an ordinary reference number', async () => {
    const bills = await prisma.bill.count();
    const res = await makeBill({ notes: CARD }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/card number/i);
    expect(await prisma.bill.count()).toBe(bills);
    expect((await makeBill({ notes: 'Vendor reference 20261203-77, invoice 4471' }).expect(201)).body.notes).toBe('Vendor reference 20261203-77, invoice 4471');
  });

  it('is checked by the database too (bills_notes_length), even when the API is bypassed', async () => {
    const b = (await makeBill({ notes: 'short' }).expect(201)).body;
    await expect(prisma.$executeRaw`UPDATE bills SET notes = repeat('x', 2001) WHERE id = ${b.id}::uuid`).rejects.toThrow(/bills_notes_length|check constraint/i);
    expect(await savedBillNotes(b.id)).toBe('short');
    await prisma.$executeRaw`UPDATE bills SET notes = repeat('x', 2000) WHERE id = ${b.id}::uuid`;
    expect(await savedBillNotes(b.id)).toHaveLength(2000);
  });

  it('a person without finance access cannot create a bill with a note', async () => {
    await makeBill({ notes: 'Sneaky' }, DEV).expect(404);
  });
});

describe('PUT /bills/:id/notes sets, changes and clears the note', () => {
  it('sets, changes and clears it, and shows it on the answer, the single read and the database', async () => {
    const b = (await makeBill().expect(201)).body;
    const set = (await putBillNotes(b.id, { notes: '  First note  ' }).expect(200)).body;
    expect(set.notes).toBe('First note');
    expect(set.id).toBe(b.id);
    expect(await savedBillNotes(b.id)).toBe('First note');
    expect((await fin().get(`${API}/bills/${b.id}`).expect(200)).body.notes).toBe('First note');
    expect((await putBillNotes(b.id, { notes: 'Second note' }).expect(200)).body.notes).toBe('Second note');
    expect((await putBillNotes(b.id, { notes: '' }).expect(200)).body.notes).toBeNull();
    expect(await savedBillNotes(b.id)).toBeNull();
    await putBillNotes(b.id, { notes: 'Again' }).expect(200);
    expect((await putBillNotes(b.id, { notes: '   ' }).expect(200)).body.notes).toBeNull(); // spaces only = clear
    expect(await savedBillNotes(b.id)).toBeNull();
  });

  it('changes nothing but the note: amounts, status, dates and the ledger entry stay as they were', async () => {
    const b = (await makeBill({ notes: 'Before' }).expect(201)).body;
    const entry = () => prisma.journalEntry.findUniqueOrThrow({ where: { id: b.entryId }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    const before = (await fin().get(`${API}/bills/${b.id}`).expect(200)).body;
    const entryBefore = await entry();
    const entries = await prisma.journalEntry.count();
    const after = (await putBillNotes(b.id, { notes: 'After' }).expect(200)).body;
    expect({ ...after, notes: null }).toEqual({ ...before, notes: null });
    expect(await entry()).toEqual(entryBefore);
    expect(await prisma.journalEntry.count()).toBe(entries);
  });

  it('works while the entry waits for approval, once it is posted, and once the bill is fully paid (no "confirm again", no reason)', async () => {
    const b = (await makeBill({ notes: 'Waiting' }).expect(201)).body;
    expect(b.entryStatus).toBe('pending_approval');
    expect((await putBillNotes(b.id, { notes: 'While waiting' }).expect(200)).body.notes).toBe('While waiting');
    await t.stepUp(DIRECTOR);
    await approve(b.entryId);
    expect((await putBillNotes(b.id, { notes: 'After posting' }).expect(200)).body).toMatchObject({ entryStatus: 'posted', notes: 'After posting' });
    const p = (await makePayment({ amount: '100.00', allocations: [{ billId: b.id, amount: '100.00' }] }).expect(201)).body;
    await approve(p.entryId);
    expect((await putBillNotes(b.id, { notes: 'After payment' }).expect(200)).body).toMatchObject({ status: 'paid', notes: 'After payment', total: '100.00' });
  });

  it('is refused for someone without the permission that creates a bill (404, nothing changes)', async () => {
    const b = (await makeBill({ notes: 'Mine' }).expect(201)).body;
    await putBillNotes(b.id, { notes: 'Not yours' }, DIRECTOR).expect(404); // the Director views finance but does not create
    await putBillNotes(b.id, { notes: 'Not yours' }, DEV).expect(404);
    await putBillNotes(b.id, { notes: 'Not yours' }, OWNER).expect(404);
    expect(await savedBillNotes(b.id)).toBe('Mine');
    expect(await auditRows('finance.bill.notes_updated', b.number)).toHaveLength(0);
  });

  it('refuses a wrong body, a 2001-character note and a card number (400, the old note stays)', async () => {
    const b = (await makeBill({ notes: 'Keep me' }).expect(201)).body;
    await putBillNotes(b.id, {}).expect(400);
    await putBillNotes(b.id, { notes: 42 }).expect(400);
    await putBillNotes(b.id, { notes: 'x', reason: 'not accepted here' }).expect(400);
    await putBillNotes(b.id, { notes: 'c'.repeat(2001) }).expect(400);
    await putBillNotes(b.id, { notes: CARD }).expect(400);
    expect((await putBillNotes(b.id, { notes: 'c'.repeat(2000) }).expect(200)).body.notes).toHaveLength(2000);
    await putBillNotes(b.id, { notes: 'Keep me' }).expect(200);
    await t.as(FINANCE).put(`${API}/bills/not-a-uuid/notes`).send({ notes: 'x' }).expect(400);
    await putBillNotes(randomUUID(), { notes: 'x' }).expect(404);
  });

  it('writes an audit record that says only that the note changed, never the text', async () => {
    const b = (await makeBill().expect(201)).body;
    const texts = [`Secret one ${PRIVATE}`, `Secret two ${PRIVATE}`];
    await putBillNotes(b.id, { notes: texts[0] }).expect(200);
    await putBillNotes(b.id, { notes: texts[1] }).expect(200);
    await putBillNotes(b.id, { notes: '' }).expect(200);
    const rows = await auditRows('finance.bill.notes_updated', b.number);
    expect(rows.map((r) => r.details)).toEqual([{ cleared: false }, { cleared: false }, { cleared: true }]);
    expect(rows.every((r) => r.actorId === ids[FINANCE] && r.targetType === 'bill' && r.outcome === 'success' && r.reason === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(PRIVATE);
  });
});

// ================================================================================================================ payments

describe('a payment keeps the note it was written with', () => {
  it('has no note when none is given (null, never an empty string)', async () => {
    const p = (await makePayment().expect(201)).body;
    expect(p.notes).toBeNull();
    expect(await savedPaymentNotes(p.id)).toBeNull();
  });

  it('saves the note, trims it, and shows it on the create answer, the single read and the list', async () => {
    const p = (await makePayment({ notes: '   Advance for the September servers.   ' }).expect(201)).body;
    expect(p.notes).toBe('Advance for the September servers.');
    expect(await savedPaymentNotes(p.id)).toBe('Advance for the September servers.');
    expect((await fin().get(`${API}/payments/${p.id}`).expect(200)).body.notes).toBe('Advance for the September servers.');
    const list = (await fin().get(`${API}/payments`).query({ pageSize: 200 }).expect(200)).body.items as Array<{ id: string; notes: string | null }>;
    expect(list.find((x) => x.id === p.id)?.notes).toBe('Advance for the September servers.');
  });

  it('keeps a note on a payment received too, with its allocation', async () => {
    const inv = (await makeInvoice().expect(201)).body;
    const p = (await makePayment({ direction: 'received', partyId: client, notes: 'Received by bank transfer', amount: '100.00', allocations: [{ invoiceId: inv.id, amount: '100.00' }] }).expect(201)).body;
    expect(p).toMatchObject({ direction: 'received', notes: 'Received by bank transfer' });
    expect(p.allocations).toHaveLength(1);
  });

  it('treats a blank or spaces-only note as no note', async () => {
    for (const notes of ['', '   ', '\n\n']) {
      const p = (await makePayment({ notes }).expect(201)).body;
      expect(p.notes, JSON.stringify(notes)).toBeNull();
      expect(await savedPaymentNotes(p.id)).toBeNull();
    }
  });

  it('accepts exactly 2000 characters and refuses 2001 (400, no payment and no entry made)', async () => {
    expect((await makePayment({ notes: 'a'.repeat(2000) }).expect(201)).body.notes).toHaveLength(2000);
    const payments = await prisma.payment.count();
    const entries = await prisma.journalEntry.count();
    const res = await makePayment({ notes: 'a'.repeat(2001) }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/notes/i);
    expect(await prisma.payment.count()).toBe(payments);
    expect(await prisma.journalEntry.count()).toBe(entries);
  });

  it('refuses a payment card number in the note (400, nothing made)', async () => {
    const payments = await prisma.payment.count();
    const res = await makePayment({ notes: CARD }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/card number/i);
    expect(await prisma.payment.count()).toBe(payments);
  });

  it('is checked by the database too (payments_notes_length), even when the API is bypassed', async () => {
    const p = (await makePayment({ notes: 'short' }).expect(201)).body;
    await expect(prisma.$executeRaw`UPDATE payments SET notes = repeat('x', 2001) WHERE id = ${p.id}::uuid`).rejects.toThrow(/payments_notes_length|check constraint/i);
    expect(await savedPaymentNotes(p.id)).toBe('short');
    await prisma.$executeRaw`UPDATE payments SET notes = repeat('x', 2000) WHERE id = ${p.id}::uuid`;
    expect(await savedPaymentNotes(p.id)).toHaveLength(2000);
  });

  it('a person without finance access cannot create a payment with a note', async () => {
    await makePayment({ notes: 'Sneaky' }, DEV).expect(404);
  });
});

describe('PUT /payments/:id/notes sets, changes and clears the note', () => {
  it('sets, changes and clears it, and shows it on the answer, the single read and the database', async () => {
    const p = (await makePayment().expect(201)).body;
    const set = (await putPaymentNotes(p.id, { notes: '  First note  ' }).expect(200)).body;
    expect(set.notes).toBe('First note');
    expect(set.id).toBe(p.id);
    expect(await savedPaymentNotes(p.id)).toBe('First note');
    expect((await fin().get(`${API}/payments/${p.id}`).expect(200)).body.notes).toBe('First note');
    expect((await putPaymentNotes(p.id, { notes: 'Second note' }).expect(200)).body.notes).toBe('Second note');
    expect((await putPaymentNotes(p.id, { notes: '' }).expect(200)).body.notes).toBeNull();
    expect(await savedPaymentNotes(p.id)).toBeNull();
    await putPaymentNotes(p.id, { notes: 'Again' }).expect(200);
    expect((await putPaymentNotes(p.id, { notes: '   ' }).expect(200)).body.notes).toBeNull();
  });

  it('changes nothing but the note: amount, date, allocations and the ledger entry stay as they were', async () => {
    const inv = (await makeInvoice().expect(201)).body;
    const p = (await makePayment({ direction: 'received', partyId: client, amount: '100.00', allocations: [{ invoiceId: inv.id, amount: '100.00' }], notes: 'Before' }).expect(201)).body;
    const entry = () => prisma.journalEntry.findUniqueOrThrow({ where: { id: p.entryId }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    const allocations = () => prisma.paymentAllocation.findMany({ where: { paymentId: p.id }, orderBy: { createdAt: 'asc' } });
    const before = (await fin().get(`${API}/payments/${p.id}`).expect(200)).body;
    const entryBefore = await entry();
    const allocationsBefore = await allocations();
    const entries = await prisma.journalEntry.count();
    const after = (await putPaymentNotes(p.id, { notes: 'After' }).expect(200)).body;
    expect({ ...after, notes: null }).toEqual({ ...before, notes: null });
    expect(await entry()).toEqual(entryBefore);
    expect(await allocations()).toEqual(allocationsBefore);
    expect(await prisma.journalEntry.count()).toBe(entries);
  });

  it('works while the entry waits for approval and once it is posted (no "confirm again", no reason)', async () => {
    const p = (await makePayment({ notes: 'Waiting' }).expect(201)).body;
    expect((await putPaymentNotes(p.id, { notes: 'While waiting' }).expect(200)).body.notes).toBe('While waiting');
    await t.stepUp(DIRECTOR);
    await approve(p.entryId);
    expect((await putPaymentNotes(p.id, { notes: 'After posting' }).expect(200)).body).toMatchObject({ entryStatus: 'posted', notes: 'After posting', amount: '50.00' });
  });

  it('is refused for someone without the permission that creates a payment (404, nothing changes)', async () => {
    const p = (await makePayment({ notes: 'Mine' }).expect(201)).body;
    await putPaymentNotes(p.id, { notes: 'Not yours' }, DIRECTOR).expect(404);
    await putPaymentNotes(p.id, { notes: 'Not yours' }, DEV).expect(404);
    await putPaymentNotes(p.id, { notes: 'Not yours' }, OWNER).expect(404);
    expect(await savedPaymentNotes(p.id)).toBe('Mine');
    expect(await auditRows('finance.payment.notes_updated', p.id)).toHaveLength(0);
  });

  it('refuses a wrong body, a 2001-character note and a card number (400, the old note stays)', async () => {
    const p = (await makePayment({ notes: 'Keep me' }).expect(201)).body;
    await putPaymentNotes(p.id, {}).expect(400);
    await putPaymentNotes(p.id, { notes: 42 }).expect(400);
    await putPaymentNotes(p.id, { notes: 'x', reason: 'not accepted here' }).expect(400);
    await putPaymentNotes(p.id, { notes: 'c'.repeat(2001) }).expect(400);
    await putPaymentNotes(p.id, { notes: CARD }).expect(400);
    expect((await putPaymentNotes(p.id, { notes: 'c'.repeat(2000) }).expect(200)).body.notes).toHaveLength(2000);
    await putPaymentNotes(p.id, { notes: 'Keep me' }).expect(200);
    await t.as(FINANCE).put(`${API}/payments/not-a-uuid/notes`).send({ notes: 'x' }).expect(400);
    await putPaymentNotes(randomUUID(), { notes: 'x' }).expect(404);
  });

  it('writes an audit record that says only that the note changed, never the text', async () => {
    const p = (await makePayment().expect(201)).body;
    await putPaymentNotes(p.id, { notes: `Secret one ${PRIVATE}` }).expect(200);
    await putPaymentNotes(p.id, { notes: `Secret two ${PRIVATE}` }).expect(200);
    await putPaymentNotes(p.id, { notes: '' }).expect(200);
    const rows = await auditRows('finance.payment.notes_updated', p.id);
    expect(rows.map((r) => r.details)).toEqual([{ cleared: false }, { cleared: false }, { cleared: true }]);
    expect(rows.every((r) => r.actorId === ids[FINANCE] && r.targetType === 'payment' && r.outcome === 'success' && r.reason === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(PRIVATE);
  });
});

describe('a payment recorded on a billing invoice keeps its note', () => {
  const pay = (invoiceId: string, over: Record<string, unknown> = {}) =>
    fin().post(`${API}/billing/invoices/${invoiceId}/payments`).send({ requestKey: randomUUID(), bankAccountId: acc['1100'], date: today, amount: '1000.00', method: 'bank_transfer', ...over });

  it('shows the note on the payment list of the invoice, on the billing payment list and on the Module 9 payment', async () => {
    const d = await issued();
    const r = (await pay(d.invoice.id, { notes: '  Part payment, balance next week  ' }).expect(201)).body;
    expect(r.payments).toHaveLength(1);
    expect(r.payments[0].notes).toBe('Part payment, balance next week');
    const id = r.payments[0].id as string;
    expect(await savedPaymentNotes(id)).toBe('Part payment, balance next week');
    const all = (await fin().get(`${API}/billing/payments`).expect(200)).body as Array<{ id: string; notes: string | null }>;
    expect(all.find((x) => x.id === id)?.notes).toBe('Part payment, balance next week');
    expect((await fin().get(`${API}/payments/${id}`).expect(200)).body.notes).toBe('Part payment, balance next week');
    // the same note box on the Module 9 route changes what the billing list shows
    await putPaymentNotes(id, { notes: 'Corrected note' }).expect(200);
    expect(((await fin().get(`${API}/billing/payments`).expect(200)).body as Array<{ id: string; notes: string | null }>).find((x) => x.id === id)?.notes).toBe('Corrected note');
    expect((await detail(d.invoice.id)).payments[0].notes).toBe('Corrected note');
  });

  it('has no note when none is given, and treats a blank note as none', async () => {
    const d = await issued();
    expect((await pay(d.invoice.id).expect(201)).body.payments[0].notes).toBeNull();
    const e = await issued();
    const r = (await pay(e.invoice.id, { notes: '   ' }).expect(201)).body;
    expect(r.payments[0].notes).toBeNull();
    expect(await savedPaymentNotes(r.payments[0].id)).toBeNull();
  });

  it('refuses 2001 characters and a card number (400, no payment recorded), and accepts 2000', async () => {
    const d = await issued();
    const key = randomUUID();
    await pay(d.invoice.id, { requestKey: key, notes: 'a'.repeat(2001) }).expect(400);
    await pay(d.invoice.id, { requestKey: key, notes: CARD }).expect(400);
    expect(await prisma.payment.count({ where: { requestKey: key } })).toBe(0);
    expect((await pay(d.invoice.id, { requestKey: key, notes: 'a'.repeat(2000) }).expect(201)).body.payments[0].notes).toHaveLength(2000);
  });
});

// ================================================================================================================ invoices

describe('an invoice made through Module 9 (POST /invoices) keeps its private note', () => {
  it('has no private note when none is given (null)', async () => {
    const inv = (await makeInvoice().expect(201)).body;
    expect(inv.internalNotes).toBeNull();
    expect(await savedInternal(inv.id)).toBeNull();
  });

  it('saves the private note trimmed, apart from the customer note, on the answer, the single read and the list', async () => {
    const inv = (await makeInvoice({ notes: `For the customer ${PUBLIC}`, internalNotes: `   ${PRIVATE} slow payer   ` }).expect(201)).body;
    expect(inv).toMatchObject({ notes: `For the customer ${PUBLIC}`, internalNotes: `${PRIVATE} slow payer` });
    expect(await savedInternal(inv.id)).toBe(`${PRIVATE} slow payer`);
    expect(await savedCustomerNotes(inv.id)).toBe(`For the customer ${PUBLIC}`);
    expect((await fin().get(`${API}/invoices/${inv.id}`).expect(200)).body.internalNotes).toBe(`${PRIVATE} slow payer`);
    const list = (await fin().get(`${API}/invoices`).query({ pageSize: 200 }).expect(200)).body.items as Array<{ id: string; internalNotes: string | null }>;
    expect(list.find((x) => x.id === inv.id)?.internalNotes).toBe(`${PRIVATE} slow payer`);
  });

  it('treats a blank note as none, accepts 2000 characters, refuses 2001 and a card number', async () => {
    for (const internalNotes of ['', '   ']) expect((await makeInvoice({ internalNotes }).expect(201)).body.internalNotes).toBeNull();
    expect((await makeInvoice({ internalNotes: 'a'.repeat(2000) }).expect(201)).body.internalNotes).toHaveLength(2000);
    const invoices = await prisma.invoice.count();
    expect(JSON.stringify((await makeInvoice({ internalNotes: 'a'.repeat(2001) }).expect(400)).body)).toMatch(/internalNotes/i);
    expect(JSON.stringify((await makeInvoice({ internalNotes: CARD }).expect(400)).body)).toMatch(/card number/i);
    expect(await prisma.invoice.count()).toBe(invoices);
  });

  it('is checked by the database too (invoices_internal_notes_length), even when the API is bypassed', async () => {
    const inv = (await makeInvoice({ internalNotes: 'short' }).expect(201)).body;
    await expect(prisma.$executeRaw`UPDATE invoices SET internal_notes = repeat('x', 2001) WHERE id = ${inv.id}::uuid`).rejects.toThrow(/invoices_internal_notes_length|check constraint/i);
    expect(await savedInternal(inv.id)).toBe('short');
    await prisma.$executeRaw`UPDATE invoices SET internal_notes = repeat('x', 2000) WHERE id = ${inv.id}::uuid`;
    expect(await savedInternal(inv.id)).toHaveLength(2000);
  });

  it('is printed nowhere on the printable invoice, while the customer note is', async () => {
    const inv = (await makeInvoice({ notes: `For the customer ${PUBLIC}`, internalNotes: `${PRIVATE} do not print` }).expect(201)).body;
    const res = await fin().get(`${API}/invoices/${inv.id}/document`).expect(200);
    expect(res.text).toContain(inv.number);
    expect(res.text).toContain(PUBLIC);
    expect(res.text).not.toContain(PRIVATE);
    expect(res.text).not.toContain('do not print');
  });
});

describe('a billing draft keeps its private note', () => {
  it('has no private note when none is given (null), and treats a blank one as none', async () => {
    expect((await draft()).invoice.internalNotes).toBeNull();
    for (const internalNotes of ['', '   ']) {
      const d = await draft({ internalNotes });
      expect(d.invoice.internalNotes).toBeNull();
      expect(await savedInternal(d.invoice.id)).toBeNull();
    }
  });

  it('saves it trimmed on create, apart from the customer note, on the answer, the single read and the list', async () => {
    const d = await draft({ notes: 'Thank you', internalNotes: `  ${PRIVATE} check the scope first  ` });
    expect(d.invoice).toMatchObject({ notes: 'Thank you', internalNotes: `${PRIVATE} check the scope first`, status: 'draft' });
    expect(await savedInternal(d.invoice.id)).toBe(`${PRIVATE} check the scope first`);
    expect((await detail(d.invoice.id)).invoice.internalNotes).toBe(`${PRIVATE} check the scope first`);
    const list = (await fin().get(`${API}/billing/invoices`).query({ pageSize: 200 }).expect(200)).body.items as Array<{ id: string; internalNotes: string | null }>;
    expect(list.find((x) => x.id === d.invoice.id)?.internalNotes).toBe(`${PRIVATE} check the scope first`);
  });

  it('a retried create (same requestKey) returns the same draft with its note and makes no second one', async () => {
    const body = draftBody({ internalNotes: 'Once only' });
    const first = (await fin().post(`${API}/billing/invoices`).send(body).expect(201)).body;
    const again = (await fin().post(`${API}/billing/invoices`).send(body).expect(201)).body;
    expect(again.invoice.id).toBe(first.invoice.id);
    expect(again.invoice.internalNotes).toBe('Once only');
    expect(await prisma.invoice.count({ where: { requestKey: body.requestKey } })).toBe(1);
  });

  it('accepts 2000 characters, refuses 2001 and a card number (400, no draft made)', async () => {
    expect((await draft({ internalNotes: 'a'.repeat(2000) })).invoice.internalNotes).toHaveLength(2000);
    const invoices = await prisma.invoice.count();
    await draftReq({ internalNotes: 'a'.repeat(2001) }).expect(400);
    await draftReq({ internalNotes: CARD }).expect(400);
    await draftReq({ internalNotes: 12345 }).expect(400);
    expect(await prisma.invoice.count()).toBe(invoices);
  });

  it('a recurring invoice keeps the note on its first draft', async () => {
    const d = await draft({ kind: 'recurring', period: 'monthly', periodStart: today, internalNotes: 'Monthly retainer, ask for the PO number' });
    expect(d.invoice.internalNotes).toBe('Monthly retainer, ask for the PO number');
  });

  it('keeps the note when the draft is issued', async () => {
    const d = await issued({ internalNotes: `${PRIVATE} keep through issue` });
    expect(d.invoice).toMatchObject({ status: 'issued', internalNotes: `${PRIVATE} keep through issue` });
    expect(await savedInternal(d.invoice.id)).toBe(`${PRIVATE} keep through issue`);
  });
});

describe('editing a draft (PATCH /billing/invoices/:id)', () => {
  it('leaves the private note as it is when the edit does not mention it, and still replaces the customer note as before', async () => {
    const d = await draft({ notes: 'Customer note one', internalNotes: 'Private one' });
    const id = d.invoice.id as string;
    const r = (await patchDraft(id, { notes: 'Customer note two' }).expect(200)).body;
    expect(r.invoice).toMatchObject({ notes: 'Customer note two', internalNotes: 'Private one' });
    const r2 = (await patchDraft(id).expect(200)).body; // an edit replaces the whole customer-facing content
    expect(r2.invoice.notes).toBeNull();
    expect(r2.invoice.internalNotes).toBe('Private one');
    expect(await savedInternal(id)).toBe('Private one');
    expect(await savedCustomerNotes(id)).toBeNull();
  });

  it('changes the private note when the edit gives a new one (trimmed), and adds one to a draft that had none', async () => {
    const d = await draft({ internalNotes: 'Private one' });
    expect((await patchDraft(d.invoice.id, { internalNotes: '  Private two  ' }).expect(200)).body.invoice.internalNotes).toBe('Private two');
    expect(await savedInternal(d.invoice.id)).toBe('Private two');
    const none = await draft();
    expect((await patchDraft(none.invoice.id, { internalNotes: 'Added later' }).expect(200)).body.invoice.internalNotes).toBe('Added later');
  });

  it('clears the private note when the edit gives a blank one', async () => {
    for (const blank of ['', '   ']) {
      const d = await draft({ internalNotes: 'To be removed' });
      expect((await patchDraft(d.invoice.id, { internalNotes: blank }).expect(200)).body.invoice.internalNotes).toBeNull();
      expect(await savedInternal(d.invoice.id)).toBeNull();
    }
  });

  it('refuses 2001 characters and a card number, and the draft keeps its old content', async () => {
    const d = await draft({ internalNotes: 'Keep me', notes: 'Keep me too' });
    await patchDraft(d.invoice.id, { internalNotes: 'c'.repeat(2001), notes: 'Changed' }).expect(400);
    await patchDraft(d.invoice.id, { internalNotes: CARD, notes: 'Changed' }).expect(400);
    expect(await savedInternal(d.invoice.id)).toBe('Keep me');
    expect(await savedCustomerNotes(d.invoice.id)).toBe('Keep me too');
  });

  it('an issued invoice cannot be edited, and the failed edit changes no note', async () => {
    const d = await issued({ internalNotes: 'Before the edit' });
    const res = await patchDraft(d.invoice.id, { internalNotes: 'Too late' }).expect(409);
    expect(res.body.code).toBe('invalid_transition');
    expect(await savedInternal(d.invoice.id)).toBe('Before the edit');
  });

  it('is refused for a person who may only view billing (404)', async () => {
    const d = await draft({ internalNotes: 'Mine' });
    await patchDraft(d.invoice.id, { internalNotes: 'Not yours' }, DIRECTOR).expect(404);
    await patchDraft(d.invoice.id, { internalNotes: 'Not yours' }, DEV).expect(404);
    expect(await savedInternal(d.invoice.id)).toBe('Mine');
  });
});

describe('PUT /billing/invoices/:id/internal-notes works for an invoice in any state', () => {
  it('sets, changes and clears the note of a draft, and answers with the invoice itself', async () => {
    const d = await draft();
    const id = d.invoice.id as string;
    const set = (await putInternal(id, { notes: '  First note  ' }).expect(200)).body;
    expect(set).toMatchObject({ id, number: d.invoice.number, status: 'draft', internalNotes: 'First note' });
    expect(set.invoice).toBeUndefined(); // the answer is the invoice view, not the detail with payments and reminders
    expect(await savedInternal(id)).toBe('First note');
    expect((await detail(id)).invoice.internalNotes).toBe('First note');
    expect((await putInternal(id, { notes: 'Second note' }).expect(200)).body.internalNotes).toBe('Second note');
    expect((await putInternal(id, { notes: '' }).expect(200)).body.internalNotes).toBeNull();
    expect(await savedInternal(id)).toBeNull();
    await putInternal(id, { notes: 'Again' }).expect(200);
    expect((await putInternal(id, { notes: '   ' }).expect(200)).body.internalNotes).toBeNull();
  });

  it('works on an ISSUED invoice and changes nothing else: amounts, number, status, dates, lines and the ledger entry', async () => {
    const d = await issued({ notes: `Customer note ${PUBLIC}`, internalNotes: `${PRIVATE} before` });
    const id = d.invoice.id as string;
    const row = () => prisma.invoice.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    const entry = () => prisma.journalEntry.findUniqueOrThrow({ where: { id: d.invoice.entryId }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    const rowBefore = await row();
    const entryBefore = await entry();
    const entries = await prisma.journalEntry.count();
    const res = (await putInternal(id, { notes: '  Changed after issue  ' }).expect(200)).body;
    expect(res).toMatchObject({ id, number: d.invoice.number, status: 'issued', total: d.invoice.total, issueDate: d.invoice.issueDate, dueDate: d.invoice.dueDate, entryId: d.invoice.entryId, entryNumber: d.invoice.entryNumber, entryStatus: 'pending_approval', internalNotes: 'Changed after issue', notes: `Customer note ${PUBLIC}` });
    const rowAfter = await row();
    expect({ ...rowAfter, internalNotes: null, updatedAt: null }).toEqual({ ...rowBefore, internalNotes: null, updatedAt: null });
    expect(rowAfter.internalNotes).toBe('Changed after issue');
    expect(await entry()).toEqual(entryBefore);
    expect(await prisma.journalEntry.count()).toBe(entries);
    // cleared again, still issued
    expect((await putInternal(id, { notes: '' }).expect(200)).body).toMatchObject({ status: 'issued', internalNotes: null, number: d.invoice.number });
  });

  it('works on an invoice whose entry is posted, and on a paid invoice', async () => {
    const d = await issued({ lines: [{ description: 'Audit work', quantity: '1', unitPrice: '3000.00' }] });
    const id = d.invoice.id as string;
    await t.stepUp(DIRECTOR);
    await approve(d.invoice.entryId);
    expect((await putInternal(id, { notes: 'Posted note' }).expect(200)).body).toMatchObject({ entryStatus: 'posted', status: 'issued', internalNotes: 'Posted note', total: '3000.00' });
    const key = randomUUID();
    await fin().post(`${API}/billing/invoices/${id}/payments`).send({ requestKey: key, bankAccountId: acc['1100'], date: today, amount: '3000.00', method: 'bank_transfer' }).expect(201);
    await approve((await prisma.payment.findUniqueOrThrow({ where: { requestKey: key } })).journalEntryId!);
    expect((await detail(id)).invoice.status).toBe('paid');
    expect((await putInternal(id, { notes: 'Paid note' }).expect(200)).body).toMatchObject({ status: 'paid', internalNotes: 'Paid note', paid: '3000.00', balance: '0.00' });
    expect(await savedInternal(id)).toBe('Paid note');
  });

  it('works on a cancelled draft and on a cancelled posted invoice', async () => {
    const d = await draft({ internalNotes: 'Before cancel' });
    await fin().post(`${API}/billing/invoices/${d.invoice.id}/cancel`).send({ reason: 'Created by mistake' }).expect(200);
    expect((await putInternal(d.invoice.id, { notes: 'Cancelled draft note' }).expect(200)).body).toMatchObject({ status: 'cancelled', internalNotes: 'Cancelled draft note' });

    const p = await issued({ lines: [{ description: 'Support', quantity: '1', unitPrice: '2000.00' }], internalNotes: 'Before cancel' });
    await t.stepUp(DIRECTOR);
    await approve(p.invoice.entryId);
    await t.stepUp(FINANCE);
    const c = (await fin().post(`${API}/billing/invoices/${p.invoice.id}/cancel`).send({ reason: 'Client cancelled the order' }).expect(200)).body;
    expect(c.invoice).toMatchObject({ status: 'cancelled', cancelEntryStatus: 'pending_approval' });
    const entries = await prisma.journalEntry.count();
    const res = (await putInternal(p.invoice.id, { notes: 'Cancelled and reversed' }).expect(200)).body;
    expect(res).toMatchObject({ status: 'cancelled', internalNotes: 'Cancelled and reversed', cancelEntryNumber: c.invoice.cancelEntryNumber, cancelEntryStatus: 'pending_approval', total: '2000.00' });
    expect(await prisma.journalEntry.count()).toBe(entries);
  });

  it('the database rule that protects an issued invoice does not guard the private note (but still guards the amounts)', async () => {
    const d = await issued({ internalNotes: 'Before' });
    const id = d.invoice.id as string;
    await prisma.invoice.update({ where: { id }, data: { internalNotes: 'Edited at the database' } });
    expect(await savedInternal(id)).toBe('Edited at the database');
    await expect(prisma.invoice.update({ where: { id }, data: { total: '1.00' } })).rejects.toThrow(/invoice_issued/);
    await expect(prisma.$executeRaw`UPDATE invoices SET internal_notes = repeat('x', 2001) WHERE id = ${id}::uuid`).rejects.toThrow(/invoices_internal_notes_length|check constraint/i);
    expect(await savedInternal(id)).toBe('Edited at the database');
  });

  it('is refused for someone who may not manage billing (404, nothing changes)', async () => {
    const d = await issued({ internalNotes: 'Mine' });
    await putInternal(d.invoice.id, { notes: 'Not yours' }, DIRECTOR).expect(404); // the Director views billing but does not manage it
    await putInternal(d.invoice.id, { notes: 'Not yours' }, OWNER).expect(404);
    await putInternal(d.invoice.id, { notes: 'Not yours' }, DEV).expect(404);
    expect(await savedInternal(d.invoice.id)).toBe('Mine');
    expect(await auditRows('billing.invoice.internal_notes_updated', d.invoice.number)).toHaveLength(0);
  });

  it('refuses a wrong body, a 2001-character note and a card number (400, the old note stays)', async () => {
    const d = await issued({ internalNotes: 'Keep me' });
    const id = d.invoice.id as string;
    await putInternal(id, {}).expect(400);
    await putInternal(id, { notes: 42 }).expect(400);
    await putInternal(id, { notes: 'x', reason: 'not accepted here' }).expect(400);
    await putInternal(id, { notes: 'c'.repeat(2001) }).expect(400);
    await putInternal(id, { notes: CARD }).expect(400);
    expect(await savedInternal(id)).toBe('Keep me');
    expect((await putInternal(id, { notes: 'c'.repeat(2000) }).expect(200)).body.internalNotes).toHaveLength(2000);
    await t.as(FINANCE).put(`${API}/billing/invoices/not-a-uuid/internal-notes`).send({ notes: 'x' }).expect(400);
    await putInternal(randomUUID(), { notes: 'x' }).expect(404);
  });

  it('writes an audit record that says only that the note changed, never the text', async () => {
    const d = await draft();
    await putInternal(d.invoice.id, { notes: `Secret one ${PRIVATE}` }).expect(200);
    await putInternal(d.invoice.id, { notes: `Secret two ${PRIVATE}` }).expect(200);
    await putInternal(d.invoice.id, { notes: '' }).expect(200);
    const rows = await auditRows('billing.invoice.internal_notes_updated', d.invoice.number);
    expect(rows.map((r) => r.details)).toEqual([{ cleared: false }, { cleared: false }, { cleared: true }]);
    expect(rows.every((r) => r.actorId === ids[FINANCE] && r.targetType === 'invoice' && r.outcome === 'success' && r.reason === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(PRIVATE);
  });
});

describe('the private note is for our team: staff can see it', () => {
  it('shows it to finance and to the viewers of billing, on the single read and in the list, and not to someone without billing access', async () => {
    const d = await issued({ internalNotes: `${PRIVATE} staff can read this` });
    const id = d.invoice.id as string;
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      expect((await detail(id, who)).invoice.internalNotes, who).toBe(`${PRIVATE} staff can read this`);
      const list = (await t.as(who).get(`${API}/billing/invoices`).query({ pageSize: 200 }).expect(200)).body.items as Array<{ id: string; internalNotes: string | null }>;
      expect(list.find((x) => x.id === id)?.internalNotes, who).toBe(`${PRIVATE} staff can read this`);
    }
    await t.as(DEV).get(`${API}/billing/invoices/${id}`).expect(404);
  });
});

// ============================================================================================ nothing private reaches a customer

describe('the private note never reaches the customer; the customer note still does', () => {
  const PRIVATE_TEXT = `${PRIVATE} slow payer, do not chase before Friday`;
  const PUBLIC_TEXT = `Payment within 14 days please ${PUBLIC}`;
  const documentOf = async (id: string) => {
    const res = await fin().get(`${API}/billing/invoices/${id}/document`).expect(200);
    expect(res.headers['content-type']).toContain('text/html');
    return res.text;
  };
  const expectCustomerSafe = (text: string, what: string) => {
    expect(text, what).not.toContain(PRIVATE);
    expect(text, what).not.toContain('slow payer');
  };

  it('is not on the printable invoice at any stage (draft, issued, posted, cancelled), but the customer note is', async () => {
    const d = await draft({ notes: PUBLIC_TEXT, internalNotes: PRIVATE_TEXT });
    const id = d.invoice.id as string;
    let html = await documentOf(id);
    expect(html).toContain(PUBLIC);
    expectCustomerSafe(html, 'draft');
    await fin().post(`${API}/billing/invoices/${id}/issue`).send({}).expect(200);
    html = await documentOf(id);
    expect(html).toContain(PUBLIC);
    expectCustomerSafe(html, 'issued');
    await putInternal(id, { notes: `${PRIVATE_TEXT} (changed after issue)` }).expect(200);
    html = await documentOf(id);
    expect(html).toContain(PUBLIC);
    expectCustomerSafe(html, 'issued, note changed');
    const entryId = (await detail(id)).invoice.entryId as string;
    await t.stepUp(DIRECTOR);
    await approve(entryId);
    await t.stepUp(FINANCE);
    await fin().post(`${API}/billing/invoices/${id}/cancel`).send({ reason: 'Client cancelled the order' }).expect(200);
    html = await documentOf(id);
    expect(html).toContain(PUBLIC);
    expectCustomerSafe(html, 'cancelled');
    // staff still see it
    expect((await detail(id)).invoice.internalNotes).toBe(`${PRIVATE_TEXT} (changed after issue)`);
  });

  it('is not in the invoice email or the reminder email to the customer, but the customer note is on the invoice', async () => {
    await drain(); // approvals made so far are handled while customer emails are still off: they queue no email
    const current = (await t.as(DIRECTOR).get(`${API}/settings/modules/billing`).expect(200)).body;
    const ok = await billingSettings({ company: { ...current.value.company, legalName: 'Test Company (Pvt) Ltd', paymentDetails: 'Bank: Test Bank' }, customerEmails: { enabled: true, fromAddress: 'billing@company.test', replyTo: 'accounts@company.test' } });
    expect(ok.status).toBe(200);
    t.mailer.clear();
    const d = await issued({ termsDays: 5, notes: PUBLIC_TEXT, internalNotes: PRIVATE_TEXT });
    await t.stepUp(DIRECTOR);
    await approve(d.invoice.entryId);
    await drain(); // the approval queues the invoice email
    expect(await prisma.billingCustomerEmail.count({ where: { invoiceId: d.invoice.id, kind: 'invoice' } })).toBe(1);
    expect(await mail.drain()).toMatchObject({ sent: 1 });
    const invoiceEmail = t.mailer.sent.find((m) => m.to === CLIENT_EMAIL && m.subject.includes(d.invoice.number))!;
    expect(invoiceEmail, 'the invoice email was sent').toBeDefined();
    expect(invoiceEmail.html).toContain(PUBLIC); // the customer note is printed on the invoice
    expectCustomerSafe(JSON.stringify(invoiceEmail), 'invoice email');

    // a staff change of the private note after the email changes nothing for the customer
    await putInternal(d.invoice.id, { notes: `${PRIVATE_TEXT} (later)` }).expect(200);

    // the reminder on the due date
    await daily.runReminders(d.invoice.dueDate);
    await mail.drain();
    const reminder = t.mailer.sent.find((m) => m.to === CLIENT_EMAIL && m.subject.startsWith('Reminder'));
    expect(reminder, 'a reminder email was sent').toBeDefined();
    expect(reminder!.text).toContain(d.invoice.number);
    for (const m of t.mailer.sent) expectCustomerSafe(JSON.stringify(m), `email "${m.subject}"`);

    // no email row, note or error text anywhere keeps the private words either
    expect(await countLike('billing_customer_emails', ['note', 'last_error'], PRIVATE)).toBe(0);
  });

  it('is not in the CSV export of invoices', async () => {
    await t.stepUp(DIRECTOR);
    const res = await t.as(DIRECTOR).get(`${API}/billing/invoices/export`).expect(200);
    expect(res.text.split('\r\n').length).toBeGreaterThan(5); // invoices with private notes are among the rows
    expectCustomerSafe(res.text, 'invoice export');
  });

  it('is in no audit record, no event and no notification (only in the invoice itself)', async () => {
    expect(await prisma.invoice.count({ where: { internalNotes: { contains: PRIVATE } } })).toBeGreaterThan(5);
    expect(await countLike('audit_log', ['details', 'reason', 'target_id'], PRIVATE)).toBe(0);
    expect(await countLike('outbox_events', ['payload'], PRIVATE)).toBe(0);
    expect(await countLike('notifications', ['title', 'body'], PRIVATE)).toBe(0);
  });
});
