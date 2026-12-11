import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  aggregate,
  type FinancialStatementView,
  type InsightArAgingView,
  type InsightCashView,
  type InsightDrillView,
  type InsightExpenseBreakdownView,
  type InsightKpisView,
  type InsightProfitByView,
  type InsightRevenueExpenseView,
  type SheetImportCommitView,
  type SheetImportPreviewView,
  type SheetRowsPage,
  type SheetRowView,
  type SheetSavedView,
} from '@aceva/contracts';
import { pkInstant } from '../src/common/pakistan-time';
import { parseCsv } from '../src/finance/statement-csv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { seedDemoFinance } from '../prisma/seed-demo-finance';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, accountId } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The hand check of Module 11 (docs/M11-ACCEPTANCE.md, "How to check Module 11 by hand") worked through the real endpoints, as the
 * people it names: Finance ACV-0010 (Sana Malik), the Director ACV-0003 (Bilal Ahmed), the Owner ACV-0001 (Hamza Qureshi) and the CTO
 * ACV-0004 (Omar Farooq). It loads the demo books exactly as `npm run db:seed` does and looks at them as on 24 November 2026 (the fake
 * clock is set to noon that day before anybody signs in). The two sample files are NOT typed here: they are read out of
 * `docs/SETUP.md` (the sample import file) and out of `docs/M11-ACCEPTANCE.md` (the second file of step 5), so the test fails when
 * the document and the system disagree. The grid's own search box and totals bar are a browser feature: they are done here the way the
 * screen does them (the search over the cells of the rows the server returned, the formulas with the contracts' money math).
 * The order follows the document, except that the books are looked at BEFORE the correction pair is approved (the document gives both
 * the "before" and the "after" figures of step 7 and 8) and again after.
 * When the document changes a figure, this file must change with it.
 */
const TODAY = '2026-11-24';
const FIRST = '2026-07-01';
const YTD = `from=${FIRST}&to=${TODAY}`;
const CTO = 'ACV-0004';
const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' };
const NL = '\r\n';
/** The byte-order mark at the start of an export file (built from its code: a file writer would turn a typed escape into the raw character). */
const BOM_START = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const HEADER = 'date,entry,status,source,account_code,account,description,client_or_vendor,project,employee,currency,rate,debit,credit,base_debit,base_credit';
const REASON = 'Hand check: the subscription was 45,000';
const VIEW_NAME = 'October expenses by project';

let t: TestApp;
let prisma: PrismaClient;

// ------------------------------------------------------------------------------------------------------------------- the two sample files

const DOCS = resolve(__dirname, '../../docs');
/** Every fenced block of a document, one string per block, each line trimmed (the blocks are indented inside numbered steps). */
function fencedBlocks(file: string): string[] {
  const blocks: string[] = [];
  let current: string[] | null = null;
  for (const line of readFileSync(resolve(DOCS, file), 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('```')) {
      if (current === null) current = [];
      else {
        blocks.push(current.map((l) => l.trim()).join('\n'));
        current = null;
      }
    } else if (current !== null) current.push(line);
  }
  return blocks;
}
const csvBlock = (file: string, firstDataLine: string): string => {
  const found = fencedBlocks(file).find((b) => b.split('\n')[0] === 'ref,date,account,description,debit,credit,project' && b.split('\n')[1]?.startsWith(firstDataLine));
  if (!found) throw new Error(`${file} has no sample CSV that starts with ${firstDataLine}`);
  return `${found}\n`;
};
const SAMPLE = csvBlock('SETUP.md', 'A1,2026-11-19');
const SECOND = csvBlock('M11-ACCEPTANCE.md', 'B1,2026-11-19');

// ------------------------------------------------------------------------------------------------------------------- helpers

/** `expect.soft`: a wrong figure does not stop the run, so one run lists every figure of the document that is wrong. */
const soft = (value: unknown, message?: string) => expect.soft(value, message);

const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });

