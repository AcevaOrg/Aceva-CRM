import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The manual finance workflow (docs/FINANCE-MODULE.md), which is what a real server runs: daily records, invoices, bills and
 * payments never post to the books by themselves; the Finance Manager finalizes ordinary entries alone and the Director approves
 * large ones, capital and loans; financial statements are prepared by hand.
 */
const DIRECTOR = 'ACV-0003';
const FINANCE = 'ACV-0010';
const API = '/api/v1';

let t: TestApp;
let prisma: PrismaClient;
const acc: Record<string, string> = {};

const finance = () => t.as(FINANCE);
const entry = (amount: string, extra: Record<string, unknown> = {}, debit = '5200', credit = '1100') => ({
  date: '2026-10-15',
  description: 'Manual entry',
  lines: [
    { accountId: acc[debit], debit: amount },
    { accountId: acc[credit], credit: amount },
  ],
  ...extra,
});
const entryCount = () => prisma.journalEntry.count();

async function client(name: string): Promise<string> {
  const r = await finance().post(`${API}/parties`).send({ kind: 'client', name, currency: 'PKR' }).expect(201);
  return r.body.id;
}
async function vendor(name: string): Promise<string> {
  const r = await finance().post(`${API}/parties`).send({ kind: 'vendor', name, currency: 'PKR' }).expect(201);
  return r.body.id;
}
async function dailyRecord(body: Record<string, unknown>): Promise<{ id: string; number: string }> {
  const r = await finance().post(`${API}/daily-expenses`).send(body).expect(201);
  return r.body;
}
const pdf = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');

