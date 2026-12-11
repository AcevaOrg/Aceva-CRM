import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntryView, FinancialStatementView, InsightProfitTrendView, SheetCorrectionResultView, SheetRowsPage } from '@aceva/contracts';
import { dec } from '../src/common/money';
import { JournalService } from '../src/finance/journal.service';
import { LedgerQueryService } from '../src/finance/ledger-query.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, accountId, approveEntry, closeMonth, makeInvoice, pair, postEntry, postPayrollEntry } from './helpers/finance-fixtures';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B3b: editing in the spreadsheet, through the real endpoints (design 4.5, 5.4, Example C).
 *   PATCH /journal-entries/:id/lines/:lineId   a cell of a DRAFT (the maker only)
 *   POST  /journal-entries/:id/correction      a POSTED manual entry becomes two drafts: a reversal and a corrected copy
 *
 * The story of the file: Example C and its books after every step, the links and the history, the order of approval (copy first is
 * refused, by the API and by the database), atomic creation (a forced failure of the second insert leaves nothing), who may do what,
 * every refusal of the table in 4.5 and of the correction's checks, closed months, a USD entry, the PKR default, and that Module 9's own
 * `reverse()` still behaves exactly as before the refactor. The books are read from the ledger's own trial balance, in whole paisa.
 *
 * Dates. Original entries sit in October 2026 (and one in August 2026, which is closed); the corrected copies are dated TODAY (the
 * default of the correction), read from the same clock the server uses, so nothing depends on the day the test runs. The fake clock is
 * not moved. Finance (ACV-0010) prepares, the Director (ACV-0003) approves; the Owner and the Director cannot prepare.
 */
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SALES = 'ACV-0009';

let t: TestApp;
let prisma: PrismaClient;
let journal: JournalService;

const today = (): string => journal.today();

// ------------------------------------------------------------------------------------------------------------------- money in paisa

const paisa = (amount: string): bigint => BigInt(amount.replace('.', ''));

interface Books {
  /** Debit minus credit per account code, in paisa (PKR base). */
  net: Map<string, bigint>;
  /** Revenue and other income minus expenses of everything posted, in paisa. */
  profit: bigint;
  /** The trial balance of today (everything posted up to today). */
  balanced: boolean;
  totalDebit: bigint;
  totalCredit: bigint;
}

/** The ledger's own trial balance of everything posted up to today, summed in paisa. */
async function books(asOf: string = today()): Promise<Books> {
  const tb = await t.app.get(LedgerQueryService).trialBalance(asOf);
  const net = new Map<string, bigint>();
  let profit = 0n;
  for (const r of tb.rows) {
    const n = paisa(r.debit) - paisa(r.credit);
    net.set(r.code, n);
    if (r.group === 'income') profit -= n;
    if (r.group === 'expense') profit -= n;
  }
  return { net, profit, balanced: tb.balanced, totalDebit: paisa(tb.totalDebit), totalCredit: paisa(tb.totalCredit) };
}
const moved = (now: Books, base: Books, code: string): bigint => (now.net.get(code) ?? 0n) - (base.net.get(code) ?? 0n);

// ------------------------------------------------------------------------------------------------------------------- helpers