async function getJson<T>(who: string, path: string): Promise<T> {
  const r = await t.as(who).get(`${API}${path}`);
  expect(r.status, `${who} GET ${path}: ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
  return r.body as T;
}
const rowsOf = (query: string, who: string = FINANCE) => getJson<SheetRowsPage>(who, `/ledger/rows?${query}`);
/** The grid's "Search every column": the rows whose shown cells contain the text (no case). */
const search = (rows: SheetRowView[], text: string): SheetRowView[] =>
  rows.filter((r) =>
    [r.date, r.entryNumber, r.accountCode, r.accountName, r.description, r.partyName, r.projectCode, r.projectName, r.empId, r.employeeName, r.currency, r.status, r.debit, r.credit, r.baseDebit, r.baseCredit]
      .map((v) => String(v ?? ''))
      .join('\n')
      .toLowerCase()
      .includes(text.toLowerCase()),
  );
const sumOf = (rows: SheetRowView[], column: 'baseDebit' | 'baseCredit'): string => aggregate(rows.map((r) => r[column]), 'sum') ?? '0.00';

const kpis = (currency = 'PKR', who: string = DIRECTOR) => getJson<InsightKpisView>(who, `/insights/kpis?currency=${currency}`);
const revExp = (q = YTD) => getJson<InsightRevenueExpenseView>(DIRECTOR, `/insights/revenue-expense?${q}`);
const cashSeries = (q = YTD) => getJson<InsightCashView>(DIRECTOR, `/insights/cash?${q}`);
const breakdown = (q = YTD) => getJson<InsightExpenseBreakdownView>(DIRECTOR, `/insights/expense-breakdown?${q}`);
const aging = (q = '') => getJson<InsightArAgingView>(DIRECTOR, `/insights/ar-aging${q ? `?${q}` : ''}`);
const profitBy = (by: 'project' | 'client', q = YTD) => getJson<InsightProfitByView>(DIRECTOR, `/insights/profit-by-project?${q}&by=${by}`);
const drill = (query: string) => getJson<InsightDrillView>(DIRECTOR, `/insights/drill?${query}`);
type LineDrill = Exclude<InsightDrillView, { kind: 'aging-bucket' }>;
const lineDrill = async (query: string): Promise<LineDrill> => {
  const v = await drill(query);
  if (v.kind === 'aging-bucket') throw new Error('Ledger lines were expected');
  return v;
};
const statement = (type: string, q = YTD) => getJson<FinancialStatementView>(DIRECTOR, `/statements/${type}?${q}`);
const report = (type: string, q = YTD) => getJson<FinancialStatementView>(DIRECTOR, `/reports/${type}?${q}`);
const lineAmount = (v: FinancialStatementView, label: string): string | undefined => v.sections.flatMap((s) => s.lines).find((l) => l.label === label)?.amount;
const lineByCode = (v: FinancialStatementView, code: string): string | undefined => v.sections.flatMap((s) => s.lines).find((l) => l.code === code)?.amount;

const upload = (who: string, path: string, content: Buffer | string, name: string, submit?: boolean) => {
  let req = t.as(who).post(`${API}${path}`);
  if (submit !== undefined) req = req.field('submit', String(submit));
  return req.attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'), { filename: name, contentType: 'text/csv' });
};

/** What the screen sends to save a view: the toolbar (last month, expenses) and one wider column. */
const VIEW_DEFINITION = {
  version: 1,
  filters: { status: 'in_books', range: { preset: 'last_month' }, group: 'expense' },
  sort: [{ colId: 'date', sort: 'desc' }],
  columns: { description: { width: 420 }, date: { pinned: 'left' }, entryNumber: { pinned: 'left' } },
  totals: { baseDebit: 'sum' },
};

// state handed from step to step
const original = { entryId: '', lineId: '', number: '' };
let reversal = { id: '', number: '' };
let corrected = { id: '', number: '' };
let draftEntry = { id: '', number: '' };
let importedNumbers: Record<string, string> = {};
let secondEntry = { id: '', number: '' };
let exportsDone = 0;
let savedViewId = '';

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(pkInstant(TODAY, 12 * 60)); // set BEFORE anybody signs in: the sessions start at this moment
  prisma = createTestPrisma();
  const seeded = await seedDemoFinance(prisma, TODAY);
  expect(seeded).toEqual({ entriesCreated: 37, entriesSkipped: 0, posted: 36, pending: 1, invoices: 9, bills: 3, payments: 7 });
  await t.signInAll();
}, 600000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ===================================================================================================================== get ready

describe('get ready: the people and the sample files of the document', () => {
  it('the four people have the names the document gives, and the sample files are read from the document itself', async () => {
    const people = await prisma.employee.findMany({ where: { empId: { in: [OWNER, DIRECTOR, CTO, FINANCE] } }, select: { empId: true, fullName: true } });
    expect(Object.fromEntries(people.map((e) => [e.empId, e.fullName]))).toEqual({ 'ACV-0001': 'Hamza Qureshi', 'ACV-0003': 'Bilal Ahmed', 'ACV-0004': 'Omar Farooq', 'ACV-0010': 'Sana Malik' });
    expect(SAMPLE.split('\n').filter(Boolean)).toHaveLength(11); // "save these 11 lines"
    expect(SECOND.split('\n').filter(Boolean)).toHaveLength(3);
  });
});

// ===================================================================================================================== step 1

describe('step 1: read the rows (Finance, ACV-0010)', () => {
  it('the page of the finance year: 70 lines, Debit 16,640,000.00 and Credit the same, newest first, nothing but posted lines', async () => {
    const page = await rowsOf(`${YTD}&status=in_books`);
    soft(page.total, '70 lines').toBe(70);
    soft(page.totals).toEqual({ baseCurrency: 'PKR', lines: 70, debit: '16640000.00', credit: '16640000.00', byCurrency: expect.any(Array) });
    soft(page.includesUnposted).toBe(false);
    const dates = page.items.map((r) => r.date);
    soft(dates, 'newest first').toEqual([...dates].sort().reverse());
    soft(new Set(page.items.map((r) => r.status))).toEqual(new Set(['posted']));
    soft(sumOf(page.items, 'baseDebit')).toBe('16640000.00');
    soft(page.items.filter((r) => r.date >= FIRST)).toHaveLength(70);
  });

  it('the USD invoice entry (20 September): USD 2,500.00 in the entry columns, PKR 700,000.00 in the PKR columns, currency USD, rate 280', async () => {
    const page = await rowsOf(`${YTD}&status=in_books`);
    const usd = page.items.filter((r) => r.currency === 'USD');
    expect(usd).toHaveLength(2);
    for (const r of usd) {
      soft(r.date).toBe('2026-09-20');
      soft(r.exchangeRate).toBe('280.000000');
    }
    soft(usd.map((r) => [r.debit, r.credit, r.baseDebit, r.baseCredit]).sort()).toEqual([
      ['0.00', '2500.00', '0.00', '700000.00'],
      ['2500.00', '0.00', '700000.00', '0.00'],
    ]);
  });

  it('the lock and the pencil: the four salary entries are locked "Made from payroll. Correct it there"; every other posted line is made by hand and carries the pencil', async () => {
    const page = await rowsOf(`${YTD}&status=in_books`);
    const payroll = page.items.filter((r) => r.source === 'payroll');
    soft(payroll.length, 'the four salary entries have two lines each').toBe(8);
    soft(new Set(payroll.map((r) => `${r.editMode}|${r.lockedReason}`))).toEqual(new Set(['locked|Made from payroll. Correct it there']));
    soft(new Set(payroll.map((r) => r.description)), 'the "Salaries for ..." text is on the expense line, the bank line says "Paid from the bank"').toEqual(
      new Set(['Salaries for July 2026', 'Salaries for August 2026', 'Salaries for September 2026', 'Salaries for October 2026', 'Paid from the bank']),
    );
    const others = page.items.filter((r) => r.source !== 'payroll');
    soft(others.length).toBe(62);
    soft(new Set(others.map((r) => `${r.source}|${r.editMode}|${r.lockedReason}`)), 'invoice, bill and payment entries are made by hand too').toEqual(new Set(['manual|correction|null']));
  });

  it('the waiting entry (240,000) is not in the books view; Status "Pending approval" shows its two lines, locked with the sentence of the document', async () => {
    const books = await rowsOf(`${YTD}&status=in_books`);
    soft(books.items.some((r) => r.description.includes('Annual software licence'))).toBe(false);
    const waiting = await rowsOf(`${YTD}&status=pending_approval`);
    soft(waiting.total).toBe(2);
    soft(waiting.includesUnposted).toBe(true);
    soft(new Set(waiting.items.map((r) => `${r.status}|${r.editMode}|${r.lockedReason}`))).toEqual(new Set(['pending_approval|locked|Waiting for approval. The approver can reject it so it can be fixed']));
    soft(waiting.items.map((r) => r.baseDebit).sort()).toEqual(['0.00', '240000.00']);
  });

  it('Finance has no export (404), and the five built-in views are in the saved view list with their names', async () => {
    const exp = await t.as(FINANCE).get(`${API}/ledger/rows/export?from=${FIRST}&to=${TODAY}`);
    expect([exp.status, exp.body]).toEqual([404, NOT_FOUND]);
    const views = await getJson<SheetSavedView[]>(FINANCE, '/sheet/views');
    soft(views.filter((v) => v.builtIn).map((v) => v.name)).toEqual(['All lines in the books', "This month's expenses by project", 'Waiting for approval', 'USD lines', 'Revenue by client']);
  });
});

// ===================================================================================================================== step 2

describe('step 2: filters and the totals formulas (Finance)', () => {
  it('(a) "This month\'s expenses by project": three lines, Debit PKR 195,000.00, Credit 0.00; Average 65,000.00, Count 3, Minimum 45,000.00, Maximum 100,000.00', async () => {
    const views = await getJson<SheetSavedView[]>(FINANCE, '/sheet/views');
    const view = views.find((v) => v.id === 'builtin:month-expenses-by-project')!;
    expect(view.definition.filters).toMatchObject({ status: 'in_books', range: { preset: 'this_month' }, group: 'expense' });
    const page = await rowsOf(`from=2026-11-01&to=${TODAY}&status=in_books&group=expense`);
    soft(page.total).toBe(3);
    soft([page.totals.debit, page.totals.credit]).toEqual(['195000.00', '0.00']);
    soft(page.items.map((r) => [r.baseDebit, r.description]).sort()).toEqual([
      ['100000.00', 'Office rent and utilities'],
      ['45000.00', 'Office supplies'],
      ['50000.00', 'Software and cloud subscriptions'],
    ]);
    const list = page.items.map((r) => r.baseDebit);
    soft(aggregate(list, 'sum')).toBe('195000.00');
    soft(aggregate(list, 'avg')).toBe('65000.00');
    soft(aggregate(list, 'count')).toBe('3');
    soft(aggregate(list, 'min')).toBe('45000.00');
    soft(aggregate(list, 'max')).toBe('100000.00');
  });

  it('(b) Last month (1 to 31 October) and "Expenses": four lines (rent, subscriptions, the 85,000 hosting bill, the 800,000 salaries), Debit PKR 1,035,000.00; (c) sorted by Debit (PKR): 50,000.00 first, 800,000.00 last', async () => {
    const page = await rowsOf('from=2026-10-01&to=2026-10-31&status=in_books&group=expense');
    soft(page.total, 'four lines').toBe(4);
    soft(page.totals.debit).toBe('1035000.00');
    soft(page.items.map((r) => r.baseDebit).sort((a, b) => Number(a) - Number(b))).toEqual(['50000.00', '85000.00', '100000.00', '800000.00']);
  });

  it('(d) typing "Salaries" in the search box (all lines of the finance year): only the four "Salaries for ..." lines remain ("4 lines of 70"), Debit PKR 3,200,000.00', async () => {
    const page = await rowsOf(`${YTD}&status=in_books`);
    const found = search(page.items, 'Salaries');
    soft(found.length, '4 lines of 70 (the bank lines of the salary entries say "Paid from the bank")').toBe(4);
    soft(page.total).toBe(70);
    soft(sumOf(found, 'baseDebit')).toBe('3200000.00');
    soft(sumOf(found, 'baseCredit')).toBe('0.00');
    soft(found.filter((r) => r.accountCode === '5100')).toHaveLength(4);
  });

  it('(e) Custom dates 2026-10-01 to 2026-10-31: 16 lines (eight entries of two lines), the same as Last month', async () => {
    const custom = await rowsOf('from=2026-10-01&to=2026-10-31&status=in_books');
    soft(custom.total).toBe(16);
    soft(new Set(custom.items.map((r) => r.entryNumber)).size).toBe(8);
    soft([custom.totals.debit, custom.totals.credit], 'rent, subscriptions, salaries, two invoices, the hosting bill and two payments').toEqual(['3085000.00', '3085000.00']);
  });
});

// ===================================================================================================================== step 3

describe('step 3: a draft cell (Finance)', () => {
  it('Save draft (not Submit): the two lines of "Hand check draft" show with the pencil (Status "Draft")', async () => {
    const res = await t.as(FINANCE).post(`${API}/journal-entries`).send({
      date: TODAY,
      description: 'Hand check draft',
      lines: [
        { accountId: await accountId(t, '5200'), debit: '10000.00' },
        { accountId: await accountId(t, '1100'), credit: '10000.00' },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.status).toBe('draft');
    draftEntry = { id: res.body.id, number: res.body.number };
    const drafts = await rowsOf(`${YTD}&status=draft`);
    const mine = drafts.items.filter((r) => r.entryNumber === draftEntry.number);
    soft(mine).toHaveLength(2);
    soft(new Set(mine.map((r) => `${r.editMode}|${r.lockedReason}`))).toEqual(new Set(['draft|null']));
  });

  it('typing 12,000 in the Debit cell of the 5200 line: BOTH lines read 12,000.00, the draft still balances; the description can be changed; the zero side is refused', async () => {
    const view = async () => (await getJson<{ lines: Array<{ id: string; accountCode: string; debit: string; credit: string; description: string | null }> }>(FINANCE, `/journal-entries/${draftEntry.id}`)).lines;
    let lines = await view();
    const office = lines.find((l) => l.accountCode === '5200')!;
    const edited = await t.as(FINANCE).patch(`${API}/journal-entries/${draftEntry.id}/lines/${office.id}`).send({ debit: '12000.00' });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    lines = await view();
    soft(lines.map((l) => [l.accountCode, l.debit, l.credit]).sort()).toEqual([
      ['1100', '0.00', '12000.00'],
      ['5200', '12000.00', '0.00'],
    ]);
    soft(lines.find((l) => l.id === office.id), 'an old line id is gone: Module 9 makes new lines').toBeUndefined();

    const office2 = lines.find((l) => l.accountCode === '5200')!;
    const text = await t.as(FINANCE).patch(`${API}/journal-entries/${draftEntry.id}/lines/${office2.id}`).send({ description: 'Hand check draft, edited' });
    soft(text.status, 'the description edit').toBe(200);

    lines = await view();
    const bank = lines.find((l) => l.accountCode === '1100')!;
    const wrongSide = await t.as(FINANCE).patch(`${API}/journal-entries/${draftEntry.id}/lines/${bank.id}`).send({ debit: '5.00' });
    soft([wrongSide.status, wrongSide.body.code], 'the zero side of a line is never editable').toEqual([400, 'wrong_side']);
  });

  it('optional: an amount edit on a draft of three lines answers the sentence of the document, and the draft stays a draft', async () => {
    const res = await t.as(FINANCE).post(`${API}/journal-entries`).send({
      date: TODAY,
      description: 'Hand check three lines',
      lines: [
        { accountId: await accountId(t, '5200'), debit: '6000.00' },
        { accountId: await accountId(t, '5300'), debit: '4000.00' },
        { accountId: await accountId(t, '1100'), credit: '10000.00' },
      ],
    });
    expect(res.status).toBe(201);
    const line = (res.body.lines as Array<{ id: string; accountCode: string }>).find((l) => l.accountCode === '5200')!;
    const edit = await t.as(FINANCE).patch(`${API}/journal-entries/${res.body.id}/lines/${line.id}`).send({ debit: '7000.00' });
    soft([edit.status, edit.body.code]).toEqual([400, 'needs_composer']);
    soft(edit.body.message).toContain('This entry has more than two lines. Open it, reverse it and enter the corrected entry');
    soft((await getJson<{ status: string }>(FINANCE, `/journal-entries/${res.body.id}`)).status).toBe('draft');
  });

  it('the draft edits are audited as finance.entry.updated', async () => {
    soft(await prisma.auditLog.count({ where: { action: 'finance.entry.updated', targetId: draftEntry.number } })).toBe(2);
  });
});

// ===================================================================================================================== step 4, first half

describe('step 4 (first half): correct a posted cell, Submit both for approval (Finance), then the Director sees two items to approve in order', () => {
  it('Last month, search "Software and cloud": ONE line (5300, Debit 50,000.00, 15 October); Finance corrects it to 45,000 and both drafts wait for the Director', async () => {
    const october = await rowsOf('from=2026-10-01&to=2026-10-31&status=in_books');
    const hits = search(october.items, 'Software and cloud');
    expect(hits, 'one line remains').toHaveLength(1);
    const line = hits[0];
    soft([line.accountCode, line.baseDebit, line.date, line.editMode]).toEqual(['5300', '50000.00', '2026-10-15', 'correction']);
    original.entryId = line.entryId;
    original.lineId = line.id;
    original.number = line.entryNumber;

    const res = await t.as(FINANCE).post(`${API}/journal-entries/${original.entryId}/correction`).send({ reason: REASON, submit: true, edits: [{ lineId: original.lineId, debit: '45000.00' }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    reversal = { id: res.body.reversal.id, number: res.body.reversal.number };
    corrected = { id: res.body.corrected.id, number: res.body.corrected.number };
    soft(res.body.original.number).toBe(original.number);
    soft([res.body.reversal.status, res.body.corrected.status]).toEqual(['pending_approval', 'pending_approval']);
    soft(res.body.reversal.reversalOfNumber).toBe(original.number);
    soft(res.body.corrected.correctsNumber).toBe(original.number);
    soft((res.body.corrected.lines as Array<{ accountCode: string; debit: string; credit: string }>).map((l) => [l.accountCode, l.debit, l.credit]).sort(), 'the other side follows').toEqual([
      ['1100', '0.00', '45000.00'],
      ['5300', '45000.00', '0.00'],
    ]);
    soft(res.body.reversal.date, 'dated today').toBe(TODAY);
    soft(res.body.corrected.date).toBe(TODAY);
    soft([res.body.reversal.needsStepUp, res.body.corrected.needsStepUp], '50,000 and 45,000 are not above 50,000: no confirm again').toEqual([false, false]);
  });

  it('after the list refreshes the old row has a lock "Already being corrected by JE-B"', async () => {
    const october = await rowsOf('from=2026-10-01&to=2026-10-31&status=in_books');
    const row = october.items.find((r) => r.id === original.lineId)!;
    soft([row.editMode, row.lockedReason]).toEqual(['locked', `Already being corrected by ${corrected.number}`]);
  });

  it('Approvals (the Director): the reversal and the corrected copy made by Sana Malik are there, with the licence entry that was already waiting; the copy says "Approve JE-A first" and cannot be approved yet', async () => {
    const inbox = await getJson<{ total: number; items: Array<{ id: string; number: string; description: string; makerName: string; canApprove: boolean; approvalWaitsForNumber: string | null }> }>(DIRECTOR, '/journal-entries?awaitingMe=true');
    soft(inbox.total, 'three items, not two: the licence of the demo books waits too').toBe(3);
    const byNumber = new Map(inbox.items.map((i) => [i.number, i]));
    soft(new Set(inbox.items.map((i) => i.makerName))).toEqual(new Set(['Sana Malik']));
    soft(byNumber.get(reversal.number)?.canApprove, 'the reversal can be approved').toBe(true);
    soft(byNumber.get(corrected.number)?.canApprove, 'the copy has no Approve and post button yet').toBe(false);
    soft(byNumber.get(corrected.number)?.approvalWaitsForNumber).toBe(reversal.number);
    soft(inbox.items.find((i) => i.description === 'Annual software licence renewal')).toBeDefined();
  });

  it('approving the copy first is refused: 409 correction_needs_reversal, "JE-A (the reversal of JE-...) must be approved first"', async () => {
    const r = await t.as(DIRECTOR).post(`${API}/journal-entries/${corrected.id}/approve`).send({});
    soft([r.status, r.body.code]).toEqual([409, 'correction_needs_reversal']);
    soft(r.body.message).toBe(`${reversal.number} (the reversal of ${original.number}) must be approved first`);
  });
});

// ===================================================================================================================== step 5

describe('step 5: import the sample file (Finance)', () => {
  let before = 0;

  it('(a) the preview: "10 rows, 4 good rows in 2 of 5 entries, 6 rows need fixing" and the error of every row, exactly as the document says', async () => {
    before = await prisma.journalEntry.count();
    const r = await upload(FINANCE, '/sheet/import', SAMPLE, 'sample-import.csv');
    expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBe(200);
    const p = r.body as SheetImportPreviewView;
    soft([p.rowCount, p.goodRowCount, p.goodEntryCount, p.entryCount, p.errorRowCount]).toEqual([10, 4, 2, 5, 6]);
    const at = (row: number) => p.rows.find((x) => x.row === row)!;
    for (const row of [2, 3, 8, 9]) soft([row, at(row).ready, at(row).errors], `row ${row} is Ready`).toEqual([row, true, []]);
    for (const row of [4, 5]) soft(at(row).errors.map((e) => [e.code, e.message]), `row ${row}`).toEqual([['unbalanced_entry', 'Entry A2: debits 42,000.00 do not equal credits 40,000.00']]);
    soft(at(6).errors.map((e) => [e.code, e.message]), 'row 6').toEqual([['unknown_account', 'Unknown account 5999']]);
    soft(at(7).errors.map((e) => [e.code, e.message]), 'row 7').toEqual([['other_line_error', 'Another line of this entry has an error']]);
    for (const row of [10, 11]) soft(at(row).errors.map((e) => [e.code, e.message]), `row ${row}`).toEqual([['duplicate_in_file', 'Same as entry A1 in this file (rows 2 to 3)']]);
    soft(p.entries.map((e) => [e.ref, e.ready])).toEqual([['A1', true], ['A2', false], ['A3', false], ['A4', true], ['A5', false]]);
    soft(await prisma.journalEntry.count(), 'the preview saves nothing').toBe(before);
  });

  it('(b) Save 4 good rows as drafts: two drafts (A1, A4), nothing posted; A1 is 15,000.00 on 5300 and 1100, A4 is 1,250.00 (the quoted "1,250.00" was accepted)', async () => {
    const r = await upload(FINANCE, '/sheet/import/commit', SAMPLE, 'sample-import.csv', false);
    expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBe(201);
    const c = r.body as SheetImportCommitView;
    soft(c.created.map((x) => x.ref).sort()).toEqual(['A1', 'A4']);
    soft(c.submitted).toBe(false);
    // the screen shows a yellow warning "3 entries were not saved" after the green message, with the first error of each
    soft(c.skipped.map((s) => [s.ref, s.errors[0]?.message]).sort()).toEqual([
      ['A2', 'Entry A2: debits 42,000.00 do not equal credits 40,000.00'],
      ['A3', 'Unknown account 5999'],
      ['A5', 'Same as entry A1 in this file (rows 2 to 3)'],
    ]);
    importedNumbers = Object.fromEntries(c.created.map((x) => [x.ref, x.number]));
    soft(await prisma.journalEntry.count()).toBe(before + 2);

    const drafts = await rowsOf(`${YTD}&status=draft`);
    const of = (ref: string) => drafts.items.filter((x) => x.entryNumber === importedNumbers[ref]);
    soft(of('A1').map((x) => [x.accountCode, x.description, x.baseDebit, x.baseCredit, x.editMode]).sort()).toEqual([
      ['1100', 'Internet top-up', '0.00', '15000.00', 'draft'],
      ['5300', 'Internet top-up', '15000.00', '0.00', 'draft'],
    ]);
    soft(of('A4').map((x) => [x.accountCode, x.description, x.baseDebit, x.baseCredit, x.editMode]).sort()).toEqual([
      ['1100', 'Printer paper', '0.00', '1250.00', 'draft'],
      ['5200', 'Printer paper', '1250.00', '0.00', 'draft'],
    ]);
    soft(drafts.total, 'the lines of the draft of step 3 (2), the three-line draft (3), A1 (2) and A4 (2)').toBe(9);
    const books = await rowsOf(`${YTD}&status=in_books`);
    soft(books.total, 'nothing is posted: the books did not move').toBe(70);
  });

  it('(c) the same file again: A1 and A4 say "Same as JE-..." (the entries just saved) and there is nothing good to save', async () => {
    const r = await upload(FINANCE, '/sheet/import', SAMPLE, 'sample-import.csv');
    const p = r.body as SheetImportPreviewView;
    soft([p.goodRowCount, p.goodEntryCount]).toEqual([0, 0]);
    for (const [row, ref] of [[2, 'A1'], [3, 'A1'], [8, 'A4'], [9, 'A4']] as const) {
      const e = p.rows.find((x) => x.row === row)!.errors;
      soft(e.map((x) => x.code), `row ${row}`).toEqual(['duplicate_of_existing']);
      soft(e[0]?.message, `row ${row}`).toMatch(new RegExp(`^Same as ${importedNumbers[ref]} \\(`));
    }
    const commit = await upload(FINANCE, '/sheet/import/commit', SAMPLE, 'sample-import.csv', false);
    soft([commit.status, commit.body.code]).toEqual([409, 'nothing_to_save']);
  });

  it('(d) the second file with "Also submit" ticked: one draft entry submitted for approval, Pending approval, and the Director sees it in Approvals', async () => {
    const r = await upload(FINANCE, '/sheet/import/commit', SECOND, 'second-import.csv', true);
    expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBe(201);
    const c = r.body as SheetImportCommitView;
    soft([c.created.length, c.submitted, c.created[0]?.ref]).toEqual([1, true, 'B1']);
    secondEntry = { id: c.created[0].id, number: c.created[0].number };
    const entry = await getJson<{ status: string; totalBase: string; description: string }>(FINANCE, `/journal-entries/${secondEntry.id}`);
    soft([entry.status, entry.totalBase, entry.description]).toEqual(['pending_approval', '9000.00', 'Courier charges']);
    const inbox = await getJson<{ items: Array<{ number: string }> }>(DIRECTOR, '/journal-entries?awaitingMe=true');
    soft(inbox.items.map((i) => i.number)).toContain(secondEntry.number);
  });

  it('(e) an Excel file: refused with "This looks like an Excel file. Save it as CSV (UTF-8) first", nothing saved', async () => {
    const entries = await prisma.journalEntry.count();
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]), Buffer.alloc(120, 0x41)]);
    const r = await upload(FINANCE, '/sheet/import', zip, 'sample-import.xlsx');
    soft([r.status, r.body.code]).toEqual([400, 'excel_not_supported']);
    soft(r.body.errors?.[0]?.message).toBe('This looks like an Excel file. Save it as CSV (UTF-8) first');
    const commit = await upload(FINANCE, '/sheet/import/commit', zip, 'sample-import.xlsx', false);
    soft([commit.status, commit.body.code]).toEqual([400, 'excel_not_supported']);
    soft(await prisma.journalEntry.count()).toBe(entries);
  });
});

// ===================================================================================================================== step 6

describe('step 6: saved views (Finance, then the Director)', () => {
  it('Save view "October expenses by project", shared: 201; a second view with the same name: "You already have a view named ..."', async () => {
    const r = await t.as(FINANCE).post(`${API}/sheet/views`).send({ name: VIEW_NAME, shared: true, definition: VIEW_DEFINITION });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    savedViewId = r.body.id;
    soft([r.body.name, r.body.shared, r.body.mine, r.body.ownerEmpId, r.body.builtIn]).toEqual([VIEW_NAME, true, true, FINANCE, false]);
    soft(r.body.definition.columns.description, 'the column width comes back').toEqual({ width: 420 });
    soft(r.body.definition.filters).toMatchObject({ range: { preset: 'last_month' }, group: 'expense', status: 'in_books' });
    const again = await t.as(FINANCE).post(`${API}/sheet/views`).send({ name: VIEW_NAME, shared: false, definition: VIEW_DEFINITION });
    soft([again.status, again.body.code, again.body.message]).toEqual([409, 'view_name_taken', `You already have a view named "${VIEW_NAME}"`]);
  });

  it('the Director sees it ("shared by ACV-0010"), can use it, has no Rename or Delete for it (403 not_owner), and a personal view of his own is not seen by Finance', async () => {
    const list = await getJson<SheetSavedView[]>(DIRECTOR, '/sheet/views');
    const view = list.find((v) => v.id === savedViewId)!;
    soft([view.name, view.shared, view.mine, view.ownerEmpId]).toEqual([VIEW_NAME, true, false, FINANCE]);
    soft(view.definition.filters).toMatchObject({ range: { preset: 'last_month' }, group: 'expense' });
    const rename = await t.as(DIRECTOR).patch(`${API}/sheet/views/${savedViewId}`).send({ name: 'Director renames it' });
    soft([rename.status, rename.body.code]).toEqual([403, 'not_owner']);
    const del = await t.as(DIRECTOR).delete(`${API}/sheet/views/${savedViewId}`);
    soft([del.status, del.body.code]).toEqual([403, 'not_owner']);

    const own = await t.as(DIRECTOR).post(`${API}/sheet/views`).send({ name: 'Director private view', shared: false, definition: VIEW_DEFINITION });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const finance = await getJson<SheetSavedView[]>(FINANCE, '/sheet/views');
    soft(finance.some((v) => v.id === own.body.id), 'Finance does not see a private view of the Director').toBe(false);
    const peek = await t.as(FINANCE).patch(`${API}/sheet/views/${own.body.id}`).send({ name: 'Peek' });
    soft(peek.status, 'a private view of someone else answers 404').toBe(404);
    const peekDelete = await t.as(FINANCE).delete(`${API}/sheet/views/${own.body.id}`);
    soft(peekDelete.status).toBe(404);
  });
});

// ===================================================================================================================== step 7 and 8, before the pair is approved

describe('step 7 (books before step 4\'s approvals): the export (Director)', () => {
  it('Finance: 404; the Director without confirming again: 403 step_up_required; after "Confirm it\'s you": the file', async () => {
    const finance = await t.as(FINANCE).get(`${API}/ledger/rows/export?${YTD}`);
    expect([finance.status, finance.body]).toEqual([404, NOT_FOUND]);
    await forgetStepUp(DIRECTOR);
    const first = await t.as(DIRECTOR).get(`${API}/ledger/rows/export?${YTD}&status=in_books`);
    soft([first.status, first.body.code]).toEqual([403, 'step_up_required']);
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/ledger/rows/export?${YTD}&status=in_books`);
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    exportsDone++;
    soft(r.headers['content-disposition']).toBe(`attachment; filename="ledger-sheet-${FIRST}-${TODAY}-CONFIDENTIAL.csv"`);
    const lines = r.text.replace(BOM_START, '').split(NL);
    soft(lines[0]).toMatch(/^"Confidential, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} 2026 \d{2}:\d{2} \(Pakistan time\)"$/);
    soft(lines[1], 'line 2 is the header').toBe(HEADER);
    const table = parseCsv(r.text);
    const data = table.slice(2);
    soft(data.length, '70 rows before the approvals').toBe(70);
    const col = (name: string) => table[1].indexOf(name);
    const total = (name: string) => data.reduce((s, row) => s + BigInt(row[col(name)].replace('.', '')), 0n);
    soft(total('base_debit') === total('base_credit') && total('base_debit') === 1664000000n, 'sum of base_debit equals sum of base_credit and 16,640,000.00').toBe(true);
    const usd = data.filter((row) => row[col('currency')] === 'USD');
    soft(usd.map((row) => [row[col('rate')], row[col('date')]])).toEqual([['280.000000', '2026-09-20'], ['280.000000', '2026-09-20']]);
    soft(data.every((row) => /^\d+\.\d{2}$/.test(row[col('base_debit')]) && /^\d+\.\d{2}$/.test(row[col('base_credit')])), 'amounts are plain numbers').toBe(true);
    soft(r.text).not.toMatch(/USD at|per USD|display_/);
    soft(data.map((row) => row[col('date')]), 'newest first').toEqual([...data.map((row) => row[col('date')])].sort().reverse());
  });
});