beforeAll(async () => {
  t = await createTestApp({ financeWorkflow: 'manual' });
  await t.signInAll();
  prisma = createTestPrisma();
  for (const a of await prisma.ledgerAccount.findMany()) acc[a.code] = a.id;
}, 180000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('general ledger', () => {
  it('keeps an unbalanced draft but never finalizes it', async () => {
    const draft = await finance()
      .post(`${API}/journal-entries`)
      .send({ date: '2026-10-15', description: 'Half typed', lines: [{ accountId: acc['5200'], debit: '100' }, { accountId: acc['1100'], credit: '40' }] })
      .expect(201);
    expect(draft.body.status).toBe('draft');
    const submitted = await finance().post(`${API}/journal-entries/${draft.body.id}/submit`);
    expect(submitted.status).toBeGreaterThanOrEqual(400);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: draft.body.id } })).status).toBe('draft');
  });

  it('lets the Finance Manager finalize an ordinary entry alone, and records who did', async () => {
    const r = await finance().post(`${API}/journal-entries`).send(entry('1500', { submit: true })).expect(201);
    expect(r.body.status).toBe('posted');
    expect(r.body.finalizedByEmpId).toBe(FINANCE);
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.finalized' } })).toBeGreaterThan(0);
  });

  it('sends a large entry, or one touching share capital, to the Director', async () => {
    const large = await finance().post(`${API}/journal-entries`).send(entry('60000', { submit: true })).expect(201);
    expect(large.body.status).toBe('pending_approval');
    const capital = await finance().post(`${API}/journal-entries`).send(entry('100', { submit: true }, '1100', '3100')).expect(201);
    expect(capital.body.status).toBe('pending_approval');
    await t.stepUp(DIRECTOR);
    const approved = await t.as(DIRECTOR).post(`${API}/journal-entries/${large.body.id}/approve`).send({}).expect(200);
    expect(approved.body.status).toBe('posted');
  });

  it('keeps the account type of a line and finds entries by it, by title and by date', async () => {
    const r = await finance()
      .post(`${API}/journal-entries`)
      .send({
        date: '2026-09-03',
        description: 'Stationery for the office',
        lines: [
          { accountId: acc['5200'], debit: '250', accountType: 'asset' },
          { accountId: acc['1100'], credit: '250' },
        ],
        submit: true,
      })
      .expect(201);
    expect(r.body.lines[0].accountType).toBe('asset');
    const found = await finance().get(`${API}/journal-entries?from=2026-09-01&to=2026-09-30&q=stationery`).expect(200);
    expect(found.body.items.map((e: { id: string }) => e.id)).toContain(r.body.id);
    const byAccount = await finance().get(`${API}/journal-entries?from=2026-09-01&to=2026-09-30&q=Office%20expenses`).expect(200);
    expect(byAccount.body.items.map((e: { id: string }) => e.id)).toContain(r.body.id);
  });

  it('deletes a draft, and never a posted entry', async () => {
    const draft = await finance().post(`${API}/journal-entries`).send(entry('10')).expect(201);
    await finance().delete(`${API}/journal-entries/${draft.body.id}`).expect(200);
    const list = await finance().get(`${API}/journal-entries?from=2026-10-01&to=2026-10-31&status=all&pageSize=100`).expect(200);
    expect(list.body.items.map((e: { id: string }) => e.id)).not.toContain(draft.body.id);
    const posted = await finance().post(`${API}/journal-entries`).send(entry('10', { submit: true })).expect(201);
    const refused = await finance().delete(`${API}/journal-entries/${posted.body.id}`);
    expect(refused.status).toBe(409);
  });

  it('lets a wrong file be taken off a draft, and never off a finalized entry', async () => {
    const draft = await finance().post(`${API}/journal-entries`).send(entry('20')).expect(201);
    const attach = async () => (await finance().post(`${API}/receipts/journal-entries/${draft.body.id}`).attach('file', pdf, 'proof.pdf').expect(201)).body.id as string;
    const wrong = await attach();
    await finance().delete(`${API}/receipts/${wrong}`).expect(200);
    const kept = await attach();
    await finance().post(`${API}/journal-entries/${draft.body.id}/submit`).send({}).expect(200);
    const refused = await finance().delete(`${API}/receipts/${kept}`).expect(409);
    expect(refused.body.code).toBe('file_is_kept');
    const shown = await finance().get(`${API}/journal-entries/${draft.body.id}`).expect(200);
    expect(shown.body.receipts.map((r: { id: string }) => r.id)).toEqual([kept]);
  });

  it('links an entry to its daily record and stops a second entry for it by mistake', async () => {
    const record = await dailyRecord({ date: '2026-10-05', title: 'Printer ink', amount: '900' });
    const first = await finance().post(`${API}/journal-entries`).send(entry('900', { links: [{ type: 'daily_record', id: record.id }] })).expect(201);
    expect(first.body.links).toMatchObject([{ type: 'daily_record', recordId: record.id, reference: record.number }]);
    const again = await finance().post(`${API}/journal-entries`).send(entry('900', { links: [{ type: 'daily_record', id: record.id }] }));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('already_posted');
    await finance().post(`${API}/journal-entries`).send(entry('900', { links: [{ type: 'daily_record', id: record.id }], confirmDuplicate: true })).expect(201);
    const linkable = await finance().get(`${API}/journal-entries/linkable?type=daily_record&q=Printer`).expect(200);
    expect(linkable.body[0].postedIn.length).toBe(2);
  });
});