const idOf = async (number: string): Promise<string> => (await prisma.journalEntry.findUniqueOrThrow({ where: { number }, select: { id: true } })).id;
const view = async (id: string, who = FINANCE): Promise<EntryView> => (await t.as(who).get(`${API}/journal-entries/${id}`).expect(200)).body as EntryView;
const statusOf = async (id: string) => (await prisma.journalEntry.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const entryCount = () => prisma.journalEntry.count();
const correct = (id: string, body: Record<string, unknown>, who: string = FINANCE) => t.as(who).post(`${API}/journal-entries/${id}/correction`).send(body);
const editLine = (entryId: string, lineId: string, body: Record<string, unknown>, who: string = FINANCE) =>
  t.as(who).patch(`${API}/journal-entries/${entryId}/lines/${lineId}`).send(body);
const submit = async (id: string) => {
  await t.as(FINANCE).post(`${API}/journal-entries/${id}/submit`).expect(200);
};

/** A posted manual entry (Dr debitCode / Cr creditCode), made by Finance, approved by the Director. Returns its id and number. */
async function posted(memo: string, amount: string, date = '2026-10-05', debit = '5200', credit = '1100'): Promise<{ id: string; number: string }> {
  const number = await postEntry(t, { date, memo, lines: pair(amount, debit, credit) });
  return { id: await idOf(number), number };
}

/** A draft made through the API by Finance. */
async function draft(memo: string, lines: Array<{ account: string; debit?: string; credit?: string; description?: string; empId?: string }>, extra: Record<string, unknown> = {}): Promise<EntryView> {
  const r = await t.as(FINANCE).post(`${API}/journal-entries`).send({
    date: '2026-10-16',
    description: memo,
    lines: await Promise.all(lines.map(async (l) => ({ accountId: await accountId(t, l.account), ...(l.debit ? { debit: l.debit } : {}), ...(l.credit ? { credit: l.credit } : {}), ...(l.description ? { description: l.description } : {}), ...(l.empId ? { empId: l.empId } : {}) }))),
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as EntryView;
}

const actions = (e: EntryView): string[] => e.events.map((x) => x.action);

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  journal = t.app.get(JournalService);
}, 180000);

afterAll(async () => {
  vi.restoreAllMocks();
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ===================================================================================================================== Example C

describe('Example C: the correction of a posted entry, step by step', () => {
  let b0: Books;
  let original: { id: string; number: string };
  let line1 = '';
  let result: SheetCorrectionResultView;

  it('the original: JE posted 5 Oct, Dr 5300 Software 15,000.00 / Cr 1100 Bank 15,000.00, "Internet top-up"', async () => {
    b0 = await books();
    original = await posted('Internet top-up', '15000.00', '2026-10-05', '5300', '1100');
    const v = await view(original.id);
    line1 = v.lines[0].id;
    expect(v.status).toBe('posted');
    expect(v.source).toBe('manual');
    const now = await books();
    expect(now.profit - b0.profit).toBe(-paisa('15000.00'));
    expect(moved(now, b0, '5300')).toBe(paisa('15000.00'));
    expect(moved(now, b0, '1100')).toBe(-paisa('15000.00'));
    expect(now.balanced).toBe(true);
  });

  it('Finance edits the Debit cell of line 1 to 12500.00: ONE call makes two drafts (201), no PKR figure or currency is given', async () => {
    const before = await entryCount();
    const r = await correct(original.id, { edits: [{ lineId: line1, debit: '12500.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    result = r.body as SheetCorrectionResultView;
    expect(result.original).toEqual({ id: original.id, number: original.number });
    expect(result.reversal.number).not.toBe(result.corrected.number);
    expect(result.reversal.id).not.toBe(result.corrected.id);
    expect(await entryCount()).toBe(before + 2); // exactly two new entries
  });

  it('the reversal draft: dated today, source reversal, linked to the original, the lines swapped, the reason in its text, made by Finance', async () => {
    const rev = result.reversal;
    expect(rev.status).toBe('draft');
    expect(rev.source).toBe('reversal');
    expect(rev.reversalOfId).toBe(original.id);
    expect(rev.reversalOfNumber).toBe(original.number);
    expect(rev.date).toBe(today());
    expect(rev.makerEmpId).toBe(FINANCE);
    expect(rev.description).toBe(`Reversal of ${original.number}: Correcting the debit of line 1 (15,000.00 to 12,500.00)`);
    expect(rev.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['5300', '0.00', '15000.00'],
      ['1100', '15000.00', '0.00'],
    ]);
    expect(rev.correctsId ?? null).toBeNull();
    expect(actions(rev)).toEqual(['created']);
    expect(rev.events[0].note).toBe('Created from reversal');
  });

  it('the corrected draft: dated today, source manual, linked by corrects_id, the edited lines, "Correction of <number>: <text>"', async () => {
    const copy = result.corrected;
    expect(copy.status).toBe('draft');
    expect(copy.source).toBe('manual');
    expect(copy.correctsId).toBe(original.id);
    expect(copy.correctsNumber).toBe(original.number);
    expect(copy.date).toBe(today());
    expect(copy.makerEmpId).toBe(FINANCE);
    expect(copy.description).toBe(`Correction of ${original.number}: Internet top-up`);
    expect(copy.lines.map((l) => [l.accountCode, l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['5300', '12500.00', '0.00', '12500.00', '0.00'],
      ['1100', '0.00', '12500.00', '0.00', '12500.00'],
    ]);
    expect(copy.totalBase).toBe('12500.00');
    expect(copy.reversalOfId ?? null).toBeNull();
    expect(actions(copy)).toEqual(['created']);
    expect(copy.events[0].note).toBe(`Correction of ${original.number}: Correcting the debit of line 1 (15,000.00 to 12,500.00)`);
    // the database holds the link too
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: copy.id } })).correctsId).toBe(original.id);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: result.reversal.id } })).reversalOfId).toBe(original.id);
  });

  it('PKR is the default: both drafts are in PKR at rate 1, the base equals the amount, and nothing says USD', async () => {
    for (const e of [result.reversal, result.corrected]) {
      expect(e.currency).toBe('PKR');
      expect(e.exchangeRate).toBe('1.000000');
      expect(e.totalBase).toBe(e.total);
    }
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.correction_created', targetId: original.number } });
    expect(JSON.stringify(audit.details)).not.toMatch(/USD|\$/);
  });

  it('the original gets the history event correction_created and the audit row finance.entry.correction_created (Emp-IDs and numbers, no UUIDs)', async () => {
    const v = await view(original.id);
    expect(actions(v)).toEqual(['created', 'submitted', 'approved', 'posted', 'correction_created']);
    const event = v.events[4];
    expect(event.byEmpId).toBe(FINANCE);
    expect(event.note).toBe(`${result.reversal.number} and ${result.corrected.number}: Correcting the debit of line 1 (15,000.00 to 12,500.00)`);
    expect(v.status).toBe('posted'); // nothing is reversed until the reversal is approved
    expect(v.correctedById).toBe(result.corrected.id);
    expect(v.correctedByNumber).toBe(result.corrected.number);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.correction_created', targetId: original.number }, include: { actor: { select: { empId: true } } } });
    expect(audit.actor?.empId).toBe(FINANCE);
    expect(audit.targetType).toBe('journal_entry');
    expect(audit.reason).toBe('Correcting the debit of line 1 (15,000.00 to 12,500.00)');
    expect(audit.details).toEqual({
      reversal: result.reversal.number,
      corrected: result.corrected.number,
      date: today(),
      edits: [{ lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' }],
      submitted: false,
    });
    expect(JSON.stringify(audit.details)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
    // the two drafts have their normal creation audit rows
    for (const n of [result.reversal.number, result.corrected.number]) expect(await prisma.auditLog.count({ where: { action: 'finance.entry.created', targetId: n } })).toBe(1);
  });

  it('the links show on every view; the copy waits for the reversal ("Approve JE-... first")', async () => {
    const rev = await view(result.reversal.id);
    const copy = await view(result.corrected.id);
    expect(rev.approvalWaitsForNumber ?? null).toBeNull();
    expect(rev.correctedById ?? null).toBeNull();
    expect(copy.approvalWaitsForNumber).toBe(result.reversal.number);
    expect(copy.correctsNumber).toBe(original.number);
    expect(copy.canApprove).toBe(false);
    const asDirector = await view(result.corrected.id, DIRECTOR);
    expect(asDirector.approvalWaitsForNumber).toBe(result.reversal.number);
  });

  it('the books do not move while the two entries are drafts (drafts never count)', async () => {
    const now = await books();
    expect(now.profit - b0.profit).toBe(-paisa('15000.00'));
    expect(moved(now, b0, '5300')).toBe(paisa('15000.00'));
    expect(now.balanced).toBe(true);
  });

  it('Finance submits both: the Director sees two items; only the reversal can be approved now', async () => {
    await submit(result.reversal.id);
    await submit(result.corrected.id);
    expect(await statusOf(result.reversal.id)).toBe('pending_approval');
    expect(await statusOf(result.corrected.id)).toBe('pending_approval');
    const inbox = await t.as(DIRECTOR).get(`${API}/journal-entries?awaitingMe=true`).expect(200);
    const items = inbox.body.items as EntryView[];
    const rev = items.find((i) => i.id === result.reversal.id);
    const copy = items.find((i) => i.id === result.corrected.id);
    expect(rev?.canApprove).toBe(true);
    expect(copy?.canApprove).toBe(false);
    expect(copy?.approvalWaitsForNumber).toBe(result.reversal.number);
    expect((await books()).profit - b0.profit).toBe(-paisa('15000.00'));
  });

  it('approving the COPY first answers 409 correction_needs_reversal and names the reversal; nothing is posted', async () => {
    const r = await t.as(DIRECTOR).post(`${API}/journal-entries/${result.corrected.id}/approve`).send({});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('correction_needs_reversal');
    expect(r.body.message).toBe(`${result.reversal.number} (the reversal of ${original.number}) must be approved first`);
    expect(r.body.waitsFor).toBe(result.reversal.number);
    expect(await statusOf(result.corrected.id)).toBe('pending_approval');
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.approved', targetId: result.corrected.number } })).toBe(0);
    const now = await books();
    expect(now.profit - b0.profit).toBe(-paisa('15000.00')); // never counted twice
    expect(now.balanced).toBe(true);
  });

  it('the database refuses to post the copy first as well (direct SQL), with the marker the API maps to the same 409', async () => {
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    let message = '';
    try {
      await inRolledBackTransaction(prisma, async (tx) => {
        await tx.$executeRawUnsafe(`UPDATE journal_entries SET status = 'posted', approved_by = '${director.id}', posted_at = now() WHERE id = '${result.corrected.id}'`);
      });
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).toContain('(correction_needs_reversal)');
    expect(await statusOf(result.corrected.id)).toBe('pending_approval');
    expect((await books()).profit - b0.profit).toBe(-paisa('15000.00'));
  });

  it('Finance cannot approve either of them (no permission: 404), and the database refuses the maker as approver', async () => {
    await t.as(FINANCE).post(`${API}/journal-entries/${result.reversal.id}/approve`).send({}).expect(404);
    await t.as(FINANCE).post(`${API}/journal-entries/${result.corrected.id}/approve`).send({}).expect(404);
    const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } });
    let message = '';
    try {
      await inRolledBackTransaction(prisma, async (tx) => {
        await tx.$executeRawUnsafe(`UPDATE journal_entries SET status = 'posted', approved_by = '${finance.id}', posted_at = now() WHERE id = '${result.reversal.id}'`);
      });
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).toContain('journal_entries_not_self_approved');
    expect(await statusOf(result.reversal.id)).toBe('pending_approval');
  });

  it('the Director approves the reversal: the original shows "reversed" and the books show NONE of the entry (0.00)', async () => {
    await approveEntry(t, result.reversal.id);
    const now = await books();
    expect(now.profit - b0.profit).toBe(0n);
    expect(moved(now, b0, '5300')).toBe(0n);
    expect(moved(now, b0, '1100')).toBe(0n);
    expect(now.balanced).toBe(true);
    const v = await view(original.id);
    expect(v.status).toBe('reversed');
    expect(v.reversedByNumber).toBe(result.reversal.number);
    expect(((await t.as(FINANCE).get(`${API}/journal-entries?status=reversed`).expect(200)).body.items as EntryView[]).map((i) => i.id)).toContain(original.id);
    // the copy can now be approved: nothing to wait for
    const copy = await view(result.corrected.id, DIRECTOR);
    expect(copy.approvalWaitsForNumber ?? null).toBeNull();
    expect(copy.canApprove).toBe(true);
  });

  it('then the Director approves the copy: the books show the corrected figure only, 12,500.00 (15,000.00 - 15,000.00 + 12,500.00)', async () => {
    await approveEntry(t, result.corrected.id);
    const now = await books();
    expect(now.profit - b0.profit).toBe(-paisa('12500.00'));
    expect(moved(now, b0, '5300')).toBe(paisa('12500.00'));
    expect(moved(now, b0, '1100')).toBe(-paisa('12500.00'));
    expect(now.balanced).toBe(true);
    expect(now.totalDebit).toBe(now.totalCredit);
    expect(await statusOf(result.corrected.id)).toBe('posted');
    const posted = await prisma.outboxEvent.findMany({ where: { type: 'ledger.entry.posted', payload: { path: ['entryNumber'], equals: result.corrected.number } } });
    expect(posted).toHaveLength(1);
  });

  it('a second correction of the same entry answers 409 already_corrected (the copy is posted), and creates nothing', async () => {
    const before = await entryCount();
    const r = await correct(original.id, { edits: [{ lineId: line1, debit: '9000.00' }] });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('already_corrected');
    expect(r.body.correctedBy).toBe(result.corrected.number);
    expect(await entryCount()).toBe(before);
  });

  it('the Owner, the Director, the CTO, a developer and Sales cannot correct (404, audited); nothing is created', async () => {
    const before = await entryCount();
    for (const who of [OWNER, DIRECTOR, CTO, DEV, SALES]) {
      const r = await correct(original.id, { edits: [{ lineId: line1, debit: '1.00' }] }, who);
      expect([who, r.status]).toEqual([who, 404]);
      const e = await editLine(original.id, line1, { debit: '1.00' }, who);
      expect([who, e.status]).toEqual([who, 404]);
      expect(await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: who }, reason: 'missing_permission' } })).toBeGreaterThanOrEqual(2);
    }
    expect(await entryCount()).toBe(before);
  });
});