describe('step 8 (books before step 4\'s approvals): the graphs (Director)', () => {
  it('the five cards: Cash in bank 3,520,000.00; this month revenue 600,000.00, expenses 195,000.00, profit 405,000.00; unpaid 2,800,000.00 (5 invoices); changes -52.0, -17.0, -60.1, cash +12.8', async () => {
    const k = await kpis();
    soft([k.cash, k.revenue, k.expenses, k.profit, k.unpaidInvoices]).toEqual(['3520000.00', '600000.00', '195000.00', '405000.00', '2800000.00']);
    soft([k.revenueDelta, k.expensesDelta, k.profitDelta, k.cashDelta]).toEqual([-52, -17, -60.1, 12.8]);
    soft([k.unpaidCount, k.overdueCount], '5 invoices, 4 of them overdue (counted from the due date)').toEqual([5, 4]);
    soft(k.asOf).toBe(TODAY);
  });

  it('the six graphs of "This finance year"', async () => {
    const re = await revExp();
    soft(re.months).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    soft(re.revenue).toEqual(['1200000.00', '1300000.00', '1500000.00', '1250000.00', '600000.00']);
    soft(re.expenses).toEqual(['950000.00', '1030000.00', '950000.00', '1035000.00', '195000.00']);
    soft(re.profit).toEqual(['250000.00', '270000.00', '550000.00', '215000.00', '405000.00']);
    soft(aggregate(re.profit, 'sum')).toBe('1690000.00');
    soft((await cashSeries()).cash, 'cash at each month end').toEqual(['3550000.00', '3220000.00', '3270000.00', '3120000.00', '3520000.00']);

    const b = await breakdown();
    soft(b.slices.map((s) => [s.name, s.amount, s.share])).toEqual([
      ['Salary expense', '3200000.00', 76.9],
      ['Office expenses', '545000.00', 13.1],
      ['Software and subscriptions', '415000.00', 10],
    ]);
    soft(b.total).toBe('4160000.00');

    const a = await aging();
    soft(a.buckets.map((x) => [x.key, x.amount])).toEqual([['0-30', '600000.00'], ['31-60', '700000.00'], ['61-90', '1200000.00'], ['90+', '300000.00']]);
    soft(a.total).toBe('2800000.00');

    const byProject = await profitBy('project');
    soft(byProject.rows.map((r) => [r.label.split(' ')[0], r.profit])).toEqual([['DEMO-WEB', '3370000.00'], ['DEMO-APP', '2315000.00']]);
    soft([byProject.untagged.revenue, byProject.untagged.costs, byProject.untagged.profit]).toEqual(['0.00', '3995000.00', '-3995000.00']);
    soft(aggregate([...byProject.rows.map((r) => r.profit), byProject.untagged.profit], 'sum')).toBe('1690000.00');

    const byClient = await profitBy('client');
    soft(byClient.rows.map((r) => [r.label, r.profit])).toEqual([['Lakeview Logistics', '3450000.00'], ['Northgate Retail', '1700000.00'], ['Harbor Analytics', '700000.00']]);
    soft(byClient.untagged.profit).toBe('-4160000.00');
  });

  it('click a bar: September revenue (800,000.00 and 700,000.00, total 1,500,000.00); DEMO-WEB (3,370,000.00); 61 to 90 days (the 15 September invoice 500,000.00 and the USD invoice 700,000.00); the Software and subscriptions slice (415,000.00)', async () => {
    const sept = await lineDrill(`kind=revenue-month&key=2026-09&${YTD}`);
    soft(sept.items.map((i) => i.amount).sort()).toEqual(['700000.00', '800000.00']);
    soft([sept.count, sept.total.pkr]).toEqual([2, '1500000.00']);
    soft(aggregate(sept.items.map((i) => i.amount), 'sum')).toBe('1500000.00');

    const web = (await profitBy('project')).rows[0];
    const webDrill = await lineDrill(`kind=project&key=${web.key}&${YTD}`);
    soft([webDrill.total.pkr, aggregate(webDrill.items.map((i) => i.amount), 'sum')]).toEqual(['3370000.00', '3370000.00']);

    const bucket = await drill('kind=aging-bucket&key=61-90');
    if (bucket.kind !== 'aging-bucket') throw new Error('Invoices were expected');
    soft(bucket.items.map((i) => [i.issueDate, i.open]).sort()).toEqual([['2026-09-15', '500000.00'], ['2026-09-20', '700000.00']]);
    soft(bucket.total.pkr).toBe('1200000.00');

    const software = (await breakdown()).slices.find((s) => s.code === '5300')!;
    const slice = await lineDrill(`kind=expense-account&key=${software.key}&${YTD}`);
    soft([slice.total.pkr, aggregate(slice.items.map((i) => i.amount), 'sum')]).toEqual(['415000.00', '415000.00']);
  });

  it('the USD view: rate 280.000000 saved on 20 Sep 2026, Cash in bank USD 12,571.43, Unpaid invoices USD 10,000.00, the DEMO-WEB total USD 12,035.71 = PKR 3,370,000.00', async () => {
    const k = await kpis('USD');
    soft([k.currency, k.rate, k.rateDate]).toEqual(['USD', '280.000000', '2026-09-20']);
    soft([k.cash, k.unpaidInvoices]).toEqual(['12571.43', '10000.00']);
    const web = (await profitBy('project')).rows[0];
    const d = await lineDrill(`kind=project&key=${web.key}&${YTD}&currency=USD`);
    soft([d.total.display, d.total.pkr]).toEqual(['12035.71', '3370000.00']);
    soft((await kpis('PKR')).currency, 'PKR is what opens by default').toBe('PKR');
  });

  it('the same numbers as the statements (Module 10): net profit 1,690,000.00, operating expenses (4,160,000.00), bank 3,520,000.00, receivables 2,800,000.00, the same four age groups', async () => {
    const income = await statement('income');
    soft(lineAmount(income, 'Net profit for the period')).toBe('1690000.00');
    soft(lineAmount(income, 'Total operating expenses')).toBe('-4160000.00');
    const balance = await statement('balance-sheet');
    soft(lineByCode(balance, '1100')).toBe('3520000.00');
    soft(lineByCode(balance, '1200')).toBe('2800000.00');
    const ages = await report('ar-aging');
    const total = ages.table!.rows.find((r) => r.isTotal)!;
    soft(total.cells).toMatchObject({ d0_30: '600000.00', d31_60: '700000.00', d61_90: '1200000.00', d90_plus: '300000.00', total: '2800000.00' });
  });
});