describe('daily records', () => {
  it('records money in and out without touching the books, with monthly totals', async () => {
    const before = await entryCount();
    await dailyRecord({ date: '2026-08-03', title: 'Sale', amount: '5000', type: 'income', category: 'Sales' });
    await dailyRecord({ date: '2026-08-04', title: 'Rent', amount: '3000', category: 'Rent' });
    await dailyRecord({ date: '2026-08-09', title: 'Internet', amount: '700', paymentStatus: 'unpaid', category: 'Utilities' });
    expect(await entryCount()).toBe(before);

    const r = await finance().get(`${API}/daily-expenses/records?from=2026-08-01&to=2026-08-31`).expect(200);
    expect(r.body.totals).toMatchObject({ income: '5000.00', expense: '3700.00' });
    const onlyUnpaid = await finance().get(`${API}/daily-expenses/records?from=2026-08-01&to=2026-08-31&status=unpaid`).expect(200);
    expect(onlyUnpaid.body.items.map((x: { title: string }) => x.title)).toEqual(['Internet']);
    const months = await finance().get(`${API}/daily-expenses/months`).expect(200);
    expect(months.body.map((m: { month: string }) => m.month)).toContain('2026-08');
    const refused = await finance().post(`${API}/daily-expenses/months/2026-08/record`).send({ accountId: acc['5200'], paidFromAccountId: acc['1100'] });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await entryCount()).toBe(before);
  });

  it('does not ask for daily records in the month close', async () => {
    const r = await finance().get(`${API}/periods/2026-08`).expect(200);
    expect(r.body.checklist.map((c: { key: string }) => c.key)).not.toContain('daily_expenses_recorded');
  });
});

describe('invoices', () => {
  it('issues, takes a payment, takes it back and keeps a file, all without a journal entry', async () => {
    const before = await entryCount();
    const partyId = await client('Manual client');
    const created = await finance()
      .post(`${API}/billing/invoices`)
      .send({ requestKey: randomUUID(), partyId, issueDate: '2026-10-02', termsDays: 14, description: 'Website work', lines: [{ description: 'Design', quantity: '1', unitPrice: '8000' }] })
      .expect(201);
    const id = created.body.invoice.id as string;
    const issued = await finance().post(`${API}/billing/invoices/${id}/issue`).send({ issueDate: '2026-10-02' }).expect(200);
    expect(issued.body.invoice.status).not.toBe('draft');
    expect(await entryCount()).toBe(before);

    const edited = await finance()
      .patch(`${API}/billing/invoices/${id}`)
      .send({ partyId, issueDate: '2026-10-02', termsDays: 14, description: 'Website and logo work', lines: [{ description: 'Design', quantity: '1', unitPrice: '9000' }] })
      .expect(200);
    expect(edited.body.invoice).toMatchObject({ total: '9000.00', description: 'Website and logo work' });

    const paid = await finance()
      .post(`${API}/billing/invoices/${id}/payments`)
      .send({ requestKey: randomUUID(), date: '2026-10-05', amount: '9000', method: 'cash' })
      .expect(201);
    expect(paid.body.invoice).toMatchObject({ status: 'paid', paidOn: '2026-10-05', paymentMethod: 'cash' });
    expect(await entryCount()).toBe(before);

    const payment = await prisma.payment.findFirstOrThrow({ where: { allocations: { some: { invoiceId: id } }, removedAt: null } });
    const unpaid = await finance().post(`${API}/billing/invoices/${id}/payments/${payment.id}/remove`).send({ reason: 'Recorded on the wrong invoice' }).expect(200);
    expect(unpaid.body.invoice.status).not.toBe('paid');
    expect(unpaid.body.invoice.balance).toBe('9000.00');
    expect(unpaid.body.payments).toEqual([]);

    const attached = await finance().post(`${API}/billing/invoices/${id}/attachments`).attach('file', pdf, 'signed.pdf').expect(201);
    expect(attached.body.invoice.attachments).toHaveLength(1);
    await finance().get(`${API}/billing/invoices/${id}/attachments/${attached.body.invoice.attachments[0].id}`).expect(200);
    const detached = await finance().delete(`${API}/billing/invoices/${id}/attachments/${attached.body.invoice.attachments[0].id}`).expect(200);
    expect(detached.body.invoice.attachments).toHaveLength(0);
  });
});

