import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sheetRowViewSchema, sheetRowsPageViewSchema, type FinancialStatementView, type SheetRowView, type SheetRowsPage } from '@aceva/contracts';
import { dec } from '../src/common/money';
import { dbDate } from '../src/common/pakistan-time';
import { SHEET_MAX_ROWS } from '../src/analysis/rules/sheet-rows-rules';
import { SheetRowsService } from '../src/analysis/sheet-rows.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { LedgerQueryService } from '../src/finance/ledger-query.service';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, accountId, approveEntry, closeMonth, makeClient, makeInvoice, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B3a: the spreadsheet rows, `GET /ledger/rows`, through the real endpoints (design 4.4, 5.1; RECONCILIATION A.4, B17).
 * The books are small and explicit (every date is fixed, nothing depends on the day the test runs); the expected figures are worked
 * out HERE from the plan of entries below, in whole paisa, and never from the service:
 *
 *   A     5 Aug   Office chairs                      1,000.00  project ALPHA          (August, closed later)
 *   B    12 Aug   Software licence 50% promo         2,500.50  project BETA           (August, closed later)
 *   PAY  31 Aug   Salaries 2026-08 (payroll entry)   4,000.00  made by the month close
 *   C     3 Sep   Office_snacks                        750.25
 *   D     4 Sep   OfficeXsnacks                        300.00  reversed on 25 Sep by DREV
 *   INV1 15 Sep   invoice, client A                 10,000.00  project ALPHA           paid 4,000.00 on 2 Oct (PAY1)
 *   N1,N2 5 Oct   0.10 and 0.20                                (a float adds them to 0.30000000000000004)
 *   INV2  6 Oct   invoice, client B                  2,000.00
 *   F    10 Oct   USD 1,000.00 at 278               278,000.00 PKR, project BETA
 *   G    15 Oct   Bonus, line tagged ACV-0006        5,000.00
 *   not posted:  I draft 200.00, J waiting 400.00, K rejected 150.00
 *
 * The story: the window and the cap, every filter, reversed rows, exact totals (against the plan, against the database and against the
 * ledger's own posted totals), rule S1, the edit mode of every kind of row, search text that holds `%` and `_`, who may read, and the
 * M9 ledger routes that share the `ledger` prefix.
 */
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const SALES = 'ACV-0009';
const FROM = '2026-08-01';
const TO = '2026-10-31';
const RANGE = `from=${FROM}&to=${TO}`;

let t: TestApp;
let prisma: PrismaClient;
let service: SheetRowsService;

const cents = (amount: string): bigint => BigInt(amount.replace('.', ''));
const text = (c: bigint): string => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
/** The sum of planned amounts (PKR, whole paisa), as a 2-decimal string. */
const sum = (...amounts: string[]): string => text(amounts.reduce((s, a) => s + cents(a), 0n));

/** The plan: what each entry moves (PKR). */
const PLAN = {
  A: '1000.00',
  B: '2500.50',
  PAY: '4000.00',
  C: '750.25',
  D: '300.00',
  DREV: '300.00',
  INV1: '10000.00',
  PAY1: '4000.00',
  INV2: '2000.00',
  N1: '0.10',
  N2: '0.20',
  F: '278000.00',
  G: '5000.00',
  I: '200.00',
  J: '400.00',
  K: '150.00',
} as const;
type Key = keyof typeof PLAN;
const IN_BOOKS: Key[] = ['A', 'B', 'PAY', 'C', 'D', 'DREV', 'INV1', 'PAY1', 'INV2', 'N1', 'N2', 'F', 'G'];
/** Gross PKR debits of a set of entries (each entry's debits equal its credits). */
const gross = (...keys: Key[]): string => sum(...keys.map((k) => PLAN[k]));

/** Entry number by plan key. */
const numbers: Partial<Record<Key, string>> = {};
const ids: Partial<Record<Key, string>> = {};
let clientA = '';
let clientB = '';
let alpha = '';
let beta = '';
let invoice1 = '';

const page = async (query = RANGE, who = FINANCE): Promise<SheetRowsPage> => {
  const r = await t.as(who).get(`${API}/ledger/rows?${query}`);
  expect(r.status, `${who} ${query}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body as SheetRowsPage;
};
const numbersOf = (p: SheetRowsPage): string[] => [...new Set(p.items.map((i) => i.entryNumber))].sort();
const wanted = (...keys: Key[]): string[] => keys.map((k) => numbers[k]!).sort();
const refused = (query: string, who: string) => t.as(who).get(`${API}/ledger/rows?${query}`);

const createEntry = async (date: string, memo: string, amount: string, submit: boolean) => {
  const r = await t.as(FINANCE).post(`${API}/journal-entries`).send({
    date,
    description: memo,
    submit,
    lines: [
      { accountId: await accountId(t, '5200'), debit: amount },
      { accountId: await accountId(t, '1100'), credit: amount },
    ],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; number: string };
};

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
  service = t.app.get(SheetRowsService);

  alpha = ((await t.as(FINANCE).post(`${API}/finance-projects`).send({ code: 'ALPHA', name: 'Project Alpha' }).expect(201)).body as { id: string }).id;
  beta = ((await t.as(FINANCE).post(`${API}/finance-projects`).send({ code: 'BETA', name: 'Project Beta' }).expect(201)).body as { id: string }).id;
  clientA = await makeClient(t, 'Acme Traders');
  clientB = await makeClient(t, 'Beta Supplies');

  const post = async (key: Key, input: Parameters<typeof postEntry>[1]) => {
    numbers[key] = await postEntry(t, input);
    ids[key] = (await prisma.journalEntry.findUniqueOrThrow({ where: { number: numbers[key] } })).id;
  };
  await post('A', { date: '2026-08-05', memo: 'Office chairs', lines: pair(PLAN.A, '5200'), projectId: alpha });
  await post('B', { date: '2026-08-12', memo: 'Software licence 50% promo', lines: pair(PLAN.B, '5300'), projectId: beta });
  await closeMonth(t, '2026-08', { payrollAmount: PLAN.PAY }); // makes the payroll entry of 31 Aug (source payroll) and closes August
  const payroll = await prisma.journalEntry.findFirstOrThrow({ where: { source: 'payroll' } });
  numbers.PAY = payroll.number;
  ids.PAY = payroll.id;
  await post('C', { date: '2026-09-03', memo: 'Office_snacks', lines: pair(PLAN.C, '5200') });
  await post('D', { date: '2026-09-04', memo: 'OfficeXsnacks', lines: pair(PLAN.D, '5200') });
  const reversal = (await t.as(FINANCE).post(`${API}/journal-entries/${ids.D}/reverse`).send({ reason: 'Booked twice', date: '2026-09-25' }).expect(201)).body as { id: string; number: string };
  await t.as(FINANCE).post(`${API}/journal-entries/${reversal.id}/submit`).expect(200);
  await approveEntry(t, reversal.id);
  numbers.DREV = reversal.number;
  ids.DREV = reversal.id;

  const inv1 = await makeInvoice(t, { issueDate: '2026-09-15', amount: PLAN.INV1, partyId: clientA, projectId: alpha, pay: { date: '2026-10-02', amount: PLAN.PAY1 } });
  numbers.INV1 = inv1.entryNumber;
  ids.INV1 = inv1.entryId;
  numbers.PAY1 = inv1.paymentEntryNumber;
  ids.PAY1 = inv1.paymentEntryId;
  invoice1 = inv1.number;
  const inv2 = await makeInvoice(t, { issueDate: '2026-10-06', amount: PLAN.INV2, partyId: clientB });
  numbers.INV2 = inv2.entryNumber;
  ids.INV2 = inv2.entryId;

  await post('N1', { date: '2026-10-05', memo: 'Penny one', lines: pair(PLAN.N1, '5200') });
  await post('N2', { date: '2026-10-05', memo: 'Penny two', lines: pair(PLAN.N2, '5200') });
  await post('F', {
    date: '2026-10-10',
    memo: 'USD consulting',
    currency: 'USD',
    exchangeRate: '278',
    projectId: beta,
    lines: [
      { account: '1110', debit: '1000.00' },
      { account: '4100', credit: '1000.00' },
    ],
  });
  await post('G', {
    date: '2026-10-15',
    memo: 'Bonus ACV-0006',
    lines: [
      { account: '5100', debit: PLAN.G, empId: DEV1 },
      { account: '1100', credit: PLAN.G },
    ],
  });

  const draft = await createEntry('2026-10-20', 'Draft stationery', PLAN.I, false);
  const waiting = await createEntry('2026-10-21', 'Pending travel', PLAN.J, true);
  const rejected = await createEntry('2026-10-22', 'Wrong account', PLAN.K, true);
  await t.as(DIRECTOR).post(`${API}/journal-entries/${rejected.id}/reject`).send({ reason: 'Charged to the wrong account' }).expect(200);
  numbers.I = draft.number;
  numbers.J = waiting.number;
  numbers.K = rejected.number;
}, 600000);

afterAll(async () => {
  service.maxRows = SHEET_MAX_ROWS;
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ the window

describe('the window: the books by default, with the exact totals of the whole window', () => {
  it('the default status is "in the books": every posted line of the range, newest first, nothing that is not posted', async () => {
    const p = await page();
    expect(p.total).toBe(IN_BOOKS.length * 2);
    expect(p.items).toHaveLength(26);
    expect(p).toMatchObject({ page: 1, pageSize: 1000, includesUnposted: false });
    expect(numbersOf(p)).toEqual(wanted(...IN_BOOKS));
    expect(p.items.every((i) => ['posted', 'reversed'].includes(i.status))).toBe(true);
    const dates = p.items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it('every answer conforms to the contract (all the one-sided and PKR rules of a row), and the totals are in PKR', async () => {
    for (const query of [RANGE, `${RANGE}&status=all`, `${RANGE}&currency=USD`, `${RANGE}&status=draft`]) {
      const body = (await page(query)) as unknown;
      const parsed = sheetRowsPageViewSchema.safeParse(body);
      expect(parsed.success, `${query}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
    }
    const p = await page();
    expect(p.totals.baseCurrency).toBe('PKR');
    for (const row of p.items) expect(sheetRowViewSchema.safeParse(row).success, row.entryNumber).toBe(true);
  });

  it('a line says everything the screen needs: account, text, party, project, employee, currency, both amounts', async () => {
    const g = (await page(`${RANGE}&emp=${DEV1}`)).items;
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({
      entryNumber: numbers.G,
      lineNo: 1,
      date: '2026-10-15',
      accountCode: '5100',
      group: 'expense',
      description: 'Bonus ACV-0006',
      empId: DEV1,
      employeeName: 'Fahad Khan',
      currency: 'PKR',
      exchangeRate: '1.000000',
      debit: '5000.00',
      credit: '0.00',
      baseDebit: '5000.00',
      baseCredit: '0.00',
      status: 'posted',
      source: 'manual',
      partyId: null,
      projectId: null,
      correctsNumber: null,
      reversedByNumber: null,
    });
    const a = (await page(`${RANGE}&project=${alpha}&account=${await accountId(t, '5200')}`)).items;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ entryNumber: numbers.A, projectCode: 'ALPHA', projectName: 'Project Alpha', projectId: alpha, accountName: expect.any(String) });
  });

  it('the totals are the exact sums of the WHOLE window: 26 lines, gross debit equals gross credit, 307,851.05', async () => {
    const p = await page();
    expect(p.totals).toEqual({
      baseCurrency: 'PKR',
      lines: 26,
      debit: '307851.05',
      credit: '307851.05',
      byCurrency: [
        { currency: 'PKR', debit: '29851.05', credit: '29851.05' },
        { currency: 'USD', debit: '1000.00', credit: '1000.00' },
      ],
    });
    expect(p.totals.debit).toBe(gross(...IN_BOOKS)); // the plan, worked out in paisa
  });

  it('0.10 + 0.20 is 0.30, not 0.30000000000000004: the sum is exact', async () => {
    const p = await page(`from=2026-10-05&to=2026-10-05&account=${await accountId(t, '5200')}`);
    expect(p.totals.debit).toBe('0.30');
    expect(p.totals.credit).toBe('0.00');
    expect(0.1 + 0.2).not.toBe(0.3); // the trap the exact sum avoids
  });

  it('the totals cover every page, not just the one shown: pages of 5 give the same totals; the pages add up to the whole', async () => {
    const whole = await page();
    const seen: SheetRowView[] = [];
    for (let n = 1; n <= 6; n++) {
      const p = await page(`${RANGE}&page=${n}&pageSize=5`);
      expect(p.totals).toEqual(whole.totals);
      expect(p.total).toBe(26);
      expect(p).toMatchObject({ page: n, pageSize: 5 });
      expect(p.items).toHaveLength(n < 6 ? 5 : 1);
      seen.push(...p.items);
    }
    expect(seen.map((i) => i.id)).toEqual(whole.items.map((i) => i.id)); // the same order, nothing twice, nothing missed
    expect(new Set(seen.map((i) => i.id)).size).toBe(26);
    const past = await page(`${RANGE}&page=7&pageSize=5`);
    expect(past.items).toEqual([]);
    expect(past.total).toBe(26);
    expect(past.totals).toEqual(whole.totals);
  });

  it('the sum of the lines shown equals the totals (a full window), and equals what the database itself adds up', async () => {
    const p = await page();
    const debit = p.items.reduce((s, i) => s.plus(dec(i.baseDebit)), dec(0));
    const credit = p.items.reduce((s, i) => s.plus(dec(i.baseCredit)), dec(0));
    expect(debit.toFixed(2)).toBe(p.totals.debit);
    expect(credit.toFixed(2)).toBe(p.totals.credit);
    const db = await prisma.journalLine.aggregate({ where: { entry: { status: 'posted', entryDate: { gte: dbDate(FROM), lte: dbDate(TO) } } }, _sum: { baseDebit: true, baseCredit: true }, _count: { _all: true } });
    expect(dec(db._sum.baseDebit).toFixed(2)).toBe(p.totals.debit);
    expect(dec(db._sum.baseCredit).toFixed(2)).toBe(p.totals.credit);
    expect(db._count._all).toBe(p.total);
  });

  it('I6: over every posted line the gross PKR debits equal the gross PKR credits, and equal what the month-close check reads', async () => {
    const p = await page(`to=${TO}`); // no start: every posted line up to the end of October
    expect(p.totals.debit).toBe(p.totals.credit);
    const posted = await t.app.get(LedgerQueryService).postedTotals(TO);
    expect(p.totals.debit).toBe(posted.debit.toFixed(2));
    expect(p.totals.credit).toBe(posted.credit.toFixed(2));
  });

  it('PKR is the default: the totals are PKR whatever the lines were entered in; a USD line carries both its own amount and the PKR base', async () => {
    const p = await page(`${RANGE}&currency=USD`);
    expect(p.total).toBe(2);
    expect(p.totals).toEqual({ baseCurrency: 'PKR', lines: 2, debit: '278000.00', credit: '278000.00', byCurrency: [{ currency: 'USD', debit: '1000.00', credit: '1000.00' }] });
    const dr = p.items.find((i) => i.debit !== '0.00')!;
    expect(dr).toMatchObject({ currency: 'USD', exchangeRate: '278.000000', debit: '1000.00', baseDebit: '278000.00', credit: '0.00', baseCredit: '0.00', accountCode: '1110' });
    const cr = p.items.find((i) => i.credit !== '0.00')!;
    expect(cr).toMatchObject({ currency: 'USD', credit: '1000.00', baseCredit: '278000.00', baseDebit: '0.00' });
    const pkr = await page(`${RANGE}&currency=PKR`);
    expect(pkr.total).toBe(24);
    expect(pkr.totals).toEqual({ baseCurrency: 'PKR', lines: 24, debit: '29851.05', credit: '29851.05', byCurrency: [{ currency: 'PKR', debit: '29851.05', credit: '29851.05' }] });
    expect(pkr.items.every((i) => i.currency === 'PKR' && i.exchangeRate === '1.000000' && i.debit === i.baseDebit && i.credit === i.baseCredit)).toBe(true);
  });

  it('an empty window is a normal answer: no lines, zero totals, no currency rows', async () => {
    const p = await page('from=2020-01-01&to=2020-01-31');
    expect(p).toMatchObject({ items: [], total: 0, totals: { baseCurrency: 'PKR', lines: 0, debit: '0.00', credit: '0.00', byCurrency: [] } });
    expect(sheetRowsPageViewSchema.safeParse(p).success).toBe(true);
  });

  it('sort=date_asc is the mirror image of the default order', async () => {
    const desc = (await page()).items;
    const asc = (await page(`${RANGE}&sort=date_asc`)).items;
    expect(asc.map((i) => i.date)).toEqual([...asc.map((i) => i.date)].sort());
    expect(new Set(asc.map((i) => i.id))).toEqual(new Set(desc.map((i) => i.id))); // the same lines
    const entriesDesc = [...new Set(desc.map((i) => i.entryNumber))];
    const entriesAsc = [...new Set(asc.map((i) => i.entryNumber))];
    expect(entriesAsc).toEqual([...entriesDesc].reverse()); // entries in the opposite order; the lines of one entry keep their own order
    for (const number of entriesAsc) {
      const lineNos = asc.filter((i) => i.entryNumber === number).map((i) => i.lineNo);
      expect(lineNos).toEqual([...lineNos].sort((a, b) => a - b));
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ the filters

describe('the filters: date, account, client, project, employee, status, group, currency, search text', () => {
  it('date: a month, one open end, one day', async () => {
    const september = await page('from=2026-09-01&to=2026-09-30');
    expect(numbersOf(september)).toEqual(wanted('C', 'D', 'DREV', 'INV1'));
    expect(september.totals).toMatchObject({ lines: 8, debit: gross('C', 'D', 'DREV', 'INV1'), credit: gross('C', 'D', 'DREV', 'INV1') }); // 11,350.25
    expect(september.totals.debit).toBe('11350.25');

    const upTo = await page('to=2026-08-31');
    expect(numbersOf(upTo)).toEqual(wanted('A', 'B', 'PAY'));
    const from = await page('from=2026-10-15');
    expect(numbersOf(from)).toEqual(wanted('G'));
    const oneDay = await page('from=2026-10-05&to=2026-10-05');
    expect(numbersOf(oneDay)).toEqual(wanted('N1', 'N2'));
    expect(oneDay.total).toBe(4);
  });

  it('account: one account, a comma list; debits and credits of the account are told apart', async () => {
    const office = await accountId(t, '5200');
    const software = await accountId(t, '5300');
    const one = await page(`${RANGE}&account=${office}`);
    expect(numbersOf(one)).toEqual(wanted('A', 'C', 'D', 'DREV', 'N1', 'N2'));
    expect(one.total).toBe(6);
    expect(one.totals).toMatchObject({ debit: sum('1000.00', '750.25', '300.00', '0.10', '0.20'), credit: '300.00' }); // 2,050.55 against the 300.00 reversal
    expect(one.items.every((i) => i.accountCode === '5200')).toBe(true);
    const two = await page(`${RANGE}&account=${office},${software}`);
    expect(two.total).toBe(7);
    expect(two.totals).toMatchObject({ debit: '4551.05', credit: '300.00' });
    expect(numbersOf(two)).toContain(numbers.B);
    // the same list as a repeated name
    expect((await page(`${RANGE}&account=${office}&account=${software}`)).total).toBe(7);
  });

  it('client: the lines that carry the client; the other client and unrelated lines are left out', async () => {
    const a = await page(`${RANGE}&client=${clientA}`);
    expect(a.total).toBeGreaterThan(0);
    expect(a.items.every((i) => i.partyId === clientA && i.partyName === 'Acme Traders' && i.partyKind === 'client')).toBe(true);
    const fromDb = await prisma.journalLine.count({ where: { partyId: clientA, entry: { status: 'posted', entryDate: { gte: dbDate(FROM), lte: dbDate(TO) } } } });
    expect(a.total).toBe(fromDb);
    expect(numbersOf(a)).toEqual(expect.arrayContaining([numbers.INV1!, numbers.PAY1!]));
    expect(numbersOf(a)).not.toContain(numbers.INV2);
    const both = await page(`${RANGE}&client=${clientA},${clientB}`);
    expect(numbersOf(both)).toEqual(expect.arrayContaining([numbers.INV1!, numbers.PAY1!, numbers.INV2!]));
    expect(both.total).toBe(a.total + (await page(`${RANGE}&client=${clientB}`)).total);
  });

  it('project: every line of the entries of that project (the project belongs to the entry); a list', async () => {
    const a = await page(`${RANGE}&project=${alpha}`);
    expect(numbersOf(a)).toEqual(wanted('A', 'INV1'));
    expect(a.total).toBe(4);
    expect(a.totals.debit).toBe(gross('A', 'INV1')); // 11,000.00
    expect(a.items.every((i) => i.projectCode === 'ALPHA')).toBe(true);
    const b = await page(`${RANGE}&project=${beta}`);
    expect(numbersOf(b)).toEqual(wanted('B', 'F'));
    expect(b.totals.debit).toBe('280500.50');
    const both = await page(`${RANGE}&project=${alpha},${beta}`);
    expect(both.total).toBe(8);
  });

  it('employee: only the lines tagged with that Emp-ID', async () => {
    const p = await page(`${RANGE}&emp=${DEV1}`);
    expect(p.total).toBe(1);
    expect(p.totals).toMatchObject({ debit: '5000.00', credit: '0.00' });
    expect((await page(`${RANGE}&emp=ACV-0099`)).total).toBe(0);
    expect((await page(`${RANGE}&emp=${DEV1},ACV-0099`)).total).toBe(1);
  });

  it('status: draft, pending_approval, rejected, posted, reversed, all; includesUnposted says when unposted lines may be in the totals', async () => {
    const expected: Array<[string, Key[], boolean]> = [
      ['draft', ['I'], true],
      ['pending_approval', ['J'], true],
      ['rejected', ['K'], true],
      ['reversed', ['D'], false],
      ['posted', IN_BOOKS.filter((k) => k !== 'D'), false],
      ['in_books', IN_BOOKS, false],
      ['all', [...IN_BOOKS, 'I', 'J', 'K'], true],
    ];
    for (const [status, keys, unposted] of expected) {
      const p = await page(`${RANGE}&status=${status}`);
      expect(numbersOf(p), status).toEqual(wanted(...keys));
      expect(p.total, status).toBe(keys.length * 2);
      expect(p.totals.debit, status).toBe(gross(...keys));
      expect(p.includesUnposted, status).toBe(unposted);
    }
    const shown = (await page(`${RANGE}&status=all`)).items;
    const statusOf = (key: Key) => [...new Set(shown.filter((i) => i.entryNumber === numbers[key]).map((i) => i.status))];
    expect(statusOf('I')).toEqual(['draft']);
    expect(statusOf('J')).toEqual(['pending_approval']);
    expect(statusOf('K')).toEqual(['rejected']);
    expect(statusOf('A')).toEqual(['posted']);
  });

  it('group: the account group of the line (expense, income, liability; none in equity)', async () => {
    const expense = await page(`${RANGE}&group=expense`);
    expect(expense.total).toBe(9);
    expect(expense.totals).toMatchObject({ debit: '13551.05', credit: '300.00' });
    const income = await page(`${RANGE}&group=income`);
    expect(income.total).toBe(3);
    expect(income.totals).toMatchObject({ debit: '0.00', credit: '290000.00' });
    expect((await page(`${RANGE}&group=liability`)).totals).toMatchObject({ lines: 1, credit: '4000.00' });
    expect((await page(`${RANGE}&group=asset`)).total).toBe(13);
    expect((await page(`${RANGE}&group=equity`)).totals).toEqual({ baseCurrency: 'PKR', lines: 0, debit: '0.00', credit: '0.00', byCurrency: [] });
  });

  it('filters work together; a contradiction is an empty answer, not an error', async () => {
    const both = await page(`${RANGE}&project=${alpha}&group=income`);
    expect(both.total).toBe(1);
    expect(both.items[0]).toMatchObject({ entryNumber: numbers.INV1, accountCode: '4100', credit: '10000.00' });
    expect((await page(`${RANGE}&emp=${DEV1}&group=income`)).total).toBe(0);
    expect((await page(`${RANGE}&status=draft&group=income`)).total).toBe(0);
    expect((await page(`from=2026-09-01&to=2026-09-30&currency=USD`)).total).toBe(0);
  });

  it('search text: the description of the line or the entry, the entry number, the client name; capitals do not matter', async () => {
    expect(numbersOf(await page(`${RANGE}&q=chairs`))).toEqual(wanted('A'));
    expect(numbersOf(await page(`${RANGE}&q=CHAIRS`))).toEqual(wanted('A'));
    expect((await page(`${RANGE}&q=chairs`)).total).toBe(2);
    expect(numbersOf(await page(`${RANGE}&q=${numbers.A}`))).toEqual(wanted('A'));
    expect(numbersOf(await page(`${RANGE}&q=software%20licence`))).toEqual(wanted('B'));
    const byClient = await page(`${RANGE}&q=Acme%20Traders`);
    expect(byClient.total).toBeGreaterThan(0);
    expect(byClient.items.some((i) => i.partyName === 'Acme Traders')).toBe(true); // the lines that carry the client
    expect(numbersOf(byClient)).toContain(numbers.INV1); // and the entries named after the client
    expect(numbersOf(byClient)).not.toContain(numbers.INV2);
    expect(numbersOf(byClient)).not.toContain(numbers.A);
    expect((await page(`${RANGE}&q=no-such-text-anywhere`)).total).toBe(0);
    expect(numbersOf(await page(`${RANGE}&q=chairs&group=expense`))).toEqual(wanted('A'));
    expect((await page(`${RANGE}&q=chairs&group=income`)).total).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------ search text that holds % and _

describe('search text: % and _ are ordinary letters, never wildcards', () => {
  it('"%" finds only the lines whose text holds a percent sign (the licence), not every line', async () => {
    const p = await page(`${RANGE}&q=${encodeURIComponent('%')}`);
    expect(numbersOf(p)).toEqual(wanted('B'));
    expect(p.total).toBe(2);
    const text50 = await page(`${RANGE}&q=${encodeURIComponent('50%')}`);
    expect(numbersOf(text50)).toEqual(wanted('B'));
    expect((await page(`${RANGE}&q=${encodeURIComponent('% promo')}`)).total).toBe(2);
    expect((await page(`${RANGE}&q=${encodeURIComponent('%promo')}`)).total).toBe(0); // there is no "%promo" in the text: the % is not "anything"
    expect((await page(`${RANGE}&q=${encodeURIComponent('%chairs')}`)).total).toBe(0); // as a pattern it would match "Office chairs"
  });

  it('"_" is one character, not "any character": Office_snacks finds Office_snacks and NOT OfficeXsnacks', async () => {
    const p = await page(`${RANGE}&q=Office_snacks`);
    expect(numbersOf(p)).toEqual(wanted('C'));
    expect(p.total).toBe(2);
    expect(numbersOf(await page(`${RANGE}&q=OfficeXsnacks`))).toEqual(expect.arrayContaining([numbers.D!]));
    expect(numbersOf(await page(`${RANGE}&q=OfficeXsnacks`))).not.toContain(numbers.C);
    expect(numbersOf(await page(`${RANGE}&q=_`))).toEqual(wanted('C')); // the one text with an underscore
    expect((await page(`${RANGE}&q=Office__nacks`)).total).toBe(0);
    expect((await page(`${RANGE}&q=${encodeURIComponent('%_%')}`)).total).toBe(0);
  });

  it('a backslash is refused by the request check, so it can never reach the pattern', async () => {
    expect((await refused(`${RANGE}&q=${encodeURIComponent('a\\b')}`, FINANCE)).status).toBe(400);
  });
});

// ------------------------------------------------------------------------------------------------------------------ reversed rows

describe('reversed rows', () => {
  it('the original shows "reversed" with the number of its reversal; the reversal is an ordinary posted line of source "reversal"', async () => {
    const all = (await page(`${RANGE}&status=in_books`)).items;
    const original = all.filter((i) => i.entryNumber === numbers.D);
    expect(original).toHaveLength(2);
    expect(original.every((i) => i.status === 'reversed' && i.reversedByNumber === numbers.DREV)).toBe(true);
    const reversal = all.filter((i) => i.entryNumber === numbers.DREV);
    expect(reversal).toHaveLength(2);
    expect(reversal.every((i) => i.status === 'posted' && i.source === 'reversal' && i.reversedByNumber === null)).toBe(true);
    // the reversal swaps the sides: the office account is credited
    expect(reversal.find((i) => i.accountCode === '5200')).toMatchObject({ debit: '0.00', credit: '300.00' });
    expect(original.find((i) => i.accountCode === '5200')).toMatchObject({ debit: '300.00', credit: '0.00' });
  });

  it('the books (in_books) keep both, so they cancel; "posted" leaves the reversed original out; "reversed" shows only it', async () => {
    const inBooks = await page(`from=2026-09-04&to=2026-09-25&account=${await accountId(t, '5200')}`);
    expect(numbersOf(inBooks)).toEqual(wanted('D', 'DREV'));
    expect(inBooks.totals).toMatchObject({ debit: '300.00', credit: '300.00' }); // the original and its reversal cancel on the office account
    const reversed = await page(`${RANGE}&status=reversed`);
    expect(numbersOf(reversed)).toEqual(wanted('D'));
    expect(reversed.items.every((i) => i.status === 'reversed')).toBe(true);
    const posted = await page(`${RANGE}&status=posted`);
    expect(numbersOf(posted)).not.toContain(numbers.D);
    expect(numbersOf(posted)).toContain(numbers.DREV);
    expect(posted.totals.debit).toBe(gross(...IN_BOOKS.filter((k) => k !== 'D')));
  });

});

// ------------------------------------------------------------------------------------------------------------------ the request is checked

describe('the request is checked', () => {
  it('a range that ends before it starts is 400 bad_range (and nothing else is tried)', async () => {
    const r = await refused('from=2026-10-31&to=2026-10-01', FINANCE);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ statusCode: 400, code: 'bad_range' });
  });

  it('wrong values are the usual validation 400: a day that does not exist, an unknown status, a bad id, a bad Emp-ID, a long text, a big page', async () => {
    for (const query of [
      'from=2026-02-30',
      'to=yesterday',
      `${RANGE}&status=maybe`,
      `${RANGE}&group=planets`,
      `${RANGE}&currency=EUR`,
      `${RANGE}&account=not-an-id`,
      `${RANGE}&client=1,2`,
      `${RANGE}&project=x`,
      `${RANGE}&emp=ACV-1`,
      `${RANGE}&emp=dev`,
      `${RANGE}&q=${'x'.repeat(101)}`,
      `${RANGE}&q=${encodeURIComponent('<script>')}`,
      `${RANGE}&q=${encodeURIComponent('a..b')}`,
      `${RANGE}&page=0`,
      `${RANGE}&page=abc`,
      `${RANGE}&pageSize=2001`,
      `${RANGE}&pageSize=0`,
      `${RANGE}&sort=random`,
    ]) {
      const r = await refused(query, FINANCE);
      expect([query, r.status]).toEqual([query, 400]);
    }
  });

  it('an empty value means "not given"; the largest page size is accepted', async () => {
    expect((await page(`${RANGE}&status=&group=&currency=&q=&account=&emp=`)).total).toBe(26);
    expect((await page(`${RANGE}&pageSize=2000`)).pageSize).toBe(2000);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the cap

describe('the cap: a window of more than 20,000 lines is refused (the constant is lowered here)', () => {
  it('the production cap is 20,000, and the service has it', () => {
    expect(SHEET_MAX_ROWS).toBe(20_000);
    expect(service.maxRows).toBe(20_000);
  });

  it('above the cap: 400 too_many_rows with the total; at the cap it is still served; narrowing the dates brings it back', async () => {
    try {
      service.maxRows = 25;
      const r = await refused(RANGE, FINANCE);
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ statusCode: 400, code: 'too_many_rows', total: 26 });
      expect(r.body.message).toMatch(/Narrow the dates/);
      expect(r.body.items).toBeUndefined(); // not a single line leaves with the refusal
      service.maxRows = 26;
      expect((await page()).total).toBe(26);
      service.maxRows = 10;
      expect((await page('from=2026-09-01&to=2026-09-30')).total).toBe(8); // narrowed: fits
      expect((await refused(`${RANGE}&page=2&pageSize=5`, FINANCE)).body.code).toBe('too_many_rows'); // the cap is on the window, whatever the page
      expect((await refused(`${RANGE}&status=all`, FINANCE)).body).toMatchObject({ code: 'too_many_rows', total: 32 });
    } finally {
      service.maxRows = SHEET_MAX_ROWS;
    }
    expect((await page()).total).toBe(26);
  });
});

// ------------------------------------------------------------------------------------------------------------------ rule S1

describe('rule S1: a caller without payroll.view gets no payroll lines', () => {
  it('today every holder of the sheet also holds payroll.view and sees the salary lines (Finance, Director and Owner)', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      const p = await page(RANGE, who);
      expect(p.items.filter((i) => i.source === 'payroll'), who).toHaveLength(2);
      expect(p.total, who).toBe(26);
    }
  });

  it('take payroll.view away from the Finance duty: the payroll lines are gone from the rows AND from the totals; the others still see them', async () => {
    const duty = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' } });
    const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'payroll.view' } });
    await prisma.dutyPermission.delete({ where: { dutyId_permissionId: { dutyId: duty.id, permissionId: permission.id } } });
    try {
      const p = await page(RANGE, FINANCE);
      expect(p.total).toBe(24);
      expect(p.items.some((i) => i.source === 'payroll')).toBe(false);
      expect(numbersOf(p)).not.toContain(numbers.PAY);
      expect(p.totals.debit).toBe(gross(...IN_BOOKS.filter((k) => k !== 'PAY'))); // 303,851.05: the salary entry is not in it
      expect((await page(`${RANGE}&q=Salaries`, FINANCE)).total).toBe(0); // and a search cannot find it either
      expect((await page(`${RANGE}&group=liability`, FINANCE)).total).toBe(0);
      expect((await page(`${RANGE}&status=all`, FINANCE)).total).toBe(30);
      // the Director and the Owner hold payroll.view through their role and are unaffected
      expect((await page(RANGE, DIRECTOR)).total).toBe(26);
      expect((await page(`${RANGE}&q=Salaries`, OWNER)).total).toBe(2);
    } finally {
      await prisma.dutyPermission.create({ data: { dutyId: duty.id, permissionId: permission.id } });
    }
    expect((await page(RANGE, FINANCE)).total).toBe(26);
  });
});

// ------------------------------------------------------------------------------------------------------------------ edit mode

describe('editMode: what an edit gesture on a row does', () => {
  const rowsOf = (items: SheetRowView[], key: Key) => items.filter((i) => i.entryNumber === numbers[key]);
  let finance: SheetRowView[] = [];
  let director: SheetRowView[] = [];
  let owner: SheetRowView[] = [];

  beforeAll(async () => {
    finance = (await page(`${RANGE}&status=all`, FINANCE)).items;
    director = (await page(`${RANGE}&status=all`, DIRECTOR)).items;
    owner = (await page(`${RANGE}&status=all`, OWNER)).items;
  });

  it('a posted manual entry: the finance person corrects it (editMode "correction"), also when its month is closed (the new drafts are dated today)', () => {
    for (const key of ['A', 'B', 'C', 'F', 'G'] as Key[]) {
      for (const row of rowsOf(finance, key)) expect(row, `${key} ${row.lineNo}`).toMatchObject({ editMode: 'correction', lockedReason: null });
    }
    expect(rowsOf(finance, 'A')[0].date).toBe('2026-08-05'); // August is closed
  });

  it('a posted entry is read-only for the Director and the Owner: they approve and watch, they do not prepare', () => {
    for (const rows of [director, owner]) {
      for (const row of rowsOf(rows, 'A')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'Posted: read-only. The finance person makes corrections' });
    }
  });

  it('an entry the system made says where to correct it: an invoice, a payment, payroll', () => {
    for (const row of rowsOf(finance, 'INV1')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: `Made from ${invoice1}. Correct it there`, source: 'invoice' });
    for (const row of rowsOf(finance, 'PAY1')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'Made from a payment. Correct it there' });
    for (const row of rowsOf(finance, 'PAY')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'Made from payroll. Correct it there', source: 'payroll' });
  });

  it('a reversed original is locked with the number of its reversal; the reversal itself cannot be corrected', () => {
    for (const row of rowsOf(finance, 'D')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: `Reversed by ${numbers.DREV}`, status: 'reversed' });
    for (const row of rowsOf(finance, 'DREV')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'A reversal cannot be corrected. Make a new entry' });
  });

  it('a draft: editable in place by its maker, locked for everybody else with the maker named', () => {
    for (const row of rowsOf(finance, 'I')) expect(row).toMatchObject({ editMode: 'draft', lockedReason: null, status: 'draft' });
    for (const rows of [director, owner]) {
      for (const row of rowsOf(rows, 'I')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'Only ACV-0010 can edit this draft' });
    }
  });

  it('waiting for approval and rejected: locked, with what to do', () => {
    for (const row of rowsOf(finance, 'J')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'Waiting for approval. The approver can reject it so it can be fixed' });
    for (const row of rowsOf(finance, 'K')) expect(row).toMatchObject({ editMode: 'locked', lockedReason: 'Rejected. Make a new entry' });
  });

  it('the rules of the contract hold for every row: only a locked row has a reason; a draft is a draft; a correction is a posted manual entry', () => {
    for (const row of [...finance, ...director, ...owner]) {
      expect(row.editMode === 'locked' ? typeof row.lockedReason : row.lockedReason, row.entryNumber).toBe(row.editMode === 'locked' ? 'string' : null);
      if (row.editMode === 'draft') expect(row.status).toBe('draft');
      if (row.editMode === 'correction') expect([row.status, row.source]).toEqual(['posted', 'manual']);
    }
  });

  it('an entry that already has a corrected copy shows who is correcting it; the copy points back at the original', async () => {
    // Module 11's correction service is a later task; the link is the column the migration added, so the copy is written directly.
    const maker = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } });
    const copy = await prisma.journalEntry.create({
      data: {
        entryDate: dbDate('2026-10-26'),
        description: 'Correction of Office_snacks',
        source: 'manual',
        status: 'draft',
        makerId: maker.id,
        correctsId: ids.C!,
        lines: {
          create: [
            { lineNo: 1, accountId: await accountId(t, '5200'), debit: dec('700.00'), baseDebit: dec('700.00') },
            { lineNo: 2, accountId: await accountId(t, '1100'), credit: dec('700.00'), baseCredit: dec('700.00') },
          ],
        },
      },
    });
    const all = (await page(`${RANGE}&status=all`, FINANCE)).items;
    for (const row of all.filter((i) => i.entryNumber === numbers.C)) {
      expect(row).toMatchObject({ editMode: 'locked', lockedReason: `Already being corrected by ${copy.number}`, correctsNumber: null });
    }
    const copyRows = all.filter((i) => i.entryNumber === copy.number);
    expect(copyRows).toHaveLength(2);
    for (const row of copyRows) expect(row).toMatchObject({ editMode: 'draft', status: 'draft', correctsNumber: numbers.C, source: 'manual' });
    // the Director sees the same link, and the copy is not his to edit
    const seen = (await page(`${RANGE}&status=all`, DIRECTOR)).items.filter((i) => i.entryNumber === copy.number);
    for (const row of seen) expect(row).toMatchObject({ editMode: 'locked', correctsNumber: numbers.C });
  });
});