// ===================================================================================================================== the checks of a correction

describe('the correction: who and what can be corrected, in the design order', () => {
  it('an unknown entry is 404; a draft, an entry waiting for approval and a rejected entry are 409 invalid_transition', async () => {
    expect((await correct('00000000-0000-4000-8000-000000000000', { edits: [{ lineId: '00000000-0000-4000-8000-000000000001', debit: '1.00' }] })).status).toBe(404);
    const d = await draft('A draft', pair('100.00', '5200', '1100').map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })));
    const r1 = await correct(d.id, { edits: [{ lineId: d.lines[0].id, debit: '50.00' }] });
    expect([r1.status, r1.body.code]).toEqual([409, 'invalid_transition']);
    await submit(d.id);
    const r2 = await correct(d.id, { edits: [{ lineId: d.lines[0].id, debit: '50.00' }] });
    expect([r2.status, r2.body.code]).toEqual([409, 'invalid_transition']);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${d.id}/reject`).send({ reason: 'Wrong account for this cost' }).expect(200);
    const r3 = await correct(d.id, { edits: [{ lineId: d.lines[0].id, debit: '50.00' }] });
    expect([r3.status, r3.body.code]).toEqual([409, 'invalid_transition']);
  });

  it('a system entry (an invoice) is 409 not_correctable and names where it came from; a posted reversal is not correctable either', async () => {
    const invoice = await makeInvoice(t, { issueDate: '2026-10-08', amount: '5000.00' });
    const line = (await view(invoice.entryId)).lines[0].id;
    const before = await entryCount();
    expect((await view(invoice.entryId)).source).toBe('invoice');
    const r = await correct(invoice.entryId, { edits: [{ lineId: line, debit: '1.00' }] });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('not_correctable');
    expect(r.body.source).toBe('invoice');
    expect(r.body.message).toContain(invoice.entryNumber);
    expect(await entryCount()).toBe(before);

    const target = await posted('To be reversed by hand', '777.00', '2026-10-09');
    const rev = (await t.as(FINANCE).post(`${API}/journal-entries/${target.id}/reverse`).send({ reason: 'Booked twice' }).expect(201)).body as EntryView;
    await submit(rev.id);
    await approveEntry(t, rev.id);
    const mid = await entryCount();
    const r2 = await correct(rev.id, { edits: [{ lineId: rev.lines[0].id, debit: '1.00' }] });
    expect([r2.status, r2.body.code, r2.body.source]).toEqual([409, 'not_correctable', 'reversal']);
    expect(await entryCount()).toBe(mid);
  });

  it('a payroll entry is not correctable', async () => {
    const number = await postPayrollEntry(t, '2026-09', '1000.00');
    const id = await idOf(number);
    const r = await correct(id, { edits: [{ lineId: (await view(id)).lines[0].id, debit: '1.00' }] });
    expect([r.status, r.body.code, r.body.source]).toEqual([409, 'not_correctable', 'payroll']);
  });

  it('an entry that already has a live reversal (made by hand) is 409 already_reversed', async () => {
    const e = await posted('Reversed by hand first', '300.00', '2026-10-09');
    await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Booked twice by mistake' }).expect(201);
    const r = await correct(e.id, { edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '10.00' }] });
    expect([r.status, r.body.code]).toEqual([409, 'already_reversed']);
  });

  it('the answer for the first correction of an entry whose correction is still waiting is already_corrected (it is checked before already_reversed)', async () => {
    const e = await posted('Corrected once, still waiting', '300.00', '2026-10-09');
    const lineId = (await view(e.id)).lines[0].id;
    await correct(e.id, { edits: [{ lineId, debit: '250.00' }] }).expect(201);
    const r = await correct(e.id, { edits: [{ lineId, debit: '240.00' }] });
    expect([r.status, r.body.code]).toEqual([409, 'already_corrected']);
  });

  it('a rejected copy and a rejected reversal do not block a new correction; a rejected copy alone leaves the live reversal in the way (already_reversed)', async () => {
    const e = await posted('Corrected, then rejected', '600.00', '2026-10-09');
    const lineId = (await view(e.id)).lines[0].id;
    const first = (await correct(e.id, { submit: true, edits: [{ lineId, debit: '500.00' }] }).expect(201)).body as SheetCorrectionResultView;
    await t.as(DIRECTOR).post(`${API}/journal-entries/${first.corrected.id}/reject`).send({ reason: 'The amount is wrong again' }).expect(200);
    // the reversal is still live
    const blocked = await correct(e.id, { edits: [{ lineId, debit: '550.00' }] });
    expect([blocked.status, blocked.body.code]).toEqual([409, 'already_reversed']);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${first.reversal.id}/reject`).send({ reason: 'Starting the correction again' }).expect(200);
    // both rejected: a new correction is allowed (the partial unique indexes count only entries that are not rejected)
    const second = await correct(e.id, { edits: [{ lineId, debit: '550.00' }] });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const again = second.body as SheetCorrectionResultView;
    expect(again.corrected.id).not.toBe(first.corrected.id);
    expect(again.corrected.correctsId).toBe(e.id);
    expect(again.reversal.reversalOfId).toBe(e.id);
    expect((await view(e.id)).correctedById).toBe(again.corrected.id); // the live copy, not the rejected one
    expect(await prisma.journalEntry.count({ where: { correctsId: e.id } })).toBe(2);
  });

  it('a reversal that was rejected earlier does not stop a correction, which makes a NEW reversal', async () => {
    const e = await posted('Hand reversal rejected', '320.00', '2026-10-09');
    const hand = (await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'First try at reversing' }).expect(201)).body as EntryView;
    await submit(hand.id);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${hand.id}/reject`).send({ reason: 'Wrong reversal date' }).expect(200);
    const r = await correct(e.id, { edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '300.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((r.body as SheetCorrectionResultView).reversal.id).not.toBe(hand.id);
  });

  it('a posted corrected copy can itself be corrected later (a chain: the new copy points at the copy)', async () => {
    const e = await posted('Chain start', '900.00', '2026-10-09');
    const first = (await correct(e.id, { submit: true, edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '800.00' }] }).expect(201)).body as SheetCorrectionResultView;
    await approveEntry(t, first.reversal.id);
    await approveEntry(t, first.corrected.id);
    const second = await correct(first.corrected.id, { edits: [{ lineId: (await view(first.corrected.id)).lines[0].id, debit: '850.00' }] });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect((second.body as SheetCorrectionResultView).corrected.correctsId).toBe(first.corrected.id);
  });
});

describe('the correction: what the person may change (the table of 4.5, applied to a posted entry)', () => {
  it('a 3-line entry: an amount edit answers 400 needs_composer and nothing is created', async () => {
    const number = await postEntry(t, {
      date: '2026-10-12',
      memo: 'Office costs, three lines',
      lines: [
        { account: '5200', debit: '100.00' },
        { account: '5300', debit: '200.00' },
        { account: '1100', credit: '300.00' },
      ],
    });
    const id = await idOf(number);
    const v = await view(id);
    const before = await entryCount();
    const r = await correct(id, { edits: [{ lineId: v.lines[0].id, debit: '150.00' }] });
    expect([r.status, r.body.code]).toEqual([400, 'needs_composer']);
    expect(r.body.message).toBe('This entry has more than two lines. Open it, reverse it and enter the corrected entry');
    expect(await entryCount()).toBe(before);

    // a description of a 3-line entry can be corrected: the amounts stay as they were
    const ok = await correct(id, { reason: 'The text of the first line was wrong', edits: [{ lineId: v.lines[0].id, description: 'Printer paper' }] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const result = ok.body as SheetCorrectionResultView;
    expect(result.corrected.lines.map((l) => [l.accountCode, l.debit, l.credit, l.description])).toEqual([
      ['5200', '100.00', '0.00', 'Printer paper'],
      ['5300', '200.00', '0.00', null],
      ['1100', '0.00', '300.00', null],
    ]);
    expect(result.reversal.description).toBe(`Reversal of ${number}: The text of the first line was wrong`);
  });

  it('wrong_side, no_change, unbalanced_entry, a line of another entry: the rules answer, and nothing is created', async () => {
    const e = await posted('Rules probe', '1000.00', '2026-10-13');
    const other = await posted('Another entry', '40.00', '2026-10-13');
    const v = await view(e.id);
    const before = await entryCount();
    const [debitLine, creditLine] = v.lines;
    expect((await correct(e.id, { edits: [{ lineId: debitLine.id, credit: '900.00' }] })).body.code).toBe('wrong_side');
    expect((await correct(e.id, { edits: [{ lineId: debitLine.id, debit: '1000.00' }] })).body.code).toBe('no_change');
    expect((await correct(e.id, { edits: [{ lineId: debitLine.id, debit: '900.00' }, { lineId: creditLine.id, credit: '800.00' }] })).body.code).toBe('unbalanced_entry');
    const foreign = await correct(e.id, { edits: [{ lineId: (await view(other.id)).lines[0].id, debit: '1.00' }] });
    expect([foreign.status, foreign.body.code]).toEqual([400, 'invalid_line']);
    expect(await entryCount()).toBe(before);
  });

  it('bad requests are refused before anything happens: no edit, two edits of one line, a reason under 5 characters, a 3-decimal amount, a wrong date', async () => {
    const e = await posted('Request probe', '1000.00', '2026-10-13');
    const lineId = (await view(e.id)).lines[0].id;
    const before = await entryCount();
    for (const body of [
      { edits: [] },
      {},
      { edits: [{ lineId, debit: '900.00' }, { lineId, description: 'x' }] },
      { reason: 'abc', edits: [{ lineId, debit: '900.00' }] },
      { edits: [{ lineId, debit: '900.005' }] },
      { edits: [{ lineId, debit: '0' }] },
      { edits: [{ lineId, debit: '900.00', credit: '900.00' }] },
      { date: '2026-02-30', edits: [{ lineId, debit: '900.00' }] },
      { edits: [{ lineId }] },
    ]) {
      const r = await correct(e.id, body as Record<string, unknown>);
      expect([r.status, JSON.stringify(body)]).toEqual([400, JSON.stringify(body)]);
    }
    expect(await entryCount()).toBe(before);
  });

  it('a given reason is used as it is, in the reversal text, the history note and the audit row', async () => {
    const e = await posted('Reason probe', '1000.00', '2026-10-13');
    const r = await correct(e.id, { reason: '  Typed 1000 instead of 900  ', edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '900.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const result = r.body as SheetCorrectionResultView;
    expect(result.reversal.description).toBe(`Reversal of ${e.number}: Typed 1000 instead of 900`);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.correction_created', targetId: e.number } });
    expect(audit.reason).toBe('Typed 1000 instead of 900');
  });

  it('a credit edit on the credit line works the same way (the debit line follows)', async () => {
    const e = await posted('Credit side probe', '1000.00', '2026-10-13');
    const v = await view(e.id);
    const r = await correct(e.id, { edits: [{ lineId: v.lines[1].id, credit: '950.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((r.body as SheetCorrectionResultView).corrected.lines.map((l) => [l.debit, l.credit])).toEqual([
      ['950.00', '0.00'],
      ['0.00', '950.00'],
    ]);
  });

  it('a date can be given (an open day); the default is today in Pakistan', async () => {
    const e = await posted('Date probe', '1000.00', '2026-10-13');
    const r = await correct(e.id, { date: '2026-10-28', edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '990.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const result = r.body as SheetCorrectionResultView;
    expect([result.reversal.date, result.corrected.date]).toEqual(['2026-10-28', '2026-10-28']);
  });
});

// ===================================================================================================================== atomic

describe('the correction is ONE transaction: the second insert fails, nothing remains', () => {
  it('a forced failure of the corrected copy leaves no reversal, no event, no audit row (the original is as it was)', async () => {
    const e = await posted('Atomic probe', '1000.00', '2026-10-14');
    const lineId = (await view(e.id)).lines[0].id;
    const before = { entries: await entryCount(), lines: await prisma.journalLine.count(), events: await prisma.journalEntryEvent.count(), audits: await prisma.auditLog.count({ where: { action: { startsWith: 'finance.entry' } } }) };

    const real = journal.createDraftTx.bind(journal);
    let reversalInserted = false;
    let copyAttempted = false;
    const spy = vi.spyOn(journal, 'createDraftTx').mockImplementation(async (tx, input, ctx) => {
      if (input.correctsId) {
        copyAttempted = true;
        throw new Error('forced failure of the second insert');
      }
      const made = await real(tx, input, ctx);
      reversalInserted = input.source === 'reversal';
      return made;
    });
    try {
      const r = await correct(e.id, { submit: true, edits: [{ lineId, debit: '900.00' }] });
      expect(r.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(reversalInserted).toBe(true); // the reversal draft WAS inserted before the copy failed...
    expect(copyAttempted).toBe(true);
    expect(await prisma.journalEntry.count({ where: { reversalOfId: e.id } })).toBe(0); // ...and is gone
    expect(await prisma.journalEntry.count({ where: { correctsId: e.id } })).toBe(0);
    expect(await entryCount()).toBe(before.entries);
    expect(await prisma.journalLine.count()).toBe(before.lines);
    expect(await prisma.journalEntryEvent.count()).toBe(before.events);
    expect(await prisma.auditLog.count({ where: { action: { startsWith: 'finance.entry' } } })).toBe(before.audits);
    expect(actions(await view(e.id))).toEqual(['created', 'submitted', 'approved', 'posted']);

    // and the same entry can be corrected normally afterwards: the failed try left no trace
    await correct(e.id, { edits: [{ lineId, debit: '900.00' }] }).expect(201);
  });

  it('a real failure of the copy (its project was archived since) is 400 unknown_project and leaves no reversal either', async () => {
    const project = (await t.as(FINANCE).post(`${API}/finance-projects`).send({ code: 'ATOM', name: 'Atomic project' }).expect(201)).body as { id: string };
    const number = await postEntry(t, { date: '2026-10-14', memo: 'Project cost', lines: pair('2000.00', '5200', '1100'), projectId: project.id });
    const id = await idOf(number);
    await t.as(FINANCE).patch(`${API}/finance-projects/${project.id}`).send({ archived: true }).expect(200);
    const before = await entryCount();
    const r = await correct(id, { edits: [{ lineId: (await view(id)).lines[0].id, debit: '1500.00' }] });
    expect([r.status, r.body.code]).toEqual([400, 'unknown_project']);
    expect(await entryCount()).toBe(before);
    expect(await prisma.journalEntry.count({ where: { reversalOfId: id } })).toBe(0);
  });

  it('two corrections at the same moment: one wins (201), the other is 409 already_corrected, and only one pair exists', async () => {
    const e = await posted('Race probe', '1000.00', '2026-10-14');
    const lineId = (await view(e.id)).lines[0].id;
    const answers = await Promise.all([
      correct(e.id, { edits: [{ lineId, debit: '900.00' }] }),
      correct(e.id, { edits: [{ lineId, debit: '800.00' }] }),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409]);
    const loser = answers.find((a) => a.status === 409)!;
    expect(loser.body.code).toBe('already_corrected');
    expect(await prisma.journalEntry.count({ where: { reversalOfId: e.id } })).toBe(1);
    expect(await prisma.journalEntry.count({ where: { correctsId: e.id } })).toBe(1);
  });
});

// ===================================================================================================================== submit: true

describe('submit: true submits both drafts in the same transaction', () => {
  it('both are waiting for approval at once, with the normal history, audit rows and notice events', async () => {
    const e = await posted('Submit probe', '1000.00', '2026-10-14');
    const r = await correct(e.id, { submit: true, edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '700.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const result = r.body as SheetCorrectionResultView;
    for (const entry of [result.reversal, result.corrected]) {
      expect(entry.status).toBe('pending_approval');
      expect(entry.requiredLevel).toBe(2);
      expect(actions(entry)).toEqual(['created', 'submitted']);
      expect(await prisma.auditLog.count({ where: { action: 'finance.entry.submitted', targetId: entry.number } })).toBe(1);
      const events = await prisma.outboxEvent.findMany({ where: { type: 'ledger.entry.submitted', payload: { path: ['entryNumber'], equals: entry.number } } });
      expect(events).toHaveLength(1);
      expect(events[0].payload).toMatchObject({ source: entry.source, makerEmpId: FINANCE, requiredLevel: 2 });
    }
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.correction_created', targetId: e.number } });
    expect((audit.details as { submitted: boolean }).submitted).toBe(true);
    // approve in the right order
    await approveEntry(t, result.reversal.id);
    await approveEntry(t, result.corrected.id);
    expect((await view(e.id)).status).toBe('reversed');
  });
});

// ===================================================================================================================== closed months

describe('a correction never touches a closed month: both drafts are dated today', () => {
  let original: { id: string; number: string };
  let augustBefore: Books;

  it('an entry of August (closed) corrects into today: the closed month keeps its figures', async () => {
    original = await posted('August office supplies', '4000.00', '2026-08-10', '5200', '1100');
    await closeMonth(t, '2026-08');
    expect(((await t.as(FINANCE).get(`${API}/periods/2026-08`).expect(200)).body as { status: string }).status).toBe('closed');
    augustBefore = await books('2026-08-31');

    const v = await view(original.id);
    const r = await correct(original.id, { submit: true, edits: [{ lineId: v.lines[0].id, debit: '3200.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const result = r.body as SheetCorrectionResultView;
    expect([result.reversal.date, result.corrected.date]).toEqual([today(), today()]);
    expect(result.corrected.correctsId).toBe(original.id);

    const total = await books();
    await approveEntry(t, result.reversal.id);
    await approveEntry(t, result.corrected.id);
    const after = await books();
    // today: the August cost of 4,000.00 is now a cost of 3,200.00, so the net movement of 5200 is -800.00
    expect(moved(after, total, '5200')).toBe(-paisa('800.00'));
    // August itself is exactly as it was
    const augustAfter = await books('2026-08-31');
    expect([...augustAfter.net.entries()].sort()).toEqual([...augustBefore.net.entries()].sort());
    expect(augustAfter.profit).toBe(augustBefore.profit);
    expect((await view(original.id)).status).toBe('reversed');
  });

  it('asking for a day inside the closed month is 409 period_closed, and nothing is created', async () => {
    const e = await posted('Another entry to correct', '1000.00', '2026-10-14');
    const before = await entryCount();
    const r = await correct(e.id, { date: '2026-08-20', edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '900.00' }] });
    expect([r.status, r.body.code]).toEqual([409, 'period_closed']);
    expect(await entryCount()).toBe(before);
  });

  it('a month waiting for its close approval answers 409 period_closing', async () => {
    await postPayrollEntry(t, '2026-05', '1000.00');
    await t.as(FINANCE).post(`${API}/periods/2026-05/close`).expect(200);
    const e = await posted('Entry to correct into a closing month', '1000.00', '2026-10-14');
    const before = await entryCount();
    const r = await correct(e.id, { date: '2026-05-20', edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '900.00' }] });
    expect([r.status, r.body.code]).toEqual([409, 'period_closing']);
    expect(await entryCount()).toBe(before);
    await t.as(DIRECTOR).post(`${API}/periods/2026-05/reject-close`).send({ reason: 'Not ready to close yet' }).expect(200);
  });

  it('Module 9 reverse() answers a closed month the same way as before (409 period_closed)', async () => {
    const e = await posted('Entry for the reversal check', '500.00', '2026-10-14');
    const r = await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Into a closed month', date: '2026-08-20' });
    expect([r.status, r.body.code]).toEqual([409, 'period_closed']);
    expect(await prisma.journalEntry.count({ where: { reversalOfId: e.id } })).toBe(0);
  });
});

// ===================================================================================================================== USD

describe('a USD entry keeps its currency and its rate; PKR figures follow the Module 9 rounding', () => {
  it('corrects 100.00 USD at 280.10 to 120.00 USD: the reversal repeats the original PKR 28,010.00, the copy is 120.00 USD x 280.10 = 33,612.00', async () => {
    const b0 = await books();
    const number = await postEntry(t, {
      date: '2026-10-06',
      memo: 'USD consulting',
      currency: 'USD',
      exchangeRate: '280.10',
      lines: [
        { account: '1110', debit: '100.00' },
        { account: '4100', credit: '100.00' },
      ],
    });
    const id = await idOf(number);
    const v = await view(id);
    expect([v.currency, v.exchangeRate, v.totalBase]).toEqual(['USD', '280.100000', '28010.00']);
    const r = await correct(id, { submit: true, edits: [{ lineId: v.lines[0].id, debit: '120.00' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const result = r.body as SheetCorrectionResultView;
    expect([result.reversal.currency, result.reversal.exchangeRate, result.reversal.totalBase]).toEqual(['USD', '280.100000', '28010.00']);
    expect(result.reversal.lines.map((l) => [l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['0.00', '100.00', '0.00', '28010.00'],
      ['100.00', '0.00', '28010.00', '0.00'],
    ]);
    expect([result.corrected.currency, result.corrected.exchangeRate, result.corrected.total, result.corrected.totalBase]).toEqual(['USD', '280.100000', '120.00', '33612.00']);
    expect(result.corrected.lines.map((l) => [l.accountCode, l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['1110', '120.00', '0.00', '33612.00', '0.00'],
      ['4100', '0.00', '120.00', '0.00', '33612.00'],
    ]);
    expect(result.reversal.description).toContain('(100.00 to 120.00)');

    await approveEntry(t, result.reversal.id);
    const mid = await books();
    expect(moved(mid, b0, '4100')).toBe(0n); // the original and its reversal cancel in PKR to the paisa
    await approveEntry(t, result.corrected.id);
    const end = await books();
    expect(moved(end, b0, '4100')).toBe(-paisa('33612.00'));
    expect(moved(end, b0, '1110')).toBe(paisa('33612.00'));
    expect(end.balanced).toBe(true);
  });

  it('a USD draft edited in the sheet keeps its rate: 100.00 to 150.00 USD gives PKR 42,015.00 on both lines', async () => {
    const d = await draft(
      'USD draft',
      [
        { account: '1110', debit: '100.00' },
        { account: '4100', credit: '100.00' },
      ],
      { currency: 'USD', exchangeRate: '280.10' },
    );
    const r = await editLine(d.id, d.lines[0].id, { debit: '150.00' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const v = r.body as EntryView;
    expect([v.currency, v.exchangeRate, v.total, v.totalBase]).toEqual(['USD', '280.100000', '150.00', '42015.00']);
    expect(v.lines.map((l) => [l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['150.00', '0.00', '42015.00', '0.00'],
      ['0.00', '150.00', '0.00', '42015.00'],
    ]);
  });

  it('the PKR rounding note Module 9 adds to a line is not added twice when the draft is edited again', async () => {
    const d = await draft(
      'Rounding probe',
      [
        { account: '1110', debit: '0.01', description: 'Hosting A' },
        { account: '1110', debit: '0.01', description: 'Hosting B' },
        { account: '4100', credit: '0.02' },
      ],
      { currency: 'USD', exchangeRate: '278.555' },
    );
    expect(d.lines[2].description).toBe('PKR rounding adjusted by 0.01');
    expect(d.lines.map((l) => [l.baseDebit, l.baseCredit])).toEqual([
      ['2.79', '0.00'],
      ['2.79', '0.00'],
      ['0.00', '5.58'],
    ]);
    const r = await editLine(d.id, d.lines[0].id, { description: 'Hosting A, renewed' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const v = r.body as EntryView;
    expect(v.lines[0].description).toBe('Hosting A, renewed');
    expect(v.lines[2].description).toBe('PKR rounding adjusted by 0.01'); // once, not twice
    expect(v.lines.map((l) => [l.baseDebit, l.baseCredit])).toEqual([
      ['2.79', '0.00'],
      ['2.79', '0.00'],
      ['0.00', '5.58'],
    ]);
    expect(v.totalBase).toBe('5.58');
  });
});

// ===================================================================================================================== draft cell edit

describe('PATCH /journal-entries/:id/lines/:lineId: a cell of a draft', () => {
  it('the maker changes the debit of a two-line draft: the other line follows, the history says edited, the audit row is finance.entry.updated', async () => {
    const d = await draft('Draft to edit', [
      { account: '5300', debit: '15000.00', description: 'Internet top-up' },
      { account: '1100', credit: '15000.00' },
    ]);
    const r = await editLine(d.id, d.lines[0].id, { debit: '12500.00' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const v = r.body as EntryView;
    expect(v.status).toBe('draft');
    expect(v.lines.map((l) => [l.accountCode, l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['5300', '12500.00', '0.00', '12500.00', '0.00'],
      ['1100', '0.00', '12500.00', '0.00', '12500.00'],
    ]);
    expect(v.lines[0].description).toBe('Internet top-up');
    expect(v.total).toBe('12500.00');
    expect(v.totalBase).toBe('12500.00');
    expect(v.id).toBe(d.id);
    expect(v.number).toBe(d.number);
    expect(actions(v)).toEqual(['created', 'edited']);
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.updated', targetId: d.number } })).toBe(1);
    // Module 9 writes a draft's lines again on every update, so the lines have NEW ids: the screen reads them from this answer, and the
    // old id no longer belongs to the entry.
    expect(v.lines.map((l) => l.id)).not.toContain(d.lines[0].id);
    const stale = await editLine(d.id, d.lines[0].id, { debit: '1.00' });
    expect([stale.status, stale.body.code]).toEqual([400, 'invalid_line']);
    // the credit cell works the same way
    const again = await editLine(d.id, v.lines[1].id, { credit: '12000.00' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((again.body as EntryView).lines.map((l) => [l.debit, l.credit])).toEqual([
      ['12000.00', '0.00'],
      ['0.00', '12000.00'],
    ]);
  });

  it('a description changes that line only; the amounts, the client and the employee tag stay', async () => {
    const d = await draft('Salary-like draft', [
      { account: '5100', debit: '800.00', empId: 'ACV-0006' },
      { account: '1100', credit: '800.00' },
    ]);
    expect(d.lines[0].empId).toBe('ACV-0006');
    const r = await editLine(d.id, d.lines[1].id, { description: 'Paid from the bank' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const v = r.body as EntryView;
    expect(v.lines[1].description).toBe('Paid from the bank');
    expect(v.lines[0].empId).toBe('ACV-0006');
    expect(v.lines.map((l) => [l.debit, l.credit])).toEqual([
      ['800.00', '0.00'],
      ['0.00', '800.00'],
    ]);
    // an empty description clears it (the line ids are those of the answer above: an edit writes the lines again)
    const cleared = await editLine(d.id, v.lines[1].id, { description: '' });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect((cleared.body as EntryView).lines[1].description).toBeNull();
  });

  it('refuses what the rules refuse: wrong side, no change, a 3-line amount change (needs the composer), another entry\'s line', async () => {
    const d = await draft('Rule probe', pair('100.00', '5200', '1100').map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })));
    expect((await editLine(d.id, d.lines[0].id, { credit: '50.00' })).body.code).toBe('wrong_side');
    expect((await editLine(d.id, d.lines[0].id, { debit: '100.00' })).body.code).toBe('no_change');
    const three = await draft('Three lines', [
      { account: '5200', debit: '100.00' },
      { account: '5300', debit: '200.00' },
      { account: '1100', credit: '300.00' },
    ]);
    const r = await editLine(three.id, three.lines[0].id, { debit: '150.00' });
    expect([r.status, r.body.code]).toEqual([400, 'needs_composer']);
    expect(r.body.message).toBe('This entry has more than two lines. Open it, reverse it and enter the corrected entry');
    expect((await view(three.id)).total).toBe('300.00'); // unchanged
    const other = await editLine(d.id, three.lines[0].id, { description: 'x' });
    expect([other.status, other.body.code]).toEqual([400, 'invalid_line']);
    // a body that is not a change at all, and a debit together with a credit
    expect((await editLine(d.id, d.lines[0].id, {})).status).toBe(400);
    expect((await editLine(d.id, d.lines[0].id, { debit: '1.00', credit: '1.00' })).status).toBe(400);
    expect((await editLine(d.id, d.lines[0].id, { debit: '12.345' })).status).toBe(400);
    expect((await editLine(d.id, d.lines[0].id, { debit: '0' })).status).toBe(400);
    expect(actions(await view(d.id))).toEqual(['created']); // none of these changed the draft
  });

  it('a draft that was submitted, a posted entry and a system draft cannot be edited (409 invalid_transition)', async () => {
    const waiting = await draft('Waiting', pair('100.00', '5200', '1100').map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })));
    await submit(waiting.id);
    expect((await editLine(waiting.id, waiting.lines[0].id, { debit: '90.00' })).body.code).toBe('invalid_transition');
    await t.as(DIRECTOR).post(`${API}/journal-entries/${waiting.id}/reject`).send({ reason: 'Not needed any more' }).expect(200);
    expect((await editLine(waiting.id, waiting.lines[0].id, { debit: '90.00' })).body.code).toBe('invalid_transition');

    const e = await posted('Posted entry', '100.00', '2026-10-14');
    const lineId = (await view(e.id)).lines[0].id;
    const r = await editLine(e.id, lineId, { debit: '90.00' });
    expect([r.status, r.body.code]).toEqual([409, 'invalid_transition']);

    const reversal = (await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Booked twice' }).expect(201)).body as EntryView;
    expect(reversal.status).toBe('draft');
    const sys = await editLine(reversal.id, reversal.lines[0].id, { debit: '90.00' });
    expect([sys.status, sys.body.code]).toEqual([409, 'invalid_transition']);
  });

  it('only the MAKER edits: a draft made by somebody else is 403 not_maker, and it is not changed', async () => {
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    const made = await prisma.journalEntry.create({
      data: {
        entryDate: new Date('2026-10-16'),
        description: 'Made by the Director',
        makerId: director.id,
        totalBase: dec(100),
        lines: {
          create: [
            { lineNo: 1, accountId: await accountId(t, '5200'), debit: dec(100), baseDebit: dec(100) },
            { lineNo: 2, accountId: await accountId(t, '1100'), credit: dec(100), baseCredit: dec(100) },
          ],
        },
      },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const r = await editLine(made.id, made.lines[0].id, { debit: '90.00' });
    expect([r.status, r.body.code]).toEqual([403, 'not_maker']);
    expect((await prisma.journalLine.findUniqueOrThrow({ where: { id: made.lines[0].id } })).debit.toString()).toBe('100');
    // and the Director, who is the maker, has no right to prepare entries at all: 404
    expect((await editLine(made.id, made.lines[0].id, { debit: '90.00' }, DIRECTOR)).status).toBe(404);
  });

  it('a draft dated in a closed month cannot be edited (409 period_closed)', async () => {
    const d = await draft('Draft in June', pair('100.00', '5200', '1100').map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })), { date: '2026-06-10' });
    const owner = await prisma.employee.findUniqueOrThrow({ where: { empId: OWNER } });
    await prisma.$transaction([
      prisma.financePeriod.create({ data: { month: '2026-06', status: 'closed' } }),
      prisma.financePeriodEvent.create({ data: { month: '2026-06', action: 'close_approved', actorId: owner.id } }),
    ]);
    const r = await editLine(d.id, d.lines[0].id, { debit: '90.00' });
    expect([r.status, r.body.code]).toEqual([409, 'period_closed']);
  });

  it('an unknown entry is 404; a malformed id is 400', async () => {
    expect((await editLine('00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001', { debit: '1.00' })).status).toBe(404);
    expect((await editLine('not-an-id', '00000000-0000-4000-8000-000000000001', { debit: '1.00' })).status).toBe(400);
  });
});

// ===================================================================================================================== Module 9 reverse() is unchanged

describe('Module 9 reverse() behaves exactly as before the refactor (reverseTx)', () => {
  it('creates the swapped draft with the same description, history note and audit row; no correction trace', async () => {
    const e = await posted('Booked twice', '800.00', '2026-10-15');
    const rev = (await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Booked to the wrong account', date: '2026-10-25' }).expect(201)).body as EntryView;
    expect(rev.status).toBe('draft');
    expect(rev.source).toBe('reversal');
    expect(rev.reversalOfId).toBe(e.id);
    expect(rev.date).toBe('2026-10-25');
    expect(rev.description).toBe(`Reversal of ${e.number}: Booked to the wrong account`);
    expect(rev.lines.map((l) => [l.debit, l.credit])).toEqual([
      ['0.00', '800.00'],
      ['800.00', '0.00'],
    ]);
    expect(actions(rev)).toEqual(['created']);
    expect(rev.events[0].note).toBe('Created from reversal');
    expect(rev.correctsId ?? null).toBeNull();

    const original = await view(e.id);
    expect(actions(original)).toEqual(['created', 'submitted', 'approved', 'posted', 'reversal_created']);
    expect(original.events[4].note).toBe(`${rev.number}: Booked to the wrong account`);
    expect(original.correctedById ?? null).toBeNull();
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.reversal_created', targetId: e.number } });
    expect(audit.reason).toBe('Booked to the wrong account');
    expect(audit.details).toEqual({ reversal: rev.number });
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.correction_created', targetId: e.number } })).toBe(0);
  });

  it('the old answers stay: 409 already_reversed, 409 invalid_transition for a draft, 404, a reason of at least 5 characters, the default date is today', async () => {
    const e = await posted('Reversal answers', '120.00', '2026-10-15');
    const first = await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'First reversal' }).expect(201);
    expect(first.body.date).toBe(today());
    expect((await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Second reversal' }).expect(409)).body.code).toBe('already_reversed');
    const d = await draft('Not posted', pair('5.00', '5200', '1100').map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })));
    expect((await t.as(FINANCE).post(`${API}/journal-entries/${d.id}/reverse`).send({ reason: 'Not posted yet' }).expect(409)).body.code).toBe('invalid_transition');
    await t.as(FINANCE).post(`${API}/journal-entries/00000000-0000-4000-8000-000000000000/reverse`).send({ reason: 'No such entry' }).expect(404);
    await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'x' }).expect(400);
  });

  it('a reversed entry that has no correction link can be reversed then approved in the usual way; the books go to zero', async () => {
    const b0 = await books();
    const e = await posted('Plain reversal', '640.00', '2026-10-15');
    const rev = (await t.as(FINANCE).post(`${API}/journal-entries/${e.id}/reverse`).send({ reason: 'Plain reversal for the books' }).expect(201)).body as EntryView;
    await submit(rev.id);
    await approveEntry(t, rev.id);
    const now = await books();
    expect(now.profit - b0.profit).toBe(0n);
    expect((await view(e.id)).status).toBe('reversed');
  });

  it('an entry without a correction link is approved with no extra check (the pre-check only acts on a corrected copy)', async () => {
    const e = await posted('Ordinary approval', '130.00', '2026-10-15');
    expect((await view(e.id)).status).toBe('posted');
    const v = await view(e.id);
    expect(v.correctsId ?? null).toBeNull();
    expect(v.approvalWaitsForNumber ?? null).toBeNull();
  });
});

describe('the correction link is one-to-one with the entry it corrects (database)', () => {
  it('the corrected copy is a manual entry that points at the original, and the database refuses a second live copy', async () => {
    const e = await posted('Unique index probe', '1000.00', '2026-10-15');
    const r = (await correct(e.id, { edits: [{ lineId: (await view(e.id)).lines[0].id, debit: '900.00' }] }).expect(201)).body as SheetCorrectionResultView;
    const copy = await prisma.journalEntry.findUniqueOrThrow({ where: { id: r.corrected.id } });
    expect([copy.source, copy.correctsId, copy.status]).toEqual(['manual', e.id, 'draft']);
    const maker = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } });
    await expect(
      prisma.journalEntry.create({ data: { entryDate: new Date('2026-10-20'), description: 'bypass', source: 'manual', correctsId: e.id, makerId: maker.id } }),
    ).rejects.toThrow();
  });
});

// ===================================================================================================================== A6: the books at every step, read five ways

describe('PKR is the default when a cell of a draft is edited (the answer of PATCH /journal-entries/:id/lines/:lineId)', () => {
  it('the edited draft is PKR at rate 1.000000, every base amount is the amount itself, and nothing in the answer or the audit row says USD', async () => {
    const d = await draft('PKR draft to edit', [
      { account: '5200', debit: '900.00', description: 'Stationery' },
      { account: '1100', credit: '900.00' },
    ]);
    const r = await editLine(d.id, d.lines[0].id, { debit: '650.00' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const v = r.body as EntryView;
    expect([v.currency, v.exchangeRate, v.total, v.totalBase]).toEqual(['PKR', '1.000000', '650.00', '650.00']);
    expect(v.lines.every((l) => l.baseDebit === l.debit && l.baseCredit === l.credit)).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/USD|\$/);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.updated', targetId: d.number } });
    expect(JSON.stringify(audit.details)).not.toMatch(/USD|\$/);
  });
});

describe('the books at every step of a correction: the sheet, the trial balance, the income statement, the graphs and the ledger say the same', () => {
  // A window that holds every entry of this file: the original (6 Oct) and the two new entries (today).
  const W = 'from=2026-01-01&to=2030-12-31';
  const text = (c: bigint): string => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;

  interface Snap {
    /** Debit minus credit per account code, from the lines of the sheet (base PKR, in the books). */
    sheetNet: Map<string, bigint>;
    /** The same from Module 10's trial balance. */
    tbNet: Map<string, bigint>;
    grossDebit: bigint;
    grossCredit: bigint;
    tbDebit: bigint;
    tbCredit: bigint;
    /** Profit from the lines of the sheet, from Module 10's income statement, from the graphs and from Module 9's ledger, in paisa. */
    sheetProfit: bigint;
    statementProfit: bigint;
    graphProfit: bigint;
    ledgerProfit: bigint;
  }

  async function snap(): Promise<Snap> {
    const rows = (await t.as(FINANCE).get(`${API}/ledger/rows?${W}&pageSize=2000`).expect(200)).body as SheetRowsPage;
    expect(rows.items).toHaveLength(rows.total);
    const sheetNet = new Map<string, bigint>();
    let sheetProfit = 0n;
    for (const i of rows.items) {
      const n = paisa(i.baseDebit) - paisa(i.baseCredit);
      sheetNet.set(i.accountCode, (sheetNet.get(i.accountCode) ?? 0n) + n);
      if (i.group === 'income' || i.group === 'expense') sheetProfit -= n;
    }
    const tb = (await t.as(DIRECTOR).get(`${API}/reports/trial-balance?${W}`).expect(200)).body as FinancialStatementView;
    const tbNet = new Map<string, bigint>();
    for (const r of tb.table!.rows.filter((x) => !x.isTotal)) tbNet.set(String(r.cells.code), paisa(String(r.cells.debit ?? '0.00')) - paisa(String(r.cells.credit ?? '0.00')));
    const total = tb.table!.rows.find((x) => x.isTotal)!.cells;
    const income = (await t.as(DIRECTOR).get(`${API}/statements/income?${W}`).expect(200)).body as FinancialStatementView;
    const net = income.sections.flatMap((s) => s.lines).find((l) => l.label === 'Net profit for the period');
    expect(net, 'the income statement has its net profit line').toBeDefined();
    const trend = (await t.as(DIRECTOR).get(`${API}/insights/profit-trend?${W}`).expect(200)).body as InsightProfitTrendView;
    return {
      sheetNet,
      tbNet,
      grossDebit: paisa(rows.totals.debit),
      grossCredit: paisa(rows.totals.credit),
      tbDebit: paisa(String(total.debit)),
      tbCredit: paisa(String(total.credit)),
      sheetProfit,
      statementProfit: paisa(net!.amount),
      graphProfit: trend.profit.reduce((s, m) => s + paisa(m), 0n),
      ledgerProfit: (await books()).profit,
    };
  }

  /** The five readings agree with each other: the same account moves, the same totals balance, the same profit. */
  function expectAgree(step: string, s: Snap): void {
    for (const code of new Set([...s.sheetNet.keys(), ...s.tbNet.keys()])) expect([step, code, s.tbNet.get(code) ?? 0n]).toEqual([step, code, s.sheetNet.get(code) ?? 0n]);
    expect([step, s.grossDebit]).toEqual([step, s.grossCredit]);
    expect([step, s.tbDebit]).toEqual([step, s.tbCredit]);
    expect([step, text(s.statementProfit), text(s.graphProfit), text(s.ledgerProfit)]).toEqual([step, text(s.sheetProfit), text(s.sheetProfit), text(s.sheetProfit)]);
  }
  /** The movement of one account since the first reading. */
  const since = (now: Snap, base: Snap, code: string): bigint => (now.sheetNet.get(code) ?? 0n) - (base.sheetNet.get(code) ?? 0n);

  let base: Snap;
  let s0: Snap;
  let original: { id: string; number: string };
  let result: SheetCorrectionResultView;

  it('step 0, before and after the original entry (Dr 5200 8,000.00 / Cr 1100 8,000.00): all five readings agree, and the entry moved exactly what it says', async () => {
    base = await snap();
    expectAgree('base', base);
    original = await posted('Cross-check original', '8000.00', '2026-10-06', '5200', '1100');
    s0 = await snap();
    expectAgree('original posted', s0);
    expect([since(s0, base, '5200'), since(s0, base, '1100')]).toEqual([paisa('8000.00'), -paisa('8000.00')]);
    expect(s0.sheetProfit - base.sheetProfit).toBe(-paisa('8000.00'));
    expect([s0.grossDebit - base.grossDebit, s0.grossCredit - base.grossCredit]).toEqual([paisa('8000.00'), paisa('8000.00')]);
  });

  it('step 1, the correction (two drafts): nothing moves in any of the five readings; only the sheet that is asked to show drafts shows them', async () => {
    const line1 = (await view(original.id)).lines[0].id;
    result = (await correct(original.id, { edits: [{ lineId: line1, debit: '6500.00' }] }).expect(201)).body as SheetCorrectionResultView;
    const s = await snap();
    expectAgree('two drafts', s);
    expect(s.sheetNet).toEqual(s0.sheetNet);
    expect([s.grossDebit, s.grossCredit, s.tbDebit, s.tbCredit, s.sheetProfit]).toEqual([s0.grossDebit, s0.grossCredit, s0.tbDebit, s0.tbCredit, s0.sheetProfit]);
    // the same window with "all" statuses shows the four draft lines (8,000.00 reversed, 6,500.00 corrected) and says unposted lines may be in it
    const all = (await t.as(FINANCE).get(`${API}/ledger/rows?${W}&status=all&pageSize=2000`).expect(200)).body as SheetRowsPage;
    const drafts = all.items.filter((i) => [result.reversal.number, result.corrected.number].includes(i.entryNumber));
    expect(drafts).toHaveLength(4);
    expect(all.includesUnposted).toBe(true);
    expect(drafts.reduce((sum, i) => sum + paisa(i.baseDebit), 0n)).toBe(paisa('14500.00'));
  });

  it('step 2, both submitted: still nothing moves (waiting entries are not in the books)', async () => {
    await submit(result.reversal.id);
    await submit(result.corrected.id);
    const s = await snap();
    expectAgree('submitted', s);
    expect(s.sheetNet).toEqual(s0.sheetNet);
    expect(s.sheetProfit).toBe(s0.sheetProfit);
  });

  it('step 3, the copy approved first is refused (409): still nothing moves, and no reading counts anything twice', async () => {
    const r = await t.as(DIRECTOR).post(`${API}/journal-entries/${result.corrected.id}/approve`).send({});
    expect([r.status, r.body.code]).toEqual([409, 'correction_needs_reversal']);
    const s = await snap();
    expectAgree('copy refused', s);
    expect(s.sheetNet).toEqual(s0.sheetNet);
    expect([s.grossDebit, s.grossCredit]).toEqual([s0.grossDebit, s0.grossCredit]);
  });

  it('step 4, the reversal approved: the entry is gone from every net and from the profit (as if it was never made), while the sheet shows both lines of the reversal and the original', async () => {
    await approveEntry(t, result.reversal.id);
    const s = await snap();
    expectAgree('reversal posted', s);
    expect([since(s, base, '5200'), since(s, base, '1100')]).toEqual([0n, 0n]);
    expect(s.sheetProfit).toBe(base.sheetProfit);
    expect(s.statementProfit).toBe(base.statementProfit);
    expect(s.graphProfit).toBe(base.graphProfit);
    expect([s.tbDebit, s.tbCredit]).toEqual([base.tbDebit, base.tbCredit]);
    // the gross totals of the sheet grew by the reversal (8,000.00 on each side) on top of the original's 8,000.00
    expect([s.grossDebit - base.grossDebit, s.grossCredit - base.grossCredit]).toEqual([paisa('16000.00'), paisa('16000.00')]);
  });

  it('step 5, the copy approved: only the corrected figure remains, 6,500.00 in every reading', async () => {
    await approveEntry(t, result.corrected.id);
    const s = await snap();
    expectAgree('copy posted', s);
    expect([since(s, base, '5200'), since(s, base, '1100')]).toEqual([paisa('6500.00'), -paisa('6500.00')]);
    expect(s.sheetProfit - base.sheetProfit).toBe(-paisa('6500.00'));
    expect(s.statementProfit - base.statementProfit).toBe(-paisa('6500.00'));
    expect(s.graphProfit - base.graphProfit).toBe(-paisa('6500.00'));
    expect([s.grossDebit - base.grossDebit, s.grossCredit - base.grossCredit]).toEqual([paisa('22500.00'), paisa('22500.00')]); // original + reversal + corrected copy
  });
});

// ===================================================================================================================== review fix F1: reversing a reversal of a corrected entry

describe('a reversal of an entry that was corrected cannot be reversed (it would bring the original back next to its copy)', () => {
  const fx = '2026-10-12';
  const reverseIt = (id: string, reason = 'Trying to undo the reversal') => t.as(FINANCE).post(`${API}/journal-entries/${id}/reverse`).send({ reason });

  /** The original is posted, corrected into two drafts, both submitted; the reversal is approved; the copy is approved only when asked. */
  async function corrected(memo: string, amount: string, newDebit: string, approveCopy: boolean): Promise<{ original: { id: string; number: string }; result: SheetCorrectionResultView }> {
    const original = await posted(memo, amount, fx);
    const lineId = (await view(original.id)).lines[0].id;
    const result = (await correct(original.id, { edits: [{ lineId, debit: newDebit }], submit: true }).expect(201)).body as SheetCorrectionResultView;
    await approveEntry(t, result.reversal.id);
    if (approveCopy) await approveEntry(t, result.corrected.id);
    return { original, result };
  }

  it('O is corrected into C (both posted); reversing the reversal R answers 409 already_corrected naming C; nothing is created and the books do not move', async () => {
    const { original, result } = await corrected('F1 corrected entry', '15000.00', '12500.00', true);
    const b1 = await books();
    const count = await entryCount();
    const r = await reverseIt(result.reversal.id);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.code).toBe('already_corrected');
    expect(r.body.correctedBy).toBe(result.corrected.number);
    expect(r.body.message).toBe(`This reversal cancels the entry that was already corrected by ${result.corrected.number}; enter a new entry instead`);
    expect(await entryCount()).toBe(count);
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.reversal_created', targetId: result.reversal.number } })).toBe(0);
    const now = await books();
    expect(now.profit).toBe(b1.profit);
    expect([...now.net]).toEqual([...b1.net]);
    expect([now.totalDebit, now.totalCredit, now.balanced]).toEqual([b1.totalDebit, b1.totalCredit, true]);
    // the original is still cancelled (its reversal is the one live reversal) and the copy is still the only 12,500.00
    const o = await view(original.id);
    expect([o.status, o.reversedByNumber, o.correctedByNumber]).toEqual(['reversed', result.reversal.number, result.corrected.number]);
    expect((await view(result.reversal.id)).reversedById ?? null).toBeNull();
  });

  it('the refusal holds while the corrected copy is only a draft or waiting for approval (any copy that is not rejected counts)', async () => {
    const { result } = await corrected('F1 copy waiting', '900.00', '700.00', false);
    expect(await statusOf(result.corrected.id)).toBe('pending_approval');
    const b1 = await books();
    const r = await reverseIt(result.reversal.id);
    expect([r.status, r.body.code, r.body.correctedBy]).toEqual([409, 'already_corrected', result.corrected.number]);
    expect((await books()).profit).toBe(b1.profit);
  });

  it('a rejected corrected copy does not count: the reversal can be reversed then (the original comes back, with no copy next to it)', async () => {
    const { result } = await corrected('F1 copy rejected', '640.00', '600.00', false);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${result.corrected.id}/reject`).send({ reason: 'The copy was wrong too' }).expect(200);
    const b1 = await books();
    const r = await reverseIt(result.reversal.id);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await submit(r.body.id);
    await approveEntry(t, r.body.id);
    const now = await books();
    expect(now.profit - b1.profit).toBe(-paisa('640.00')); // O counts again, once
  });

  it('the corrected copy itself can still be reversed (the original stays cancelled, only the copy goes)', async () => {
    const { original, result } = await corrected('F1 reverse the copy', '500.00', '450.00', true);
    const b1 = await books();
    const r = await reverseIt(result.corrected.id, 'The copy is wrong as well');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await submit(r.body.id);
    await approveEntry(t, r.body.id);
    const now = await books();
    expect(now.profit - b1.profit).toBe(paisa('450.00')); // the copy leaves the books; nothing else moves
    expect((await view(original.id)).status).toBe('reversed');
  });

  it('a plain reversal with no correction behind it can still be reversed (Module 9 behaviour is unchanged), and the books go back', async () => {
    const e = await posted('F1 plain reversal of a reversal', '320.00', fx);
    const b0 = await books();
    const rev = (await reverseIt(e.id, 'Entered by mistake').expect(201)).body as EntryView;
    await submit(rev.id);
    await approveEntry(t, rev.id);
    const b1 = await books();
    expect(b1.profit - b0.profit).toBe(paisa('320.00'));
    const rr = await reverseIt(rev.id, 'The first reversal was wrong');
    expect(rr.status, JSON.stringify(rr.body)).toBe(201);
    expect(rr.body.source).toBe('reversal');
    await submit(rr.body.id);
    await approveEntry(t, rr.body.id);
    const b2 = await books();
    expect(b2.profit).toBe(b0.profit); // the entry counts again, once
    expect(b2.balanced).toBe(true);
  });
});