describe('bills', () => {
  it('adds, changes, pays, unpays and deletes a bill without a journal entry', async () => {
    const before = await entryCount();
    const partyId = await vendor('Manual vendor');
    const bill = await finance()
      .post(`${API}/bills`)
      .send({ partyId, billDate: '2026-10-01', dueDate: '2026-10-20', description: 'Electricity', total: '4000', category: 'Utilities' })
      .expect(201);
    expect(bill.body).toMatchObject({ category: 'Utilities', accountId: null });
    const changed = await finance()
      .patch(`${API}/bills/${bill.body.id}`)
      .send({ partyId, billDate: '2026-10-01', dueDate: '2026-10-25', description: 'Electricity October', total: '4500', category: 'Utilities' })
      .expect(200);
    expect(changed.body.total).toBe('4500.00');

    const payment = await finance()
      .post(`${API}/payments`)
      .send({ direction: 'made', partyId, paymentDate: '2026-10-10', amount: '4500', method: 'bank transfer', allocations: [{ billId: bill.body.id, amount: '4500' }] })
      .expect(201);
    expect(payment.body.bankAccountId).toBeNull();
    const paid = await finance().get(`${API}/bills/${bill.body.id}`).expect(200);
    expect(paid.body).toMatchObject({ status: 'paid', paidOn: '2026-10-10' });
    await finance().post(`${API}/payments/${payment.body.id}/remove`).send({ reason: 'Paid another bill' }).expect(200);
    expect((await finance().get(`${API}/bills/${bill.body.id}`).expect(200)).body.status).toBe('unpaid');

    await finance().post(`${API}/bills/${bill.body.id}/cancel`).send({ reason: 'Entered twice' }).expect(200);
    const list = await finance().get(`${API}/bills?pageSize=100`).expect(200);
    expect(list.body.items.map((b: { id: string }) => b.id)).not.toContain(bill.body.id);
    expect(await entryCount()).toBe(before);
  });
});

describe('subscriptions', () => {
  it('lets the Finance Manager add, change, cost and delete a subscription', async () => {
    const before = await entryCount();
    const created = await finance()
      .post(`${API}/billing/subscriptions`)
      .send({
        vendor: 'Provider', product: 'Toolbox', category: 'dev_tools', ownerEmpId: FINANCE, plan: 'Team', cost: '6000', period: 'custom', customMonths: 6,
        renewalDate: '2026-12-20', alertDaysBefore: 7, description: 'Build tools', startDate: '2026-06-20', paymentStatus: 'unpaid', paymentMethod: 'card',
      })
      .expect(201);
    expect(created.body).toMatchObject({ customMonths: 6, monthlyCost: '1000.00', annualCost: '12000.00', paymentStatus: 'unpaid' });
    const changed = await finance().patch(`${API}/billing/subscriptions/${created.body.id}`).send({ cost: '9000', plan: 'Business' }).expect(200);
    expect(changed.body).toMatchObject({ plan: 'Business', monthlyCost: '1500.00' });
    const costed = await finance()
      .put(`${API}/billing/subscriptions/${created.body.id}/costs/2026-10`)
      .send({ amount: '9000', estimated: true, paymentStatus: 'paid', paidOn: '2026-10-03', paymentMethod: 'card' })
      .expect(200);
    expect(costed.body.costs[0]).toMatchObject({ paymentStatus: 'paid', paidOn: '2026-10-03' });
    await finance().delete(`${API}/billing/subscriptions/${created.body.id}/costs/2026-10`).expect(200);
    await finance().delete(`${API}/billing/subscriptions/${created.body.id}`).expect(200);
    const list = await finance().get(`${API}/billing/subscriptions`).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(created.body.id);
    expect(await entryCount()).toBe(before);
  });
});