// ------------------------------------------------------------------------------------------------------------------ who may read

describe('who may read the rows', () => {
  it('Finance, the Director and the Owner may; the CTO, Sales and a developer get 404, and every refusal is audited with what is missing', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) expect((await refused(RANGE, who)).status, who).toBe(200);
    for (const who of [CTO, SALES, DEV1]) {
      const r = await refused(RANGE, who);
      expect([who, r.status, r.body.code]).toEqual([who, 404, 'not_found']);
      const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', actor: { empId: who }, targetId: { contains: '/ledger/rows' } }, select: { reason: true, details: true } });
      expect(denied, who).toHaveLength(1);
      expect(denied[0].reason).toBe('missing_permission');
      expect(String((denied[0].details as { missing: string }).missing)).toContain('sheet.view');
    }
  });

  it('nobody signed in gets 401', async () => {
    expect((await t.as(null).get(`${API}/ledger/rows?${RANGE}`)).status).toBe(401);
  });

  it('the answer is never cached', async () => {
    const r = await t.as(FINANCE).get(`${API}/ledger/rows?${RANGE}`);
    expect(r.headers['cache-control']).toBe('private, no-store');
  });
});

// ------------------------------------------------------------------------------------------------------------------ route order (risk R11)

describe('route order: the sheet shares the "ledger" prefix with Module 9, and neither swallows the other', () => {
  it('M9 reports and the M9 export still answer, and the sheet routes answer for themselves', async () => {
    const trial = await t.as(DIRECTOR).get(`${API}/ledger/reports/trial-balance`);
    expect(trial.status).toBe(200);
    expect(trial.headers['content-type']).toMatch(/application\/json/);
    expect(JSON.stringify(trial.body)).not.toContain('"items"'); // not the sheet's page

    await t.stepUp(DIRECTOR);
    const m9 = await t.as(DIRECTOR).get(`${API}/ledger/export?from=${FROM}&to=${TO}`);
    expect(m9.status).toBe(200);
    expect(m9.text.split('\r\n')[1]).toBe('date,entry,source,account_code,account,description,client_or_vendor,project,employee,currency,rate,debit,credit,base_debit,base_credit'); // M9's header: no status column
    expect(m9.text.startsWith('﻿')).toBe(false); // M9's ledger file has no byte-order mark

    const sheet = await t.as(DIRECTOR).get(`${API}/ledger/rows?${RANGE}`);
    expect(sheet.status).toBe(200);
    expect(Array.isArray(sheet.body.items)).toBe(true);

    const sheetExport = await t.as(DIRECTOR).get(`${API}/ledger/rows/export?${RANGE}`);
    expect(sheetExport.status).toBe(200);
    expect(sheetExport.text.startsWith('﻿')).toBe(true); // the sheet's own file
    expect(sheetExport.text.split('\r\n')[1].startsWith('date,entry,status,source,')).toBe(true);
  });

  it('paths that look alike but exist nowhere are 404, not a sheet or a report', async () => {
    for (const path of ['/ledger/rows/unknown', '/ledger/rowsx', '/ledger/reports/rows', '/ledger/rows/export/x']) {
      expect([path, (await t.as(DIRECTOR).get(`${API}${path}`)).status]).toEqual([path, 404]);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ a reversal on its way (last: it adds an entry)

describe('a reversal that is not posted yet', () => {
  it('does not make the original "reversed" (only a posted reversal does); the number of the reversal is shown all the same', async () => {
    const e = await createEntry('2026-10-23', 'Will be reversed later', '99.00', true);
    await approveEntry(t, e.id);
    const draftReversal = (await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Not decided yet', date: '2026-10-24' }).expect(201)).body as { number: string };
    const inBooks = (await page(`${RANGE}&q=${encodeURIComponent('Will be reversed later')}`)).items;
    expect(inBooks).toHaveLength(2);
    expect(inBooks.every((i) => i.status === 'posted')).toBe(true);
    expect(inBooks.every((i) => i.reversedByNumber === draftReversal.number)).toBe(true); // it is on its way: the number is shown, the status is not yet "reversed"
    expect(inBooks.every((i) => i.editMode === 'locked' && i.lockedReason === `Already being corrected by ${draftReversal.number}`)).toBe(true);
    expect((await page(`${RANGE}&status=reversed`)).items.map((i) => i.entryNumber)).not.toContain(e.number);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the sheet and Module 10 (A6)

describe('the sheet and the trial balance of Module 10 say the same, month by month (the books begin in August, so the first month stands alone)', () => {
  const MONTHS = [
    { name: 'August', from: '2026-08-01', to: '2026-08-31', before: '2026-07-31' },
    { name: 'September', from: '2026-09-01', to: '2026-09-30', before: '2026-08-31' },
    { name: 'October', from: '2026-10-01', to: '2026-10-31', before: '2026-09-30' },
  ];
  interface Side {
    net: Map<string, bigint>;
    debit: bigint;
    credit: bigint;
  }

  /** Module 10's trial balance as at a day (every posted line from the beginning to that day, one net row per account), through its own endpoint. */
  const trialBalance = async (to: string): Promise<Side> => {
    const r = await t.as(DIRECTOR).get(`${API}/reports/trial-balance?from=2026-01-01&to=${to}`);
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    const view = r.body as FinancialStatementView;
    const net = new Map<string, bigint>();
    for (const row of view.table!.rows.filter((x) => !x.isTotal)) net.set(String(row.cells.code), cents(String(row.cells.debit ?? '0.00')) - cents(String(row.cells.credit ?? '0.00')));
    const total = view.table!.rows.find((x) => x.isTotal)!.cells;
    return { net, debit: cents(String(total.debit)), credit: cents(String(total.credit)) };
  };
  /** The spreadsheet for a window: the net movement of each account (base PKR) and the gross totals of the answer. */
  const sheet = async (from: string, to: string): Promise<Side & { lines: number }> => {
    const p = await page(`from=${from}&to=${to}&pageSize=2000`);
    expect(p.items).toHaveLength(p.total); // one page holds the whole window
    const net = new Map<string, bigint>();
    for (const i of p.items) net.set(i.accountCode, (net.get(i.accountCode) ?? 0n) + cents(i.baseDebit) - cents(i.baseCredit));
    return { net, debit: cents(p.totals.debit), credit: cents(p.totals.credit), lines: p.total };
  };
  const grossPosted = async (day: string) => {
    const g = await t.app.get(LedgerQueryService).postedTotals(day);
    return { debit: cents(g.debit.toFixed(2)), credit: cents(g.credit.toFixed(2)) };
  };

  it('before the first entry the trial balance is empty (so August alone is the whole book)', async () => {
    const empty = await trialBalance('2026-07-31');
    expect([empty.net.size, empty.debit, empty.credit]).toEqual([0, 0n, 0n]);
  });

  for (const m of MONTHS) {
    it(`${m.name}: every account moves in the sheet by exactly what the trial balance moves between ${m.before} and ${m.to}; the gross totals of the sheet are the movement of Module 9's posted totals`, async () => {
      const [rows, end, start] = [await sheet(m.from, m.to), await trialBalance(m.to), await trialBalance(m.before)];
      const accounts = new Set([...rows.net.keys(), ...end.net.keys(), ...start.net.keys()]);
      expect(accounts.size).toBeGreaterThan(0);
      for (const code of accounts) expect([m.name, code, (end.net.get(code) ?? 0n) - (start.net.get(code) ?? 0n)]).toEqual([m.name, code, rows.net.get(code) ?? 0n]);
      // the sheet balances, the trial balance balances
      expect([m.name, rows.debit]).toEqual([m.name, rows.credit]);
      expect([m.name, end.debit]).toEqual([m.name, end.credit]);
      // the gross debit and credit of the sheet for the month are what Module 9 says was posted that month
      const [posted, postedBefore] = [await grossPosted(m.to), await grossPosted(m.before)];
      expect([m.name, rows.debit, rows.credit]).toEqual([m.name, posted.debit - postedBefore.debit, posted.credit - postedBefore.credit]);
      // the sum of the nets is zero: whatever one side gains the other side has
      expect([...rows.net.values()].reduce((s, n) => s + n, 0n)).toBe(0n);
    });
  }

  it('August is the first month, so its sheet IS the trial balance: the debit side of the nets is the total debit, the credit side the total credit, and the rows are the same accounts', async () => {
    const august = await sheet('2026-08-01', '2026-08-31');
    const tb = await trialBalance('2026-08-31');
    const nonZero = new Map([...august.net].filter(([, n]) => n !== 0n));
    expect([...nonZero.keys()].sort()).toEqual([...tb.net.keys()].sort());
    for (const [code, n] of nonZero) expect([code, tb.net.get(code)]).toEqual([code, n]);
    const debits = [...nonZero.values()].filter((n) => n > 0n).reduce((s, n) => s + n, 0n);
    const credits = -[...nonZero.values()].filter((n) => n < 0n).reduce((s, n) => s + n, 0n);
    expect([debits, credits]).toEqual([tb.debit, tb.credit]);
    // the sheet's totals are gross (every posted debit), the trial balance's are net per account: both sides lose the same amount to netting
    expect(august.debit - tb.debit).toBe(august.credit - tb.credit);
    expect(august.debit >= tb.debit).toBe(true);
  });

  it('the three months together: the sheet of August to October is the trial balance at 31 October, account by account', async () => {
    const all = await sheet('2026-08-01', '2026-10-31');
    const tb = await trialBalance('2026-10-31');
    const accounts = new Set([...all.net.keys(), ...tb.net.keys()]);
    for (const code of accounts) expect([code, tb.net.get(code) ?? 0n]).toEqual([code, all.net.get(code) ?? 0n]);
    const months = (await Promise.all(MONTHS.map((m) => sheet(m.from, m.to)))).reduce((s, x) => ({ debit: s.debit + x.debit, credit: s.credit + x.credit, lines: s.lines + x.lines }), { debit: 0n, credit: 0n, lines: 0 });
    expect([all.debit, all.credit, all.lines]).toEqual([months.debit, months.credit, months.lines]); // the months add up to the range
  });
});