// ===================================================================================================================== step 4, second half

describe('step 4 (second half): the Director approves the reversal, then the copy (no confirm again), and the original shows Reversed', () => {
  it('approving the reversal (50,000.00) and then the copy (45,000.00) needs no "confirm again"', async () => {
    await forgetStepUp(DIRECTOR);
    const first = await t.as(DIRECTOR).post(`${API}/journal-entries/${reversal.id}/approve`).send({});
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const copy = await getJson<{ canApprove: boolean; approvalWaitsForNumber: string | null }>(DIRECTOR, `/journal-entries/${corrected.id}`);
    soft([copy.canApprove, copy.approvalWaitsForNumber], 'Back in Approvals the copy no longer says "first"').toEqual([true, null]);
    const second = await t.as(DIRECTOR).post(`${API}/journal-entries/${corrected.id}/approve`).send({});
    expect(second.status, JSON.stringify(second.body)).toBe(200);
  });

  it('Finance: Last month the original line has the status Reversed ("Reversed by JE-A"); This month, "Software and cloud": three lines (50,000.00 debit, 50,000.00 credit locked as a reversal, 45,000.00 debit "Corrects JE-...")', async () => {
    const october = await rowsOf('from=2026-10-01&to=2026-10-31&status=in_books');
    const old = october.items.find((r) => r.id === original.lineId)!;
    soft([old.status, old.lockedReason, old.reversedByNumber]).toEqual(['reversed', `Reversed by ${reversal.number}`, reversal.number]);

    const november = await rowsOf(`from=2026-11-01&to=${TODAY}&status=in_books`);
    const hits = search(november.items, 'Software and cloud').sort((a, b) => a.date.localeCompare(b.date) || a.entryNumber.localeCompare(b.entryNumber));
    expect(hits, 'three lines').toHaveLength(3);
    const own = hits.find((r) => r.date === '2026-11-18')!;
    soft([own.baseDebit, own.status]).toEqual(['50000.00', 'posted']);
    const rev = hits.find((r) => r.entryNumber === reversal.number)!;
    soft([rev.baseCredit, rev.baseDebit, rev.date, rev.editMode, rev.lockedReason]).toEqual(['50000.00', '0.00', TODAY, 'locked', 'A reversal cannot be corrected. Make a new entry']);
    const copy = hits.find((r) => r.entryNumber === corrected.number)!;
    soft([copy.baseDebit, copy.status, copy.date, copy.correctsNumber]).toEqual(['45000.00', 'posted', TODAY, original.number]);
  });

  it('reversing the reversal from its page is refused: 409 already_corrected naming the corrected copy (and nothing is created)', async () => {
    const entries = await prisma.journalEntry.count();
    const r = await t.as(FINANCE).post(`${API}/journal-entries/${reversal.id}/reverse`).send({ reason: 'Hand check: try to bring the old entry back' });
    soft([r.status, r.body.code, r.body.correctedBy]).toEqual([409, 'already_corrected', corrected.number]);
    soft(await prisma.journalEntry.count()).toBe(entries);
  });
});