describe('financial statements', () => {
  const balanceSheet = (equity: string) => ({
    title: 'Balance sheet, September 2026',
    from: '2026-09-01',
    to: '2026-09-30',
    lines: [
      { section: 'cash_equivalents', title: 'Cash at bank', amount: '10000' },
      { section: 'accounts_payable', title: 'Suppliers', amount: '4000' },
      { section: 'share_capital', title: 'Share capital', amount: equity },
    ],
  });

  it('adds nothing by itself, shows a difference, and only finalizes a balanced sheet', async () => {
    const empty = await finance().post(`${API}/finance-statements`).send({ type: 'income', title: 'September', from: '2026-09-01', to: '2026-09-30', lines: [] }).expect(201);
    expect(empty.body.lines).toEqual([]);
    await finance().delete(`${API}/finance-statements/${empty.body.id}`).expect(200);

    const sheet = await finance().post(`${API}/finance-statements`).send({ type: 'balance-sheet', ...balanceSheet('5000') }).expect(201);
    expect(sheet.body.totals).toMatchObject({ balanced: false, results: { difference: '1000.00' } });
    const refused = await finance().post(`${API}/finance-statements/${sheet.body.id}/finalize`).send({});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('unbalanced_statement');

    const fixed = await finance().put(`${API}/finance-statements/${sheet.body.id}`).send({ version: sheet.body.version, ...balanceSheet('6000') }).expect(200);
    expect(fixed.body.totals.balanced).toBe(true);
    const stale = await finance().put(`${API}/finance-statements/${sheet.body.id}`).send({ version: sheet.body.version, ...balanceSheet('6000') });
    expect(stale.status).toBe(409);
    const final = await finance().post(`${API}/finance-statements/${sheet.body.id}/finalize`).send({}).expect(200);
    expect(final.body.status).toBe('final');
    const locked = await finance().put(`${API}/finance-statements/${sheet.body.id}`).send({ version: final.body.version, ...balanceSheet('6000') });
    expect(locked.status).toBe(409);
    await finance().delete(`${API}/finance-statements/${sheet.body.id}`).expect(409);

    const insights = await finance().get(`${API}/finance-statements/insights?view=month`).expect(200);
    const september = insights.body.buckets.find((b: { key: string }) => b.key === '2026-09');
    expect(september.position).toMatchObject({ assets: '10000.00', liabilities: '4000.00', equity: '6000.00', balanced: true });

    const reopened = await finance().post(`${API}/finance-statements/${sheet.body.id}/reopen`).send({ reason: 'A supplier was missed' }).expect(200);
    expect(reopened.body.status).toBe('draft');
    expect(reopened.body.history.length).toBeGreaterThanOrEqual(4);
  });

  it('shows what the ledger holds for the period, for picking lines', async () => {
    const r = await finance().get(`${API}/finance-statements/reference?from=2026-09-01&to=2026-09-30`).expect(200);
    expect(r.body.accounts.map((a: { code: string }) => a.code)).toContain('5200');
    expect(r.body.lines.length).toBeGreaterThan(0);
    const line = r.body.lines[0];
    const made = await finance()
      .post(`${API}/finance-statements`)
      .send({ type: 'income', title: 'September', from: '2026-09-01', to: '2026-09-30', lines: [{ section: 'operating_expense', title: line.description, amount: '250', accountId: line.accountId, journalLineId: line.journalLineId }] })
      .expect(201);
    expect(made.body.lines[0]).toMatchObject({ entryNumber: line.entryNumber, accountCode: line.accountCode });
    expect(made.body.totals.results.netProfit).toBe('-250.00');
  });

  it('is hidden from people without finance access', async () => {
    await t.as('ACV-0006').get(`${API}/finance-statements`).expect(404);
    await t.as(DIRECTOR).get(`${API}/finance-statements`).expect(200);
  });
});

