import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { monthOf, pkDate } from '../src/common/pakistan-time';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/** Daily expenses: written down one by one, added to the books once the month is over, then locked. */
const DIRECTOR = 'ACV-0003';
const FINANCE = 'ACV-0010';
const DEV = 'ACV-0006';
const API = '/api/v1';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

let t: TestApp;
let prisma: PrismaClient;
const acc: Record<string, string> = {};
const fin = () => t.as(FINANCE);

let today = '';
let thisMonth = '';
let lastMonth = '';

const getMonth = async (month: string) => (await fin().get(`${API}/daily-expenses?month=${month}`).expect(200)).body;
const add = async (date: string, title: string, amount: string) => (await fin().post(`${API}/daily-expenses`).send({ date, title, amount }).expect(201)).body;
const record = (month: string, body: Record<string, string> = {}) =>
  fin()
    .post(`${API}/daily-expenses/months/${month}/record`)
    .send({ expenseAccountId: acc['5200'], paidFromAccountId: acc['1100'], ...body });

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  for (const a of await prisma.ledgerAccount.findMany()) acc[a.code] = a.id;
  today = pkDate(t.clock.now());
  thisMonth = monthOf(today);
  const [y, m] = thisMonth.split('-').map(Number);
  lastMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}, 180000);
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('daily expenses', () => {
  let teaId = '';
  let taxiId = '';
  let firstEntry = '';

  it('adds expenses and lists a month by date with its total', async () => {
    const taxi = await add(`${lastMonth}-20`, 'Taxi to the bank', '650.50');
    const tea = await add(`${lastMonth}-05`, 'Tea and biscuits', '1200');
    taxiId = taxi.id;
    teaId = tea.id;
    // An entry with only a date, a title and an amount is a paid expense of that day, in no ledger entry.
    expect(tea).toEqual({
      id: teaId, date: `${lastMonth}-05`, title: 'Tea and biscuits', amount: '1200.00', invoice: null,
      number: expect.stringMatching(/^DR-\d{4}-\d{4}$/), type: 'expense', category: null, description: null,
      paymentStatus: 'paid', paidOn: `${lastMonth}-05`, paymentMethod: null, ledgerEntries: [],
    });

    const view = await getMonth(lastMonth);
    expect(view).toMatchObject({ month: lastMonth, state: 'ready', total: '1850.50', entryId: null, rejectedReason: null, unrecordedMonths: [lastMonth] });
    expect(view.items.map((i: { title: string }) => i.title)).toEqual(['Tea and biscuits', 'Taxi to the bank']);
    // Without ?month it is this month, which is still running.
    expect((await fin().get(`${API}/daily-expenses`).expect(200)).body).toMatchObject({ month: thisMonth, state: 'open', total: '0.00', items: [] });
  });

  it('refuses bad input and people without finance access', async () => {
    const send = (body: Record<string, unknown>) => fin().post(`${API}/daily-expenses`).send(body);
    const tomorrow = new Date(new Date(`${today}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    expect((await send({ date: tomorrow, title: 'Later', amount: '10' }).expect(400)).body.code).toBe('date_in_future');
    await send({ date: today, title: '  ', amount: '10' }).expect(400);
    await send({ date: today, title: 'Nothing', amount: '0' }).expect(400);
    await send({ date: today, title: 'Card 4111 1111 1111 1111', amount: '10' }).expect(400);
    await send({ date: today, title: 'Extra field', amount: '10', currency: 'USD' }).expect(400);
    await t.as(DEV).get(`${API}/daily-expenses`).expect(404);
    await t.as(DEV).post(`${API}/daily-expenses`).send({ date: today, title: 'X', amount: '10' }).expect(404);
    await t.anonymous().get(`${API}/daily-expenses`).expect(401);
  });

  it('can be changed and removed while the month is not recorded', async () => {
    const changed = await fin().patch(`${API}/daily-expenses/${taxiId}`).send({ date: `${lastMonth}-21`, title: 'Taxi to the bank and back', amount: '900' }).expect(200);
    expect(changed.body).toMatchObject({ date: `${lastMonth}-21`, amount: '900.00' });
    const extra = await add(`${lastMonth}-22`, 'Added by mistake', '5');
    await fin().delete(`${API}/daily-expenses/${extra.id}`).expect(200);
    expect(await getMonth(lastMonth)).toMatchObject({ total: '2100.00' });
    // The row is kept, only marked.
    expect((await prisma.dailyExpense.findUniqueOrThrow({ where: { id: extra.id } })).removedAt).not.toBeNull();
    await fin().patch(`${API}/daily-expenses/${extra.id}`).send({ date: today, title: 'Back', amount: '5' }).expect(404);
  });

  it('takes an optional invoice, checked by its real content', async () => {
    await fin().get(`${API}/daily-expenses/${teaId}/invoice`).expect(404);
    const bad = await fin().post(`${API}/daily-expenses/${teaId}/invoice`).attach('file', Buffer.from('just text pretending'), { filename: 'invoice.pdf', contentType: 'application/pdf' }).expect(400);
    expect(bad.body.code).toBe('file_type_not_allowed');
    const up = await fin().post(`${API}/daily-expenses/${teaId}/invoice`).attach('file', PNG, { filename: 'shop invoice.png', contentType: 'image/png' }).expect(201);
    expect(up.body.invoice).toEqual({ fileName: 'shop invoice.png', mimeType: 'image/png', sizeBytes: PNG.length });
    const down = await fin().get(`${API}/daily-expenses/${teaId}/invoice`).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => done(null, Buffer.concat(parts)));
    }).expect(200);
    expect(Buffer.compare(down.body as Buffer, PNG)).toBe(0);
    await t.as(DEV).get(`${API}/daily-expenses/${teaId}/invoice`).expect(404);
  });

  it('cannot be recorded while the month is running, or into the wrong kind of account', async () => {
    await add(today, 'Printer paper', '300');
    expect((await record(thisMonth).expect(409)).body.code).toBe('month_not_over');
    // Paid from: receivables, a USD bank account and an expense account are not cash or a PKR bank account.
    for (const code of ['1200', '1110', '5200']) expect((await record(lastMonth, { paidFromAccountId: acc[code] }).expect(400)).body.code).toBe('invalid_account');
    expect((await record(lastMonth, { expenseAccountId: acc['1100'] }).expect(400)).body.code).toBe('invalid_account');
    await t.as(DEV).post(`${API}/daily-expenses/months/${lastMonth}/record`).send({ expenseAccountId: acc['5200'], paidFromAccountId: acc['1100'] }).expect(404);
    expect(await prisma.journalEntry.count({ where: { source: 'daily_expense' } })).toBe(0);
  });

  it('shows up in the month close checklist until it is recorded', async () => {
    const period = (await fin().get(`${API}/periods/${lastMonth}`).expect(200)).body;
    expect(period.checklist.find((c: { key: string }) => c.key === 'daily_expenses')).toMatchObject({ done: false, detail: '2 of 2 daily expenses are not recorded yet' });
  });

  it('records the finished month as one entry waiting for approval, with the invoices attached', async () => {
    const view = (await record(lastMonth).expect(200)).body;
    expect(view).toMatchObject({ state: 'waiting', total: '2100.00', unrecordedMonths: [] });
    firstEntry = view.entryId;
    const entry = (await fin().get(`${API}/journal-entries/${firstEntry}`).expect(200)).body;
    expect(entry).toMatchObject({ source: 'daily_expense', status: 'pending_approval', number: view.entryNumber });
    expect(entry.date.slice(0, 7)).toBe(lastMonth);
    expect(entry.description).toContain('Daily expenses');
    expect(entry.lines.map((l: { accountCode: string; debit: string; credit: string }) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['5200', '1200.00', '0.00'],
      ['5200', '900.00', '0.00'],
      ['1100', '0.00', '2100.00'],
    ]);
    expect(entry.receipts.map((r: { fileName: string }) => r.fileName)).toEqual(['shop invoice.png']);
    const checklist = (await fin().get(`${API}/periods/${lastMonth}`).expect(200)).body.checklist;
    expect(checklist.find((c: { key: string }) => c.key === 'daily_expenses').done).toBe(true);
  });

  it('locks a recorded month', async () => {
    const refused = async (r: PromiseLike<{ body: { code: string } }>) => expect((await r).body.code).toBe('month_recorded');
    await refused(fin().post(`${API}/daily-expenses`).send({ date: `${lastMonth}-10`, title: 'Late', amount: '10' }).expect(409));
    await refused(fin().patch(`${API}/daily-expenses/${teaId}`).send({ date: `${lastMonth}-05`, title: 'Tea', amount: '1' }).expect(409));
    await refused(fin().patch(`${API}/daily-expenses/${teaId}`).send({ date: today, title: 'Moved out', amount: '1' }).expect(409));
    await refused(fin().delete(`${API}/daily-expenses/${teaId}`).expect(409));
    await refused(fin().post(`${API}/daily-expenses/${taxiId}/invoice`).attach('file', PNG, { filename: 'late.png' }).expect(409));
    await refused(record(lastMonth).expect(409));
  });

  it('opens again when the entry is rejected, and is final once approved', async () => {
    await t.as(DIRECTOR).post(`${API}/journal-entries/${firstEntry}/reject`).send({ reason: 'The taxi amount is wrong' }).expect(200);
    expect(await getMonth(lastMonth)).toMatchObject({ state: 'ready', entryId: null, rejectedReason: 'The taxi amount is wrong', unrecordedMonths: [lastMonth] });
    await fin().patch(`${API}/daily-expenses/${taxiId}`).send({ date: `${lastMonth}-21`, title: 'Taxi to the bank and back', amount: '800' }).expect(200);

    const again = (await record(lastMonth).expect(200)).body;
    expect(again.entryId).not.toBe(firstEntry);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${again.entryId}/approve`).send({}).expect(200);
    expect(await getMonth(lastMonth)).toMatchObject({ state: 'recorded', total: '2000.00', entryId: again.entryId, rejectedReason: null });
    // The invoice moved to the entry that counts.
    const entry = (await fin().get(`${API}/journal-entries/${again.entryId}`).expect(200)).body;
    expect(entry.receipts.map((r: { fileName: string }) => r.fileName)).toEqual(['shop invoice.png']);
  });
});