describe('step 8 (after the pair): the figures that moved, and the ones that did not', () => {
  it('the table of the document: expenses 190,000.00, profit 410,000.00, cash 3,525,000.00, software 410,000.00, expenses of the year 4,155,000.00, profit of the year 1,695,000.00, not tagged costs 3,990,000.00', async () => {
    const k = await kpis();
    soft([k.expenses, k.profit, k.cash, k.revenue, k.unpaidInvoices]).toEqual(['190000.00', '410000.00', '3525000.00', '600000.00', '2800000.00']);
    const re = await revExp();
    soft(re.expenses[4], 'the November expense bar').toBe('190000.00');
    soft(re.profit[4], 'the November profit').toBe('410000.00');
    soft(re.expenses.slice(0, 4), 'October and everything earlier did not move').toEqual(['950000.00', '1030000.00', '950000.00', '1035000.00']);
    soft(re.profit.slice(0, 4)).toEqual(['250000.00', '270000.00', '550000.00', '215000.00']);
    soft(re.revenue, 'every revenue figure is unchanged').toEqual(['1200000.00', '1300000.00', '1500000.00', '1250000.00', '600000.00']);
    soft((await cashSeries()).cash[4], 'the last cash point').toBe('3525000.00');
    const b = await breakdown();
    soft(b.slices.find((s) => s.code === '5300')?.amount).toBe('410000.00');
    soft(b.total).toBe('4155000.00');
    soft(aggregate(re.profit, 'sum')).toBe('1695000.00');
    const byProject = await profitBy('project');
    soft([byProject.untagged.costs, byProject.untagged.profit]).toEqual(['3990000.00', '-3990000.00']);
    soft(byProject.rows.map((r) => r.profit), 'the projects did not move').toEqual(['3370000.00', '2315000.00']);
    soft(lineAmount(await statement('income'), 'Total operating expenses')).toBe('-4155000.00');
    soft(lineAmount(await statement('income'), 'Net profit for the period')).toBe('1695000.00');
    const october = await getJson<InsightRevenueExpenseView>(DIRECTOR, '/insights/revenue-expense?from=2026-10-01&to=2026-10-31');
    soft(october.profit, 'October profit stays 215,000.00').toEqual(['215000.00']);
  });

  it('the sheet moved too: +4 lines and +95,000.00 on each side, and the export (confirmed again) now has 74 rows', async () => {
    const page = await rowsOf(`${YTD}&status=in_books`);
    soft(page.total).toBe(74);
    soft([page.totals.debit, page.totals.credit]).toEqual(['16735000.00', '16735000.00']);
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/ledger/rows/export?${YTD}&status=in_books`);
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    exportsDone++;
    soft(parseCsv(r.text).length - 2).toBe(74);
  });

  it('approving the second imported file\'s entry (B1, 9,000.00) moves November expenses by 9,000.00', async () => {
    const approve = await t.as(DIRECTOR).post(`${API}/journal-entries/${secondEntry.id}/approve`).send({});
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    soft((await kpis()).expenses).toBe('199000.00');
  });
});

// ===================================================================================================================== step 9 and 10

describe('step 9: the Owner views and exports, but cannot edit, import or correct', () => {
  it('rows: a posted line is "Posted: read-only. The finance person makes corrections" (the Director too); no import, no edit, no correction (404)', async () => {
    for (const who of [OWNER, DIRECTOR]) {
      const page = await rowsOf(`from=2026-10-01&to=2026-10-31&status=in_books&group=expense`, who);
      const rent = page.items.find((r) => r.description === 'Office rent and utilities')!;
      soft([who, rent.editMode, rent.lockedReason]).toEqual([who, 'locked', 'Posted: read-only. The finance person makes corrections']);
      const imp = await upload(who, '/sheet/import', SAMPLE, 'sample-import.csv');
      soft([who, imp.status, imp.body]).toEqual([who, 404, NOT_FOUND]);
      const commit = await upload(who, '/sheet/import/commit', SAMPLE, 'sample-import.csv', false);
      soft([who, commit.status]).toEqual([who, 404]);
      const edit = await t.as(who).patch(`${API}/journal-entries/${draftEntry.id}/lines/${original.lineId}`).send({ debit: '1.00' });
      soft([who, edit.status]).toEqual([who, 404]);
      const correction = await t.as(who).post(`${API}/journal-entries/${rent.entryId}/correction`).send({ edits: [{ lineId: rent.id, debit: '1.00' }] });
      soft([who, correction.status]).toEqual([who, 404]);
    }
  });

  it('Saved views: the five built-in views and "October expenses by project (shared by ACV-0010)" (not the Director\'s private view); the Owner may save a personal one', async () => {
    const views = await getJson<SheetSavedView[]>(OWNER, '/sheet/views');
    soft(views.filter((v) => v.builtIn)).toHaveLength(5);
    soft(views.filter((v) => !v.builtIn).map((v) => [v.name, v.ownerEmpId])).toEqual([[VIEW_NAME, FINANCE]]);
    const own = await t.as(OWNER).post(`${API}/sheet/views`).send({ name: 'Owner personal view', shared: false, definition: VIEW_DEFINITION });
    soft([own.status, own.body.mine]).toEqual([201, true]);
  });

  it('Export works after "confirm again": the first line says exported by ACV-0001; Insights shows the same cards as the Director', async () => {
    await forgetStepUp(OWNER);
    const refused = await t.as(OWNER).get(`${API}/ledger/rows/export?${YTD}`);
    soft([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    await t.stepUp(OWNER);
    const r = await t.as(OWNER).get(`${API}/ledger/rows/export?${YTD}`);
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    exportsDone++;
    soft(r.text.replace(BOM_START, '').split(NL)[0]).toMatch(/^"Confidential, exported by ACV-0001 on /);
    soft(await kpis('PKR', OWNER)).toEqual(await kpis('PKR', DIRECTOR));
  });
});

describe('step 10: the CTO cannot open either screen', () => {
  it('both address-bar routes answer {"statusCode":404,"code":"not_found","message":"Not found"}, and the refusals are audited', async () => {
    for (const path of [`/ledger/rows?${YTD}`, '/insights/kpis', '/sheet/views', `/ledger/rows/export?${YTD}`]) {
      const r = await t.as(CTO).get(`${API}${path}`);
      soft([path, r.status, r.body]).toEqual([path, 404, NOT_FOUND]);
    }
    soft(await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: CTO } } })).toBeGreaterThanOrEqual(4);
  });
});

// ===================================================================================================================== step 11 and 12

describe('step 11: the rules in the database and the audit log', () => {
  it('the audit rows, in order: the two draft edits, the correction, the two imports, the views, one export per file', async () => {
    const rows = await prisma.$queryRaw<Array<{ action: string; target_id: string | null }>>`
      SELECT action, target_id FROM audit_log
      WHERE action LIKE 'finance.sheet.%' OR action IN ('finance.entry.correction_created', 'finance.entry.updated', 'sheet.exported')
      ORDER BY occurred_at, id`;
    const actions = rows.map((r) => r.action);
    soft(actions).toEqual([
      'finance.entry.updated',
      'finance.entry.updated',
      'finance.entry.correction_created',
      'finance.sheet.imported',
      'finance.sheet.imported',
      'finance.sheet.view_saved',
      'finance.sheet.view_saved',
      'sheet.exported',
      'sheet.exported',
      'finance.sheet.view_saved',
      'sheet.exported',
    ]);
    soft(rows.find((r) => r.action === 'finance.entry.correction_created')?.target_id, 'the number of the old subscription entry').toBe(original.number);
    soft(actions.filter((a) => a === 'sheet.exported')).toHaveLength(exportsDone);
  });

  it('the refusals of steps 7 and 10 are access.denied rows', async () => {
    soft(await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: FINANCE }, targetId: { contains: '/ledger/rows/export' } } })).toBeGreaterThanOrEqual(1);
    soft(await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: CTO }, targetId: { contains: '/insights/kpis' } } })).toBeGreaterThanOrEqual(1);
  });

  it('the two entries of step 4 are both posted, one is the copy; an UPDATE of a posted entry is refused by the database', async () => {
    const rows = await prisma.$queryRaw<Array<{ number: string; status: string; is_copy: boolean }>>`
      SELECT number, status, corrects_id IS NOT NULL AS is_copy FROM journal_entries
      WHERE description LIKE 'Correction of %' OR description LIKE 'Reversal of %' ORDER BY number`;
    soft(rows.map((r) => [r.number, r.status, r.is_copy])).toEqual(
      [
        [reversal.number, 'posted', false],
        [corrected.number, 'posted', true],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    await expect(prisma.$executeRawUnsafe("UPDATE journal_entries SET description = 'x' WHERE description LIKE 'Correction of %'")).rejects.toThrow();
  });

  it('step 12: the Module 11 database files the document lists exist (the list is checked by hand against the folder)', () => {
    const doc = readFileSync(resolve(DOCS, 'M11-ACCEPTANCE.md'), 'utf8');
    const step12 = doc.slice(doc.indexOf('12. With PostgreSQL and Redis running'), doc.indexOf('13. To start the demo over'));
    const names = [...step12.matchAll(/`(m11-[a-z-]+)`/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const name of names) expect(() => readFileSync(resolve(__dirname, `${name}.test.ts`), 'utf8'), name).not.toThrow();
  });
});