describe('changing and deleting a finalized entry', () => {
  const finalized = async (amount: string, extra: Record<string, unknown> = {}) =>
    (await finance().post(`${API}/journal-entries`).send(entry(amount, { submit: true, ...extra })).expect(201)).body as { id: string; number: string; status: string; canChange: boolean };
  const act = (id: string, action: 'reopen' | 'delete', reason = 'Wrong amount entered') => finance().post(`${API}/journal-entries/${id}/${action}`).send({ reason });
  const shown = async (id: string) => (await finance().get(`${API}/journal-entries/${id}`).expect(200)).body;
  const posted = async () =>
    ((await finance().get(`${API}/journal-entries?from=2026-08-01&to=2026-10-31&status=posted&pageSize=100`).expect(200)).body.items as Array<{ id: string }>).map((e) => e.id);

  it('opens one again as a draft, keeps what it said, and finalizes the change', async () => {
    const first = await finalized('1234');
    expect(first.canChange).toBe(true);
    await act(first.id, 'reopen', 'no').expect(400);
    const opened = (await act(first.id, 'reopen').expect(200)).body;
    expect(opened.status).toBe('draft');
    expect(opened.finalizedByEmpId).toBeNull();
    expect(await posted()).not.toContain(first.id); // out of the books until finalized again
    const event = opened.events.find((h: { action: string }) => h.action === 'reopened');
    expect(event.note).toContain('Wrong amount entered');
    expect(event.note).toContain('1234.00');
    const audit = await prisma.auditLog.findMany({ where: { action: 'finance.entry.reopened', targetId: first.number } });
    expect(audit).toHaveLength(1);
    expect(audit[0].reason).toBe('Wrong amount entered');
    expect(JSON.stringify(audit[0].details)).not.toContain('1234');

    await finance().patch(`${API}/journal-entries/${first.id}`).send(entry('4321')).expect(200);
    await finance().post(`${API}/journal-entries/${first.id}/submit`).send({}).expect(200);
    const after = await shown(first.id);
    expect(after.status).toBe('posted');
    expect(after.total).toBe('4321.00');
    expect(after.number).toBe(first.number);
  });

  it('deletes one: it leaves the books, and the record and reason are kept', async () => {
    const e = await finalized('75');
    await act(e.id, 'delete', 'Entered twice').expect(200);
    await finance().get(`${API}/journal-entries/${e.id}`).expect(404);
    expect(await posted()).not.toContain(e.id);
    const row = await prisma.journalEntry.findUniqueOrThrow({ where: { id: e.id }, include: { lines: true } });
    expect(row.removedAt).not.toBeNull();
    expect(row.rejectedReason).toBe('Deleted: Entered twice');
    expect(row.lines).toHaveLength(2);
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.deleted', targetId: e.number, reason: 'Entered twice' } })).toBe(1);
  });

  it('is for the Finance duty: someone without it can neither edit nor delete', async () => {
    const e = await finalized('30');
    for (const action of ['reopen', 'delete'] as const) {
      const res = await t.as(DIRECTOR).post(`${API}/journal-entries/${e.id}/${action}`).send({ reason: 'Not mine to change' });
      expect([403, 404]).toContain(res.status);
    }
    const seen = (await t.as(DIRECTOR).get(`${API}/journal-entries/${e.id}`).expect(200)).body;
    expect([seen.canEdit, seen.canChange]).toEqual([false, false]);
    expect((await shown(e.id)).status).toBe('posted');
  });

  describe('an entry another person made', () => {
    // The Director holds the Finance duty here, as on the live site (the Finance person made the entries).
    let dutyRow: { id: string } | undefined;
    beforeAll(async () => {
      const [director, duty] = await Promise.all([
        prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } }),
        prisma.duty.findUniqueOrThrow({ where: { key: 'finance' }, select: { id: true } }),
      ]);
      dutyRow = await prisma.employeeDuty.create({ data: { employeeId: director.id, dutyId: duty.id, reason: 'Test: the Director edits entries' }, select: { id: true } });
    });
    afterAll(async () => {
      if (dutyRow) await prisma.employeeDuty.update({ where: { id: dutyRow.id }, data: { endedAt: new Date() } });
    });
    const director = () => t.as(DIRECTOR);
    const directorView = async (id: string) => (await director().get(`${API}/journal-entries/${id}`).expect(200)).body;

    it('can be edited by someone else with the Finance duty, who becomes its maker; deleting stays with the maker', async () => {
      const e = await finalized('210');
      const before = await directorView(e.id);
      expect([before.canEdit, before.canChange]).toEqual([true, false]);
      expect((await director().post(`${API}/journal-entries/${e.id}/delete`).send({ reason: 'Not mine to delete' }).expect(403)).body.code).toBe('not_maker');
      expect((await shown(e.id)).status).toBe('posted');

      await director().post(`${API}/journal-entries/${e.id}/reopen`).send({ reason: undefined }).expect(400);
      const opened = (await director().post(`${API}/journal-entries/${e.id}/reopen`).send({ reason: 'Wrong account used' }).expect(200)).body;
      expect(opened.status).toBe('draft');
      expect(opened.makerEmpId).toBe(DIRECTOR);
      const event = opened.events.find((h: { action: string }) => h.action === 'reopened');
      expect(event).toMatchObject({ byEmpId: DIRECTOR });
      expect(event.note).toContain('Wrong account used');
      expect(event.note).toContain('Made by');
      expect(event.note).toContain(FINANCE);
      expect(event.note).toContain('210.00');
      const audit = await prisma.auditLog.findMany({ where: { action: 'finance.entry.reopened', targetId: e.number } });
      expect(audit).toHaveLength(1);
      expect(audit[0].details).toMatchObject({ was: 'posted', madeBy: FINANCE });

      // The first maker no longer owns the draft: only the person who opened it changes and finalizes it.
      expect((await finance().patch(`${API}/journal-entries/${e.id}`).send(entry('999')).expect(403)).body.code).toBe('not_maker');
      await director().patch(`${API}/journal-entries/${e.id}`).send(entry('220')).expect(200);
      const done = (await director().post(`${API}/journal-entries/${e.id}/submit`).send({}).expect(200)).body;
      expect(done.status).toBe('posted');
      expect(done.total).toBe('220.00');
      expect(done.number).toBe(e.number);
    });

    it('goes to the Owner when the Director edits an entry the Director had approved', async () => {
      const large = await finalized('70000');
      await t.stepUp(DIRECTOR);
      await director().post(`${API}/journal-entries/${large.id}/approve`).send({}).expect(200);
      await director().post(`${API}/journal-entries/${large.id}/reopen`).send({ reason: 'The amount was wrong' }).expect(200);
      await director().patch(`${API}/journal-entries/${large.id}`).send(entry('80000')).expect(200);
      const again = (await director().post(`${API}/journal-entries/${large.id}/submit`).send({}).expect(200)).body;
      expect(again.status).toBe('pending_approval');
      expect(again.requiredLevel).toBe(1); // an entry the Director made is approved one level up, never by the Director
      expect((await directorView(large.id)).canApprove).toBe(false);
    });

    it('cannot be opened again in a closed month, once reversed, or when a bank line is matched: Reverse stays for those', async () => {
      const e = await finalized('90', { date: '2026-09-10' });
      expect((await directorView(e.id)).canEdit).toBe(true);
      const [maker, approver] = await Promise.all([FINANCE, DIRECTOR].map((empId) => prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })));
      await prisma.$transaction([
        prisma.financePeriod.create({
          data: { month: '2026-09', status: 'closed', closeRequestedBy: maker.id, closeRequestedAt: new Date('2026-10-05T09:00:00Z'), closedBy: approver.id, closedAt: new Date('2026-10-06T09:00:00Z') },
        }),
        prisma.financePeriodEvent.create({ data: { month: '2026-09', action: 'close_approved', actorId: approver.id } }),
      ]);
      const closed = await directorView(e.id);
      expect([closed.canEdit, closed.canChange]).toEqual([false, false]);
      expect((await director().post(`${API}/journal-entries/${e.id}/reopen`).send({ reason: 'Too late for this' }).expect(409)).body.code).toBe('period_closed');

      const reversed = await finalized('91');
      const reversal = (await finance().post(`${API}/journal-entries/${reversed.id}/reverse`).send({ reason: 'Wrong account' }).expect(201)).body;
      await finance().post(`${API}/journal-entries/${reversal.id}/submit`).send({}).expect(200);
      expect((await directorView(reversed.id)).canEdit).toBe(false);
      expect((await director().post(`${API}/journal-entries/${reversed.id}/reopen`).send({ reason: 'Already reversed' }).expect(409)).body.code).toBe('already_reversed');
    });
  });

  it('keeps a reversed entry as it is until the reversal is deleted', async () => {
    const e = await finalized('40');
    const reversal = (await finance().post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Wrong account' }).expect(201)).body;
    await finance().post(`${API}/journal-entries/${reversal.id}/submit`).send({}).expect(200);
    expect(await shown(e.id)).toMatchObject({ canChange: false, canEdit: false });
    expect((await act(e.id, 'reopen').expect(409)).body.code).toBe('already_reversed');
    await act(e.id, 'delete').expect(409);
    await act(reversal.id, 'delete', 'The reversal was a mistake').expect(200);
    expect(await shown(e.id)).toMatchObject({ canChange: true, canEdit: true });
    await act(e.id, 'reopen').expect(200);
  });

  it('sends an entry the Director approved back to the Director when it is changed', async () => {
    const large = await finalized('70000');
    expect(large.status).toBe('pending_approval');
    await t.stepUp(DIRECTOR);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${large.id}/approve`).send({}).expect(200);
    await act(large.id, 'reopen').expect(200);
    await finance().patch(`${API}/journal-entries/${large.id}`).send(entry('100')).expect(200);
    const again = (await finance().post(`${API}/journal-entries/${large.id}/submit`).send({}).expect(200)).body;
    expect(again.status).toBe('pending_approval');
    // and one that is still waiting can be taken back
    expect((await act(large.id, 'reopen', 'Taken back to correct it').expect(200)).body.status).toBe('draft');
  });

  it('leaves a closed month alone', async () => {
    const e = await finalized('55', { date: '2026-08-10' });
    const [maker, director] = await Promise.all([FINANCE, DIRECTOR].map((empId) => prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })));
    // set up directly: the database wants the "close_approved" event in the same transaction
    await prisma.$transaction([
      prisma.financePeriod.create({
        data: { month: '2026-08', status: 'closed', closeRequestedBy: maker.id, closeRequestedAt: new Date('2026-09-05T09:00:00Z'), closedBy: director.id, closedAt: new Date('2026-09-06T09:00:00Z') },
      }),
      prisma.financePeriodEvent.create({ data: { month: '2026-08', action: 'close_approved', actorId: director.id } }),
    ]);
    expect((await act(e.id, 'reopen').expect(409)).body.code).toBe('period_closed');
    expect((await act(e.id, 'delete').expect(409)).body.code).toBe('period_closed');
  });

  it('is still locked in the database: a finalized entry can only go back to draft, unchanged', async () => {
    const e = await finalized('65');
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { description: 'Changed behind the back' } })).rejects.toThrow();
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { status: 'draft', finalizedBy: null, postedAt: null, description: 'Changed while opening' } })).rejects.toThrow();
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { status: 'rejected' } })).rejects.toThrow();
    await expect(prisma.journalLine.deleteMany({ where: { entryId: e.id } })).rejects.toThrow();
    // Opening it again may hand the entry to another maker only when that person is the one recorded as changing it.
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } });
    const reopen = { status: 'draft' as const, finalizedBy: null, approvedBy: null, postedAt: null };
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { ...reopen, makerId: director.id } })).rejects.toThrow();
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { ...reopen, makerId: director.id, updatedBy: director.id } })).resolves.toBeTruthy();
  });
});
